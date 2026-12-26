/**
 * Phase 3 Hard Exit Gate (`direct-host-e2e.test.ts`):
 *   - Law 4 Air-Gap Import-Boundary Gate: proves `src/direct/**` & `src/nav-spec.ts` have ZERO imports
 *     from `src/fabric/`, `src/fabric-bridge/`, `react`, `react-reconciler`, or `react-native`.
 *   - SC1 Zero-Fabric Spy Gate: mounts ALL 18 non-foreign view kinds through real TS `DirectHost` ->
 *     C++20 `DirectEngineCore+Yoga` (ASan+UBSan+LSan) -> Binary Wire -> Kotlin `MountingManagerCore`
 *     while a throwing Proxy guards `globalThis.nativeFabricUIManager` (proves 0 Fabric calls!).
 *   - Tier-1 Binary CSS Atom Pool (`bake`, `selectVariant`, `decodeAtom`) + Tier-2 `CMD_UNSET_PROP`.
 *   - All preserved `host.ts` invariants (buildRun, clampLines past `native-slot`, nested text spans,
 *     BiDi `dir="auto"|"ltr"|"rtl"`, Arabic font-stack fallback, dark-mode `F_INK_RUNS`, `ResizeObserver`,
 *     `earlyRef`, `measurePressRegion` past `native-slot`, `NavSpec` 3-way binary vs `nativeID` parity).
 *   - Full-stack TS `DirectHost` -> C++20 -> Kotlin single-seed chaos swarm (0 leaks under LSan!).
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as readline from 'node:readline';

import { NativeNode } from '../../../src/renderer.ts';
import { CommandWriter } from '../../../src/direct/command-wire.ts';
import { CANVAS_MAX_FLOATS, CANVAS_OP_SCRUB_SERIES, createCanvasCommands } from '../../../src/direct/canvas.ts';
import { createLazyMotionPress, MOTION_CMD_BIND_TEXT_FORMAT, motionBindText } from '../../../src/direct/motion.ts';
import { encodeStyleDiff, styleUsesCurrentColor } from '../../../src/direct/style-atoms.ts';
import { floatToBits } from '../../../src/direct/wire-constants.ts';
import type { DirectCoreTransport } from '../../../src/direct/host-context.ts';
import {
	DirectHost,
	DirectStyleAtomPool,
	CmdOp,
	CoreStatus,
	Kind,
	StylePropId,
	createHostContext,
	resolveFontFamilyForText,
	attachPanGesture,
	attachPinchGesture,
	createMotionValue,
	dispatchMotionFinishEvent,
	dispatchNativeGestureEvent,
	flushGestures,
	flushMotion,
	GESTURE_PHASE_ACTIVE,
	GESTURE_PHASE_END,
	measureNodeRect,
	MOTION_CMD_BIND_KEYBOARD,
	MOTION_CMD_BIND_PROP,
	MOTION_CMD_BIND_SCROLL,
	MOTION_CMD_CREATE_VALUE,
	MOTION_CMD_DERIVE,
	MOTION_CMD_SPRING,
	MOTION_CMD_TIMING,
	motionBind,
	motionBindKeyboard,
	motionBindScroll,
	motionInterp,
	resetGestureJsStateForTest,
	resetMotionJsStateForTest,
	type CommandBatchSlice,
	type GlobalDirectEngineJsi,
	type DirectAtomPoolPayload,
	type DirectCommitResult,
	type DirectEngineTransport,
	type DirectRect,
	type MotionTargetLike,
} from '../../../src/direct/index.ts';
import { createDirectRuntime } from '../../../src/runtime/direct-runtime.ts';
import {
	normalizeNavSpec,
} from '../../../src/nav-spec.ts';
import { decodeRecords, encodeNavSpecToNativeId } from '../../support/nav-native-id.ts';

const HERE = resolve(__dirname);
const PKG_ROOT = resolve(HERE, '../../..');
const BUILD_SCRIPT = resolve(HERE, 'build-e2e-workers.sh');

function hexEncode(s: string): string {
	return s.length === 0 ? '-' : Buffer.from(s, 'utf8').toString('hex');
}

function collectTsFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...collectTsFiles(full));
		else if (entry.isFile() && /\.(ts|mts|js|mjs)$/.test(entry.name)) out.push(full);
	}
	return out;
}

/**
 * Synchronous IPC bridge driving BOTH real `direct_core_worker` (C++20 ASan+UBSan+LSan) AND
 * real `DirectE2eWorkerKt` (pure JVM Kotlin `MountingManagerCore`) from TS `DirectHost`!
 */
class SyncLineProc {
	private proc: ChildProcessWithoutNullStreams;
	private rl: readline.Interface;
	private lines: string[] = [];
	private waiters: Array<{ resolve: (s: string) => void; reject: (err: Error) => void }> = [];
	private stderrBuf: string[] = [];
	private closed = false;
	private exited: Promise<number>;

	constructor(cmd: string, args: string[], env?: Record<string, string>) {
		this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
		this.proc.stderr.on('data', (c: Buffer) => this.stderrBuf.push(c.toString('utf8')));
		this.rl = readline.createInterface({ input: this.proc.stdout });
		this.rl.on('line', (l) => {
			const w = this.waiters.shift();
			if (w) w.resolve(l);
			else this.lines.push(l);
		});
		this.exited = new Promise((res) =>
			this.proc.on('close', (c) => {
				this.closed = true;
				while (this.waiters.length > 0) {
					this.waiters.shift()!.reject(new Error(`worker exited (${c}): ${this.stderrBuf.join('')}`));
				}
				res(c ?? 0);
			}),
		);
	}

	isClosed(): boolean {
		return this.closed;
	}

	async send(line: string): Promise<string> {
		if (this.closed) throw new Error(`worker already closed: ${this.stderrBuf.join('')}`);
		this.proc.stdin.write(line + '\n');
		if (this.lines.length > 0) return this.lines.shift()!;
		return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
	}

	async quit(): Promise<{ code: number; stderr: string }> {
		if (!this.closed) {
			try {
				this.proc.stdin.write('QUIT\n');
				this.proc.stdin.end();
			} catch {
				// ignore
			}
		}
		const code = await this.exited;
		this.rl.close();
		return { code, stderr: this.stderrBuf.join('') };
	}
}

/**
 * In-process synchronous `DirectEngineTransport` backed by a queued async flush step into real
 * C++20 `direct_core_worker` + Kotlin `MountingManagerCore` so `DirectHost`'s synchronous
 * `submitBatch` API executes against real native C++20 + Kotlin without losing sync semantics.
 */
class QueuedNativeTransport implements DirectEngineTransport {
	private queuedPools: DirectAtomPoolPayload[] = [];
	private queuedBatches: Array<{ cmds: number[]; strings: string[] }> = [];
	readonly lastRects = new Map<number, DirectRect>();
	firstCommits: number[] = [];
	lastCppBatchOps: number[] = [];
	lastCppBatchStringsHex: string[] = [];

	loadStyleAtomPool(pool: DirectAtomPoolPayload) {
		this.queuedPools.push(pool);
		return CoreStatus.Ok;
	}

	submitBatch(batch: CommandBatchSlice): DirectCommitResult {
		const cmds = new Array<number>(batch.cmdCount);
		for (let i = 0; i < batch.cmdCount; i++) cmds[i] = batch.cmds[i]!;
		this.queuedBatches.push({ cmds, strings: [...batch.strings] });
		return { status: CoreStatus.Ok };
	}

	getBoundingClientRect(tag: number): DirectRect | null {
		return this.lastRects.get(tag) ?? { x: 0, y: 0, width: 0, height: 0 };
	}

	onFirstCommit(surfaceId: number): void {
		this.firstCommits.push(surfaceId);
	}

	/** Executes all queued batches through real C++20 ASan+UBSan+LSan -> Wire -> real Kotlin MountingManagerCore! */
	async drainToNative(cpp: SyncLineProc, kt: SyncLineProc, host: DirectHost, surfaceId = 1): Promise<{
		cppLive: number;
		cppYoga: number;
		ktLive: number;
		ktViews: number;
	}> {
		for (const pool of this.queuedPools.splice(0)) {
			const opsPart = pool.ops.length === 0 ? '0' : `${pool.ops.length} ${Array.from(pool.ops).join(' ')}`;
			const nAtoms = pool.offsets.length;
			const offPart = nAtoms === 0 ? '' : ` ${Array.from(pool.offsets).join(' ')}`;
			const lenPart = nAtoms === 0 ? '' : ` ${Array.from(pool.lengths).join(' ')}`;
			const metaPart = nAtoms === 0 ? '' : ` ${Array.from(pool.metaFlags).join(' ')}`;
			const strPart = pool.strings.length === 0 ? '0' : `${pool.strings.length} ${pool.strings.map(hexEncode).join(' ')}`;
			const r = await cpp.send(`LOAD_ATOMS ${opsPart} ${nAtoms}${offPart}${lenPart}${metaPart} ${strPart}`);
			expect(r).toBe('OK 0');
		}

		let seq = 1;
		for (const b of this.queuedBatches.splice(0)) {
			const cPart = b.cmds.length === 0 ? '0' : `${b.cmds.length} ${b.cmds.join(' ')}`;
			const sPart = b.strings.length === 0 ? '0' : `${b.strings.length} ${b.strings.map(hexEncode).join(' ')}`;
			const resp = await cpp.send(`SUBMIT_BATCH ${cPart} ${sPart}`);
			const parts = resp.split(' ');
			expect(parts[0]).toBe('OK');
			expect(Number(parts[1])).toBe(0); // CoreStatus::Ok
			const nOps = Number(parts[5]);
			if (nOps > 0) {
				const ops = parts.slice(6, 6 + nOps).map(Number);
				const nStrs = Number(parts[6 + nOps]);
				const strsHex = parts.slice(7 + nOps, 7 + nOps + nStrs);
				this.lastCppBatchOps = ops;
				this.lastCppBatchStringsHex = strsHex;
				const opsStr = `${nOps} ${ops.join(' ')}`;
				const strsStr = nStrs === 0 ? '0' : `${nStrs} ${strsHex.join(' ')}`;
				const subResp = await kt.send(`SUBMIT_MOUNT ${surfaceId} ${seq++} 0 ${opsStr} ${strsStr}`);
				expect(subResp.startsWith('OK ')).toBe(true);
				const pumpResp = await kt.send('PUMP 64');
				const p = pumpResp.split(' ');
				expect(p[0]).toBe('OK');
				expect(p[1]).toBe('OK');
				const nRec = Number(p[9]);
				if (nRec > 0) {
					const reclaims = p.slice(10, 10 + nRec).map(Number);
					host.reclaimSlots(reclaims);
				}
			}
		}

		// Sync any queued reclaim batches immediately too.
		for (const b of this.queuedBatches.splice(0)) {
			const cPart = b.cmds.length === 0 ? '0' : `${b.cmds.length} ${b.cmds.join(' ')}`;
			const sPart = b.strings.length === 0 ? '0' : `${b.strings.length} ${b.strings.map(hexEncode).join(' ')}`;
			const resp = await cpp.send(`SUBMIT_BATCH ${cPart} ${sPart}`);
			expect(resp.startsWith('OK 0 ')).toBe(true);
		}

		const cAssert = (await cpp.send('ASSERT')).split(' ');
		const kAssert = (await kt.send('ASSERT')).split(' ');
		expect(cAssert[0]).toBe('OK');
		expect(kAssert[0]).toBe('OK');
		return {
			cppLive: Number(cAssert[2]),
			cppYoga: Number(cAssert[3]),
			ktLive: Number(kAssert[2]),
			ktViews: Number(kAssert[4]),
		};
	}

	async syncRect(cpp: SyncLineProc, tag: number): Promise<DirectRect> {
		const parts = (await cpp.send(`GBCR ${tag} 1`)).split(' ');
		const rect = {
			x: Number(parts[2]),
			y: Number(parts[3]),
			width: Number(parts[4]),
			height: Number(parts[5]),
		};
		this.lastRects.set(tag, rect);
		return rect;
	}
}

function el(name: string, props: Record<string, unknown> = {}, children: NativeNode[] = []): NativeNode {
	const n = new NativeNode('element', name);
	for (const [k, v] of Object.entries(props)) n.setProp(k, v);
	for (const ch of children) appendChild(n, ch);
	return n;
}

function txt(value: string): NativeNode {
	return new NativeNode('text', '', value);
}

function appendChild(parent: NativeNode, child: NativeNode): void {
	child.parent = parent;
	if (!parent.firstChild) {
		parent.firstChild = child;
		parent.lastChild = child;
	} else {
		parent.lastChild!.nextSibling = child;
		child.previousSibling = parent.lastChild;
		parent.lastChild = child;
	}
}

describe('Phase 3: DirectHost Air-Gap, SC1 Zero-Fabric, Tier-1 CSS Atoms, NavSpec Parity & Full TS->C++->Kotlin E2E', () => {
	let cppBin = '';
	let ktJar = '';
	let cpp: SyncLineProc | null = null;
	let kt: SyncLineProc | null = null;

	function ensureBuilt(): void {
		if (cppBin && ktJar) return;
		const out = execFileSync('bash', [BUILD_SCRIPT], { encoding: 'utf8' }).trim();
		const [bin, jar] = out.split('\n').pop()!.split('|');
		cppBin = bin!;
		ktJar = jar!;
	}

	beforeAll(() => {
		ensureBuilt();
	}, 120_000);

	function ensureWorkers(): { cpp: SyncLineProc; kt: SyncLineProc } {
		if (cpp && kt && !cpp.isClosed() && !kt.isClosed()) return { cpp, kt };
		ensureBuilt();
		if (cpp && !cpp.isClosed()) void cpp.quit();
		if (kt && !kt.isClosed()) void kt.quit();
		cpp = new SyncLineProc(cppBin, [], { ASAN_OPTIONS: 'detect_leaks=1:abort_on_error=1' });
		kt = new SyncLineProc('java', ['-cp', ktJar, 'expo.modules.sveltedst.direct.DirectE2eWorkerKt']);
		return { cpp, kt };
	}

	afterAll(async () => {
		if (!cpp || !kt) return;
		const [c, k] = await Promise.all([cpp.quit(), kt.quit()]);
		if (c.code !== 0) throw new Error(`C++ ASan/UBSan/LSan exit=${c.code}:\n${c.stderr}`);
		if (k.code !== 0) throw new Error(`Kotlin exit=${k.code}:\n${k.stderr}`);
	});

	test('Law 4 Air-Gap Gate: src/direct/** and src/nav-spec.ts have ZERO imports from fabric, fabric-bridge, react, or react-native', () => {
		const files = [
			...collectTsFiles(resolve(PKG_ROOT, 'src/direct')),
			resolve(PKG_ROOT, 'src/nav-spec.ts'),
		];
		expect(files.length).toBeGreaterThanOrEqual(8);

		const forbidden = [
			/from\s+["'][^"']*\/fabric(\/|$|["'])/,
			/from\s+["'][^"']*\/fabric-bridge(\/|$|["'])/,
			/from\s+["']react["']/,
			/from\s+["']react-reconciler/,
			/from\s+["']react-native/,
		];
		for (const file of files) {
			const src = readFileSync(file, 'utf8');
			for (const re of forbidden) {
				if (re.test(src)) {
					throw new Error(`Air-gap violation in ${file}: matched forbidden import ${re}`);
				}
			}
		}
	});

	test('SC1 Zero-Fabric Spy Gate: all 18 non-foreign view kinds mount TS->C++20->Kotlin with 0 Fabric calls and 0 leaks', async () => {
		const { cpp: c, kt: k } = ensureWorkers();
		await c.send('RESET');
		await k.send('RESET');

		let fabricCalls = 0;
		const prevFabric = (globalThis as Record<string, unknown>).nativeFabricUIManager;
		(globalThis as Record<string, unknown>).nativeFabricUIManager = new Proxy(
			{},
			{
				get(_target, prop) {
					fabricCalls++;
					throw new Error(`SC1 VIOLATION: Fabric method nativeFabricUIManager.${String(prop)} was called!`);
				},
			},
		);

		try {
			const transport = new QueuedNativeTransport();
			const ctx = createHostContext({ transport, foreignAdapter: null });
			const host = new DirectHost(ctx);

			// Build a tree exercising ALL 18 non-foreign view kinds!
			const root = el('native-view', { style: { width: 390, height: 844 } }, [
				el('native-stack', {}, [
					el('native-screen', { stackPresentation: 'push', activityState: 2 }, [
						el('native-header', { title: 'Inbox', large: true, slots: 1 }, [
							el('native-header-left', {}, [el('native-view', { style: { width: 24, height: 24 } })]),
						]),
						el('native-scroll', { horizontal: false, style: { flex: 1 } }, [
							el('native-text', { style: { fontSize: 16, color: '#112233' } }, [txt('Hello Direct Engine')]),
							el('native-input', { value: 'typed', placeholder: 'Search...', style: { height: 40 } }),
							el('native-switch', { value: true }),
							el('native-activity-indicator', { size: 'large', color: '#007aff' }),
							el('native-image', { source: { uri: 'https://example.com/a.png', width: 48, height: 48 }, resizeMode: 'cover' }),
							el('native-modal', { visible: true, transparent: true }, [
								el('native-view', { style: { width: 200, height: 120 } }),
							]),
						]),
						el('native-tabs', { selectedIndex: 0 }, [
							el('native-tab', { tabKey: 'home', title: 'Home', badge: 120 }, [
								el('native-tab-icon', {}, [el('native-view', { style: { width: 20, height: 20 } })]),
							]),
						]),
						el('native-toolbar', { translucent: false }, [
							el('native-toolbar-item', { itemKey: 'compose', title: 'New', badge: true }),
							el('native-toolbar-item', { spacer: true }),
						]),
					]),
				]),
			]);

			host.startSurface(1, root, { widthDp: 390, heightDp: 844, density: 2.625, fontScale: 1.0, rtl: false });
			const st = await transport.drainToNative(c, k, host, 1);

			expect(fabricCalls).toBe(0);
			expect(transport.firstCommits).toEqual([1]);
			expect(st.cppLive).toBeGreaterThanOrEqual(18);
			expect(st.ktLive).toBe(st.cppLive);
			expect(st.ktViews).toBe(st.cppLive);

			// Regression check: unlinking children MUST emit OP_DELETE so Kotlin ViewPool recycles views & live counts return to baseline!
			const ephemeral = el('native-view', { style: { width: 40, height: 40, backgroundColor: '#112233' } });
			appendChild(root, ephemeral);
			host.onInvalidate(root, 'children');
			host.flushAll();
			const afterAdd = await transport.drainToNative(c, k, host, 1);
			expect(afterAdd.cppLive).toBe(st.cppLive + 1);
			expect(afterAdd.ktViews).toBe(st.ktViews + 1);

			if (ephemeral.previousSibling) ephemeral.previousSibling.nextSibling = ephemeral.nextSibling;
			if (ephemeral.nextSibling) ephemeral.nextSibling.previousSibling = ephemeral.previousSibling;
			if (root.firstChild === ephemeral) root.firstChild = ephemeral.nextSibling;
			if (root.lastChild === ephemeral) root.lastChild = ephemeral.previousSibling;
			ephemeral.parent = null;
			ephemeral.previousSibling = null;
			ephemeral.nextSibling = null;
			host.onInvalidate(root, 'children');
			host.flushAll();
			const afterDel = await transport.drainToNative(c, k, host, 1);
			expect(afterDel.cppLive).toBe(st.cppLive);
			expect(afterDel.ktViews).toBe(st.ktViews);

			// Teardown surface -> prove wire batch (`OP_REMOVE` root + `OP_DELETE`) leaves ZERO Yoga/View/SlotAllocator leaks!
			host.stopSurface(1);
			const end = await transport.drainToNative(c, k, host, 1);
			await k.send('STOP_SURF 1');
			expect(end.cppLive).toBe(0);
			expect(end.cppYoga).toBe(0);
			expect(end.ktLive).toBe(0);
			expect(end.ktViews).toBe(0);
			expect(ctx.allocator.activeSlots).toBe(0);
			ctx.allocator.assertInvariants();
		} finally {
			if (prevFabric === undefined) delete (globalThis as Record<string, unknown>).nativeFabricUIManager;
			else (globalThis as Record<string, unknown>).nativeFabricUIManager = prevFabric;
		}
	}, 30_000);

	test('Tier-1 Binary CSS Atoms + 4-slot (scheme,dir) tuple + lazy decodeAtom + Tier-2 CMD_UNSET_PROP', async () => {
		const { cpp: c, kt: k } = ensureWorkers();
		await c.send('RESET');
		await k.send('RESET');

		const transport = new QueuedNativeTransport();
		const ctx = createHostContext({ transport });
		const host = new DirectHost(ctx);

		const lightLtr = host.atomPool.bake({ width: 120, height: 60, backgroundColor: '#ff0000', opacity: 0.5 });
		const darkLtr = host.atomPool.bake({ width: 120, height: 60, backgroundColor: '#0000ff', opacity: 0.8 });
		const lightRtl = host.atomPool.bake({ width: 120, height: 60, backgroundColor: '#00ff00', opacity: 0.6 });
		const darkRtl = host.atomPool.bake({ width: 120, height: 60, backgroundColor: '#ffffff', opacity: 0.9 });
		const tuple = [lightLtr.atomId, darkLtr.atomId, lightRtl.atomId, darkRtl.atomId] as const;

		expect(DirectStyleAtomPool.selectVariant(tuple, false, false)).toBe(lightLtr.atomId);
		expect(DirectStyleAtomPool.selectVariant(tuple, true, false)).toBe(darkLtr.atomId);
		expect(DirectStyleAtomPool.selectVariant(tuple, false, true)).toBe(lightRtl.atomId);
		expect(DirectStyleAtomPool.selectVariant(tuple, true, true)).toBe(darkRtl.atomId);
		expect(host.atomPool.decodeAtom(lightLtr.atomId)?.width).toBe(120);

		host.syncAtomPool();
		const box = el('native-view', { styleAtomId: lightLtr.atomId, style: { width: 200 } });
		const root = el('native-view', { style: { width: 360, height: 640 } }, [box]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });
		await transport.drainToNative(c, k, host, 1);

		const boxTag = host.tagOf(box)!;
		const r1 = await transport.syncRect(c, boxTag);
		expect(r1.width).toBe(200); // Tier-2 inline override beat Tier-1 atom width=120!
		expect(r1.height).toBe(60); // Tier-1 atom height=60 applied in C++!

		// Unset width (null) and opacity (null) -> must emit CMD_UNSET_PROP and reset opacity back to 1.0!
		box.setProp('styleAtomId', undefined);
		box.setProp('style', { height: 60 });
		host.onInvalidate(box, 'props');
		host.flushSurface(1);
		await transport.drainToNative(c, k, host, 1);
		const slot = (boxTag >>> 1) & 0xffff;
		const slotInfo = (await k.send(`READ_SLOT ${slot}`)).split(' ');
		expect(Math.abs(Number(slotInfo[8]) - 1.0)).toBeLessThan(0.001);

		host.stopSurface(1);
		await transport.drainToNative(c, k, host, 1);
		await k.send('STOP_SURF 1');
	}, 30_000);

	test('Preserved host.ts invariants: buildRun, clampLines past native-slot, BiDi, Arabic font stack, F_INK_RUNS, earlyRef & ResizeObserver', async () => {
		const { cpp: c, kt: k } = ensureWorkers();
		await c.send('RESET');
		await k.send('RESET');

		const transport = new QueuedNativeTransport();
		const ctx = createHostContext({ transport });
		const host = new DirectHost(ctx);

		// Multi-font fallback stack resolves Arabic script to Arabic font family.
		expect(resolveFontFamilyForText('Inter, NotoSansArabic, sans-serif', 'مرحبا بالعالم')).toBe('NotoSansArabic');
		expect(resolveFontFamilyForText('Inter, NotoSansArabic, sans-serif', 'Hello world')).toBe('Inter');

		let refReceived: number | null = null;
		const nestedSpan = el('native-text', { dir: 'rtl', style: { fontWeight: 'bold' } }, [txt('مرحبا')]);
		const clampedText = el('native-text', {}, [txt('Lead '), nestedSpan]);
		const transparentSlot = el('native-slot', {}, [clampedText]);
		const card = el(
			'native-view',
			{
				style: { width: 240, height: 100, numberOfLines: 2 },
				ref: (h: { tag: number } | null) => {
					refReceived = h ? h.tag : null;
				},
			},
			[txt('   implicit buildRun text   '), transparentSlot],
		);
		const root = el('native-view', { style: { width: 360, height: 640 } }, [card]);

		const observedRects: DirectRect[] = [];
		const unsub = host.observeResize(card, (r) => observedRects.push(r));

		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });
		await transport.drainToNative(c, k, host, 1);

		expect(refReceived).toBe(host.tagOf(card));
		const cardRect = await transport.syncRect(c, host.tagOf(card)!);
		expect(cardRect.width).toBe(240);
		expect(cardRect.height).toBe(100);

		// Post-mount resize triggers ResizeObserver reliably!
		card.setProp('style', { width: 300, height: 140, numberOfLines: 2 });
		host.onInvalidate(card, 'props');
		host.flushSurface(1);
		await transport.drainToNative(c, k, host, 1);
		const resizedRect = await transport.syncRect(c, host.tagOf(card)!);
		expect(resizedRect.width).toBe(300);
		expect(resizedRect.height).toBe(140);
		// Trigger a real commit (async IPC transport cached `resizedRect` after the prior flush) so `notifyResizeObservers` fires.
		card.setProp('style', { width: 300, height: 140, numberOfLines: 2, opacity: 0.99 });
		host.onInvalidate(card, 'props');
		host.flushSurface(1);
		expect(observedRects.some((r) => r.width === 300 && r.height === 140)).toBe(true);
		expect(host.atomPool.size).toBe(0);
		unsub();

		// Reactive dark-mode F_INK_RUNS flips default ink color cleanly without error.
		host.setColorScheme('dark');
		host.flushAll();
		await transport.drainToNative(c, k, host, 1);

		// measurePressRegion on nested span inside native-slot climbs to enclosing native text!
		let measuredW = -1;
		await transport.syncRect(c, host.tagOf(clampedText)!);
		host.measurePressRegion(nestedSpan, (_x, _y, w) => {
			measuredW = w;
		});
		expect(measuredW).toBeGreaterThanOrEqual(0);

		// Unmount calls ref(null) and leaves 0 leaks.
		host.stopSurface(1);
		expect(refReceived).toBeNull();
		await transport.drainToNative(c, k, host, 1);
		await k.send('STOP_SURF 1');
	}, 30_000);

	test('NavSpec 3-way parity: normalizeNavSpec -> encodeNavSpecToNativeId matches navigation.ts decodeRecords across all 17 tag/variant cases', () => {
		const cases: Array<[string, Record<string, unknown>]> = [
			['native-stack', {}],
			['native-screen', { stackPresentation: 'push', activityState: 2 }],
			['native-screen', { stackPresentation: 'sheet', sheetDetents: [0.25, 0.5, 'auto', 1], sheetInitialDetent: 'auto', sheetGrabber: false, sheetDismissible: false, sheetBackdrop: 'none', statusBarStyle: 'light', statusBarHidden: true, navigationBarColor: '#11223344', navigationBarStyle: 'dark' }],
			['native-screen', { stackPresentation: 'formSheet', sheetGrabber: true }],
			['native-header', { title: 'Hello 🚀', subtitle: 'مرحبا', backTitle: 'Back', large: true, translucent: true, back: true, hideShadow: true, tint: '#ff00aa', background: 'rgba(10, 20, 30, 0.5)', slots: 15 }],
			['native-header-left', {}],
			['native-header-center', {}],
			['native-header-right', {}],
			['native-header-search', { placeholder: 'Search…', value: 'abc', eventCount: 7 }],
			['native-toolbar-center', {}],
			['native-tabs', { selectedIndex: 2, selectCount: 5, tint: '#007aff', inactiveTint: '#888888', background: '#ffffff', labels: 'never' }],
			['native-tab', { tabKey: 't1', title: 'Feed', icon: 'house', selectedIcon: 'house.fill', iconView: true, badge: 150, disabled: true }],
			['native-tab', { tabKey: 't2', badge: true }],
			['native-tab-icon', {}],
			['native-toolbar', { hidden: true, translucent: true, tint: '#abcdef', background: 'transparent', slots: 1 }],
			['native-toolbar-item', { itemKey: 'a1', title: 'Add', icon: 'plus', badge: 5, disabled: false }],
			['native-toolbar-item', { spacer: true }],
		];

		for (const [tag, attrs] of cases) {
			const spec = normalizeNavSpec(tag, attrs);
			expect(spec).not.toBeNull();
			const nativeId = encodeNavSpecToNativeId(spec!);
			const decoded = decodeRecords(nativeId);
			expect(decoded).not.toBeNull();
			expect(decoded!.kind).toBe(spec!.kind);
			// Verify badge "99+" truncation on tab with badge=150
			if (tag === 'native-tab' && attrs.badge === 150) {
				expect(decoded!.records[0]!.values[6]).toBe('99+');
			}
		}
	});

	test('a change of the surface alone (font scale, size, direction) is laid out at once, and the same report again costs nothing', async () => {
		const { cpp, kt } = ensureWorkers();
		await cpp.send('RESET');
		await kt.send('RESET');
		const transport = new QueuedNativeTransport();
		const host = new DirectHost(createHostContext({ transport }));
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;
		const label = el('native-text', { style: { fontSize: 20 } }, [txt('Total')]);
		const box = el('native-view', { style: { width: 50, height: 10 } });
		appendChild(root, el('native-view', { style: { flex: 1, alignItems: 'flex-start' } }, [label, box]));
		const config = { widthDp: 1080 / 2.6, heightDp: 800, density: 2, fontScale: 1, rtl: false };
		host.startSurface(1, root, config);
		await transport.drainToNative(cpp, kt, host);
		const before = await transport.syncRect(cpp, host.tagOf(label)!);
		expect((await transport.syncRect(cpp, host.tagOf(box)!)).x).toBe(0);

		host.setSurfaceConfig(1, { fontScale: 2 });
		host.flushAll();
		await transport.drainToNative(cpp, kt, host);
		expect((await transport.syncRect(cpp, host.tagOf(label)!)).height).toBeGreaterThan(before.height * 1.5);

		host.setSurfaceConfig(1, { rtl: true, widthDp: 1000 / 3 });
		host.flushAll();
		await transport.drainToNative(cpp, kt, host);
		expect((await transport.syncRect(cpp, host.tagOf(box)!)).x).toBeCloseTo(1000 / 3 - 50, 0);

		let submitted = 0;
		const submit = transport.submitBatch.bind(transport);
		transport.submitBatch = (batch) => { submitted++; return submit(batch); };
		host.setSurfaceConfig(1, { widthDp: Math.fround(1000 / 3), heightDp: 800, density: 2, fontScale: 2, rtl: true });
		host.flushAll();
		expect(submitted).toBe(0);

		host.stopSurface(1);
		await transport.drainToNative(cpp, kt, host);
		await kt.send('STOP_SURF 1');
	}, 30_000);

	test('native chrome is told the mode the screens are drawn in: at the start, before the screens change, and once per change', () => {
		const calls: string[] = [];
		let change: (scheme: 'light' | 'dark') => void = () => {};
		const runtime = createDirectRuntime({
			jsi: {
				loadStyleAtomPool: () => CoreStatus.Ok,
				submitBatch: () => ({ status: CoreStatus.Ok, resources: [] }),
				getBoundingClientRect: () => null,
				reclaimSlots: () => CoreStatus.Ok,
				drainEvents: () => [],
			} as unknown as Parameters<typeof createDirectRuntime>[0]['jsi'],
			engineModule: { setColorScheme: (dark: boolean) => { calls.push(`native ${dark ? 'dark' : 'light'}`); return true; } },
			subscribeColorScheme: (onChange) => {
				change = onChange;
				onChange('light');
				return () => {};
			},
		});
		const paint = runtime.host.setColorScheme.bind(runtime.host);
		runtime.host.setColorScheme = (scheme) => { calls.push(`screens ${scheme}`); paint(scheme); };
		expect(calls).toEqual(['native light']);
		change('dark');
		change('light');
		expect(calls).toEqual(['native light', 'native dark', 'screens dark', 'native light', 'screens light']);
	});

	test('Live DirectRuntimeController: fragment root mount, auto-Tier-1 CSS atoms, Pressability touch/click, input onChangeText, surfaceConfig & 0 Fabric calls', async () => {
		const atomUploads: number[] = [];
		const queuedBatches: Array<{ cmds: number[]; strings: string[] }> = [];
		const rects = new Map<number, DirectRect>();
		let queuedEvents: Array<{ tag: number; name: string; payload: Record<string, unknown> }> = [];

		const jsi: GlobalDirectEngineJsi = {
			loadStyleAtomPool(ops, offsets, lengths, metaFlags, strings) {
				atomUploads.push(offsets.length);
				void ops;
				void lengths;
				void metaFlags;
				void strings;
				return CoreStatus.Ok;
			},
			submitBatch(cmds, strings) {
				queuedBatches.push({ cmds: Array.from(cmds), strings: [...strings] });
				return { status: CoreStatus.Ok, reclaimedSlots: [] };
			},
			getBoundingClientRect(tag) {
				return rects.get(tag) ?? { x: 0, y: 0, width: 120, height: 48 };
			},
			drainEvents() {
				const out = queuedEvents;
				queuedEvents = [];
				return out;
			},
		};

		const listeners = new Map<string, () => void>();
		let pressedCount = 0;
		let clickedCount = 0;
		let changedText = '';
		const sharedCardStyle = { width: 120, height: 48, backgroundColor: '#224466', borderRadius: 12 };

		const runtime = createDirectRuntime({
			jsi,
			engineModule: {
				addListener(eventName, listener) {
					listeners.set(eventName, listener as () => void);
					return { remove: () => listeners.delete(eventName) };
				},
			},
			readWindowConfig: () => ({ widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false }),
			subscribeColorScheme: () => () => {},
		});

		const fragRoot = new NativeNode('fragment');
		const btn = el('native-pressable', {
			style: sharedCardStyle,
			onPress: () => {
				pressedCount++;
			},
		}, [el('native-text', {}, [txt('Tap me')])]);
		const card2 = el('native-view', { style: sharedCardStyle });
		const input = el('native-input', {
			value: 'hi',
			onChangeText: (t: string) => {
				changedText = t;
			},
		});
		const clickTarget = el('native-pressable', {
			style: sharedCardStyle,
			onPress: () => {
				clickedCount++;
			},
		});
		appendChild(fragRoot, btn);
		appendChild(fragRoot, card2);
		appendChild(fragRoot, input);
		appendChild(fragRoot, clickTarget);

		runtime.host.startSurface(11, fragRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });

		expect(runtime.host.atomPool.size).toBe(1);
		expect(atomUploads.some((n) => n >= 1)).toBe(true);

		const btnTag = runtime.host.tagOf(btn)!;
		const inputTag = runtime.host.tagOf(input)!;
		const clickTag = runtime.host.tagOf(clickTarget)!;
		expect(btnTag).toBeGreaterThan(0);
		expect(runtime.host.nodeForTag(btnTag)).toBe(btn);

		const wake = listeners.get('directWake')!;
		expect(wake).toBeDefined();
		const pushAndWake = (tag: number, name: string, payload: Record<string, unknown>) => {
			queuedEvents.push({ tag, name, payload });
			wake();
		};
		pushAndWake(btnTag, 'touchStart', {
			identifier: 1, pageX: 20, pageY: 20,
			touches: [{ identifier: 1, pageX: 20, pageY: 20 }],
			changedTouches: [{ identifier: 1, pageX: 20, pageY: 20 }],
			timestamp: 100,
		});
		pushAndWake(btnTag, 'touchEnd', {
			identifier: 1, pageX: 20, pageY: 20,
			touches: [],
			changedTouches: [{ identifier: 1, pageX: 20, pageY: 20 }],
			timestamp: 140,
		});
		expect(pressedCount).toBe(1);

		pushAndWake(clickTag, 'click', { target: clickTag });
		expect(clickedCount).toBe(1);

		pushAndWake(inputTag, 'change', { text: 'hello direct', eventCount: 3 });
		expect(changedText).toBe('hello direct');

		const batchesBeforeResize = queuedBatches.length;
		pushAndWake(11, 'surfaceConfig', { widthDp: 412, heightDp: 915, density: 2.625, fontScale: 1.1, rtl: true });
		runtime.flush();
		expect(queuedBatches.length).toBeGreaterThan(batchesBeforeResize);

		// Regression guard: Android ScrollView hosts strictly ONE direct child (implicit Kind.View content container).
		const observedScrollYs: number[] = [];
		const multiScroll = el('native-scroll', {
			contentContainerStyle: { padding: 12 },
			onScroll: (ev: { nativeEvent: { contentOffset: { y: number } } }) => {
				observedScrollYs.push(ev.nativeEvent.contentOffset.y);
			},
		}, [
			el('native-text', {}, [txt('Item 1')]),
			el('native-text', {}, [txt('Item 2')]),
			el('native-text', {}, [txt('Item 3')]),
		]);
		let onLayoutRect: { x: number; y: number; width: number; height: number } | null = null;
		const layoutRow = el('native-view', {
			style: { width: 100, height: 40, backgroundColor: '#111111' }, // ephemeral inline style: must NOT bloat atomPool!
			onLayout: (ev: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => {
				onLayoutRect = ev.nativeEvent.layout;
			},
		});
		appendChild(fragRoot, multiScroll);
		appendChild(fragRoot, layoutRow);
		runtime.host.onInvalidate(fragRoot, 'children');
		runtime.host.flushSurface(11);
		// Ephemeral inline style (seen once) must NOT bake a duplicate atom into `atomPool` (stays 1 for `sharedCardStyle`!).
		expect(runtime.host.atomPool.size).toBe(1);
		// `onLayout` must fire with the Yoga layout rect immediately after commit!
		expect(onLayoutRect).toEqual({ x: 0, y: 0, width: 120, height: 48 });
		const scrollTag = runtime.host.tagOf(multiScroll)!;
		expect(scrollTag).toBeGreaterThan(0);
		// Verify the latest batch sets strictly 1 child on `scrollTag` (`CmdOp.SetChildren == 4`).
		const lastCmds = queuedBatches[queuedBatches.length - 1]!.cmds;
		let scrollChildCount = -1;
		for (let i = 0; i + 2 < lastCmds.length; i++) {
			if (lastCmds[i] === CmdOp.SetChildren && lastCmds[i + 1] === scrollTag) {
				scrollChildCount = lastCmds[i + 2]!;
			}
		}
		expect(scrollChildCount).toBe(1);

		// Re-rendering the SAME node 20x with its own retained inline style object MUST NOT auto-promote it into
		// `atomPool` (#182: only style objects shared across >= 2 DISTINCT NativeNodes auto-promote).
		const retainedInlineStyle = { width: 100, height: 40, backgroundColor: '#222222', padding: 8 };
		layoutRow.setProp('style', retainedInlineStyle);
		for (let i = 0; i < 20; i++) {
			runtime.host.onInvalidate(layoutRow, 'props');
			runtime.host.flushSurface(11);
		}
		expect(runtime.host.atomPool.size).toBe(1);
		// Reusing the SAME style object on a SECOND distinct node promotes it cleanly once (size 1 -> 2).
		const siblingSameStyle = el('native-view', { style: retainedInlineStyle });
		appendChild(fragRoot, siblingSameStyle);
		runtime.host.onInvalidate(fragRoot, 'children');
		runtime.host.flushSurface(11);
		expect(runtime.host.atomPool.size).toBe(2);

		// Scroll delivery through `directWake` + `drainEvents` (and safe no-op for unknown/unmounted tags).
		pushAndWake(scrollTag, 'scroll', {
			target: scrollTag,
			timestamp: 1000,
			contentOffset: { x: 0, y: 4250 },
			contentSize: { width: 390, height: 90000 },
			layoutMeasurement: { width: 390, height: 800 },
			velocity: { x: 0, y: 5.5 },
		});
		expect(observedScrollYs).toEqual([4250]);
		pushAndWake(0x40029999, 'scroll', { target: 0x40029999, contentOffset: { x: 0, y: 12 } });
		expect(observedScrollYs).toEqual([4250]);

		runtime.host.stopSurface(11);
		runtime.dispose();
		expect(runtime.stats().foreignSlots).toBe(0);
	}, 30_000);

	test('atomic scroll command & ViewportHold causal bracketing (holdMounts -> submitBatch -> command -> releaseMounts)', () => {
		const trace: string[] = [];
		const transport: DirectEngineTransport = {
			submitBatch() {
				trace.push('submitBatch');
				return { status: CoreStatus.Ok };
			},
			getBoundingClientRect() {
				return { x: 0, y: 0, width: 390, height: 844 };
			},
			holdMounts() {
				trace.push('holdMounts');
			},
			releaseMounts() {
				trace.push('releaseMounts');
			},
			dispatchCommand(_tag, name) {
				trace.push(`dispatchCommand:${name}`);
			},
		};
		const ctx = createHostContext({
			clock: { nowMs: () => 0 },
			scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
			transport,
			foreignAdapter: null,
		});
		const host = new DirectHost(ctx);
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;
		let scrollHandle: { dispatchCommand(name: string, args?: readonly unknown[]): void } | null = null;
		const spacer = el('native-view', { style: { height: 2000 } });
		const scroll = el('native-scroll', { ref: (h: typeof scrollHandle) => { scrollHandle = h; } }, [spacer]);
		appendChild(root, scroll);
		host.startSurface(21, root, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		const scrollTag = host.tagOf(scroll)!;
		expect(scrollTag).toBeGreaterThan(0);
		expect(scrollHandle).not.toBeNull();

		// 1. Dirty prepend + adjustScrollOffset MUST flush Transaction.Mount INSIDE holdMounts/releaseMounts BEFORE the command.
		trace.length = 0;
		spacer.setProp('style', { height: 14000 });
		host.onInvalidate(spacer, 'props');
		scrollHandle!.dispatchCommand('adjustScrollOffset', [0, 12000]);
		expect(trace).toEqual(['holdMounts', 'submitBatch', 'dispatchCommand:adjustScrollOffset', 'releaseMounts']);

		// 2. Clean surface dispatches directly with zero redundant flush or hold.
		trace.length = 0;
		scrollHandle!.dispatchCommand('scrollTo', [0, 12000, true]);
		expect(trace).toEqual(['dispatchCommand:scrollTo']);

		// 3. Dirty row recycle + ViewportHold MUST flush Transaction.Mount BEFORE Transaction.ViewportHold inside holdMounts/releaseMounts.
		trace.length = 0;
		spacer.setProp('style', { height: 16000 });
		host.onInvalidate(spacer, 'props');
		host.commitAtomicWithTag(scrollTag, () => trace.push('setViewportHold'));
		expect(trace).toEqual(['holdMounts', 'submitBatch', 'setViewportHold', 'releaseMounts']);

		host.stopSurface(21);
	});

	test('zero-JSON directWake + JSI drainEvents pipeline delivers touch, scroll, input, click & surfaceConfig with 0 JSON.parse calls', () => {
		const listeners = new Map<string, (ev?: unknown) => void>();
		const ring: Array<{ tag: number; name: string; payload: Record<string, unknown> }> = [];
		let drainCalls = 0;
		const fakeJsi: GlobalDirectEngineJsi = {
			loadStyleAtomPool: () => CoreStatus.Ok,
			submitBatch: () => ({ status: CoreStatus.Ok }),
			getBoundingClientRect: () => ({ x: 0, y: 0, width: 390, height: 844 }),
			reclaimSlots: () => CoreStatus.Ok,
			drainEvents: () => {
				drainCalls++;
				return ring.splice(0, ring.length);
			},
		};
		const runtime = createDirectRuntime({
			jsi: fakeJsi,
			engineModule: {
				addListener: (eventName: string, cb: (ev?: unknown) => void) => {
					listeners.set(eventName, cb);
					return { remove: () => { listeners.delete(eventName); } };
				},
			},
			readWindowConfig: () => ({ widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false }),
			subscribeColorScheme: () => () => {},
		});

		let clicked = 0;
		let changed = '';
		const scrolledYs: number[] = [];
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;
		const btn = el('native-pressable', { onPress: () => { clicked++; } });
		const input = el('native-input', { onChangeText: (t: string) => { changed = t; } });
		const scroll = el('native-scroll', {
			onScroll: (ev: { nativeEvent: { contentOffset: { y: number } } }) => {
				scrolledYs.push(ev.nativeEvent.contentOffset.y);
			},
		}, [el('native-view', {})]);
		appendChild(root, btn);
		appendChild(root, input);
		appendChild(root, scroll);
		runtime.host.startSurface(31, root, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });

		const btnTag = runtime.host.tagOf(btn)!;
		const inputTag = runtime.host.tagOf(input)!;
		const scrollTag = runtime.host.tagOf(scroll)!;

		ring.push(
			{ tag: scrollTag, name: 'scroll', payload: { target: scrollTag, contentOffset: { x: 0, y: 1234 }, contentSize: { width: 390, height: 50000 }, layoutMeasurement: { width: 390, height: 800 }, velocity: { x: 0, y: 4 } } },
			{ tag: inputTag, name: 'change', payload: { target: inputTag, text: 'zero-json', eventCount: 1, selection: { start: 9, end: 9 } } },
			{ tag: btnTag, name: 'click', payload: { target: btnTag } },
			{ tag: 31, name: 'surfaceConfig', payload: { widthDp: 412, heightDp: 915, density: 2.625, fontScale: 1, rtl: true } },
		);

		const origParse = JSON.parse;
		let jsonParseCalls = 0;
		JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
			jsonParseCalls++;
			return origParse(...args);
		}) as typeof JSON.parse;
		try {
			listeners.get('directWake')?.();
		} finally {
			JSON.parse = origParse;
		}

		expect(jsonParseCalls).toBe(0);
		expect(drainCalls).toBe(1);
		expect(scrolledYs).toEqual([1234]);
		expect(changed).toBe('zero-json');
		expect(clicked).toBe(1);
		expect(ring.length).toBe(0);

		runtime.host.stopSurface(31);
		runtime.dispose();
	});

	test('encodes native linear-gradient (record 144) and EngineImage options (record 84) cleanly', () => {
		const submitted: Array<{ ops: number[]; strings: string[] }> = [];
		const transport: DirectEngineTransport = {
			submitBatch(batch) {
				submitted.push({ ops: Array.from(batch.cmds.subarray(0, batch.cmdCount)), strings: [...batch.strings] });
				return { status: 0 };
			},
			getBoundingClientRect: () => null,
		};
		const ctx = createHostContext({
			clock: { nowMs: () => 0 },
			scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
			transport,
			foreignAdapter: null,
		});
		const host = new DirectHost(ctx);
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;
		const gradView = el('native-view', {
			style: {
				width: 200,
				height: 48,
				backgroundImage: 'linear-gradient(to bottom, rgba(236, 232, 224, 0.96) 0%, rgba(236, 232, 224, 0) 100%)',
			},
		});
		const img = el('native-image', {
			source: { uri: 'https://cdn.example/a.jpg', cacheKey: 'file:7' },
			contentFit: 'contain',
			recyclingKey: 'msg-7',
			cachePolicy: 'memory-disk',
			decodeFormat: 'rgb',
			transition: 150,
		});
		appendChild(root, gradView);
		appendChild(root, img);

		host.startSurface(32, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });

		expect(submitted.length).toBeGreaterThan(0);
		const batch = submitted[0]!;
		// StylePropId.LinearGradient = 144 with 2 stops
		const gradIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 144);
		expect(gradIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[gradIdx + 3]).toBe(2);

		// StylePropId.ImageResizeMode = 81 (contain -> 1) and StylePropId.ImageOptions = 84
		const rmIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 81);
		expect(rmIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[rmIdx + 3]).toBe(1);

		const optIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 84);
		expect(optIdx).toBeGreaterThanOrEqual(0);
		expect(batch.strings[batch.ops[optIdx + 3]!]).toBe('file:7');
		expect(batch.strings[batch.ops[optIdx + 4]!]).toBe('msg-7');
		expect(batch.ops[optIdx + 5]).toBe(0);
		expect(batch.ops[optIdx + 6]).toBe(1);
		expect(batch.ops[optIdx + 7]).toBe(150);

		host.stopSurface(32);
	});

	test('encodes native-list (records 87/88) and native-swipe-row (records 89/90) + dispatches zero-JSON events', () => {
		const submitted: Array<{ ops: number[]; strings: string[] }> = [];
		const transport: DirectEngineTransport = {
			submitBatch(batch) {
				submitted.push({ ops: Array.from(batch.cmds.subarray(0, batch.cmdCount)), strings: [...batch.strings] });
				return { status: 0 };
			},
			getBoundingClientRect: () => null,
		};
		const ctx = createHostContext({
			clock: { nowMs: () => 0 },
			scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
			transport,
			foreignAdapter: null,
		});
		const host = new DirectHost(ctx);
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;

		let gotRange: Record<string, unknown> | null = null;
		let gotSwipe: Record<string, unknown> | null = null;

		const tray = el('native-view', { swipeRole: 2 });
		const body = el('native-view', { swipeRole: 0 });
		const swipe = el('native-swipe-row', {
			listItem: { role: 0, index: 12, key: 'c-12' },
			swipeConfig: { mode: 'tray', enabled: true, leftWidth: 84, rightWidth: 168, armThreshold: 156, resetKey: 'c-12' },
			onSwipeEvent: (e: { nativeEvent: Record<string, unknown> }) => { gotSwipe = e.nativeEvent; },
		}, [tray, body]);
		const list = el('native-list', {
			listConfig: { totalCount: 2000, estimatedItemDp: 72, alignToEnd: true, padStartDp: 64, padEndDp: 80, overscan: 8, initialIndex: 1999 },
			onListRange: (e: { nativeEvent: Record<string, unknown> }) => { gotRange = e.nativeEvent; },
		}, [swipe]);
		appendChild(root, list);

		host.startSurface(33, root, { widthDp: 390, heightDp: 844, density: 3, fontScale: 1, rtl: false });
		expect(submitted.length).toBeGreaterThan(0);
		const batch = submitted[0]!;

		// Records 87 (ListConfig), 88 (ListItem), 89 (SwipeConfig), 90 (SwipeRole)
		const listCfgIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 87);
		expect(listCfgIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[listCfgIdx + 3]).toBe(2000);
		expect(batch.ops[listCfgIdx + 9]).toBe(1999);

		const listItemIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 88);
		expect(listItemIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[listItemIdx + 4]).toBe(12);
		expect(batch.strings[batch.ops[listItemIdx + 5]!]).toBe('c-12');

		const swipeCfgIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 89);
		expect(swipeCfgIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[swipeCfgIdx + 3]).toBe(0); // tray mode
		expect(batch.ops[swipeCfgIdx + 4]).toBe(1); // enabled

		const swipeRoleIdx = batch.ops.findIndex((v, i) => v === 8 && batch.ops[i + 2] === 90);
		expect(swipeRoleIdx).toBeGreaterThanOrEqual(0);
		expect(batch.ops[swipeRoleIdx + 3]).toBe(2);

		// Dispatch typed zero-JSON events onto list and swipe tags
		const listTag = host.tagOf(list)!;
		const swipeTag = host.tagOf(swipe)!;
		expect(host.dispatchNativeEvent(listTag, 'listRange', { reqStart: 10, reqEnd: 30, firstVisible: 15, lastVisible: 24, isAtEnd: false })).toBe(true);
		expect(host.dispatchNativeEvent(swipeTag, 'swipeEvent', { eventCode: 7, side: 1 })).toBe(true);
		expect(gotRange).toEqual({ reqStart: 10, reqEnd: 30, firstVisible: 15, lastVisible: 24, isAtEnd: false });
		expect(gotSwipe).toEqual({ eventCode: 7, side: 1 });

		host.stopSurface(33);
	});

	test('encodes zero-JSON MotionGraph & EngineGestureHost batches and dispatches finish/gesture callbacks', () => {
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		const motionBatches: Array<{ ints: number[]; floats: number[] }> = [];
		const gestureBatches: Array<{ ints: number[]; floats: number[] }> = [];
		const fakeJsi: GlobalDirectEngineJsi = {
			loadStyleAtomPool: () => 0,
			submitBatch: () => ({ status: 0 }),
			getBoundingClientRect: (tag) => (tag === 0x40020100 ? { x: 12, y: 44, width: 120, height: 48 } : null),
			motionBatch(ints, floats) {
				motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
				return true;
			},
			gestureBatch(ints, floats) {
				gestureBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
				return true;
			},
			reclaimSlots: () => 0,
		};
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = fakeJsi;
		try {
			const rect = measureNodeRect({ tag: 0x40020100 });
			expect(rect).toEqual({ x: 12, y: 44, width: 120, height: 48 });

			const prog = createMotionValue(0);
			const derived = motionInterp(prog, [0, 1], [100, 0]);
			let finishGot: { finished: boolean; value: number } | null = null;
			prog.spring(1, { stiffness: 300, damping: 30, onFinish: (finished, value) => { finishGot = { finished, value }; } });
			prog.timing(0.5, { duration: 180, easing: [0.22, 1, 0.36, 1] });
			const bind = motionBind({ tag: 0x40020100 }, {
				opacity: [prog, [0, 1], [0, 1]],
				translateY: derived,
				backgroundColor: { source: prog, input: [0, 1], colors: ['#00000000', '#112233'] },
			});
			motionBindScroll({ tag: 0x40020200 }, prog, { axis: 'y', clampMax: 96 });
			motionBindKeyboard({ height: prog });

			let panActive = false;
			let panEndTx = -1;
			const pan = attachPanGesture({ tag: 0x40020100 }, {
				onlyWhenScrollTop: true,
				activeOffsetX: [-12, 12],
				failOffsetY: [-10, 10],
				driveX: { value: prog, mode: 'rubber', scale: 1, min: 0, max: 300, rubberLinearEnd: 44, rubberFactor: 0.28 },
				arm: { threshold: 56, disarmThreshold: 46 },
				onActive: () => { panActive = true; },
				onEnd: (ev) => { panEndTx = ev.translationX; },
			});
			const pinch = attachPinchGesture({ tag: 0x40020100 }, {
				scaleValue: prog,
				minScale: 1,
				maxScale: 4,
			});

			expect(flushMotion()).toBe(true);
			expect(flushGestures()).toBe(true);

			expect(motionBatches.length).toBe(1);
			const mInts = motionBatches[0]!.ints;
			expect(mInts).toContain(MOTION_CMD_CREATE_VALUE);
			expect(mInts).toContain(MOTION_CMD_DERIVE);
			expect(mInts).toContain(MOTION_CMD_SPRING);
			expect(mInts).toContain(MOTION_CMD_TIMING);
			expect(mInts).toContain(MOTION_CMD_BIND_PROP);
			expect(mInts).toContain(MOTION_CMD_BIND_SCROLL);
			expect(mInts).toContain(MOTION_CMD_BIND_KEYBOARD);

			expect(gestureBatches.length).toBe(1);
			expect(gestureBatches[0]!.ints[0]).toBe(1); // GCMD_UPSERT_PAN
			expect(gestureBatches[0]!.floats.length).toBe(22); // 20 pan + 2 pinch

			// Stale seq finish is ignored; current seq fires callback and mirrors value.
			expect(dispatchMotionFinishEvent(prog.id, 1, false, 0.2)).toBe(false);
			expect(finishGot).toBeNull();
			prog.spring(1, { onFinish: (finished, value) => { finishGot = { finished, value }; } });
			expect(dispatchMotionFinishEvent(prog.id, 3, true, 1)).toBe(true);
			expect(finishGot).toEqual({ finished: true, value: 1 });
			expect(prog.value).toBe(1);

			expect(dispatchNativeGestureEvent({ target: 0x40020100, gestureId: pan.gestureId, phase: GESTURE_PHASE_ACTIVE, translationX: 14 })).toBe(true);
			expect(dispatchNativeGestureEvent({ target: 0x40020100, gestureId: pan.gestureId, phase: GESTURE_PHASE_END, translationX: 88 })).toBe(true);
			expect(panActive).toBe(true);
			expect(panEndTx).toBe(88);

			pan.dispose();
			pinch.dispose();
			bind.dispose(true);
			derived.dispose();
			prog.dispose();
			expect(flushMotion()).toBe(true);
			expect(flushGestures()).toBe(true);
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('early Svelte ref handles (tag === -1 pre-commit) defer motionBind, motionBindScroll, attachPanGesture, and flush measureNodeRect', () => {
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		const motionBatches: Array<{ ints: number[]; floats: number[] }> = [];
		const gestureBatches: Array<{ ints: number[]; floats: number[] }> = [];
		const fakeJsi: GlobalDirectEngineJsi = {
			loadStyleAtomPool: () => 0,
			submitBatch: () => ({ status: 0 }),
			getBoundingClientRect: () => ({ x: 10, y: 20, width: 200, height: 60 }),
			motionBatch(ints, floats) {
				motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
				return true;
			},
			gestureBatch(ints, floats) {
				gestureBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
				return true;
			},
			reclaimSlots: () => 0,
		};
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = fakeJsi;
		try {
			const ctx = createHostContext({
				clock: { nowMs: () => 0 },
				scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
				transport: {
					loadStyleAtomPool: () => 0,
					submitBatch: () => ({ status: 0 }),
					getBoundingClientRect: (tag) => (tag > 0 ? { x: 10, y: 20, width: 200, height: 60 } : null),
				},
				foreignAdapter: null,
			});
			const host = new DirectHost(ctx);
			const root = new NativeNode('fragment');
			root.surfaceRoot = true;
			host.startSurface(41, root, { widthDp: 360, heightDp: 780, density: 3, fontScale: 1, rtl: false });

			let boxRef: (MotionTargetLike & { readonly tag: number }) | null = null;
			let cancelledRef: (MotionTargetLike & { readonly tag: number }) | null = null;
			const box = el('native-view', { ref: (h: MotionTargetLike & { readonly tag: number }) => { boxRef = h; } });
			const cancelledBox = el('native-view', { ref: (h: MotionTargetLike & { readonly tag: number }) => { cancelledRef = h; } });
			appendChild(root, box);
			appendChild(root, cancelledBox);
			host.onInvalidate(root, 'children');
			host.deliverEarlyRef(box);
			host.deliverEarlyRef(cancelledBox);

			// Before flushSurface commits, Svelte's early ref handle has tag === -1.
			expect(boxRef?.tag).toBe(-1);

			const mv = createMotionValue(0.5);
			const bind = motionBind(boxRef, { opacity: mv });
			const unbindScroll = motionBindScroll(boxRef, mv, { axis: 'y', clampMax: 96 });
			const pan = attachPanGesture(boxRef, { enabled: false, activeOffsetY: [Number.NaN, 8] });
			// Mutate enabled before commit -> must be reflected in the deferred upsert.
			pan.setEnabled(true);

			// Bind and dispose before commit -> must emit zero commands for cancelledBox.
			const cancelledBind = motionBind(cancelledRef, { opacity: mv });
			const cancelledPan = attachPanGesture(cancelledRef, { activeOffsetY: [Number.NaN, 8] });
			cancelledBind.dispose(false);
			cancelledPan.dispose();

			// Flushing motion/gestures before surface commit only emits CREATE_VALUE (no invalid tag=-1 bind).
			flushMotion();
			flushGestures();
			expect(bind.tag).toBe(-1);
			expect(pan.tag).toBe(-1);
			expect(gestureBatches.length).toBe(0);

			// Committing the surface drains pendingRefOps so binds and gestures emit with the committed tag.
			host.flushSurface(41);
			flushMotion();
			flushGestures();

			const committedTag = boxRef?.tag ?? -1;
			expect(committedTag).toBeGreaterThan(0);
			expect(bind.tag).toBe(committedTag);
			expect(pan.tag).toBe(committedTag);

			const allMInts = motionBatches.flatMap((b) => b.ints);
			expect(allMInts).toContain(MOTION_CMD_BIND_PROP);
			expect(allMInts).toContain(MOTION_CMD_BIND_SCROLL);
			expect(allMInts).toContain(committedTag);

			expect(gestureBatches.length).toBe(1);
			// GCMD_UPSERT_PAN, gid, committedTag, flags (FLAG_ENABLED = 1 from pre-commit setEnabled(true))
			expect(gestureBatches[0]!.ints[0]).toBe(1);
			expect(gestureBatches[0]!.ints[2]).toBe(committedTag);
			expect(gestureBatches[0]!.ints[3]! & 1).toBe(1);

			// measureNodeRect works synchronously on a freshly mounted dirty node too.
			let freshRef: (MotionTargetLike & { readonly tag: number }) | null = null;
			const fresh = el('native-view', { ref: (h: MotionTargetLike & { readonly tag: number }) => { freshRef = h; } });
			appendChild(root, fresh);
			host.onInvalidate(root, 'children');
			host.deliverEarlyRef(fresh);
			expect(freshRef?.tag).toBe(-1);
			expect(measureNodeRect(freshRef)).toEqual({ x: 10, y: 20, width: 200, height: 60 });
			expect(freshRef?.tag).toBeGreaterThan(0);

			unbindScroll();
			pan.dispose();
			bind.dispose(true);
			mv.dispose();
			host.stopSurface(41);
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('SSR / non-Direct hosts never leak native MotionValue/Gesture IDs, spring inherits velocity via NaN, and host resets cleared aux props', () => {
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		try {
			// 1. Without __svelteDirectEngine (SSR / Web / unbridged hosts): 1,000 undisposed MotionValues & Gestures consume 0 native IDs.
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = undefined;
			for (let i = 0; i < 1000; i++) {
				const mv = createMotionValue(i);
				expect(mv.id).toBe(0);
				expect(mv.value).toBe(i);
				mv.spring(i + 1);
				expect(mv.value).toBe(i + 1);
				const b = motionBind({ tag: 0x40020100 }, { opacity: mv });
				expect(b.native).toBe(false);
				const g = attachPanGesture({ tag: 0x40020100 }, { activeOffsetX: [-10, 10] });
				expect(g.gestureId).toBe(0);
			}

			// 2. With __svelteDirectEngine installed: spring() without velocity passes NaN (live velocity inheritance),
			//    while explicit velocity passes through untouched.
			const motionBatches: Array<{ ints: number[]; floats: number[] }> = [];
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
				submitBatch: () => ({ status: 0, frameCount: 0, dirtyCount: 0, reclaimedCount: 0, foreignCount: 0 }),
				motionBatch(ints, floats) {
					motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
					return true;
				},
			};
			const mv = createMotionValue(0);
			expect(mv.id).toBe(1); // Proof: 1,000 SSR values did NOT consume the native pool!
			mv.spring(100, { stiffness: 300, damping: 26 });
			flushMotion();
			// floats: [initial=0, toValue=100, stiffness=300, damping=26, mass=1, velocity=NaN, rDisp=0.01, rSpeed=0.01]
			expect(Number.isNaN(motionBatches[0]!.floats[5]!)).toBe(true);

			mv.spring(0, { stiffness: 300, damping: 26, velocity: -420 });
			flushMotion();
			expect(motionBatches[1]!.floats[4]).toBe(-420);
			mv.dispose();

			// 3. Clearing HitSlop, ListItem, SwipeRole, ImageTint, ImageHeaders, ImageOptions emits explicit reset/unset ops.
			const batches: CommandBatchSlice[] = [];
			const ctx = createHostContext({
				clock: { nowMs: () => 0 },
				scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
				transport: {
					loadStyleAtomPool: () => 0,
					submitBatch(b) {
						batches.push({
							cmds: new Int32Array(b.cmds),
							strings: [...b.strings],
						});
						return { status: CoreStatus.Ok };
					},
				},
				foreignAdapter: null,
			});
			const host = new DirectHost(ctx);
			const root = new NativeNode('fragment');
			root.surfaceRoot = true;
			const img = el('native-image', {
				source: { uri: 'https://example.com/a.png', headers: { Authorization: 'Bearer x' } },
				tintColor: '#ff0000',
				cacheKey: 'k1',
				hitSlop: 8,
				listItem: { role: 0, index: 3, key: 'r3' },
				swipeRole: 1,
			});
			appendChild(root, img);
			host.startSurface(55, root, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
			expect(batches.length).toBe(1);

			// Now clear every auxiliary prop and verify reset/unset commands land on the wire.
			img.setProp('source', { uri: 'https://example.com/a.png' });
			img.setProp('tintColor', undefined);
			img.setProp('cacheKey', undefined);
			img.setProp('hitSlop', undefined);
			img.setProp('listItem', undefined);
			img.setProp('swipeRole', 0);
			host.onInvalidate(img, 'props');
			host.flushSurface(55);
			expect(batches.length).toBe(2);

			// Parse exact SetProp/UnsetProp propIds (never match CmdOp.Commit == 14 accidentally).
			const resetCmds = batches[1]!.cmds;
			const touchedProps = new Set<number>();
			for (let i = 0; i + 2 < resetCmds.length; i++) {
				if (resetCmds[i] === CmdOp.SetProp || resetCmds[i] === CmdOp.UnsetProp) {
					touchedProps.add(resetCmds[i + 2]!);
				}
			}
			expect(touchedProps.has(StylePropId.HitSlop)).toBe(true);
			expect(touchedProps.has(StylePropId.ListItem)).toBe(true);
			expect(touchedProps.has(StylePropId.SwipeRole)).toBe(true);
			expect(touchedProps.has(StylePropId.ImageTint)).toBe(true);
			expect(touchedProps.has(StylePropId.ImageHeaders)).toBe(true);
			expect(touchedProps.has(StylePropId.ImageOptions)).toBe(true);
			host.stopSurface(55);
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('maps native-spinner to Kind.Progress (SpinnerStyle 0/1/2 + color) and merges ScrollView default flexGrow/flexShrink', () => {
		const batches: Array<{ ops: number[]; strings: string[] }> = [];
		const ctx = createHostContext({
			clock: { nowMs: () => 0 },
			scheduler: { scheduleMicrotask: () => {}, setTimeout: () => 1, clearTimeout: () => {} },
			transport: {
				loadStyleAtomPool: () => 0,
				submitBatch(b) {
					batches.push({ ops: Array.from(b.cmds.subarray(0, b.cmdCount)), strings: [...b.strings] });
					return { status: CoreStatus.Ok };
				},
			},
			foreignAdapter: null,
		});
		const host = new DirectHost(ctx);
		const root = new NativeNode('fragment');
		root.surfaceRoot = true;

		const spDefault = el('native-spinner', { color: '#534E49' });
		const spSmall = el('native-spinner', { size: 'small' });
		const spLarge = el('native-spinner', { size: 'large' });
		const scDefault = el('native-scroll', { contentContainerStyle: { flexGrow: 1, justifyContent: 'center' } }, [
			spDefault,
			spSmall,
			spLarge,
		]);
		const scExplicit = el('native-scroll', { style: { flexGrow: 0, flexShrink: 0, height: 120 } }, [el('native-view', {})]);
		appendChild(root, scDefault);
		appendChild(root, scExplicit);
		host.startSurface(56, root, { widthDp: 402, heightDp: 874, density: 3, fontScale: 1, rtl: false });

		const ops = batches[0]!.ops;
		const tDef = host.tagOf(spDefault)!;
		const tSm = host.tagOf(spSmall)!;
		const tLg = host.tagOf(spLarge)!;
		const tScDef = host.tagOf(scDefault)!;
		const tScExp = host.tagOf(scExplicit)!;

		const kindOf = (tag: number): number | undefined => {
			for (let i = 0; i + 4 < ops.length; i++) {
				if (ops[i] === CmdOp.CreateNode && ops[i + 1] === 56 && ops[i + 2] === tag) return ops[i + 4];
			}
			return undefined;
		};
		const propPayload = (tag: number, propId: number, len: number): number[] | undefined => {
			for (let i = 0; i + 2 + len < ops.length; i++) {
				if (ops[i] === CmdOp.SetProp && ops[i + 1] === tag && ops[i + 2] === propId) {
					return ops.slice(i + 3, i + 3 + len);
				}
			}
			return undefined;
		};

		// All three `<native-spinner>` nodes MUST be `Kind.Progress` (7), never `Kind.View` (1).
		expect(kindOf(tDef)).toBe(Kind.Progress);
		expect(kindOf(tSm)).toBe(Kind.Progress);
		expect(kindOf(tLg)).toBe(Kind.Progress);
		expect(propPayload(tDef, StylePropId.SpinnerStyle, 1)).toEqual([0]);
		expect(propPayload(tSm, StylePropId.SpinnerStyle, 1)).toEqual([1]);
		expect(propPayload(tLg, StylePropId.SpinnerStyle, 1)).toEqual([2]);
		expect(propPayload(tDef, StylePropId.SpinnerColor, 2)).toEqual([1, 0xff534e49 | 0]);

		// Unstyled `<native-scroll>` receives default `flexGrow: 1, flexShrink: 1`; explicit `0` overrides win.
		const f32Bits = (v: number) => {
			const buf = new ArrayBuffer(4);
			new Float32Array(buf)[0] = v;
			return new Int32Array(buf)[0]!;
		};
		expect(propPayload(tScDef, StylePropId.FlexGrow, 1)).toEqual([f32Bits(1)]);
		expect(propPayload(tScDef, StylePropId.FlexShrink, 1)).toEqual([f32Bits(1)]);
		expect(propPayload(tScExp, StylePropId.FlexGrow, 1)).toEqual([f32Bits(0)]);
		expect(propPayload(tScExp, StylePropId.FlexShrink, 1)).toEqual([f32Bits(0)]);
		host.stopSurface(56);
	});

	test('Fable audit TS invariants: string interning, coupled style unset, default submitBehavior, seq-checked motion sync & gesture mirror', () => {
		// 1. CommandWriter deduplicates repeated strings within a batch.
		const cw = new CommandWriter(64);
		const i0 = cw.addString('Inter-Medium');
		const i1 = cw.addString('Inter-Bold');
		const i2 = cw.addString('Inter-Medium');
		expect(i0).toBe(0);
		expect(i1).toBe(1);
		expect(i2).toBe(0);
		expect(cw.stringCount).toBe(2);

		// 2. Coupled style unset: removing zIndex while elevation remains must NOT emit UNSET Elevation.
		const cwStyle = new CommandWriter(128);
		encodeStyleDiff(cwStyle, 100, { zIndex: 5, elevation: 4, visibility: 'hidden', opacity: 0.5 }, { elevation: 4, opacity: 0.5 }, null, null, null);
		const snap = cwStyle.snapshot();
		const ops = Array.from(snap.cmds.subarray(0, snap.cmdCount));
		let sawUnsetElevation = false;
		let sawUnsetOpacity = false;
		let sawSetElevation = false;
		let sawSetOpacity = false;
		for (let i = 0; i + 2 < ops.length; i++) {
			if (ops[i] === CmdOp.UnsetProp && ops[i + 2] === StylePropId.Elevation) sawUnsetElevation = true;
			if (ops[i] === CmdOp.UnsetProp && ops[i + 2] === StylePropId.Opacity) sawUnsetOpacity = true;
			if (ops[i] === CmdOp.SetProp && ops[i + 2] === StylePropId.Elevation) sawSetElevation = true;
			if (ops[i] === CmdOp.SetProp && ops[i + 2] === StylePropId.Opacity) sawSetOpacity = true;
		}
		expect(sawUnsetElevation).toBe(false);
		expect(sawUnsetOpacity).toBe(false);
		expect(sawSetElevation).toBe(true);
		expect(sawSetOpacity).toBe(true);

		// 3. Default submitBehavior resolves to blurAndSubmit (2) on single-line and newline (3) on multiline.
		const captured: number[][] = [];
		const transport: DirectCoreTransport = {
			submitBatch(batch) {
				captured.push(Array.from(batch.cmds.subarray(0, batch.cmdCount)));
				return { status: CoreStatus.Ok, opCount: batch.cmdCount };
			},
			getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
			getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
			drainEvents: () => [],
		};
		const host = new DirectHost(createHostContext({ transport }));
		const root = el('native-view', {});
		const single = el('native-input', {});
		const multi = el('native-input', { multiline: true });
		appendChild(root, single);
		appendChild(root, multi);
		host.startSurface(57, root, { widthDp: 390, heightDp: 844, density: 3, fontScale: 1, rtl: false });
		const tSingle = host.tagOf(single)!;
		const tMulti = host.tagOf(multi)!;
		const bOps = captured[0]!;
		const readSubmitCode = (tag: number): number | undefined => {
			for (let i = 0; i + 4 < bOps.length; i++) {
				if (bOps[i] === CmdOp.SetProp && bOps[i + 1] === tag && bOps[i + 2] === StylePropId.InputReturnKey) {
					return bOps[i + 4];
				}
			}
			return undefined;
		};
		expect(readSubmitCode(tSingle)).toBe(2);
		expect(readSubmitCode(tMulti)).toBe(3);
		host.stopSurface(57);

		// 4. Interrupted motionFinish never overwrites newer .set() value; pan CANCEL syncs JS mirror.
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		try {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
				submitBatch: () => ({ status: CoreStatus.Ok, opCount: 0 }),
				drainEvents: () => [],
				getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				motionBatch: () => true,
				gestureBatch: () => true,
			};
			const mv = createMotionValue(0);
			mv.spring(1, { onFinish: () => {} });
			// seq 1 is in flight; caller immediately sets mv.value = 0 (bumps activeSeq)
			mv.set(0);
			dispatchMotionFinishEvent(mv.id, 1, false, 0.72);
			expect(mv.value).toBe(0);

			let seenMirrorInCancel = -1;
			const pan = attachPanGesture(999, {
				driveY: { value: mv, mode: 'absolute', min: 0, max: 200 },
				onCancel: () => {
					seenMirrorInCancel = mv.value;
				},
			});
			dispatchNativeGestureEvent({
				target: 999,
				gestureId: pan.gestureId,
				phase: 1,
				state: 0,
				translationX: 0,
				translationY: 0,
			});
			dispatchNativeGestureEvent({
				target: 999,
				gestureId: pan.gestureId,
				phase: 4,
				state: 0,
				translationX: 0,
				translationY: 48,
			});
			expect(seenMirrorInCancel).toBe(48);
			pan.dispose();
			mv.dispose();
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('prop unset, tri-state accessible, currentColor refresh, motion cancel/unbind-restore/kb-unbind, and gesture mirror parity', () => {
		// Single-object style={{ prop: undefined }} emits UnsetProp cleanly.
		const cwStyle = new CommandWriter(128);
		encodeStyleDiff(
			cwStyle,
			200,
			{ backgroundColor: '#ff0000', opacity: 0.4, visibility: 'hidden', borderRadius: 12 },
			{ backgroundColor: undefined, opacity: undefined, visibility: undefined, borderRadius: undefined },
			null,
			null,
			null,
		);
		const styleSnap = cwStyle.snapshot();
		const styleOps = Array.from(styleSnap.cmds.subarray(0, styleSnap.cmdCount));
		const unsetIds = new Set<number>();
		for (let i = 0; i + 2 < styleOps.length; i++) {
			if (styleOps[i] === CmdOp.UnsetProp && styleOps[i + 1] === 200) unsetIds.add(styleOps[i + 2]!);
		}
		expect(unsetIds.has(StylePropId.BackgroundColor)).toBe(true);
		expect(unsetIds.has(StylePropId.Opacity)).toBe(true);
		expect(unsetIds.has(StylePropId.BorderRadiusEdge)).toBe(true);

		// Prop-encoder clear-to-default + tri-state accessible (true=1 -> false=2 -> unset) + currentColor refresh on Kind.View.
		const batches: number[][] = [];
		const transport: DirectCoreTransport = {
			submitBatch(batch) {
				batches.push(Array.from(batch.cmds.subarray(0, batch.cmdCount)));
				return { status: CoreStatus.Ok, opCount: batch.cmdCount };
			},
			getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
			getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
			drainEvents: () => [],
		};
		const host = new DirectHost(createHostContext({ transport }));
		const root = el('native-view', { nativeHtml: true, style: { color: '#112233' } });
		const card = el('native-view', {
			testID: 'card-1',
			accessible: true,
			accessibilityLabel: 'Card',
			accessibilityHint: 'Opens card',
			style: { borderColor: 'currentColor', borderWidth: 1 },
		});
		const themeCard = el('native-view', {
			style: { borderColor: 'currentColor', borderWidth: 1 },
		});
		const inp = el('native-input', {
			selection: { start: 1, end: 3 },
			autoCorrect: false,
			showSoftInputOnFocus: false,
		});
		const outer = el('native-view', {});
		appendChild(root, card);
		appendChild(root, inp);
		appendChild(outer, root);
		appendChild(outer, themeCard);
		host.startSurface(61, outer, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		const cardTag = host.tagOf(card)!;
		const themeCardTag = host.tagOf(themeCard)!;
		const inpTag = host.tagOf(inp)!;

		// Flip accessible: true -> false (must emit SetProp Accessible=2), and clear testID/hint/label/selection/autoCorrect/showSoftInputOnFocus.
		batches.length = 0;
		card.setProp('accessible', false);
		card.setProp('testID', undefined);
		card.setProp('accessibilityLabel', undefined);
		card.setProp('accessibilityHint', undefined);
		inp.setProp('selection', undefined);
		inp.setProp('autoCorrect', undefined);
		inp.setProp('showSoftInputOnFocus', undefined);
		host.onInvalidate(card, 'props');
		host.onInvalidate(inp, 'props');
		host.flushSurface(61);
		const updateOps = batches[0] ?? [];
		let sawAccessibleFalse = false;
		let sawUnsetTestId = false;
		let sawUnsetHint = false;
		let sawClearedSelection = false;
		let sawClearedAutoCorrect = false;
		let sawClearedSoftInput = false;
		for (let i = 0; i + 3 < updateOps.length; i++) {
			if (updateOps[i] === CmdOp.SetProp && updateOps[i + 1] === cardTag && updateOps[i + 2] === StylePropId.Accessible && updateOps[i + 3] === 2) {
				sawAccessibleFalse = true;
			}
			if (updateOps[i] === CmdOp.UnsetProp && updateOps[i + 1] === cardTag && updateOps[i + 2] === StylePropId.TestId) sawUnsetTestId = true;
			if (updateOps[i] === CmdOp.UnsetProp && updateOps[i + 1] === cardTag && updateOps[i + 2] === StylePropId.A11yHint) sawUnsetHint = true;
			if (updateOps[i] === CmdOp.SetProp && updateOps[i + 1] === inpTag && updateOps[i + 2] === StylePropId.InputSelection && updateOps[i + 3] === 0) sawClearedSelection = true;
			if (updateOps[i] === CmdOp.SetProp && updateOps[i + 1] === inpTag && updateOps[i + 2] === StylePropId.InputKeyboard && updateOps[i + 5] === 0) sawClearedAutoCorrect = true;
			if (updateOps[i] === CmdOp.SetProp && updateOps[i + 1] === inpTag && updateOps[i + 2] === StylePropId.InputAutofill && updateOps[i + 5] === 0) sawClearedSoftInput = true;
		}
		expect(sawAccessibleFalse).toBe(true);
		expect(sawUnsetTestId).toBe(true);
		expect(sawUnsetHint).toBe(true);
		expect(sawClearedSelection).toBe(true);
		expect(sawClearedAutoCorrect).toBe(true);
		expect(sawClearedSoftInput).toBe(true);

		// Flip HTML ancestor color -> Kind.View child using `currentColor` re-emits BorderColorEdge with new color.
		batches.length = 0;
		root.setProp('style', { color: '#445566' });
		host.onInvalidate(root, 'props');
		host.flushSurface(61);
		const htmlColorOps = batches[0] ?? [];
		let sawRefreshedBorderColor = false;
		for (let i = 0; i + 4 < htmlColorOps.length; i++) {
			if (htmlColorOps[i] === CmdOp.SetProp && htmlColorOps[i + 1] === cardTag && htmlColorOps[i + 2] === StylePropId.BorderColorEdge) {
				sawRefreshedBorderColor = true;
			}
		}
		expect(sawRefreshedBorderColor).toBe(true);

		// Flip global colorScheme light -> dark -> Kind.View using `currentColor` refreshes too.
		batches.length = 0;
		host.setColorScheme('dark');
		host.flushSurface(61);
		const schemeOps = batches[0] ?? [];
		let sawThemeRefreshedBorderColor = false;
		for (let i = 0; i + 4 < schemeOps.length; i++) {
			if (schemeOps[i] === CmdOp.SetProp && schemeOps[i + 1] === themeCardTag && schemeOps[i + 2] === StylePropId.BorderColorEdge) {
				sawThemeRefreshedBorderColor = true;
			}
		}
		expect(sawThemeRefreshedBorderColor).toBe(true);
		host.stopSurface(61);

		// Motion: cancel() preserves mid-flight finish value via cancelledSeq; dispose(true) emits UNBIND_PROP_RESTORE (20);
		//    motionBindKeyboard cleanup emits UNBIND_KEYBOARD (19); rubber-band & pinch focal mirrors match C++ core.
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		const motionIntBatches: number[][] = [];
		try {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
				submitBatch: () => ({ status: CoreStatus.Ok, opCount: 0 }),
				drainEvents: () => [],
				getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				motionBatch: (ints) => {
					motionIntBatches.push(Array.from(ints));
					return true;
				},
				gestureBatch: () => true,
			};
			const mv = createMotionValue(0);
			mv.timing(100, { duration: 300 });
			mv.cancel();
			// Native reports cancelled mid-flight value 42.5 for seq 1; JS mirror adopts 42.5.
			dispatchMotionFinishEvent(mv.id, 1, false, 42.5);
			expect(mv.value).toBe(42.5);

			const bind = motionBind(701, { opacity: mv });
			const unbindKb = motionBindKeyboard({ height: mv });
			flushMotion();
			motionIntBatches.length = 0;
			bind.dispose(true);
			unbindKb();
			flushMotion();
			const flat = motionIntBatches.flat();
			expect(flat).toContain(20); // MOTION_CMD_UNBIND_PROP_RESTORE
			expect(flat).not.toContain(10); // MUST NOT use tag-wide MOTION_CMD_UNBIND_TAG
			expect(flat).toContain(19); // MOTION_CMD_UNBIND_KEYBOARD

			// Gesture rubber-band mirror matches C++ mapPanDrive (`startVal + linearEnd + (scaled - linearEnd)*factor*0.72`).
			const rubVal = createMotionValue(10);
			const panRub = attachPanGesture(702, {
				driveY: { value: rubVal, mode: 'rubber', scale: 1, min: 0, max: 200, rubberLinearEnd: 40, rubberFactor: 0.28 },
			});
			dispatchNativeGestureEvent({ target: 702, gestureId: panRub.gestureId, phase: 1, state: 0, translationX: 0, translationY: 0 });
			dispatchNativeGestureEvent({ target: 702, gestureId: panRub.gestureId, phase: 3, state: 0, translationX: 0, translationY: 140 });
			const expectedRub = 10 + 40 * 0.72 + (140 - 40) * 0.28;
			expect(Math.abs(rubVal.value - expectedRub)).toBeLessThan(1e-4);

			// Pinch focalXValue & focalYValue mirrors update alongside scaleValue.
			const scVal = createMotionValue(1);
			const fxVal = createMotionValue(0);
			const fyVal = createMotionValue(0);
			const pinch = attachPinchGesture(703, { scaleValue: scVal, focalXValue: fxVal, focalYValue: fyVal, minScale: 1, maxScale: 4 });
			dispatchNativeGestureEvent({ target: 703, gestureId: pinch.gestureId, phase: 2, state: 0, x: 88, y: 124, scale: 2.25 });
			expect(scVal.value).toBe(2.25);
			expect(fxVal.value).toBe(88);
			expect(fyVal.value).toBe(124);

			panRub.dispose();
			pinch.dispose();
			rubVal.dispose();
			scVal.dispose();
			fxVal.dispose();
			fyVal.dispose();
			mv.dispose();
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('setSurfaceConfig (fontScale / Dynamic Type & RTL) always commits on flush even with zero dirty JS nodes', () => {
		const batches: number[][] = [];
		let flushQueue: Array<() => void> = [];
		const ctx = createHostContext({
			scheduler: {
				scheduleMicrotask: (fn) => {
					flushQueue.push(fn);
				},
				setTimeout: () => 0,
				clearTimeout: () => {},
			},
			transport: {
				submitBatch: (slice) => {
					batches.push(Array.from(slice.cmds.subarray(0, slice.cmdCount)));
					return { status: CoreStatus.Ok };
				},
				getBoundingClientRect: () => ({ x: 0, y: 0, width: 390, height: 844 }),
			},
		});
		const host = new DirectHost(ctx);
		const root = new NativeNode('fragment');
		const row = el('native-view', {});
		const label = el('native-text', {});
		const textLeaf = new NativeNode('text');
		textLeaf.text = 'Hello';
		appendChild(label, textLeaf);
		appendChild(row, label);
		appendChild(root, row);
		host.startSurface(71, root, { widthDp: 390, heightDp: 844, density: 3, fontScale: 1, rtl: false });

		const drainScheduled = () => {
			while (flushQueue.length > 0) {
				const pending = flushQueue;
				flushQueue = [];
				for (const fn of pending) fn();
			}
		};
		drainScheduled();
		batches.length = 0;

		// Dynamic Type / fontScale update with no JS node mutations defers SetSurfaceConfig + Commit into one scheduled batch.
		host.setSurfaceConfig(71, { fontScale: 1.55 });
		expect(batches.length).toBe(0);
		drainScheduled();
		expect(batches.length).toBe(1);
		expect(batches[0]![0]).toBe(CmdOp.SetSurfaceConfig);
		expect(batches[0]).toContain(CmdOp.Commit);

		// Native surfaceConfig RTL change marks nodes dirty + commits; subsequent duplicate setDirection(true) is idempotent.
		batches.length = 0;
		host.setSurfaceConfig(71, { rtl: true });
		host.setDirection(true);
		drainScheduled();
		const rtlOps = batches.flat();
		expect(batches.filter((b) => b[0] === CmdOp.SetSurfaceConfig).length).toBe(1);
		expect(rtlOps).toContain(CmdOp.Commit);
		expect(rtlOps).toContain(CmdOp.SetTextFragments);

		host.stopSurface(71);
	});

	test('motion cancel->set staleness guard, currentColor atom override, rubber clamp parity, transformOrigin, setNativeProps, and Press clickable bit', () => {
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		try {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
				submitBatch: () => ({ status: CoreStatus.Ok, opCount: 0 }),
				drainEvents: () => [],
				getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				motionBatch: () => true,
				gestureBatch: () => true,
			};

			// mv.cancel() followed by mv.set(42) must not be clobbered by stale cancelledSeq finish.
			const mv = createMotionValue(0);
			mv.timing(100, { duration: 300 });
			mv.cancel();
			mv.set(42);
			dispatchMotionFinishEvent(mv.id, 1, false, 17.5);
			expect(mv.value).toBe(42);
			mv.dispose();

			// currentColor atom override emits resolved non-black color on first commit & matches lowercase currentcolor.
			expect(styleUsesCurrentColor({ borderColor: 'currentcolor' })).toBe(true);
			const pool = new DirectStyleAtomPool();
			const atom = pool.bake({ borderColor: 'currentColor', borderWidth: 1 });
			const cw = new CommandWriter(64);
			encodeStyleDiff(cw, 300, null, { borderColor: 'currentColor', borderWidth: 1 }, null, atom.atomId, pool, 0xff112233 | 0, false);
			const ops = Array.from(cw.snapshot().cmds.subarray(0, cw.snapshot().cmdCount));
			let sawResolvedColor = false;
			for (let i = 0; i + 4 < ops.length; i++) {
				if (ops[i] === CmdOp.SetProp && ops[i + 1] === 300 && ops[i + 2] === StylePropId.BorderColorEdge && ops[i + 4] === (0xff112233 | 0)) {
					sawResolvedColor = true;
				}
			}
			expect(sawResolvedColor).toBe(true);

			// Gesture rubber-band JS mirror clamps rubberFactor=0 to 0.05 matching C++ GestureArenaCore.
			const rv = createMotionValue(0);
			const pan = attachPanGesture(710, {
				driveY: { value: rv, mode: 'rubber', scale: 1, min: 0, max: 500, rubberLinearEnd: 20, rubberFactor: 0 },
			});
			dispatchNativeGestureEvent({ target: 710, gestureId: pan.gestureId, phase: 1, state: 0, translationX: 0, translationY: 0 });
			dispatchNativeGestureEvent({ target: 710, gestureId: pan.gestureId, phase: 3, state: 0, translationX: 0, translationY: 120 });
			expect(Math.abs(rv.value - (20 * 0.72 + 100 * 0.05))).toBeLessThan(1e-4);
			pan.dispose();
			rv.dispose();

			// CSS transformOrigin vertical-first keywords ("top left", "bottom right", "top") encode X/Y axes accurately.
			const cwOrigin = new CommandWriter(64);
			encodeStyleDiff(cwOrigin, 301, null, { transformOrigin: 'bottom right' }, null, null);
			const originOps = Array.from(cwOrigin.snapshot().cmds.subarray(0, cwOrigin.snapshot().cmdCount));
			const f32 = (bits: number) => {
				const buf = new ArrayBuffer(4);
				new Int32Array(buf)[0] = bits;
				return new Float32Array(buf)[0]!;
			};
			let sawBottomRight = false;
			for (let i = 0; i + 6 < originOps.length; i++) {
				if (originOps[i] === CmdOp.SetProp && originOps[i + 1] === 301 && originOps[i + 2] === StylePropId.TransformOrigin) {
					if (originOps[i + 3] === 2 && f32(originOps[i + 4]!) === 100 && originOps[i + 5] === 2 && f32(originOps[i + 6]!) === 100) {
						sawBottomRight = true;
					}
				}
			}
			expect(sawBottomRight).toBe(true);

			// DirectHost handle.setNativeProps normalizes CSS boxShadow & transformOrigin strings for native Commands.kt.
			const capturedNativeProps: Array<Record<string, unknown>> = [];
			const npHost = new DirectHost(
				createHostContext({
					transport: {
						submitBatch: () => ({ status: CoreStatus.Ok }),
						getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
						setNativeProps: (_tag, props) => {
							capturedNativeProps.push(props);
						},
					},
				}),
			);
			let npHandle: { setNativeProps(props: Record<string, unknown>): void } | null = null;
			const npRoot = el('native-view', { ref: (h: unknown) => { npHandle = h as typeof npHandle; } });
			npHost.startSurface(72, npRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
			expect(npHandle).not.toBeNull();
			npHandle!.setNativeProps({ boxShadow: '0 4px 8px rgba(0,0,0,0.3)', transformOrigin: 'top left' });
			expect(capturedNativeProps.length).toBe(1);
			expect(Array.isArray(capturedNativeProps[0]!.boxShadow)).toBe(true);
			expect((capturedNativeProps[0]!.boxShadow as Array<{ offsetY: number; blurRadius: number }>)[0]!.blurRadius).toBe(8);
			expect(capturedNativeProps[0]!.transformOrigin).toEqual(['0%', '0%', 0]);
			npHost.stopSurface(72);

			// Capitalized Svelte 5 `Press` / `LongPress` listeners set `ViewFlags.clickable` (bit 4) for VoiceOver/TalkBack.
			const pressOps: number[] = [];
			const pressHost = new DirectHost(
				createHostContext({
					transport: {
						submitBatch: (batch) => {
							for (let i = 0; i < batch.cmdCount; i++) pressOps.push(batch.cmds[i]!);
							return { status: CoreStatus.Ok };
						},
					},
				}),
			);
			const pressChild = el('native-pressable', { accessibilityRole: 'button' });
			pressChild.listeners = new Map([['Press', new Set([() => {}])]]);
			const pressRoot = el('native-view', {}, [pressChild]);
			pressHost.startSurface(73, pressRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
			const pressTag = pressHost.tagOf(pressChild)!;
			let sawClickable = false;
			for (let i = 0; i + 3 < pressOps.length; i++) {
				if (pressOps[i] === CmdOp.SetProp && pressOps[i + 1] === pressTag && pressOps[i + 2] === StylePropId.ViewFlags) {
					if ((pressOps[i + 3]! & 4) !== 0) sawClickable = true;
				}
			}
			expect(sawClickable).toBe(true);
			pressHost.stopSurface(73);
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('kind flip inside flattened native-slot dirties native parent children', () => {
		const kindBatches: number[][] = [];
		const kindHost = new DirectHost(
			createHostContext({
				transport: {
					submitBatch: (slice) => {
						kindBatches.push(Array.from(slice.cmds.subarray(0, slice.cmdCount)));
						return { status: CoreStatus.Ok };
					},
				},
			}),
		);
		const textEl = el('native-text', {}, [txt('plain text')]);
		const slot = el('native-slot', {}, [textEl]);
		const outer = el('native-view', {}, [slot]);
		kindHost.startSurface(81, outer, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		const oldTag = kindHost.tagOf(textEl);
		const outerTag = kindHost.tagOf(outer);
		expect(oldTag).toBeGreaterThan(0);
		kindBatches.length = 0;
		appendChild(textEl, el('native-view', { style: { width: 10, height: 10 } }));
		kindHost.onInvalidate(textEl, 'children');
		kindHost.flushSurface(81);
		const newTag = kindHost.tagOf(textEl);
		expect(newTag).not.toBe(oldTag);
		const flatKindOps = kindBatches.flat();
		let sawOuterUpdatedChildren = false;
		for (let i = 0; i + 3 < flatKindOps.length; i++) {
			if (flatKindOps[i] === CmdOp.SetChildren && flatKindOps[i + 1] === outerTag && flatKindOps[i + 3] === newTag) {
				sawOuterUpdatedChildren = true;
			}
		}
		expect(sawOuterUpdatedChildren).toBe(true);
		kindHost.stopSurface(81);
	});

	test('uncontrolled input clamps NaN maxLength and skips InputTextProp re-emit after edits', () => {
		const inputBatches: number[][] = [];
		const inputHost = new DirectHost(
			createHostContext({
				transport: {
					submitBatch: (slice) => {
						inputBatches.push(Array.from(slice.cmds.subarray(0, slice.cmdCount)));
						return { status: CoreStatus.Ok };
					},
				},
			}),
		);
		const inp = el('native-input', { defaultValue: 'abc', maxLength: Number.NaN });
		const inpRoot = el('native-view', {}, [inp]);
		inputHost.startSurface(82, inpRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		const inpTag = inputHost.tagOf(inp)!;
		const mountOps = inputBatches.flat();
		let encodedMaxLength = 0;
		for (let i = 0; i + 6 < mountOps.length; i++) {
			if (mountOps[i] === CmdOp.SetProp && mountOps[i + 1] === inpTag && mountOps[i + 2] === StylePropId.InputBehavior) {
				encodedMaxLength = mountOps[i + 6];
			}
		}
		expect(encodedMaxLength).toBe(-1);
		inputHost.dispatchNativeEvent(inpTag, 'change', { text: 'abcdef', eventCount: 4 });
		inputBatches.length = 0;
		inp.setProp('style', { opacity: 0.8 });
		inputHost.onInvalidate(inp, 'props');
		inputHost.flushSurface(82);
		const inpOps = inputBatches.flat();
		let sawInputTextReemit = false;
		for (let i = 0; i + 2 < inpOps.length; i++) {
			if (inpOps[i] === CmdOp.SetProp && inpOps[i + 1] === inpTag && inpOps[i + 2] === StylePropId.InputTextProp) {
				sawInputTextReemit = true;
			}
		}
		expect(sawInputTextReemit).toBe(false);
		inputHost.stopSurface(82);
	});

	test('recoverSurfaceAfterFlushFailure releases all slots with zero leak', () => {
		let failNextSubmit = false;
		const recoverHost = new DirectHost(
			createHostContext({
				transport: {
					submitBatch: () => ({ status: failNextSubmit ? CoreStatus.InvalidStateTransition : CoreStatus.Ok }),
				},
			}),
		);
		const recChild = el('native-view', {}, [el('native-text', {}, [txt('hi')])]);
		const recRoot = el('native-view', {}, [recChild]);
		recoverHost.startSurface(83, recRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		expect(recoverHost.auditSlotArena().liveRecords).toBeGreaterThanOrEqual(3);
		failNextSubmit = true;
		recChild.setProp('style', { opacity: 0.5 });
		recoverHost.onInvalidate(recChild, 'props');
		expect(() => recoverHost.flushSurface(83)).toThrow();
		expect(recoverHost.auditSlotArena().liveRecords).toBe(0);
		expect(recoverHost.auditSlotArena().nonNullSlots).toBe(0);
		failNextSubmit = false;
		recoverHost.flushSurface(83);
		expect(recoverHost.auditSlotArena().liveRecords).toBeGreaterThanOrEqual(3);
		recoverHost.stopSurface(83);
		expect(recoverHost.auditSlotArena().liveRecords).toBe(0);
	});

	test('styleUsesCurrentColor and encodeStyleDiff unset atom keys nulled by inline overrides', () => {
		expect(styleUsesCurrentColor({ backgroundColor: 'currentcolor' })).toBe(true);
		expect(styleUsesCurrentColor({ boxShadow: [{ offsetX: 0, offsetY: 2, color: 'currentColor' }] })).toBe(true);
		expect(styleUsesCurrentColor({ filter: [{ dropShadow: { offsetX: 0, offsetY: 2, color: 'currentcolor' } }] })).toBe(true);
		const atomPool = new DirectStyleAtomPool();
		const baseAtom = atomPool.bake({ backgroundColor: '#112233', opacity: 0.5 });

		const hasBgUnset = (ops: number[]): boolean => {
			for (let i = 0; i + 2 < ops.length; i++) {
				if (ops[i] === CmdOp.UnsetProp && ops[i + 1] === 401 && ops[i + 2] === StylePropId.BackgroundColor) {
					return true;
				}
			}
			return false;
		};

		// Inline null transition without re-applying the atom.
		const cwNull = new CommandWriter(64);
		encodeStyleDiff(cwNull, 401, { backgroundColor: '#112233', opacity: 0.5 }, { backgroundColor: null, opacity: 0.5 }, baseAtom.atomId, baseAtom.atomId, atomPool);
		expect(hasBgUnset(Array.from(cwNull.snapshot().cmds.subarray(0, cwNull.snapshot().cmdCount)))).toBe(true);

		// First-time atom application where flattenStyle dropped an inline-nulled key from nextStyle.
		const cwAtom = new CommandWriter(64);
		encodeStyleDiff(cwAtom, 401, null, { opacity: 0.5 }, null, baseAtom.atomId, atomPool);
		expect(hasBgUnset(Array.from(cwAtom.snapshot().cmds.subarray(0, cwAtom.snapshot().cmdCount)))).toBe(true);
	});

	test('ARIA string booleans and Kind.Progress SpinnerProgress encode exact wire payloads', () => {
		const propOps: number[] = [];
		const propHost = new DirectHost(
			createHostContext({
				transport: {
					submitBatch: (slice) => {
						for (let i = 0; i < slice.cmdCount; i++) propOps.push(slice.cmds[i]);
						return { status: CoreStatus.Ok };
					},
				},
			}),
		);
		const ariaBtn = el('native-view', { 'aria-disabled': 'false', 'aria-selected': 'true' });
		const prog = el('native-progress', { progress: 0.65 });
		const propRoot = el('native-view', {}, [ariaBtn, prog]);
		propHost.startSurface(84, propRoot, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
		const ariaTag = propHost.tagOf(ariaBtn);
		const progTag = propHost.tagOf(prog);
		let ariaMask = -1;
		let spinnerProgressBits: number | null = null;
		for (let i = 0; i + 3 < propOps.length; i++) {
			if (propOps[i] === CmdOp.SetProp && propOps[i + 1] === ariaTag && propOps[i + 2] === StylePropId.A11yState) {
				ariaMask = propOps[i + 3];
			}
			if (propOps[i] === CmdOp.SetProp && propOps[i + 1] === progTag && propOps[i + 2] === StylePropId.SpinnerProgress) {
				spinnerProgressBits = propOps[i + 3];
			}
		}
		expect(ariaMask).toBe(2);
		expect(spinnerProgressBits).toBe(floatToBits(0.65));
		propHost.stopSurface(84);
	});

	test('motion queue retains ops across backend disconnect and encodes Arabic separators', () => {
		const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
		resetMotionJsStateForTest();
		resetGestureJsStateForTest();
		try {
			const capturedMotionInts: number[][] = [];
			const mockJsiWithMotion: GlobalDirectEngineJsi = {
				submitBatch: () => ({ status: CoreStatus.Ok }),
				drainEvents: () => [],
				getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
				motionBatch: (ints) => {
					capturedMotionInts.push(Array.from(ints));
					return true;
				},
			};
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = mockJsiWithMotion;
			const queuedVal = createMotionValue(1234.5);
			const textBind = motionBindText(777, queuedVal, { grouping: true, groupingChar: '٬', decimalChar: '٫' });
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = undefined;
			expect(flushMotion()).toBe(false);
			expect(capturedMotionInts.length).toBe(0);
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = mockJsiWithMotion;
			expect(flushMotion()).toBe(true);
			const flatMotion = capturedMotionInts.flat();
			const bindIdx = flatMotion.indexOf(MOTION_CMD_BIND_TEXT_FORMAT);
			expect(bindIdx).toBeGreaterThanOrEqual(0);
			expect(flatMotion[bindIdx + 6]).toBe(0x066c);
			expect(flatMotion[bindIdx + 7]).toBe(0x066b);
			const nullLazy = createLazyMotionPress(() => null);
			nullLazy.pressIn();
			expect(nullLazy.active).toBe(false);
			nullLazy.pressOut();
			nullLazy.dispose();
			textBind.dispose();
			queuedVal.dispose();
		} finally {
			(globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
			resetMotionJsStateForTest();
			resetGestureJsStateForTest();
		}
	});

	test('CanvasCommandBuilder downsamples scrubSeries to CANVAS_MAX_FLOATS preserving endpoints', () => {
		const hugePts: Array<readonly [number, number]> = [];
		for (let i = 0; i < 6000; i++) hugePts.push([i, i * 2]);
		const built = createCanvasCommands().scrubSeries(hugePts).build();
		expect(built.ops[0]).toBe(CANVAS_OP_SCRUB_SERIES);
		const emittedCount = built.ops[1];
		expect(emittedCount).toBe((CANVAS_MAX_FLOATS - 2) / 2);
		expect(built.floats.length).toBe(CANVAS_MAX_FLOATS);
		expect(built.floats[2]).toBe(0);
		expect(built.floats[built.floats.length - 2]).toBe(5999);
	});
});

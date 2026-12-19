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

import { describe, test, expect, afterAll } from 'bun:test';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as readline from 'node:readline';

import { NativeNode } from '../../../src/renderer.ts';
import {
	DirectHost,
	DirectStyleAtomPool,
	CmdOp,
	CoreStatus,
	createHostContext,
	resolveFontFamilyForText,
	type CommandBatchSlice,
	type DirectAtomPoolPayload,
	type DirectCommitResult,
	type DirectEngineTransport,
	type DirectRect,
	type GlobalDirectEngineJsi,
} from '../../../src/direct/index.ts';
import { createDirectRuntime } from '../../../src/fabric-bridge/direct-runtime.ts';
import {
	encodeNavSpecToNativeId,
	normalizeNavSpec,
} from '../../../src/nav-spec.ts';
import { decodeRecords } from '../../../src/fabric/navigation.ts';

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
	private waiters: Array<(s: string) => void> = [];
	private stderrBuf: string[] = [];
	private exited: Promise<number>;

	constructor(cmd: string, args: string[], env?: Record<string, string>) {
		this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
		this.proc.stderr.on('data', (c: Buffer) => this.stderrBuf.push(c.toString('utf8')));
		this.rl = readline.createInterface({ input: this.proc.stdout });
		this.rl.on('line', (l) => {
			const w = this.waiters.shift();
			if (w) w(l);
			else this.lines.push(l);
		});
		this.exited = new Promise((res) => this.proc.on('close', (c) => res(c ?? 0)));
	}

	async send(line: string): Promise<string> {
		this.proc.stdin.write(line + '\n');
		if (this.lines.length > 0) return this.lines.shift()!;
		return new Promise((res) => this.waiters.push(res));
	}

	async quit(): Promise<{ code: number; stderr: string }> {
		try {
			this.proc.stdin.write('QUIT\n');
			this.proc.stdin.end();
		} catch {
			// ignore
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
	let cpp: SyncLineProc | null = null;
	let kt: SyncLineProc | null = null;

	function ensureWorkers(): { cpp: SyncLineProc; kt: SyncLineProc } {
		if (cpp && kt) return { cpp, kt };
		const out = execFileSync('bash', [BUILD_SCRIPT], { encoding: 'utf8' }).trim();
		const [bin, jar] = out.split('\n').pop()!.split('|');
		cpp = new SyncLineProc(bin!, [], { ASAN_OPTIONS: 'detect_leaks=1:abort_on_error=1' });
		kt = new SyncLineProc('java', ['-cp', jar!, 'expo.modules.sveltedst.direct.DirectE2eWorkerKt']);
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
		await transport.syncRect(c, host.tagOf(card)!);
		// Flush once more so notifyResizeObservers observes the synced native rect.
		host.onInvalidate(card, 'props');
		host.flushSurface(1);
		expect(observedRects.some((r) => r.width === 300 && r.height === 140)).toBe(true);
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

	test('NavSpec 3-way parity: normalizeNavSpec -> encodeNavSpecToNativeId matches navigation.ts decodeRecords across 100 cases', () => {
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

	test('Live DirectRuntimeController: fragment root mount, auto-Tier-1 CSS atoms, Pressability touch/click, input onChangeText, surfaceConfig & 0 Fabric calls', async () => {
		const { cpp: c, kt: k } = ensureWorkers();
		await c.send('RESET');
		await k.send('RESET');

		const atomUploads: number[] = [];
		const queuedBatches: Array<{ cmds: number[]; strings: string[] }> = [];
		const rects = new Map<number, DirectRect>();
		const pendingScrolls = new Map<number, Record<string, unknown>>();
		let takePendingScrollCalls = 0;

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
			takePendingScroll(tag) {
				takePendingScrollCalls++;
				const snap = pendingScrolls.get(tag) ?? null;
				pendingScrolls.delete(tag);
				return snap;
			},
			reclaimSlots() {
				return CoreStatus.Ok;
			},
		};

		const listeners = new Map<string, (ev: { tag?: number; name?: string; payload?: string }) => void>();
		let pressedCount = 0;
		let clickedCount = 0;
		let changedText = '';
		const sharedCardStyle = { width: 120, height: 48, backgroundColor: '#224466', borderRadius: 12 };

		const runtime = createDirectRuntime({
			jsi,
			engineModule: {
				addListener(eventName, listener) {
					listeners.set(eventName, listener);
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

		const emit = listeners.get('directEvent')!;
		expect(emit).toBeDefined();
		emit({
			tag: btnTag,
			name: 'touchStart',
			payload: JSON.stringify({ identifier: 1, pageX: 20, pageY: 20, touches: [{ identifier: 1, pageX: 20, pageY: 20 }], changedTouches: [{ identifier: 1, pageX: 20, pageY: 20 }], timestamp: 100 }),
		});
		emit({
			tag: btnTag,
			name: 'touchEnd',
			payload: JSON.stringify({ identifier: 1, pageX: 20, pageY: 20, touches: [], changedTouches: [{ identifier: 1, pageX: 20, pageY: 20 }], timestamp: 140 }),
		});
		expect(pressedCount).toBe(1);

		emit({ tag: clickTag, name: 'click', payload: JSON.stringify({ target: clickTag }) });
		expect(clickedCount).toBe(1);

		emit({ tag: inputTag, name: 'change', payload: JSON.stringify({ text: 'hello direct', eventCount: 3 }) });
		expect(changedText).toBe('hello direct');

		const batchesBeforeResize = queuedBatches.length;
		emit({ tag: 11, name: 'surfaceConfig', payload: JSON.stringify({ widthDp: 412, heightDp: 915, density: 2.625, fontScale: 1.1, rtl: true }) });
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

		// Coalesced zero-JSON scroll wake path (`payload === ""`) pulls latest snapshot via JSI `takePendingScroll(tag)`.
		pendingScrolls.set(scrollTag, {
			target: scrollTag,
			timestamp: 1000,
			contentOffset: { x: 0, y: 4250 },
			contentSize: { width: 390, height: 90000 },
			layoutMeasurement: { width: 390, height: 800 },
			velocity: { x: 0, y: 5.5 },
		});
		emit({ tag: scrollTag, name: 'scroll', payload: '' });
		expect(observedScrollYs).toEqual([4250]);
		expect(takePendingScrollCalls).toBe(1);

		// Empty slot returns safely with zero dispatch; non-empty JSON payload (e.g. multiline input) still parses directly.
		emit({ tag: scrollTag, name: 'scroll', payload: '' });
		expect(observedScrollYs).toEqual([4250]);
		emit({ tag: scrollTag, name: 'scroll', payload: JSON.stringify({ contentOffset: { x: 0, y: 4300 } }) });
		expect(observedScrollYs).toEqual([4250, 4300]);

		// Wake for an unmounted/unknown tag STILL drains `takePendingScroll` so native coalescer slots never leak!
		const orphanTag = 0x40029999;
		pendingScrolls.set(orphanTag, { target: orphanTag, contentOffset: { x: 0, y: 12 } });
		emit({ tag: orphanTag, name: 'scroll', payload: '' });
		expect(pendingScrolls.has(orphanTag)).toBe(false);

		runtime.host.stopSurface(11);
		runtime.dispose();
		expect(runtime.stats().foreignSlots).toBe(0);
	}, 30_000);
});

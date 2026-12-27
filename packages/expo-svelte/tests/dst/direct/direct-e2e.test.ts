/**
 * Unified single-seed E2E DST driving both production engines from one 64-bit seed:
 *   - C++20 `DirectEngineCore` + standalone Yoga under ASan+UBSan+LSan (`direct_core_worker`)
 *   - Pure-JVM Kotlin `MountingManagerCore` + `TransactionOrder` + `SimViewBackend` (`direct-e2e-kotlin.jar`)
 */

import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import * as readline from 'node:readline';
import { splitmix64 } from '../kernel/rng.ts';

const HERE = resolve(__dirname);
const BUILD_SCRIPT = resolve(HERE, 'build-e2e-workers.sh');

// Wire / command constants matching `WireConstants.h` and `DirectEngineCore.h`.
const KIND_VIEW = 1;
const KIND_TEXT = 2;
const KIND_SCROLL = 4;
const KIND_INPUT = 5;
const KIND_SWITCH = 6;
const KIND_PROGRESS = 7;
const KIND_IMAGE = 8;
const KIND_MODAL = 9;
const KIND_STACK = 10;
const KIND_SCREEN = 11;
const KIND_HEADER = 12;
const KIND_FOREIGN = 19;
const KIND_BLUR = 22;

const CMD_DELETE_NODE = 5;
const CMD_SET_CHILDREN = 6;
const CMD_SET_PROP = 8;
const CMD_UNSET_PROP = 9;
const CMD_SET_TEXT_FRAGMENTS = 10;
const CMD_SET_NAV_RECORD = 11;
const CMD_SET_MODAL_SIZE = 12;

const PROP_BG = 1;
const PROP_OPACITY = 2;
const PROP_TEST_ID = 10;
const PROP_TRANSFORM = 6;
const PROP_BLUR_CONFIG = 91;
const STYLE_WIDTH = 1000;
const STYLE_HEIGHT = 1001;
const STYLE_FLEX_DIRECTION = 1010;
const STYLE_FLEX = 1020;
const STYLE_PADDING = 1031;

const UNIT_PT = 1;

const _f32Buf = new ArrayBuffer(4);
const _f32View = new Float32Array(_f32Buf);
const _i32View = new Int32Array(_f32Buf);
function fbits(v: number): number {
	_f32View[0] = v;
	return _i32View[0]!;
}

function hexEncode(s: string): string {
	if (s.length === 0) return '-';
	return Buffer.from(s, 'utf8').toString('hex');
}

class Rng64 {
	private state: { value: bigint };
	constructor(seed: bigint) {
		this.state = { value: seed & 0xffffffffffffffffn };
	}
	nextU64(): bigint {
		return splitmix64(this.state);
	}
	nextInt(maxExclusive: number): number {
		if (maxExclusive <= 1) return 0;
		return Number(this.nextU64() % BigInt(maxExclusive));
	}
	pick<T>(arr: readonly T[]): T {
		return arr[this.nextInt(arr.length)]!;
	}
	chance(num: number, den: number): boolean {
		return this.nextInt(den) < num;
	}
}

class LineWorker {
	private proc: ChildProcessWithoutNullStreams;
	private rl: readline.Interface;
	private waiters: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];
	private queue: string[] = [];
	private stderrChunks: string[] = [];
	private closed = false;
	private exitPromise: Promise<number>;

	constructor(cmd: string, args: string[], env?: Record<string, string>) {
		this.proc = spawn(cmd, args, {
			stdio: ['pipe', 'pipe', 'pipe'],
			env: { ...process.env, ...env },
		});
		this.proc.stderr.on('data', (chunk: Buffer) => {
			this.stderrChunks.push(chunk.toString('utf8'));
		});
		this.rl = readline.createInterface({ input: this.proc.stdout });
		this.rl.on('line', (line: string) => {
			const w = this.waiters.shift();
			if (w) w.resolve(line);
			else this.queue.push(line);
		});
		this.exitPromise = new Promise<number>((res) => {
			this.proc.on('close', (code) => {
				this.closed = true;
				const exitCode = code ?? 0;
				while (this.waiters.length > 0) {
					this.waiters.shift()!.reject(new Error(`worker exited (${code}): ${this.stderr()}`));
				}
				res(exitCode);
			});
		});
	}

	isClosed(): boolean {
		return this.closed;
	}

	stderr(): string {
		return this.stderrChunks.join('');
	}

	async send(line: string): Promise<string> {
		if (this.closed) throw new Error(`worker already closed: ${this.stderr()}`);
		this.proc.stdin.write(line + '\n');
		if (this.queue.length > 0) return this.queue.shift()!;
		return new Promise<string>((res, rej) => {
			this.waiters.push({ resolve: res, reject: rej });
		});
	}

	async quit(): Promise<{ code: number; stderr: string }> {
		if (!this.closed) {
			try {
				this.proc.stdin.write('QUIT\n');
				this.proc.stdin.end();
			} catch {
				// ignore broken pipe on already-dead worker
			}
		}
		const code = await this.exitPromise;
		this.rl.close();
		return { code, stderr: this.stderr() };
	}
}

interface CppBatchResult {
	status: number;
	digest: string;
	liveCount: number;
	yogaCount: number;
	ops: number[];
	stringsHex: string[];
}

interface KtPumpResult {
	status: string;
	digest: string;
	ran: number;
	caught: number;
	pending: number;
	liveCount: number;
	exitingCount: number;
	foreignCount: number;
	reclaims: number[];
}

class E2eHarness {
	constructor(
		public readonly cpp: LineWorker,
		public readonly kt: LineWorker,
	) {}

	async ktOk(cmd: string): Promise<string> {
		const r = await this.kt.send(cmd);
		if (!r.startsWith('OK')) throw new Error(`kt "${cmd}" failed: ${r}`);
		return r;
	}

	async reset(): Promise<void> {
		const c = await this.cpp.send('RESET');
		if (!c.startsWith('OK ')) throw new Error(`cpp RESET failed: ${c}`);
		const k = await this.kt.send('RESET');
		if (!k.startsWith('OK ')) throw new Error(`kt RESET failed: ${k}`);
	}

	async setMutants(cppMutant: number, ktMutant: number): Promise<void> {
		const c = await this.cpp.send(`MUTANT ${cppMutant}`);
		if (!c.startsWith('OK ')) throw new Error(`cpp MUTANT failed: ${c}`);
		const k = await this.kt.send(`MUTANT ${ktMutant}`);
		if (!k.startsWith('OK')) throw new Error(`kt MUTANT failed: ${k}`);
	}

	async createSurface(sid: number, w: number, h: number, dpr: number, fs: number, rtl: boolean): Promise<number> {
		const r = await this.cpp.send(`CREATE_SURF ${sid} ${w} ${h} ${dpr} ${fs} ${rtl ? 1 : 0}`);
		return Number(r.split(' ')[1]);
	}

	async configSurface(sid: number, w: number, h: number, dpr: number, fs: number, rtl: boolean): Promise<number> {
		const r = await this.cpp.send(`CONFIG_SURF ${sid} ${w} ${h} ${dpr} ${fs} ${rtl ? 1 : 0}`);
		return Number(r.split(' ')[1]);
	}

	async allocNode(sid: number, kind: number): Promise<{ status: number; tag: number; slot: number; gen: number }> {
		const r = await this.cpp.send(`ALLOC ${sid} ${kind}`);
		const parts = r.split(' ');
		return {
			status: Number(parts[1]),
			tag: Number(parts[2]),
			slot: Number(parts[3]),
			gen: Number(parts[4]),
		};
	}

	async exec(cmds: number[], strings: string[] = []): Promise<number> {
		const sPart = strings.length === 0 ? '0' : `${strings.length} ${strings.map(hexEncode).join(' ')}`;
		const cPart = cmds.length === 0 ? '0' : `${cmds.length} ${cmds.join(' ')}`;
		const r = await this.cpp.send(`EXEC ${cPart} ${sPart}`);
		return Number(r.split(' ')[1]);
	}

	private parseCppBatch(line: string): CppBatchResult {
		const parts = line.split(' ');
		if (parts[0] !== 'OK') throw new Error(`cpp batch error: ${line}`);
		const status = Number(parts[1]);
		const digest = parts[2]!;
		const liveCount = Number(parts[3]);
		const yogaCount = Number(parts[4]);
		const nOps = Number(parts[5]);
		const ops = new Array<number>(nOps);
		for (let i = 0; i < nOps; i++) ops[i] = Number(parts[6 + i]);
		const nStrs = Number(parts[6 + nOps]);
		const stringsHex = new Array<string>(nStrs);
		for (let i = 0; i < nStrs; i++) stringsHex[i] = parts[7 + nOps + i]!;
		return { status, digest, liveCount, yogaCount, ops, stringsHex };
	}

	async commit(sid: number, txSeq: number): Promise<CppBatchResult> {
		return this.parseCppBatch(await this.cpp.send(`COMMIT ${sid} ${txSeq}`));
	}

	async destroySurface(sid: number): Promise<CppBatchResult> {
		return this.parseCppBatch(await this.cpp.send(`DESTROY_SURF ${sid}`));
	}

	async reclaim(slots: number[]): Promise<number> {
		if (slots.length === 0) return 0;
		const r = await this.cpp.send(`RECLAIM ${slots.length} ${slots.join(' ')}`);
		return Number(r.split(' ')[1]);
	}

	async gbcr(tag: number, includeScroll = false): Promise<{ ok: boolean; x: number; y: number; w: number; h: number }> {
		const parts = (await this.cpp.send(`GBCR ${tag} ${includeScroll ? 1 : 0}`)).split(' ');
		return {
			ok: parts[1] === '1',
			x: Number(parts[2]),
			y: Number(parts[3]),
			w: Number(parts[4]),
			h: Number(parts[5]),
		};
	}

	async submitMount(sid: number, txSeq: number, batch: CppBatchResult, exitScreens = false): Promise<void> {
		const opsPart = batch.ops.length === 0 ? '0' : `${batch.ops.length} ${batch.ops.join(' ')}`;
		const strPart = batch.stringsHex.length === 0 ? '0' : `${batch.stringsHex.length} ${batch.stringsHex.join(' ')}`;
		const r = await this.kt.send(`SUBMIT_MOUNT ${sid} ${txSeq} ${exitScreens ? 1 : 0} ${opsPart} ${strPart}`);
		if (!r.startsWith('OK ')) throw new Error(`kt SUBMIT_MOUNT failed: ${r}`);
	}

	async applyVisualNow(txSeq: number, ints: number[]): Promise<{ ok: boolean; digest: string }> {
		const r = await this.kt.send(`APPLY_VISUAL_NOW ${txSeq} ${ints.length} ${ints.join(' ')}`);
		const parts = r.split(' ');
		if (parts[0] !== 'OK') throw new Error(`kt APPLY_VISUAL_NOW failed: ${r}`);
		return { ok: parts[1] === '1', digest: parts[2]! };
	}

	async pump(maxMsgs = 64): Promise<KtPumpResult> {
		const r = await this.kt.send(`PUMP ${maxMsgs}`);
		const parts = r.split(' ');
		if (parts[0] !== 'OK') throw new Error(`kt PUMP failed: ${r}`);
		const nRec = Number(parts[9]);
		const reclaims = new Array<number>(nRec);
		for (let i = 0; i < nRec; i++) reclaims[i] = Number(parts[10 + i]);
		return {
			status: parts[1]!,
			digest: parts[2]!,
			ran: Number(parts[3]),
			caught: Number(parts[4]),
			pending: Number(parts[5]),
			liveCount: Number(parts[6]),
			exitingCount: Number(parts[7]),
			foreignCount: Number(parts[8]),
			reclaims,
		};
	}

	async finishExit(slot: number): Promise<number[]> {
		const parts = (await this.kt.send(`FINISH_EXIT ${slot}`)).split(' ');
		if (parts[0] !== 'OK') throw new Error(`kt FINISH_EXIT failed: ${parts.join(' ')}`);
		const n = Number(parts[2]);
		const out = new Array<number>(n);
		for (let i = 0; i < n; i++) out[i] = Number(parts[3 + i]);
		return out;
	}

	async stopSurfaceKt(sid: number): Promise<{ foreignCount: number; reclaims: number[] }> {
		const parts = (await this.kt.send(`STOP_SURF ${sid}`)).split(' ');
		if (parts[0] !== 'OK') throw new Error(`kt STOP_SURF failed: ${parts.join(' ')}`);
		const foreignCount = Number(parts[2]);
		const n = Number(parts[3]);
		const reclaims = new Array<number>(n);
		for (let i = 0; i < n; i++) reclaims[i] = Number(parts[4 + i]);
		return { foreignCount, reclaims };
	}

	async readSlot(slot: number): Promise<{
		state: number;
		tag: number;
		auxMask: number;
		l: number;
		t: number;
		r: number;
		b: number;
		opacity: number;
		bg: number;
	}> {
		const p = (await this.kt.send(`READ_SLOT ${slot}`)).split(' ');
		if (p[0] !== 'OK') throw new Error(`kt READ_SLOT failed: ${p.join(' ')}`);
		return {
			state: Number(p[1]),
			tag: Number(p[2]),
			auxMask: Number(p[3]),
			l: Number(p[4]),
			t: Number(p[5]),
			r: Number(p[6]),
			b: Number(p[7]),
			opacity: Number(p[8]),
			bg: Number(p[9]),
		};
	}

	async assertBoth(): Promise<{
		cppDigest: string;
		cppLive: number;
		cppYoga: number;
		ktDigest: string;
		ktLive: number;
		ktExiting: number;
		ktViews: number;
		ktForeign: number;
		ktTouches: number;
	}> {
		const cp = (await this.cpp.send('ASSERT')).split(' ');
		if (cp[0] !== 'OK') throw new Error(`cpp ASSERT failed: ${cp.join(' ')}`);
		const kp = (await this.kt.send('ASSERT')).split(' ');
		if (kp[0] !== 'OK') throw new Error(`kt ASSERT failed: ${kp.join(' ')}`);
		return {
			cppDigest: cp[1]!,
			cppLive: Number(cp[2]),
			cppYoga: Number(cp[3]),
			ktDigest: kp[1]!,
			ktLive: Number(kp[2]),
			ktExiting: Number(kp[3]),
			ktViews: Number(kp[4]),
			ktForeign: Number(kp[5]),
			ktTouches: Number(kp[6]),
		};
	}
}

interface OracleNode {
	tag: number;
	slot: number;
	gen: number;
	kind: number;
	surfaceId: number;
	parentTag: number | null; // null = root
	children: number[];
}

interface CoverageLedger {
	multiSurface: number;
	reparentAndDeleteOldParent: number;
	foreignSlotLifecycle: number;
	nestedHoldAndRelease: number;
	applyThrowRecovery: number;
	visualFastPathRace: number;
	exitingScreenLifecycle: number;
	delayedReorderedReclaim: number;
	configFlipDprRtlFontScale: number;
	auxTouchCancelAndAnim: number;
	unicodeAndBidiStrings: number;
	surfaceStopAndSweep: number;
}

function emptyCoverage(): CoverageLedger {
	return {
		multiSurface: 0,
		reparentAndDeleteOldParent: 0,
		foreignSlotLifecycle: 0,
		nestedHoldAndRelease: 0,
		applyThrowRecovery: 0,
		visualFastPathRace: 0,
		exitingScreenLifecycle: 0,
		delayedReorderedReclaim: 0,
		configFlipDprRtlFontScale: 0,
		auxTouchCancelAndAnim: 0,
		unicodeAndBidiStrings: 0,
		surfaceStopAndSweep: 0,
	};
}

const UNICODE_SAMPLES = [
	'Hello 🚀🔥',
	'مرحبا بالعالم 123',
	'Mixed العربية + Emoji 🎉✨',
	'a\u200Fb\u202Ec\u202C',
	'',
];
const FRACTIONAL_DPRS = [1.0, 2.0, 2.625, 2.75, 3.0, 3.5];
const FONT_SCALES = [0.85, 1.0, 1.25, 1.5, 2.0];
const CONTAINER_KINDS = [KIND_VIEW, KIND_SCROLL, KIND_STACK, KIND_SCREEN, KIND_HEADER, KIND_MODAL];
const LEAF_KINDS = [KIND_TEXT, KIND_INPUT, KIND_SWITCH, KIND_PROGRESS, KIND_IMAGE, KIND_FOREIGN];

/**
 * Executes one complete deterministic single-seed E2E simulation (`ticks` steps) across:
 *   Oracle <-> C++20 `DirectEngineCore` (Yoga + ASan+UBSan+LSan) <-> Binary Wire <-> Kotlin `MountingManagerCore`
 */
async function runSingleSeedEpisode(
	h: E2eHarness,
	seed: bigint,
	ticks: number,
	cov: CoverageLedger,
): Promise<{ combinedDigest: string }> {
	await h.reset();
	const rng = new Rng64(seed);
	let txSeq = 1;
	let holdDepth = 0;

	const activeSurfaces: number[] = [];
	const roots = new Map<number, number>(); // sid -> rootTag
	const nodes = new Map<number, OracleNode>(); // tag -> OracleNode
	const exitingSlots = new Map<number, number>(); // slot -> surfaceId
	const delayedReclaims: number[] = [];

	const spawnSurface = async (sid: number) => {
		const dpr = rng.pick(FRACTIONAL_DPRS);
		const fs = rng.pick(FONT_SCALES);
		const rtl = rng.chance(1, 2);
		const w = 320 + rng.nextInt(120);
		const hDp = 640 + rng.nextInt(260);
		expect(await h.createSurface(sid, w, hDp, dpr, fs, rtl)).toBe(0);
		const root = await h.allocNode(sid, KIND_VIEW);
		expect(root.status).toBe(0);
		expect(
			await h.exec([
				CMD_SET_CHILDREN,
				sid,
				1,
				root.tag,
				CMD_SET_PROP,
				root.tag,
				STYLE_WIDTH,
				UNIT_PT,
				fbits(w),
				CMD_SET_PROP,
				root.tag,
				STYLE_HEIGHT,
				UNIT_PT,
				fbits(hDp),
			]),
		).toBe(0);
		activeSurfaces.push(sid);
		roots.set(sid, root.tag);
		nodes.set(root.tag, {
			tag: root.tag,
			slot: root.slot,
			gen: root.gen,
			kind: KIND_VIEW,
			surfaceId: sid,
			parentTag: null,
			children: [],
		});
		const b = await h.commit(sid, txSeq++);
		expect(b.status).toBe(0);
		await h.submitMount(sid, txSeq - 1, b, false);
	};

	const deleteSubtreeFromOracle = (tag: number, cmds: number[], deletedScreenSlots: number[]) => {
		const n = nodes.get(tag);
		if (!n) return;
		for (const ch of [...n.children]) {
			deleteSubtreeFromOracle(ch, cmds, deletedScreenSlots);
		}
		if (n.parentTag !== null) {
			const p = nodes.get(n.parentTag);
			if (p) {
				const idx = p.children.indexOf(tag);
				if (idx >= 0) p.children.splice(idx, 1);
			}
		}
		if (n.kind === KIND_SCREEN) deletedScreenSlots.push(n.slot);
		cmds.push(CMD_DELETE_NODE, n.tag, n.gen);
		nodes.delete(tag);
	};

	const surfaceNodes = (sid: number, predicate?: (n: OracleNode) => boolean): OracleNode[] => {
		const out: OracleNode[] = [];
		for (const n of nodes.values()) {
			if (n.surfaceId === sid && (!predicate || predicate(n))) out.push(n);
		}
		return out;
	};

	const isAncestor = (candidateAnc: number, descendant: number): boolean => {
		let cur: number | null = descendant;
		let guard = 0;
		while (cur !== null && guard++ < 512) {
			if (cur === candidateAnc) return true;
			cur = nodes.get(cur)?.parentTag ?? null;
		}
		return false;
	};

	// Boot primary surface 1 (and optionally surface 11 to test multi-surface isolation).
	await spawnSurface(1);
	if (rng.chance(1, 2)) {
		await spawnSurface(11);
		cov.multiSurface++;
	}

	for (let step = 0; step < ticks; step++) {
		if (activeSurfaces.length === 0) await spawnSurface(1);
		const sid = rng.pick(activeSurfaces);
		const rootTag = roots.get(sid)!;
		const op = rng.nextInt(100);

		if (op < 28 && nodes.size < 48) {
			// Allocate and attach a new node (mix of containers, screens, text, foreign slots).
			const containers = surfaceNodes(sid, (n) => CONTAINER_KINDS.includes(n.kind));
			const parent = rng.pick(containers);
			const kind = rng.chance(3, 10)
				? rng.pick(CONTAINER_KINDS)
				: rng.chance(1, 4)
					? KIND_FOREIGN
					: rng.pick(LEAF_KINDS);
			const a = await h.allocNode(sid, kind);
			expect(a.status).toBe(0);
			const node: OracleNode = {
				tag: a.tag,
				slot: a.slot,
				gen: a.gen,
				kind,
				surfaceId: sid,
				parentTag: parent.tag,
				children: [],
			};
			const insertAt = rng.nextInt(parent.children.length + 1);
			parent.children.splice(insertAt, 0, node.tag);
			nodes.set(node.tag, node);

			const cmds: number[] = [
				CMD_SET_CHILDREN,
				parent.tag,
				parent.children.length,
				...parent.children,
				CMD_SET_PROP,
				node.tag,
				STYLE_WIDTH,
				UNIT_PT,
				fbits(40 + rng.nextInt(160)),
				CMD_SET_PROP,
				node.tag,
				STYLE_HEIGHT,
				UNIT_PT,
				fbits(24 + rng.nextInt(100)),
				CMD_SET_PROP,
				node.tag,
				PROP_BG,
				(0xff000000 | rng.nextInt(0xffffff)) | 0,
				CMD_SET_PROP,
				node.tag,
				PROP_OPACITY,
				fbits(0.2 + rng.nextInt(8) * 0.1),
			];
			const strs: string[] = [];
			if (kind === KIND_TEXT) {
				const s = rng.pick(UNICODE_SAMPLES);
				strs.push(s);
				cmds.push(
					CMD_SET_TEXT_FRAGMENTS,
					node.tag,
					0,
					0,
					0,
					1,
					1,
					0,
					0,
					fbits(Number.NaN),
					0,
					-1,
					1, // 1 fragment
					0, // text strIdx
					fbits(14 + rng.nextInt(10)),
					0xff112233 | 0,
					400,
					0,
					-1, // no fontFamily
					fbits(0),
					fbits(0),
					1,
					fbits(0),
					0,
					0,
					0,
					0,
				);
				cov.unicodeAndBidiStrings++;
			} else if (kind === KIND_SCREEN) {
				cmds.push(
					CMD_SET_NAV_RECORD,
					node.tag,
					KIND_SCREEN,
					2, // activityState
					rng.chance(1, 2) ? 3 : 0, // sheet or push
					1,
					0,
					1,
					2,
					fbits(0.5),
					fbits(1.0),
					0,
					1,
					1,
					0,
					0, // hasSystemBars
				);
			} else if (kind === KIND_MODAL) {
				cmds.push(CMD_SET_MODAL_SIZE, node.tag, fbits(300), fbits(500));
			} else if (kind === KIND_FOREIGN) {
				cov.foreignSlotLifecycle++;
			}
			if (rng.chance(1, 3)) {
				const tid = rng.pick(UNICODE_SAMPLES);
				const idx = strs.push(tid) - 1;
				cmds.push(CMD_SET_PROP, node.tag, PROP_TEST_ID, idx);
				cov.unicodeAndBidiStrings++;
			}
			expect(await h.exec(cmds, strs)).toBe(0);
			const b = await h.commit(sid, txSeq++);
			expect(b.status).toBe(0);
			await h.submitMount(sid, txSeq - 1, b, false);
		} else if (op < 44) {
			// Reparent a node (and half the time delete its old non-root parent in the SAME commit!).
			const movable = surfaceNodes(sid, (n) => n.parentTag !== null);
			const containers = surfaceNodes(sid, (n) => CONTAINER_KINDS.includes(n.kind));
			if (movable.length > 0 && containers.length > 0) {
				const child = rng.pick(movable);
				const validTargets = containers.filter(
					(c) => c.tag !== child.parentTag && !isAncestor(child.tag, c.tag),
				);
				if (validTargets.length > 0) {
					const oldParent = nodes.get(child.parentTag!)!;
					const newParent = rng.pick(validTargets);
					const oldIdx = oldParent.children.indexOf(child.tag);
					oldParent.children.splice(oldIdx, 1);
					newParent.children.splice(rng.nextInt(newParent.children.length + 1), 0, child.tag);
					child.parentTag = newParent.tag;

					const cmds: number[] = [
						CMD_SET_CHILDREN,
						oldParent.tag,
						oldParent.children.length,
						...oldParent.children,
						CMD_SET_CHILDREN,
						newParent.tag,
						newParent.children.length,
						...newParent.children,
					];

					// Also delete oldParent if it's not root and not an ancestor of newParent!
					const deletedScreens: number[] = [];
					if (
						oldParent.tag !== rootTag &&
						!isAncestor(oldParent.tag, newParent.tag) &&
						rng.chance(1, 2)
					) {
						const grandParent = nodes.get(oldParent.parentTag!)!;
						deleteSubtreeFromOracle(oldParent.tag, cmds, deletedScreens);
						cmds.push(CMD_SET_CHILDREN, grandParent.tag, grandParent.children.length, ...grandParent.children);
						cov.reparentAndDeleteOldParent++;
					}
					expect(await h.exec(cmds)).toBe(0);
					const b = await h.commit(sid, txSeq++);
					expect(b.status).toBe(0);
					await h.submitMount(sid, txSeq - 1, b, false);
				}
			}
		} else if (op < 58) {
			// Delete a random non-root subtree (with EXITING transition when deleting a SCREEN!).
			const deletable = surfaceNodes(sid, (n) => n.parentTag !== null);
			if (deletable.length > 0) {
				const victim = rng.pick(deletable);
				const parent = nodes.get(victim.parentTag!)!;
				const cmds: number[] = [];
				const deletedScreens: number[] = [];
				deleteSubtreeFromOracle(victim.tag, cmds, deletedScreens);
				cmds.push(CMD_SET_CHILDREN, parent.tag, parent.children.length, ...parent.children);
				expect(await h.exec(cmds)).toBe(0);
				const exitScreens = deletedScreens.length > 0 && rng.chance(3, 4);
				const b = await h.commit(sid, txSeq++);
				expect(b.status).toBe(0);
				await h.submitMount(sid, txSeq - 1, b, exitScreens);
				if (exitScreens) {
					for (const s of deletedScreens) exitingSlots.set(s, sid);
					cov.exitingScreenLifecycle++;
				}
			}
		} else if (op < 68) {
			// Mutate props / unset props / attach UI-thread aux states (anim, touch, interactive) & touch cancel.
			const list = surfaceNodes(sid);
			if (list.length > 0) {
				const target = rng.pick(list);
				if (rng.chance(1, 2)) {
					const cmds = rng.chance(1, 3)
						? [CMD_UNSET_PROP, target.tag, PROP_OPACITY, CMD_UNSET_PROP, target.tag, PROP_BG]
						: [
								CMD_SET_PROP,
								target.tag,
								PROP_OPACITY,
								fbits(0.1 + rng.nextInt(9) * 0.1),
								CMD_SET_PROP,
								target.tag,
								PROP_TRANSFORM,
								fbits(rng.nextInt(20) - 10),
								fbits(rng.nextInt(20) - 10),
								fbits(1.0),
								fbits(1.0),
								fbits(0.0),
							];
					expect(await h.exec(cmds)).toBe(0);
					const b = await h.commit(sid, txSeq++);
					expect(b.status).toBe(0);
					await h.submitMount(sid, txSeq - 1, b, false);
				} else {
					await h.ktOk(`START_ANIM ${target.tag}`);
					await h.ktOk(`TOUCH_DOWN ${target.tag}`);
					await h.ktOk(`SET_INTERACTIVE ${target.tag} 1`);
					if (rng.chance(1, 2)) {
						await h.ktOk(`TOUCH_CANCEL ${target.tag}`);
					}
					cov.auxTouchCancelAndAnim++;
				}
			}
		} else if (op < 75) {
			// Nested TransactionOrder HOLD / RELEASE + visual fast-path race + injected apply() throw!
			if (holdDepth < 3 && rng.chance(2, 3)) {
				await h.ktOk('HOLD');
				holdDepth++;
				if (holdDepth >= 2) cov.nestedHoldAndRelease++;
				// Fire a visual fast-path update with higher txSeq while structural commits are held!
				const list = surfaceNodes(sid);
				if (list.length > 0) {
					const t = rng.pick(list);
					const visSeq = txSeq + 5;
					txSeq = visSeq + 1;
					const res = await h.applyVisualNow(visSeq, [1, t.tag, 1, 2, fbits(0.42)]);
					expect(res.ok).toBe(true);
					cov.visualFastPathRace++;
				}
			} else if (holdDepth > 0) {
				await h.ktOk('RELEASE');
				holdDepth--;
			}
			if (rng.chance(1, 3)) {
				await h.ktOk('SUBMIT_THROW');
				cov.applyThrowRecovery++;
			}
		} else if (op < 82) {
			// Runtime configChanges flip: fractional DPR, RTL, fontScale!
			const dpr = rng.pick(FRACTIONAL_DPRS);
			const fs = rng.pick(FONT_SCALES);
			const rtl = rng.chance(1, 2);
			expect(await h.configSurface(sid, 360 + rng.nextInt(80), 700 + rng.nextInt(200), dpr, fs, rtl)).toBe(0);
			const b = await h.commit(sid, txSeq++);
			expect(b.status).toBe(0);
			await h.submitMount(sid, txSeq - 1, b, false);
			cov.configFlipDprRtlFontScale++;
		} else if (op < 92) {
			// Partial pump + delayed/reordered RECLAIM + EXITING finish!
			const p = await h.pump(1 + rng.nextInt(6));
			expect(p.status).toBe('OK');
			for (const s of p.reclaims) delayedReclaims.push(s);

			if (exitingSlots.size > 0 && rng.chance(1, 2)) {
				const arr = [...exitingSlots.keys()];
				const slot = rng.pick(arr);
				const rec = await h.finishExit(slot);
				// Only remove from `exitingSlots` once the `OP_DELETE` batch has actually applied and transitioned
				// `slot` out of `STATE_EXITING` (if `OP_DELETE` is still queued behind `holdDepth > 0`, retry later!).
				if (rec.length > 0) {
					exitingSlots.delete(slot);
					for (const s of rec) delayedReclaims.push(s);
				}
			}

			// Reorder and flush a subset of delayed reclaims back to C++ `NodeArena`.
			if (delayedReclaims.length > 0 && rng.chance(2, 3)) {
				// Fisher-Yates shuffle to test out-of-order reclaim acks.
				for (let i = delayedReclaims.length - 1; i > 0; i--) {
					const j = rng.nextInt(i + 1);
					const tmp = delayedReclaims[i]!;
					delayedReclaims[i] = delayedReclaims[j]!;
					delayedReclaims[j] = tmp;
				}
				const take = 1 + rng.nextInt(delayedReclaims.length);
				const batch = delayedReclaims.splice(0, take);
				expect(await h.reclaim(batch)).toBe(0);
				cov.delayedReorderedReclaim++;
			}
		} else {
			// Multi-surface churn: spawn second surface OR stop & sweep an existing surface!
			if (activeSurfaces.length < 2) {
				const nextSid = activeSurfaces.includes(1) ? 11 : 1;
				await spawnSurface(nextSid);
				cov.multiSurface++;
			} else {
				const dropSid = rng.pick(activeSurfaces);
				// Release holds and drain queue before sweeping so in-flight commits settle cleanly.
				while (holdDepth > 0) {
					await h.ktOk('RELEASE');
					holdDepth--;
				}
				for (;;) {
					const p = await h.pump(64);
					expect(p.status).toBe('OK');
					for (const s of p.reclaims) delayedReclaims.push(s);
					if (p.pending === 0) break;
				}
				const db = await h.destroySurface(dropSid);
				expect(db.status).toBe(0);
				const ks = await h.stopSurfaceKt(dropSid);
				for (const s of ks.reclaims) delayedReclaims.push(s);
				for (const [tag, n] of [...nodes.entries()]) {
					if (n.surfaceId === dropSid) {
						nodes.delete(tag);
					}
				}
				for (const [s, ownerSid] of [...exitingSlots.entries()]) {
					if (ownerSid === dropSid) exitingSlots.delete(s);
				}
				roots.delete(dropSid);
				activeSurfaces.splice(activeSurfaces.indexOf(dropSid), 1);
				if (delayedReclaims.length > 0) {
					expect(await h.reclaim(delayedReclaims.splice(0))).toBe(0);
				}
				cov.surfaceStopAndSweep++;
			}
		}
	}

	// Quiesce: release all holds, pump all queued transactions, finish all EXITING screens, drain all reclaims!
	while (holdDepth > 0) {
		await h.ktOk('RELEASE');
		holdDepth--;
	}
	let finalPending = -1;
	for (let guard = 0; guard < 128; guard++) {
		const p = await h.pump(64);
		expect(p.status).toBe('OK');
		for (const s of p.reclaims) delayedReclaims.push(s);
		finalPending = p.pending;
		if (p.pending === 0) break;
	}
	expect(finalPending).toBe(0);
	for (const slot of [...exitingSlots.keys()]) {
		const rec = await h.finishExit(slot);
		for (const s of rec) delayedReclaims.push(s);
		exitingSlots.delete(slot);
	}
	if (delayedReclaims.length > 0) {
		expect(await h.reclaim(delayedReclaims.splice(0))).toBe(0);
	}

	// Assert C++ <-> Kotlin <-> Oracle parity at quiescence.
	const st = await h.assertBoth();
	const expectedForeign = [...nodes.values()].filter((n) => n.kind === KIND_FOREIGN).length;
	expect(st.cppLive).toBe(nodes.size);
	expect(st.ktLive).toBe(nodes.size);
	expect(st.ktExiting).toBe(0);
	expect(st.ktForeign).toBe(expectedForeign);
	const combinedDigest = `${st.cppDigest}:${st.ktDigest}`;

	// Final sweep: tear down remaining surfaces and verify zero Yoga, View, Foreign, or Touch leaks.
	for (const sid of [...activeSurfaces]) {
		const db = await h.destroySurface(sid);
		expect(db.status).toBe(0);
		const ks = await h.stopSurfaceKt(sid);
		if (ks.reclaims.length > 0) {
			expect(await h.reclaim(ks.reclaims)).toBe(0);
		}
		cov.surfaceStopAndSweep++;
	}
	const endSt = await h.assertBoth();
	expect(endSt.cppLive).toBe(0);
	expect(endSt.cppYoga).toBe(0);
	expect(endSt.ktLive).toBe(0);
	expect(endSt.ktExiting).toBe(0);
	expect(endSt.ktViews).toBe(0);
	expect(endSt.ktForeign).toBe(0);
	expect(endSt.ktTouches).toBe(0);

	return { combinedDigest };
}

describe('Direct Svelte Engine Single-Seed E2E DST (C++20 ASan+UBSan+LSan <-> Wire <-> Kotlin JVM)', () => {
	let cppBin = '';
	let ktJar = '';
	let cppWorker: LineWorker | null = null;
	let ktWorker: LineWorker | null = null;
	let harness: E2eHarness | null = null;

	function ensureBuilt(): void {
		if (cppBin && ktJar) return;
		const out = execFileSync('bash', [BUILD_SCRIPT], { encoding: 'utf8' }).trim();
		const lastLine = out.split('\n').pop()!;
		const [bin, jar] = lastLine.split('|');
		cppBin = bin!;
		ktJar = jar!;
	}

	beforeAll(() => {
		ensureBuilt();
	}, 120_000);

	function getHarness(): E2eHarness {
		if (harness && cppWorker && ktWorker && !cppWorker.isClosed() && !ktWorker.isClosed()) {
			return harness;
		}
		ensureBuilt();
		if (cppWorker && !cppWorker.isClosed()) void cppWorker.quit();
		if (ktWorker && !ktWorker.isClosed()) void ktWorker.quit();
		cppWorker = new LineWorker(cppBin, [], { ASAN_OPTIONS: 'detect_leaks=1:abort_on_error=1' });
		ktWorker = new LineWorker('java', ['-cp', ktJar, 'expo.modules.sveltedst.direct.DirectE2eWorkerKt']);
		harness = new E2eHarness(cppWorker, ktWorker);
		return harness;
	}

	afterAll(async () => {
		if (!cppWorker || !ktWorker) return;
		const [cRes, kRes] = await Promise.all([cppWorker.quit(), ktWorker.quit()]);
		if (cRes.code !== 0) throw new Error(`C++ worker ASan/UBSan/LSan exit=${cRes.code}:\n${cRes.stderr}`);
		if (kRes.code !== 0) throw new Error(`Kotlin worker exit=${kRes.code}:\n${kRes.stderr}`);
	});

	test('SC5: 500 seeds x 200 ticks (100,000 E2E steps) with 0 violations, 0 leaks, and 100% CoverageLedger', async () => {
		const h = getHarness();
		const numSeeds = process.env.DST_SEEDS ? Number(process.env.DST_SEEDS) : 500;
		const ticksPerSeed = process.env.DST_TICKS ? Number(process.env.DST_TICKS) : 200;
		const cov = emptyCoverage();

		for (let s = 1; s <= numSeeds; s++) {
			await runSingleSeedEpisode(h, BigInt(s) * 0x9e3779b97f4a7c15n + 17n, ticksPerSeed, cov);
		}

		// Strict CoverageLedger gate: EVERY adversarial fault & lifecycle family MUST be hit!
		for (const [k, count] of Object.entries(cov)) {
			if (count <= 0) throw new Error(`CoverageLedger bucket "${k}" was never exercised!`);
		}
	}, 240_000);

	test('SC5: 2x bit-exact IEEE-754 reproducibility across C++20 and Kotlin digests', async () => {
		const h = getHarness();
		const seeds = [1n, 42n, 1337n, 9001n, 0xdeadbeefcafebaben, 0x123456789abcdef0n];
		const firstRun: string[] = [];
		const secondRun: string[] = [];
		for (const seed of seeds) {
			firstRun.push((await runSingleSeedEpisode(h, seed, 120, emptyCoverage())).combinedDigest);
		}
		for (const seed of seeds) {
			secondRun.push((await runSingleSeedEpisode(h, seed, 120, emptyCoverage())).combinedDigest);
		}
		expect(secondRun).toEqual(firstRun);
	}, 30_000);

	describe('SC5 Permanent Anti-Theatre Mutation Gates (10/10 mutants MUST FAIL deterministically)', () => {
		test('Mutant #1: Animated node delete + delayed reclaim leaks AUX_ANIM -> caught by assertInvariants()', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				const anim = await h.allocNode(1, KIND_VIEW);
				await h.exec([CMD_SET_CHILDREN, 1, 1, root.tag, CMD_SET_CHILDREN, root.tag, 1, anim.tag]);
				let b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				await h.pump(16);
				await h.kt.send(`START_ANIM ${anim.tag}`);
				await h.exec([CMD_DELETE_NODE, anim.tag, anim.gen, CMD_SET_CHILDREN, root.tag, 0]);
				b = await h.commit(1, 2);
				await h.submitMount(1, 2, b);
				await h.pump(16);
				const res = await h.kt.send('ASSERT');
				return res.startsWith('OK ');
			};
			expect(await run(0)).toBe(true);
			expect(await run(1)).toBe(false);
		}, 30_000);

		test('Mutant #2: Visual fast-path during HOLD gets clobbered by older structural commit -> caught by oracle', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				const box = await h.allocNode(1, KIND_VIEW);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, root.tag,
					CMD_SET_CHILDREN, root.tag, 1, box.tag,
					CMD_SET_PROP, box.tag, PROP_OPACITY, fbits(1.0),
				]);
				let b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				await h.pump(16);

				// Hold structural queue, enqueue older structural commit (txSeq=5, opacity=0.9),
				// then fire newer visual update (txSeq=10, opacity=0.25), then release & drain!
				await h.kt.send('HOLD');
				await h.exec([CMD_SET_PROP, box.tag, PROP_OPACITY, fbits(0.9)]);
				b = await h.commit(1, 5);
				await h.submitMount(1, 5, b);
				await h.applyVisualNow(10, [1, box.tag, 1, 2, fbits(0.25)]);
				await h.kt.send('RELEASE');
				await h.pump(16);

				const info = await h.readSlot(box.slot);
				return Math.abs(info.opacity - 0.25) < 0.001;
			};
			expect(await run(0)).toBe(true);
			expect(await run(2)).toBe(false);
		}, 30_000);

		test('Mutant #3: Foreign slot reparent A->B + Delete(A) emits DELETE before REMOVE -> caught as TOPOLOGY_VIOLATION', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(mutant, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				const parentA = await h.allocNode(1, KIND_VIEW);
				const parentB = await h.allocNode(1, KIND_VIEW);
				const slot = await h.allocNode(1, KIND_FOREIGN);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, root.tag,
					CMD_SET_CHILDREN, root.tag, 2, parentA.tag, parentB.tag,
					CMD_SET_CHILDREN, parentA.tag, 1, slot.tag,
				]);
				let b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				expect((await h.pump(16)).status).toBe('OK');

				// Move foreign slot A -> B AND delete A in the same commit!
				await h.exec([
					CMD_SET_CHILDREN, parentA.tag, 0,
					CMD_SET_CHILDREN, parentB.tag, 1, slot.tag,
					CMD_DELETE_NODE, parentA.tag, parentA.gen,
					CMD_SET_CHILDREN, root.tag, 1, parentB.tag,
				]);
				b = await h.commit(1, 2);
				await h.submitMount(1, 2, b);
				const p = await h.pump(16);
				return p.status === 'OK';
			};
			expect(await run(0)).toBe(true);
			expect(await run(3)).toBe(false);
		}, 30_000);

		test('Mutant #4: Fractional DPR 2.625 zero-gap rounding + live RTL symmetry -> caught on BOTH C++ and Kotlin', async () => {
			const h = getHarness();
			const run = async (cppMutant: number, ktMutant: number) => {
				await h.reset();
				await h.setMutants(cppMutant, ktMutant);
				// Start LTR at fractional DPR 2.625, then flip to RTL and also test unrounded sub-pixel layout op.
				await h.createSurface(1, 393, 851, 2.625, 1, false);
				const row = await h.allocNode(1, KIND_VIEW);
				const c0 = await h.allocNode(1, KIND_VIEW);
				const c1 = await h.allocNode(1, KIND_VIEW);
				const c2 = await h.allocNode(1, KIND_VIEW);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, row.tag,
					CMD_SET_PROP, row.tag, STYLE_WIDTH, UNIT_PT, fbits(393),
					CMD_SET_PROP, row.tag, STYLE_HEIGHT, UNIT_PT, fbits(100),
					CMD_SET_PROP, row.tag, STYLE_FLEX_DIRECTION, 2, // row
					CMD_SET_CHILDREN, row.tag, 3, c0.tag, c1.tag, c2.tag,
					CMD_SET_PROP, c0.tag, STYLE_FLEX, fbits(1),
					CMD_SET_PROP, c1.tag, STYLE_FLEX, fbits(1),
					CMD_SET_PROP, c2.tag, STYLE_FLEX, fbits(1),
				]);
				let b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				await h.pump(16);

				// Flip live RTL -> c0 must move to the right edge (`c0.l > c2.l`) with zero seams!
				await h.configSurface(1, 393, 851, 2.625, 1, true);
				b = await h.commit(1, 2);
				await h.submitMount(1, 2, b);
				await h.pump(16);
				const f0 = await h.readSlot(c0.slot);
				const f1 = await h.readSlot(c1.slot);
				const f2 = await h.readSlot(c2.slot);
				if (!(f0.l > f1.l && f1.l > f2.l && f2.r === f1.l && f1.r === f0.l)) return false;

				// Sub-pixel edge-snapped rounding test directly on Kotlin `OP_UPDATE_LAYOUT`:
				// Tile A: x=0.4, w=10.4 -> [0, 11]; Tile B: x=10.8, w=10.4 -> [11, 21] (0px gap!).
				// Mutant #4 uses naive `l + round(w)` -> Tile A ends at `0 + 10 = 10` leaving a 1px seam gap!
				const subPxOps = [
					6, c0.tag, fbits(0.4), fbits(0), fbits(10.4), fbits(20), fbits(0), fbits(0), fbits(0), fbits(0), 0,
					6, c1.tag, fbits(10.8), fbits(0), fbits(10.4), fbits(20), fbits(0), fbits(0), fbits(0), fbits(0), 0,
					9,
				];
				await h.submitMount(1, 3, { status: 0, digest: '', liveCount: 0, yogaCount: 0, ops: subPxOps, stringsHex: [] });
				await h.pump(16);
				const s0 = await h.readSlot(c0.slot);
				const s1 = await h.readSlot(c1.slot);
				return s0.r === s1.l;
			};
			expect(await run(0, 0)).toBe(true);
			expect(await run(4, 0)).toBe(false); // C++ RTL Yoga dirty mutant caught!
			expect(await run(0, 4)).toBe(false); // Kotlin naive round(w) 1px seam mutant caught!
		}, 30_000);

		test('Mutant #5: NavBinaryWire activityState parity skew -> caught by binary nav record oracle', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(mutant, 0);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const stack = await h.allocNode(1, KIND_STACK);
				const screen = await h.allocNode(1, KIND_SCREEN);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, stack.tag,
					CMD_SET_CHILDREN, stack.tag, 1, screen.tag,
					CMD_SET_NAV_RECORD, screen.tag, KIND_SCREEN,
					2, // expected activityState = 2
					3, // sheet
					1, 0, 1,
					2, fbits(0.5), fbits(1.0), 0, 1, 1, 0,
					0,
				]);
				const b = await h.commit(1, 1);
				// Find kRecNavScreen (110) inside emitted OP_CREATE/OP_UPDATE_PROPS and verify activityState == 2!
				const idx = b.ops.indexOf(110);
				return idx >= 0 && b.ops[idx + 1] === 2;
			};
			expect(await run(0)).toBe(true);
			expect(await run(5)).toBe(false);
		}, 30_000);

		test('Mutant #6: OOB stringTable index with 4-byte emoji + Arabic BiDi -> production fail-closes, mutant throws', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, root.tag,
					CMD_SET_PROP, root.tag, PROP_TEST_ID, 0,
				], ['مرحبا 🚀🔥']);
				const b = await h.commit(1, 1);
				// Corrupt the string index for rec 10 (kRecTestId) to 999 (OOB!).
				const corruptedOps = [...b.ops];
				const recIdx = corruptedOps.indexOf(10);
				expect(recIdx).toBeGreaterThan(0);
				corruptedOps[recIdx + 1] = 999;
				await h.submitMount(1, 1, { ...b, ops: corruptedOps });
				const p = await h.pump(16);
				// Production must fail-close with TRUNCATED_OR_INVALID_WIRE and caught == 0;
				// Mutant #6 skips bounds check and crashes with ArrayIndexOutOfBoundsException (caught == 1)!
				return p.status === 'TRUNCATED_OR_INVALID_WIRE' && p.caught === 0;
			};
			expect(await run(0)).toBe(true);
			expect(await run(6)).toBe(false);
		}, 30_000);

		test('Mutant #7: Nested HOLD(x2)/RELEASE(x1) + SUBMIT_THROW drain recovery -> caught on both 71 & 72', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				await h.exec([CMD_SET_CHILDREN, 1, 1, root.tag]);
				const b = await h.commit(1, 1);

				await h.kt.send('HOLD');
				await h.kt.send('HOLD');
				await h.kt.send('SUBMIT_THROW');
				await h.submitMount(1, 1, b);
				await h.kt.send('RELEASE'); // depth should still be 1!
				const mid = await h.pump(16);
				if (mid.liveCount !== 0) return false; // Mutant #71 prematurely drained!

				await h.kt.send('RELEASE'); // depth now 0 -> throw fires, then mount MUST still drain!
				const fin = await h.pump(16);
				return fin.caught === 1 && fin.liveCount === 1; // Mutant #72 drops drain reschedule -> liveCount stays 0!
			};
			expect(await run(0)).toBe(true);
			expect(await run(71)).toBe(false);
			expect(await run(72)).toBe(false);
		}, 30_000);

		test('Mutant #8: Runtime configChanges fontScale 1.0 -> 2.0 re-dirties Yoga text -> caught by layout oracle', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(mutant, 0);
				await h.createSurface(1, 200, 600, 2, 1.0, false);
				const root = await h.allocNode(1, KIND_VIEW);
				const txt = await h.allocNode(1, KIND_TEXT);
				await h.exec(
					[
						CMD_SET_CHILDREN, 1, 1, root.tag,
						CMD_SET_CHILDREN, root.tag, 1, txt.tag,
						CMD_SET_PROP, root.tag, STYLE_WIDTH, UNIT_PT, fbits(200),
						CMD_SET_PROP, root.tag, STYLE_PADDING, 8, UNIT_PT, fbits(0),
						CMD_SET_TEXT_FRAGMENTS, txt.tag, 0, 0, 0, 1, 1, 0, 0, fbits(Number.NaN), 0, -1, 1,
						0, fbits(16), 0xff000000 | 0, 400, 0, -1, fbits(0), fbits(0), 1, fbits(0), 0, 0, 0, 0,
					],
					['Dynamic font scaling test string that wraps when scaled up'],
				);
				await h.commit(1, 1);
				const before = await h.gbcr(txt.tag);
				await h.configSurface(1, 200, 600, 2, 2.0, false);
				await h.commit(1, 2);
				const after = await h.gbcr(txt.tag);
				return after.h > before.h * 1.5;
			};
			expect(await run(0)).toBe(true);
			expect(await run(8)).toBe(false);
		}, 30_000);

		test('Mutant #9: ACTION_CANCEL clears interactive pressed state -> caught by READ_SLOT auxMask + ASSERT', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const root = await h.allocNode(1, KIND_VIEW);
				const btn = await h.allocNode(1, KIND_VIEW);
				await h.exec([CMD_SET_CHILDREN, 1, 1, root.tag, CMD_SET_CHILDREN, root.tag, 1, btn.tag]);
				const b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				await h.pump(16);

				await h.kt.send(`TOUCH_DOWN ${btn.tag}`);
				await h.kt.send(`SET_INTERACTIVE ${btn.tag} 1`);
				await h.kt.send(`TOUCH_CANCEL ${btn.tag}`);
				const info = await h.readSlot(btn.slot);
				return info.auxMask === 0;
			};
			expect(await run(0)).toBe(true);
			expect(await run(9)).toBe(false);
		}, 30_000);

		test('Mutant #10: Surface teardown leaks Yoga nodes -> caught by yogaAllocatedCount == 0', async () => {
			getHarness();
			// Run Mutant #10 in a dedicated worker with detect_leaks=0 so we check the deterministic
			// `yogaAllocatedCount == 0` assertion without triggering LSan abort on the intentional leak.
			const leakCpp = new LineWorker(cppBin, [], { ASAN_OPTIONS: 'detect_leaks=0' });
			const leakH = new E2eHarness(leakCpp, ktWorker!);
			try {
				const run = async (mutant: number) => {
					await leakH.reset();
					await leakH.setMutants(mutant, 0);
					await leakH.createSurface(1, 360, 640, 2, 1, false);
					const root = await leakH.allocNode(1, KIND_VIEW);
					const child = await leakH.allocNode(1, KIND_VIEW);
					await leakH.exec([CMD_SET_CHILDREN, 1, 1, root.tag, CMD_SET_CHILDREN, root.tag, 1, child.tag]);
					await leakH.commit(1, 1);
					const d = await leakH.destroySurface(1);
					return d.yogaCount === 0;
				};
				expect(await run(0)).toBe(true);
				expect(await run(10)).toBe(false);
			} finally {
				await leakCpp.quit();
			}
		}, 30_000);

		test('Bug #192 & Mutant 192: remountSurfaces over multi-screen Stack with sheets/scrims/animators leaks 0 Views, layers, closures, or exiting slots', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				for (let cycle = 0; cycle < 5; cycle++) {
					await h.createSurface(1, 360, 640, 2, 1, false);
					const stack = await h.allocNode(1, KIND_STACK);
					const s1 = await h.allocNode(1, KIND_SCREEN);
					const s2 = await h.allocNode(1, KIND_SCREEN);
					await h.exec([
						CMD_SET_CHILDREN, 1, 1, stack.tag,
						CMD_SET_CHILDREN, stack.tag, 2, s1.tag, s2.tag,
					]);
					const b1 = await h.commit(1, cycle * 2 + 1);
					await h.submitMount(1, cycle * 2 + 1, b1, true);
					await h.pump(16);
					// Model active screen layerHolds, ValueAnimator listener closures, and EngineSheet.scrim sibling inside EngineStack.
					await h.kt.send(`SET_SCREEN_STATE ${s1.tag} 0 1 0 0`);
					await h.kt.send(`SET_SCREEN_STATE ${s2.tag} 0 1 2 1`);

					// Remount/destroy surface while screens are NOT leaving (un-popped surface teardown): must detach & reclaim everything.
					await h.exec([
						CMD_SET_CHILDREN, 1, 0,
						CMD_DELETE_NODE, s1.tag, s1.gen,
						CMD_DELETE_NODE, s2.tag, s2.gen,
						CMD_DELETE_NODE, stack.tag, stack.gen,
					]);
					const b2 = await h.commit(1, cycle * 2 + 2);
					expect(b2.status).toBe(0);
					await h.submitMount(1, cycle * 2 + 2, b2, true);
					const p = await h.pump(16);
					const statsLine = await h.kt.send('STACK_STATS');
					const [, vCount, lHolds, aClosures, scrims] = statsLine.split(' ');
					await h.destroySurface(1);
					await h.kt.send('STOP_SURF 1');
					if (p.exitingCount !== 0 || p.liveCount !== 0 || Number(vCount) !== 0 || Number(lHolds) !== 0 || Number(aClosures) !== 0 || Number(scrims) !== 0) {
						return false;
					}
				}
				return true;
			};
			expect(await run(0)).toBe(true);
			expect(await run(192)).toBe(false);
		}, 30_000);

		test('Bug #205 rec 91 & Mutant 20591: KIND_BLUR + kPropBlurConfig decodes roundtrip cleanly in CoreWireDecoder', async () => {
			const h = getHarness();
			const run = async (mutant: number) => {
				await h.reset();
				await h.setMutants(0, mutant);
				await h.createSurface(1, 360, 640, 2, 1, false);
				const blur = await h.allocNode(1, KIND_BLUR);
				await h.exec([
					CMD_SET_CHILDREN, 1, 1, blur.tag,
					CMD_SET_PROP, blur.tag, PROP_BLUR_CONFIG, fbits(75.5), 0,
				], ['systemChromeMaterialDark']);
				const b = await h.commit(1, 1);
				await h.submitMount(1, 1, b);
				const p = await h.pump(16);
				if (p.status !== 'OK') return false;
				const blurLine = await h.kt.send(`READ_BLUR ${blur.slot}`);
				const [, intensity, tint] = blurLine.split(' ');
				return Math.abs(Number(intensity) - 75.5) < 0.01 && tint === 'systemChromeMaterialDark';
			};
			expect(await run(0)).toBe(true);
			expect(await run(20591)).toBe(false);
		}, 30_000);
	});
});

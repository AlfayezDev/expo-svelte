import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "bun:test";
import { build, transform } from "esbuild";
import { compile, compileModule } from "svelte/compiler";
import { transitionCheckNames } from "../../src/lib/native/dev/transition-checks.ts";
import { expoSvelteCli, platformDir } from "../lib/paths.ts";

/**
 * The transition checks of the native checks lab run on the host against the real Direct Engine pieces:
 * the QA app's class table, the HTML lowering, Svelte's own transitions, the renderer, the Direct Engine
 * runtime (`runtime/host.ts` -> `direct/host.ts`), the native UI-thread animation bridge
 * (`runtime/engine-animator.ts`, `runtime/keyframes.ts`) and the lab's runner (`transition-lab.ts`) on the
 * lab's own screen (`TransitionsScreen.svelte`).
 *
 * The platform stand-in is `DirectTestHost` with a virtual UI-thread Choreographer/CADisplayLink driver:
 * `engineAnimate` registers keyframe tracks on the UI clock (`ui.now`), each 16 ms UI frame samples active
 * transforms onto committed native views and emits `animFinish` when `delay + duration` elapses, and
 * `engineCancelAnim` restores base transforms (mirroring `EngineAnimator.kt`). JavaScript timers run only
 * when the test steps the clock, so a busy-waiting JS thread (`block(300)`) stands still while the UI clock
 * advances. Each check passes on the real animation layer and fails on the targeted source mutation.
 */
const library = resolve(platformDir, "../../packages/expo-svelte");
const made: string[] = [];
afterAll(() => { for (const directory of made) rmSync(directory, { recursive: true, force: true }); });

/** The QA app's class table, built in a project of its own with the repository's Tailwind linked in. */
function builtTable(): unknown {
	const root = mkdtempSync(join(tmpdir(), "native-qa-transitions-"));
	made.push(root);
	mkdirSync(join(root, "src/lib"), { recursive: true });
	mkdirSync(join(root, "node_modules"), { recursive: true });
	symlinkSync(dirname(createRequire(import.meta.url).resolve("tailwindcss/package.json")), join(root, "node_modules/tailwindcss"));
	copyFileSync(join(platformDir, "src/global.css"), join(root, "src/global.css"));
	for (const file of ["TransitionsScreen.svelte", "transition-checks.ts", "transition-lab.ts"]) {
		copyFileSync(join(platformDir, "src/lib/native/dev", file), join(root, "src/lib", file));
	}
	const built = spawnSync(process.execPath, [expoSvelteCli, "css", "src/global.css", "--variant", "qa", "--json"], { cwd: root, encoding: "utf8" });
	if (built.status !== 0) throw new Error(`expo-svelte css failed: ${built.stderr.slice(0, 400)}`);
	return JSON.parse(readFileSync(JSON.parse(built.stdout).file, "utf8").replace(/^[\s\S]*?export default /, "").replace(/\s+as typeof Table;\s*$/, "").replace(/,(\s*[}\]])/g, "$1"));
}

/** A change to one of the library's sources, made as the bundle reads it. The text it replaces has to be there, so a change that no longer applies fails the test. */
type Mutation = { file: RegExp; from: string; to: string };

type Probe = { node(name: string): unknown; seen(): readonly string[]; items(): readonly number[]; setShown(value: boolean): void; setOpen(value: boolean): void; shuffle(): void };
type Bundle = {
	Screen: unknown;
	startSurface(root: number, component: unknown, props: object): Probe;
	stopSurface(root: number): void;
	runTransitionChecks(probe: Probe | undefined, report: (name: string, passed: boolean, detail?: string) => void): Promise<void>;
	tick(): Promise<void>;
};

// ---- Direct Engine UI-thread animation driver over DirectTestHost ----

type FakeNode = { tag: number; children: FakeNode[] };
type DirectRect = { x: number; y: number; width: number; height: number };
type NativeAnimTransform = { tx: number; ty: number; sx: number; sy: number };
type NativeAnim = {
	id: number;
	tag: number;
	startedAt: number;
	delay: number;
	duration: number;
	fill: number;
	frames: number;
	transforms: number[] | null;
};
type Ui = {
	now: number;
	active: Map<number, NativeAnim>;
	transforms: Map<number, NativeAnimTransform>;
	emitFinish?: (id: number, finished: boolean) => void;
};

const ROW = 50;
const FILL_FORWARDS = 1;
const FILL_BOTH = 3;

function locateTag(roots: Record<number, FakeNode[]>, targetTag: number): { rect: DirectRect; path: FakeNode[] } | undefined {
	const search = (nodes: FakeNode[], path: FakeNode[]): { rect: DirectRect; path: FakeNode[] } | undefined => {
		for (let index = 0; index < nodes.length; index++) {
			const node = nodes[index]!;
			const nextPath = [...path, node];
			if (node.tag === targetTag) return { rect: { x: 0, y: index * ROW, width: 100, height: ROW }, path: nextPath };
			const found = search(node.children, nextPath);
			if (found) return found;
		}
		return undefined;
	};
	for (const nodes of Object.values(roots)) {
		const found = search(nodes, []);
		if (found) return found;
	}
	return undefined;
}

function sampleNativeTransform(anim: NativeAnim, atMs: number): NativeAnimTransform | null {
	if (!anim.transforms || anim.frames <= 0) return null;
	const elapsed = atMs - anim.startedAt;
	let local: number;
	if (elapsed < anim.delay) local = 0;
	else if (anim.duration <= 0 || elapsed >= anim.delay + anim.duration) local = 1;
	else local = (elapsed - anim.delay) / anim.duration;
	const last = anim.frames - 1;
	let idx = 0;
	let frac = 0;
	if (last > 0) {
		const pos = local * last;
		idx = Math.floor(pos);
		if (idx >= last) { idx = last - 1; frac = 1; } else frac = pos - idx;
	}
	const next = last > 0 ? idx + 1 : idx;
	const a = idx * 5;
	const b = next * 5;
	const lerp = (k: number) => (anim.transforms![a + k] ?? 0) + ((anim.transforms![b + k] ?? 0) - (anim.transforms![a + k] ?? 0)) * frac;
	return { tx: lerp(0), ty: lerp(1), sx: lerp(2), sy: lerp(3) };
}

function applyNativeTransforms(roots: Record<number, FakeNode[]>, path: FakeNode[], rect: DirectRect, transforms: Map<number, NativeAnimTransform>): DirectRect {
	let { x, y, width, height } = rect;
	for (let i = path.length - 1; i >= 0; i--) {
		const node = path[i]!;
		const t = transforms.get(node.tag);
		if (!t) continue;
		const own = locateTag(roots, node.tag)?.rect;
		if (!own) continue;
		const cx = own.x + own.width / 2;
		const cy = own.y + own.height / 2;
		x = cx + t.sx * (x - cx) + t.tx;
		y = cy + t.sy * (y - cy) + t.ty;
		width *= t.sx;
		height *= t.sy;
	}
	return { x, y, width, height };
}

const platformStubs: Record<string, string> = {
	"react-native/Libraries/Utilities/Platform": "export default { OS: 'android', Version: 34 };",
	"react-native/Libraries/Utilities/BackHandler": "export default { addEventListener: () => ({ remove() {} }) };",
	"react-native/Libraries/Linking/Linking": "export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(null), openURL: () => Promise.resolve() };",
	"react-native/Libraries/Image/resolveAssetSource": "export default (source) => source && typeof source === 'object' && 'uri' in source ? { scale: 1, ...source } : null;",
	"react-native/Libraries/Components/Keyboard/Keyboard": "export default { isVisible: () => false, dismiss() {} };",
	"react-native/Libraries/Utilities/Appearance": "export const getColorScheme = () => 'light'; export const addChangeListener = () => ({ remove() {} });",
	"react-native/Libraries/Utilities/PixelRatio": "export default { get: () => 2, getFontScale: () => 1, roundToNearestPixel: (value) => Math.round(value * 2) / 2 };",
	"react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }), addEventListener: () => ({ remove() {} }) };",
	"react-native/Libraries/ReactNative/I18nManager": "export default { isRTL: false, getConstants: () => ({ isRTL: false }) };",
	"react-native": "export const AppRegistry = { registerRunnable() {} };",
	"expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = (name) => (name === 'SvelteEngine' || name === 'SvelteDirect') ? (globalThis.__svelteDirectTestEngine ?? null) : null;",
	"expo-svelte": "export const Text = null; export const View = null;",
};

async function load(table: unknown, mutations: readonly Mutation[]): Promise<Bundle> {
	const [{ componentOptions, lowersHtml }, { lowerPrimitives }] = await Promise.all([
		import(pathToFileURL(join(library, "src/compile-options.ts")).href) as Promise<{ componentOptions(path: string): Record<string, unknown>; lowersHtml(path: string): boolean }>,
		import(pathToFileURL(join(library, "src/lower.ts")).href) as Promise<{ lowerPrimitives(source: string, options: { filename: string; html: boolean; warn: (message: string) => void }): string }>,
	]);
	const components = ["TextInput", "Switch", "Modal"];
	const bundled = await build({
		stdin: {
			contents: `import Screen from ${JSON.stringify(join(platformDir, "src/lib/native/dev/TransitionsScreen.svelte"))};
				import ${JSON.stringify(join(library, "src/css/load-table.ts"))};
				import { startSurface, stopSurface } from ${JSON.stringify(join(library, "src/runtime/host.ts"))};
				import { runTransitionChecks } from ${JSON.stringify(join(platformDir, "src/lib/native/dev/transition-lab.ts"))};
				import { tick } from 'svelte';
				export { Screen, startSurface, stopSurface, runTransitionChecks, tick };`,
			resolveDir: platformDir,
		},
		bundle: true,
		format: "esm",
		platform: "neutral",
		conditions: ["browser"],
		write: false,
		define: { __DEV__: "false" },
		plugins: [{
			name: "transition-probe",
			setup(builder) {
				builder.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
					const applying = mutations.filter((mutation) => mutation.file.test(path));
					if (applying.length === 0) return undefined;
					let contents = await readFile(path, "utf8");
					for (const mutation of applying) {
						if (!contents.includes(mutation.from)) throw new Error(`the mutation of ${path} no longer applies: ${mutation.from}`);
						contents = contents.replace(mutation.from, mutation.to);
					}
					return { contents, loader: "ts" };
				});
				builder.onResolve({ filter: /^(react-native(?:\/.*)?|expo-modules-core|expo-constants$|expo-svelte$)$/ }, (args) => ({ path: args.path, namespace: "stub" }));
				builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: platformStubs[args.path] ?? "export {};", loader: "js" }));
				builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
				builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
				builder.onResolve({ filter: /^expo-svelte\/renderer$/ }, () => ({ path: join(library, "src/renderer.ts") }));
				builder.onResolve({ filter: /^expo-svelte\/router$/ }, () => ({ path: join(library, "src/router.svelte.ts") }));
				builder.onResolve({ filter: /^expo-svelte\/platform$/ }, () => ({ path: join(library, "src/platform.ts") }));
				builder.onResolve({ filter: /^expo-svelte\/core$/ }, () => ({ path: "core", namespace: "package" }));
				builder.onLoad({ filter: /.*/, namespace: "package" }, () => ({
					contents: components.map((name) => `export { default as ${name} } from ${JSON.stringify(join(library, `src/components/${name}.svelte`))};`).join("\n"),
					loader: "js",
					resolveDir: library,
				}));
				builder.onResolve({ filter: /^esm-env$/ }, () => ({ path: join(library, "src/environment.ts") }));
				builder.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
					const { code } = await transform(await readFile(path, "utf8"), { loader: "ts" });
					return { contents: compileModule(code, { filename: path }).js.code, loader: "js" };
				});
				builder.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
					contents: compile(lowerPrimitives(await readFile(path, "utf8"), { filename: path, html: lowersHtml(path), warn: () => {} }), componentOptions(path)).js.code,
					loader: "js",
				}));
			},
		}],
	});
	const directory = mkdtempSync(join(tmpdir(), "native-qa-transitions-bundle-"));
	made.push(directory);
	const file = join(directory, "bundle.mjs");
	writeFileSync(file, bundled.outputFiles[0]?.contents ?? "");
	return (await import(pathToFileURL(file).href)) as Bundle;
}

// ---- the virtual clock: JavaScript's timers and clock, and the UI thread's frame ----

const turn = () => new Promise<void>((done) => { setImmediate(done); });

function virtualTime(ui: Ui) {
	const original = {
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
		now: Date.now,
		performanceNow: performance.now,
	};
	let next = 1;
	let timers: { id: number; at: number; run: () => void; every: number | null }[] = [];
	const epoch = 1_700_000_000_000;
	const read = () => { ui.now += 0.25; return ui.now; };
	const add = (run: () => void, ms: number | undefined, every: boolean) => {
		const id = next++;
		timers.push({ id, at: ui.now + Math.max(0, Number(ms ?? 0)), run, every: every ? Math.max(1, Number(ms ?? 0)) : null });
		return id;
	};
	globalThis.setTimeout = ((run: () => void, ms?: number) => add(run, ms, false)) as unknown as typeof setTimeout;
	globalThis.setInterval = ((run: () => void, ms?: number) => add(run, ms, true)) as unknown as typeof setInterval;
	globalThis.clearTimeout = globalThis.clearInterval = ((id: number) => { timers = timers.filter((timer) => timer.id !== id); }) as typeof clearTimeout;
	Date.now = () => epoch + read();
	performance.now = () => read();
	const uiFrame = () => {
		for (const anim of [...ui.active.values()]) {
			const sampled = sampleNativeTransform(anim, ui.now);
			if (sampled) ui.transforms.set(anim.tag, sampled);
			if (ui.now < anim.startedAt + anim.delay + anim.duration) continue;
			ui.active.delete(anim.id);
			if (anim.fill !== FILL_FORWARDS && anim.fill !== FILL_BOTH) {
				ui.transforms.delete(anim.tag);
			}
			ui.emitFinish?.(anim.id, true);
		}
	};
	return {
		async step(ms = 16) {
			const end = ui.now + ms;
			for (;;) {
				const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
				if (!due) break;
				ui.now = Math.max(ui.now, due.at);
				if (due.every === null) timers = timers.filter((timer) => timer !== due);
				else due.at = ui.now + due.every;
				due.run();
				await turn();
			}
			ui.now = Math.max(ui.now, end);
			uiFrame();
			await turn();
		},
		restore() {
			Object.assign(globalThis, {
				setTimeout: original.setTimeout,
				clearTimeout: original.clearTimeout,
				setInterval: original.setInterval,
				clearInterval: original.clearInterval,
			});
			Date.now = original.now;
			performance.now = original.performanceNow;
		},
	};
}

let surface = 7_000;
/** Mounts the screen on DirectTestHost, runs the checks with a virtual UI-thread Choreographer clock, and returns each report. */
async function ran(table: unknown, mutations: readonly Mutation[] = []) {
	const { createDirectTestHost } = await import(pathToFileURL(join(library, "tests/support/direct-host.ts")).href) as {
		createDirectTestHost(): {
			jsi: {
				getBoundingClientRect(tag: number, includeTransform?: boolean): DirectRect | null;
				motionBatch(ints: Int32Array, floats: Float32Array): boolean;
			};
			engineModule: Record<string, unknown>;
			roots: Record<number, FakeNode[]>;
			emit(target: unknown, type: string, event?: Record<string, unknown>): void;
			install(): { restore(): void };
		};
	};
	const ui: Ui = { now: 0, active: new Map(), transforms: new Map() };
	const host = createDirectTestHost();

	// Provide sibling-index layout boxes (`y = index * 50`) and apply active native UI-thread transforms when `includeTransform` is true.
	host.jsi.getBoundingClientRect = (tag: number, includeTransform = false): DirectRect | null => {
		const found = locateTag(host.roots, tag);
		if (!found) return null;
		return includeTransform ? applyNativeTransforms(host.roots, found.path, found.rect, ui.transforms) : found.rect;
	};

	// Wire unified C++20 `MotionGraphCore` (`motionBatch` KEYFRAME_TRACK=16 / CANCEL_TRACK=17 + DirectEventRing `motionFinish`).
	const CMD_KEYFRAME_TRACK = 16;
	const CMD_CANCEL_TRACK = 17;
	const TRACK_OPACITY = 1 << 0;
	const TRACK_TRANSFORM = 1 << 1;
	const TRACK_BG = 1 << 2;
	const TRACK_RADIUS = 1 << 3;
	const TRACK_BORDER_COLOR = 1 << 4;
	ui.emitFinish = (id: number, finished: boolean) => {
		host.emit(id, "motionFinish", { id, seq: 1, finished, value: finished ? 1 : 0 });
	};
	host.jsi.motionBatch = (ints: Int32Array, floats: Float32Array) => {
		let ii = 0;
		let fi = 0;
		while (ii < ints.length) {
			const cmd = ints[ii++]!;
			if (cmd === CMD_KEYFRAME_TRACK) {
				const id = ints[ii++]!;
				const tag = ints[ii++]!;
				const fill = ints[ii++]!;
				ii++; // easing
				const mask = ints[ii++]!;
				const frames = ints[ii++]!;
				const delay = ints[ii++]!;
				if ((mask & TRACK_BG) !== 0) ii += frames;
				if ((mask & TRACK_BORDER_COLOR) !== 0) ii += frames;
				const duration = floats[fi++] ?? 0;
				if ((mask & TRACK_OPACITY) !== 0) fi += frames;
				let transforms: number[] | null = null;
				if ((mask & TRACK_TRANSFORM) !== 0) {
					transforms = Array.from(floats.subarray(fi, fi + frames * 5));
					fi += frames * 5;
				}
				if ((mask & TRACK_RADIUS) !== 0) fi += frames;
				const anim: NativeAnim = { id, tag, startedAt: ui.now, delay, duration, fill, frames, transforms };
				ui.active.set(id, anim);
				const initial = sampleNativeTransform(anim, ui.now);
				if (initial) ui.transforms.set(tag, initial);
			} else if (cmd === CMD_CANCEL_TRACK) {
				const id = ints[ii++]!;
				const tag = ints[ii++]!;
				ui.active.delete(id);
				ui.transforms.delete(tag);
			} else {
				break;
			}
		}
		return true;
	};

	const installed = host.install();
	const bundle = await load(table, mutations);
	const clock = virtualTime(ui);
	const root = surface++;
	try {
		const probe = bundle.startSurface(root, bundle.Screen, {});
		for (let step = 0; step < 4; step++) await clock.step();
		const reports: { name: string; passed: boolean; detail: string }[] = [];
		let finished = false;
		const running = bundle.runTransitionChecks(probe, (name, passed, detail = "") => { reports.push({ name, passed, detail }); }).finally(() => { finished = true; });
		let steps = 0;
		for (; !finished && steps < 3_000; steps++) await clock.step();
		await running;
		return { reports, steps, ms: ui.now };
	} finally {
		bundle.stopSurface(root);
		clock.restore();
		installed.restore();
	}
}

const failed = (reports: { name: string; passed: boolean }[]) => reports.filter((report) => !report.passed).map((report) => report.name);
const [intro, outro, flip, reversed, busy] = transitionCheckNames;
const engineAnimator = /runtime\/engine-animator\.ts$/;

describe("the transition checks on the host: the real table, lowering, Svelte's transitions, renderer, Direct Engine host and EngineAnimator, with the platform stubbed", () => {
	test("the real animation layer passes every check, in the order the lab reports them, in a few seconds of the UI thread's time", async () => {
		const { reports, ms } = await ran(builtTable());
		expect(reports.map((report) => report.name)).toEqual([...transitionCheckNames]);
		expect(reports.filter((report) => !report.passed)).toEqual([]);
		expect(ms).toBeLessThan(15_000);
	}, 120_000);

	test("an animation that stays attached to its element after it is over (cancel never detaches it) fails the intro check", async () => {
		const reports = await ran(builtTable(), [{
			file: engineAnimator,
			from: "    if (this.playState === \"idle\") return;\n    this.playState = \"idle\";\n    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    activeById.delete(this.id);\n    this.detach();",
			to: "    if (this.playState === \"idle\") return;\n    const wasFinished = this.playState === \"finished\";\n    this.playState = \"idle\";\n    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    activeById.delete(this.id);\n    if (!wasFinished || this.spec.keys.includes('transform') || this.spec.keys.includes('height') || this.node.parent === null) this.detach();",
		}]);
		expect(failed(reports.reports)).toEqual([intro]);
		expect(reports.reports.find((report) => report.name === intro)?.detail).toContain("animatedStyle true");
	}, 120_000);

	test("an outro that ends at once, and not after its duration (the node leaves before half of it), fails the outro check", async () => {
		const reports = await ran(builtTable(), [{
			file: engineAnimator,
			from: "    spec.delay,\n    spec.duration,",
			to: '    spec.delay,\n    spec.keys.includes("transform") && spec.keys.includes("opacity") ? 1 : spec.duration,',
		}]);
		expect(failed(reports.reports)).toEqual([outro]);
		expect(reports.reports.find((report) => report.name === outro)?.detail).toContain("attached at half false");
	}, 120_000);

	test("an item that, when its flip ends, leaves its first-frame transform on the native view instead of restoring base props fails the flip check", async () => {
		const reports = await ran(builtTable(), [
			{
				file: engineAnimator,
				from: "const frameVals = transform[f]!;",
				to: "const frameVals = f === frames - 1 ? transform[0]! : transform[f]!;",
			},
			{
				file: engineAnimator,
				from: "if (this.nativeBacked && this.tag > 0) motionCancelKeyframeTrack(this.id, this.tag);",
				to: "if (this.nativeBacked && this.tag > 0 && !this.spec.keys.includes('transform')) motionCancelKeyframeTrack(this.id, this.tag);",
			},
		]);
		expect(failed(reports.reports)).toEqual([flip]);
		expect(reports.reports.find((report) => report.name === flip)?.detail).toMatch(/moved (?!0\b)/);
	}, 120_000);

	test("cleanup that skips a node once it has left the tree (`node.parent === null`) leaves the animation attached and fails the reversal check", async () => {
		const reports = await ran(builtTable(), [{
			file: engineAnimator,
			from: "    activeById.delete(this.id);\n    this.detach();\n    if (this.nativeBacked && this.tag > 0) motionCancelKeyframeTrack(this.id, this.tag);",
			to: "    activeById.delete(this.id);\n    if (this.node.parent !== null) this.detach();\n    if (this.nativeBacked && this.tag > 0) motionCancelKeyframeTrack(this.id, this.tag);",
		}]);
		expect(failed(reports.reports)).toEqual([reversed]);
		expect(reports.reports.find((report) => report.name === reversed)?.detail).toContain("restore pending true");
	}, 120_000);

	test("progress that the JavaScript thread moves (a timer, not the UI clock) stands still while JS is blocked and fails the check of the UI thread", async () => {
		const reports = await ran(builtTable(), [{
			file: engineAnimator,
			from: `  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly startedAt = now();`,
			to: `  private timer: ReturnType<typeof setTimeout> | null = null;
  private jsElapsed = 0;
  private jsTick: ReturnType<typeof setInterval> | null = null;
  private readonly startedAt = now();`,
		}, {
			file: engineAnimator,
			from: "    if (!spec.empty) st.entries.push(this);",
			to: "    if (!spec.empty) st.entries.push(this);\n    this.jsTick = setInterval(() => { this.jsElapsed = Math.max(0, now() - this.startedAt); }, 16);",
		}, {
			file: engineAnimator,
			from: "    return Math.min(Math.max(0, now() - this.startedAt), this.spec.total);",
			to: "    return Math.min(this.jsElapsed, this.spec.total);",
		}, {
			file: engineAnimator,
			from: "    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    activeById.delete(this.id);\n    if (!this.spec.forwards) this.detach();",
			to: "    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    if (this.jsTick !== null) { clearInterval(this.jsTick); this.jsTick = null; }\n    activeById.delete(this.id);\n    if (!this.spec.forwards) this.detach();",
		}, {
			file: engineAnimator,
			from: "    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    activeById.delete(this.id);\n    this.detach();",
			to: "    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }\n    if (this.jsTick !== null) { clearInterval(this.jsTick); this.jsTick = null; }\n    activeById.delete(this.id);\n    this.detach();",
		}]);
		expect(failed(reports.reports)).toEqual([busy]);
		expect(reports.reports.find((report) => report.name === busy)?.detail).toMatch(/progress [\d.]+ -> [\d.]+ ms/);
	}, 120_000);

	test("a screen that is not mounted is five failures, not a count that fell", async () => {
		const bundle = await load(builtTable(), []);
		const reports: { name: string; passed: boolean; detail: string }[] = [];
		await bundle.runTransitionChecks(undefined, (name, passed, detail = "") => { reports.push({ name, passed, detail }); });
		expect(reports).toHaveLength(transitionCheckNames.length);
		expect(reports.every((report) => !report.passed && report.detail.includes("not mounted"))).toBe(true);
	}, 120_000);

	test("the lab's files written in HTML lower and compile as the app's files do, with nothing to warn about: the screen and its route", async () => {
		const [{ componentOptions, lowersHtml }, { lowerPrimitives }, { compile }] = await Promise.all([
			import(pathToFileURL(join(library, "src/compile-options.ts")).href) as Promise<{ componentOptions(path: string): Parameters<typeof import("svelte/compiler").compile>[1]; lowersHtml(path: string): boolean }>,
			import(pathToFileURL(join(library, "src/lower.ts")).href) as Promise<{ lowerPrimitives(source: string, options: { filename: string; html: boolean; warn: (message: string) => void }): string }>,
			import("svelte/compiler"),
		]);
		for (const file of ["src/lib/native/dev/TransitionsScreen.svelte", "src/routes/__dev/transitions/+mobile.svelte"]) {
			const path = join(platformDir, file);
			const warnings: string[] = [];
			expect([file, lowersHtml(path)]).toEqual([file, true]);
			const lowered = lowerPrimitives(readFileSync(path, "utf8"), { filename: path, html: true, warn: (message) => warnings.push(message) });
			expect([file, warnings]).toEqual([file, []]);
			expect([file, /<(?:div|p|ul|li|button)[\s>]/.test(lowered.replace(/<script[\s\S]*?<\/script>/, ""))]).toEqual([file, false]);
			expect(() => compile(lowered, componentOptions(path))).not.toThrow();
		}
	}, 120_000);
});

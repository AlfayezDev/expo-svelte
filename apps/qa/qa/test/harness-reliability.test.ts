import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { canCaptureForeignViews, checkForeignLibraryAvailability, type ForeignEnv, type ForeignLibraryName } from "../../src/lib/native/dev/foreign-availability.ts";
import { platformDir } from "../lib/paths.ts";
import type { A11yFile, BootFile, ForeignFile, GesturesFile, LabFile, ParityFile, ResilienceFile, SoakFile } from "../lib/types.ts";
import {
	a11yFailures,
	applySuiteVerdict,
	bootFailures,
	evaluateProbeRun,
	foreignFailures,
	gesturesFailures,
	labFailures,
	parityFailures,
	probeFileFailures,
	resilienceFailures,
	soakFailures,
} from "../lib/verdict.ts";

const require = createRequire(import.meta.url);
const repoRoot = resolve(platformDir, "../..");

describe("native-qa suite exit-code verdicts (#187a)", () => {
	const originalExitCode = process.exitCode ?? 0;
	afterEach(() => { process.exitCode = originalExitCode; });

	test("applySuiteVerdict leaves exitCode untouched on pass and sets exitCode=1 on fail", () => {
		const log = console.log;
		console.log = () => undefined;
		try {
			process.exitCode = 0;
			expect(applySuiteVerdict("gestures", [])).toBe(true);
			expect(process.exitCode).toBe(0);
			expect(applySuiteVerdict("gestures", ["adb gestures-pan: failed"])).toBe(false);
			expect(process.exitCode).toBe(1);
		} finally {
			console.log = log;
		}
	});

	test("gesturesFailures catches failed scenarios, incomplete launches, crashes, and missing scenarios", () => {
		const clean = {
			launches: [{
				input: "adb",
				asked: ["gestures-pan"],
				complete: true,
				scenarios: [{ name: "gestures-pan", verdict: "pass", summary: "ok" }],
				crashes: [],
				jsErrors: [],
				engineWarnings: [],
				harnessErrors: [],
			}],
		} as unknown as GesturesFile;
		expect(gesturesFailures(clean)).toEqual([]);

		const failing = {
			launches: [{
				input: "adb",
				asked: ["gestures-pan", "gestures-tap"],
				complete: false,
				scenarios: [{ name: "gestures-pan", verdict: "fail", summary: "0 of 3 swipes" }],
				crashes: ["FATAL EXCEPTION"],
				jsErrors: [],
				engineWarnings: [],
				harnessErrors: ["tap missed"],
			}],
		} as unknown as GesturesFile;
		const reasons = gesturesFailures(failing);
		expect(reasons.some((r) => r.includes("launch incomplete"))).toBe(true);
		expect(reasons.some((r) => r.includes("gestures-pan"))).toBe(true);
		expect(reasons.some((r) => r.includes("missing scenarios (gestures-tap)"))).toBe(true);
		expect(reasons.some((r) => r.includes("crash"))).toBe(true);
		expect(reasons.some((r) => r.includes("harnessError"))).toBe(true);
	});

	test("a11yFailures catches unreachable, order violations, titleFirst=false, focusLeaks, errors, and ignores smallTargets", () => {
		const okScreen = {
			name: "home--ltr-1x",
			error: null,
			unreachable: 0,
			unlabeled: 0,
			notActionable: 0,
			smallTargets: 3, // explicitly non-gated
			stateMismatches: 0,
			orderViolations: 0,
			titleFirst: true,
			focusLeaks: 0,
			stable: true,
		};
		expect(a11yFailures({ aborted: null, screens: [okScreen] } as unknown as A11yFile)).toEqual([]);

		const broken = {
			aborted: null,
			screens: [{
				...okScreen,
				name: "screens-toolbar--ltr-1x",
				unreachable: 2,
				orderViolations: 4,
				titleFirst: false,
				focusLeaks: 1,
			}],
		} as unknown as A11yFile;
		const reasons = a11yFailures(broken);
		expect(reasons).toHaveLength(4);
		expect(reasons.some((r) => r.includes("2 unreachable"))).toBe(true);
		expect(reasons.some((r) => r.includes("4 order violations"))).toBe(true);
		expect(reasons.some((r) => r.includes("title not first"))).toBe(true);
		expect(reasons.some((r) => r.includes("1 focus leaks"))).toBe(true);
	});

	test("foreignFailures fails on failed checks, incomplete launches, or 0-check runs, and allows cleanly skipped uninstalled optional libs", () => {
		const places = ["inline", "row", "sheet"] as const;
		const cleanWithOptionalSkips = {
			asked: ["image", "svelteblur"],
			checks: places.map((where) => ({ library: "svelteblur", where, name: `${where}: mounts`, passed: true, detail: "" })),
			skips: places.map((where) => ({ library: "image", where, name: `${where}: library available`, why: "expo-image (ExpoImage) is not linked in this build" })),
			leftovers: [{ library: "capture", where: "inline", name: "clean", passed: true, detail: "" }],
			unparsed: [],
			launches: [
				{ name: "libraries", complete: true, crashes: [], jsErrors: [], engineWarnings: [] },
				{ name: "leftovers", complete: true, crashes: [], jsErrors: [], engineWarnings: [] },
			],
			bundle: null,
		} as unknown as ForeignFile;
		expect(foreignFailures(cleanWithOptionalSkips)).toEqual([]);

		// Early iOS 42s exit (0 checks logged, libraries incomplete, fatal crash) MUST fail.
		const earlyExit = {
			...cleanWithOptionalSkips,
			asked: ["svelteblur", "svg"],
			checks: [],
			skips: [],
			launches: [
				{ name: "libraries", complete: false, crashes: ["the app (pid 2631) was not running before the lab finished"], jsErrors: [], engineWarnings: [] },
				{ name: "leftovers", complete: true, crashes: [], jsErrors: [], engineWarnings: [] },
			],
		} as unknown as ForeignFile;
		const reasons = foreignFailures(earlyExit);
		expect(reasons.some((r) => r.includes("libraries: launch incomplete"))).toBe(true);
		expect(reasons.some((r) => r.includes("pid 2631"))).toBe(true);
		expect(reasons.some((r) => r.includes("svelteblur: 0 checks logged"))).toBe(true);
		expect(reasons.some((r) => r.includes("svg: 0 checks logged"))).toBe(true);

		// Vacuous run where ALL asked libraries are unavailable MUST fail closed.
		const allUnavailable = {
			...cleanWithOptionalSkips,
			asked: ["image"],
			checks: [],
		} as unknown as ForeignFile;
		expect(foreignFailures(allUnavailable).some((r) => r.includes("none of the asked libraries"))).toBe(true);
	});

	test("labFailures, parityFailures, resilienceFailures, bootFailures, and soakFailures catch real failures", () => {
		expect(labFailures({ runs: [{ complete: true, crashes: [], jsErrors: [], jsErrorCount: 0, engineWarnings: [], checks: { failed: 0, failures: [] }, scenarios: [{ name: "idle", verdict: "pass", summary: "" }] }] } as unknown as LabFile)).toEqual([]);
		expect(labFailures({ runs: [{ complete: true, crashes: [], jsErrors: [], jsErrorCount: 0, engineWarnings: [], checks: { failed: 1, failures: ["bad"] }, scenarios: [{ name: "header-8", verdict: "fail", summary: "jank" }] }] } as unknown as LabFile)).toHaveLength(2);

		expect(parityFailures({ aborted: null, mode: "check", cases: [{ name: "home", verdict: "pass", detail: null }] } as unknown as ParityFile)).toEqual([]);
		expect(parityFailures({ aborted: null, mode: "check", cases: [{ name: "home", verdict: "fail", detail: "120 px" }] } as unknown as ParityFile)).toHaveLength(1);

		expect(resilienceFailures({ aborted: null, steps: [{ index: 1, name: "rot", ok: true, failures: [] }] } as unknown as ResilienceFile)).toEqual([]);
		expect(resilienceFailures({ aborted: null, steps: [{ index: 1, name: "rot", ok: false, failures: ["died"] }] } as unknown as ResilienceFile)).toHaveLength(1);

		expect(bootFailures({ warm: [{ index: 1, error: null, crashes: 0, jsErrors: 0, engineWarnings: 0 }], cold: [] } as unknown as BootFile)).toEqual([]);
		expect(bootFailures({ warm: [{ index: 1, error: "timeout", crashes: 1, jsErrors: 0, engineWarnings: 0 }], cold: [] } as unknown as BootFile)).toHaveLength(2);

		expect(soakFailures({ complete: true, crashes: [], jsErrors: [], engineWarnings: [] } as unknown as SoakFile)).toEqual([]);
		expect(soakFailures({ complete: false, crashes: ["died"], jsErrors: [], engineWarnings: [] } as unknown as SoakFile)).toHaveLength(2);
	});

	test("ios-probe dismissal assertions catch escaped=false on dismissible push/modal/transparentModal/sheet/formSheet and escaped=true on non-dismissible screens", () => {
		// Reproduces the exact rc27 iPhone SE 3 dismissal.json bug that previously printed "ok" and exited 0.
		const rc27Dismissal = {
			name: "dismissal",
			error: null,
			steps: [
				{ name: "form sheet", escaped: false, entriesBefore: 2, entriesAfter: 2, presentedAfter: 3 },
				{ name: "modal", escaped: false, entriesBefore: 2, entriesAfter: 2, presentedAfter: 3 },
				{ name: "sheet", escaped: false, entriesBefore: 2, entriesAfter: 2, presentedAfter: 3 },
				{ name: "pushed screen", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
			],
		};
		const failures = probeFileFailures("dismissal", rc27Dismissal);
		expect(failures.some((f) => f.includes("form sheet") && f.includes("escaped=false"))).toBe(true);
		expect(failures.some((f) => f.includes("modal") && f.includes("escaped=false"))).toBe(true);
		expect(failures.some((f) => f.includes("sheet") && f.includes("escaped=false"))).toBe(true);
		expect(failures.some((f) => f.includes("pushed screen"))).toBe(false);

		// Clean dismissal covering push, modal, transparentModal, sheet, formSheet + non-dismissible screen.
		const cleanDismissal = {
			name: "dismissal",
			error: null,
			steps: [
				{ name: "pushed screen", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
				{ name: "modal", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
				{ name: "transparentModal", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
				{ name: "sheet", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
				{ name: "form sheet", escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 },
				{ name: "non-dismissible modal", dismissible: false, escaped: false, entriesBefore: 2, entriesAfter: 2, presentedAfter: 1 },
			],
		};
		expect(probeFileFailures("dismissal", cleanDismissal)).toEqual([]);

		// Non-dismissible screen escaping MUST fail.
		const leakedNonDismissible = {
			name: "dismissal",
			error: null,
			steps: [{ name: "locked modal", dismissible: false, escaped: true, entriesBefore: 2, entriesAfter: 1, presentedAfter: 0 }],
		};
		expect(probeFileFailures("dismissal", leakedNonDismissible).some((f) => f.includes("expected false on non-dismissible"))).toBe(true);

		// evaluateProbeRun integrates index + payloads + reset/keyboard checks + crash reports.
		const verdict = evaluateProbeRun(
			{ probes: [{ name: "dismissal", error: null, file: "dismissal.json" }, { name: "reset-modal", error: null, file: "reset-modal.json" }, { name: "keyboard", error: null, file: "keyboard.json" }] },
			{
				"dismissal.json": rc27Dismissal,
				"reset-modal.json": { name: "reset-modal", error: null, steps: [{ name: "modal reset +1700", entries: 1, presentedAfter: 0 }] },
				"keyboard.json": { name: "keyboard", error: null, steps: [{ name: "focused", focus: { overlap: 0 } }] },
			},
			[],
		);
		expect(verdict.ok).toBe(false);
		expect(verdict.perProbe.dismissal?.length).toBeGreaterThan(0);
		expect(verdict.perProbe["reset-modal"]).toEqual([]);
		expect(verdict.perProbe.keyboard).toEqual([]);
	});
});

describe("Android smoke Gradle compileSdk alignment plugin (#187b)", () => {
	const plugin = require("../smoke-android-sdk.cjs") as {
		(config: unknown): unknown;
		applySmokeAndroidSdk(contents: string): string;
	};

	test("injects subprojects compileSdk >= 36 alignment idempotently to fix :mixpanel-react-native:checkReleaseAarMetadata", () => {
		const sample = `apply plugin: "expo-root-project"\napply plugin: "com.facebook.react.rootproject"\n`;
		const once = plugin.applySmokeAndroidSdk(sample);
		expect(once).toContain("subprojects { subproject ->");
		expect(once).toContain("if (subproject.state.executed)");
		expect(once).toContain("com.android.library");
		expect(once).toContain("Math.max(36, targetSdk)");
		expect(once).toContain("androidExt.compileSdk = minCompileSdk");
		expect(once).toContain('apply plugin: "expo-root-project"');
		expect(plugin.applySmokeAndroidSdk(once)).toBe(once);
	});
});

describe("foreign library availability detection & R8 view keep rules (#187c)", () => {
	test("detects uninstalled optional foreign libs cleanly in APP_VARIANT=qa without crashing", () => {
		const qaAndroid: ForeignEnv = {
			android: true,
			hasExpoView: () => false,
			hasViewManager: (name) => name === "RNSVGSvgViewAndroid",
			hasTurboModule: () => false,
			hasEngineCaptureView: true,
		};
		expect(checkForeignLibraryAvailability("svelteblur", qaAndroid)).toEqual({ available: true });
		expect(checkForeignLibraryAvailability("svg", qaAndroid)).toEqual({ available: true });
		for (const uninstalled of ["image", "blur", "gradient", "conic", "video", "datetime", "lottie", "pdf", "capture", "rive", "shadow", "text"] as ForeignLibraryName[]) {
			const res = checkForeignLibraryAvailability(uninstalled, qaAndroid);
			expect(res.available).toBe(false);
			if (!res.available) expect(res.reason).toContain("not linked in this build");
		}
		expect(canCaptureForeignViews(qaAndroid)).toBe(true);

		const qaIos: ForeignEnv = {
			android: false,
			hasExpoView: () => false,
			hasViewManager: (name) => name === "RNSVGSvgView",
			hasTurboModule: () => false,
			hasEngineCaptureView: false,
		};
		expect(checkForeignLibraryAvailability("svelteblur", qaIos)).toEqual({ available: true });
		expect(checkForeignLibraryAvailability("svg", qaIos)).toEqual({ available: true });
		expect(checkForeignLibraryAvailability("image", qaIos).available).toBe(false);
		// Without RNViewShot on iOS QA, capture is cleanly disabled instead of looping 14s per check.
		expect(canCaptureForeignViews(qaIos)).toBe(false);
		expect(canCaptureForeignViews({ ...qaIos, hasTurboModule: (name) => name === "RNViewShot" })).toBe(true);
	});

	test("svelte-qa-android preserves Direct Engine view class names under R8 so EngineBlur is not minified to nf0", () => {
		const buildGradle = readFileSync(join(platformDir, "modules/svelte-qa-android/android/build.gradle"), "utf8");
		const rules = readFileSync(join(platformDir, "modules/svelte-qa-android/android/consumer-rules.pro"), "utf8");
		expect(buildGradle).toContain('consumerProguardFiles "consumer-rules.pro"');
		expect(rules).toContain("-keepnames class expo.modules.svelteengine.views.**");
	});

	test("foreign and ios-foreign only expect capture leftover files when capture actually ran checks", () => {
		const androidForeign = readFileSync(join(platformDir, "qa/commands/foreign.ts"), "utf8");
		const iosForeign = readFileSync(join(platformDir, "qa/commands/ios-foreign.ts"), "utf8");
		expect(androidForeign).toContain('parsed.checks.some((entry) => entry.library === "capture")');
		expect(iosForeign).toContain('parsed.checks.some((entry) => entry.library === "capture")');
	});
});

describe("scripts/a16-perf-gate.py separated static-idle vs active-vs-occluded gate (#187d)", () => {
	test("separates /__dev/scale-perf active orbPulse from static /__dev/styles/rect and occluded modal idle without weakening gates", () => {
		const script = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("a16_perf_gate", ${JSON.stringify(join(repoRoot, "scripts/a16-perf-gate.py"))})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 1. Auto mode on /__dev/scale-perf without --tap-before-idle separates active window + static /__dev/styles/rect idle.
plan_scale = mod.resolve_idle_plan("expo-svelte-qa:///__dev/scale-perf", "auto", "", "")
assert plan_scale["mode"] == "active+static", plan_scale
assert plan_scale["sample_active"] is True
assert plan_scale["sample_static"] is True
assert plan_scale["sample_occluded"] is False
assert plan_scale["static_url"] == "expo-svelte-qa:///__dev/styles/rect"

# 2. Auto mode on /__dev/scale-perf WITH --tap-before-idle runs active-vs-occluded comparison.
plan_occ = mod.resolve_idle_plan("expo-svelte-qa:///__dev/scale-perf", "auto", "540,1800", "")
assert plan_occ["mode"] == "occluded", plan_occ
assert plan_occ["sample_active"] is True
assert plan_occ["sample_occluded"] is True
assert plan_occ["sample_static"] is False

# 3. Auto mode on static route /__dev/styles/rect measures static idle directly.
plan_rect = mod.resolve_idle_plan("expo-svelte-qa:///__dev/styles/rect", "auto", "", "")
assert plan_rect["mode"] == "static", plan_rect
assert plan_rect["sample_active"] is False
assert plan_rect["sample_static"] is True

good_frames = {"count": 120, "max_ms": 14.0, "p99_ms": 12.0, "p95_ms": 11.0, "p50_ms": 8.0}
good_input = {"count": 60, "max_ms": 1.2, "p99_ms": 1.0, "p95_ms": 0.9, "p50_ms": 0.5}
meta = {"dropped_outliers": 0}

# 4. Real A16 /__dev/scale-perf active (558 frames, 66.25% CPU) + static /__dev/styles/rect (0 frames, 8.24% CPU) PASSES!
f_pass = mod.evaluate_gates(
    scrub=True, frame_summary=good_frames, input_summary=good_input, gfx_meta=meta,
    max_frame_ms=24.0, max_p99_ms=18.5, max_p95_ms=16.67, max_input_ms=4.0,
    max_idle_frames=0, max_idle_cpu=10.0,
    active_window={"frames": 558, "cpu_pct": 66.25},
    static_idle={"frames": 0, "cpu_pct": 8.24},
)
assert f_pass == [], f_pass

# 5. Active-vs-occluded modal (558 active -> 0 occluded, 8.57% CPU) PASSES, and occluded frame leak FAILS!
f_occ_pass = mod.evaluate_gates(
    scrub=True, frame_summary=good_frames, input_summary=good_input, gfx_meta=meta,
    max_frame_ms=24.0, max_p99_ms=18.5, max_p95_ms=16.67, max_input_ms=4.0,
    max_idle_frames=0, max_idle_cpu=10.0,
    active_window={"frames": 558, "cpu_pct": 66.25},
    occluded_idle={"frames": 0, "cpu_pct": 8.57},
)
assert f_occ_pass == [], f_occ_pass

f_occ_fail = mod.evaluate_gates(
    scrub=True, frame_summary=good_frames, input_summary=good_input, gfx_meta=meta,
    max_frame_ms=24.0, max_p99_ms=18.5, max_p95_ms=16.67, max_input_ms=4.0,
    max_idle_frames=0, max_idle_cpu=10.0,
    active_window={"frames": 558, "cpu_pct": 66.25},
    occluded_idle={"frames": 12, "cpu_pct": 14.2},
)
assert any("Occluded idle rendered frames 12 > 0" in x for x in f_occ_fail), f_occ_fail
assert any("Occluded idle CPU 14.2% > 10.0%" in x for x in f_occ_fail), f_occ_fail

# 6. Static idle regression MUST still fail strictly.
f_static_fail = mod.evaluate_gates(
    scrub=False, frame_summary={"count": 0, "max_ms": 0.0, "p99_ms": 0.0, "p95_ms": 0.0, "p50_ms": 0.0},
    input_summary={"count": 0, "max_ms": 0.0, "p99_ms": 0.0, "p95_ms": 0.0, "p50_ms": 0.0}, gfx_meta=meta,
    max_frame_ms=24.0, max_p99_ms=18.5, max_p95_ms=16.67, max_input_ms=4.0,
    max_idle_frames=0, max_idle_cpu=10.0,
    static_idle={"frames": 3, "cpu_pct": 8.0},
)
assert any("Static idle rendered frames 3 > 0" in x for x in f_static_fail), f_static_fail

# 7. Active window with 0 frames fails (proves animation actually ran before occlusion).
f_dead_active = mod.evaluate_gates(
    scrub=False, frame_summary={"count": 0, "max_ms": 0.0, "p99_ms": 0.0, "p95_ms": 0.0, "p50_ms": 0.0},
    input_summary={"count": 0, "max_ms": 0.0, "p99_ms": 0.0, "p95_ms": 0.0, "p50_ms": 0.0}, gfx_meta=meta,
    max_frame_ms=24.0, max_p99_ms=18.5, max_p95_ms=16.67, max_input_ms=4.0,
    max_idle_frames=0, max_idle_cpu=10.0,
    active_window={"frames": 0, "cpu_pct": 5.0},
    static_idle={"frames": 0, "cpu_pct": 5.0},
)
assert any("Active animated window rendered 0 frames" in x for x in f_dead_active), f_dead_active
print("PY_GATE_TESTS_OK")
`;
		const res = spawnSync("python3", ["-c", script], { encoding: "utf8" });
		expect(res.stderr).toBe("");
		expect(res.status).toBe(0);
		expect(res.stdout.trim()).toBe("PY_GATE_TESTS_OK");
	});

	test("smoke quick-base64 uses v3 API, vite.config enables liveDirection only for smoke, and SvelteEngineModule reconciles app locales (#187)", () => {
		const smokeChecks = readFileSync(join(platformDir, "src/lib/native/dev/smoke-checks.ts"), "utf8");
		expect(smokeChecks).toContain("base64.fromByteArray");
		expect(smokeChecks).toContain("base64.toByteArray");
		expect(smokeChecks).toContain("base64.byteLength");
		expect(smokeChecks).toContain("base64.trimBase64Padding");
		expect(smokeChecks).not.toContain("base64.atob");
		expect(smokeChecks).not.toContain("base64.btoa");

		const viteCfg = readFileSync(join(platformDir, "vite.config.ts"), "utf8");
		expect(viteCfg).toContain('liveDirection: smoke ? "auto" : false');

		const engineMod = readFileSync(
			join(repoRoot, "packages/expo-svelte/native/svelte-core/android/src/main/java/expo/modules/svelteengine/SvelteEngineModule.kt"),
			"utf8",
		);
		expect(engineMod).toContain("LocaleManager::class.java");
		expect(engineMod).toContain("I18nUtil.instance.allowRTL(reactContext, true)");
		expect(engineMod).toContain("I18nUtil.instance.forceRTL(reactContext, false)");
	});
});

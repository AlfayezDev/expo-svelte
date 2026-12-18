/**
 * Unified 3-Layer Native DST Bridge (`native-runner.ts`).
 *
 * Bridges:
 * - Layer 2: Real Kotlin JVM VOPR fuzzer (`tests/dst/native/kotlin/run.sh`) compiled directly against production `.kt` files.
 * - Layer 3: Real C++20 ASan+UBSan VOPR & Android↔iOS differential fuzzer (`tests/dst/native/cpp/run.sh`).
 * - Legacy scripted host suites under `native/svelte-core/android/src/test/*.sh` and `test/ios/*.sh`.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "../..");
const KOTLIN_VOPR_SCRIPT = resolve(import.meta.dirname, "native/kotlin/run.sh");
const CPP_VOPR_SCRIPT = resolve(import.meta.dirname, "native/cpp/run.sh");
const ANDROID_TEST_DIR = resolve(PACKAGE_ROOT, "native/svelte-core/android/src/test");
const IOS_TEST_DIR = resolve(PACKAGE_ROOT, "native/svelte-core/test/ios");

export type NativeVoprOptions = {
  readonly seed?: string;
  readonly steps?: number;
  readonly suite?: string;
  readonly hunt?: boolean;
  readonly probe?: string;
};

export type NativeVoprResult = {
  readonly layer: "kotlin" | "cpp";
  readonly status: "pass" | "fail" | "skip";
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
};

function hasTool(tool: string): boolean {
  return spawnSync("which", [tool], { stdio: "ignore" }).status === 0;
}

/** Runs Layer 2 Real Kotlin JVM VOPR directly against production `.kt` sources. */
export function runKotlinVopr(opts: NativeVoprOptions = {}): NativeVoprResult {
  const t0 = performance.now();
  if (!hasTool("kotlinc") || !hasTool("java")) {
    return { layer: "kotlin", status: "skip", durationMs: 0, stdout: "", stderr: "kotlinc/java not installed on host" };
  }
  const args = [
    KOTLIN_VOPR_SCRIPT,
    "--seed",
    opts.seed ?? "0x1",
    "--steps",
    String(opts.steps ?? 200),
    "--suite",
    opts.suite ?? "all",
    "--hunt",
    String(opts.hunt ?? true),
  ];
  if (opts.probe) args.push("--probe", opts.probe);
  const run = spawnSync("bash", args, { cwd: PACKAGE_ROOT, encoding: "utf8", timeout: 180_000 });
  const durationMs = Math.round(performance.now() - t0);
  if (run.status === 2) {
    return { layer: "kotlin", status: "skip", durationMs, stdout: run.stdout ?? "", stderr: run.stderr ?? "" };
  }
  return {
    layer: "kotlin",
    status: run.status === 0 ? "pass" : "fail",
    durationMs,
    stdout: run.stdout ?? "",
    stderr: run.stderr ?? "",
  };
}

/** Runs Layer 3 Real C++20 ASan+UBSan VOPR & Android↔iOS differential fuzzer. */
export function runCppVopr(opts: NativeVoprOptions = {}): NativeVoprResult {
  const t0 = performance.now();
  if (!hasTool("g++")) {
    return { layer: "cpp", status: "skip", durationMs: 0, stdout: "", stderr: "g++ not installed on host" };
  }
  const args = [
    CPP_VOPR_SCRIPT,
    "--seed",
    opts.seed ?? "0x1",
    "--steps",
    String(opts.steps ?? 500),
    "--suite",
    opts.suite ?? "all",
    "--hunt",
    String(opts.hunt ?? true),
  ];
  if (opts.probe) args.push("--probe", opts.probe);
  const run = spawnSync("bash", args, { cwd: PACKAGE_ROOT, encoding: "utf8", timeout: 120_000 });
  const durationMs = Math.round(performance.now() - t0);
  return {
    layer: "cpp",
    status: run.status === 0 ? "pass" : "fail",
    durationMs,
    stdout: run.stdout ?? "",
    stderr: run.stderr ?? "",
  };
}

export type NativeSuiteSpec = {
  readonly id: string;
  readonly platform: "android" | "ios";
  readonly script: string;
  readonly requiresTool: "kotlinc" | "swiftc";
};

export const NATIVE_SUITES: readonly NativeSuiteSpec[] = [
  { id: "android:engine", platform: "android", script: resolve(ANDROID_TEST_DIR, "engine.sh"), requiresTool: "kotlinc" },
  { id: "android:fetch", platform: "android", script: resolve(ANDROID_TEST_DIR, "fetch.sh"), requiresTool: "kotlinc" },
  { id: "android:websocket", platform: "android", script: resolve(ANDROID_TEST_DIR, "websocket.sh"), requiresTool: "kotlinc" },
  { id: "android:blur", platform: "android", script: resolve(ANDROID_TEST_DIR, "blur.sh"), requiresTool: "kotlinc" },
  { id: "android:push", platform: "android", script: resolve(ANDROID_TEST_DIR, "push.sh"), requiresTool: "kotlinc" },
  { id: "android:location", platform: "android", script: resolve(ANDROID_TEST_DIR, "location.sh"), requiresTool: "kotlinc" },
  { id: "android:appearance", platform: "android", script: resolve(ANDROID_TEST_DIR, "appearance.sh"), requiresTool: "kotlinc" },
  { id: "ios:capture", platform: "ios", script: resolve(IOS_TEST_DIR, "capture.sh"), requiresTool: "swiftc" },
  { id: "ios:location", platform: "ios", script: resolve(IOS_TEST_DIR, "location.sh"), requiresTool: "swiftc" },
  { id: "ios:message", platform: "ios", script: resolve(IOS_TEST_DIR, "message.sh"), requiresTool: "swiftc" },
];

export type NativeSuiteResult = {
  readonly id: string;
  readonly status: "pass" | "fail" | "skip";
  readonly durationMs: number;
  readonly detail?: string;
};

export function runNativeDstSuites(filter?: string): { readonly ok: boolean; readonly results: readonly NativeSuiteResult[] } {
  const selected = filter ? NATIVE_SUITES.filter((s) => s.id === filter || s.id.endsWith(`:${filter}`) || s.platform === filter) : NATIVE_SUITES;
  const results: NativeSuiteResult[] = [];
  let allOk = true;

  for (const suite of selected) {
    const t0 = performance.now();
    if (!existsSync(suite.script)) {
      results.push({ id: suite.id, status: "skip", durationMs: 0, detail: `missing script ${suite.script}` });
      continue;
    }
    if (!hasTool(suite.requiresTool)) {
      results.push({ id: suite.id, status: "skip", durationMs: 0, detail: `${suite.requiresTool} not installed on host` });
      continue;
    }
    const run = spawnSync("bash", [suite.script], { cwd: PACKAGE_ROOT, encoding: "utf8", timeout: 180_000 });
    const durationMs = Math.round(performance.now() - t0);
    if (run.status === 0) {
      results.push({ id: suite.id, status: "pass", durationMs });
    } else {
      allOk = false;
      const tail = `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim().split("\n").slice(-12).join("\n");
      results.push({ id: suite.id, status: "fail", durationMs, detail: tail || `exit ${run.status}` });
    }
  }

  return { ok: allOk, results };
}

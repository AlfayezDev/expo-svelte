/**
 * Unified Native DST Runner (`native-runner.ts`).
 *
 * Bridges `packages/expo-svelte/native/svelte-core/` host-compiled Kotlin, C++ (ASan/UBSan),
 * and Swift DST checks under the same `pnpm dst --native` command as the TypeScript VOPR swarms.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export type NativeSuiteSpec = {
  readonly id: string;
  readonly platform: "android" | "ios";
  readonly script: string;
  readonly requiresTool: "kotlinc" | "swiftc";
};

const PACKAGE_ROOT = resolve(import.meta.dirname, "../..");
const ANDROID_TEST_DIR = resolve(PACKAGE_ROOT, "native/svelte-core/android/src/test");
const IOS_TEST_DIR = resolve(PACKAGE_ROOT, "native/svelte-core/test/ios");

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

function hasTool(tool: string): boolean {
  const probe = spawnSync("which", [tool], { stdio: "ignore" });
  return probe.status === 0;
}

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
    const run = spawnSync("bash", [suite.script], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      timeout: 180_000,
    });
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

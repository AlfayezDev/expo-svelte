import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { expoEnvironment } from "../../src/build.ts";
import { componentOptions, RUNES_ENVIRONMENT_VARIABLE, runesDefaultEnabled, runesEnvironment, runesOption } from "../../src/compile-options.ts";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";

/**
 * What the runes-mode default (`compiler/runes-default.test.ts`) does outside the compiler: the Vite plugin's web target hands SvelteKit the option and vite-plugin-svelte applies it
 * (`fixtures/web-runes-probe.ts`, under Node, in the QA app), and native options default `runes` to `true` while honoring explicit `runes: false` / `EXPO_SVELTE_RUNES`.
 */
const root = resolve(import.meta.dirname, "../../../..");
const app = "/work/app/src/routes/counter/+mobile.svelte";

describe("the web target of the Vite plugin", () => {
  test("expoSvelte({ target: 'web' }) hands SvelteKit the option, and vite-plugin-svelte applies it", () => {
    const ask = (runes: boolean | null) => {
      const done = Bun.spawnSync(["node", join(import.meta.dirname, "fixtures/web-runes-probe.ts"), JSON.stringify(runes)], { cwd: join(root, "apps/qa"), stdout: "pipe", stderr: "pipe" });
      if (done.exitCode !== 0) throw new Error(`the web probe failed:\n${done.stderr.toString().slice(-2000)}`);
      return JSON.parse(done.stdout.toString().trim().split("\n").at(-1) as string) as { compilerOptions: { experimental?: { async?: boolean } }; app: unknown; library: unknown };
    };
    const byDefault = ask(null);
    // The app's SvelteKit options (the async flag the QA app's web build turns on) reach the compiler options alongside.
    expect(byDefault.compilerOptions.experimental?.async).toBe(true);
    expect(byDefault.app).toEqual({ runes: true });
    expect(byDefault.library).toBeNull();
    const off = ask(false);
    expect(off.compilerOptions.experimental?.async).toBe(true);
    expect(off.app).toBeNull();
    expect(off.library).toBeNull();
  }, 60_000);
});

describe("the native Vite options and environment", () => {
  const saved = process.env[RUNES_ENVIRONMENT_VARIABLE];
  afterEach(() => {
    if (saved === undefined) delete process.env[RUNES_ENVIRONMENT_VARIABLE]; else process.env[RUNES_ENVIRONMENT_VARIABLE] = saved;
  });

  test("runes defaults to true and respects explicit false / EXPO_SVELTE_RUNES", () => {
    delete process.env[RUNES_ENVIRONMENT_VARIABLE];
    expect(runesDefaultEnabled()).toBe(true);
    expect(resolveNativeOptions({ root, platform: "android" }).runes).toBe(true);
    expect(resolveNativeOptions({ root, platform: "android", runes: false }).runes).toBe(false);
    process.env[RUNES_ENVIRONMENT_VARIABLE] = "0";
    expect(runesDefaultEnabled()).toBe(false);
    expect(runesOption(app)).toBeUndefined();
    expect(componentOptions(app).runes).toBeUndefined();
    process.env[RUNES_ENVIRONMENT_VARIABLE] = "1";
    expect(runesDefaultEnabled()).toBe(true);
    expect(componentOptions(app).runes).toBe(true);
  });

  test("expoEnvironment preserves runes setting and resolves localhost IPv4-first", () => {
    expect(expoEnvironment(["run:android"], runesEnvironment(false))[RUNES_ENVIRONMENT_VARIABLE]).toBe("0");
    expect(expoEnvironment(["run:android"], runesEnvironment(true))[RUNES_ENVIRONMENT_VARIABLE]).toBe("1");
    process.env[RUNES_ENVIRONMENT_VARIABLE] = "0";
    expect(expoEnvironment(["run:android"], runesEnvironment(undefined))[RUNES_ENVIRONMENT_VARIABLE]).toBe("0");
    expect(expoEnvironment(["start", "--localhost"]).NODE_OPTIONS).toContain("--dns-result-order=ipv4first");
  });
});

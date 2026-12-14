import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { compile, compileModule } from "svelte/compiler";
import { expoEnvironment } from "../../src/build.ts";
import { ASYNC_ENVIRONMENT_VARIABLE, RUNES_ENVIRONMENT_VARIABLE, asyncEnabled, asyncEnvironment, componentOptions, moduleOptions, withWebAsync } from "../../src/compile-options.ts";
import { sourceDirectory } from "../../src/package-root.ts";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { asyncRun } from "../support/async-run.ts";

/**
 * `withExpoSvelte(config, { async: true })` (and `expoSvelte({ async: true })`): Svelte's async mode, which `router.prepare` needs, as an option of the library instead of an import of Svelte's
 * private flag module. It reaches the transformer through the environment, as `runes` does (`runes-default.test.ts`), is part of Metro's cache key, and compiles every Svelte file the
 * transformer sees with `experimental.async`. `node-modules.test.ts` runs the built transformer with it under plain Node.
 */
const root = resolve(import.meta.dirname, "../../../..");
const app = "/work/app/src/routes/counter/+mobile.svelte";
const library = "/work/app/node_modules/some-svelte-lib/Counter.svelte";
const own = join(sourceDirectory, "Router.svelte");

const saved = { async: process.env[ASYNC_ENVIRONMENT_VARIABLE], runes: process.env[RUNES_ENVIRONMENT_VARIABLE] };
afterEach(() => {
  for (const [name, value] of [[ASYNC_ENVIRONMENT_VARIABLE, saved.async], [RUNES_ENVIRONMENT_VARIABLE, saved.runes]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

describe("the setting", () => {
  test("is off unless the environment turns it on, and the environment carries what the app gave", () => {
    expect(asyncEnabled({})).toBe(false);
    expect(asyncEnabled({ [ASYNC_ENVIRONMENT_VARIABLE]: "" })).toBe(false);
    for (const on of ["1", "true", "TRUE", "on", "yes", " 1 "]) expect(asyncEnabled({ [ASYNC_ENVIRONMENT_VARIABLE]: on })).toBe(true);
    for (const off of ["0", "false", "off", "no", "2", "async"]) expect(asyncEnabled({ [ASYNC_ENVIRONMENT_VARIABLE]: off })).toBe(false);
    expect(asyncEnvironment(undefined)).toEqual({});
    expect(asyncEnvironment(true)).toEqual({ EXPO_SVELTE_ASYNC: "1" });
    expect(asyncEnvironment(false)).toEqual({ EXPO_SVELTE_ASYNC: "0" });
  });

  test("resolveNativeOptions defaults async to false and respects explicit async: true/false", () => {
    delete process.env[ASYNC_ENVIRONMENT_VARIABLE];
    expect(resolveNativeOptions({ root, platform: "android" }).async).toBe(false);
    expect(resolveNativeOptions({ root, platform: "android", async: true }).async).toBe(true);
    expect(resolveNativeOptions({ root, platform: "android", async: false }).async).toBe(false);
    expect(componentOptions(app).experimental).toEqual({ customRenderer: "expo-svelte/renderer" });
    process.env[ASYNC_ENVIRONMENT_VARIABLE] = "1";
    expect(componentOptions(app).experimental).toEqual({ customRenderer: "expo-svelte/renderer", async: true });
    expect(moduleOptions("/work/app/src/lib/state.svelte.ts")).toEqual({ filename: "/work/app/src/lib/state.svelte.ts", dev: false, generate: "client", experimental: { async: true } });
    process.env[ASYNC_ENVIRONMENT_VARIABLE] = "0";
    expect(componentOptions(app).experimental).toEqual({ customRenderer: "expo-svelte/renderer" });
    expect(expoEnvironment(["run:android"], asyncEnvironment(true))[ASYNC_ENVIRONMENT_VARIABLE]).toBe("1");
  });
});

describe("what it compiles", () => {
  // A component with no `await`, as nearly all are.
  const plain = "<script>let { a } = $props();</script><native-view>{a}</native-view>";
  // One that needs the option: `await` at the top of a component and in a `$derived`.
  const awaiting = "<script>let { a } = $props(); const value = await Promise.resolve(a); const doubled = $derived(await Promise.resolve(value * 2));</script><native-text>{doubled}</native-text>";
  const flag = "import 'svelte/internal/flags/async';";

  test.skipIf(asyncRun)("every Svelte file the transformer sees: the app's, a library's below node_modules and the package's own, and a Svelte module", () => {
    for (const file of [app, library, own]) {
      expect(compile(plain, componentOptions(file, undefined, true)).js.code, file).toContain(flag);
      expect(compile(plain, componentOptions(file, undefined, false)).js.code, file).not.toContain(flag);
    }
    // The only thing the option adds to a component that has no `await` is the import of the flag (`async-mode-fork.test.ts` compares the rest of the output).
    const module = "let count = $state(0); export const bump = () => { count++; };";
    expect(compileModule(module, moduleOptions("/work/app/src/lib/state.svelte.ts", true)).js.code).toBe(compileModule(module, moduleOptions("/work/app/src/lib/state.svelte.ts", false)).js.code);
  });

  test.skipIf(asyncRun)("and `await` in a component, a derived or the markup compiles only with it", () => {
    expect(() => compile(awaiting, componentOptions(app, undefined, false))).toThrow(/experimental_async|async mode/i);
    expect(compile(awaiting, componentOptions(app, undefined, true)).js.code).toContain(flag);
    const awaited = "let a = $state(1); const later = $derived(await Promise.resolve(a)); export const read = () => later;";
    expect(() => compileModule(awaited, moduleOptions("/work/app/src/lib/later.svelte.ts", false))).toThrow(/experimental_async|async mode/i);
    expect(compileModule(awaited, moduleOptions("/work/app/src/lib/later.svelte.ts", true)).js.code).toContain("later");
  });
});

describe("the web target of the Vite plugin", () => {
  test("withWebAsync adds it to SvelteKit's compiler options under the app's own, and does nothing without the option", () => {
    expect(withWebAsync(undefined, undefined)).toBeUndefined();
    const given = { compilerOptions: { runes: true, experimental: { customRenderer: "x" } } };
    expect(withWebAsync(given, undefined)).toBe(given);
    expect(withWebAsync(given, false)).toBe(given);
    expect(withWebAsync(given, true)).toEqual({ compilerOptions: { runes: true, experimental: { async: true, customRenderer: "x" } } });
    expect(withWebAsync(undefined, true)).toEqual({ compilerOptions: { experimental: { async: true } } });
    expect(withWebAsync({ compilerOptions: { experimental: { async: false } } }, true)).toEqual({ compilerOptions: { experimental: { async: false } } });
  });

  test("expoSvelte({ target: 'web', async }) hands SvelteKit the option, and vite-plugin-svelte applies it", () => {
    const ask = (input: { async?: boolean; kit?: object }) => {
      const done = Bun.spawnSync(["node", join(import.meta.dirname, "fixtures/web-async-probe.ts"), JSON.stringify(input)], { cwd: join(root, "apps/qa"), stdout: "pipe", stderr: "pipe" });
      if (done.exitCode !== 0) throw new Error(`the web probe failed:\n${done.stderr.toString().slice(-2000)}`);
      return (JSON.parse(done.stdout.toString().trim().split("\n").at(-1) as string) as { experimental: Record<string, unknown> | null }).experimental;
    };
    expect(ask({})?.async).toBeUndefined();
    expect(ask({ async: true })?.async).toBe(true);
    expect(ask({ async: true, kit: { compilerOptions: { experimental: { async: false } } } })?.async).toBe(false);
  }, 60_000);
});

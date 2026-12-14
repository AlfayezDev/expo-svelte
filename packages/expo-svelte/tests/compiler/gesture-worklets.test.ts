import { test, expect, spyOn } from "bun:test";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Plugin } from "esbuild";
import { closureEntries } from "../../src/gestures/closure.ts";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeTransformPlugins } from "../../src/vite-native/transform.ts";
import { load, settle, callsOf } from "../gestures/support/harness.ts";

/**
 * The real Vite native toolchain: `.svelte` fixtures and `guards.ts` go through `createNativeTransformPlugins`
 * (Svelte compile + vendored Worklets plugin), and the ESM code that comes out runs in the host bundle.
 */
const projectRoot = new URL("../../../../apps/qa", import.meta.url).pathname;
const outputs = new Map<string, string>();
const transformPlugins = createNativeTransformPlugins(
  resolveNativeOptions({ root: projectRoot, platform: "android", dev: true, resetCache: true }),
).plugins;

function viteTransformed(): Plugin {
  const run = async (path: string) => {
    let code = await readFile(path, "utf8");
    for (const plugin of transformPlugins) {
      const hook = typeof plugin.transform === "function" ? plugin.transform : plugin.transform?.handler;
      if (!hook) continue;
      const res = await (hook as (code: string, id: string) => unknown)(code, path);
      if (typeof res === "string") code = res;
      else if (res && typeof res === "object" && "code" in res && typeof (res as { code?: unknown }).code === "string") {
        code = (res as { code: string }).code;
      }
    }
    outputs.set(path.replace(/.*\//, ""), code);
    return { contents: code, loader: path.endsWith(".ts") ? ("ts" as const) : ("js" as const), resolveDir: dirname(path) };
  };
  return {
    name: "vite-transformed",
    setup(builder) {
      builder.onLoad({ filter: /gesture-worklets-[a-z]+\.svelte$/ }, ({ path }) => run(path));
      builder.onLoad({ filter: /src\/gestures\/guards\.ts$/ }, ({ path }) => run(path));
    },
  };
}
const start = (fixture: string, props: Record<string, unknown> = {}) => load({ fixture, fixtures: resolve(import.meta.dirname, "fixtures"), plugins: [viteTransformed()] }).then((m) => ({ m, run: () => m.startSurface(91, m.Fixture, props) }));

test("an inline callback of a Gesture.X().onY(...) chain is workletized, and its closure holds exactly what it captured", async () => {
  const { m, run } = await start("gesture-worklets-ok.svelte");
  const surface = run() as unknown as { pan: { handlers: Record<string, { __workletHash?: number; __closure?: unknown; __initData?: { code?: string } }>; shouldUseReanimated: boolean } };
  await settle(m);
  const { onUpdate, onEnd } = surface.pan.handlers;
  expect(typeof onUpdate?.__workletHash).toBe("number");
  expect(closureEntries(onUpdate ?? {}).map(([name]) => name)).toEqual(["x"]);
  expect(closureEntries(onEnd ?? {}).map(([name]) => name)).toEqual(["x"]);
  expect(surface.pan.shouldUseReanimated).toBe(true);
  expect(callsOf("attachGestureHandler")[0]?.[3]).toBe(1);
  expect(outputs.get("gesture-worklets-ok.svelte")).toMatch(/__workletHash/);
});

test("a UI-thread callback that reads $state is refused in development, naming the callback, the variable and the way out", async () => {
  const { run } = await start("gesture-worklets-state.svelte");
  let message = "";
  try { run(); } catch (error) { message = (error as Error).message; }
  expect(outputs.get("gesture-worklets-state.svelte")).toMatch(/__closure = \[\s*\$,\s*count\s*\]/);
  expect(message).toContain("The onEnd callback of Gesture.Pan() runs on the UI thread but reads the state \"count\"");
  expect(message).toContain("SharedValue");
  expect(message).toContain(".runOnJS(true)");
  expect(callsOf("createGestureHandler")).toEqual([]);
});

test("a UI-thread callback that reads a prop is refused too", async () => {
  const { run } = await start("gesture-worklets-props.svelte", { limit: 10 });
  expect(run).toThrow("reads the component's props ($props)");
  expect(outputs.get("gesture-worklets-props.svelte")).toMatch(/__closure = \[\s*\$\$props/);
});

test("with .runOnJS(true) the same read is fine: the callback runs on the JS thread and reads live state", async () => {
  const { m, run } = await start("gesture-worklets-runonjs.svelte");
  run();
  await settle(m);
  expect(callsOf("attachGestureHandler")[0]?.[3]).toBe(4);
});

test("Gesture imported under another name is not workletized: the gesture runs on the JS thread and development says so", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { m, run } = await start("gesture-worklets-alias.svelte");
    const surface = run() as unknown as { pan: { handlers: { onUpdate: { __workletHash?: number } } } };
    await settle(m);
    expect(surface.pan.handlers.onUpdate.__workletHash).toBeUndefined();
    expect(callsOf("attachGestureHandler")[0]?.[3]).toBe(4);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([expect.stringContaining("None of the callbacks in Gesture.Pan() are worklets")]);
  } finally {
    warn.mockRestore();
  }
});

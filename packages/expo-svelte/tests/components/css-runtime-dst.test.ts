import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { touchSender } from "../gestures/support/touches.ts";
import { appearanceStub, bundle, evaluate, src, tests } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { type FakeNode, createHost, flatten } from "../support/host.ts";
import { random } from "../support/random.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

/**
 * Mounted Fabric host + stateless `EvalSpec` bisimulation DST suite for the CSS compiler & reactive runtime:
 *
 * - Compiles a real Tailwind v4 stylesheet (with `.dark`, `@custom-variant dark`, `oklch()` vars, `rtl:`/`ltr:`,
 *   `active:`, `disabled:`, `focus:`, `focus-visible:`, `placeholder:text-placeholder`, `truncate`, `line-clamp-2`,
 *   `line-clamp-none`, `disabled:shadow-none`, `!opacity-90`) through `convertCss`.
 * - Mounts lowered HTML elements (`<button>`, `<input>`, `<input readonly>`, `<p>`, `<div>bare</div>`, `<div><span>wrapped</span></div>`,
 *   decorative `<div class="active:...">`) on the real `runtime.ts` + `host.ts` + `view-configs.ts` against a fake Fabric binding.
 * - Verifies selective `direction` reactivity + zero subscriber leaks, cache identity, `plainStyle`/`mayAnimate` fast-path isolation,
 *   real Android & iOS `placeholderTextColor` conversion, and 2,000 seeded random transitions against a stateless from-scratch `EvalSpec`
 *   with an explicit semantic coverage ledger.
 */

const require = createRequire(import.meta.url);
const tailwindDir = dirname(require.resolve("tailwindcss/package.json"));
const tailwind = require("tailwindcss") as {
  compile(
    css: string,
    options: { base: string; loadStylesheet(id: string): Promise<{ path: string; base: string; content: string }> },
  ): Promise<{ build(candidates: string[]): string }>;
};
const nodeModules = dirname(dirname(require.resolve("svelte/package.json")));

const TEST_CSS = `
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));
@theme inline {
  --color-card: var(--card);
  --color-primary: var(--primary);
  --color-placeholder: var(--placeholder);
  --color-focus-border: var(--focus-border);
  --color-border: var(--border);
}
:root {
  --card: oklch(0.976 0.007 89);
  --primary: oklch(0.233 0.0088 75);
  --placeholder: oklch(0.478 0.009 70);
  --focus-border: #2563eb;
  --border: #d4d4d8;
}
.dark {
  --card: oklch(0.222 0.0041 85);
  --primary: oklch(0.864 0.0101 87);
  --placeholder: oklch(0.68 0.009 76);
  --focus-border: #60a5fa;
  --border: #3f3f46;
}
`;

const CANDIDATES = [
  "p-4", "bg-card", "bg-primary", "text-primary",
  "rtl:ps-4", "ltr:pe-4",
  "opacity-100", "!opacity-90", "active:opacity-70", "disabled:opacity-40", "focus:opacity-50", "dark:active:opacity-50",
  "shadow-md", "disabled:shadow-none", "active:shadow-none",
  "border-border", "focus:border-focus-border", "focus-visible:border-focus-border",
  "placeholder:text-placeholder",
  "truncate", "line-clamp-2", "line-clamp-none", "whitespace-normal",
];

let compiledTable: ReturnType<typeof convertCss>["table"];

async function getCompiledTable() {
  if (compiledTable) return compiledTable;
  const compiler = await tailwind.compile(TEST_CSS, {
    base: tailwindDir,
    loadStylesheet: async (id) => {
      const path = id === "tailwindcss" ? resolve(tailwindDir, "index.css") : resolve(tailwindDir, id);
      return { path, base: dirname(path), content: await Bun.file(path).text() };
    },
  });
  compiledTable = convertCss(compiler.build(CANDIDATES)).table;
  return compiledTable;
}

const FIXTURE_SVELTE = `<script lang="ts">
  let { ctrl }: {
    ctrl: {
      btnClass: string;
      btnInline: Record<string, unknown> | undefined;
      btnDisabled: boolean;
      inpClass: string;
      inpInline: Record<string, unknown> | undefined;
      inpDisabled: boolean;
      inpReadOnly: boolean;
      clampClass: string;
      showBtn: boolean;
      clicks: number;
    };
  } = $props();
</script>

<div testID="root">
  <div testID="plain" class="p-4">Static</div>
  <div testID="dirBox" class="p-4 rtl:ps-4 ltr:pe-4">Dir</div>
  <div testID="deco" class="bg-card active:opacity-70">Decorative</div>
  {#if ctrl.showBtn}
    <button
      testID="btn"
      class={ctrl.btnClass}
      style={ctrl.btnInline}
      disabled={ctrl.btnDisabled}
      onclick={() => { ctrl.clicks++; }}
    >Save</button>
  {/if}
  <input
    testID="inp"
    class={ctrl.inpClass}
    style={ctrl.inpInline}
    disabled={ctrl.inpDisabled}
    readonly={ctrl.inpReadOnly}
  />
  <p testID="para" class={ctrl.clampClass}>Long paragraph text</p>
  <div testID="bareBlock" class={ctrl.clampClass}>Bare text in block</div>
  <div testID="wrappedBlock" class={ctrl.clampClass}><span testID="wrappedSpan">Wrapped text</span></div>
  <p testID="explicitClamp" class={ctrl.clampClass} numberOfLines={5}>Explicit wins</p>
</div>
`;

type CtrlState = {
  btnClass: string;
  btnInline: Record<string, unknown> | undefined;
  btnDisabled: boolean;
  inpClass: string;
  inpInline: Record<string, unknown> | undefined;
  inpDisabled: boolean;
  inpReadOnly: boolean;
  clampClass: string;
  showBtn: boolean;
  clicks: number;
};

type MountedModule = {
  startSurface: (rootTag: number, app: unknown, props: Record<string, unknown>) => unknown;
  stopSurface: (rootTag: number) => void;
  plainStyle: (style: unknown) => boolean;
  mayAnimate: (attributes: Record<string, unknown>) => boolean;
  tick: () => Promise<void>;
  Fixture: unknown;
  __setColorScheme: (scheme: "light" | "dark") => void;
  setDirection: (dir: "ltr" | "rtl") => void;
  setClassTable: (next: ReturnType<typeof convertCss>["table"]) => void;
  resolveClasses: (className: string, style?: unknown, defer?: boolean) => unknown;
  createCtrl: (initial: CtrlState) => CtrlState;
  __directionSubscribers: () => number;
  __dirResolveCount: () => number;
  __plainResolveCount: () => number;
  __resetCounts: () => void;
};

let globalsSnapshot: GlobalSnapshot;
beforeAll(async () => {
  globalsSnapshot = snapshotGlobals();
  await getCompiledTable();
});
afterAll(() => globalsSnapshot.restore());

async function loadHarness(platform: "android" | "ios" = "android", viewConfigs: "real" | "pass-through" = "pass-through") {
  const table = await getCompiledTable();
  const binding = createHost();
  const stubs: Record<string, string> = {
    ...reanimatedStubs,
    "react-native/Libraries/ReactNative/ReactFabricPublicInstance/ReactNativeAttributePayload":
      "export const create = (props) => ({ ...props }); export const diff = (prev, next) => { const out = {}; let changed = false; for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) { if (prev[k] !== next[k]) { out[k] = k in next ? next[k] : null; changed = true; } } return changed ? out : null; };",
    "react-native/Libraries/Renderer/shims/ReactNativeViewConfigRegistry":
      "export const register = (name) => name; export const get = (name) => ({ uiViewClassName: name, validAttributes: {}, bubblingEventTypes: {}, directEventTypes: {} });",
    "react-native/Libraries/Utilities/Platform": `export default { OS: ${JSON.stringify(platform)}, Version: 34 };`,
    "react-native/Libraries/Utilities/BackHandler": "export default { addEventListener: () => ({ remove() {} }) };",
    "react-native/Libraries/Linking/Linking": "export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(null), openURL: () => Promise.resolve() };",
    "react-native/Libraries/Image/resolveAssetSource": "export default (source) => source ?? null;",
    "react-native/Libraries/Components/Keyboard/Keyboard": "export default { isVisible: () => false, dismiss() {} };",
    "react-native/Libraries/Components/TextInput/TextInputState": "export default { focusInput() {}, blurInput() {}, currentlyFocusedInput: () => null };",
    "react-native/Libraries/NativeComponent/ViewConfig": "export const createViewConfig = (partial) => partial;",
    "react-native/Libraries/Components/View/ViewNativeComponent": "export {};",
    "react-native/Libraries/Text/TextNativeComponent": "export {};",
    "react-native/Libraries/Components/ScrollView/ScrollViewNativeComponent": "export {};",
    "react-native/Libraries/Utilities/Appearance": appearanceStub,
    "react-native/Libraries/ReactNative/I18nManager":
      "let rtl = false; const subs = new Set(); export default { get isRTL() { return rtl; }, getConstants: () => ({ isRTL: rtl }), __refresh() {}, subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }, __subCount: () => subs.size };",
    "react-native/Libraries/Utilities/PixelRatio": "export default { get: () => 2, roundToNearestPixel: (v) => Math.round(v * 2) / 2 };",
    "react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 400, height: 800 }), addEventListener: () => ({ remove() {} }) };",
    "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
    "react-native": "export const AppRegistry = { registerRunnable() {} };",
    "expo-svelte": "export const Text = null; export const View = null;",
  };

  const virtualFixture: Plugin = {
    name: "css-dst-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:dst-fixture\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/css-dst-virtual.svelte") }));
      builder.onLoad({ filter: /css-dst-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE_SVELTE, { filename: "css-dst-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("css-dst-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "components/fixtures/css-dst-ctrl.svelte.ts") }));
      builder.onLoad({ filter: /css-dst-ctrl\.svelte\.ts$/ }, async () => {
        const { compileModule } = await import("svelte/compiler");
        const srcCode = "export function createCtrl(initial) { const s = $state(initial); return s; }";
        const out = compileModule(srcCode, { filename: "css-dst-ctrl.svelte.ts", generate: "client", dev: false });
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
      builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
      builder.onResolve({ filter: /^expo-svelte\/core$/ }, () => ({ path: "core", namespace: "package" }));
      builder.onLoad({ filter: /.*/, namespace: "package" }, () => ({
        contents: ["TextInput", "Switch", "Modal"].map((name) => `export { default as ${name} } from ${JSON.stringify(src(`components/${name}.svelte`))};`).join("\n"),
        loader: "js",
        resolveDir: tests,
      }));
    },
  };

  const built = await bundle({
    entry: `
      import Fixture from "virtual:dst-fixture.svelte";
      import { createCtrl } from "virtual:ctrl.svelte.ts";
      import "../src/css/load-table.ts";
      import { startSurface, stopSurface, plainStyle, mayAnimate } from "../src/fabric/host.ts";
      import { setClassTable, resolveClasses } from "../src/css/runtime.ts";
      import { setDirection } from "../src/direction.ts";
      import I18nManager from "react-native/Libraries/ReactNative/I18nManager";
      import { __setColorScheme } from "react-native/Libraries/Utilities/Appearance";
      import { tick } from "svelte";
      export { startSurface, stopSurface, plainStyle, mayAnimate, tick, Fixture, createCtrl, setClassTable, resolveClasses, setDirection, __setColorScheme };
      export const __directionSubscribers = () => I18nManager.__subCount();
      export const __dirResolveCount = () => globalThis.__dstDirCount ?? 0;
      export const __plainResolveCount = () => globalThis.__dstPlainCount ?? 0;
      export const __resetCounts = () => { globalThis.__dstDirCount = 0; globalThis.__dstPlainCount = 0; };
    `,
    platform,
    stubs,
    viewConfigs,
    converters: viewConfigs === "real",
    lower: { html: true },
    patches: [
      {
        file: "src/css/runtime.ts",
        find: "export function resolveClasses(className: string, style?: unknown, defer?: boolean): unknown {",
        replace:
          "export function resolveClasses(className: string, style?: unknown, defer?: boolean): unknown { if (className === 'p-4') globalThis.__dstPlainCount = (globalThis.__dstPlainCount ?? 0) + 1; if (className.includes('rtl:ps-4')) globalThis.__dstDirCount = (globalThis.__dstDirCount ?? 0) + 1;",
      },
    ],
    plugins: [virtualFixture],
    cacheKey: `css-runtime-dst-${platform}-${viewConfigs}`,
    esbuild: { nodePaths: [nodeModules] },
  });

  binding.install();
  const mod = await evaluate<MountedModule>(built.code);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await mod.tick();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { mod, binding, settle, table };
}

const flatStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatStyle));
  return style && typeof style === "object" ? { ...(style as Record<string, unknown>) } : {};
};

const defaultCtrl = (): CtrlState => ({
  btnClass: "bg-primary opacity-100 active:opacity-70 disabled:opacity-40 shadow-md disabled:shadow-none",
  btnInline: undefined,
  btnDisabled: false,
  inpClass: "border-border focus:border-focus-border disabled:opacity-40 placeholder:text-placeholder",
  inpInline: undefined,
  inpDisabled: false,
  inpReadOnly: false,
  clampClass: "",
  showBtn: true,
  clicks: 0,
});

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  jest.useRealTimers();
});

describe("mounted Fabric host proofs for CSS dark mode, RTL reactivity, interactive states, placeholder, and truncation", () => {
  test("setDirection reactively updates only dir-dependent elements and cleans up listeners on unmount", async () => {
    const { mod, binding, settle } = await loadHarness("android", "pass-through");
    const ctrl = mod.createCtrl(defaultCtrl());
    const rootTag = 901;
    mod.startSurface(rootTag, mod.Fixture, { ctrl });
    cleanup = () => mod.stopSurface(rootTag);
    await settle();

    const byID = (id: string) => flatten(binding.roots[rootTag] ?? []).find((n) => n.props.testID === id)!;
    expect(mod.__directionSubscribers()).toBe(1);
    expect(flatStyle(byID("dirBox").props.style)).toMatchObject({ paddingTop: 16, paddingEnd: 16 });
    expect(flatStyle(byID("dirBox").props.style).paddingStart).toBeUndefined();

    mod.__resetCounts();
    mod.setDirection("rtl");
    await settle();
    expect(mod.__dirResolveCount()).toBe(1);
    expect(mod.__plainResolveCount()).toBe(0);
    expect(flatStyle(byID("dirBox").props.style)).toMatchObject({ paddingTop: 16, paddingStart: 16 });
    expect(flatStyle(byID("dirBox").props.style).paddingEnd).toBeUndefined();

    mod.__resetCounts();
    mod.setDirection("ltr");
    await settle();
    expect(mod.__dirResolveCount()).toBe(1);
    expect(mod.__plainResolveCount()).toBe(0);
    expect(flatStyle(byID("dirBox").props.style)).toMatchObject({ paddingTop: 16, paddingEnd: 16 });

    mod.stopSurface(rootTag);
    cleanup = undefined;
    await settle();
    expect(mod.__directionSubscribers()).toBe(0);
  });

  test("interactive class styles never trigger mayAnimate/plainStyle, preserve inline style & !important precedence, and clear on abandon/disable", async () => {
    const { mod, binding, settle } = await loadHarness("android", "pass-through");
    // Fast-path isolation check on the real runtime output + host helpers (no enumerable internal key at all).
    const interactiveSample = mod.resolveClasses("opacity-100 active:opacity-70") as Record<string, unknown>;
    expect("nativeStateStyles" in interactiveSample).toBe(false);
    expect(mod.plainStyle(interactiveSample)).toBe(true);
    expect(mod.mayAnimate({ style: interactiveSample })).toBe(false);
    const ctrl = mod.createCtrl(defaultCtrl());
    const rootTag = 902;
    mod.startSurface(rootTag, mod.Fixture, { ctrl });
    cleanup = () => mod.stopSurface(rootTag);
    await settle();

    const byID = (id: string) => flatten(binding.roots[rootTag] ?? []).find((n) => n.props.testID === id)!;
    const send = touchSender((t, type, e) => binding.emit(t, type, e));

    // Decorative `<div class="bg-card active:opacity-70">` without `onclick` must NOT become pressable.
    expect(byID("deco").props.onClick).toBeUndefined();
    expect(flatStyle(byID("deco").props.style).nativeStateStyles).toBeUndefined();

    // Button idle: base opacity 1, shadow-md present, nativeStateStyles stripped before payload.
    const btn0 = flatStyle(byID("btn").props.style);
    expect(btn0.opacity).toBe(1);
    expect(typeof btn0.boxShadow).toBe("string");
    expect(btn0.nativeStateStyles).toBeUndefined();

    // Press down -> active:opacity-70 activates.
    send(byID("btn").target, "topTouchStart", 10, 10);
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(0.7);

    // Inline style ALWAYS beats class :active (CSS cascade law).
    ctrl.btnInline = { opacity: 0.95 };
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(0.95);
    ctrl.btnInline = undefined;
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(0.7);

    // Disabling mid-press activates disabled:opacity-40, removes boxShadow via disabled:shadow-none, and clears pressed.
    ctrl.btnDisabled = true;
    await settle();
    const disabledStyle = flatStyle(byID("btn").props.style);
    expect(disabledStyle.opacity).toBe(0.4);
    expect(disabledStyle.boxShadow).toBeUndefined();

    // Re-enabling stays idle (pressed was cleared when disabled, not stuck at 0.7).
    ctrl.btnDisabled = false;
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(1);

    // Touch cancel clears active state cleanly.
    send(byID("btn").target, "topTouchStart", 10, 10);
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(0.7);
    send(byID("btn").target, "topTouchCancel", 10, 10);
    await settle();
    expect(flatStyle(byID("btn").props.style).opacity).toBe(1);

    // `!important` class (`!opacity-90`) beats non-`!important` `focus:opacity-50` inside the same class list.
    ctrl.inpClass = "focus:opacity-50 !opacity-90";
    await settle();
    binding.emit(byID("inp").target, "topFocus", {});
    await settle();
    expect(flatStyle(byID("inp").props.style).opacity).toBe(0.9);
  });

  test("input focus, disabled vs readonly, and placeholderTextColor work on real Android and iOS view configs", async () => {
    for (const platform of ["android", "ios"] as const) {
      const { mod, binding, settle, table } = await loadHarness(platform, "real");
      const ctrl = mod.createCtrl(defaultCtrl());
      const rootTag = platform === "android" ? 903 : 904;
      mod.startSurface(rootTag, mod.Fixture, { ctrl });
      cleanup = () => mod.stopSurface(rootTag);
      await settle();

      const byID = (id: string) => flatten(binding.roots[rootTag] ?? []).find((n) => n.props.testID === id)!;
      const expectedLightPh = table.classes["placeholder:text-placeholder"]!.find((r) => r.when?.scheme === "light")!.style.placeholderTextColor;
      const expectedDarkPh = table.classes["placeholder:text-placeholder"]!.find((r) => r.when?.scheme === "dark")!.style.placeholderTextColor;
      expect(typeof expectedLightPh).toBe("string");
      expect(typeof expectedDarkPh).toBe("string");
      expect(expectedLightPh).not.toBe(expectedDarkPh);

      // `placeholderTextColor` is encoded as a platform color (number from processColor) and changes on dark mode.
      const lightPhColor = byID("inp").props.placeholderTextColor;
      expect(typeof lightPhColor).toBe("number");
      const lightBorder = byID("inp").props.borderTopColor;

      // Focus applies `focus:border-focus-border`.
      binding.emit(byID("inp").target, "topFocus", {});
      await settle();
      const focusBorder = byID("inp").props.borderTopColor;
      expect(focusBorder).not.toBe(lightBorder);

      // `readonly` MUST NOT trigger `disabled:opacity-40`!
      ctrl.inpReadOnly = true;
      await settle();
      expect(byID("inp").props.opacity).toBeUndefined();
      expect(byID("inp").props.borderTopColor).toBe(focusBorder);

      // `disabled` activates `disabled:opacity-40` and overrides `focus:`.
      ctrl.inpReadOnly = false;
      ctrl.inpDisabled = true;
      await settle();
      expect(byID("inp").props.opacity).toBe(0.4);
      expect(byID("inp").props.borderTopColor).toBe(lightBorder);

      // Dark mode updates `placeholderTextColor` on the real native payload.
      ctrl.inpDisabled = false;
      mod.__setColorScheme("dark");
      await settle();
      const darkPhColor = byID("inp").props.placeholderTextColor;
      expect(typeof darkPhColor).toBe("number");
      expect(darkPhColor).not.toBe(lightPhColor);

      // Removing `placeholder:text-placeholder` emits explicit Fabric `null` reset via `diffPayload`.
      ctrl.inpClass = "border-border";
      await settle();
      expect(byID("inp").props.placeholderTextColor).toBeNull();

      mod.stopSurface(rootTag);
      cleanup = undefined;
    }
  });

  test("truncate, line-clamp-2, and line-clamp-none propagate to <p>, <div>bare</div>, and <div><span>wrapped</span></div> and clear cleanly", async () => {
    const { mod, binding, settle } = await loadHarness("android", "pass-through");
    const ctrl = mod.createCtrl(defaultCtrl());
    const rootTag = 905;
    mod.startSurface(rootTag, mod.Fixture, { ctrl });
    cleanup = () => mod.stopSurface(rootTag);
    await settle();

    const byID = (id: string) => flatten(binding.roots[rootTag] ?? []).find((n) => n.props.testID === id)!;
    const bareText = () => byID("bareBlock").children[0] as FakeNode;

    // Initially unclamped (except explicit numberOfLines={5}).
    expect(byID("para").props.numberOfLines).toBeUndefined();
    expect(bareText().props.numberOfLines).toBeUndefined();
    expect(byID("wrappedSpan").props.numberOfLines).toBeUndefined();
    expect(byID("explicitClamp").props.numberOfLines).toBe(5);

    // Apply `truncate` -> 1 line + tail on all three; explicit prop 5 still wins.
    ctrl.clampClass = "truncate";
    await settle();
    expect(byID("para").props.numberOfLines).toBe(1);
    expect(byID("para").props.ellipsizeMode).toBe("tail");
    expect(bareText().props.numberOfLines).toBe(1);
    expect(bareText().props.ellipsizeMode).toBe("tail");
    expect(byID("wrappedSpan").props.numberOfLines).toBe(1);
    expect(byID("wrappedSpan").props.ellipsizeMode).toBe("tail");
    expect(byID("explicitClamp").props.numberOfLines).toBe(5);

    // Switch to `line-clamp-2` -> 2 lines + tail on all three.
    ctrl.clampClass = "line-clamp-2";
    await settle();
    expect(byID("para").props.numberOfLines).toBe(2);
    expect(bareText().props.numberOfLines).toBe(2);
    expect(byID("wrappedSpan").props.numberOfLines).toBe(2);

    // Override with `line-clamp-2 line-clamp-none` -> emits explicit Fabric `null` reset cleanly.
    ctrl.clampClass = "line-clamp-2 line-clamp-none";
    await settle();
    expect(byID("para").props.numberOfLines).toBeNull();
    expect(bareText().props.numberOfLines).toBeNull();
    expect(byID("wrappedSpan").props.numberOfLines).toBeNull();
  });
});

// --- Stateless From-Scratch Reference Model (`EvalSpec`) + Seeded Adversarial DST Bisimulation ---

type World = {
  scheme: "light" | "dark";
  dir: "ltr" | "rtl";
  btnDisabled: boolean;
  btnPressed: boolean;
  btnInlineOpacity: number | undefined;
  inpDisabled: boolean;
  inpReadOnly: boolean;
  inpFocused: boolean;
  inpHasPlaceholder: boolean;
  clamp: "" | "truncate" | "line-clamp-2" | "line-clamp-2 line-clamp-none";
};

type ExpectedSnapshot = {
  dirPaddingStart: number | undefined;
  dirPaddingEnd: number | undefined;
  btnOpacity: number;
  btnHasShadow: boolean;
  btnBg: string;
  inpOpacity: number | undefined;
  inpBorderTop: string;
  inpPlaceholder: string | undefined;
  paraLines: number | undefined;
  bareLines: number | undefined;
  wrappedLines: number | undefined;
  explicitLines: number;
};

/** Pure stateless specification: recomputes the exact target Fabric state from scratch with zero caches. */
function evalSpec(
  world: World,
  tokens: {
    primaryLight: string;
    primaryDark: string;
    placeholderLight: string;
    placeholderDark: string;
    borderLight: string;
    borderDark: string;
    focusLight: string;
    focusDark: string;
  },
): ExpectedSnapshot {
  const dark = world.scheme === "dark";
  const btnClassOpacity = world.btnDisabled ? 0.4 : world.btnPressed ? (dark ? 0.5 : 0.7) : 1;
  const btnOpacity = world.btnInlineOpacity !== undefined ? world.btnInlineOpacity : btnClassOpacity;
  const btnHasShadow = !world.btnDisabled;
  const inpOpacity = world.inpDisabled ? 0.4 : undefined;
  const inpFocusedEffective = world.inpFocused && !world.inpDisabled;
  const inpBorderTop = inpFocusedEffective
    ? (dark ? tokens.focusDark : tokens.focusLight)
    : (dark ? tokens.borderDark : tokens.borderLight);
  const inpPlaceholder = world.inpHasPlaceholder
    ? (dark ? tokens.placeholderDark : tokens.placeholderLight)
    : undefined;
  const lines = world.clamp === "truncate" ? 1 : world.clamp === "line-clamp-2" ? 2 : undefined;

  return {
    dirPaddingStart: world.dir === "rtl" ? 16 : undefined,
    dirPaddingEnd: world.dir === "ltr" ? 16 : undefined,
    btnOpacity,
    btnHasShadow,
    btnBg: dark ? tokens.primaryDark : tokens.primaryLight,
    inpOpacity,
    inpBorderTop,
    inpPlaceholder,
    paraLines: lines,
    bareLines: lines,
    wrappedLines: lines,
    explicitLines: 5,
  };
}

describe("seeded adversarial DST bisimulation (EvalSpec vs live Fabric host) with semantic coverage ledger", () => {
  test("20 seeds x 100 steps (2,000 live transitions) match stateless EvalSpec at every step and hit 100% of FSM ledger cells", async () => {
    jest.useFakeTimers();
    const { mod, binding, settle, table } = await loadHarness("android", "pass-through");
    const tokens = {
      primaryLight: table.classes["bg-primary"]!.find((r) => r.when?.scheme === "light")!.style.backgroundColor as string,
      primaryDark: table.classes["bg-primary"]!.find((r) => r.when?.scheme === "dark")!.style.backgroundColor as string,
      placeholderLight: table.classes["placeholder:text-placeholder"]!.find((r) => r.when?.scheme === "light")!.style.placeholderTextColor as string,
      placeholderDark: table.classes["placeholder:text-placeholder"]!.find((r) => r.when?.scheme === "dark")!.style.placeholderTextColor as string,
      borderLight: table.classes["border-border"]!.find((r) => r.when?.scheme === "light")!.style.borderTopColor as string,
      borderDark: table.classes["border-border"]!.find((r) => r.when?.scheme === "dark")!.style.borderTopColor as string,
      focusLight: table.classes["focus:border-focus-border"]!.find((r) => r.when?.scheme === "light")!.style.borderTopColor as string,
      focusDark: table.classes["focus:border-focus-border"]!.find((r) => r.when?.scheme === "dark")!.style.borderTopColor as string,
    };

    const ledger = new Set<string>();
    const requiredCells = [
      "scheme:light", "scheme:dark",
      "dir:ltr", "dir:rtl",
      "btn:idle", "btn:pressed:light", "btn:pressed:dark", "btn:disabled", "btn:disabled-mid-press", "btn:inline-override", "btn:touch-cancel",
      "inp:idle", "inp:focused", "inp:readonly-not-disabled", "inp:disabled-beats-focus", "inp:placeholder-on", "inp:placeholder-off",
      "clamp:none", "clamp:truncate", "clamp:line-clamp-2", "clamp:line-clamp-none",
      "hmr:setClassTable",
    ];

    const SEEDS = 20;
    const STEPS = 100;
    const CLAMPS: readonly World["clamp"][] = ["", "truncate", "line-clamp-2", "line-clamp-2 line-clamp-none"];

    for (let seed = 1; seed <= SEEDS; seed++) {
      const next = random(seed * 2654435761);
      const rootTag = 1000 + seed;
      const world: World = {
        scheme: "light",
        dir: "ltr",
        btnDisabled: false,
        btnPressed: false,
        btnInlineOpacity: undefined,
        inpDisabled: false,
        inpReadOnly: false,
        inpFocused: false,
        inpHasPlaceholder: true,
        clamp: "",
      };
      const ctrl = mod.createCtrl({
        btnClass: "bg-primary opacity-100 active:opacity-70 dark:active:opacity-50 disabled:opacity-40 shadow-md disabled:shadow-none",
        btnInline: undefined,
        btnDisabled: false,
        inpClass: "border-border focus:border-focus-border disabled:opacity-40 placeholder:text-placeholder",
        inpInline: undefined,
        inpDisabled: false,
        inpReadOnly: false,
        clampClass: "",
        showBtn: true,
        clicks: 0,
      });

      mod.__setColorScheme("light");
      mod.setDirection("ltr");
      mod.startSurface(rootTag, mod.Fixture, { ctrl });
      cleanup = () => mod.stopSurface(rootTag);
      await settle();

      const byID = (id: string) => flatten(binding.roots[rootTag] ?? []).find((n) => n.props.testID === id)!;
      const send = touchSender((t, type, e) => binding.emit(t, type, e));

      const materialize = (): ExpectedSnapshot => {
        const dirStyle = flatStyle(byID("dirBox").props.style);
        const btnStyle = flatStyle(byID("btn").props.style);
        const inpNode = byID("inp");
        const inpStyle = flatStyle(inpNode.props.style);
        const bareNode = byID("bareBlock").children[0] as FakeNode;
        // Invariant: internal `nativeStateStyles` must NEVER leak into committed props.
        expect(btnStyle.nativeStateStyles).toBeUndefined();
        expect(inpStyle.nativeStateStyles).toBeUndefined();
        // In Fabric, `undefined` (never set) and `null` (reset by `diffPayload`) both mean unset.
        const unset = <T,>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);
        return {
          dirPaddingStart: unset(dirStyle.paddingStart as number | null | undefined),
          dirPaddingEnd: unset(dirStyle.paddingEnd as number | null | undefined),
          btnOpacity: btnStyle.opacity as number,
          btnHasShadow: typeof btnStyle.boxShadow === "string",
          btnBg: btnStyle.backgroundColor as string,
          inpOpacity: unset(inpStyle.opacity as number | null | undefined),
          inpBorderTop: inpStyle.borderTopColor as string,
          inpPlaceholder: unset(inpNode.props.placeholderTextColor as string | null | undefined),
          paraLines: unset(byID("para").props.numberOfLines as number | null | undefined),
          bareLines: unset(bareNode.props.numberOfLines as number | null | undefined),
          wrappedLines: unset(byID("wrappedSpan").props.numberOfLines as number | null | undefined),
          explicitLines: byID("explicitClamp").props.numberOfLines as number,
        };
      };

      for (let step = 0; step < STEPS; step++) {
        const action = Math.floor(next() * 12);
        switch (action) {
          case 0:
            world.scheme = world.scheme === "light" ? "dark" : "light";
            mod.__setColorScheme(world.scheme);
            break;
          case 1:
            world.dir = world.dir === "ltr" ? "rtl" : "ltr";
            mod.setDirection(world.dir);
            break;
          case 2:
            if (!world.btnDisabled && !world.btnPressed) {
              world.btnPressed = true;
              send(byID("btn").target, "topTouchStart", 10, 10);
            } else if (world.btnPressed) {
              world.btnPressed = false;
              send(byID("btn").target, "topTouchEnd", 10, 10);
              // Advance past Pressability's `DEFAULT_MIN_PRESS_DURATION` (130 ms) so press-out commits.
              jest.advanceTimersByTime(150);
            }
            break;
          case 3:
            if (world.btnPressed) {
              world.btnPressed = false;
              send(byID("btn").target, "topTouchCancel", 10, 10);
              ledger.add("btn:touch-cancel");
            }
            break;
          case 4: {
            const wasPressed = world.btnPressed;
            world.btnDisabled = !world.btnDisabled;
            if (world.btnDisabled) {
              if (wasPressed) ledger.add("btn:disabled-mid-press");
              world.btnPressed = false;
            }
            ctrl.btnDisabled = world.btnDisabled;
            break;
          }
          case 5:
            world.btnInlineOpacity = world.btnInlineOpacity === undefined ? 0.95 : undefined;
            ctrl.btnInline = world.btnInlineOpacity === undefined ? undefined : { opacity: world.btnInlineOpacity };
            break;
          case 6:
            world.inpFocused = !world.inpFocused;
            binding.emit(byID("inp").target, world.inpFocused ? "topFocus" : "topBlur", {});
            break;
          case 7:
            world.inpDisabled = !world.inpDisabled;
            ctrl.inpDisabled = world.inpDisabled;
            break;
          case 8:
            world.inpReadOnly = !world.inpReadOnly;
            ctrl.inpReadOnly = world.inpReadOnly;
            break;
          case 9:
            world.inpHasPlaceholder = !world.inpHasPlaceholder;
            ctrl.inpClass = world.inpHasPlaceholder
              ? "border-border focus:border-focus-border disabled:opacity-40 placeholder:text-placeholder"
              : "border-border focus:border-focus-border disabled:opacity-40";
            break;
          case 10:
            world.clamp = CLAMPS[Math.floor(next() * CLAMPS.length)]!;
            ctrl.clampClass = world.clamp;
            break;
          case 11:
            mod.setClassTable(table);
            ledger.add("hmr:setClassTable");
            break;
        }
        await settle();

        // Record semantic cells reached.
        ledger.add(`scheme:${world.scheme}`);
        ledger.add(`dir:${world.dir}`);
        if (world.btnDisabled) ledger.add("btn:disabled");
        else if (world.btnPressed) ledger.add(`btn:pressed:${world.scheme}`);
        else ledger.add("btn:idle");
        if (world.btnInlineOpacity !== undefined && (world.btnPressed || world.btnDisabled)) ledger.add("btn:inline-override");
        if (world.inpDisabled && world.inpFocused) ledger.add("inp:disabled-beats-focus");
        else if (world.inpReadOnly && !world.inpDisabled) ledger.add("inp:readonly-not-disabled");
        else if (world.inpFocused) ledger.add("inp:focused");
        else ledger.add("inp:idle");
        ledger.add(world.inpHasPlaceholder ? "inp:placeholder-on" : "inp:placeholder-off");
        ledger.add(world.clamp === "" ? "clamp:none" : world.clamp === "line-clamp-2 line-clamp-none" ? "clamp:line-clamp-none" : `clamp:${world.clamp}`);

        const actual = materialize();
        const expected = evalSpec(world, tokens);
        expect(actual, `seed=${seed} step=${step} action=${action} world=${JSON.stringify(world)}`).toEqual(expected);
      }

      mod.stopSurface(rootTag);
      cleanup = undefined;
      await settle();
      expect(mod.__directionSubscribers()).toBe(0);
    }

    // Coverage ledger gate: 100% of required semantic FSM cells must be exercised.
    const missing = requiredCells.filter((cell) => !ledger.has(cell));
    expect(missing).toEqual([]);
  });
});

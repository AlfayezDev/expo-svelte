import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { splitTop } from "../../src/css/parse.ts";
import { appearanceStub, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();
const require = createRequire(import.meta.url);
const tailwindRoot = dirname(require.resolve("tailwindcss/package.json"));
const pkgRoot = resolve(tests, "..");

async function compileTailwind(css: string, candidates: string[]): Promise<string> {
  const { compile } = (await import("tailwindcss")) as { compile: (css: string, options: object) => Promise<{ build: (candidates: string[]) => string }> };
  const loadStylesheet = async (id: string, base: string) => {
    const path = id === "tailwindcss" ? join(tailwindRoot, "index.css") : resolve(base, id);
    return { path, base: dirname(path), content: readFileSync(path, "utf8") };
  };
  const compiled = await compile(css, { base: tailwindRoot, loadStylesheet });
  return compiled.build(candidates);
}

const FIXTURE_SVELTE = `<div class="text-[#2563eb]">
  <div testID="modal" class="w-[min(328px,calc(100vw-1rem))] max-h-[min(24rem,70dvh)] p-[max(16px,env(safe-area-inset-top))]"></div>
  <div testID="clamped" class="w-[clamp(100px,50vw,400px)]"></div>
  <div testID="ring-box" class="ring-2 outline-2 outline-current"></div>
  <span testID="hidden-label" class="pointer-events-none invisible">Hidden</span>
</div>`;

type Harness = {
  Fixture: unknown;
  startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
  stopSurface: (tag: number) => void;
  resolveClasses: (className: string, style?: unknown, defer?: boolean) => unknown;
  setClassTable: (table: ReturnType<typeof convertCss>["table"]) => void;
  normalizeTimingFunction: (fn: unknown) => unknown;
  normalizeKeyframeSelector: (sel: unknown) => number[];
  normalizeCSSTransitionProperties: (cfg: unknown) => { specificProperties?: Set<string>; settings: Record<string, { duration?: number }> } | null;
  setWindow: (w: number, h: number) => void;
  setInsets: (next: { top: number; right: number; bottom: number; left: number }) => void;
  tick: () => Promise<void>;
};

async function loadHarness(table: ReturnType<typeof convertCss>["table"]): Promise<Harness> {
  const virtualPlugin: Plugin = {
    name: "css-157-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:c157-fixture\.svelte$/ }, () => ({ path: resolve(tests, "compiler/fixtures/c157-virtual.svelte") }));
      builder.onLoad({ filter: /c157-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE_SVELTE, { filename: "c157-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("c157-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
      builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
    },
  };
  return load<Harness>({
    plugins: [virtualPlugin],
    stubs: {
      ...reanimatedStubs,
      "react-native": "export const Platform = { OS: 'android', select: (o) => o.android ?? o.default };",
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/Utilities/Dimensions": `
        let win = { width: 320, height: 500, scale: 2, fontScale: 1 };
        const listeners = new Set();
        export const __setWindow = (width, height) => {
          win = { ...win, width, height };
          for (const fn of [...listeners]) fn({ window: win, screen: win });
        };
        export default {
          get: () => win,
          addEventListener: (_event, fn) => { listeners.add(fn); return { remove() { listeners.delete(fn); } }; },
        };
      `,
      "expo-modules-core": `
        let currentInsets = { top: 10, right: 0, bottom: 0, left: 0, keyboardHeight: 0, keyboardVisible: false, frame: { x: 0, y: 0, width: 0, height: 0 } };
        const listeners = new Set();
        export const __setInsets = (next) => {
          currentInsets = { ...currentInsets, ...next };
          for (const fn of [...listeners]) fn(currentInsets);
        };
        export const EventEmitter = class {};
        export const requireOptionalNativeModule = (name) =>
          name === "SvelteInsets"
            ? {
                getInsets: () => currentInsets,
                addListener: (event, fn) => {
                  if (event === "insets") listeners.add(fn);
                  return { remove() { listeners.delete(fn); } };
                },
              }
            : null;
      `,
    },
    entry: `
      import Fixture from "virtual:c157-fixture.svelte";
      import ${JSON.stringify(src("css/load-table.ts"))};
      import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
      import { resolveClasses, setClassTable } from ${JSON.stringify(src("css/runtime.ts"))};
      import { normalizeTimingFunction } from ${JSON.stringify(join(pkgRoot, "vendor/react-native-reanimated/src/css/native/normalization/common/settings.ts"))};
      import { normalizeKeyframeSelector } from ${JSON.stringify(join(pkgRoot, "vendor/react-native-reanimated/src/css/native/normalization/animation/keyframes.ts"))};
      import { normalizeCSSTransitionProperties } from ${JSON.stringify(join(pkgRoot, "vendor/react-native-reanimated/src/css/native/normalization/transition/config.ts"))};
      import { __setWindow as setWindow } from "react-native/Libraries/Utilities/Dimensions";
      import { __setInsets as setInsets } from "expo-modules-core";
      import { tick } from "svelte";
      export { Fixture, startSurface, stopSurface, resolveClasses, setClassTable, normalizeTimingFunction, normalizeKeyframeSelector, normalizeCSSTransitionProperties, setWindow, setInsets, tick };
    `,
  });
}

function byTestId(rootTag: number, testID: string): FakeNode {
  const found = host.nodes(rootTag).find((n) => n.props.testID === testID);
  if (!found) throw new Error(`missing node testID=${testID}`);
  return found;
}

describe("#157 CSS properties, Reanimated CSS motion, rings, corners, and dynamic min/max/clamp", () => {
  test("Tailwind 4.3.5 conversion, Reanimated normalizer compatibility, visibility cascade, and ring composition", async () => {
    const css = await compileTailwind(
      `
@import "tailwindcss";
@layer components {
  .squircle { border-radius: 16px; -rn-border-curve: continuous; }
  .shape-squircle { border-radius: 12px; corner-shape: squircle; }
  .step-ease { transition-property: opacity; transition-duration: 300ms; transition-timing-function: steps(4, jump-end); }
  .lin-ease { transition-property: transform; transition-duration: 200ms; transition-timing-function: linear(0, 0.25 40%, 1); }
}
@keyframes unused-kf { from { opacity: 0; } to { opacity: 1; } }
`,
      [
        "visible", "invisible", "collapse",
        "pointer-events-none", "pointer-events-auto",
        "ring", "ring-2", "ring-0", "!ring-0", "ring-inset", "ring-blue-500", "ring-blue-500/40", "ring-offset-2", "ring-offset-white",
        "outline", "outline-2", "outline-none", "outline-blue-500", "outline-offset-2", "outline-current",
        "shadow-md",
        "transition", "transition-opacity", "transition-colors", "transition-transform", "transition-all", "transition-none",
        "duration-120", "duration-200", "delay-100", "ease-out", "ease-in-out",
        "animate-spin", "animate-pulse", "animate-bounce", "animate-ping", "animate-none", "!animate-none",
        "fill-current", "fill-blue-500", "stroke-current", "stroke-2",
        "w-[min(328px,calc(100vw-1rem))]", "max-h-[min(24rem,70dvh)]", "p-[max(16px,env(safe-area-inset-top))]", "w-[clamp(100px,50vw,400px)]",
        "squircle", "shape-squircle", "step-ease", "lin-ease", "rounded-xl", "opacity-50",
      ],
    );

    const { table, unsupported } = convertCss(css);
    expect(unsupported).toEqual([]);

    // Only referenced @keyframes are emitted (unused-kf is pruned).
    expect(Object.keys(table.keyframes ?? {}).sort()).toEqual(["bounce", "ping", "pulse", "spin"]);
    expect(table.keyframes?.["unused-kf"]).toBeUndefined();

    // `continuousCorners: true` adds borderCurve: "continuous" automatically on non-zero borderRadius classes.
    const withContinuous = convertCss(css, { continuousCorners: true });
    expect(withContinuous.table.classes["rounded-xl"]?.[0]?.style.borderCurve).toBe("continuous");
    expect(table.classes["rounded-xl"]?.[0]?.style.borderCurve).toBeUndefined();
    expect(table.classes.squircle?.[0]?.style.borderCurve).toBe("continuous");
    expect(table.classes["shape-squircle"]?.[0]?.style.borderCurve).toBe("continuous");

    // `outline-2` keeps `outlineStyle: "solid"` (fixed default-var skip bug).
    expect(table.classes["outline-2"]?.[0]?.style).toEqual({ outlineStyle: "solid", outlineWidth: 2 });
    expect(table.classes["outline-none"]?.[0]?.style).toEqual({ outlineStyle: null, outlineWidth: 0 });
    expect(table.classes["outline-current"]?.[0]?.style).toEqual({ outlineColor: "currentColor" });

    // SVG presentation properties.
    expect(table.classes["fill-current"]?.[0]?.style).toEqual({ fill: "currentColor" });
    expect(table.classes["stroke-current"]?.[0]?.style).toEqual({ stroke: "currentColor" });
    expect(table.classes["stroke-2"]?.[0]?.style).toEqual({ strokeWidth: 2 });

    const m = await loadHarness(table);
    const { resolveClasses, normalizeTimingFunction, normalizeKeyframeSelector, normalizeCSSTransitionProperties } = m;

    // Visibility cascade preserves underlying opacity/pointerEvents when toggled back to `visible`.
    expect(resolveClasses("invisible")).toEqual({ opacity: 0, pointerEvents: "none" });
    expect(resolveClasses("opacity-50 invisible")).toEqual({ opacity: 0, pointerEvents: "none" });
    expect(resolveClasses("opacity-50 invisible visible")).toEqual({ opacity: 0.5 });
    expect(resolveClasses("pointer-events-none invisible visible")).toEqual({ pointerEvents: "none" });

    // Rings compose with offset + inset + boxShadow; `ring-0` clears ring while keeping shadow.
    const composedRing = resolveClasses("ring-2 ring-blue-500/40 ring-offset-2 ring-offset-white shadow-md") as Record<string, unknown>;
    expect(typeof composedRing.boxShadow).toBe("string");
    expect(splitTop(composedRing.boxShadow as string, ",")).toHaveLength(4);
    expect(composedRing["ring:width"]).toBeUndefined();
    expect(composedRing["ring:color"]).toBeUndefined();

    const insetRing = resolveClasses("ring-2 ring-inset ring-blue-500") as Record<string, unknown>;
    expect((insetRing.boxShadow as string).startsWith("inset 0px 0px 0px 2px ")).toBe(true);

    const clearedRing = resolveClasses("ring-2 !ring-0 shadow-md") as Record<string, unknown>;
    expect(clearedRing.boxShadow).toBe("0px 4px 6px -1px rgba(0, 0, 0, 0.1), 0px 2px 4px -2px rgba(0, 0, 0, 0.1)");

    // Zero Reanimated boot cost: stray `duration-200 ease-out`, `transition-none`, and `animate-none` strip all CSS animation/transition keys.
    expect(resolveClasses("duration-200 ease-out")).toBeUndefined();
    expect(resolveClasses("transition-transform duration-120 transition-none")).toBeUndefined();
    expect(resolveClasses("animate-none")).toBeUndefined();
    expect(resolveClasses("animate-spin !animate-none")).toBeUndefined();

    // Active transition hydrates parametrized cubic-bezier / steps / linear easings that pass Reanimated's real normalizers!
    const tr = resolveClasses("transition-transform duration-120 ease-out") as Record<string, unknown>;
    expect(tr.transitionProperty).toBe("transform");
    expect(tr.transitionDuration).toBe("120ms");
    expect(normalizeTimingFunction(tr.transitionTimingFunction)).toEqual({
      name: "cubicBezier",
      x1: 0,
      y1: 0,
      x2: 0.2,
      y2: 1,
    });
    const normalizedTr = normalizeCSSTransitionProperties(tr);
    expect([...(normalizedTr?.specificProperties ?? [])]).toEqual(["transform"]);
    expect(normalizedTr?.settings.transform?.duration).toBe(120);
    // Same identity on repeated lookups so Reanimated `shallowEqual` passes in O(1).
    expect(resolveClasses("transition-transform duration-120 ease-out")).toBe(tr);

    const stepStyle = resolveClasses("step-ease") as Record<string, unknown>;
    expect(normalizeTimingFunction(stepStyle.transitionTimingFunction)).toEqual({
      name: "steps",
      points: [
        { x: 0, y: 0 },
        { x: 0.25, y: 0.25 },
        { x: 0.5, y: 0.5 },
        { x: 0.75, y: 0.75 },
        { x: 1, y: 1 },
      ],
    });

    const linStyle = resolveClasses("lin-ease") as Record<string, unknown>;
    expect(normalizeTimingFunction(linStyle.transitionTimingFunction)).toEqual({
      name: "linear",
      points: [
        { x: 0, y: 0 },
        { x: 0.4, y: 0.25 },
        { x: 1, y: 1 },
      ],
    });

    // Animations resolve deduplicated `@kf:*` objects whose stops + easings pass Reanimated's keyframe normalizers!
    for (const cls of ["animate-spin", "animate-pulse", "animate-bounce", "animate-ping"]) {
      const anim = resolveClasses(cls) as Record<string, unknown>;
      const kf = anim.animationName as Record<string, Record<string, unknown>>;
      expect(typeof kf).toBe("object");
      for (const [selector, block] of Object.entries(kf)) {
        expect(normalizeKeyframeSelector(selector).length).toBeGreaterThan(0);
        if (block.animationTimingFunction !== undefined) {
          expect(normalizeTimingFunction(block.animationTimingFunction)).toBeDefined();
        }
      }
      // Repeated lookups share exact frozen keyframe reference (`===`).
      expect((resolveClasses(cls) as Record<string, unknown>).animationName).toBe(kf);
    }
    // `animate-bounce` 50% keyframe has `transform: []` (not null) and distinct JSON strings for its two cubic-bezier stops!
    const bounceKf = (resolveClasses("animate-bounce") as Record<string, unknown>).animationName as Record<string, Record<string, unknown>>;
    expect(bounceKf["50%"]?.transform).toEqual([]);
    expect(JSON.stringify(bounceKf["0%"]?.animationTimingFunction)).not.toBe(JSON.stringify(bounceKf["50%"]?.animationTimingFunction));
  });

  test("mounted Fabric host resolves dynamic min/max/clamp reactively and resolves currentColor in ring/outline", async () => {
    const css = await compileTailwind("@import 'tailwindcss';", [
      "w-[min(328px,calc(100vw-1rem))]",
      "max-h-[min(24rem,70dvh)]",
      "p-[max(16px,env(safe-area-inset-top))]",
      "w-[clamp(100px,50vw,400px)]",
      "ring-2",
      "outline-2",
      "outline-current",
      "text-[#2563eb]",
      "pointer-events-none",
      "invisible",
    ]);
    const { table, unsupported } = convertCss(css);
    expect(unsupported).toEqual([]);

    const m = await loadHarness(table);
    m.startSurface(1, m.Fixture);
    try {
      // Initial window 320x500, inset top 10:
      // min(328, 320 - 16) = 304; min(384, 350) = 350; max(16, 10) = 16; clamp(100, 160, 400) = 160
      expect(byTestId(1, "modal").props).toMatchObject({ width: 304, maxHeight: 350, paddingTop: 16 });
      expect(byTestId(1, "clamped").props).toMatchObject({ width: 160 });

      // Resize window to 1000x800: min(328, 984) = 328; min(384, 560) = 384; clamp(100, 500, 400) = 400
      m.setWindow(1000, 800);
      await m.tick();
      expect(byTestId(1, "modal").props).toMatchObject({ width: 328, maxHeight: 384, paddingTop: 16 });
      expect(byTestId(1, "clamped").props).toMatchObject({ width: 400 });

      // Safe-area inset grows to 44: max(16, 44) = 44
      m.setInsets({ top: 44, right: 0, bottom: 0, left: 0 });
      await m.tick();
      expect(byTestId(1, "modal").props).toMatchObject({ paddingTop: 44 });

      // `ring-2 outline-2 outline-current` resolves `"currentColor"` to ancestor's `#2563eb`!
      const ringProps = byTestId(1, "ring-box").props;
      expect(ringProps.outlineWidth).toBe(2);
      expect(ringProps.outlineStyle).toBe("solid");
      expect(ringProps.outlineColor).toBe((0xff000000 | 0x2563eb) | 0);
      expect(JSON.stringify(ringProps.boxShadow)).not.toContain("currentColor");

      // `<span class="pointer-events-none invisible">` keeps layout while invisible & ignoring touches.
      const hiddenProps = byTestId(1, "hidden-label").props;
      expect(hiddenProps.opacity).toBe(0);
      expect(hiddenProps.pointerEvents).toBe("none");
    } finally {
      m.stopSurface(1);
    }
  });

  test("physical hairline CSS length (`hairline`, `<N>hairline`, `env(hairline)`, `calc()`) evaluates via PixelRatio without window/inset subscriptions", async () => {
    const { table, unsupported } = convertCss(`
      :root { --sep: env(hairline); }
      .b-hl { border-width: hairline; }
      .b-env { border-bottom-width: env(hairline); }
      .b-2hl { border-width: 2hairline; }
      .b-short { border: hairline solid #cccccc; }
      .h-calc { height: calc(16px - env(hairline)); }
      .b-max { border-width: max(1hairline, 0px); }
    `);
    expect(unsupported).toEqual([]);
    expect(table.classes["b-hl"]?.[0]?.dynamic?.borderTopWidth).toEqual({ hairline: 1 });
    expect(table.classes["b-env"]?.[0]?.dynamic?.borderBottomWidth).toEqual({ hairline: 1 });
    expect(table.classes["b-2hl"]?.[0]?.dynamic?.borderTopWidth).toEqual({ hairline: 2 });
    expect(table.classes["b-short"]?.[0]?.dynamic?.borderTopWidth).toEqual({ hairline: 1 });
    expect(table.classes["b-short"]?.[0]?.style.borderTopColor).toBe("#cccccc");
    expect(table.classes["h-calc"]?.[0]?.dynamic?.height).toEqual({ hairline: -1, add: 16 });
    expect(table.vars?.light["--sep"]).toEqual({ hairline: 1 });

    const mod = await load<{ resolveClasses: (c: string) => Record<string, unknown> | undefined; getCssVar: (n: string) => unknown }>({
      stubs: {
        ...reanimatedStubs,
        "react-native/Libraries/Utilities/Platform": `export default { OS: "ios" };`,
        "react-native/Libraries/Utilities/Appearance": appearanceStub,
        "react-native/Libraries/Utilities/Dimensions": `export default { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }), addEventListener: () => ({ remove() {} }) };`,
        "react-native/Libraries/Utilities/PixelRatio": `export default { get: () => 3, roundToNearestPixel: (n) => Math.round(n * 3) / 3 };`,
        "expo-modules-core": `export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;`,
      },
      entry: `
        import { setClassTable, resolveClasses } from ${JSON.stringify(src("css/runtime.ts"))};
        import { getCssVar } from ${JSON.stringify(src("css/tokens.ts"))};
        setClassTable(${JSON.stringify(table)});
        export { resolveClasses, getCssVar };
      `,
    });
    const expected = 1 / 3;
    expect(mod.resolveClasses("b-hl")?.borderTopWidth).toBeCloseTo(expected, 6);
    expect(mod.resolveClasses("b-env")?.borderBottomWidth).toBeCloseTo(expected, 6);
    expect(mod.resolveClasses("b-2hl")?.borderTopWidth).toBeCloseTo(expected * 2, 6);
    expect(mod.resolveClasses("h-calc")?.height).toBeCloseTo(16 - expected, 6);
    expect(mod.resolveClasses("b-max")?.borderTopWidth).toBeCloseTo(expected, 6);
    expect(mod.getCssVar("--sep")).toBeCloseTo(expected, 6);
  });
});

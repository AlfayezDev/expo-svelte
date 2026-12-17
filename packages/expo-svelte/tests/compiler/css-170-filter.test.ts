import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { convertCss } from "../../src/css/convert.ts";
import { convertInlineStyle } from "../../src/css/inline.ts";
import { appearanceStub, load, src } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";

fakeHost();
const require = createRequire(import.meta.url);
const tailwindRoot = dirname(require.resolve("tailwindcss/package.json"));

async function compileTailwind(css: string, candidates: string[]): Promise<string> {
  const { compile } = (await import("tailwindcss")) as { compile: (css: string, options: object) => Promise<{ build: (candidates: string[]) => string }> };
  const loadStylesheet = async (id: string, base: string) => {
    const path = id === "tailwindcss" ? join(tailwindRoot, "index.css") : resolve(base, id);
    return { path, base: dirname(path), content: readFileSync(path, "utf8") };
  };
  const compiled = await compile(css, { base: tailwindRoot, loadStylesheet });
  return compiled.build(candidates);
}

type RuntimeMod = {
  setClassTable: (table: ReturnType<typeof convertCss>["table"]) => void;
  resolveClasses: (className: string) => Record<string, unknown> | undefined;
};

async function loadRuntime(table: ReturnType<typeof convertCss>["table"]): Promise<RuntimeMod> {
  const mod = await load<RuntimeMod>({
    stubs: {
      "expo-modules-core": "export class EventEmitter {}; export const requireOptionalNativeModule = () => null;",
      "react-native": "export const Platform = { OS: 'android', select: (o) => o.android ?? o.default };",
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }), addEventListener: () => ({ remove() {} }) };",
      "react-native/Libraries/Utilities/PixelRatio": "export default { get: () => 2, getFontScale: () => 1, roundToNearestPixel: (n) => n };",
    },
    entry: `
      import { setClassTable, resolveClasses } from ${JSON.stringify(src("css/runtime.ts"))};
      export { setClassTable, resolveClasses };
    `,
  });
  mod.setClassTable(table);
  return mod;
}

describe("CSS filter compilation against real Tailwind v4 (#170)", () => {
  test("compiles and composes real Tailwind v4 filter utilities with zero unsupported warnings", async () => {
    const candidates = [
      "filter",
      "filter-none",
      "blur-sm",
      "blur-none",
      "!blur-none",
      "grayscale",
      "brightness-90",
      "contrast-125",
      "saturate-150",
      "invert",
      "sepia",
      "-hue-rotate-60",
      "drop-shadow-sm",
      "drop-shadow-red-500",
      "drop-shadow-none",
      "!drop-shadow-none",
    ];
    const css = await compileTailwind('@import "tailwindcss";', candidates);
    const { table, unsupported } = convertCss(css);
    expect(unsupported).toEqual([]);

    const rt = await loadRuntime(table);

    // Chained multi-class filter composition.
    const chained = rt.resolveClasses("blur-sm brightness-90 contrast-125 grayscale -hue-rotate-60 invert saturate-150 sepia");
    expect(chained?.filter).toEqual([
      { blur: 8 },
      { brightness: 0.9 },
      { contrast: 1.25 },
      { grayscale: 1 },
      { hueRotate: "-60deg" },
      { invert: 1 },
      { saturate: 1.5 },
      { sepia: 1 },
    ]);

    // Slot-specific reset (`blur-none` emits null slot; `!blur-none` beats `.blur-sm` in CSS cascade while keeping grayscale).
    expect(table.classes["blur-none"]?.[0]?.style["filter:blur"]).toBeNull();
    expect(rt.resolveClasses("blur-sm grayscale !blur-none")?.filter).toEqual([{ grayscale: 1 }]);

    // Full reset (`filter-none` clears all filter slots).
    expect(rt.resolveClasses("blur-sm grayscale filter-none")).toBeUndefined();

    // Bare `.filter` compiles cleanly as a no-op.
    expect(rt.resolveClasses("filter")).toBeUndefined();

    // `drop-shadow-sm` + color modifier `drop-shadow-red-500`.
    const plainDrop = rt.resolveClasses("drop-shadow-sm")?.filter as { dropShadow: { offsetX: number; offsetY: number; standardDeviation?: number; color?: string } }[];
    expect(plainDrop).toHaveLength(1);
    expect(plainDrop[0]?.dropShadow.offsetX).toBe(0);
    expect(plainDrop[0]?.dropShadow.offsetY).toBe(1);
    expect(plainDrop[0]?.dropShadow.standardDeviation).toBe(2);
    expect(plainDrop[0]?.dropShadow.color).toMatch(/^(#|rgba?\()/);

    const tintedDrop = rt.resolveClasses("drop-shadow-sm drop-shadow-red-500")?.filter as typeof plainDrop;
    expect(tintedDrop).toHaveLength(1);
    expect(tintedDrop[0]?.dropShadow.color).not.toBe(plainDrop[0]?.dropShadow.color);
    expect(tintedDrop[0]?.dropShadow.color).toMatch(/^(#|rgba?\()/);

    // `drop-shadow-none` emits null slot and `!drop-shadow-none` clears drop-shadow cleanly.
    expect(table.classes["drop-shadow-none"]?.[0]?.style["filter:dropShadow"]).toBeNull();
    expect(rt.resolveClasses("drop-shadow-sm !drop-shadow-none")).toBeUndefined();
  });

  test("handles raw CSS filter chains and inline styles", () => {
    const res = convertInlineStyle("filter: blur(0.5rem) opacity(50%) hue-rotate(0.5turn) drop-shadow(2px 4px 6px rgba(10, 20, 30, 0.5))");
    expect("style" in res).toBe(true);
    if (!("style" in res)) return;
    expect(res.style.filter).toEqual([
      { blur: 8 },
      { opacity: 0.5 },
      { hueRotate: "180deg" },
      { dropShadow: { offsetX: 2, offsetY: 4, standardDeviation: 6, color: "rgba(10, 20, 30, 0.5)" } },
    ]);
    expect(convertInlineStyle("filter: none")).toEqual({ style: {} });
  });

  test("end-to-end cross-test: real RN processFilter.js + view-configs.ts preserves hueRotate, omitted-black vs transparent dropShadow, and filter clearing", async () => {
    type VC = {
      viewConfigFor: (name: string, platform: "android" | "ios") => unknown;
      createPayload: (props: Record<string, unknown>, config: unknown) => Record<string, unknown> | null;
      diffPayload: (prev: Record<string, unknown>, next: Record<string, unknown>, config: unknown) => Record<string, unknown> | null;
    };
    const vc = await load<VC>({
      stubs: {
        "react-native/Libraries/Utilities/Platform": "export default { OS: 'android', select: (o) => o.android ?? o.default };",
      },
      entry: `export { viewConfigFor, createPayload, diffPayload } from ${JSON.stringify(src("fabric/view-configs.ts"))};`,
    });
    const inline = convertInlineStyle("filter: blur(4px) grayscale(100%) hue-rotate(-60deg) drop-shadow(1px 2px 3px transparent) drop-shadow(0px 2px 4px)");
    expect("style" in inline).toBe(true);
    if (!("style" in inline)) return;

    const androidCfg = vc.viewConfigFor("RCTView", "android");
    const androidPayload = vc.createPayload({ style: inline.style }, androidCfg);
    const processed = androidPayload?.filter as Array<Record<string, unknown>>;
    expect(processed).toHaveLength(5);
    expect(processed[0]).toEqual({ blur: 4 });
    expect(processed[1]).toEqual({ grayscale: 1 });
    // RN processFilter converts "-60deg" -> numeric -60 instead of wiping the whole filter array to [].
    expect(processed[2]).toEqual({ hueRotate: -60 });
    // Explicit transparent stays 0 on Android; omitted drop-shadow color becomes black (-16777216).
    expect((processed[3]?.dropShadow as Record<string, unknown>)?.color).toBe(0);
    expect((processed[4]?.dropShadow as Record<string, unknown>)?.color).toBe(-16777216);

    // Clearing filter produces explicit null in diffPayload so native clears RenderEffect.
    const cleared = vc.diffPayload({ style: inline.style }, { style: {} }, androidCfg);
    expect(cleared?.filter).toBeNull();

    const iosCfg = vc.viewConfigFor("RCTView", "ios");
    const iosPayload = vc.createPayload({ style: inline.style }, iosCfg);
    const iosProcessed = iosPayload?.filter as Array<Record<string, unknown>>;
    expect(iosProcessed).toHaveLength(5);
    expect(iosProcessed[2]).toEqual({ hueRotate: -60 });
  });
});

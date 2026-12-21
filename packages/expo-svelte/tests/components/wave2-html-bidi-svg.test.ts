import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { detectFirstStrongDir, LRI, LRM, paragraphBidiPrefix, PDI, RLM, wrapInlineBidi } from "../../src/runtime/bidi.ts";
import { resolveFontForText, setFontRanges } from "../../src/runtime/font-stack.ts";
import { htmlTextInput } from "../../src/html-input.ts";
import { textInputProps } from "../../src/text-input-props.ts";
import { appearanceStub, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { vendorRoot } from "../support/paths.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

function svgLibraryFile(path: string): string | undefined {
  const base = resolve(vendorRoot, path);
  return ["", ".ts", ".tsx", ".js", "/index.ts"].map((ext) => `${base}${ext}`).find((file) => /\.\w+$/.test(file) && existsSync(file));
}

const host = fakeHost();
const argb = (hex: string): number => (0xff000000 | Number.parseInt(hex.slice(1), 16)) | 0;

describe("#159 HTML input lowering (spellcheck, autocapitalize, LTR alignment, Android vertical centering)", () => {
  test("maps spellcheck, autocapitalize='off', email/url/password autoCorrect defaults, and frozen nativeBase styles", () => {
    const email = htmlTextInput({ type: "email", spellcheck: false, autocapitalize: "off" }, "android");
    expect(email.props.keyboardType).toBe("email-address");
    expect(email.props.autoCapitalize).toBe("none");
    expect(email.props.autoCorrect).toBe(false);
    expect("spellcheck" in email.props).toBe(false);
    expect("dir" in email.props).toBe(false);
    expect(email.baseStyle).toEqual({
      textAlignVertical: "center",
      includeFontPadding: false,
      writingDirection: "ltr",
      textAlign: "left",
    });

    // `spellcheck={true}` overrides type-implied `autoCorrect: false`; explicit `autoCorrect` wins over `spellcheck`.
    expect(htmlTextInput({ type: "email", spellcheck: true }, "ios").props.autoCorrect).toBe(true);
    expect(htmlTextInput({ type: "email", spellcheck: "true", autoCorrect: false }, "ios").props.autoCorrect).toBe(false);
    expect(htmlTextInput({ type: "url" }, "ios").props.autoCorrect).toBe(false);
    expect(htmlTextInput({ type: "password" }, "ios").props.autoCorrect).toBe(false);

    // `dir="ltr"` aligns LTR on iOS too; multiline `<textarea>` aligns to top with consistent `includeFontPadding: false` on Android.
    expect(htmlTextInput({ dir: "ltr" }, "ios").baseStyle).toEqual({ writingDirection: "ltr", textAlign: "left" });
    expect(htmlTextInput({ multiline: true }, "android").baseStyle).toEqual({ textAlignVertical: "top", includeFontPadding: false });
    expect(htmlTextInput({ multiline: true, dir: "ltr" }, "android").baseStyle).toEqual({ textAlignVertical: "top", includeFontPadding: false, writingDirection: "ltr", textAlign: "left" });

    // Frozen singletons keep === identity across calls (zero per-render allocation).
    expect(htmlTextInput({ type: "email" }, "android").baseStyle).toBe(htmlTextInput({ type: "url" }, "android").baseStyle);

    // Direct `textInputProps` also normalizes `autoCapitalize="off"`.
    expect(textInputProps({ autoCapitalize: "off" }, "ios").autoCapitalize).toBe("none");
  });
});

describe("#160 BiDi strong-direction detection and multi-font fallback stacks (pure units)", () => {
  test("detectFirstStrongDir handles Latin, Arabic, Hebrew, digits, and nested isolates", () => {
    expect(detectFirstStrongDir("Hello world")).toBe("ltr");
    expect(detectFirstStrongDir("مرحبا بالعالم")).toBe("rtl");
    expect(detectFirstStrongDir("שלום עולם")).toBe("rtl");
    expect(detectFirstStrongDir("123 - مرحبا")).toBe("rtl");
    expect(detectFirstStrongDir("١٢٣ hello")).toBe("ltr");
    expect(detectFirstStrongDir(`${LRI}foo@bar.com${PDI} مرحبا`)).toBe("rtl");
    expect(detectFirstStrongDir("12345 !@#")).toBeNull();
    expect(paragraphBidiPrefix("Hello", "rtl")).toBe(RLM);
    expect(paragraphBidiPrefix("مرحبا", "rtl")).toBeUndefined();
    expect(paragraphBidiPrefix("مرحبا", "ltr")).toBe(LRM);
    expect(wrapInlineBidi("foo@bar.com", "ltr")).toBe(`${LRI}foo@bar.com${PDI}`);
  });

  test("resolveFontForText fast-skips Latin and selects fallback font by @font-face unicode-range or script name", () => {
    setFontRanges({ PrimaryLatin: "U+0000-024F", FallbackArabic: "U+0600-06FF" });
    try {
      expect(resolveFontForText("Inter", "مرحبا")).toBe("Inter"); // single font untouched
      expect(resolveFontForText("PrimaryLatin, FallbackArabic", "Hello 123!")).toBe("PrimaryLatin");
      expect(resolveFontForText("PrimaryLatin, FallbackArabic", "مرحبا")).toBe("FallbackArabic");
    } finally {
      setFontRanges(undefined);
    }
    // Without @font-face ranges, script hint / fallback list still resolves Arabic cleanly.
    expect(resolveFontForText("Inter, IBM Plex Sans Arabic", "Hello")).toBe("Inter");
    expect(resolveFontForText("Inter, IBM Plex Sans Arabic", "أهلاً")).toBe("IBM Plex Sans Arabic");
  });
});

const FIXTURE_SVELTE = `<script lang="ts">
  let { ctrl }: { ctrl: { msg: string; thick: boolean } } = $props();
</script>
<div testID="root">
  <input testID="email-input" type="email" spellcheck={false} autocapitalize="off" class="text-center" />
  <p testID="auto-p" dir="auto" class="font-mixed">{ctrl.msg}</p>
  <p testID="rtl-mixed" dir="rtl">مرحبا <span testID="inline-ltr" dir="ltr">foo@bar.com</span>!</p>
  <p testID="rtl-latin" dir="rtl">Hello</p>
  <div testID="dir-auto-box" dir="auto"><span>Hi</span></div>
  <div testID="dir-auto-neutral" dir="auto"><span>123</span></div>
  <div testID="dir-rtl-box" dir="rtl">Bare text</div>
  <button testID="icon-btn" class="text-[#2563eb]">
    <svg testID="icon-svg" width="24" height="24" viewBox="0 0 24 24" class="size-4 opacity-50 rtl:rotate-180 flex-1" class:stroke-2={ctrl.thick} transform="scale(0.5)">
      <path testID="icon-path" class="fill-blue-500" d="M5 12l5 5L20 7" />
    </svg>
    <svg testID="icon-single-axis" width="24" height="24" viewBox="0 0 48 24" class="w-12">
      <circle cx="12" cy="12" r="6" />
    </svg>
  </button>
</div>`;

type Ctrl = { msg: string; thick: boolean };
type Harness = {
  Fixture: unknown;
  createCtrl: (initial: Ctrl) => Ctrl;
  startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
  stopSurface: (tag: number) => void;
  setDirection: (dir: "ltr" | "rtl") => void;
  tick: () => Promise<void>;
};

async function loadHarness(table: ReturnType<typeof convertCss>["table"]): Promise<Harness> {
  const virtualPlugin: Plugin = {
    name: "wave2-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:wave2-fixture\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/wave2-virtual.svelte") }));
      builder.onLoad({ filter: /wave2-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE_SVELTE, { filename: "wave2-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("wave2-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:wave2-ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "components/fixtures/wave2-ctrl.svelte.ts") }));
      builder.onLoad({ filter: /wave2-ctrl\.svelte\.ts$/ }, async () => {
        const { compileModule } = await import("svelte/compiler");
        const out = compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", { filename: "wave2-ctrl.svelte.ts", generate: "client", dev: false });
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
      builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
      builder.onResolve({ filter: /^expo-svelte$/ }, () => ({ path: src("svg.ts") }));
      builder.onResolve({ filter: /^react-native$/ }, (args) => (/[\\/]react-native-svg[\\/]/.test(args.importer) ? { path: "svg-react-native", namespace: "stub" } : undefined));
      builder.onResolve({ filter: /^react-native-svg\// }, (args) => ({ path: svgLibraryFile(args.path) }));
    },
  };
  return load<Harness>({
    plugins: [virtualPlugin],
    stubs: {
      ...reanimatedStubs,
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/Image/resolveAssetSource": "export default (s) => (s && typeof s === 'object' ? s : null);",
      "svg-react-native": `
        import { parseColorArgb } from ${JSON.stringify(src("runtime/color-parse.ts"))};
        export const processColor = (c) => (typeof c === "number" ? c : typeof c === "string" ? parseColorArgb(c) : null);
        export const PanResponder = { create: () => ({ panHandlers: {} }) };
      `,
      "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
    },
    entry: `
      import Fixture from "virtual:wave2-fixture.svelte";
      import { createCtrl } from "virtual:wave2-ctrl.svelte.ts";
      import ${JSON.stringify(src("css/load-table.ts"))};
      import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
      import { setDirection } from ${JSON.stringify(src("direction.ts"))};
      import { tick } from "svelte";
      export { Fixture, createCtrl, startSurface, stopSurface, setDirection, tick };
    `,
  });
}

function byTestId(rootTag: number, testID: string): FakeNode {
  const found = host.nodes(rootTag).find((n) => n.props.testID === testID);
  if (!found) throw new Error(`missing node testID=${testID}`);
  return found;
}

function rawTextsOf(node: FakeNode): string[] {
  const out: string[] = [];
  const walk = (n: FakeNode) => {
    if (n.name === "RCTRawText" && typeof n.props.text === "string") out.push(n.props.text);
    for (const c of n.children) walk(c);
  };
  walk(node);
  return out;
}

describe("Wave 2 mounted Fabric host integration (#159, #160, #161)", () => {
  test("input precedence, dir/BiDi isolation, font fallback stacks, and SVG currentColor/sizing/transforms", async () => {
    const { table, unsupported } = convertCss(`
      @font-face { font-family: "Inter"; unicode-range: U+0000-024F; }
      @font-face { font-family: "IBM Plex Sans Arabic"; unicode-range: U+0600-06FF; }
      .font-mixed { font-family: "Inter", "IBM Plex Sans Arabic", sans-serif; }
      .text-center { text-align: center; }
      .text-\\[\\#2563eb\\] { color: #2563eb; }
      .size-4 { width: 16px; height: 16px; }
      .w-12 { width: 48px; }
      .opacity-50 { opacity: 0.5; }
      .flex-1 { flex: 1; }
      .stroke-2 { stroke-width: 2; }
      .fill-blue-500 { fill: #3b82f6; }
      .rtl\\:rotate-180:dir(rtl) { rotate: 180deg; }
    `);
    expect(unsupported).toEqual([]);
    expect(table.fontRanges).toEqual({ Inter: "U+0000-024F", "IBM Plex Sans Arabic": "U+0600-06FF" });

    const m = await loadHarness(table);
    const ctrl = m.createCtrl({ msg: "Hello English", thick: true });
    m.startSurface(1, m.Fixture, { ctrl });
    try {
      // #159: `<input type="email" class="text-center">` -> class wins over nativeBase `textAlign: "left"`, while keeping Android vertical centering + LTR writingDirection.
      const input = byTestId(1, "email-input");
      expect(input.props.textAlign).toBe("center");
      expect(input.props.textAlignVertical).toBe("center");
      expect(input.props.includeFontPadding).toBe(false);
      expect(input.props.writingDirection).toBe("ltr");
      expect(input.props.autoCorrect).toBe(false);
      expect(input.props.autoCapitalize).toBe("none");

      // #160: `<p dir="auto" class="font-mixed">` starts LTR + `"Inter"`, then dynamically switches to RTL + `"IBM Plex Sans Arabic"`!
      let autoP = byTestId(1, "auto-p");
      expect(autoP.props.writingDirection).toBe("ltr");
      expect(autoP.props.fontFamily).toBe("Inter");

      ctrl.msg = "مرحبا بالعالم";
      await m.tick();
      autoP = byTestId(1, "auto-p");
      expect(autoP.props.writingDirection).toBe("rtl");
      expect(autoP.props.fontFamily).toBe("IBM Plex Sans Arabic");

      // #160 Android BiDi isolation: nested `<span dir="ltr">foo@bar.com</span>` wrapped in LRI..PDI; `<p dir="rtl">Hello</p>` prefixed with RLM.
      const rtlMixedTexts = rawTextsOf(byTestId(1, "rtl-mixed"));
      expect(rtlMixedTexts.join("")).toBe(`مرحبا ${LRI}foo@bar.com${PDI}!`);
      expect(rawTextsOf(byTestId(1, "rtl-latin")).join("")).toBe(`${RLM}Hello`);

      // `dir="auto"` resolves strong content (`"Hi"` -> `"ltr"`) and NEVER writes `"auto"` into Yoga `direction` for neutral text; `dir="rtl"` sets `"rtl"` and propagates RLM to implicit run.
      expect(byTestId(1, "dir-auto-box").props.direction).toBe("ltr");
      expect(byTestId(1, "dir-auto-neutral").props.direction).toBeUndefined();
      const dirRtlBox = byTestId(1, "dir-rtl-box");
      expect(dirRtlBox.props.direction).toBe("rtl");
      expect(rawTextsOf(dirRtlBox).join("")).toBe(`${RLM}Bare text`);

      // #161: SVG inherits `#2563eb` into `color`, CSS `size-4` overrides `width=24/height=24`, `<G>` has no double opacity, `flex-1` is not clobbered, `class:stroke-2` & child `<path class="fill-blue-500">` work!
      const svg = byTestId(1, "icon-svg");
      expect(svg.props.color).toBe(argb("#2563eb"));
      expect(svg.props.bbWidth).toBe(16);
      expect(svg.props.bbHeight).toBe(16);
      expect(svg.props.opacity).toBe(0.5);
      expect(svg.props.flexGrow).toBe(1);
      const group = svg.children[0]!;
      expect(group.name).toBe("RNSVGGroup");
      expect(group.props.opacity).toBeUndefined();
      expect(group.props.strokeWidth).toBe(2);
      const path = byTestId(1, "icon-path");
      expect(path.props.fill).toEqual({ type: 0, payload: argb("#3b82f6") });

      // Single-axis CSS `w-12` (48px) with `viewBox="0 0 48 24"` infers `bbHeight: 24`!
      const singleAxis = byTestId(1, "icon-single-axis");
      expect(singleAxis.props.bbWidth).toBe(48);
      expect(singleAxis.props.bbHeight).toBe(24);

      // Switch to RTL: `rtl:rotate-180` applies on outer `RNSVGSvgViewAndroid` AND SVG `transform="scale(0.5)"` composes on `<G>`!
      m.setDirection("rtl");
      await m.tick();
      const rtlSvg = byTestId(1, "icon-svg");
      expect(rtlSvg.props.transform).toBeDefined();
      expect(rtlSvg.children[0]?.props.matrix).toBeDefined();
    } finally {
      m.setDirection("ltr");
      m.stopSurface(1);
    }
  });
});

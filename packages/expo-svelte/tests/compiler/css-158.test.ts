import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { appearanceStub, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();
const argb = (hex: string): number => (0xff000000 | Number.parseInt(hex.slice(1), 16)) | 0;

const FIXTURE_SVELTE = `<script lang="ts">
  import { cssVar, tokens } from ${JSON.stringify(src("css/tokens.ts"))};
  let primary = $derived(cssVar("--primary", "#000000") as string);
  let radius = $derived(cssVar("radius-lg", 0) as number);
  let bodySize = $derived(cssVar("--body-size", 14) as number);
</script>
<div testID="box" style:background-color={primary} style:border-radius={radius}>
  <span testID="label" style:font-size={bodySize}>{tokens.current["--label-tag"]}</span>
</div>`;

type Harness = {
  Fixture: unknown;
  startSurface: (tag: number, component: unknown) => void;
  stopSurface: (tag: number) => void;
  cssVar: (name: string, fallback?: string | number) => string | number | undefined;
  getCssVar: (name: string, fallback?: string | number) => string | number | undefined;
  cssVarShared: (name: string, fallback?: string | number) => { value: string | number };
  tokens: { readonly current: Readonly<Record<string, string | number>> };
  setColorScheme: (scheme: "light" | "dark" | null) => void;
  setLang: (tag: string | null) => void;
  resetLang: () => void;
  setClassTable: (table: ReturnType<typeof convertCss>["table"]) => void;
  getMakeMutableCalls: () => number;
  tick: () => Promise<void>;
};

async function loadHarness(table: ReturnType<typeof convertCss>["table"]): Promise<Harness> {
  const virtualPlugin: Plugin = {
    name: "css-158-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:c158-fixture\.svelte$/ }, () => ({ path: resolve(tests, "compiler/fixtures/c158-virtual.svelte") }));
      builder.onLoad({ filter: /c158-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE_SVELTE, { filename: "c158-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("c158-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
      builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
    },
  };
  return load<Harness>({
    plugins: [virtualPlugin],
    define: { __DEV__: "true" },
    stubs: {
      ...reanimatedStubs,
      "#vendor/react-native-reanimated": `
        let calls = 0;
        export const __makeMutableCalls = () => calls;
        export const makeMutable = (v) => { calls++; return { value: v }; };
        export const withTiming = (v) => v;
        export const withSpring = (v) => v;
        export const withRepeat = (v) => v;
        export const withSequence = (v) => v;
        export const withDelay = (_d, v) => v;
        export const cancelAnimation = () => {};
        export const Easing = {};
        export const startMapper = () => 1;
        export const stopMapper = () => {};
      `,
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
    },
    entry: `
      import Fixture from "virtual:c158-fixture.svelte";
      import ${JSON.stringify(src("css/load-table.ts"))};
      import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
      import { setClassTable } from ${JSON.stringify(src("css/runtime.ts"))};
      import { cssVar, cssVarShared, getCssVar, tokens } from ${JSON.stringify(src("css/tokens.ts"))};
      import { setColorScheme } from ${JSON.stringify(src("color-scheme.ts"))};
      import { resetLang, setLang } from ${JSON.stringify(src("lang.ts"))};
      import { __makeMutableCalls as getMakeMutableCalls } from "#vendor/react-native-reanimated";
      import { tick } from "svelte";
      export { Fixture, startSurface, stopSurface, cssVar, getCssVar, cssVarShared, tokens, setColorScheme, setLang, resetLang, setClassTable, getMakeMutableCalls, tick };
    `,
  });
}

function byTestId(rootTag: number, testID: string): FakeNode {
  const found = host.nodes(rootTag).find((n) => n.props.testID === testID);
  if (!found) throw new Error(`missing node testID=${testID}`);
  return found;
}

describe("#158 reactive CSS custom properties & lazy Reanimated worklet tokens", () => {
  test("build-time conversion resolves oklch/color-mix/lengths/numbers, skips --tw-*, and keeps dark/lang deltas minimal", () => {
    const { table } = convertCss(`
      :root {
        --tw-shadow: 0 0 #0000;
        --primary: #2563eb;
        --brand-oklch: oklch(62.3% 0.214 259.815);
        --muted-mix: color-mix(in srgb, #2563eb 50%, transparent);
        --radius-lg: 0.75rem;
        --z-modal: 50;
        --body-size: 15px;
        --label-tag: en-tag;
      }
      .dark {
        --primary: #60a5fa;
        --radius-lg: 0.75rem;
      }
      :root[lang="ar"] {
        --body-size: 17px;
        --label-tag: ar-tag;
      }
    `);

    expect(table.vars).toBeDefined();
    expect(table.vars?.light["--tw-shadow"]).toBeUndefined();
    expect(table.vars?.light["--primary"]).toBe("#2563eb");
    expect(typeof table.vars?.light["--brand-oklch"]).toBe("string");
    expect(String(table.vars?.light["--brand-oklch"] ?? "").startsWith("#")).toBe(true);
    expect(table.vars?.light["--muted-mix"]).toBe("rgba(37, 99, 235, 0.5)");
    expect(table.vars?.light["--radius-lg"]).toBe(12);
    expect(table.vars?.light["--z-modal"]).toBe(50);
    // Only keys differing from light appear in `dark` (`--radius-lg` is deduplicated out).
    expect(table.vars?.dark).toEqual({ "--primary": "#60a5fa" });
    expect(table.vars?.lang).toEqual({ ar: { light: { "--body-size": 17, "--label-tag": "ar-tag" } } });
  });

  test("cssVar / tokens.current update reactively on scheme, lang, and HMR; cssVarShared lazily creates one singleton SharedValue per token", async () => {
    const cssA = `
      :root { --primary: #2563eb; --radius-lg: 12px; --body-size: 15px; --label-tag: en; }
      .dark { --primary: #60a5fa; }
      :root[lang="ar"] { --body-size: 18px; --label-tag: ar; }
    `;
    const { table } = convertCss(cssA);
    const m = await loadHarness(table);
    m.resetLang();
    m.setLang("en-US");
    m.setColorScheme("light");

    m.startSurface(1, m.Fixture);
    try {
      // Initial light / en-US values; Reanimated `makeMutable` was NEVER called (0 boot cost).
      expect(m.getMakeMutableCalls()).toBe(0);
      expect(m.getCssVar("--primary")).toBe("#2563eb");
      expect(m.getCssVar("radius-lg")).toBe(12);
      expect(m.getCssVar("--missing", "fallback")).toBe("fallback");
      expect(byTestId(1, "box").props.backgroundColor).toBe(argb("#2563eb"));
      expect(byTestId(1, "box").props.borderRadius).toBe(12);
      expect(byTestId(1, "label").props.fontSize).toBe(15);

      // Switch to dark mode -> reactive template updates automatically.
      m.setColorScheme("dark");
      await m.tick();
      expect(byTestId(1, "box").props.backgroundColor).toBe(argb("#60a5fa"));

      // Switch to Arabic -> reactive lang token updates automatically.
      m.setLang("ar-SA");
      await m.tick();
      expect(byTestId(1, "label").props.fontSize).toBe(18);

      // `cssVarShared` creates ONE singleton SharedValue per token name and tracks scheme + lang + HMR updates!
      const sv1 = m.cssVarShared("--primary");
      const sv2 = m.cssVarShared("primary");
      expect(sv1).toBe(sv2);
      expect(m.getMakeMutableCalls()).toBe(1);
      expect(sv1.value).toBe("#60a5fa");

      const svSize = m.cssVarShared("--body-size");
      expect(svSize.value).toBe(18);
      expect(m.getMakeMutableCalls()).toBe(2);

      // Flip back to light + en -> both SharedValues update in place!
      m.setColorScheme("light");
      m.setLang("en");
      await m.tick();
      expect(sv1.value).toBe("#2563eb");
      expect(svSize.value).toBe(15);

      // HMR class table swap updates both SharedValue and mounted component!
      const { table: tableB } = convertCss(`:root { --primary: #16a34a; --radius-lg: 20px; --body-size: 16px; --label-tag: v2; }`);
      m.setClassTable(tableB);
      await m.tick();
      expect(sv1.value).toBe("#16a34a");
      expect(svSize.value).toBe(16);
      expect(byTestId(1, "box").props.backgroundColor).toBe(argb("#16a34a"));
      expect(byTestId(1, "box").props.borderRadius).toBe(20);
    } finally {
      m.setColorScheme(null);
      m.resetLang();
      m.stopSurface(1);
    }
  });
});

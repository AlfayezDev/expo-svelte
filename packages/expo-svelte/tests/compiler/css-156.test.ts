/**
 * Runtime + mounted Fabric host integration tests for #156:
 * - reactive `prefers-reduced-motion` (`motion-reduce:*` / `motion-safe:*`) with lazy `AccessibilityInfo` loading
 * - reactive `lang` / `setLang()` with `:root[lang="..."]` / `:lang(...)` BCP-47 prefix matching
 * - own-element `aria-*` / `data-*` / `:not(...)` attribute predicates on lowered HTML elements with zero Fabric `data-*` leak
 */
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
  let { ctrl }: { ctrl: { invalid: boolean; open: boolean; loading: boolean; disabled: boolean; langText: string } } = $props();
</script>
<div testID="root">
  <button
    testID="btn"
    class="btn invalid dis open flag notdis notopen"
    aria-invalid={ctrl.invalid}
    data-state={ctrl.open ? "open" : "closed"}
    data-loading={ctrl.loading}
    disabled={ctrl.disabled}
  >Save</button>
  <p testID="copy" class="copy only-ar">{ctrl.langText}</p>
  <div testID="motion" class="mr ms">Motion</div>
  <div testID="plain" class="plain">Plain</div>
</div>`;

type Ctrl = { invalid: boolean; open: boolean; loading: boolean; disabled: boolean; langText: string };

type Harness = {
  setClassTable: (t: unknown) => void;
  resolveClasses: (cls: string, style?: unknown, defer?: boolean) => unknown;
  stateStylesOf: (style: unknown) => unknown;
  dynamicStyleOf: (style: unknown) => unknown;
  getLang: () => string;
  setLang: (tag: string) => void;
  resetLang: () => void;
  setReducedMotion: (next: boolean) => void;
  startSurface: (rootTag: number, app: unknown, props: Record<string, unknown>) => unknown;
  stopSurface: (rootTag: number) => void;
  Fixture: unknown;
  createCtrl: (initial: Ctrl) => Ctrl;
  tick: () => Promise<void>;
};

async function loadHarness(table: ReturnType<typeof convertCss>["table"]): Promise<Harness> {
  const virtualPlugin: Plugin = {
    name: "css-156-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:c156-fixture\.svelte$/ }, () => ({ path: resolve(tests, "compiler/fixtures/c156-virtual.svelte") }));
      builder.onLoad({ filter: /c156-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE_SVELTE, { filename: "c156-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("c156-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:c156-ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "compiler/fixtures/c156-ctrl.svelte.ts") }));
      builder.onLoad({ filter: /c156-ctrl\.svelte\.ts$/ }, async () => {
        const { compileModule } = await import("svelte/compiler");
        const out = compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", { filename: "c156-ctrl.svelte.ts", generate: "client", dev: false });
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
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo": `
        let enabled = false;
        const listeners = new Set();
        export const __setReduceMotion = (next) => { enabled = next; for (const fn of [...listeners]) fn(next); };
        export default {
          isReduceMotionEnabled: () => Promise.resolve(enabled),
          addEventListener: (_event, fn) => { listeners.add(fn); return { remove() { listeners.delete(fn); } }; },
        };
      `,
      "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
    },
    entry: `
      import Fixture from "virtual:c156-fixture.svelte";
      import { createCtrl } from "virtual:c156-ctrl.svelte.ts";
      import ${JSON.stringify(src("css/load-table.ts"))};
      import { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      import { resolveClasses, setClassTable } from ${JSON.stringify(src("css/runtime.ts"))};
      import { dynamicStyleOf, stateStylesOf } from ${JSON.stringify(src("classes.ts"))};
      import { getLang, resetLang, setLang } from ${JSON.stringify(src("lang.ts"))};
      import { __setReduceMotion as setReducedMotion } from "react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo";
      import { tick } from "svelte";
      export { Fixture, createCtrl, startSurface, stopSurface, resolveClasses, setClassTable, dynamicStyleOf, stateStylesOf, getLang, resetLang, setLang, setReducedMotion, tick };
    `,
  });
}

function byTestId(rootTag: number, testID: string): FakeNode {
  const found = host.nodes(rootTag).find((n) => n.props.testID === testID);
  if (!found) throw new Error(`missing node testID=${testID}`);
  return found;
}

describe("#156 runtime and mounted Fabric host integration", () => {
  test("lang, motion-reduce, and own-element aria-*/data-*/:not(...) update reactively on lowered HTML elements with zero data-* Fabric leak", async () => {
    const { table } = convertCss(`
      :root { --fs: 15px; --fg: #111111; }
      :root[lang="ar"] { --fs: 18px; --fg: #224466; }
      .copy { font-size: var(--fs); color: var(--fg); }
      .only-ar:lang(ar) { letter-spacing: 0px; }
      @media (prefers-reduced-motion: reduce) { .mr { opacity: 0.5; } }
      @media (prefers-reduced-motion: no-preference) { .ms { opacity: 1; } }
      .plain { padding: 8px; }
      .btn { background-color: #111111; opacity: 1; }
      .invalid[aria-invalid="true"] { border-color: #ef4444; border-width: 1px; }
      .dis[aria-disabled="true"] { opacity: 0.4; }
      .open[data-state="open"] { background-color: #0ea5e9; }
      .flag[data-loading] { opacity: 0.6; }
      .notdis:not(:disabled) { padding: 8px; }
      .notopen:not([data-state="open"]) { border-radius: 4px; }
    `);
    const m = await loadHarness(table);
    m.resetLang();
    m.setLang("en-US");
    m.setReducedMotion(false);

    const ctrl = m.createCtrl({ invalid: false, open: false, loading: false, disabled: false, langText: "Hello" });
    m.startSurface(1, m.Fixture, { ctrl });
    try {
      // 1. Initial state: en-US, no reduced motion, not invalid, closed, not loading, not disabled.
      expect(m.getLang()).toBe("en-US");
      expect(m.resolveClasses("copy")).toEqual({ fontSize: 15, color: "#111111" });
      expect(m.resolveClasses("only-ar")).toBeUndefined();
      expect(byTestId(1, "motion").style.opacity).toBe(1);

      let btn = byTestId(1, "btn");
      expect(btn.style.backgroundColor).toBe("#111111");
      expect(btn.style.opacity).toBe(1);
      expect(btn.style.paddingTop).toBe(8);
      expect(btn.style.borderTopLeftRadius).toBe(4);
      expect(btn.style.borderTopWidth).toBeUndefined();
      expect("data-state" in btn.props).toBe(false);
      expect("data-loading" in btn.props).toBe(false);

      // 2. Flip aria-invalid + data-state="open" -> rules apply live, data-* never leaks into native props.
      ctrl.invalid = true;
      ctrl.open = true;
      await m.tick();
      btn = byTestId(1, "btn");
      expect(btn.style.backgroundColor).toBe("#0ea5e9");
      expect(btn.style.borderTopWidth).toBe(1);
      expect(btn.style.borderTopLeftRadius).toBeUndefined();
      expect("data-state" in btn.props).toBe(false);

      // 3. Flip disabled={true} alone: [aria-disabled="true"] matches `disabled` (opacity 0.4), :not(:disabled) drops padding.
      ctrl.disabled = true;
      await m.tick();
      btn = byTestId(1, "btn");
      expect(btn.style.opacity).toBeCloseTo(0.4, 5);
      expect(btn.style.paddingTop).toBeUndefined();

      // 4. Add data-loading={true}: .flag[data-loading] is later in CSS cascade (same specificity) -> opacity 0.6, and data-loading never leaks.
      ctrl.loading = true;
      await m.tick();
      btn = byTestId(1, "btn");
      expect(btn.style.opacity).toBeCloseTo(0.6, 5);
      expect("data-loading" in btn.props).toBe(false);

      // 5. Clear disabled (keep data-loading={true}): :not(:disabled) restores padding while opacity stays 0.6.
      ctrl.disabled = false;
      await m.tick();
      btn = byTestId(1, "btn");
      expect(btn.style.opacity).toBeCloseTo(0.6, 5);
      expect(btn.style.paddingTop).toBe(8);

      // 5. Switch lang to "ar-SA": BCP-47 primary tag "ar" matches both :root[lang="ar"] vars and :lang(ar).
      m.setLang("ar-SA");
      await m.tick();
      expect(m.resolveClasses("copy")).toEqual({ fontSize: 18, color: "#224466" });
      expect(m.resolveClasses("only-ar")).toEqual({ letterSpacing: 0 });
      expect(byTestId(1, "copy").fragments?.[0]?.fontSizeDp).toBe(18);
      expect(byTestId(1, "copy").fragments?.[0]?.letterSpacingDp).toBe(0);

      // 6. Toggle system reduced motion live via AccessibilityInfo event.
      m.setReducedMotion(true);
      await m.tick();
      expect(byTestId(1, "motion").style.opacity).toBe(0.5);

      // 7. Zero-cost fast-path invariant: plain class returns exact same cached reference across lang & motion flips and attaches no state/dynamic specs.
      const p1 = m.resolveClasses("plain");
      m.setLang("en");
      m.setReducedMotion(false);
      await m.tick();
      expect(m.resolveClasses("plain")).toBe(p1);
      expect(m.stateStylesOf(p1)).toBeUndefined();
      expect(m.dynamicStyleOf(p1)).toBeUndefined();
    } finally {
      m.stopSurface(1);
      m.resetLang();
    }
  });

  test("setLang syncs OS chrome locale best-effort on iOS (Settings.set AppleLanguages) and Android (SvelteEngine.setApplicationLocale)", async () => {
    const iosMod = await load<{ setLang: (tag: string) => void; resetLang: () => void; calls: unknown[] }>({
      platform: "ios",
      stubs: {
        "react-native/Libraries/Utilities/Platform": `export default { OS: "ios" };`,
        "react-native/Libraries/ReactNative/I18nManager": `export default { getConstants: () => ({ localeIdentifier: "en_US" }) };`,
        "react-native/Libraries/Settings/Settings": `export const calls = []; export default { set(v) { calls.push(v); } };`,
      },
      entry: `
        import { setLang, resetLang } from ${JSON.stringify(src("lang.ts"))};
        import { calls } from "react-native/Libraries/Settings/Settings";
        export { setLang, resetLang, calls };
      `,
    });
    iosMod.resetLang();
    iosMod.setLang("ar-SA");
    expect(iosMod.calls).toEqual([{ AppleLanguages: ["ar-SA"] }]);

    const androidMod = await load<{ setLang: (tag: string) => void; resetLang: () => void; calls: string[] }>({
      platform: "android",
      stubs: {
        "react-native/Libraries/Utilities/Platform": `export default { OS: "android" };`,
        "react-native/Libraries/ReactNative/I18nManager": `export default { getConstants: () => ({ localeIdentifier: "en_US" }) };`,
        "expo-modules-core": `export const calls = []; export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? { setApplicationLocale(tag) { calls.push(tag); return true; } } : null;`,
      },
      entry: `
        import { setLang, resetLang } from ${JSON.stringify(src("lang.ts"))};
        import { calls } from "expo-modules-core";
        export { setLang, resetLang, calls };
      `,
    });
    androidMod.resetLang();
    androidMod.setLang("fr-FR");
    expect(androidMod.calls).toEqual(["fr-FR"]);
  });
});

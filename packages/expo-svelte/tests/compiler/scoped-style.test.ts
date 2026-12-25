import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { compileScopedStyle } from "../../src/css/scoped.ts";
import { lowerWithMap } from "../../src/lower.ts";
import { appearanceStub, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();

const GLOBAL_CSS = `
:root { --brand: #2563eb; --surface: #ffffff; }
.dark { --brand: #60a5fa; --surface: #111111; }
.p-2 { padding: 8px; }
`;

const COMP_A = `<script lang="ts">
  let { active = false }: { active?: boolean } = $props();
</script>
<div testID="a-card" class="p-2 card">
  <div testID="a-dyn" class={active ? "card dyn" : "dyn"}>
    <p testID="a-p">Hello A</p>
  </div>
  <div testID="a-inline" class="card" style="padding: 20px;"></div>
</div>
<style>
  .card { padding: 12px; border-radius: 8px; background-color: #ef4444; }
  .dyn { background-color: var(--surface); border-width: 1px; border-color: var(--brand); }
  :global(.dark) .dyn { border-width: 2px; }
  p { font-size: 17px; }
  .card:hover { cursor: pointer; display: grid; }
</style>`;

const COMP_B = `<div testID="b-card" class="card">
  <p testID="b-p">Hello B</p>
</div>
<style>
  .card { background-color: #22c55e; padding: 6px; }
</style>`;

const WRAPPER = `<script lang="ts">
  import CompA from "virtual:sc-a.svelte";
  import CompB from "virtual:sc-b.svelte";
  let { active = false }: { active?: boolean } = $props();
</script>
<div testID="wrap"><CompA {active} /><CompB /></div>`;

type Harness = {
  Wrapper: unknown;
  startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
  stopSurface: (tag: number) => void;
  setColorScheme: (scheme: "light" | "dark" | null) => void;
  tick: () => Promise<void>;
};

describe("#163 scoped Svelte <style> blocks on native", () => {
  test("a component's styles see the variables and keyframes of the app's `@theme`", () => {
    const code = `<div class="box"></div>\n<style>.box { background-color: var(--color-brand); animation: pop 1s; }</style>`;
    const warnings: string[] = [];
    const prefixCss = `@import "tailwindcss";\n@theme { --color-brand: #112233; @keyframes pop { from { opacity: 0; } to { opacity: 1; } } }`;
    const lowered = lowerWithMap(code, { filename: "/app/Box.svelte", html: true, prefixCss, warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([]);
    expect(lowered.code).toContain("#112233");
    expect(lowered.code).toContain("opacity");
  });

  test("const-hoists pure static <style> rules with zero registerScopedTable call and warns on web-only CSS without failing", () => {
    const warnings: string[] = [];
    const lowered = lowerWithMap(COMP_B, {
      filename: "CompB.svelte",
      html: true,
      prefixCss: GLOBAL_CSS,
      warn: (msg) => warnings.push(msg),
    });
    expect(warnings).toEqual([]);
    expect(lowered.code).not.toContain("<style");
    expect(lowered.code).toContain("__es_ss");
    expect(lowered.code).not.toContain("registerScopedTable");

    const res = compileScopedStyle(
      `.card { padding: 12px; } .bad:hover { cursor: pointer; } .tbl { display: table; }`,
      "Warn.svelte",
    );
    expect(res.staticStyles.card).toEqual({ paddingTop: 12, paddingRight: 12, paddingBottom: 12, paddingLeft: 12 });
    expect(res.dynamicTable).toBeUndefined();
    expect(res.unsupported.length).toBeGreaterThanOrEqual(2);
  });

  test("scopes styles per component, inherits app theme vars + dark mode, preserves cascade (Tailwind < scoped < inline), and warns on web-only rules", async () => {
    const { table } = convertCss(GLOBAL_CSS);
    const warnings: string[] = [];
    const virtualPlugin: Plugin = {
      name: "scoped-style-fixture",
      setup(builder) {
        const registerSvelte = (virtualId: string, filename: string, source: string) => {
          builder.onResolve({ filter: new RegExp(`^${virtualId.replace(".", "\\.")}$`) }, () => ({ path: resolve(tests, `compiler/fixtures/${filename}`) }));
          builder.onLoad({ filter: new RegExp(`${filename.replace(".", "\\.")}$`) }, async () => {
            const { compile } = await import("svelte/compiler");
            const { componentOptions } = await import("../../src/compile-options.ts");
            const lowered = lowerWithMap(source, {
              filename,
              html: true,
              prefixCss: GLOBAL_CSS,
              warn: (m) => warnings.push(m),
            });
            const out = compile(lowered.code, componentOptions(filename));
            expect(out.css?.code.trim() ?? "").toBe("");
            return { contents: out.js.code, loader: "js", resolveDir: tests };
          });
        };
        registerSvelte("virtual:sc-a.svelte", "sc-a.svelte", COMP_A);
        registerSvelte("virtual:sc-b.svelte", "sc-b.svelte", COMP_B);
        registerSvelte("virtual:sc-wrap.svelte", "sc-wrap.svelte", WRAPPER);
        builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
        builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
      },
    };

    const m = await load<Harness>({
      plugins: [virtualPlugin],
      stubs: {
        ...reanimatedStubs,
        "react-native/Libraries/Utilities/Appearance": appearanceStub,
        "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
      },
      entry: `
        import Wrapper from "virtual:sc-wrap.svelte";
        import ${JSON.stringify(src("css/load-table.ts"))};
        import { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
        import { setColorScheme } from ${JSON.stringify(src("color-scheme.ts"))};
        import { tick } from "svelte";
        export { Wrapper, startSurface, stopSurface, setColorScheme, tick };
      `,
    });

    const byTestId = (id: string): FakeNode => {
      const found = host.nodes(1).find((n) => n.props.testID === id);
      if (!found) throw new Error(`missing node testID=${id}`);
      return found;
    };

    m.setColorScheme("light");
    m.startSurface(1, m.Wrapper, { active: false });
    try {
      // Web-only `:hover` rule emitted a warning without failing compilation.
      expect(warnings.some((w) => w.includes(":hover") || w.includes("cursor"))).toBe(true);

      // Component A `.card` beats Tailwind `p-2` (12 > 8) and has red background; inline `style="padding: 20px"` beats `.card`.
      expect(byTestId("a-card").style.paddingTop).toBe(12);
      expect(byTestId("a-card").style.backgroundColor).toBe("#ef4444");
      expect(byTestId("a-card").style.borderTopLeftRadius).toBe(8);
      expect(byTestId("a-inline").style.paddingTop).toBe(20);

      // Component B `.card` is completely isolated from Component A (green background, padding 6), and CompA's `p { font-size: 17px }` does NOT leak to CompB's `<p>`!
      expect(byTestId("b-card").style.backgroundColor).toBe("#22c55e");
      expect(byTestId("b-card").style.paddingTop).toBe(6);
      expect(byTestId("a-p").fragments?.[0]?.fontSizeDp).toBe(17);
      expect(byTestId("b-p").fragments?.[0]?.fontSizeDp).toBe(14);

      // Theme CSS variables + `:global(.dark)` inside `<style>` resolve and update reactively on dark mode switch!
      expect(byTestId("a-dyn").style.backgroundColor).toBe("#ffffff");
      expect(byTestId("a-dyn").style.borderTopColor).toBe("#2563eb");
      expect(byTestId("a-dyn").style.borderTopWidth).toBe(1);

      m.setColorScheme("dark");
      await m.tick();
      expect(byTestId("a-dyn").style.backgroundColor).toBe("#111111");
      expect(byTestId("a-dyn").style.borderTopColor).toBe("#60a5fa");
      expect(byTestId("a-dyn").style.borderTopWidth).toBe(2);
    } finally {
      m.setColorScheme(null);
      m.stopSurface(1);
    }
  });
});

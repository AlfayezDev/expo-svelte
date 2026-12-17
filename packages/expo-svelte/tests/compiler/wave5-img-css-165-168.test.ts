/**
 * Comprehensive compiler + mounted Fabric host tests for Wave 5:
 * - #165: `object-fit`, `setImageSourceResolver`, `htmlImage: "expo-image"` lowering, and `ExpoImage` cache helpers
 * - #168: `transform-origin`, `:focus-within` ancestor propagation/cleanup, and pragmatic CSS Grid (`grid`, `grid-cols-*`, `col-span-*`, `place-*`)
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { parseOrigin } from "../../src/fabric/dom-style.ts";
import { clearImageDiskCache, clearImageMemoryCache, expoImageProps, prefetchImage, resolveSource } from "../../src/fabric/foreign-image.ts";
import { lowerPrimitives } from "../../src/lower.ts";
import { hostSource, setImageSourceResolver } from "../../src/renderer.ts";
import { appearanceStub, baseStubs, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();
const argb = (hex: string): number => (0xff000000 | Number.parseInt(hex.slice(1), 16)) | 0;

function findByTestID(rootTag: number, id: string): FakeNode | undefined {
  return host.nodes(rootTag).find((n) => n.props.testID === id);
}

describe("#165: HTML <img> lowering, object-fit, image source resolver, and ExpoImage cache helpers", () => {
  test("object-fit utilities compile to React Native resizeMode without unsupported warnings", () => {
    const css = `
      .object-cover { object-fit: cover; }
      .object-contain { object-fit: contain; }
      .object-fill { object-fit: fill; }
      .object-none { object-fit: none; }
      .object-scale-down { object-fit: scale-down; }
    `;
    const res = convertCss(css);
    expect(res.unsupported).toEqual([]);
    expect(res.table.classes["object-cover"]?.[0]?.style).toEqual({ resizeMode: "cover" });
    expect(res.table.classes["object-contain"]?.[0]?.style).toEqual({ resizeMode: "contain" });
    expect(res.table.classes["object-fill"]?.[0]?.style).toEqual({ resizeMode: "stretch" });
    expect(res.table.classes["object-none"]?.[0]?.style).toEqual({ resizeMode: "center" });
    expect(res.table.classes["object-scale-down"]?.[0]?.style).toEqual({ resizeMode: "center" });

    // `expoImageProps` translates `style.resizeMode` directly to `contentFit`.
    expect(expoImageProps({ source: "https://example.com/a.png", style: { resizeMode: "cover" } }, () => undefined, "ios").contentFit).toBe("cover");
    expect(expoImageProps({ source: "https://example.com/a.png", style: { resizeMode: "contain" } }, () => undefined, "ios").contentFit).toBe("contain");
    expect(expoImageProps({ source: "https://example.com/a.png", style: { resizeMode: "stretch" } }, () => undefined, "ios").contentFit).toBe("fill");
  });

  test("setImageSourceResolver resolves relative strings and attaches headers with memoized object identity", () => {
    let calls = 0;
    setImageSourceResolver((raw) => {
      calls++;
      if (raw.startsWith("/")) {
        return { uri: `https://api.example.com${raw}`, headers: { Authorization: "Bearer tok-123" } };
      }
      return raw;
    });
    try {
      const a = hostSource("/api/files/42");
      const b = hostSource("/api/files/42");
      expect(a).toEqual({ uri: "https://api.example.com/api/files/42", headers: { Authorization: "Bearer tok-123" } });
      expect(b).toBe(a);
      expect(calls).toBe(1);

      // Absolute URL returned as string normalizes to `{ uri }` and is also memoized.
      const abs1 = hostSource("https://cdn.example.com/pic.jpg");
      const abs2 = hostSource("https://cdn.example.com/pic.jpg");
      expect(abs1).toEqual({ uri: "https://cdn.example.com/pic.jpg" });
      expect(abs2).toBe(abs1);

      // `ExpoImage`'s `resolveSource` also honors the global resolver for both string and `{ uri }` inputs without double-resolving.
      const expStr = resolveSource("/api/files/42", () => undefined);
      expect(expStr).toEqual({ uri: "https://api.example.com/api/files/42", headers: { Authorization: "Bearer tok-123" } });
      const expObj = resolveSource({ uri: "/api/files/99", cacheKey: "k99" }, () => undefined);
      expect(expObj).toEqual({ uri: "https://api.example.com/api/files/99", headers: { Authorization: "Bearer tok-123" }, cacheKey: "k99" });
    } finally {
      setImageSourceResolver(null);
    }
    expect(hostSource("/api/files/42")).toEqual({ uri: "/api/files/42" });
  });

  test("htmlImage: 'expo-image' lowers <img> to ExpoImage while preserving alt, width, height, onload, onerror, and onclick", () => {
    const source = `<script lang="ts">
      let { url, onDone }: { url: string; onDone: () => void } = $props();
    </script>
    <img src={url} alt="Avatar" width="40" height={40} class="rounded-full object-cover" onload={onDone} onerror={onDone} />
    <img src="/logo.png" alt="Logo" onclick={onDone} />`;
    const lowered = lowerPrimitives(source, { filename: "Avatar.svelte", html: true, htmlImage: "expo-image", warn: () => {} });
    expect(lowered).toContain('import { ExpoImage as ExpoSvelteExpoImage } from "expo-svelte/foreign";');
    expect(lowered).toContain("<ExpoSvelteExpoImage");
    expect(lowered).toContain('alt="Avatar"');
    expect(lowered).toContain("width={40}");
    expect(lowered).toContain("height={40}");
    expect(lowered).toContain("onLoad={onDone}");
    expect(lowered).toContain("onError={onDone}");
    expect(lowered).toContain('source={{ uri: "/logo.png" }}');
    expect(lowered).toContain("nativeOnPress={onDone}");
    expect(lowered).not.toContain("<native-image");
  });

  test("ExpoImage cache helpers resolve relative URLs via global resolver and gracefully return false when native module is absent", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevExpo = g.expo;
    try {
      // Absent native module -> graceful no-op returning false.
      g.expo = undefined;
      expect(await prefetchImage("/api/files/1")).toBe(false);
      expect(await clearImageDiskCache()).toBe(false);
      expect(await clearImageMemoryCache()).toBe(false);

      // Present native module -> forwards resolved URLs, cachePolicy, and headers.
      const calls: unknown[][] = [];
      g.expo = {
        modules: {
          ExpoImage: {
            prefetch: async (urls: string[], cachePolicy?: string, headers?: Record<string, string>) => {
              calls.push(["prefetch", urls, cachePolicy, headers]);
              return true;
            },
            clearDiskCache: async () => {
              calls.push(["clearDiskCache"]);
              return true;
            },
            clearMemoryCache: async () => {
              calls.push(["clearMemoryCache"]);
              return true;
            },
          },
        },
      };
      setImageSourceResolver((raw) => (raw.startsWith("/") ? { uri: `https://api.test${raw}`, headers: { Authorization: "Bearer xyz" } } : raw));
      expect(await prefetchImage(["/a.png", "/b.png"], { cachePolicy: "disk", headers: { "X-Extra": "1" } })).toBe(true);
      expect(await clearImageDiskCache()).toBe(true);
      expect(await clearImageMemoryCache()).toBe(true);
      expect(calls).toEqual([
        ["prefetch", ["https://api.test/a.png", "https://api.test/b.png"], "disk", { Authorization: "Bearer xyz", "X-Extra": "1" }],
        ["clearDiskCache"],
        ["clearMemoryCache"],
      ]);
    } finally {
      setImageSourceResolver(null);
      if (prevExpo === undefined) delete g.expo;
      else g.expo = prevExpo;
    }
  });
});

describe("#168: CSS transform-origin, :focus-within, and pragmatic CSS Grid", () => {
  test("transform-origin parses 1-, 2-, and 3-token values into React Native [x, y, z] tuples compatible with parseOrigin", () => {
    const css = `
      .origin-center { transform-origin: center; }
      .origin-top { transform-origin: top; }
      .origin-bottom { transform-origin: bottom; }
      .origin-left { transform-origin: left; }
      .origin-right { transform-origin: right; }
      .origin-top-left { transform-origin: top left; }
      .origin-bottom-right { transform-origin: bottom right; }
      .origin-right-top { transform-origin: right top; }
      .origin-px { transform-origin: 10px 20px; }
      .origin-3d { transform-origin: 10px 20px 5px; }
      .origin-pct { transform-origin: 25% 75%; }
      .rtl-origin:dir(rtl) { transform-origin: bottom right; }
      .bad-1 { transform-origin: top bottom; }
      .bad-2 { transform-origin: 10px 20px 5%; }
      .bad-3 { transform-origin: top 10px; }
    `;
    const res = convertCss(css);
    expect(res.table.classes["origin-center"]?.[0]?.style).toEqual({ transformOrigin: ["50%", "50%", 0] });
    expect(res.table.classes["origin-top"]?.[0]?.style).toEqual({ transformOrigin: ["50%", 0, 0] });
    expect(res.table.classes["origin-bottom"]?.[0]?.style).toEqual({ transformOrigin: ["50%", "100%", 0] });
    expect(res.table.classes["origin-left"]?.[0]?.style).toEqual({ transformOrigin: [0, "50%", 0] });
    expect(res.table.classes["origin-right"]?.[0]?.style).toEqual({ transformOrigin: ["100%", "50%", 0] });
    expect(res.table.classes["origin-top-left"]?.[0]?.style).toEqual({ transformOrigin: [0, 0, 0] });
    expect(res.table.classes["origin-bottom-right"]?.[0]?.style).toEqual({ transformOrigin: ["100%", "100%", 0] });
    expect(res.table.classes["origin-right-top"]?.[0]?.style).toEqual({ transformOrigin: ["100%", 0, 0] });
    expect(res.table.classes["origin-px"]?.[0]?.style).toEqual({ transformOrigin: [10, 20, 0] });
    expect(res.table.classes["origin-3d"]?.[0]?.style).toEqual({ transformOrigin: [10, 20, 5] });
    expect(res.table.classes["origin-pct"]?.[0]?.style).toEqual({ transformOrigin: ["25%", "75%", 0] });
    expect(res.table.classes["rtl-origin"]?.[0]).toMatchObject({ when: { dir: "rtl" }, style: { transformOrigin: ["100%", "100%", 0] } });

    expect(res.unsupported.map((u) => u.className)).toEqual(["bad-1", "bad-2", "bad-3"]);

    // Verify compatibility with `dom-style.ts` `parseOrigin`.
    expect(parseOrigin(res.table.classes["origin-top-left"]?.[0]?.style.transformOrigin, { width: 200, height: 100 })).toEqual({ x: 0, y: 0 });
    expect(parseOrigin(res.table.classes["origin-bottom-right"]?.[0]?.style.transformOrigin, { width: 200, height: 100 })).toEqual({ x: 200, y: 100 });
    expect(parseOrigin(res.table.classes["origin-px"]?.[0]?.style.transformOrigin, { width: 200, height: 100 })).toEqual({ x: 10, y: 20 });
  });

  test("pragmatic CSS Grid utilities compile cleanly while unsupported grid features still warn", () => {
    const css = `
      .grid { display: grid; }
      .grid-cols-1 { grid-template-columns: repeat(1, minmax(0, 1fr)); }
      .grid-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .grid-fr { grid-template-columns: 1fr 1fr; }
      .col-span-2 { grid-column: span 2 / span 2; }
      .col-span-full { grid-column: 1 / -1; }
      .place-items-center { place-items: center; }
      .place-content-between { place-content: space-between; }
      .bad-subgrid { grid-template-columns: subgrid; }
      .bad-mixed { grid-template-columns: 200px 1fr; }
      .bad-areas { grid-template-areas: "a b"; }
      .bad-col { grid-column: 2 / 4; }
    `;
    const res = convertCss(css);
    expect(res.table.classes.grid?.[0]?.style).toEqual({ display: "flex", htmlDisplay: "grid" });
    expect(res.table.classes["grid-cols-1"]?.[0]?.style).toEqual({ gridCols: 1 });
    expect(res.table.classes["grid-cols-3"]?.[0]?.style).toEqual({ gridCols: 3 });
    expect(res.table.classes["grid-fr"]?.[0]?.style).toEqual({ gridCols: 2 });
    expect(res.table.classes["col-span-2"]?.[0]?.style).toEqual({ gridColSpan: 2 });
    expect(res.table.classes["col-span-full"]?.[0]?.style).toEqual({ gridColSpan: -1 });
    expect(res.table.classes["place-items-center"]?.[0]?.style).toEqual({ alignItems: "center" });
    expect(res.table.classes["place-content-between"]?.[0]?.style).toEqual({ alignContent: "space-between", justifyContent: "space-between" });
    expect(res.unsupported.map((u) => u.className)).toEqual(["bad-subgrid", "bad-mixed", "bad-areas", "bad-col"]);
  });

  test("mounted Fabric host: :focus-within propagation, multi-input handoff, unmount cleanup, static <img> resolver, and CSS Grid track widths", async () => {
    const css = `
      .box { border-width: 1px; border-color: #cccccc; }
      .fw:focus-within { border-color: #2563eb; }
      .grid { display: grid; }
      .grid-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .gap-2 { gap: 8px; }
      .px-2 { padding-left: 8px; padding-right: 8px; }
      .col-span-2 { grid-column: span 2 / span 2; }
      .col-span-full { grid-column: 1 / -1; }
    `;
    const { table } = convertCss(css);

    const FIXTURE = `<script lang="ts">
      let { ctrl }: { ctrl: { showA: boolean } } = $props();
    </script>
    <div testID="root">
      <div testID="wrapper" class="box fw">
        {#if ctrl.showA}
          <input testID="inputA" />
        {/if}
        <input testID="inputB" />
      </div>
      <div testID="grid1" class="grid gap-2">
        <div testID="g1-a">One</div>
        <div testID="g1-b">Two</div>
      </div>
      <div testID="grid3" class="grid grid-cols-3 gap-2 px-2">
        <div testID="c1">A</div>
        <div testID="c2" class="col-span-2">B</div>
        <div testID="cfull" class="col-span-full">C</div>
      </div>
      <img testID="staticImg" src="/api/static-logo.png" alt="Logo" />
    </div>`;

    type Harness = {
      startSurface: (rootTag: number, app: unknown, props: Record<string, unknown>) => unknown;
      stopSurface: (rootTag: number) => void;
      setImageSourceResolver: typeof setImageSourceResolver;
      Fixture: unknown;
      createCtrl: (initial: { showA: boolean }) => { showA: boolean };
      tick: () => Promise<void>;
    };

    const virtualPlugin: Plugin = {
      name: "wave5-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^virtual:w5-fixture\.svelte$/ }, () => ({ path: resolve(tests, "compiler/fixtures/w5-virtual.svelte") }));
        builder.onLoad({ filter: /w5-virtual\.svelte$/ }, async () => {
          const { compile } = await import("svelte/compiler");
          const { componentOptions } = await import("../../src/compile-options.ts");
          const lowered = lowerPrimitives(FIXTURE, { filename: "w5-virtual.svelte", html: true, warn: () => {} });
          const out = compile(lowered, componentOptions("w5-virtual.svelte"));
          return { contents: out.js.code, loader: "js", resolveDir: tests };
        });
        builder.onResolve({ filter: /^virtual:w5-ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "compiler/fixtures/w5-ctrl.svelte.ts") }));
        builder.onLoad({ filter: /w5-ctrl\.svelte\.ts$/ }, async () => {
          const { compileModule } = await import("svelte/compiler");
          const out = compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", { filename: "w5-ctrl.svelte.ts", generate: "client", dev: false });
          return { contents: out.js.code, loader: "js", resolveDir: tests };
        });
        builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
        builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
      },
    };

    const h = await load<Harness>({
      plugins: [virtualPlugin],
      stubs: {
        ...baseStubs(),
        ...reanimatedStubs,
        "expo-svelte/core": `export { default as TextInput } from ${JSON.stringify(src("components/TextInput.svelte"))};`,
        "react-native/Libraries/Utilities/Appearance": appearanceStub,
        "react-native/Libraries/Components/TextInput/TextInputState": "export default { focusInput() {}, blurInput() {}, currentlyFocusedInput: () => null };",
        "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
      },
      entry: `
        import { setClassResolver } from ${JSON.stringify(src("classes.ts"))};
        import { resolveClasses, setClassTable } from ${JSON.stringify(src("css/runtime.ts"))};
        import table from "expo-svelte/classes-table";
        setClassTable(table);
        setClassResolver(resolveClasses);
        export { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
        export { setImageSourceResolver } from ${JSON.stringify(src("renderer.ts"))};
        export { default as Fixture } from "virtual:w5-fixture.svelte";
        export { createCtrl } from "virtual:w5-ctrl.svelte.ts";
        export { tick } from "svelte";
      `,
    });

    h.setImageSourceResolver((raw) => (raw.startsWith("/") ? { uri: `https://api.example.com${raw}`, headers: { Authorization: "Bearer live" } } : raw));
    const ctrl = h.createCtrl({ showA: true });
    h.startSurface(71, h.Fixture, { ctrl });
    await h.tick();
    await Promise.resolve();

    const byId = (id: string) => findByTestID(71, id);

    // 1. Static `<img src="/api/static-logo.png">` resolved through `setImageSourceResolver` at host `imageProps`.
    const img = byId("staticImg")!;
    expect(img.props.source).toMatchObject([{ uri: "https://api.example.com/api/static-logo.png", headers: { Authorization: "Bearer live" } }]);

    // 2. `:focus-within` lifecycle: focus A -> focus B -> blur A (stays active!) -> blur B (deactivates!) -> focus A -> unmount A (deactivates!).
    const wrapper = () => byId("wrapper")!;
    const inputA = () => byId("inputA")!;
    const inputB = () => byId("inputB")!;
    expect(wrapper().props.borderTopColor).toBe(argb("#cccccc"));

    host.emit(inputA().target, "topFocus", {});
    await Promise.resolve();
    expect(wrapper().props.borderTopColor).toBe(argb("#2563eb"));

    host.emit(inputB().target, "topFocus", {});
    await Promise.resolve();
    host.emit(inputA().target, "topBlur", {});
    await Promise.resolve();
    expect(wrapper().props.borderTopColor).toBe(argb("#2563eb"));

    host.emit(inputB().target, "topBlur", {});
    await Promise.resolve();
    expect(wrapper().props.borderTopColor).toBe(argb("#cccccc"));

    // Focus inputA then unmount it via `{#if ctrl.showA}` -> `releaseRefs` cleans up ancestor refcount.
    host.emit(inputA().target, "topFocus", {});
    await Promise.resolve();
    expect(wrapper().props.borderTopColor).toBe(argb("#2563eb"));
    ctrl.showA = false;
    await h.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(byId("inputA")).toBeUndefined();
    expect(wrapper().props.borderTopColor).toBe(argb("#cccccc"));

    // 3. Single-column `<div class="grid gap-2">`: items stay separate elements with gap.
    const grid1 = byId("grid1")!;
    expect(grid1.props.display).toBe("flex");
    expect(grid1.props.rowGap).toBe(8);
    expect(grid1.props.columnGap).toBe(8);
    expect(byId("g1-a")).toBeDefined();
    expect(byId("g1-b")).toBeDefined();

    // 4. Multi-column `<div class="grid grid-cols-3 gap-2 px-2">`: frame-0 flex-wrap + exact dp widths after `topLayout`, zero internal key leaks.
    const grid3 = () => byId("grid3")!;
    expect(grid3().props.flexDirection).toBe("row");
    expect(grid3().props.flexWrap).toBe("wrap");
    expect(grid3().props.onLayout).toBe(true);
    expect("gridCols" in grid3().props).toBe(false);
    expect("gridColSpan" in byId("c2")!.props).toBe(false);
    expect(byId("cfull")!.props.width).toBe("100%");
    expect(byId("c1")!.props.flexGrow).toBe(1);
    expect(byId("c2")!.props.flexGrow).toBe(2);

    // Emit container outer width = 316dp (minus px-2 = 16dp -> innerWidth = 300dp, colGap = 8dp, 3 cols -> track = (300 - 16) / 3 = 94.6667dp).
    host.emit(grid3().target, "topLayout", { layout: { x: 0, y: 0, width: 316, height: 120 } });
    await Promise.resolve();
    expect(byId("c1")!.props.width).toBe(94.66);
    expect(byId("c2")!.props.width).toBe(197.33);
    expect(byId("cfull")!.props.width).toBe("100%");

    h.stopSurface(71);
    h.setImageSourceResolver(null);
  });
});

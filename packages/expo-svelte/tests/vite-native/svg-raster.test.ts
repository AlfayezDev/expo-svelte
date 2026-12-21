import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import type { Plugin } from "esbuild";
import { convertCss } from "../../src/css/convert.ts";
import { discoverAsset, readImageDimensions } from "../../src/vite-native/assets.ts";
import {
  extractStaticMonochromeIcon,
  parseSvgPath,
  rasterizeMonochromeIcon,
  rewriteLucideBarrelImports,
  tryRasterizeIconComponent,
  type StaticMonochromeIcon,
} from "../../src/vite-native/svg-raster.ts";
import { appearanceStub, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import { vendorRoot } from "../support/paths.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();
const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "expo-svelte-svg-raster-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function svgLibraryFile(path: string): string | undefined {
  const base = resolve(vendorRoot, path);
  return ["", ".ts", ".tsx", ".js", "/index.ts"].map((ext) => `${base}${ext}`).find((file) => /\.\w+$/.test(file) && existsSync(file));
}

/** Decodes our PNG RGBA pixel buffer for assertions (validates signature, IHDR, IDAT, IEND). */
function decodeRgbaPng(bytes: Uint8Array): { width: number; height: number; pixels: Uint8Array } {
  expect(Array.from(bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  const idatParts: Uint8Array[] = [];
  let sawIend = false;
  while (pos < bytes.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dv.getUint32(0, false);
      height = dv.getUint32(4, false);
      expect(data[8]).toBe(8);
      expect(data[9]).toBe(6);
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      sawIend = true;
    }
    pos += 12 + len;
  }
  expect(sawIend).toBe(true);
  const raw = inflateSync(Buffer.concat(idatParts));
  const pixels = new Uint8Array(width * height * 4);
  const stride = 1 + width * 4;
  for (let y = 0; y < height; y++) {
    expect(raw[y * stride]).toBe(0);
    pixels.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4);
  }
  return { width, height, pixels };
}

describe("build-time monochrome SVG icon rasterizer (#162)", () => {
  test("parses full SVG path commands including curves, elliptical arcs with compact flags, and closepath", () => {
    const subpaths = parseSvgPath("M12 2a10 10 0 0110 10c0 5-4 9-10 9q-5 0-8-4t-2-5H4V8L12 2Z");
    expect(subpaths).not.toBeNull();
    expect(subpaths!.length).toBe(1);
    expect(subpaths![0]!.closed).toBe(true);
    expect(subpaths![0]!.points.length).toBeGreaterThan(20);
  });

  test("rasterizes all 7 SVG primitives into crisp anti-aliased white-RGB RGBA PNGs compatible with @3x AssetRegistry discovery", () => {
    const icon: StaticMonochromeIcon = {
      name: "all-primitives",
      viewBox: [0, 0, 24, 24],
      defaultWidth: 24,
      defaultHeight: 24,
      defaultFill: "none",
      defaultStroke: "currentColor",
      defaultStrokeWidth: 2,
      defaultStrokeLinecap: "round",
      defaultStrokeLinejoin: "round",
      nodes: [
        ["path", { d: "M4 12 9 17 20 6" }],
        ["circle", { cx: 6, cy: 6, r: 3 }],
        ["ellipse", { cx: 18, cy: 18, rx: 3, ry: 2 }],
        ["rect", { x: 14, y: 3, width: 6, height: 6, rx: 1.5 }],
        ["line", { x1: 3, y1: 20, x2: 11, y2: 20 }],
        ["polyline", { points: "3,14 6,11 9,14" }],
        ["polygon", { points: "12,18 14,22 10,22", fill: "currentColor" }],
      ],
    };
    const { png, pixelWidth, pixelHeight } = rasterizeMonochromeIcon(icon, 72);
    expect(pixelWidth).toBe(72);
    expect(pixelHeight).toBe(72);
    expect(readImageDimensions(Buffer.from(png), ".png")).toEqual({ width: 72, height: 72 });

    const decoded = decodeRgbaPng(png);
    expect(decoded.width).toBe(72);
    expect(decoded.height).toBe(72);

    let opaqueCount = 0;
    let partialAlphaCount = 0;
    let transparentCount = 0;
    for (let i = 0; i < decoded.pixels.length; i += 4) {
      const r = decoded.pixels[i]!;
      const g = decoded.pixels[i + 1]!;
      const b = decoded.pixels[i + 2]!;
      const a = decoded.pixels[i + 3]!;
      if (a === 0) {
        transparentCount++;
      } else {
        // Every non-transparent pixel must be pure white RGB so native `tintColor` tints accurately.
        expect([r, g, b]).toEqual([255, 255, 255]);
        if (a === 255) opaqueCount++;
        else partialAlphaCount++;
      }
    }
    expect(opaqueCount).toBeGreaterThan(200);
    expect(partialAlphaCount).toBeGreaterThan(50); // 4x4 supersampling anti-aliasing
    expect(transparentCount).toBeGreaterThan(1000);
  });

  test("extracts static monochrome Lucide icons & inline monochrome SVGs, and rejects dynamic/multi-color/gradient SVGs", () => {
    const lucideCheck = `<script lang="ts">
import Icon from '../Icon.svelte';
let props = $props();
const iconNode = [["path", { "d": "M20 6 9 17l-5-5" }]];
</script>
<Icon name="check" {...props} iconNode={iconNode} />`;

    const extracted = extractStaticMonochromeIcon(lucideCheck, "/app/node_modules/@lucide/svelte/dist/icons/check.svelte");
    expect(extracted).not.toBeNull();
    expect(extracted!.name).toBe("check");
    expect(extracted!.nodes).toEqual([["path", { d: "M20 6 9 17l-5-5" }]]);
    expect(extracted!.lucideDataExport).toBe(false);

    // `@lucide/svelte` v1.89+ format: `<script module lang="ts">export const __iconData = { name, size, node }</script>` + `<Icon {...props} icon={__iconData} />`
    const lucideV1Check = `<!--
@lucide/svelte v1.89.0 - ISC
-->
<script module lang="ts">export const __iconData = { "name": "check", "size": 24, "node": [["path", { "d": "M20 6 9 17l-5-5" }]] };
export const __iconNode = __iconData.node;
</script>
<script lang="ts">import Icon from '../Icon.svelte';
let props = $props();
</script>
<Icon {...props} icon={__iconData} />`;

    const extractedV1 = extractStaticMonochromeIcon(lucideV1Check, "/app/node_modules/@lucide/svelte/dist/icons/check.svelte");
    expect(extractedV1).not.toBeNull();
    expect(extractedV1!.name).toBe("check");
    expect(extractedV1!.defaultWidth).toBe(24);
    expect(extractedV1!.defaultHeight).toBe(24);
    expect(extractedV1!.viewBox).toEqual([0, 0, 24, 24]);
    expect(extractedV1!.nodes).toEqual([["path", { d: "M20 6 9 17l-5-5" }]]);
    expect(extractedV1!.lucideDataExport).toBe(true);

    // `@lucide/svelte` v1 custom size and multi-color rejection
    const lucideV1CustomSize = `<script module lang="ts">export const __iconData = { "name": "dot", "size": 16, "node": [["circle", { "cx": 8, "cy": 8, "r": 3 }]] };</script>
<script lang="ts">import Icon from '../Icon.svelte'; let props = $props();</script>
<Icon {...props} icon={__iconData} />`;
    const extractedV1Sized = extractStaticMonochromeIcon(lucideV1CustomSize, "/app/node_modules/@lucide/svelte/dist/icons/dot.svelte");
    expect(extractedV1Sized).not.toBeNull();
    expect(extractedV1Sized!.viewBox).toEqual([0, 0, 16, 16]);
    expect(extractedV1Sized!.defaultWidth).toBe(16);

    const lucideV1DualColor = `<script module lang="ts">export const __iconData = { "name": "dual", "size": 24, "node": [["path", { "d": "M20 6 9 17l-5-5", "stroke": "#2563eb" }], ["circle", { "cx": 12, "cy": 12, "r": 4, "fill": "#ef4444" }]] };</script>
<script lang="ts">import Icon from '../Icon.svelte'; let props = $props();</script>
<Icon {...props} icon={__iconData} />`;
    expect(extractStaticMonochromeIcon(lucideV1DualColor, "/app/node_modules/@lucide/svelte/dist/icons/dual.svelte")).toBeNull();

    // `tryRasterizeIconComponent` preserves `<script module>` `__iconData` and `__iconNode` named exports for `@lucide/svelte` v1
    const v1Cache = join(makeTmpDir(), ".expo-svelte", "cache");
    const v1Raster = tryRasterizeIconComponent(lucideV1Check, "/app/node_modules/@lucide/svelte/dist/icons/check.svelte", { cacheDir: v1Cache });
    expect(v1Raster).not.toBeNull();
    expect(v1Raster!.code).toContain("export const __iconData =");
    expect(v1Raster!.code).toContain("export const __iconNode = __iconData.node;");
    expect(existsSync(v1Raster!.assetPath)).toBe(true);

    const inlineFilled = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M5 12h14v2H5z" /></svg>`;
    const extractedInline = extractStaticMonochromeIcon(inlineFilled, "/app/node_modules/my-icons/Check.svelte");
    expect(extractedInline).not.toBeNull();
    expect(extractedInline!.defaultFill).toBe("currentColor");
    expect(extractedInline!.defaultStroke).toBe("none");

    // Reject multi-color Lucide icon
    const dualColor = `<script lang="ts">
import Icon from '../Icon.svelte';
let props = $props();
const iconNode = [["path", { "d": "M20 6 9 17l-5-5", "stroke": "#2563eb" }], ["circle", { "cx": 12, "cy": 12, "r": 4, "fill": "#ef4444" }]];
</script>
<Icon name="dual" {...props} iconNode={iconNode} />`;
    expect(extractStaticMonochromeIcon(dualColor, "/app/node_modules/@lucide/svelte/dist/icons/dual.svelte")).toBeNull();

    // Reject dynamic Icon.svelte (uses `<svelte:element>`)
    const dynamicIcon = `<script lang="ts">let { iconNode = [] } = $props();</script>
<svg viewBox="0 0 24 24">{#each iconNode as [tag, attrs]}<svelte:element this={tag} {...attrs} />{/each}</svg>`;
    expect(extractStaticMonochromeIcon(dynamicIcon, "/app/node_modules/@lucide/svelte/dist/Icon.svelte")).toBeNull();

    // Reject percentage geometry, non-numeric opacity, and unsupported SVG presentation attributes (`stroke-dasharray`, `clip-path`).
    expect(extractStaticMonochromeIcon(`<svg viewBox="0 0 24 24"><circle cx="50%" cy="50%" r="40%" /></svg>`, "/app/node_modules/my-icons/Pct.svelte")).toBeNull();
    expect(extractStaticMonochromeIcon(`<svg viewBox="0 0 24 24"><path d="M2 12h20" stroke-dasharray="2 2" /></svg>`, "/app/node_modules/my-icons/Dash.svelte")).toBeNull();
    expect(extractStaticMonochromeIcon(`<svg viewBox="0 0 24 24"><path d="M2 12h20" opacity="50%" /></svg>`, "/app/node_modules/my-icons/BadOp.svelte")).toBeNull();

    // Reject gradient SVG
    const gradientSvg = `<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#000" /></linearGradient></defs><rect x="2" y="2" width="20" height="20" fill="url(#g)" /></svg>`;
    expect(extractStaticMonochromeIcon(gradientSvg, "/app/node_modules/my-icons/Grad.svelte")).toBeNull();
  });

  test("deterministically caches @3x PNGs on disk and discovers 24×24 logical dimensions at scale 3", () => {
    const dir = makeTmpDir();
    const cacheDir = join(dir, ".expo-svelte", "cache");
    const source = `<script lang="ts">import Icon from '../Icon.svelte';
let props = $props();
const iconNode = [["path", { "d": "m9 18 6-6-6-6" }]];
</script>
<Icon name="chevron-right" {...props} iconNode={iconNode} />`;

    const first = tryRasterizeIconComponent(source, "/app/node_modules/@lucide/svelte/dist/icons/chevron-right.svelte", { cacheDir });
    expect(first).not.toBeNull();
    expect(first!.cacheHit).toBe(false);
    expect(existsSync(first!.assetPath)).toBe(true);
    expect(first!.code).toContain('import { RasterIcon } from "expo-svelte/core";');
    expect(first!.code).toContain(JSON.stringify(first!.assetPath));

    const mtime1 = statSync(first!.assetPath).mtimeMs;
    const second = tryRasterizeIconComponent(source, "/app/node_modules/@lucide/svelte/dist/icons/chevron-right.svelte", { cacheDir });
    expect(second).not.toBeNull();
    expect(second!.cacheHit).toBe(true);
    expect(second!.hash).toBe(first!.hash);
    expect(statSync(second!.assetPath).mtimeMs).toBe(mtime1);

    // Verify `discoverAsset` picks up `@3x.png` with logical 24×24 dimensions!
    const discovered = discoverAsset(first!.assetPath, dir, "ios");
    expect(discovered).toBeDefined();
    expect(discovered!.scales).toEqual([3]);
    expect(discovered!.width).toBe(24);
    expect(discovered!.height).toBe(24);
  });

  test("rewrites @lucide/svelte barrel imports into direct subpath imports while keeping non-icon and inline type exports untouched", () => {
    const repoRoot = resolve(import.meta.dirname, "../../../..");
    const tsCode = [
      `import { Check, ChevronRight as CR, LucideMail, Icon, setLucideContext, type IconProps } from "@lucide/svelte";`,
      `import { AArrowDown } from "@lucide/svelte/icons";`,
      `export const used = [Check, CR, LucideMail, Icon, setLucideContext, AArrowDown];`,
      `export type T = IconProps;`,
    ].join("\n");

    const rewrittenTs = rewriteLucideBarrelImports(tsCode, "/app/src/Screen.ts", repoRoot);
    expect(rewrittenTs).not.toBeNull();
    expect(rewrittenTs!).toContain('import Check from "@lucide/svelte/icons/check";');
    expect(rewrittenTs!).toContain('import CR from "@lucide/svelte/icons/chevron-right";');
    expect(rewrittenTs!).toContain('import LucideMail from "@lucide/svelte/icons/mail";');
    expect(rewrittenTs!).toContain('import AArrowDown from "@lucide/svelte/icons/a-arrow-down";');
    expect(rewrittenTs!).toContain('import { Icon, setLucideContext, type IconProps } from "@lucide/svelte";');

    const jsCode = [
      `import { Check, ChevronRight as CR, Icon } from "@lucide/svelte";`,
      `export const used = [Check, CR, Icon];`,
    ].join("\n");
    const rewrittenJs = rewriteLucideBarrelImports(jsCode, "/app/src/Screen.svelte.js", repoRoot);
    expect(rewrittenJs).not.toBeNull();
    expect(rewrittenJs!).toContain('import Check from "@lucide/svelte/icons/check";');
    expect(rewrittenJs!).toContain('import CR from "@lucide/svelte/icons/chevron-right";');
    expect(rewrittenJs!).toContain('import { Icon } from "@lucide/svelte";');
  });

  function createRasterVirtualPlugin(
    name: string,
    virtualSpec: RegExp,
    filename: string,
    fixtureSource: string,
    table: unknown,
  ): Plugin {
    const fileRe = new RegExp(`${filename.replaceAll(".", "\\.")}$`);
    return {
      name,
      setup(builder) {
        builder.onResolve({ filter: virtualSpec }, () => ({ path: resolve(tests, `vite-native/${filename}`) }));
        builder.onLoad({ filter: fileRe }, async () => {
          const { lowerPrimitives } = await import("../../src/lower.ts");
          const { compile } = await import("svelte/compiler");
          const { componentOptions } = await import("../../src/compile-options.ts");
          const lowered = lowerPrimitives(fixtureSource, { filename, html: true, warn: () => {} });
          return { contents: compile(lowered, componentOptions(filename)).js.code, loader: "js", resolveDir: tests };
        });
        builder.onResolve({ filter: /^expo-svelte\/classes-table$/ }, (args) => ({ path: args.path, namespace: "classes-table" }));
        builder.onLoad({ filter: /.*/, namespace: "classes-table" }, () => ({ contents: `export default ${JSON.stringify(table)};`, loader: "js" }));
        builder.onResolve({ filter: /^react-native$/ }, (args) => (/[\\/]react-native-svg[\\/]/.test(args.importer) ? { path: "svg-react-native", namespace: "stub" } : undefined));
        builder.onResolve({ filter: /^react-native-svg\// }, (args) => ({ path: svgLibraryFile(args.path) }));
      },
    };
  }

  test("mounts RasterIcon via <RCTImageView tintColor> with zero RNSVG views, inherits currentColor + size + rtl:rotate-180, and falls back to RNSVG on custom strokeWidth/fill", async () => {
    const { table } = convertCss(`
      .size-4 { width: 1rem; height: 1rem; }
      .text-accent { color: #2563eb; }
      .fill-danger { fill: #ef4444; }
      .rtl\\:rotate-180:dir(rtl) { rotate: 180deg; }
    `);

    const fixtureSource = `<script lang="ts">
      import RasterIcon from ${JSON.stringify(src("components/RasterIcon.svelte"))};
      let { strokeWidth = undefined, fill = undefined, iconClass = "size-4 rtl:rotate-180", parentClass = "text-accent" } = $props();
      const asset = { uri: "file:///icon_check@3x.png", width: 24, height: 24, scale: 3 };
      const iconNode = [["path", { d: "m9 18 6-6-6-6" }]];
    </script>
    <div testID="wrap" class={parentClass}>
      <RasterIcon testID="icon" {asset} {iconNode} name="chevron-right" class={iconClass} {strokeWidth} {fill} />
    </div>`;

    const virtualPlugin = createRasterVirtualPlugin(
      "raster-icon-fixture",
      /^virtual:raster-fixture\.svelte$/,
      "raster-virtual.svelte",
      fixtureSource,
      table,
    );

    type Harness = {
      Fixture: unknown;
      startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
      stopSurface: (tag: number) => void;
      setDirection: (dir: "ltr" | "rtl") => void;
      __setColorScheme: (scheme: "light" | "dark") => void;
      tick: () => Promise<void>;
    };

    const h = await load<Harness>({
      platform: "ios",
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
        import Fixture from "virtual:raster-fixture.svelte";
        import ${JSON.stringify(src("css/load-table.ts"))};
        import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
        import { setDirection } from ${JSON.stringify(src("direction.ts"))};
        import { __setColorScheme } from "react-native/Libraries/Utilities/Appearance";
        import { tick } from "svelte";
        export { Fixture, startSurface, stopSurface, setDirection, __setColorScheme, tick };
      `,
    });

    // Fast path: `<RCTImageView tintColor>` with zero `RNSVG*` views.
    h.startSurface(10, h.Fixture, { parentClass: "text-accent", iconClass: "size-4 rtl:rotate-180" });
    await h.tick();
    const fastNodes = host.nodes(10);
    expect(fastNodes.filter((n) => n.name.startsWith("RNSVG"))).toHaveLength(0);
    const imgViews = fastNodes.filter((n) => n.name === "RCTImageView");
    expect(imgViews).toHaveLength(1);
    expect((imgViews[0]!.props.tintColor as number) >>> 0).toBe(0xff2563eb);
    expect(imgViews[0]!.props.width).toBe(16);
    expect(imgViews[0]!.props.height).toBe(16);
    expect(imgViews[0]!.props.resizeMode).toBe("contain");
    expect(imgViews[0]!.props.transform).toBeUndefined();

    // Switch to RTL -> `rtl:rotate-180` rotates `<RCTImageView>`.
    h.setDirection("rtl");
    await h.tick();
    const imgRtl = host.nodes(10).find((n) => n.name === "RCTImageView")!;
    expect(imgRtl.props.transform).toBeDefined();
    h.setDirection("ltr");
    h.stopSurface(10);

    // Uncolored icon reacts to dark/light system ink changes.
    h.startSurface(11, h.Fixture, { parentClass: "", iconClass: "size-4" });
    await h.tick();
    const lightTint = (host.nodes(11).find((n) => n.name === "RCTImageView")!.props.tintColor as number) >>> 0;
    h.__setColorScheme("dark");
    await h.tick();
    const darkTint = (host.nodes(11).find((n) => n.name === "RCTImageView")!.props.tintColor as number) >>> 0;
    expect(darkTint).not.toBe(lightTint);
    h.__setColorScheme("light");
    h.stopSurface(11);

    // Fallback on custom `strokeWidth={3}` -> mounts `RNSVGSvgView` + `RNSVGPath`, zero `RCTImageView`.
    h.startSurface(12, h.Fixture, { strokeWidth: 3, parentClass: "text-accent", iconClass: "size-4" });
    await h.tick();
    const fallbackStrokeNodes = host.nodes(12);
    expect(fallbackStrokeNodes.some((n) => n.name === "RNSVGSvgView")).toBe(true);
    expect(fallbackStrokeNodes.some((n) => n.name === "RNSVGPath")).toBe(true);
    expect(fallbackStrokeNodes.some((n) => n.name === "RCTImageView")).toBe(false);
    h.stopSurface(12);

    // Fallback on CSS `fill-danger` -> mounts `RNSVGSvgView`, zero `RCTImageView`.
    h.startSurface(13, h.Fixture, { parentClass: "text-accent", iconClass: "size-4 fill-danger" });
    await h.tick();
    const fallbackFillNodes = host.nodes(13);
    expect(fallbackFillNodes.some((n) => n.name === "RNSVGSvgView")).toBe(true);
    expect(fallbackFillNodes.some((n) => n.name === "RCTImageView")).toBe(false);
    h.stopSurface(13);
  });

  test("stays on <RCTImageView> without crashing when RNSVGSvgViewAndroid is absent (slim fabric: false Android build)", async () => {
    const { table } = convertCss(`.size-4 { width: 1rem; height: 1rem; } .fill-danger { fill: #ef4444; }`);
    const fixtureSource = `<script lang="ts">
      import RasterIcon from ${JSON.stringify(src("components/RasterIcon.svelte"))};
      const asset = { uri: "file:///icon_check@3x.png", width: 24, height: 24, scale: 3 };
      const iconNode = [["path", { d: "M20 6 9 17l-5-5" }]];
    </script>
    <RasterIcon testID="icon" {asset} {iconNode} name="check" class="size-4 fill-danger" strokeWidth={2.75} />`;

    const virtualPlugin = createRasterVirtualPlugin(
      "raster-icon-no-rnsvg",
      /^virtual:raster-no-rnsvg\.svelte$/,
      "raster-no-rnsvg.svelte",
      fixtureSource,
      table,
    );

    const h = await load<{
      Fixture: unknown;
      startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
      stopSurface: (tag: number) => void;
      tick: () => Promise<void>;
    }>({
      platform: "android",
      plugins: [virtualPlugin],
      stubs: {
        ...reanimatedStubs,
        "react-native/Libraries/Utilities/Appearance": appearanceStub,
        "react-native/Libraries/Image/resolveAssetSource": "export default (s) => (s && typeof s === 'object' ? s : null);",
        "react-native/Libraries/ReactNative/UIManager": "export default { hasViewManagerConfig: (name) => name !== 'RNSVGSvgViewAndroid', getViewManagerConfig: () => null };",
        "svg-react-native": `
          import { parseColorArgb } from ${JSON.stringify(src("runtime/color-parse.ts"))};
          export const processColor = (c) => (typeof c === "number" ? c : typeof c === "string" ? parseColorArgb(c) : null);
          export const PanResponder = { create: () => ({ panHandlers: {} }) };
        `,
        "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
      },
      entry: `
        import Fixture from "virtual:raster-no-rnsvg.svelte";
        import ${JSON.stringify(src("css/load-table.ts"))};
        import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
        import { tick } from "svelte";
        export { Fixture, startSurface, stopSurface, tick };
      `,
    });

    h.startSurface(14, h.Fixture);
    await h.tick();
    const nodes = host.nodes(14);
    expect(nodes.filter((n) => n.name.startsWith("RNSVG"))).toHaveLength(0);
    expect(nodes.filter((n) => n.name === "RCTImageView")).toHaveLength(1);
    h.stopSurface(14);
  });
});

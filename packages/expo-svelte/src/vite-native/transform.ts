/**
 * What `expo-svelte` adds to the transforms of `vite-native`: Svelte components and rune modules, remote functions
 * (`*.remote.ts`), and packages of icons.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import type { Plugin } from "vite";
import type { ResolvedNativeOptions } from "@alfayez-dev/vite-native/adapter";
import { formatSvelteError, type Locate } from "../svelte-error.ts";
import { componentOptions, lowersHtml, matchesPackage, moduleOptions } from "../compile-options.ts";
import { lowerWithMap } from "../lower.ts";
import { isLiteOrigin } from "../native-resolution.ts";
import { packageRoot, sourceDirectory } from "../package-root.ts";
import { isRemoteModule, kitGlobalsImport, kitRoot, transformRemoteModule } from "../remote/transform.ts";
import { assertCustomRenderer } from "../svelte-build.ts";
import { svelteCompiler } from "../svelte-compiler.ts";
import type { ResolvedSvelteOptions } from "./options.ts";
import { stripTypeScriptFast } from "./oxc.ts";
import { LITE_REACT_NATIVE } from "./resolve.ts";
import { rewriteLucideBarrelImports, tryRasterizeIconComponent } from "./svg-raster.ts";

const SVELTE_OR_SPECIAL_ID_RE =
  /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;

function sha256Short(...parts: string[]): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}

let cachedSvelteFingerprint: string | undefined;
export function svelteCompilerFingerprint(): string {
  if (cachedSvelteFingerprint !== undefined) return cachedSvelteFingerprint;
  const h = createHash("sha256");
  const compiler = svelteCompiler() as { VERSION?: string };
  h.update(`svelte:${compiler.VERSION ?? "unknown"}\0`);
  const pkgJsonPath = join(packageRoot, "package.json");
  if (existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version?: string };
    h.update(`expo-svelte:${pkg.version ?? "unknown"}\0`);
  }
  const watched = [
    "lower.ts",
    "lower-html.ts",
    "compile-options.ts",
    "css/scoped.ts",
    "css/convert.ts",
    "css/properties.ts",
    "css/table.ts",
    "css/values.ts",
  ];
  for (const rel of watched) {
    const full = join(sourceDirectory, rel);
    if (existsSync(full)) {
      const st = statSync(full);
      h.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
    }
  }
  cachedSvelteFingerprint = h.digest("hex").slice(0, 16);
  return cachedSvelteFingerprint;
}

type CachedTransform = { code: string; map: SourceMapInput | null; warnings?: string[] };

function readDiskCache(dir: string, key: string, reset: boolean): CachedTransform | undefined {
  if (reset) return undefined;
  const file = join(dir, `${key}.json`);
  if (!existsSync(file)) return undefined;
  try { return JSON.parse(readFileSync(file, "utf8")) as CachedTransform; }
  catch { return undefined; }
}

function writeDiskCache(dir: string, key: string, entry: CachedTransform): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${key}.json`), JSON.stringify(entry));
  } catch { /* ignore read-only or full cache dirs */ }
}

function composeMaps(maps: readonly (SourceMapInput | null | undefined)[]): SourceMapInput | null {
  const present = maps.filter((m): m is SourceMapInput => m != null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return remapping(present.slice().reverse(), () => null) as SourceMapInput;
}

export function createSvelteTransformPlugins(options: ResolvedSvelteOptions, native: ResolvedNativeOptions): Plugin[] {
  const svelteCacheDir = join(native.cacheDir, "svelte");
  let rendererChecked = false;

  // Cached global app CSS preamble (`options.css`) shared with component scoped `<style>` blocks.
  let cachedPrefixCss: string | undefined;
  let cachedPrefixMtime = -1;
  const readPrefixCss = (): string | undefined => {
    if (!options.css) return undefined;
    const entry = join(options.root, options.css);
    if (!existsSync(entry)) return undefined;
    try {
      const mtime = statSync(entry).mtimeMs;
      if (cachedPrefixCss !== undefined && mtime === cachedPrefixMtime) return cachedPrefixCss;
      cachedPrefixCss = readFileSync(entry, "utf8");
      cachedPrefixMtime = mtime;
      return cachedPrefixCss;
    } catch {
      return undefined;
    }
  };

  // Svelte 5 compilation (`.svelte`, `.svelte.ts`), `*.remote.ts` stubs, SvelteKit remote globals, and quick-crypto ESM cleanup.
  const sveltePlugin: Plugin = {
    name: "expo-svelte:transform-svelte",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: SVELTE_OR_SPECIAL_ID_RE, exclude: [/^\0/] },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        let code = rawCode;
        const maps: (SourceMapInput | null | undefined)[] = [];
        let changed = false;

        if (isRemoteModule(id)) {
          kitRoot(`${id} is a remote function module (\`*.remote.ts\`), which`);
          code = transformRemoteModule(code, id, options.root);
          return { code, map: null, moduleType: "js" as const };
        }

        const globals = kitGlobalsImport(id);
        if (globals) {
          code += globals;
          changed = true;
        }

        if (id.replaceAll("\\", "/").endsWith("react-native-quick-crypto/src/index.ts") && code.includes("module.exports")) {
          code = code.replace(/\/\/ Additional exports for CommonJS compatibility[\s\S]*$/m, "");
          changed = true;
        }

        if (id.endsWith(".svelte")) {
          if (!rendererChecked) {
            assertCustomRenderer("The Vite native transformer of expo-svelte");
            rendererChecked = true;
          }
          let svelteSource = code;
          let rasterized = false;
          if (options.rasterizeSvgPackages.length > 0 && matchesPackage(id, options.rasterizeSvgPackages)) {
            const hit = tryRasterizeIconComponent(code, id, {
              cacheDir: native.cacheDir,
              pixelSize: options.rasterizeIconSize,
              resetCache: native.resetCache,
            });
            if (hit) {
              svelteSource = hit.code;
              rasterized = true;
            }
          }
          const effectiveLowerPackages = options.rasterizeSvgPackages.length > 0
            ? [...options.lowerPackages, ...options.rasterizeSvgPackages]
            : options.lowerPackages;
          const useHtml = lowersHtml(id, effectiveLowerPackages);
          const prefixCss = !rasterized && svelteSource.includes("<style") ? readPrefixCss() : undefined;
          if (prefixCss !== undefined && options.css) this.addWatchFile(join(options.root, options.css));
          const svelteKey = sha256Short(
            "svelte-v1",
            svelteCompilerFingerprint(),
            native.dev ? "dev" : "prod",
            options.runes ? "r1" : "r0",
            options.async ? "a1" : "a0",
            useHtml ? "h1" : "h0",
            options.htmlImage ? "i1" : "i0",
            options.continuousCorners ? "c1" : "c0",
            rasterized ? "rast" : "norm",
            prefixCss ?? "",
            id,
            svelteSource,
          );
          const cached = readDiskCache(svelteCacheDir, svelteKey, native.resetCache);
          if (cached) {
            if (native.dev && cached.warnings) {
              for (const msg of cached.warnings) console.warn(msg);
            }
            return { code: cached.code, map: cached.map as never, moduleType: "js" as const };
          }
          const warnings: string[] = [];
          let original: Locate | undefined;
          let compiled;
          try {
            let lowered = svelteSource;
            if (!rasterized) {
              const lowering = lowerWithMap(svelteSource, {
                filename: id,
                html: useHtml,
                htmlImage: options.htmlImage,
                prefixCss,
                continuousCorners: options.continuousCorners,
                warn: (msg) => {
                  warnings.push(msg);
                  if (native.dev) console.warn(msg);
                },
              });
              lowered = lowering.code;
              original = lowering.original;
            }
            compiled = svelteCompiler().compile(lowered, componentOptions(id, options.runes, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, original);
          }
          if (compiled.css?.code.trim()) {
            const msg = `${id}: unhandled <style> block left over after lowering (dropped on native)`;
            warnings.push(msg);
            if (native.dev) console.warn(msg);
          }
          code = compiled.js.code;
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, svelteKey, {
            code,
            map: composedMap,
            ...(warnings.length > 0 ? { warnings } : {}),
          });
          return { code, map: composedMap as never, moduleType: "js" as const };
        }

        if (/\.svelte\.[jt]s$/.test(id)) {
          const modKey = sha256Short(
            "svelte-mod-v1",
            svelteCompilerFingerprint(),
            native.dev ? "dev" : "prod",
            options.async ? "a1" : "a0",
            id,
            code,
          );
          const cached = readDiskCache(svelteCacheDir, modKey, native.resetCache);
          if (cached) {
            return { code: cached.code, map: cached.map as never, moduleType: "js" as const };
          }
          let typeMap: TraceMap | undefined;
          if (id.endsWith(".ts")) {
            const stripped = stripTypeScriptFast(id, code, options.root);
            code = stripped.code;
            if (stripped.map) {
              maps.push(stripped.map);
              typeMap = new TraceMap(stripped.map);
            }
          }
          let compiled;
          try {
            compiled = svelteCompiler().compileModule(code, moduleOptions(id, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, (line, column) => {
              if (!typeMap) return { line, column };
              const orig = originalPositionFor(typeMap, { line, column });
              return orig.line === null || orig.column === null ? undefined : { line: orig.line, column: orig.column };
            });
          }
          code = compiled.js.code;
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, modKey, { code, map: composedMap });
          return { code, map: composedMap as never, moduleType: "js" as const };
        }

        return changed ? { code, map: composeMaps(maps) as never } : null;
      },
    },
  };

  // The bundler replaces an import of `react-native` by the files it needs. These packages get the lite shim instead.
  const litePlugin: Plugin = {
    name: "expo-svelte:react-native-lite",
    transform: {
      filter: { id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/] }, code: { include: /['"]react-native['"]/ } },
      handler(rawCode, rawId) {
        if (!isLiteOrigin(rawId.split("?")[0])) return null;
        const code = rawCode.replace(/(\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)(['"])react-native\2/g, `$1"${LITE_REACT_NATIVE}"`);
        return code === rawCode ? null : { code, map: null };
      },
    },
  };

  // Compile-time `@lucide/svelte` named barrel import tree-shaker: rewrites `import { Check } from "@lucide/svelte"`
  // into direct subpath imports `@lucide/svelte/icons/check` whenever `@lucide/svelte` is in `rasterizeSvgPackages` or `lowerPackages`.
  const rewriteLucideEnabled =
    options.rasterizeSvgPackages.includes("@lucide/svelte") || options.lowerPackages.includes("@lucide/svelte");
  const lucideBarrelPlugin: Plugin | null = rewriteLucideEnabled
    ? {
        name: "expo-svelte:transform-lucide-imports",
        transform: {
          filter: {
            id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]@lucide[\\/]svelte[\\/]/] },
            code: { include: /@lucide\/svelte/ },
          },
          handler(rawCode, rawId) {
            const id = rawId.split("?")[0];
            const rewritten = rewriteLucideBarrelImports(rawCode, id, options.root);
            if (rewritten === null) return null;
            return { code: rewritten, map: null };
          },
        },
      }
    : null;

  return [sveltePlugin, ...(native.treeShakeReactNativeImports ? [litePlugin] : []), ...(lucideBarrelPlugin ? [lucideBarrelPlugin] : [])];
}

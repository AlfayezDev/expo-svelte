/**
 * Vite 8 / Rolldown transform pipeline for `expo-svelte` native environments.
 *
 * Splits transforms into 4 focused plugins with native Rust `filter` hooks so ~80%+ of plain JS/TS modules
 * never cross the Rust↔JS bridge. Babel is invoked ONLY for:
 *   1. Flow-typed React Native internals (disk-cached by content hash),
 *   2. Files matching `vendor/react-native-worklets/plugin` auto-workletizer triggers (disk-cached), and
 *   3. Files containing ES2018 async generators (`async function*` / `for await`), which `hermesc` rejects.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { transformSync as babelTransformSync } from "@babel/core";
import { parse as babelParse } from "@babel/parser";
import { isBlockStatement, isCallExpression, isFunction, isIdentifier, isMemberExpression, traverseFast } from "@babel/types";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { transformSync as esbuildTransformSync } from "esbuild";
import type { Plugin } from "vite";
import { componentOptions, lowersHtml, moduleOptions } from "../compile-options.ts";
import { lowerWithMap } from "../lower.ts";
import { isRemoteModule, kitGlobalsImport, kitRoot, transformRemoteModule } from "../remote/transform.ts";
import { assertCustomRenderer } from "../svelte-build.ts";
import { svelteCompiler } from "../svelte-compiler.ts";
import { vendoredRoot } from "../vendored.ts";
import type { ResolvedNativeOptions } from "./options.ts";

const require = createRequire(import.meta.url);

/**
 * Exhaustive pre-filter matching every directive, hook, builder method, config property, and bundle-mode flag
 * handled by `vendor/react-native-worklets/plugin/index.js`.
 */
export const WORKLET_TRIGGER_RE =
  /['"]worklet['"]|\b(?:useFrameCallback|useAnimatedStyle|useAnimatedProps|createAnimatedPropAdapter|useDerivedValue|useAnimatedScrollHandler|useAnimatedReaction|withTiming|withSpring|withDecay|withRepeat|runOnUI|executeOnUIRuntimeSync|scheduleOnUI|runOnUISync|runOnUIAsync|runOnRuntime|runOnRuntimeSync|runOnRuntimeAsync|scheduleOnRuntime|runOnRuntimeSyncWithId|runOnRuntimeAsyncWithId|scheduleOnRuntimeWithId|createWorkletRuntime|createShareable|registerCustomSerializable|useHandler|useTapGesture|usePanGesture|usePinchGesture|useRotationGesture|useFlingGesture|useLongPressGesture|useNativeGesture|useManualGesture|useHoverGesture|Gesture|withCallback|progressAnimation|_WORKLETS_BUNDLE_MODE_ENABLED|__workletClass)\b|\.custom\s*\(/;

const FLOW_CODE_RE = /@flow\b|\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bcomponent\s+[A-Z]\w*\s*\(/;
const ASYNC_GENERATOR_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$\[]/;
const SVELTE_OR_SPECIAL_ID_RE =
  /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;

/** Detects Flow-typed React Native JS files that Oxc/Rolldown cannot parse directly. */
export function isFlowFile(id: string, code: string): boolean {
  const normalized = id.replaceAll("\\", "/");
  if (normalized.endsWith(".ts") || normalized.endsWith(".tsx") || normalized.endsWith(".svelte") || normalized.endsWith(".json")) {
    return false;
  }
  if (!/\.[cm]?jsx?$/.test(normalized)) return false;
  if (/@flow\b/.test(code.slice(0, 2048))) return true;
  if (normalized.includes("/node_modules/react-native/") || normalized.includes("/node_modules/@react-native/")) {
    return /\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bcomponent\s+[A-Z]\w*\s*\(/.test(code);
  }
  return false;
}

export function needsWorkletsTransform(code: string): boolean {
  return WORKLET_TRIGGER_RE.test(code);
}

let cachedWorkletsPluginPath: string | undefined;
let cachedWorkletsPluginHash: string | undefined;
function workletsPluginInfo(): { path: string; hash: string } {
  if (!cachedWorkletsPluginPath || !cachedWorkletsPluginHash) {
    cachedWorkletsPluginPath = join(vendoredRoot("react-native-worklets"), "plugin/index.js");
    cachedWorkletsPluginHash = createHash("sha256").update(readFileSync(cachedWorkletsPluginPath)).digest("hex").slice(0, 16);
  }
  return { path: cachedWorkletsPluginPath, hash: cachedWorkletsPluginHash };
}

function resolveFlowPlugins(projectRoot: string): unknown[] {
  const req = createRequire(join(projectRoot, "package.json"));
  const tryResolve = (name: string): string | undefined => {
    try { return req.resolve(name); }
    catch {
      try { return require.resolve(name); }
      catch { return undefined; }
    }
  };
  const plugins: unknown[] = [];
  const flowParser = tryResolve("flow-parser/babel-plugin");
  if (flowParser) {
    plugins.push([flowParser, { parseLangTypes: "flow", reactRuntimeTarget: "19" }]);
  } else {
    const hermesSyntax = tryResolve("babel-plugin-syntax-hermes-parser");
    if (hermesSyntax) plugins.push(hermesSyntax);
  }
  const flowEnums = tryResolve("babel-plugin-transform-flow-enums");
  if (flowEnums) plugins.push(flowEnums);
  plugins.push(tryResolve("@babel/plugin-transform-flow-strip-types") ?? require.resolve("@babel/plugin-transform-flow-strip-types"));
  return plugins;
}

function sha256Short(...parts: string[]): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}

type CachedTransform = { code: string; map: SourceMapInput | null };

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
  } catch { /* disk cache is best-effort */ }
}

function composeMaps(maps: readonly (SourceMapInput | null | undefined)[]): SourceMapInput | null {
  const present = maps.filter((m): m is SourceMapInput => m != null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!;
  return remapping(present.slice().reverse(), () => null) as SourceMapInput;
}

function assertWorkletsReadNoState(filename: string, code: string, runes: boolean): void {
  if (!/["']worklet["']/.test(code)) return;
  const state = new Set<string>();
  let reached = false;
  traverseFast(babelParse(code, { sourceType: "module" }), (node) => {
    if (!isFunction(node) || !isBlockStatement(node.body) || !node.body.directives.some((d) => d.value.value === "worklet")) return;
    traverseFast(node.body, (inner) => {
      if (isMemberExpression(inner) && isIdentifier(inner.object, { name: "$" })) reached = true;
      if (isCallExpression(inner) && isMemberExpression(inner.callee) && isIdentifier(inner.callee.object, { name: "$" }) && isIdentifier(inner.arguments[0])) {
        state.add(inner.arguments[0].name);
      }
    });
  });
  if (!reached) return;
  const names = [...state].map((name) => `\`${name}\``).join(", ");
  const what = names ? `${names}, which Svelte compiled into reactive state` : "reactive state (Svelte's runtime, `$`)";
  throw new Error(
    `${filename}: a worklet reads ${what}. A worklet runs on the UI runtime, which has no Svelte, so it cannot read state; on the device it would throw "Tried to synchronously call a Remote Function" when the screen mounts. ${
      runes
        ? "State in runes mode is `$state`, `$derived` and props: copy the value into a shared value (`createSharedValue`) on the JavaScript side and read that in the worklet."
        : "Put the component in runes mode with `<svelte:options runes />`: there a `const` shared value stays a plain constant."
    }`,
  );
}

type SvelteDiagnostic = Error & { code?: string; start?: { line: number; column: number } };
type Locate = (line: number, column: number) => { line: number; column: number } | undefined;

function frameOf(source: string, line: number, column: number): string {
  const lines = source.split("\n").map((text) => text.replace(/\r$/, ""));
  const last = Math.min(lines.length, line + 2);
  const width = String(last).length;
  const frame: string[] = [];
  for (let at = Math.max(1, line - 2); at <= last; at++) {
    const text = lines[at - 1] ?? "";
    frame.push(`${at === line ? ">" : " "} ${String(at).padStart(width)} | ${text}`);
    if (at === line) frame.push(`  ${" ".repeat(width)} | ${text.slice(0, column).replace(/[^\t]/g, " ")}^`);
  }
  return frame.join("\n");
}

function formatSvelteError(error: unknown, filename: string, source: string, locate: Locate): unknown {
  if (!(error instanceof Error) || error.name !== "CompileError") return error;
  const { start, code } = error as SvelteDiagnostic;
  const at = start ? locate(start.line, start.column) : undefined;
  const header = at ? `${filename}:${at.line}:${at.column + 1}: ${error.message}` : `${filename}: ${error.message}`;
  const fullMessage = at ? `${header}\n${frameOf(source, at.line, at.column)}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...(code === undefined ? {} : { code }),
    ...(at ? { loc: { file: filename, line: at.line, column: at.column }, frame: frameOf(source, at.line, at.column) } : {}),
  });
}

export type TransformStats = {
  flowFiles: number;
  flowCacheHits: number;
  svelteFiles: number;
  workletFiles: number;
  workletCacheHits: number;
  asyncGenFiles: number;
};

export function createNativeTransformPlugins(options: ResolvedNativeOptions): { plugins: Plugin[]; stats: TransformStats } {
  const flowCacheDir = join(options.cacheDir, "flow");
  const workletsCacheDir = join(options.cacheDir, "worklets");
  const asyncGenCacheDir = join(options.cacheDir, "async-gen");
  const stats: TransformStats = { flowFiles: 0, flowCacheHits: 0, svelteFiles: 0, workletFiles: 0, workletCacheHits: 0, asyncGenFiles: 0 };
  let rendererChecked = false;
  // Track `.svelte` / `.svelte.ts` / already-stripped TS files so downstream passes don't re-strip TS.
  const strippedIds = new Set<string>();

  const flowPlugins = resolveFlowPlugins(options.root);
  const asyncGenPlugin = (() => {
    const req = createRequire(join(options.root, "package.json"));
    try { return req.resolve("@babel/plugin-transform-async-generator-functions"); }
    catch { return require.resolve("@babel/plugin-transform-async-generator-functions"); }
  })();

  const stripTsIfNeeded = (id: string, code: string): { code: string; map?: string } => {
    if (!/\.tsx?$/.test(id) || strippedIds.has(id)) return { code };
    const stripped = esbuildTransformSync(code, {
      loader: id.endsWith(".tsx") ? "tsx" : "ts",
      jsx: "preserve",
      target: "es2022",
      sourcemap: "external",
      sourcefile: id,
    });
    strippedIds.add(id);
    return { code: stripped.code, map: stripped.map };
  };

  // 1. Selective Flow stripping for `node_modules/react-native` & `@react-native/*`.
  const flowPlugin: Plugin = {
    name: "expo-svelte:transform-flow",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?jsx?$/, exclude: [/^\0/, /\.svelte/] },
        code: { include: FLOW_CODE_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        if (!isFlowFile(id, rawCode)) return null;
        stats.flowFiles++;
        const key = sha256Short("flow-v3", id, rawCode);
        const hit = readDiskCache(flowCacheDir, key, options.resetCache);
        if (hit) {
          stats.flowCacheHits++;
          return { code: hit.code, map: hit.map as never, moduleType: "jsx" as const };
        }
        const result = babelTransformSync(rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          plugins: flowPlugins as never,
        });
        if (!result?.code) throw new Error(`expo-svelte: Flow stripping returned empty output for ${id}`);
        const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
        writeDiskCache(flowCacheDir, key, entry);
        return { code: entry.code, map: entry.map as never, moduleType: "jsx" as const };
      },
    },
  };

  // 2. Svelte 5 compilation (`.svelte`, `.svelte.ts`), `*.remote.ts` stubs, SvelteKit remote globals, and quick-crypto ESM cleanup.
  const sveltePlugin: Plugin = {
    name: "expo-svelte:transform-svelte",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: SVELTE_OR_SPECIAL_ID_RE, exclude: [/^\0/] },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        let code = rawCode;
        const maps: (SourceMapInput | null | undefined)[] = [];
        let changed = false;

        if (isRemoteModule(id)) {
          kitRoot(`${id} is a remote function module (\`*.remote.ts\`), which`);
          code = transformRemoteModule(code, id, options.root);
          strippedIds.add(id);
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
          stats.svelteFiles++;
          const lowering = lowerWithMap(code, { filename: id, html: lowersHtml(id) });
          let compiled;
          try {
            compiled = svelteCompiler().compile(lowering.code, {
              ...componentOptions(id),
              dev: options.dev,
              runes: id.includes("/node_modules/") ? undefined : options.runes,
              ...(options.async ? { experimental: { async: true } } : {}),
            });
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, lowering.original);
          }
          if (compiled.css?.code.trim()) {
            throw new Error(`${id}: use native style props; browser CSS is not supported`);
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, compiled.metadata.runes);
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          strippedIds.add(id);
          return { code, map: composeMaps(maps) as never, moduleType: "js" as const };
        }

        if (/\.svelte\.[jt]s$/.test(id)) {
          stats.svelteFiles++;
          let typeMap: TraceMap | undefined;
          if (id.endsWith(".ts")) {
            const stripped = esbuildTransformSync(code, {
              loader: "ts",
              jsx: "preserve",
              target: "es2022",
              sourcemap: "external",
              sourcefile: id,
            });
            code = stripped.code;
            maps.push(stripped.map);
            typeMap = new TraceMap(stripped.map);
          }
          let compiled;
          try {
            compiled = svelteCompiler().compileModule(code, {
              ...moduleOptions(id),
              dev: options.dev,
              ...(options.async ? { experimental: { async: true } } : {}),
            });
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, (line, column) => {
              if (!typeMap) return { line, column };
              const orig = originalPositionFor(typeMap, { line, column });
              return orig.line === null || orig.column === null ? undefined : { line: orig.line, column: orig.column };
            });
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, true);
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          strippedIds.add(id);
          return { code, map: composeMaps(maps) as never, moduleType: "js" as const };
        }

        return changed ? { code, map: composeMaps(maps) as never } : null;
      },
    },
  };

  // 3. Selective Reanimated / Worklets Babel pass (runs ONLY on the ~3-5% of modules matching `WORKLET_TRIGGER_RE`).
  const workletsPlugin: Plugin = {
    name: "expo-svelte:transform-worklets",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: WORKLET_TRIGGER_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        stats.workletFiles++;
        const maps: (SourceMapInput | null | undefined)[] = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;

        const wp = workletsPluginInfo();
        const key = sha256Short("worklets-v1", wp.hash, options.dev ? "dev" : "prod", id, code);
        const hit = readDiskCache(workletsCacheDir, key, options.resetCache);
        if (hit) {
          stats.workletCacheHits++;
          maps.push(hit.map);
          return { code: hit.code, map: composeMaps(maps) as never };
        }
        const prevNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = options.dev ? "development" : "production";
        try {
          const result = babelTransformSync(code, {
            filename: id,
            babelrc: false,
            configFile: false,
            sourceMaps: true,
            parserOpts: { plugins: ["jsx", "typescript"] },
            plugins: [[wp.path, { disableInlineStylesWarning: true }]],
          });
          if (!result?.code) throw new Error(`expo-svelte: Worklets Babel transform returned empty output for ${id}`);
          const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
          writeDiskCache(workletsCacheDir, key, entry);
          maps.push(entry.map);
          return { code: entry.code, map: composeMaps(maps) as never };
        } finally {
          if (prevNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
          else process.env.NODE_ENV = prevNodeEnv;
        }
      },
    },
  };

  // 4. Selective ES2018 async-generator lowering (`async function*` / `for await`), which `hermesc` does not yet support.
  const asyncGenLoweringPlugin: Plugin = {
    name: "expo-svelte:transform-async-gen",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: ASYNC_GENERATOR_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        stats.asyncGenFiles++;
        const maps: (SourceMapInput | null | undefined)[] = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;

        const key = sha256Short("async-gen-v1", id, code);
        const hit = readDiskCache(asyncGenCacheDir, key, options.resetCache);
        if (hit) {
          maps.push(hit.map);
          return { code: hit.code, map: composeMaps(maps) as never };
        }
        const result = babelTransformSync(code, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          parserOpts: { plugins: ["jsx", "typescript"] },
          plugins: [asyncGenPlugin],
        });
        if (!result?.code) throw new Error(`expo-svelte: async generator lowering returned empty output for ${id}`);
        const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
        writeDiskCache(asyncGenCacheDir, key, entry);
        maps.push(entry.map);
        return { code: entry.code, map: composeMaps(maps) as never };
      },
    },
  };

  return { plugins: [flowPlugin, sveltePlugin, workletsPlugin, asyncGenLoweringPlugin], stats };
}

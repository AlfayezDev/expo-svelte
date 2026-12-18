/**
 * Vite 8 / Rolldown transform pipeline for `expo-svelte` native environments.
 *
 * Uses Rolldown's native `filter` hooks so plain JS/TS modules stay on the Rust side.
 * Babel runs only for:
 *   - React Native Fabric `codegenNativeComponent` specs (disk-cached),
 *   - Flow-typed React Native internals (disk-cached),
 *   - Modules matching `vendor/react-native-worklets/plugin` triggers (disk-cached), and
 *   - Modules needing Hermes compatibility transforms (async generators or loop block-scoping, disk-cached).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { TransformOptions as BabelTransformOptions, BabelFileResult } from "@babel/core";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import type { Plugin } from "vite";
import { componentOptions, lowersHtml, matchesPackage, moduleOptions } from "../compile-options.ts";
import { lowerWithMap } from "../lower.ts";
import { isLiteOrigin } from "../native-resolution.ts";
import { packageRoot, sourceDirectory } from "../package-root.ts";
import { isRemoteModule, kitGlobalsImport, kitRoot, transformRemoteModule } from "../remote/transform.ts";
import { assertCustomRenderer } from "../svelte-build.ts";
import { svelteCompiler } from "../svelte-compiler.ts";
import { vendoredRoot } from "../vendored.ts";
import type { ResolvedNativeOptions } from "./options.ts";
import {
  FUNCTION_NODES,
  lowerAsyncGeneratorsOxc,
  needsLoopBlockScoping,
  parseAstSync,
  stripTypeScriptFast,
  walkAst,
  type AstNode,
} from "./oxc.ts";
import { rewriteReactNativeImports } from "./rn-imports.ts";
import { rewriteLucideBarrelImports, tryRasterizeIconComponent } from "./svg-raster.ts";

export { needsLoopBlockScoping };

const require = createRequire(import.meta.url);

/**
 * Exhaustive pre-filter matching every directive, hook, builder method, config property, and bundle-mode flag
 * handled by `vendor/react-native-worklets/plugin/index.js`.
 */
export const WORKLET_TRIGGER_RE =
  /['"]worklet['"]|\b(?:useFrameCallback|useAnimatedStyle|useAnimatedProps|createAnimatedPropAdapter|useDerivedValue|useAnimatedScrollHandler|useAnimatedReaction|withTiming|withSpring|withDecay|withRepeat|runOnUI|executeOnUIRuntimeSync|scheduleOnUI|runOnUISync|runOnUIAsync|runOnRuntime|runOnRuntimeSync|runOnRuntimeAsync|scheduleOnRuntime|runOnRuntimeSyncWithId|runOnRuntimeAsyncWithId|scheduleOnRuntimeWithId|createWorkletRuntime|createShareable|registerCustomSerializable|useHandler|useTapGesture|usePanGesture|usePinchGesture|useRotationGesture|useFlingGesture|useLongPressGesture|useNativeGesture|useManualGesture|useHoverGesture|Gesture|withCallback|progressAnimation|_WORKLETS_BUNDLE_MODE_ENABLED|__workletClass)\b|\.custom\s*\(/;

const FLOW_CODE_RE =
  /@flow\b|\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bexport\s+(?:interface|enum)\s+[A-Z]\w*\b|\bcomponent\s+[A-Z]\w*\s*\(/;
const FLOW_LINE_DECL_RE =
  /^[ \t]*(?:(?:import|export)\s+type\b|(?:export\s+)?opaque\s+type\b|export\s+(?:interface|enum)\s+[A-Z]\w*\b|(?:export\s+(?:default\s+)?)?component\s+[A-Z]\w*\s*\()/m;
const CODEGEN_CALL_RE = /\bcodegenNativeComponent\s*(?:<[\s\S]{0,120}?>)?\s*\(/;
const ASYNC_GENERATOR_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]/;
const HERMES_COMPAT_PREFILTER_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]|\b(?:for|while|do)\b/;
const SVELTE_OR_SPECIAL_ID_RE =
  /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;

/** Detects Flow-typed JS files (with or without `@flow` pragma) that Oxc/Rolldown cannot parse directly. */
export function isFlowFile(id: string, code: string): boolean {
  const normalized = id.replaceAll("\\", "/");
  if (!/\.[cm]?jsx?$/.test(normalized)) return false;
  if (/@flow\b/.test(code.slice(0, 2048))) return true;
  if (normalized.includes("/node_modules/react-native/") || normalized.includes("/node_modules/@react-native/")) {
    return /\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bcomponent\s+[A-Z]\w*\s*\(/.test(code);
  }
  // Third-party RN/Expo npm packages occasionally omit `@flow` in `.js` files that still contain Flow-only declarations.
  return FLOW_LINE_DECL_RE.test(code);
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

function createBabelPluginResolver(projectRoot: string): (name: string) => string | undefined {
  const req = createRequire(join(projectRoot, "package.json"));
  return (name: string): string | undefined => {
    try { return req.resolve(name); }
    catch {
      try { return require.resolve(name); }
      catch { return undefined; }
    }
  };
}

function resolveFlowPlugins(tryResolve: (name: string) => string | undefined): unknown[] {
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

type BabelTransformSyncFn = (code: string, opts?: BabelTransformOptions) => BabelFileResult | null;
const babelCache = new Map<string, BabelTransformSyncFn>();

function loadBabelTransformSync(projectRoot: string): BabelTransformSyncFn {
  const cached = babelCache.get(projectRoot);
  if (cached) return cached;
  const tryLoad = (anchor: string): BabelTransformSyncFn | undefined => {
    try {
      const mod = createRequire(anchor)("@babel/core") as { transformSync?: BabelTransformSyncFn };
      return mod.transformSync;
    } catch {
      return undefined;
    }
  };
  const fn = tryLoad(join(projectRoot, "package.json")) ?? tryLoad(import.meta.url);
  if (!fn) throw new Error("expo-svelte: `@babel/core` is required for Flow/Worklets/Hermes native transforms");
  babelCache.set(projectRoot, fn);
  return fn;
}

/**
 * Runs `@babel/core` `transformSync` while preserving `Error.prepareStackTrace`.
 * `@babel/core` mutates `Error.prepareStackTrace` globally (`stackTraceRewriter`), which breaks
 * `Error.captureStackTrace(nonError)` in Bun/JSC when Vite's `http-proxy-3` initializes later.
 */
function runBabelTransform(projectRoot: string, code: string, opts: BabelTransformOptions): BabelFileResult | null {
  const transformSync = loadBabelTransformSync(projectRoot);
  const errCtor = Error as ErrorConstructor & { prepareStackTrace?: unknown };
  const prevPrepare = errCtor.prepareStackTrace;
  try {
    return transformSync(code, opts);
  } finally {
    if (errCtor.prepareStackTrace !== prevPrepare) {
      if (prevPrepare === undefined) Reflect.deleteProperty(errCtor, "prepareStackTrace");
      else errCtor.prepareStackTrace = prevPrepare;
    }
  }
}

function sha256Short(...parts: string[]): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}

let cachedSvelteFingerprint: string | undefined;
function svelteCompilerFingerprint(): string {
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

function hasWorkletDirective(block: AstNode): boolean {
  // Babel AST stores directives in `block.directives`; ESTree / Oxc stores leading `ExpressionStatement.directive`.
  if (Array.isArray(block.directives)) {
    for (const d of block.directives as AstNode[]) {
      const val = d?.value as AstNode | undefined;
      if (val && val.value === "worklet") return true;
    }
  }
  if (Array.isArray(block.body)) {
    for (const stmt of block.body as AstNode[]) {
      if (stmt?.type !== "ExpressionStatement") break;
      if (stmt.directive === "worklet") return true;
      const expr = stmt.expression as AstNode | undefined;
      if (expr && (expr.type === "Literal" || expr.type === "StringLiteral") && expr.value === "worklet") return true;
      if (!stmt.directive) break;
    }
  }
  return false;
}

function assertWorkletsReadNoState(filename: string, code: string, runes: boolean, rawSource = "", appRunes = true): void {
  if (!/["']worklet["']/.test(code)) return;
  const parsed = parseAstSync(code, filename.endsWith(".svelte") ? `${filename}.js` : filename, {
    lang: "js",
    sourceType: "module",
  });
  if (!parsed) return;
  const state = new Set<string>();
  let reached = false;
  walkAst(parsed.program, (node) => {
    if (!FUNCTION_NODES.has(node.type)) return;
    const body = node.body as AstNode | undefined;
    if (!body || body.type !== "BlockStatement" || !hasWorkletDirective(body)) return;
    walkAst(body, (inner) => {
      if (inner.type === "MemberExpression") {
        const obj = inner.object as AstNode | undefined;
        if (obj && obj.type === "Identifier" && obj.name === "$") reached = true;
      }
      if (inner.type === "CallExpression") {
        const callee = inner.callee as AstNode | undefined;
        const calleeObj = callee?.type === "MemberExpression" ? (callee.object as AstNode | undefined) : undefined;
        const firstArg = Array.isArray(inner.arguments) ? (inner.arguments[0] as AstNode | undefined) : undefined;
        if (calleeObj && calleeObj.type === "Identifier" && calleeObj.name === "$" && firstArg && firstArg.type === "Identifier" && typeof firstArg.name === "string") {
          state.add(firstArg.name);
        }
      }
    });
  });
  if (!reached) return;
  const names = [...state].map((name) => `\`${name}\``).join(", ");
  const what = names ? `${names}, which Svelte compiled into reactive state` : "reactive state (Svelte's runtime, `$`)";
  const advice = runes
    ? "State in runes mode is `$state`, `$derived` and props: copy the value into a shared value (`createSharedValue`) on the JavaScript side and read that in the worklet."
    : /runes\s*=\s*\{\s*false\s*\}/.test(rawSource)
      ? "This component opted out with `runes={false}`: remove it or use `<svelte:options runes />` so a `const` shared value stays a plain constant."
      : !appRunes
        ? "The app sets `runes: false`, so Svelte inferred legacy mode for this file: add `<svelte:options runes />` so a `const` shared value stays a plain constant."
        : "Put the component in runes mode with `<svelte:options runes />`: there a `const` shared value stays a plain constant.";
  throw new Error(
    `${filename}: a worklet reads ${what}. A worklet runs on the UI runtime, which has no Svelte, so it cannot read state; on the device it would throw "Tried to synchronously call a Remote Function" when the screen mounts. ${advice}`,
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
  const frame = at ? frameOf(source, at.line, at.column) : undefined;
  const fullMessage = frame ? `${header}\n${frame}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...(code === undefined ? {} : { code }),
    ...(at ? { loc: { file: filename, line: at.line, column: at.column }, frame } : {}),
  });
}

export type TransformStats = {
  flowFiles: number;
  flowCacheHits: number;
  svelteFiles: number;
  rnImportRewrites: number;
  lucideImportRewrites: number;
  rasterizedIcons: number;
  rasterizedIconCacheHits: number;
  workletFiles: number;
  workletCacheHits: number;
  asyncGenFiles: number;
  blockScopingFiles: number;
  blockScopingCacheHits: number;
};

export function createNativeTransformPlugins(options: ResolvedNativeOptions): { plugins: Plugin[]; stats: TransformStats } {
  const flowCacheDir = join(options.cacheDir, "flow");
  const codegenCacheDir = join(options.cacheDir, "codegen");
  const svelteCacheDir = join(options.cacheDir, "svelte");
  const workletsCacheDir = join(options.cacheDir, "worklets");
  const hermesCompatCacheDir = join(options.cacheDir, "hermes-compat");
  const stats: TransformStats = {
    flowFiles: 0,
    flowCacheHits: 0,
    svelteFiles: 0,
    rnImportRewrites: 0,
    lucideImportRewrites: 0,
    rasterizedIcons: 0,
    rasterizedIconCacheHits: 0,
    workletFiles: 0,
    workletCacheHits: 0,
    asyncGenFiles: 0,
    blockScopingFiles: 0,
    blockScopingCacheHits: 0,
  };
  let rendererChecked = false;
  // Record the exact JS output emitted by upstream passes per module id so downstream passes skip re-stripping TS
  // within the same transform chain, while fresh HMR edits with new raw TS source still strip cleanly.
  const strippedOutputById = new Map<string, string>();
  const isAlreadyStripped = (id: string, code: string): boolean => strippedOutputById.get(id) === code;
  const markStripped = (id: string, code: string): void => { strippedOutputById.set(id, code); };

  const tryResolveBabelPlugin = createBabelPluginResolver(options.root);
  const flowPlugins = resolveFlowPlugins(tryResolveBabelPlugin);
  const resolveBabelPlugin = (name: string): string => {
    const found = tryResolveBabelPlugin(name);
    if (!found) throw new Error(`expo-svelte: required Babel plugin ${name} not found`);
    return found;
  };
  const asyncGenPlugin = resolveBabelPlugin("@babel/plugin-transform-async-generator-functions");
  const blockScopingPlugin = resolveBabelPlugin("@babel/plugin-transform-block-scoping");
  const rnCodegenPlugin = tryResolveBabelPlugin("@react-native/babel-plugin-codegen");
  const tsBabelPlugin = tryResolveBabelPlugin("@babel/plugin-transform-typescript");

  const stripTsIfNeeded = (id: string, code: string): { code: string; map?: SourceMapInput } => {
    if (!/\.tsx?$/.test(id) || isAlreadyStripped(id, code)) return { code };
    const stripped = stripTypeScriptFast(id, code, options.root);
    markStripped(id, stripped.code);
    return stripped;
  };

  // Selective React Native Fabric ViewConfig codegen (`codegenNativeComponent(...)`), disk-cached.
  // Runs before Flow/TS stripping so `@react-native/babel-plugin-codegen` can read `NativeProps` types.
  const codegenPlugin: Plugin | null = rnCodegenPlugin
    ? {
        name: "expo-svelte:transform-codegen",
        enforce: "pre",
        transform: {
          filter: {
            id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/, /\.svelte/, /codegenNativeComponent\./] },
            code: { include: /\bcodegenNativeComponent\b/ },
          },
          handler(rawCode, rawId) {
            const id = rawId.split("?")[0];
            if (!CODEGEN_CALL_RE.test(rawCode)) return null;
            const isTs = /\.tsx?$/.test(id);
            const key = sha256Short("codegen-v1", id, rawCode);
            const hit = readDiskCache(codegenCacheDir, key, options.resetCache);
            if (hit) {
              markStripped(id, hit.code);
              return { code: hit.code, map: hit.map as never, moduleType: "jsx" as const };
            }
            const plugins: unknown[] = isTs
              ? [rnCodegenPlugin, ...(tsBabelPlugin ? [[tsBabelPlugin, { isTSX: id.endsWith(".tsx"), allowNamespaces: true }]] : [])]
              : [rnCodegenPlugin, ...flowPlugins];
            const result = runBabelTransform(options.root, rawCode, {
              filename: id,
              babelrc: false,
              configFile: false,
              sourceMaps: true,
              ...(isTs ? { parserOpts: { plugins: ["typescript", "jsx"] } } : {}),
              plugins: plugins as never,
            });
            if (result?.code == null) throw new Error(`expo-svelte: RN codegen returned null output for ${id}`);
            const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
            writeDiskCache(codegenCacheDir, key, entry);
            markStripped(id, entry.code);
            return { code: entry.code, map: entry.map as never, moduleType: "jsx" as const };
          },
        },
      }
    : null;

  // Selective Flow stripping for `node_modules/react-native` & `@react-native/*`.
  const flowPlugin: Plugin = {
    name: "expo-svelte:transform-flow",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?jsx?$/, exclude: [/^\0/, /\.svelte/] },
        code: { include: FLOW_CODE_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        if (!isFlowFile(id, rawCode)) return null;
        stats.flowFiles++;
        const key = sha256Short("flow-v3", id, rawCode);
        const hit = readDiskCache(flowCacheDir, key, options.resetCache);
        if (hit) {
          stats.flowCacheHits++;
          return { code: hit.code, map: hit.map as never, moduleType: "jsx" as const };
        }
        const result = runBabelTransform(options.root, rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          plugins: flowPlugins as never,
        });
        if (result?.code == null) throw new Error(`expo-svelte: Flow stripping returned null output for ${id}`);
        const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
        writeDiskCache(flowCacheDir, key, entry);
        return { code: entry.code, map: entry.map as never, moduleType: "jsx" as const };
      },
    },
  };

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
          markStripped(id, code);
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
          let svelteSource = code;
          let rasterized = false;
          if (options.rasterizeSvgPackages.length > 0 && matchesPackage(id, options.rasterizeSvgPackages)) {
            const hit = tryRasterizeIconComponent(code, id, {
              cacheDir: options.cacheDir,
              pixelSize: options.rasterizeIconSize,
              resetCache: options.resetCache,
            });
            if (hit) {
              svelteSource = hit.code;
              rasterized = true;
              stats.rasterizedIcons++;
              if (hit.cacheHit) stats.rasterizedIconCacheHits++;
            }
          }
          const effectiveLowerPackages = options.rasterizeSvgPackages.length > 0
            ? [...options.lowerPackages, ...options.rasterizeSvgPackages]
            : options.lowerPackages;
          const useHtml = lowersHtml(id, effectiveLowerPackages);
          const prefixCss = !rasterized && svelteSource.includes("<style") ? readPrefixCss() : undefined;
          const svelteKey = sha256Short(
            "svelte-v1",
            svelteCompilerFingerprint(),
            options.dev ? "dev" : "prod",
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
          const cached = readDiskCache(svelteCacheDir, svelteKey, options.resetCache);
          if (cached) {
            if (options.dev && cached.warnings) {
              for (const msg of cached.warnings) console.warn(msg);
            }
            markStripped(id, cached.code);
            return { code: cached.code, map: cached.map as never, moduleType: "js" as const };
          }
          const warnings: string[] = [];
          const lowering = rasterized
            ? { code: svelteSource, original: (line: number, column: number) => ({ line, column }) }
            : lowerWithMap(svelteSource, {
                filename: id,
                html: useHtml,
                htmlImage: options.htmlImage,
                prefixCss,
                continuousCorners: options.continuousCorners,
                warn: (msg) => {
                  warnings.push(msg);
                  if (options.dev) console.warn(msg);
                },
              });
          let compiled;
          try {
            compiled = svelteCompiler().compile(lowering.code, componentOptions(id, options.runes, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, lowering.original);
          }
          if (compiled.css?.code.trim()) {
            const msg = `${id}: unhandled <style> block left over after lowering (dropped on native)`;
            warnings.push(msg);
            if (options.dev) console.warn(msg);
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, compiled.metadata.runes, rawCode, options.runes);
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, svelteKey, {
            code,
            map: composedMap,
            ...(warnings.length > 0 ? { warnings } : {}),
          });
          markStripped(id, code);
          return { code, map: composedMap as never, moduleType: "js" as const };
        }

        if (/\.svelte\.[jt]s$/.test(id)) {
          stats.svelteFiles++;
          const modKey = sha256Short(
            "svelte-mod-v1",
            svelteCompilerFingerprint(),
            options.dev ? "dev" : "prod",
            options.async ? "a1" : "a0",
            id,
            code,
          );
          const cached = readDiskCache(svelteCacheDir, modKey, options.resetCache);
          if (cached) {
            markStripped(id, cached.code);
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
          assertWorkletsReadNoState(id, code, true);
          if (compiled.js.map) maps.push(compiled.js.map as unknown as SourceMapInput);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, modKey, { code, map: composedMap });
          markStripped(id, code);
          return { code, map: composedMap as never, moduleType: "js" as const };
        }

        return changed ? { code, map: composeMaps(maps) as never } : null;
      },
    },
  };

  // Compile-time `react-native` named-import tree-shaker: rewrites `import { Platform, View, ... } from "react-native"`
  // (and simple CJS destructuring) into direct RN subpath imports so third-party packages do not pull in the full barrel.
  const rnImportsPlugin: Plugin = {
    name: "expo-svelte:transform-rn-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]react-native[\\/]/] },
        code: { include: /['"]react-native['"]/ },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        const normalized = id.replaceAll("\\", "/");
        if (isLiteOrigin(id) || normalized.includes("/expo-svelte/src/fabric/")) return null;
        const rewritten = rewriteReactNativeImports(rawCode, id);
        if (rewritten === null) return null;
        stats.rnImportRewrites++;
        return { code: rewritten, map: null };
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
            stats.lucideImportRewrites++;
            return { code: rewritten, map: null };
          },
        },
      }
    : null;

  // Selective Reanimated / Worklets Babel pass (runs only on modules matching `WORKLET_TRIGGER_RE`).
  const workletsPlugin: Plugin = {
    name: "expo-svelte:transform-worklets",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: WORKLET_TRIGGER_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        stats.workletFiles++;
        const wp = workletsPluginInfo();
        const alreadyStripped = isAlreadyStripped(id, rawCode) ? "1" : "0";
        const key = sha256Short("worklets-v2", wp.hash, options.dev ? "dev" : "prod", alreadyStripped, id, rawCode);
        const hit = readDiskCache(workletsCacheDir, key, options.resetCache);
        if (hit) {
          stats.workletCacheHits++;
          markStripped(id, hit.code);
          return { code: hit.code, map: hit.map as never };
        }

        const maps: (SourceMapInput | null | undefined)[] = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;

        const prevNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = options.dev ? "development" : "production";
        try {
          const result = runBabelTransform(options.root, code, {
            filename: id,
            babelrc: false,
            configFile: false,
            sourceMaps: true,
            parserOpts: { plugins: ["jsx", "typescript"] },
            plugins: [[wp.path, { disableInlineStylesWarning: true }]],
          });
          if (result?.code == null) throw new Error(`expo-svelte: Worklets Babel transform returned null output for ${id}`);
          maps.push((result.map as SourceMapInput | null) ?? null);
          const composed = composeMaps(maps);
          const entry: CachedTransform = { code: result.code, map: composed };
          writeDiskCache(workletsCacheDir, key, entry);
          markStripped(id, entry.code);
          return { code: entry.code, map: entry.map as never };
        } finally {
          if (prevNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
          else process.env.NODE_ENV = prevNodeEnv;
        }
      },
    },
  };

  // Selective Hermes compatibility pass:
  // - ES2018 async generators (`async function*` / `for await`), which `hermesc` rejects.
  // - Loop block-scoping (`@babel/plugin-transform-block-scoping`) when a file has loops + `let`/`const` + closures,
  //   since Hermes without `-Xes6-block-scoping` shares one slot across loop iterations.
  const hermesCompatPlugin: Plugin = {
    name: "expo-svelte:transform-hermes-compat",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: HERMES_COMPAT_PREFILTER_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        const doAsyncGen = ASYNC_GENERATOR_RE.test(rawCode);
        const doBlockScoping = needsLoopBlockScoping(rawCode, id, options.root);
        if (!doAsyncGen && !doBlockScoping) return null;

        const alreadyStripped = isAlreadyStripped(id, rawCode) ? "1" : "0";
        const mode = `${doAsyncGen ? "ag" : ""}${doBlockScoping ? "bs" : ""}`;
        const key = sha256Short("hermes-compat-v2", mode, alreadyStripped, id, rawCode);
        const hit = readDiskCache(hermesCompatCacheDir, key, options.resetCache);
        if (hit) {
          if (doAsyncGen) stats.asyncGenFiles++;
          if (doBlockScoping) {
            stats.blockScopingFiles++;
            stats.blockScopingCacheHits++;
          }
          markStripped(id, hit.code);
          return { code: hit.code, map: hit.map as never };
        }

        // Fast single-pass Rust Oxc path for files that only need ES2018 async-generator lowering (zero Babel / esbuild).
        if (doAsyncGen && !doBlockScoping) {
          const oxcOut = lowerAsyncGeneratorsOxc(id, rawCode, options.root);
          if (oxcOut) {
            stats.asyncGenFiles++;
            markStripped(id, oxcOut.code);
            const entry: CachedTransform = { code: oxcOut.code, map: oxcOut.map };
            writeDiskCache(hermesCompatCacheDir, key, entry);
            return { code: entry.code, map: entry.map as never };
          }
        }

        const maps: (SourceMapInput | null | undefined)[] = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;
        if (!code.trim()) return { code, map: composeMaps(maps) as never };

        const runAsyncGen = ASYNC_GENERATOR_RE.test(code);
        const runBlockScoping = doBlockScoping && needsLoopBlockScoping(code, id, options.root);
        if (!runAsyncGen && !runBlockScoping) {
          return maps.length > 0 ? { code, map: composeMaps(maps) as never } : null;
        }
        if (runAsyncGen) stats.asyncGenFiles++;
        if (runBlockScoping) stats.blockScopingFiles++;

        const plugins: string[] = [];
        if (runAsyncGen) plugins.push(asyncGenPlugin);
        if (runBlockScoping) plugins.push(blockScopingPlugin);
        const result = runBabelTransform(options.root, code, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          parserOpts: { plugins: ["jsx", "typescript"] },
          plugins,
        });
        if (result?.code == null) throw new Error(`expo-svelte: Hermes compatibility transform returned null output for ${id}`);
        maps.push((result.map as SourceMapInput | null) ?? null);
        const composed = composeMaps(maps);
        const entry: CachedTransform = { code: result.code, map: composed };
        writeDiskCache(hermesCompatCacheDir, key, entry);
        markStripped(id, entry.code);
        return { code: entry.code, map: entry.map as never };
      },
    },
  };

  // Under slim Direct-only Android builds (`fabric: false`), skip the Reanimated/Worklets Babel pass completely.
  const enableWorklets = options.fabric !== false || options.platform !== "android";
  const plugins: Plugin[] = [
    ...(codegenPlugin ? [codegenPlugin] : []),
    flowPlugin,
    sveltePlugin,
    rnImportsPlugin,
    ...(lucideBarrelPlugin ? [lucideBarrelPlugin] : []),
    ...(enableWorklets ? [workletsPlugin] : []),
    hermesCompatPlugin,
  ];
  return { plugins, stats };
}

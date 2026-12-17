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
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { TransformOptions as BabelTransformOptions, BabelFileResult } from "@babel/core";
import { parse as babelParse } from "@babel/parser";
import { isBlockStatement, isCallExpression, isFunction, isIdentifier, isMemberExpression, traverseFast } from "@babel/types";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { transformSync as esbuildTransformSync } from "esbuild";
import type { Plugin } from "vite";
import { componentOptions, lowersHtml, matchesPackage, moduleOptions } from "../compile-options.ts";
import { lowerWithMap } from "../lower.ts";
import { isLiteOrigin } from "../native-resolution.ts";
import { isRemoteModule, kitGlobalsImport, kitRoot, transformRemoteModule } from "../remote/transform.ts";
import { assertCustomRenderer } from "../svelte-build.ts";
import { svelteCompiler } from "../svelte-compiler.ts";
import { vendoredRoot } from "../vendored.ts";
import type { ResolvedNativeOptions } from "./options.ts";
import { rewriteReactNativeImports } from "./rn-imports.ts";
import { rewriteLucideBarrelImports, tryRasterizeIconComponent } from "./svg-raster.ts";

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
const LOOP_KEYWORD_RE = /\b(?:for|while|do)\b/;
const LEXICAL_DECL_RE = /\b(?:let|const)\b/;
const CLOSURE_RE = /=>|\bfunction\b/;
const HERMES_COMPAT_PREFILTER_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]|\b(?:for|while|do)\b/;
const SVELTE_OR_SPECIAL_ID_RE =
  /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;

/**
 * Exact, conservative linear-scan detector for loop-scoped `let`/`const` captured by a closure inside that loop
 * (the exact case where Hermes without `-Xes6-block-scoping` shares one environment slot across iterations).
 *
 * Skips comments/strings and inspects each `for`/`while`/`do` loop's header + body: returns `true` ONLY when
 * a loop itself contains both a `let`/`const` declaration and a `=>` or `function` closure (~0.02 ms/file,
 * avoiding Babel on ~90% of plain modules that only have non-loop `const`/`=>`).
 */
export function needsLoopBlockScoping(code: string): boolean {
  if (!LOOP_KEYWORD_RE.test(code) || !LEXICAL_DECL_RE.test(code) || !CLOSURE_RE.test(code)) return false;
  const len = code.length;
  const isIdent = (c: number) =>
    (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
  const skipWsAndComments = (pos: number): number => {
    let p = pos;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 32 || c === 9 || c === 10 || c === 13) { p++; continue; }
      if (c === 47 && code.charCodeAt(p + 1) === 47) {
        p += 2;
        while (p < len && code.charCodeAt(p) !== 10) p++;
        continue;
      }
      if (c === 47 && code.charCodeAt(p + 1) === 42) {
        p += 2;
        while (p + 1 < len && !(code.charCodeAt(p) === 42 && code.charCodeAt(p + 1) === 47)) p++;
        p += 2;
        continue;
      }
      break;
    }
    return p;
  };
  const skipString = (pos: number): number => {
    const q = code.charCodeAt(pos);
    let p = pos + 1;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 92) { p += 2; continue; }
      if (c === q) return p + 1;
      p++;
    }
    return len;
  };
  const skipBalanced = (pos: number, open: number, close: number): number => {
    let p = pos + 1;
    let depth = 1;
    while (p < len && depth > 0) {
      const c = code.charCodeAt(p);
      if (c === 34 || c === 39 || c === 96) { p = skipString(p); continue; }
      if (c === 47 && (code.charCodeAt(p + 1) === 47 || code.charCodeAt(p + 1) === 42)) {
        p = skipWsAndComments(p);
        continue;
      }
      if (c === open) depth++;
      else if (c === close) depth--;
      p++;
    }
    return p;
  };
  const scanLoopEnd = (bodyStart: number): number => {
    const p = skipWsAndComments(bodyStart);
    if (p >= len) return len;
    if (code.charCodeAt(p) === 123 /* { */) return skipBalanced(p, 123, 125);
    // Single-statement loop body: scan to terminating `;` or newline at paren/brace depth 0.
    let q = p;
    let paren = 0;
    let brace = 0;
    while (q < len) {
      const c = code.charCodeAt(q);
      if (c === 34 || c === 39 || c === 96) { q = skipString(q); continue; }
      if (c === 47 && (code.charCodeAt(q + 1) === 47 || code.charCodeAt(q + 1) === 42)) {
        q = skipWsAndComments(q);
        continue;
      }
      if (c === 40) paren++;
      else if (c === 41 && paren > 0) paren--;
      else if (c === 123) brace++;
      else if (c === 125) {
        if (brace > 0) brace--;
        else return q;
      } else if (c === 59 /* ; */ && paren === 0 && brace === 0) {
        return q + 1;
      }
      q++;
    }
    return len;
  };

  let i = 0;
  while (i < len) {
    const c = code.charCodeAt(i);
    if (c === 34 || c === 39 || c === 96) { i = skipString(i); continue; }
    if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(i);
      continue;
    }
    const prev = i > 0 ? code.charCodeAt(i - 1) : 0;
    if (!isIdent(prev) && prev !== 46) {
      let kwLen = 0;
      let hasHeader = false;
      if (c === 102 /* f */ && code.startsWith("for", i) && !isIdent(code.charCodeAt(i + 3))) {
        kwLen = 3;
        hasHeader = true;
      } else if (c === 119 /* w */ && code.startsWith("while", i) && !isIdent(code.charCodeAt(i + 5))) {
        kwLen = 5;
        hasHeader = true;
      } else if (c === 100 /* d */ && code.startsWith("do", i) && !isIdent(code.charCodeAt(i + 2))) {
        kwLen = 2;
        hasHeader = false;
      }
      if (kwLen > 0) {
        let p = skipWsAndComments(i + kwLen);
        // Handle `for await (...)`
        if (kwLen === 3 && code.startsWith("await", p) && !isIdent(code.charCodeAt(p + 5))) {
          p = skipWsAndComments(p + 5);
        }
        let bodyStart = p;
        let headerSlice = "";
        if (hasHeader) {
          if (code.charCodeAt(p) !== 40 /* ( */) { i += kwLen; continue; }
          const headerEnd = skipBalanced(p, 40, 41);
          headerSlice = code.slice(p, headerEnd);
          bodyStart = headerEnd;
        }
        const bodyEnd = scanLoopEnd(bodyStart);
        const bodySlice = code.slice(bodyStart, bodyEnd);
        if ((LEXICAL_DECL_RE.test(headerSlice) || LEXICAL_DECL_RE.test(bodySlice)) && CLOSURE_RE.test(bodySlice)) {
          return true;
        }
        i = i + kwLen;
        continue;
      }
    }
    i++;
  }
  return false;
}

/** Detects Flow-typed JS files (with or without `@flow` pragma) that Oxc/Rolldown cannot parse directly. */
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

function assertWorkletsReadNoState(filename: string, code: string, runes: boolean, rawSource = "", appRunes = true): void {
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
  // Track `.svelte` / `.svelte.ts` / already-stripped TS files so downstream passes don't re-strip TS.
  const strippedIds = new Set<string>();

  const flowPlugins = resolveFlowPlugins(options.root);
  const tryResolveBabelPlugin = (name: string): string | undefined => {
    const req = createRequire(join(options.root, "package.json"));
    try { return req.resolve(name); }
    catch {
      try { return require.resolve(name); }
      catch { return undefined; }
    }
  };
  const resolveBabelPlugin = (name: string): string => {
    const found = tryResolveBabelPlugin(name);
    if (!found) throw new Error(`expo-svelte: required Babel plugin ${name} not found`);
    return found;
  };
  const asyncGenPlugin = resolveBabelPlugin("@babel/plugin-transform-async-generator-functions");
  const blockScopingPlugin = resolveBabelPlugin("@babel/plugin-transform-block-scoping");
  const rnCodegenPlugin = tryResolveBabelPlugin("@react-native/babel-plugin-codegen");
  const tsBabelPlugin = tryResolveBabelPlugin("@babel/plugin-transform-typescript");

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

  // 0. Selective React Native Fabric ViewConfig codegen (`codegenNativeComponent(...)`), disk-cached.
  //    Must run BEFORE Flow/TS stripping so `@react-native/babel-plugin-codegen` can read `NativeProps` types.
  const codegenPlugin: Plugin = {
    name: "expo-svelte:transform-codegen",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/, /\.svelte/, /codegenNativeComponent\./] },
        code: { include: /\bcodegenNativeComponent\b/ },
      },
      handler(rawCode, rawId) {
        if (!rnCodegenPlugin) return null;
        const id = rawId.split("?")[0] ?? rawId;
        if (!CODEGEN_CALL_RE.test(rawCode)) return null;
        const isTs = /\.tsx?$/.test(id);
        const key = sha256Short("codegen-v1", id, rawCode);
        const hit = readDiskCache(codegenCacheDir, key, options.resetCache);
        if (hit) {
          strippedIds.add(id);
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
        strippedIds.add(id);
        return { code: entry.code, map: entry.map as never, moduleType: "jsx" as const };
      },
    },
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

  // Cached global app CSS preamble (`options.css`) shared with component scoped `<style>` blocks (`#163`).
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
          const lowering = rasterized
            ? { code: svelteSource, original: (line: number, column: number) => ({ line, column }) }
            : lowerWithMap(svelteSource, {
                filename: id,
                html: lowersHtml(id, effectiveLowerPackages),
                htmlImage: options.htmlImage,
                prefixCss: svelteSource.includes("<style") ? readPrefixCss() : undefined,
                continuousCorners: options.continuousCorners,
                warn: (msg) => { if (options.dev) console.warn(msg); },
              });
          let compiled;
          try {
            compiled = svelteCompiler().compile(lowering.code, componentOptions(id, options.runes, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, lowering.original);
          }
          if (compiled.css?.code.trim() && options.dev) {
            console.warn(`${id}: unhandled <style> block left over after lowering (dropped on native)`);
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, compiled.metadata.runes, rawCode, options.runes);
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
          strippedIds.add(id);
          return { code, map: composeMaps(maps) as never, moduleType: "js" as const };
        }

        return changed ? { code, map: composeMaps(maps) as never } : null;
      },
    },
  };

  // 2.5. Compile-time `react-native` named-import tree-shaker: rewrites `import { Platform, View, ... } from "react-native"`
  //      (and simple CJS destructuring) into direct RN subpath imports so third-party packages never drag in the full barrel.
  const rnImportsPlugin: Plugin = {
    name: "expo-svelte:transform-rn-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]react-native[\\/]/] },
        code: { include: /['"]react-native['"]/ },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        const normalized = id.replaceAll("\\", "/");
        if (isLiteOrigin(id) || normalized.includes("/expo-svelte/src/fabric/")) return null;
        const rewritten = rewriteReactNativeImports(rawCode, id);
        if (rewritten === null) return null;
        stats.rnImportRewrites++;
        return { code: rewritten, map: null };
      },
    },
  };

  // 2.6. Compile-time `@lucide/svelte` named barrel import tree-shaker: rewrites `import { Check } from "@lucide/svelte"`
  //      into direct subpath imports `@lucide/svelte/icons/check` whenever `@lucide/svelte` is in `rasterizeSvgPackages` or `lowerPackages`.
  const rewriteLucideEnabled =
    options.rasterizeSvgPackages.includes("@lucide/svelte") || options.lowerPackages.includes("@lucide/svelte");
  const lucideBarrelPlugin: Plugin = {
    name: "expo-svelte:transform-lucide-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]@lucide[\\/]svelte[\\/]/] },
        code: { include: /@lucide\/svelte/ },
      },
      handler(rawCode, rawId) {
        if (!rewriteLucideEnabled) return null;
        const id = rawId.split("?")[0] ?? rawId;
        const rewritten = rewriteLucideBarrelImports(rawCode, id, options.root);
        if (rewritten === null) return null;
        stats.lucideImportRewrites++;
        return { code: rewritten, map: null };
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
          const result = runBabelTransform(options.root, code, {
            filename: id,
            babelrc: false,
            configFile: false,
            sourceMaps: true,
            parserOpts: { plugins: ["jsx", "typescript"] },
            plugins: [[wp.path, { disableInlineStylesWarning: true }]],
          });
          if (result?.code == null) throw new Error(`expo-svelte: Worklets Babel transform returned null output for ${id}`);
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

  // 4. Selective Hermes compatibility pass:
  //    - ES2018 async generators (`async function*` / `for await`), which `hermesc` rejects.
  //    - Loop block-scoping (`@babel/plugin-transform-block-scoping`) when a file has loops + `let`/`const` + closures,
  //      since Hermes without `-Xes6-block-scoping` shares one slot across loop iterations!
  const hermesCompatPlugin: Plugin = {
    name: "expo-svelte:transform-hermes-compat",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: HERMES_COMPAT_PREFILTER_RE },
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        const doAsyncGen = ASYNC_GENERATOR_RE.test(rawCode);
        const doBlockScoping = needsLoopBlockScoping(rawCode);
        if (!doAsyncGen && !doBlockScoping) return null;

        const maps: (SourceMapInput | null | undefined)[] = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;
        if (!code.trim()) return { code, map: composeMaps(maps) as never };

        const runAsyncGen = ASYNC_GENERATOR_RE.test(code);
        const runBlockScoping = needsLoopBlockScoping(code);
        if (!runAsyncGen && !runBlockScoping) {
          return maps.length > 0 ? { code, map: composeMaps(maps) as never } : null;
        }
        if (runAsyncGen) stats.asyncGenFiles++;
        if (runBlockScoping) stats.blockScopingFiles++;

        const mode = `${runAsyncGen ? "ag" : ""}${runBlockScoping ? "bs" : ""}`;
        const key = sha256Short("hermes-compat-v1", mode, id, code);
        const hit = readDiskCache(hermesCompatCacheDir, key, options.resetCache);
        if (hit) {
          if (runBlockScoping) stats.blockScopingCacheHits++;
          maps.push(hit.map);
          return { code: hit.code, map: composeMaps(maps) as never };
        }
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
        const entry: CachedTransform = { code: result.code, map: (result.map as SourceMapInput | null) ?? null };
        writeDiskCache(hermesCompatCacheDir, key, entry);
        maps.push(entry.map);
        return { code: entry.code, map: composeMaps(maps) as never };
      },
    },
  };

  return { plugins: [codegenPlugin, flowPlugin, sveltePlugin, rnImportsPlugin, lucideBarrelPlugin, workletsPlugin, hermesCompatPlugin], stats };
}

/**
 * Incremental Hermes dev module graph & HMR patch engine powered by Vite 8's `DevEnvironment`.
 *
 * Cold device load: walks the graph from `virtual:expo-svelte/entry` using the same `resolve.ts` and
 * `transform.ts` plugins as release builds, wraps each module via `esbuild` CJS factories (`__es_define`),
 * and emits a single Hermes-ready JS script + line-offset source map.
 *
 * File edit (HMR): invalidates only the edited module (or virtual routes/hooks/classes), re-transforms just that
 * module, discovers any newly added deps, and produces a WebSocket patch + ancestor
 * invalidation list for `fabric/vite-hmr-client.ts`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { transform as esbuildTransform, type Loader } from "esbuild";
import type { DevEnvironment } from "vite";
import type { DiscoveredAsset } from "./assets.ts";
import { buildNativeDefines, patchCopyPropsForHermes, type ResolvedNativeOptions } from "./options.ts";
import { VIRTUAL_CLASSES, VIRTUAL_EMPTY, VIRTUAL_ENTRY, VIRTUAL_HOOKS, VIRTUAL_ROUTES, type NativeResolverContext } from "./resolve.ts";

export { VIRTUAL_EMPTY };
const VIRTUAL_OPTIONAL_PREFIX = "\0expo-svelte:optional:";

export type CompiledDevModule = {
  id: string;
  /** CJS body code inside `(function(require, exports, module, __filename, __dirname) { ... })`. */
  code: string;
  /** Specifier -> resolved module id map for every `require("...")` in `code`. */
  deps: Record<string, string>;
  /** Composed source map back to original `.svelte` / `.ts` / `.js` file (if available). */
  map: TraceMap | null;
  /** Raw Source Map v3 object for O(N) ECMA-426 index source map assembly (`GET /*.map`). */
  rawMap: SourceMapInput | null;
  /** Number of lines in `code` (used to map bundle line offsets for `/symbolicate`). */
  lineCount: number;
};

export type DevBundleOutput = {
  code: string;
  map: string;
  moduleCount: number;
  buildMs: number;
  /** Line spans per module in `code` for instant O(log N) `/symbolicate` lookups. */
  lineTable: Array<{ id: string; startLine: number; endLine: number }>;
};

export type HmrPatchResult = {
  modules: Array<{ id: string; code: string; deps: Record<string, string> }>;
  invalidated: string[];
  elapsedMs: number;
};

const REGEX_PREV_KEYWORDS = new Set([
  "return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "else", "do", "yield", "await",
]);

function isIdentCharCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

/**
 * Extracts all static string-literal `require("...")` / `require('...')` specifiers from JS code while skipping
 * comments, regex literals, and non-require string literals (fast linear scan, ~0.05 ms/module, zero regex backtracking).
 */
export function extractStaticRequires(code: string): string[] {
  const found = new Set<string>();
  const len = code.length;
  let i = 0;
  let canStartRegex = true;
  while (i < len) {
    const ch = code.charCodeAt(i);
    // Skip whitespace without changing regex-start state
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i++;
      continue;
    }
    // Skip single-line comments `// ...`
    if (ch === 47 && code.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && code.charCodeAt(i) !== 10) i++;
      continue;
    }
    // Skip block comments `/* ... */`
    if (ch === 47 && code.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) i++;
      i += 2;
      continue;
    }
    // Skip regex literals `/.../` (including character classes `[...]` containing quotes like `/^["']|["']$/g`)
    if (ch === 47 && canStartRegex) {
      i++;
      let inClass = false;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) { i += 2; continue; }
        if (c === 10 || c === 13) break;
        if (c === 91 /* [ */) inClass = true;
        else if (c === 93 /* ] */) inClass = false;
        else if (c === 47 /* / */ && !inClass) { i++; break; }
        i++;
      }
      while (i < len && isIdentCharCode(code.charCodeAt(i))) i++;
      canStartRegex = false;
      continue;
    }
    // Skip strings & template literals
    if (ch === 34 || ch === 39 || ch === 96) {
      const quote = ch;
      i++;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) { i += 2; continue; }
        if (c === quote) { i++; break; }
        i++;
      }
      canStartRegex = false;
      continue;
    }
    // Match identifier `require` not preceded by member `.` (allow spread `...require(...)`) or identifier char
    if (ch === 114 /* r */ && code.startsWith("require", i)) {
      const prev = i > 0 ? code.charCodeAt(i - 1) : 0;
      const isSpread = prev === 46 && i >= 3 && code.charCodeAt(i - 2) === 46 && code.charCodeAt(i - 3) === 46;
      const isIdentPrev = isIdentCharCode(prev) || (prev === 46 && !isSpread);
      const after = i + 7;
      const next = after < len ? code.charCodeAt(after) : 0;
      const isIdentNext = isIdentCharCode(next);
      if (!isIdentPrev && !isIdentNext) {
        let j = after;
        while (j < len && (code.charCodeAt(j) === 32 || code.charCodeAt(j) === 9 || code.charCodeAt(j) === 10 || code.charCodeAt(j) === 13)) j++;
        if (code.charCodeAt(j) === 40 /* ( */) {
          j++;
          while (j < len && (code.charCodeAt(j) === 32 || code.charCodeAt(j) === 9 || code.charCodeAt(j) === 10 || code.charCodeAt(j) === 13)) j++;
          const q = code.charCodeAt(j);
          if (q === 34 || q === 39) {
            const start = j + 1;
            j++;
            while (j < len && code.charCodeAt(j) !== q) {
              if (code.charCodeAt(j) === 92) j += 2;
              else j++;
            }
            if (code.charCodeAt(j) === q) {
              const rawSpec = code.slice(start, j);
              j++;
              while (j < len && (code.charCodeAt(j) === 32 || code.charCodeAt(j) === 9 || code.charCodeAt(j) === 10 || code.charCodeAt(j) === 13)) j++;
              if (code.charCodeAt(j) === 41 /* ) */ && rawSpec.length > 0) {
                let spec = rawSpec;
                if (rawSpec.includes("\\")) {
                  try { spec = JSON.parse(`"${rawSpec.replace(/"/g, '\\"')}"`) as string; } catch { /* keep raw */ }
                }
                found.add(spec);
              }
            }
            i = j;
            canStartRegex = false;
            continue;
          }
        }
      }
    }
    // Track identifiers/numbers vs operators so `/` after `)` / `]` / ident / number is division, not regex.
    if (isIdentCharCode(ch)) {
      const start = i;
      while (i < len && isIdentCharCode(code.charCodeAt(i))) i++;
      const word = code.slice(start, i);
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      continue;
    }
    canStartRegex = ch !== 41 /* ) */ && ch !== 93 /* ] */;
    i++;
  }
  return [...found];
}

/** Tiny Hermes dev module registry & HMR applier prepended to dev bundles (zero `metro-runtime`). */
function devRuntimePrelude(dev: boolean, entryId: string): string {
  return `var __BUNDLE_START_TIME__ = globalThis.nativePerformanceNow ? globalThis.nativePerformanceNow() : Date.now();
var __DEV__ = ${dev ? "true" : "false"};
var global = globalThis;
(function () {
  var registry = Object.create(null);
  var cache = Object.create(null);
  var acceptCallbacks = Object.create(null);
  var disposeCallbacks = Object.create(null);
  var ENTRY_ID = ${JSON.stringify(entryId)};

  function createHot(id) {
    return {
      accept: function (cb) {
        if (typeof cb === "function") acceptCallbacks[id] = cb;
        else acceptCallbacks[id] = true;
      },
      dispose: function (cb) {
        if (typeof cb === "function") (disposeCallbacks[id] || (disposeCallbacks[id] = [])).push(cb);
      },
      invalidate: function () {},
    };
  }

  function define(id, factory, deps) {
    registry[id] = { factory: factory, deps: deps || {} };
  }

  function load(id) {
    if (cache[id]) return cache[id].exports;
    var entry = registry[id];
    if (!entry) throw new Error("[expo-svelte] Module not found in dev bundle: " + id);
    var mod = { exports: {}, id: id, hot: createHot(id) };
    cache[id] = mod;
    var localRequire = function (spec) {
      var target = entry.deps[spec];
      if (!target) throw new Error("[expo-svelte] Unresolved require(" + JSON.stringify(spec) + ") from " + id);
      return load(target);
    };
    var slash = id.lastIndexOf("/");
    var dir = slash >= 0 ? id.slice(0, slash) : ".";
    try {
      entry.factory.call(mod.exports, localRequire, mod.exports, mod, id, dir);
    } catch (err) {
      delete cache[id];
      throw err;
    }
    return mod.exports;
  }

  function evalFactory(id, code) {
    var wrapped = "(function(require, exports, module, __filename, __dirname) {\\n" + code + "\\n})";
    if (typeof globalThis.globalEvalWithSourceUrl === "function") {
      return globalThis.globalEvalWithSourceUrl(wrapped, id);
    }
    return (0, eval)(wrapped);
  }

  function apply(patches, invalidated) {
    for (var i = 0; i < patches.length; i++) {
      var p = patches[i];
      registry[p.id] = { factory: evalFactory(p.id, p.code), deps: p.deps || {} };
    }
    for (var j = 0; j < invalidated.length; j++) {
      var inv = invalidated[j];
      var disposes = disposeCallbacks[inv];
      if (disposes) {
        for (var d = 0; d < disposes.length; d++) {
          try { disposes[d](); } catch (_) {}
        }
        delete disposeCallbacks[inv];
      }
      delete cache[inv];
    }
    // Re-evaluate entry (which re-registers App) and invoke its accept handler (remountSurfaces()).
    var entryAccept = acceptCallbacks[ENTRY_ID];
    load(ENTRY_ID);
    if (typeof entryAccept === "function") {
      entryAccept();
      return true;
    }
    return typeof acceptCallbacks[ENTRY_ID] === "function";
  }

  globalThis.__es_define = define;
  globalThis.__es_require = load;
  globalThis.__es_apply = apply;
})();
`;
}

function esbuildLoaderFor(id: string): Loader {
  const ext = extname(id).toLowerCase();
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts";
  if (ext === ".tsx") return "tsx";
  if (ext === ".jsx" || ext === ".js" || ext === ".mjs" || ext === ".cjs") return "jsx";
  return "js";
}

function countLines(text: string): number {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

/**
 * Patches esbuild's `__copyProps` helper in-place so Hermes (without `-Xes6-block-scoping`)
 * captures each export key in its own function scope instead of sharing one `let key` slot,
 * preserving line numbers so source maps stay aligned.
 */
export function patchEsbuildCopyPropsForHermes(code: string): string {
  return patchCopyPropsForHermes(code, "esbuild");
}

const TRY_BLOCK_RE = /\btry\s*\{/;

function findTryGuardedRequires(code: string): Set<string> {
  const guarded = new Set<string>();
  const re = /\btry\s*\{/g;
  for (let match = re.exec(code); match !== null; match = re.exec(code)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < code.length && depth > 0) {
      const ch = code.charCodeAt(i);
      if (ch === 34 || ch === 39 || ch === 96) {
        const q = ch;
        i++;
        while (i < code.length) {
          if (code.charCodeAt(i) === 92) i += 2;
          else if (code.charCodeAt(i) === q) {
            i++;
            break;
          } else i++;
        }
        continue;
      }
      if (ch === 47 && code.charCodeAt(i + 1) === 47) {
        i += 2;
        while (i < code.length && code.charCodeAt(i) !== 10) i++;
        continue;
      }
      if (ch === 47 && code.charCodeAt(i + 1) === 42) {
        i += 2;
        while (i + 1 < code.length && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) i++;
        i += 2;
        continue;
      }
      if (ch === 123) depth++;
      else if (ch === 125) depth--;
      i++;
    }
    if (depth === 0) {
      for (const spec of extractStaticRequires(code.slice(start, i - 1))) guarded.add(spec);
    }
  }
  return guarded;
}

export class NativeDevBundler {
  readonly options: ResolvedNativeOptions;
  private readonly env: DevEnvironment;
  private readonly resolveCtx: NativeResolverContext;
  private readonly modules = new Map<string, CompiledDevModule>();
  /** Reverse graph: module id -> Set of importer module ids (for HMR ancestor invalidation). */
  private readonly importers = new Map<string, Set<string>>();
  /** Plugin `addWatchFile` dependencies: watched file/dir -> dependent module ids. */
  private readonly watchDeps = new Map<string, Set<string>>();
  private readonly watchDirDeps = new Map<string, Set<string>>();
  private readonly moduleWatches = new Map<string, Array<{ table: Map<string, Set<string>>; key: string }>>();
  private readonly onWatchFile?: (file: string) => void;
  private lastBundle: DevBundleOutput | null = null;
  private readonly define: Record<string, string>;

  constructor(
    options: ResolvedNativeOptions,
    env: DevEnvironment,
    resolveCtx: NativeResolverContext,
    extraDefine: Record<string, string> = {},
    onWatchFile?: (file: string) => void,
  ) {
    this.options = options;
    this.env = env;
    this.resolveCtx = resolveCtx;
    this.onWatchFile = onWatchFile;
    this.define = {
      ...buildNativeDefines(options, extraDefine),
      "import.meta.hot": "module.hot",
    };
  }

  private replaceWatchFiles(moduleId: string, watchedFiles: readonly string[]): void {
    const prev = this.moduleWatches.get(moduleId);
    if (prev) {
      for (const { table, key } of prev) {
        const set = table.get(key);
        if (set) {
          set.delete(moduleId);
          if (set.size === 0) table.delete(key);
        }
      }
      this.moduleWatches.delete(moduleId);
    }
    if (watchedFiles.length === 0) return;
    const owned: Array<{ table: Map<string, Set<string>>; key: string }> = [];
    const seen = new Set<string>();
    for (const raw of watchedFiles) {
      const abs = resolve(this.options.root, raw);
      if (seen.has(abs)) continue;
      seen.add(abs);
      let isDir = false;
      try { isDir = statSync(abs).isDirectory(); } catch { /* file may not exist yet */ }
      const table = isDir ? this.watchDirDeps : this.watchDeps;
      let set = table.get(abs);
      if (!set) {
        set = new Set();
        table.set(abs, set);
      }
      set.add(moduleId);
      owned.push({ table, key: abs });
      this.onWatchFile?.(abs);
    }
    this.moduleWatches.set(moduleId, owned);
  }

  private createPluginContext(moduleId: string, collectedWatches: string[]) {
    return {
      addWatchFile: (file: string) => {
        const abs = resolve(this.options.root, file);
        collectedWatches.push(abs);
        this.onWatchFile?.(abs);
      },
      resolve: (source: string, importer?: string) => this.env.pluginContainer.resolveId(source, importer ?? moduleId),
      warn: (warning: unknown) => {
        const msg = typeof warning === "string" ? warning : (warning as { message?: string })?.message ?? String(warning);
        console.warn(`  [expo-svelte:${this.options.platform}] ${msg}`);
      },
      error: (err: unknown): never => {
        if (err instanceof Error) throw err;
        const msg = typeof err === "string" ? err : (err as { message?: string })?.message ?? String(err);
        throw new Error(msg);
      },
    };
  }

  get assets(): Map<string, DiscoveredAsset> {
    return this.resolveCtx.assets;
  }

  private async resolveDep(spec: string, importer: string, optional = false): Promise<string> {
    const resolved = await this.env.pluginContainer.resolveId(spec, importer);
    if (!resolved) {
      if (optional) return `${VIRTUAL_OPTIONAL_PREFIX}${spec}`;
      throw new Error(`[expo-svelte] Could not resolve ${JSON.stringify(spec)} from ${importer}`);
    }
    const clean = resolved.id.split("?")[0];
    if (clean === "\0__vite-browser-external" || clean.startsWith("__vite-browser-external")) {
      return VIRTUAL_EMPTY;
    }
    if (clean.startsWith("__vite-optional-peer-dep:") || clean.startsWith("\0__vite-optional-peer-dep:")) {
      return `${VIRTUAL_OPTIONAL_PREFIX}${spec}`;
    }
    if (resolved.external) {
      return optional ? `${VIRTUAL_OPTIONAL_PREFIX}${spec}` : VIRTUAL_EMPTY;
    }
    return clean;
  }

  private matchesIdFilter(filterId: unknown, id: string): boolean {
    if (!filterId) return true;
    if (filterId instanceof RegExp) return filterId.test(id);
    if (typeof filterId === "object") {
      const idObj = filterId as { include?: RegExp; exclude?: RegExp[] };
      if (idObj.include && !idObj.include.test(id)) return false;
      if (idObj.exclude?.some((re) => re.test(id))) return false;
    }
    return true;
  }

  private extractHookCode(out: unknown): string | null {
    if (typeof out === "string") return out;
    if (out && typeof out === "object" && "code" in out && typeof (out as { code: unknown }).code === "string") {
      return (out as { code: string }).code;
    }
    return null;
  }

  private async runPluginLoad(id: string, collectedWatches: string[]): Promise<string | null> {
    const pluginCtx = this.createPluginContext(id, collectedWatches);
    for (const plugin of this.env.config.plugins) {
      if (plugin.name.startsWith("vite:") || plugin.name.startsWith("builtin:")) continue;
      const hook = plugin.load;
      if (!hook) continue;
      const filter = typeof hook === "function" ? undefined : hook.filter;
      if (!this.matchesIdFilter(filter?.id, id)) continue;
      const handler = typeof hook === "function" ? hook : hook.handler;
      const code = this.extractHookCode(await (handler as (id: string) => unknown).call(pluginCtx, id));
      if (code !== null) return code;
    }
    // Virtual built-in helpers (e.g. `\0@oxc-project+runtime@.../helpers/esm/wrapAsyncGenerator.js`).
    if (id.startsWith("\0")) {
      return this.extractHookCode(await this.env.pluginContainer.load(id));
    }
    return null;
  }

  private async runPluginTransform(rawCode: string, id: string, collectedWatches: string[]): Promise<{ code: string; map: SourceMapInput | null }> {
    let code = rawCode;
    const maps: SourceMapInput[] = [];
    const pluginCtx = this.createPluginContext(id, collectedWatches);
    for (const plugin of this.env.config.plugins) {
      if (plugin.name.startsWith("vite:") || plugin.name.startsWith("builtin:")) continue;
      const hook = plugin.transform;
      if (!hook) continue;
      const handler = typeof hook === "function" ? hook : hook.handler;
      const filter = typeof hook === "function" ? undefined : hook.filter;
      if (!this.matchesIdFilter(filter?.id, id)) continue;
      if (filter?.code) {
        const codeObj = filter.code as { include?: RegExp };
        if (codeObj.include && !codeObj.include.test(code)) continue;
      }
      const out = await (handler as (code: string, id: string) => unknown).call(pluginCtx, code, id);
      if (typeof out === "string") {
        code = out;
      } else if (out && typeof out === "object" && "code" in out && typeof (out as { code: unknown }).code === "string") {
        code = (out as { code: string }).code;
        if ("map" in out && (out as { map?: SourceMapInput | null }).map) {
          maps.push((out as { map: SourceMapInput }).map);
        }
      }
    }
    const composed = maps.length === 0 ? null : maps.length === 1 ? maps[0] : (remapping(maps.slice().reverse(), () => null) as SourceMapInput);
    return { code, map: composed };
  }

  private async compileModule(id: string): Promise<CompiledDevModule> {
    if (id === VIRTUAL_EMPTY) {
      return { id, code: "module.exports = {};", deps: {}, map: null, rawMap: null, lineCount: 1 };
    }
    if (id.startsWith(VIRTUAL_OPTIONAL_PREFIX)) {
      const missing = id.slice(VIRTUAL_OPTIONAL_PREFIX.length);
      return {
        id,
        code: `throw new Error(${JSON.stringify(`Cannot find optional module ${JSON.stringify(missing)}`)});`,
        deps: {},
        map: null,
        rawMap: null,
        lineCount: 1,
      };
    }
    if (id.endsWith(".json") && !id.startsWith("\0")) {
      const json = readFileSync(id, "utf8");
      const code = `module.exports = ${json.trim()};`;
      return { id, code, deps: {}, map: null, rawMap: null, lineCount: countLines(code) };
    }

    const collectedWatches: string[] = [];
    // Load via non-browser Vite plugins (virtual modules, assets, user plugins) or read from disk.
    const rawCode = (await this.runPluginLoad(id, collectedWatches)) ?? readFileSync(id, "utf8");

    // Transform via non-browser Vite plugins (Flow strip, Svelte 5, Worklets, AsyncGen, user plugins), skipping Vite's browser URL rewriters.
    const { code: transformedCode, map: transformMap } = await this.runPluginTransform(rawCode, id, collectedWatches);
    this.replaceWatchFiles(id, collectedWatches);

    // Wrap ESM/TS/JSX into a Hermes-ready CJS body via esbuild (async for parallel wave compilation).
    const loader = id.endsWith(".svelte") || /\.svelte\.[jt]s$/.test(id) ? "js" : id.startsWith("\0") ? (id.endsWith(".ts") ? "ts" : "js") : esbuildLoaderFor(id);
    const isNodeModule = id.includes("/node_modules/") || id.includes("\\node_modules\\");
    const cjs = await esbuildTransform(transformedCode, {
      loader,
      format: "cjs",
      target: "es2022",
      jsx: "automatic",
      sourcemap: "external",
      sourcesContent: !isNodeModule,
      sourcefile: id,
      define: this.define,
      // Keep original names in dev for readable stack traces.
      keepNames: true,
    });

    const cjsCode = patchEsbuildCopyPropsForHermes(cjs.code);

    let rawMap: SourceMapInput | null = null;
    if (transformMap && cjs.map) {
      rawMap = remapping([cjs.map, transformMap], () => null) as SourceMapInput;
    } else if (cjs.map) {
      rawMap = JSON.parse(cjs.map) as SourceMapInput;
    }

    // Resolve all static `require("...")` dependencies through Vite's pluginContainer.
    const specs = extractStaticRequires(cjsCode);
    const optionalSpecs = specs.length > 0 && TRY_BLOCK_RE.test(cjsCode) ? findTryGuardedRequires(cjsCode) : null;
    const deps: Record<string, string> = {};
    const resolvedList = await Promise.all(specs.map(async (spec) => [spec, await this.resolveDep(spec, id, optionalSpecs?.has(spec) ?? false)] as const));
    for (const [spec, target] of resolvedList) deps[spec] = target;

    return {
      id,
      code: cjsCode,
      deps,
      map: null,
      rawMap,
      lineCount: countLines(cjsCode),
    };
  }

  private getTraceMap(mod: CompiledDevModule): TraceMap | null {
    if (mod.map) return mod.map;
    if (!mod.rawMap) return null;
    mod.map = new TraceMap(mod.rawMap);
    return mod.map;
  }

  private unrecordEdges(mod: CompiledDevModule): void {
    for (const target of Object.values(mod.deps)) {
      const set = this.importers.get(target);
      if (!set) continue;
      set.delete(mod.id);
      if (set.size === 0) this.importers.delete(target);
    }
  }

  private recordEdges(mod: CompiledDevModule): void {
    for (const target of Object.values(mod.deps)) {
      let set = this.importers.get(target);
      if (!set) {
        set = new Set();
        this.importers.set(target, set);
      }
      set.add(mod.id);
    }
  }

  private async ensureGraph(roots: readonly string[]): Promise<CompiledDevModule[]> {
    const visited = new Set<string>();
    const newlyCompiled: CompiledDevModule[] = [];
    const queue = [...roots];

    // Parallel wave BFS: resolves & compiles each dependency frontier concurrently!
    while (queue.length > 0) {
      const wave: string[] = [];
      while (queue.length > 0) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        wave.push(id);
      }
      if (wave.length === 0) break;

      const compiledWave = await Promise.all(
        wave.map(async (id) => {
          const cached = this.modules.get(id);
          if (cached) return { mod: cached, fresh: false };
          const mod = await this.compileModule(id);
          this.modules.set(id, mod);
          this.recordEdges(mod);
          return { mod, fresh: true };
        }),
      );

      for (const { mod, fresh } of compiledWave) {
        if (fresh) newlyCompiled.push(mod);
        for (const depId of Object.values(mod.deps)) {
          if (!visited.has(depId)) queue.push(depId);
        }
      }
    }
    return newlyCompiled;
  }

  async buildBundle(entryOverride?: string): Promise<DevBundleOutput> {
    const t0 = performance.now();
    const entry = entryOverride ?? this.options.entryFile;
    const entryId = entry ? resolve(this.options.root, entry) : VIRTUAL_ENTRY;
    await this.ensureGraph([entryId]);

    const prelude = devRuntimePrelude(this.options.dev, entryId);
    const parts: string[] = [prelude];
    const lineTable: Array<{ id: string; startLine: number; endLine: number }> = [];
    const sections: Array<{ offset: { line: number; column: number }; map: SourceMapInput }> = [];
    let currentLine = countLines(prelude);

    for (const mod of this.modules.values()) {
      const header = `__es_define(${JSON.stringify(mod.id)}, function(require, exports, module, __filename, __dirname) {\n`;
      const footer = `\n}, ${JSON.stringify(mod.deps)});\n`;
      const startLine = currentLine + 1; // 1-based first line of `mod.code`
      const endLine = startLine + mod.lineCount - 1;
      lineTable.push({ id: mod.id, startLine, endLine });
      if (mod.rawMap) {
        // Source Map v3 index map (`sections`) offsets are 0-based lines & columns, sorted monotonically.
        sections.push({ offset: { line: startLine - 1, column: 0 }, map: mod.rawMap });
      }
      parts.push(header, mod.code, footer);
      // header has 1 newline, footer has 2 newlines, mod.code has (lineCount - 1) newlines -> total += lineCount + 2
      currentLine += mod.lineCount + 2;
    }

    parts.push(`__es_require(${JSON.stringify(entryId)});\n`);
    parts.push(`//# sourceMappingURL=/index.bundle.map?platform=${this.options.platform}\n`);
    const code = parts.join("");
    let serializedMap: string | null = null;
    const out: DevBundleOutput = {
      code,
      get map(): string {
        if (serializedMap === null) serializedMap = JSON.stringify({ version: 3, file: "index.bundle", sections });
        return serializedMap;
      },
      moduleCount: this.modules.size,
      buildMs: performance.now() - t0,
      lineTable,
    };
    this.lastBundle = out;
    return out;
  }

  /**
   * Handles a file change from Vite's watcher: invalidates only affected modules, recompiles them and any
   * newly added dependencies, and returns the incremental WS patch and ancestor invalidation chain.
   */
  async handleFileChange(changedFile: string): Promise<HmrPatchResult | null> {
    const t0 = performance.now();
    const abs = resolve(changedFile);
    const targets = new Set<string>();

    if (this.modules.has(abs)) targets.add(abs);
    const watchedBy = this.watchDeps.get(abs);
    if (watchedBy) {
      for (const modId of watchedBy) {
        if (this.modules.has(modId)) targets.add(modId);
      }
    }
    for (const [dir, modIds] of this.watchDirDeps) {
      if (abs === dir || abs.startsWith(`${dir}${sep}`)) {
        for (const modId of modIds) {
          if (this.modules.has(modId)) targets.add(modId);
        }
      }
    }
    // Route / hook / CSS changes refresh their virtual modules automatically.
    const norm = abs.replaceAll("\\", "/");
    if (norm.includes("/src/routes/") && /(?:^|\/)\+?(?:mobile|layout\.mobile)\.svelte$/.test(norm) && this.modules.has(VIRTUAL_ROUTES)) {
      targets.add(VIRTUAL_ROUTES);
    }
    if (/\/src\/hooks\.mobile\.[jt]s$/.test(norm) && this.modules.has(VIRTUAL_HOOKS)) {
      targets.add(VIRTUAL_HOOKS);
    }
    // Only rebuild & patch the Tailwind class table if the edited file is CSS or contains `class` attributes,
    // and skip invalidating dependents if the regenerated table code is byte-identical.
    let maybeRefreshClasses = false;
    if (this.options.css && (norm.endsWith(".css") || norm.endsWith(".svelte") || norm.endsWith(".ts")) && this.modules.has(VIRTUAL_CLASSES)) {
      if (norm.endsWith(".css") || (existsSync(abs) && /\bclass\b/.test(readFileSync(abs, "utf8")))) {
        maybeRefreshClasses = true;
      }
    }
    // When a global `.css` file changes, recompile any `.svelte` module whose scoped `<style>` references `var(--...)`.
    if (norm.endsWith(".css")) {
      for (const modId of this.modules.keys()) {
        if (!modId.endsWith(".svelte") || !existsSync(modId)) continue;
        try {
          const srcText = readFileSync(modId, "utf8");
          if (srcText.includes("<style") && /\bvar\(\s*--/.test(srcText)) targets.add(modId);
        } catch { /* ignore transient read error */ }
      }
    }
    if (targets.size === 0 && !maybeRefreshClasses) return null;

    // Recompile changed targets (never remove the module from `this.modules` before compilation succeeds,
    // so recovering from a syntax/compile error still recognizes the file on the next save!).
    const patches: CompiledDevModule[] = [];
    for (const id of targets) {
      const prev = this.modules.get(id);
      const fresh = await this.compileModule(id);
      if (prev) this.unrecordEdges(prev);
      this.modules.set(id, fresh);
      this.recordEdges(fresh);
      patches.push(fresh);
    }
    if (maybeRefreshClasses) {
      const prevClasses = this.modules.get(VIRTUAL_CLASSES);
      this.resolveCtx.invalidateVirtuals();
      const freshClasses = await this.compileModule(VIRTUAL_CLASSES);
      if (!prevClasses || freshClasses.code !== prevClasses.code) {
        if (prevClasses) this.unrecordEdges(prevClasses);
        this.modules.set(VIRTUAL_CLASSES, freshClasses);
        this.recordEdges(freshClasses);
        patches.push(freshClasses);
        targets.add(VIRTUAL_CLASSES);
      }
    }
    if (patches.length === 0) return null;
    const newDeps = await this.ensureGraph(patches.flatMap((m) => Object.values(m.deps)));
    for (const dep of newDeps) patches.push(dep);

    // Collect every transitive importer up to the entry so `apply()` clears stale module exports.
    const invalidated = new Set<string>(targets);
    const walk = [...targets];
    while (walk.length > 0) {
      const cur = walk.pop()!;
      const parents = this.importers.get(cur);
      if (!parents) continue;
      for (const parent of parents) {
        if (!invalidated.has(parent)) {
          invalidated.add(parent);
          walk.push(parent);
        }
      }
    }

    return {
      modules: patches.map((m) => ({ id: m.id, code: m.code, deps: m.deps })),
      invalidated: [...invalidated],
      elapsedMs: performance.now() - t0,
    };
  }

  /** Maps Hermes stack frames (`POST /symbolicate`) back to exact original `.svelte` / `.ts` lines & columns. */
  symbolicate(frames: ReadonlyArray<{ file?: string | null; lineNumber?: number | null; column?: number | null; methodName?: string | null }>): Array<{
    file: string | null;
    lineNumber: number | null;
    column: number | null;
    methodName: string | null;
    collapse: boolean;
  }> {
    const table = this.lastBundle?.lineTable ?? [];
    return frames.map((frame) => {
      const line = frame.lineNumber ?? null;
      const col = frame.column ?? 0;
      const file = frame.file ?? null;
      if (line === null || !file) {
        return { file, lineNumber: line, column: frame.column ?? null, methodName: frame.methodName ?? null, collapse: false };
      }
      // Case 1: HMR-evaluated module whose sourceURL is the exact module id (line 1 is the wrapper header).
      const directMod = this.modules.get(file);
      const directMap = directMod ? this.getTraceMap(directMod) : null;
      if (directMap) {
        const orig = originalPositionFor(directMap, { line: Math.max(1, line - 1), column: Math.max(0, col) });
        if (orig.line !== null) {
          const mappedFile = orig.source ?? file;
          return {
            file: mappedFile,
            lineNumber: orig.line,
            column: orig.column ?? col,
            methodName: orig.name ?? frame.methodName ?? null,
            collapse: mappedFile.includes("/node_modules/"),
          };
        }
      }
      // Case 2: Initial bundle URL: binary search `lineTable` to locate the enclosing module.
      let lo = 0;
      let hi = table.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const span = table[mid];
        if (line < span.startLine) hi = mid - 1;
        else if (line > span.endLine) lo = mid + 1;
        else {
          const mod = this.modules.get(span.id);
          const modMap = mod ? this.getTraceMap(mod) : null;
          const localLine = line - span.startLine + 1;
          if (modMap) {
            const orig = originalPositionFor(modMap, { line: localLine, column: Math.max(0, col) });
            if (orig.line !== null) {
              const mappedFile = orig.source ?? span.id;
              return {
                file: mappedFile,
                lineNumber: orig.line,
                column: orig.column ?? col,
                methodName: orig.name ?? frame.methodName ?? null,
                collapse: mappedFile.includes("/node_modules/"),
              };
            }
          }
          return {
            file: span.id.startsWith("\0") ? span.id : relative(this.options.root, span.id),
            lineNumber: localLine,
            column: frame.column ?? null,
            methodName: frame.methodName ?? null,
            collapse: span.id.includes("/node_modules/"),
          };
        }
      }
      return { file, lineNumber: line, column: frame.column ?? null, methodName: frame.methodName ?? null, collapse: false };
    });
  }
}

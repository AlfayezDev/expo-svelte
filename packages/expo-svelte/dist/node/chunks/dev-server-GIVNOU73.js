import {
  VIRTUAL_CLASSES,
  VIRTUAL_EMPTY,
  VIRTUAL_ENTRY,
  VIRTUAL_HOOKS,
  VIRTUAL_ROUTES,
  createNativeResolvePlugin,
  createNativeTransformPlugins,
  discoverAsset
} from "./chunk-VJGMT7JU.js";
import "./chunk-M7RIJJ65.js";
import {
  platformExtensions
} from "./chunk-WVZIFN6F.js";
import "./chunk-G2WOYHQL.js";
import "./chunk-4KUIPGBC.js";
import "./chunk-RAGXMI4K.js";
import {
  buildNativeDefines,
  loadUserViteNativeConfig,
  loadVite,
  mergeUserViteConfig,
  partitionNativePlugins,
  patchCopyPropsForHermes,
  resolveNativeOptions,
  withViteSafeErrorCapture
} from "./chunk-D4JMI6DI.js";
import "./chunk-IR7J4VIG.js";
import "./chunk-W4VUWICT.js";
import "./chunk-VV3FTVYI.js";
import "./chunk-VSSSET3T.js";
import "./chunk-KZ6Y5B3M.js";
import "./chunk-N4LYWA6A.js";

// src/vite-native/dev-server.ts
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { createRequire } from "node:module";
import { extname as extname2, join, resolve as resolve2 } from "node:path";

// src/vite-native/dev-bundle.ts
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import remapping from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { transform as esbuildTransform } from "esbuild";
var VIRTUAL_OPTIONAL_PREFIX = "\0expo-svelte:optional:";
var REGEX_PREV_KEYWORDS = /* @__PURE__ */ new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "else",
  "do",
  "yield",
  "await"
]);
function isIdentCharCode(c) {
  return c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
}
function extractStaticRequires(code) {
  const found = /* @__PURE__ */ new Set();
  const len = code.length;
  let i = 0;
  let canStartRegex = true;
  while (i < len) {
    const ch = code.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i++;
      continue;
    }
    if (ch === 47 && code.charCodeAt(i + 1) === 47) {
      i += 2;
      while (i < len && code.charCodeAt(i) !== 10) i++;
      continue;
    }
    if (ch === 47 && code.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) i++;
      i += 2;
      continue;
    }
    if (ch === 47 && canStartRegex) {
      i++;
      let inClass = false;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === 10 || c === 13) break;
        if (c === 91) inClass = true;
        else if (c === 93) inClass = false;
        else if (c === 47 && !inClass) {
          i++;
          break;
        }
        i++;
      }
      while (i < len && isIdentCharCode(code.charCodeAt(i))) i++;
      canStartRegex = false;
      continue;
    }
    if (ch === 34 || ch === 39 || ch === 96) {
      const quote = ch;
      i++;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) {
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          break;
        }
        i++;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === 114 && code.startsWith("require", i)) {
      const prev = i > 0 ? code.charCodeAt(i - 1) : 0;
      const isSpread = prev === 46 && i >= 3 && code.charCodeAt(i - 2) === 46 && code.charCodeAt(i - 3) === 46;
      const isIdentPrev = isIdentCharCode(prev) || prev === 46 && !isSpread;
      const after = i + 7;
      const next = after < len ? code.charCodeAt(after) : 0;
      const isIdentNext = isIdentCharCode(next);
      if (!isIdentPrev && !isIdentNext) {
        let j = after;
        while (j < len && (code.charCodeAt(j) === 32 || code.charCodeAt(j) === 9 || code.charCodeAt(j) === 10 || code.charCodeAt(j) === 13)) j++;
        if (code.charCodeAt(j) === 40) {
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
              if (code.charCodeAt(j) === 41 && rawSpec.length > 0) {
                let spec = rawSpec;
                if (rawSpec.includes("\\")) {
                  try {
                    spec = JSON.parse(`"${rawSpec.replace(/"/g, '\\"')}"`);
                  } catch {
                  }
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
    if (isIdentCharCode(ch)) {
      const start = i;
      while (i < len && isIdentCharCode(code.charCodeAt(i))) i++;
      const word = code.slice(start, i);
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      continue;
    }
    canStartRegex = ch !== 41 && ch !== 93;
    i++;
  }
  return [...found];
}
function devRuntimePrelude(dev, entryId) {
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
function esbuildLoaderFor(id) {
  const ext = extname(id).toLowerCase();
  if (ext === ".ts" || ext === ".mts" || ext === ".cts") return "ts";
  if (ext === ".tsx") return "tsx";
  if (ext === ".jsx" || ext === ".js" || ext === ".mjs" || ext === ".cjs") return "jsx";
  return "js";
}
function countLines(text) {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}
function patchEsbuildCopyPropsForHermes(code) {
  return patchCopyPropsForHermes(code, "esbuild");
}
var TRY_BLOCK_RE = /\btry\s*\{/;
function findTryGuardedRequires(code) {
  const guarded = /* @__PURE__ */ new Set();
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
var NativeDevBundler = class {
  options;
  env;
  resolveCtx;
  modules = /* @__PURE__ */ new Map();
  /** Reverse graph: module id -> Set of importer module ids (for HMR ancestor invalidation). */
  importers = /* @__PURE__ */ new Map();
  /** Plugin `addWatchFile` dependencies: watched file/dir -> dependent module ids. */
  watchDeps = /* @__PURE__ */ new Map();
  watchDirDeps = /* @__PURE__ */ new Map();
  moduleWatches = /* @__PURE__ */ new Map();
  onWatchFile;
  lastBundle = null;
  define;
  constructor(options, env, resolveCtx, extraDefine = {}, onWatchFile) {
    this.options = options;
    this.env = env;
    this.resolveCtx = resolveCtx;
    this.onWatchFile = onWatchFile;
    this.define = {
      ...buildNativeDefines(options, extraDefine),
      "import.meta.hot": "module.hot"
    };
  }
  replaceWatchFiles(moduleId, watchedFiles) {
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
    const owned = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of watchedFiles) {
      const abs = resolve(this.options.root, raw);
      if (seen.has(abs)) continue;
      seen.add(abs);
      let isDir = false;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
      }
      const table = isDir ? this.watchDirDeps : this.watchDeps;
      let set = table.get(abs);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        table.set(abs, set);
      }
      set.add(moduleId);
      owned.push({ table, key: abs });
      this.onWatchFile?.(abs);
    }
    this.moduleWatches.set(moduleId, owned);
  }
  createPluginContext(moduleId, collectedWatches) {
    return {
      addWatchFile: (file) => {
        const abs = resolve(this.options.root, file);
        collectedWatches.push(abs);
        this.onWatchFile?.(abs);
      },
      resolve: (source, importer) => this.env.pluginContainer.resolveId(source, importer ?? moduleId),
      warn: (warning) => {
        const msg = typeof warning === "string" ? warning : warning?.message ?? String(warning);
        console.warn(`  [expo-svelte:${this.options.platform}] ${msg}`);
      },
      error: (err) => {
        if (err instanceof Error) throw err;
        const msg = typeof err === "string" ? err : err?.message ?? String(err);
        throw new Error(msg);
      }
    };
  }
  get assets() {
    return this.resolveCtx.assets;
  }
  async resolveDep(spec, importer, optional = false) {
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
  matchesIdFilter(filterId, id) {
    if (!filterId) return true;
    if (filterId instanceof RegExp) return filterId.test(id);
    if (typeof filterId === "object") {
      const idObj = filterId;
      if (idObj.include && !idObj.include.test(id)) return false;
      if (idObj.exclude?.some((re) => re.test(id))) return false;
    }
    return true;
  }
  extractHookCode(out) {
    if (typeof out === "string") return out;
    if (out && typeof out === "object" && "code" in out && typeof out.code === "string") {
      return out.code;
    }
    return null;
  }
  async runPluginLoad(id, collectedWatches) {
    const pluginCtx = this.createPluginContext(id, collectedWatches);
    for (const plugin of this.env.config.plugins) {
      if (plugin.name.startsWith("vite:") || plugin.name.startsWith("builtin:")) continue;
      const hook = plugin.load;
      if (!hook) continue;
      const filter = typeof hook === "function" ? void 0 : hook.filter;
      if (!this.matchesIdFilter(filter?.id, id)) continue;
      const handler = typeof hook === "function" ? hook : hook.handler;
      const code = this.extractHookCode(await handler.call(pluginCtx, id));
      if (code !== null) return code;
    }
    if (id.startsWith("\0")) {
      return this.extractHookCode(await this.env.pluginContainer.load(id));
    }
    return null;
  }
  async runPluginTransform(rawCode, id, collectedWatches) {
    let code = rawCode;
    const maps = [];
    const pluginCtx = this.createPluginContext(id, collectedWatches);
    for (const plugin of this.env.config.plugins) {
      if (plugin.name.startsWith("vite:") || plugin.name.startsWith("builtin:")) continue;
      const hook = plugin.transform;
      if (!hook) continue;
      const handler = typeof hook === "function" ? hook : hook.handler;
      const filter = typeof hook === "function" ? void 0 : hook.filter;
      if (!this.matchesIdFilter(filter?.id, id)) continue;
      if (filter?.code) {
        const codeObj = filter.code;
        if (codeObj.include && !codeObj.include.test(code)) continue;
      }
      const out = await handler.call(pluginCtx, code, id);
      if (typeof out === "string") {
        code = out;
      } else if (out && typeof out === "object" && "code" in out && typeof out.code === "string") {
        code = out.code;
        if ("map" in out && out.map) {
          maps.push(out.map);
        }
      }
    }
    const composed = maps.length === 0 ? null : maps.length === 1 ? maps[0] : remapping(maps.slice().reverse(), () => null);
    return { code, map: composed };
  }
  async compileModule(id) {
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
        lineCount: 1
      };
    }
    if (id.endsWith(".json") && !id.startsWith("\0")) {
      const json = readFileSync(id, "utf8");
      const code = `module.exports = ${json.trim()};`;
      return { id, code, deps: {}, map: null, rawMap: null, lineCount: countLines(code) };
    }
    const collectedWatches = [];
    const rawCode = await this.runPluginLoad(id, collectedWatches) ?? readFileSync(id, "utf8");
    const { code: transformedCode, map: transformMap } = await this.runPluginTransform(rawCode, id, collectedWatches);
    this.replaceWatchFiles(id, collectedWatches);
    const loader = id.endsWith(".svelte") || /\.svelte\.[jt]s$/.test(id) ? "js" : id.startsWith("\0") ? id.endsWith(".ts") ? "ts" : "js" : esbuildLoaderFor(id);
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
      keepNames: true
    });
    const cjsCode = patchEsbuildCopyPropsForHermes(cjs.code);
    let rawMap = null;
    if (transformMap && cjs.map) {
      rawMap = remapping([cjs.map, transformMap], () => null);
    } else if (cjs.map) {
      rawMap = JSON.parse(cjs.map);
    }
    const specs = extractStaticRequires(cjsCode);
    const optionalSpecs = specs.length > 0 && TRY_BLOCK_RE.test(cjsCode) ? findTryGuardedRequires(cjsCode) : null;
    const deps = {};
    const resolvedList = await Promise.all(specs.map(async (spec) => [spec, await this.resolveDep(spec, id, optionalSpecs?.has(spec) ?? false)]));
    for (const [spec, target] of resolvedList) deps[spec] = target;
    return {
      id,
      code: cjsCode,
      deps,
      map: null,
      rawMap,
      lineCount: countLines(cjsCode)
    };
  }
  getTraceMap(mod) {
    if (mod.map) return mod.map;
    if (!mod.rawMap) return null;
    mod.map = new TraceMap(mod.rawMap);
    return mod.map;
  }
  unrecordEdges(mod) {
    for (const target of Object.values(mod.deps)) {
      const set = this.importers.get(target);
      if (!set) continue;
      set.delete(mod.id);
      if (set.size === 0) this.importers.delete(target);
    }
  }
  recordEdges(mod) {
    for (const target of Object.values(mod.deps)) {
      let set = this.importers.get(target);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        this.importers.set(target, set);
      }
      set.add(mod.id);
    }
  }
  async ensureGraph(roots) {
    const visited = /* @__PURE__ */ new Set();
    const newlyCompiled = [];
    const queue = [...roots];
    while (queue.length > 0) {
      const wave = [];
      while (queue.length > 0) {
        const id = queue.shift();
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
        })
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
  async buildBundle(entryOverride) {
    const t0 = performance.now();
    const entry = entryOverride ?? this.options.entryFile;
    const entryId = entry ? resolve(this.options.root, entry) : VIRTUAL_ENTRY;
    await this.ensureGraph([entryId]);
    const prelude = devRuntimePrelude(this.options.dev, entryId);
    const parts = [prelude];
    const lineTable = [];
    const sections = [];
    let currentLine = countLines(prelude);
    for (const mod of this.modules.values()) {
      const header = `__es_define(${JSON.stringify(mod.id)}, function(require, exports, module, __filename, __dirname) {
`;
      const footer = `
}, ${JSON.stringify(mod.deps)});
`;
      const startLine = currentLine + 1;
      const endLine = startLine + mod.lineCount - 1;
      lineTable.push({ id: mod.id, startLine, endLine });
      if (mod.rawMap) {
        sections.push({ offset: { line: startLine - 1, column: 0 }, map: mod.rawMap });
      }
      parts.push(header, mod.code, footer);
      currentLine += mod.lineCount + 2;
    }
    parts.push(`__es_require(${JSON.stringify(entryId)});
`);
    parts.push(`//# sourceMappingURL=/index.bundle.map?platform=${this.options.platform}
`);
    const code = parts.join("");
    let serializedMap = null;
    const out = {
      code,
      get map() {
        if (serializedMap === null) serializedMap = JSON.stringify({ version: 3, file: "index.bundle", sections });
        return serializedMap;
      },
      moduleCount: this.modules.size,
      buildMs: performance.now() - t0,
      lineTable
    };
    this.lastBundle = out;
    return out;
  }
  /**
   * Handles a file change from Vite's watcher: invalidates only affected modules, recompiles them and any
   * newly added dependencies, and returns the incremental WS patch and ancestor invalidation chain.
   */
  async handleFileChange(changedFile) {
    const t0 = performance.now();
    const abs = resolve(changedFile);
    const targets = /* @__PURE__ */ new Set();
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
    const norm = abs.replaceAll("\\", "/");
    if (norm.includes("/src/routes/") && /(?:^|\/)\+?(?:mobile|layout\.mobile)\.svelte$/.test(norm) && this.modules.has(VIRTUAL_ROUTES)) {
      targets.add(VIRTUAL_ROUTES);
    }
    if (/\/src\/hooks\.mobile\.[jt]s$/.test(norm) && this.modules.has(VIRTUAL_HOOKS)) {
      targets.add(VIRTUAL_HOOKS);
    }
    let maybeRefreshClasses = false;
    if (this.options.css && (norm.endsWith(".css") || norm.endsWith(".svelte") || norm.endsWith(".ts")) && this.modules.has(VIRTUAL_CLASSES)) {
      if (norm.endsWith(".css") || existsSync(abs) && /\bclass\b/.test(readFileSync(abs, "utf8"))) {
        maybeRefreshClasses = true;
      }
    }
    if (norm.endsWith(".css")) {
      for (const modId of this.modules.keys()) {
        if (!modId.endsWith(".svelte") || !existsSync(modId)) continue;
        try {
          const srcText = readFileSync(modId, "utf8");
          if (srcText.includes("<style") && /\bvar\(\s*--/.test(srcText)) targets.add(modId);
        } catch {
        }
      }
    }
    if (targets.size === 0 && !maybeRefreshClasses) return null;
    const patches = [];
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
    const invalidated = new Set(targets);
    const walk = [...targets];
    while (walk.length > 0) {
      const cur = walk.pop();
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
      elapsedMs: performance.now() - t0
    };
  }
  /** Maps Hermes stack frames (`POST /symbolicate`) back to exact original `.svelte` / `.ts` lines & columns. */
  symbolicate(frames) {
    const table = this.lastBundle?.lineTable ?? [];
    return frames.map((frame) => {
      const line = frame.lineNumber ?? null;
      const col = frame.column ?? 0;
      const file = frame.file ?? null;
      if (line === null || !file) {
        return { file, lineNumber: line, column: frame.column ?? null, methodName: frame.methodName ?? null, collapse: false };
      }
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
            collapse: mappedFile.includes("/node_modules/")
          };
        }
      }
      let lo = 0;
      let hi = table.length - 1;
      while (lo <= hi) {
        const mid = lo + hi >> 1;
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
                collapse: mappedFile.includes("/node_modules/")
              };
            }
          }
          return {
            file: span.id.startsWith("\0") ? span.id : relative(this.options.root, span.id),
            lineNumber: localLine,
            column: frame.column ?? null,
            methodName: frame.methodName ?? null,
            collapse: span.id.includes("/node_modules/")
          };
        }
      }
      return { file, lineNumber: line, column: frame.column ?? null, methodName: frame.methodName ?? null, collapse: false };
    });
  }
};

// src/vite-native/dev-server.ts
var MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".json": "application/json"
};
function requireChain(root) {
  const roots = [];
  const seen = /* @__PURE__ */ new Set();
  const addAnchor = (from, pkg) => {
    try {
      const target = from.resolve(pkg);
      if (seen.has(target)) return void 0;
      seen.add(target);
      const r = createRequire(target);
      roots.push(r);
      return r;
    } catch {
      return void 0;
    }
  };
  const appReq = createRequire(join(root, "package.json"));
  roots.push(appReq);
  const expoReq = addAnchor(appReq, "expo/package.json");
  if (expoReq) {
    const expoCliReq = addAnchor(expoReq, "@expo/cli/package.json");
    if (expoCliReq) addAnchor(expoCliReq, "@react-native/dev-middleware/package.json");
  }
  const rnReq = addAnchor(appReq, "react-native/package.json");
  if (rnReq) {
    const cliPluginReq = addAnchor(rnReq, "@react-native/community-cli-plugin/package.json");
    if (cliPluginReq) addAnchor(cliPluginReq, "@react-native/dev-middleware/package.json");
  }
  addAnchor(appReq, "@react-native/dev-middleware/package.json");
  addAnchor(appReq, "vite/package.json");
  roots.push(createRequire(import.meta.url));
  return roots;
}
function loadWebSocketServer(root) {
  for (const req of requireChain(root)) {
    try {
      const mod = req("ws");
      if (mod.WebSocketServer) return mod.WebSocketServer;
    } catch {
    }
  }
  throw new Error("expo-svelte: `ws` package is required for Vite native HMR WebSocket server");
}
function loadDevMiddleware(root) {
  for (const req of requireChain(root)) {
    try {
      const mod = req("@react-native/dev-middleware");
      if (typeof mod.createDevMiddleware === "function") {
        return mod.createDevMiddleware;
      }
    } catch {
    }
  }
  return void 0;
}
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function makePlatformPlugins(opts) {
  const { plugin: resolvePlugin, context: resolveCtx } = createNativeResolvePlugin(opts);
  const { plugins: transformPlugins } = createNativeTransformPlugins(opts);
  const scoped = [resolvePlugin, ...transformPlugins].map(
    (p) => ({
      ...p,
      applyToEnvironment(env) {
        return env.name === opts.platform;
      }
    })
  );
  return { plugins: scoped, resolveCtx };
}
async function startNativeDevServer(input = {}) {
  const root = resolve2(input.root ?? process.cwd());
  const port = input.port ?? 8081;
  const host = input.host ?? true;
  const platforms = input.platforms ?? ["android", "ios"];
  const userConfig = input.loadViteConfig === false ? { alias: {}, define: {}, nativePlugins: [] } : await loadUserViteNativeConfig(root, "serve");
  const hasUserAlias = Object.keys(userConfig.alias).length > 0;
  const mergedUserPlugins = [.../* @__PURE__ */ new Set([...userConfig.nativePlugins, ...input.plugins ?? []])];
  const userPlugins = partitionNativePlugins(mergedUserPlugins, "serve");
  const optsByPlatform = /* @__PURE__ */ new Map();
  const ctxByPlatform = /* @__PURE__ */ new Map();
  const allPlugins = [];
  const environments = {};
  for (const platform of platforms) {
    const resolved = resolveNativeOptions(mergeUserViteConfig({ ...input, root, platform, dev: true }, userConfig));
    optsByPlatform.set(platform, resolved);
    const { plugins, resolveCtx } = makePlatformPlugins(resolved);
    ctxByPlatform.set(platform, resolveCtx);
    allPlugins.push(...plugins);
    environments[platform] = {
      consumer: "server",
      resolve: {
        extensions: [...platformExtensions(platform)],
        mainFields: ["react-native", "browser", "module", "main"],
        conditions: ["react-native", "import", "module", "default"],
        ...hasUserAlias ? { alias: userConfig.alias } : {}
      }
    };
  }
  const bundlers = /* @__PURE__ */ new Map();
  const clientsByPlatform = /* @__PURE__ */ new Map([
    ["android", /* @__PURE__ */ new Set()],
    ["ios", /* @__PURE__ */ new Set()]
  ]);
  const WebSocketServer = loadWebSocketServer(root);
  const hmrWss = new WebSocketServer({ noServer: true });
  let devMiddlewareEndpoints = {};
  const getBundler = (server2, platform) => {
    let bundler = bundlers.get(platform);
    if (!bundler) {
      const env = server2.environments[platform];
      const opts = optsByPlatform.get(platform);
      const ctx = ctxByPlatform.get(platform);
      if (!env || !opts || !ctx) throw new Error(`expo-svelte: native platform "${platform}" is not enabled on this dev server`);
      bundler = new NativeDevBundler(opts, env, ctx, userConfig.define, (file) => server2.watcher.add(file));
      bundlers.set(platform, bundler);
    }
    return bundler;
  };
  const broadcast = (platform, payload) => {
    const json = JSON.stringify(payload);
    for (const ws of clientsByPlatform.get(platform) ?? []) {
      if (ws.readyState === 1) {
        try {
          ws.send(json);
        } catch {
        }
      }
    }
  };
  const devProtocolPlugin = {
    name: "expo-svelte:native-dev-server",
    configureServer(server2) {
      const enableDevMiddleware = input.devMiddleware ?? process.env.NODE_ENV !== "test";
      const createDevMiddleware = enableDevMiddleware ? loadDevMiddleware(root) : void 0;
      if (createDevMiddleware) {
        try {
          const dm = createDevMiddleware({ serverBaseUrl: `http://localhost:${port}` });
          devMiddlewareEndpoints = dm.websocketEndpoints ?? {};
          server2.middlewares.use(dm.middleware);
        } catch {
        }
      }
      server2.httpServer?.on("upgrade", (req, socket, head) => {
        const parsed = new URL(req.url ?? "/", `http://localhost:${port}`);
        if (parsed.pathname === "/__expo_svelte_hmr") {
          const platform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          hmrWss.handleUpgrade(req, socket, head, (ws) => {
            clientsByPlatform.get(platform)?.add(ws);
            ws.send(JSON.stringify({ type: "connected" }));
            ws.on("message", (raw) => {
              const text = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : "";
              try {
                const msg = JSON.parse(text);
                if (msg.type === "log" && Array.isArray(msg.data)) {
                  if (input.onDeviceLog) {
                    input.onDeviceLog(platform, msg.level ?? "log", msg.data);
                  } else {
                    const tag = (msg.level ?? "log").toUpperCase().slice(0, 3);
                    console.log(` ${tag}  [${platform}] ${msg.data.join(" ")}`);
                  }
                }
              } catch {
              }
            });
            ws.on("close", () => {
              clientsByPlatform.get(platform)?.delete(ws);
            });
          });
          return;
        }
        const endpoint = devMiddlewareEndpoints[parsed.pathname];
        if (endpoint) {
          endpoint.handleUpgrade(req, socket, head, (ws) => {
            endpoint.emit("connection", ws, req);
          });
        }
      });
      let hmrChain = Promise.resolve();
      const onFileEvent = (filePath) => {
        if (bundlers.size === 0) return;
        hmrChain = hmrChain.then(async () => {
          for (const [platform, bundler] of bundlers) {
            try {
              const patch = await bundler.handleFileChange(filePath);
              if (!patch) continue;
              broadcast(platform, {
                type: "update",
                modules: patch.modules,
                invalidated: patch.invalidated,
                elapsedMs: Math.round(patch.elapsedMs)
              });
              console.log(
                `  [expo-svelte:${platform}] hmr ${patch.modules.length} module${patch.modules.length === 1 ? "" : "s"} (${Math.round(patch.elapsedMs)}ms)`
              );
            } catch (error) {
              const err = error;
              console.error(`  [expo-svelte:${platform}] compile error:
${err.message}`);
              broadcast(platform, {
                type: "error",
                message: err.message,
                filename: err.loc?.file,
                line: err.loc?.line,
                column: err.loc?.column,
                frame: err.frame
              });
            }
          }
        });
      };
      server2.watcher.on("change", onFileEvent);
      server2.watcher.on("add", onFileEvent);
      server2.watcher.on("unlink", onFileEvent);
      server2.middlewares.use(async (req, res, next) => {
        const parsed = new URL(req.url ?? "/", `http://localhost:${port}`);
        const pathname = parsed.pathname;
        if (pathname === "/status") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("packager-status:running");
          return;
        }
        if (pathname === "/reload") {
          for (const platform of platforms) broadcast(platform, { type: "reload" });
          res.statusCode = 200;
          res.end("OK");
          return;
        }
        if (pathname === "/symbolicate" && req.method === "POST") {
          try {
            const body = JSON.parse(await readBody(req));
            const platform = parsed.searchParams.get("platform") === "ios" ? "ios" : bundlers.has("android") ? "android" : bundlers.has("ios") ? "ios" : "android";
            const bundler = bundlers.get(platform);
            const stack = bundler ? bundler.symbolicate(body.stack ?? []) : body.stack ?? [];
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ stack, codeFrame: null }));
          } catch (error) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: error.message }));
          }
          return;
        }
        if (pathname.startsWith("/assets/")) {
          const platform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          const relPart = decodeURIComponent(pathname.slice("/assets/".length)).split("/").map((seg) => seg === "_" ? ".." : seg).join("/");
          const candidate = resolve2(root, relPart);
          let fileToServe;
          const discovered = discoverAsset(candidate, root, platform);
          if (discovered) {
            const scaleMatch = /@(\d+(?:\.\d+)?)x(?:\.(?:android|ios|native))?\.[^.]+$/.exec(candidate);
            const wantedScale = scaleMatch ? Number(scaleMatch[1]) : 1;
            fileToServe = discovered.filesByScale.get(wantedScale) ?? discovered.filesByScale.get(discovered.scales[0]);
          } else if (existsSync2(candidate)) {
            fileToServe = candidate;
          }
          if (fileToServe && existsSync2(fileToServe)) {
            const ext = extname2(fileToServe).toLowerCase();
            res.statusCode = 200;
            res.setHeader("Content-Type", MIME_BY_EXT[ext] ?? "application/octet-stream");
            res.setHeader("Cache-Control", "no-cache");
            res.end(readFileSync2(fileToServe));
            return;
          }
          res.statusCode = 404;
          res.end(`Asset not found: ${pathname}`);
          return;
        }
        if (pathname.endsWith(".bundle") || pathname.endsWith(".map")) {
          const platform = parsed.searchParams.get("platform") === "ios" ? "ios" : "android";
          try {
            const bundler = getBundler(server2, platform);
            const result = await bundler.buildBundle();
            res.statusCode = 200;
            res.setHeader("X-React-Native-Project-Root", root);
            if (pathname.endsWith(".map")) {
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(result.map);
            } else {
              res.setHeader("Content-Type", "application/javascript; charset=utf-8");
              res.end(result.code);
              console.log(`  [expo-svelte:${platform}] bundled ${result.moduleCount} modules in ${Math.round(result.buildMs)}ms`);
            }
          } catch (error) {
            const err = error;
            console.error(`  [expo-svelte:${platform}] bundle error:
${err.message}`);
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ type: "TransformError", message: err.message }));
          }
          return;
        }
        next();
      });
    }
  };
  const server = await withViteSafeErrorCapture(async () => {
    const loaded = await loadVite(root);
    return loaded.createServer({
      root,
      configFile: false,
      logLevel: "warn",
      server: {
        port,
        strictPort: true,
        host,
        hmr: false,
        watch: {
          ignored: ["**/.expo-svelte/**", "**/android/build/**", "**/ios/build/**", "**/ios/Pods/**"]
        }
      },
      environments,
      plugins: [...userPlugins.pre, ...allPlugins, ...userPlugins.normal, devProtocolPlugin, ...userPlugins.post]
    });
  });
  await server.listen();
  const address = server.httpServer?.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    reloadAll() {
      for (const platform of platforms) broadcast(platform, { type: "reload" });
    },
    bundlerFor(platform) {
      return getBundler(server, platform);
    },
    async close() {
      hmrWss.close();
      for (const endpoint of Object.values(devMiddlewareEndpoints)) endpoint.close();
      await server.close();
    }
  };
}
export {
  startNativeDevServer
};

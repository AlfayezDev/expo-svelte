import {
  classifySelector,
  convertDeclaration,
  emptyResult,
  evaluate,
  isEmptyResult,
  parseCss,
  splitTop
} from "./chunk-NWYXVPPQ.js";
import {
  classesTableFile,
  unrefTimer,
  watchTree
} from "./chunk-VEMDTVCM.js";
import {
  packageRoot,
  sourceFile
} from "./chunk-VV3FTVYI.js";

// src/css/build.ts
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

// src/css/convert.ts
function combine(a, b) {
  const out = { ...a };
  if (b.scheme !== void 0) {
    if (out.scheme !== void 0 && out.scheme !== b.scheme) return null;
    out.scheme = b.scheme;
  }
  if (b.platform !== void 0) {
    if (out.platform !== void 0 && out.platform !== b.platform) return null;
    out.platform = b.platform;
  }
  if (b.minWidth !== void 0) out.minWidth = Math.max(out.minWidth ?? 0, b.minWidth);
  if (b.maxWidth !== void 0) out.maxWidth = Math.min(out.maxWidth ?? Number.POSITIVE_INFINITY, b.maxWidth);
  if (out.minWidth !== void 0 && out.maxWidth !== void 0 && out.minWidth >= out.maxWidth) return null;
  return out;
}
function narrow(base, prelude, remPx) {
  let when = base;
  const queries = splitTop(prelude.toLowerCase(), ",");
  if (queries.length !== 1) return { error: `media query list ${prelude} is not supported` };
  const text = queries[0].replace(/^only\s+/, "");
  if (/^not\s/.test(text)) return { error: `@media ${prelude} is not supported` };
  for (const part of text.split(/\s+and\s+/)) {
    const word = part.trim();
    if (word === "all" || word === "screen") continue;
    const feature = /^\((.*)\)$/.exec(word);
    if (!feature) return { error: `media type ${word} is not supported` };
    const next = parseFeature(feature[1].trim(), remPx);
    if ("error" in next) return next;
    when = when === null ? null : combine(when, next.when);
  }
  return { when };
}
function pixels(text, remPx) {
  const q = evaluate(text, remPx);
  if ("error" in q) return null;
  const dims = Object.keys(q.q).filter((k) => q.q[k] !== 0);
  if (dims.length === 0) return 0;
  return dims.length === 1 && dims[0] === "px" ? q.q.px : null;
}
function parseFeature(feature, remPx) {
  const unsupported = { error: `media feature (${feature}) is not supported` };
  const scheme = /^prefers-color-scheme\s*:\s*(dark|light)$/.exec(feature);
  if (scheme) return { when: { scheme: scheme[1] } };
  const platform = /^platform\s*:\s*(ios|android)$/.exec(feature);
  if (platform) return { when: { platform: platform[1] } };
  const legacy = /^(min|max)-width\s*:\s*(.+)$/.exec(feature);
  if (legacy) {
    const px = pixels(legacy[2], remPx);
    if (px === null) return unsupported;
    return { when: legacy[1] === "min" ? { minWidth: px } : { maxWidth: px } };
  }
  const double = /^(.+?)\s*(<=|<)\s*width\s*(<=|<)\s*(.+)$/.exec(feature);
  if (double) {
    const low = pixels(double[1], remPx);
    const high = pixels(double[4], remPx);
    return low === null || high === null ? unsupported : { when: { minWidth: low, maxWidth: high } };
  }
  const feat = /^width\s*(>=|<=|>|<)\s*(.+)$/.exec(feature);
  if (feat) {
    const px = pixels(feat[2], remPx);
    if (px === null) return unsupported;
    return { when: feat[1] === ">=" || feat[1] === ">" ? { minWidth: px } : { maxWidth: px } };
  }
  const reversed = /^(.+?)\s*(>=|<=|>|<)\s*width$/.exec(feature);
  if (reversed) {
    const px = pixels(reversed[1], remPx);
    if (px === null) return unsupported;
    return { when: reversed[2] === "<=" || reversed[2] === "<" ? { minWidth: px } : { maxWidth: px } };
  }
  return unsupported;
}
function supportsColorMix(prelude) {
  return /^\(\s*color\s*:\s*color-mix\(.*\)\s*\)$/i.test(prelude.trim());
}
function inlineSupports(items) {
  return items.flatMap((item) => item.kind === "at" && item.name === "supports" && item.body !== null && supportsColorMix(item.prelude) ? inlineSupports(item.body) : [item]);
}
var SILENT_AT_RULES = /* @__PURE__ */ new Set(["property", "keyframes", "font-face", "import", "charset", "namespace", "page", "counter-style", "font-palette-values", "font-feature-values", "view-transition"]);
var Converter = class {
  constructor(remPx) {
    this.remPx = remPx;
  }
  remPx;
  layers = /* @__PURE__ */ new Map();
  themeVars = /* @__PURE__ */ new Map();
  propertyDefaults = /* @__PURE__ */ new Map();
  pending = [];
  unsupported = [];
  seen = /* @__PURE__ */ new Set();
  seq = 0;
  run(css) {
    const items = parseCss(css);
    this.registerLayers(items, null);
    this.collect(items, { layer: null, when: {}, blocked: null });
    this.emit(items, { layer: null, when: {}, blocked: null });
    return { table: this.table(), unsupported: this.unsupported };
  }
  // Layers: ranked by the first time a name appears, in a statement or a block.
  registerLayers(items, parent) {
    for (const item of items) {
      if (item.kind === "at" && item.name === "layer") {
        const names = splitTop(item.prelude, ",").filter((name) => name !== "");
        for (const name of names) {
          const qualified = parent === null ? name : `${parent}.${name}`;
          if (!this.layers.has(qualified)) this.layers.set(qualified, this.layers.size);
          if (item.body !== null && names.length === 1) this.registerLayers(item.body, qualified);
        }
      } else if (item.kind === "at" && item.body !== null) this.registerLayers(item.body, parent);
      else if (item.kind === "rule") this.registerLayers(item.body, parent);
    }
  }
  rank(layer, important) {
    if (important) return this.layers.size + 1;
    return layer === null ? this.layers.size : this.layers.get(layer) ?? this.layers.size;
  }
  /** The layer a `@layer` block puts its rules in (an anonymous block stays in the layer around it). */
  qualify(layer, prelude) {
    if (prelude === "") return layer;
    return layer === null ? prelude : `${layer}.${prelude}`;
  }
  // --- Pass 1: variables ---------------------------------------------------------------------------------------------------
  /** Theme variables (`:root`, `:host`), `@property` initial values and the `@layer properties` defaults. */
  collect(items, ctx) {
    for (const item of items) {
      if (item.kind === "at") {
        if (item.name === "layer" && item.body !== null) this.collect(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
        else if (item.name === "property") this.collectProperty(item);
        else if (item.name === "media" && item.body !== null) {
          const media = narrow(ctx.when, item.prelude, this.remPx);
          if (!("error" in media) && media.when !== null) this.collect(item.body, { ...ctx, when: media.when });
        } else if (item.name === "supports" && item.body !== null) {
          if (supportsColorMix(item.prelude) || ctx.layer === "properties") this.collect(item.body, ctx);
        }
      } else if (item.kind === "rule") this.collectRule(item.selector, item.body, ctx);
    }
  }
  collectProperty(item) {
    const initial = item.body?.find((i) => i.kind === "decl" && i.property === "initial-value");
    if (initial !== void 0) this.propertyDefaults.set(item.prelude.trim(), initial.value);
  }
  collectRule(selector, body, ctx) {
    const parts = splitTop(selector, ",").map((part) => classifySelector(part));
    if (ctx.layer === "properties") {
      for (const decl of inlineSupports(body)) {
        if (decl.kind !== "decl" || !decl.property.startsWith("--")) continue;
        if (decl.value.trim() === "initial") this.propertyDefaults.delete(decl.property);
        else this.propertyDefaults.set(decl.property, decl.value);
      }
      return;
    }
    if (!parts.some((part) => part.kind === "root")) return;
    this.collectRootBody(body, ctx);
  }
  collectRootBody(body, ctx) {
    for (const item of inlineSupports(body)) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) continue;
        if (ctx.when.minWidth !== void 0 || ctx.when.maxWidth !== void 0 || ctx.when.platform !== void 0) continue;
        const defs = this.themeVars.get(item.property) ?? [];
        defs.push({ value: item.value, scheme: ctx.when.scheme, rank: this.rank(ctx.layer, item.important), seq: this.seq++ });
        this.themeVars.set(item.property, defs);
      } else if (item.kind === "at" && item.name === "media" && item.body !== null) {
        const media = narrow(ctx.when, item.prelude, this.remPx);
        if (!("error" in media) && media.when !== null) this.collectRootBody(item.body, { ...ctx, when: media.when });
      }
    }
  }
  // --- Pass 2: classes -----------------------------------------------------------------------------------------------------
  emit(items, ctx) {
    for (const item of items) {
      if (item.kind === "decl") continue;
      if (item.kind === "rule") this.emitRule(item.selector, item.body, ctx);
      else if (item.body === null || SILENT_AT_RULES.has(item.name)) continue;
      else if (item.name === "layer") this.emit(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
      else if (item.name === "media") {
        const media = narrow(ctx.when, item.prelude, this.remPx);
        if ("error" in media) this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@media", reason: media.error } });
        else if (media.when !== null) this.emit(item.body, { ...ctx, when: media.when });
      } else if (item.name === "supports") {
        if (supportsColorMix(item.prelude)) this.emit(item.body, ctx);
        else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@supports", reason: `@supports ${item.prelude} is not supported` } });
      } else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: `@${item.name}`, reason: `@${item.name} is not supported` } });
    }
  }
  report(className, property, reason) {
    const key = `${className}\0${property}\0${reason}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.unsupported.push({ className, property, reason });
  }
  /** What to say about a selector the table cannot hold; element selectors in Tailwind's own layers are not classes and not worth a word. */
  reportSelector(sel, part, ctx) {
    if (sel.className === null) {
      if (ctx.layer === "theme" || ctx.layer === "base" || ctx.layer === "properties") return;
      this.report(part.trim(), "selector", sel.reason);
      return;
    }
    this.report(sel.className, "selector", sel.reason);
  }
  emitRule(selector, body, ctx) {
    for (const part of splitTop(selector, ",")) {
      const sel = classifySelector(part);
      if (sel.kind === "root") continue;
      if (sel.kind === "unsupported") this.reportSelector(sel, part, ctx);
      else if (ctx.blocked !== null) this.report(sel.className, ctx.blocked.property, ctx.blocked.reason);
      else this.emitBody(sel.className, part.trim(), body, ctx, /* @__PURE__ */ new Map());
    }
  }
  /** The rules of one class from a rule body: its declarations in runs, a nested block ending the run before it. */
  emitBody(className, selector, body, ctx, inherited) {
    const items = inlineSupports(body);
    const own = new Map(inherited);
    for (const item of items) if (item.kind === "decl" && item.property.startsWith("--")) own.set(item.property, item.value);
    if (items.length > 0 && items.every((item) => item.kind === "decl" && item.property.startsWith("--"))) {
      this.report(className, [...new Set(items.map((item) => item.property))].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
    }
    let run = [];
    const flush = () => {
      if (run.length > 0) this.emitDeclarations(className, run, ctx, own);
      run = [];
    };
    for (const item of items) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) run.push(item);
        continue;
      }
      flush();
      this.emitNested(className, selector, item, ctx, own);
    }
    flush();
  }
  emitNested(className, selector, item, ctx, own) {
    if (item.kind === "rule") {
      for (const part of splitTop(item.selector, ",")) {
        const full = part.includes("&") ? part.replaceAll("&", selector) : `${selector} ${part}`;
        const sel = classifySelector(full);
        if (sel.kind === "class") this.emitBody(sel.className, full.trim(), item.body, ctx, own);
        else if (sel.kind === "unsupported") this.report(sel.className ?? className, "selector", sel.reason);
      }
      return;
    }
    if (item.body === null || SILENT_AT_RULES.has(item.name)) return;
    if (item.name === "layer") this.emitBody(className, selector, item.body, ctx, own);
    else if (item.name === "media") {
      const media = narrow(ctx.when, item.prelude, this.remPx);
      if ("error" in media) this.report(className, "@media", media.error);
      else if (media.when !== null) this.emitBody(className, selector, item.body, { ...ctx, when: media.when }, own);
    } else this.report(className, `@${item.name}`, `@${item.name} ${item.prelude} is not supported`);
  }
  /** Converts one run of declarations (normal ones, then the `!important` ones above every layer) into rules, once per scheme the values depend on. */
  emitDeclarations(className, decls, ctx, own) {
    for (const important of [false, true]) {
      const group = decls.filter((decl) => decl.important === important);
      if (group.length === 0) continue;
      const seq = this.seq++;
      const rank = this.rank(ctx.layer, important);
      const results = this.resultsFor(className, group, ctx.when.scheme, own);
      for (const { scheme, result } of results) {
        if (isEmptyResult(result)) continue;
        const when = { ...ctx.when, ...scheme !== void 0 ? { scheme } : {} };
        const rule = { ...Object.keys(when).length > 0 ? { when } : {}, style: result.style };
        if (Object.keys(result.dynamic).length > 0) rule.dynamic = result.dynamic;
        if (Object.keys(result.fontRelative).length > 0) rule.fontRelative = result.fontRelative;
        this.pending.push({ className, rank, seq, rule });
      }
    }
  }
  /**
   * The declarations' style under each scheme they could apply in: one result when no variable they read has a light/dark pair
   * (or the rule is already in a scheme), two when some does and the styles differ.
   */
  resultsFor(className, decls, scheme, own) {
    if (scheme !== void 0) return [{ result: this.evaluateDecls(className, decls, scheme, own).result }];
    const light = this.evaluateDecls(className, decls, "light", own);
    if (!light.dependsOnScheme) return [{ result: light.result }];
    const dark = this.evaluateDecls(className, decls, "dark", own);
    if (JSON.stringify(light.result) === JSON.stringify(dark.result)) return [{ result: light.result }];
    return [
      { scheme: "light", result: light.result },
      { scheme: "dark", result: dark.result }
    ];
  }
  evaluateDecls(className, decls, scheme, own) {
    let dependsOnScheme = false;
    const lookup = (name) => {
      const mine = own.get(name);
      if (mine !== void 0) return mine.trim() === "initial" ? void 0 : { value: mine, source: "own" };
      const defs = this.themeVars.get(name);
      if (defs !== void 0) {
        if (defs.some((def) => def.scheme !== void 0)) dependsOnScheme = true;
        const applicable = defs.filter((def) => def.scheme === void 0 || def.scheme === scheme);
        const best = applicable.reduce((a, b) => a === void 0 || b.rank > a.rank || b.rank === a.rank && b.seq > a.seq ? b : a, void 0);
        if (best !== void 0) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(name);
      return fallback === void 0 ? void 0 : { value: fallback, source: "default" };
    };
    const result = emptyResult();
    for (const decl of decls) convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup }, result, (property, reason) => this.report(className, property, reason));
    return { result, dependsOnScheme };
  }
  // --- Output --------------------------------------------------------------------------------------------------------------
  /** Orders the rules by layer, then source (the light and dark twins of one rule share a place), and groups them by class. */
  table() {
    const sorted = [...this.pending].sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    const classes = /* @__PURE__ */ new Map();
    let order = 0;
    let last = "";
    for (const { className, rank, seq, rule } of sorted) {
      const key = `${rank}:${seq}`;
      if (key !== last) order++;
      last = key;
      const rules = classes.get(className) ?? [];
      rules.push({ order, ...rule });
      classes.set(className, rules);
    }
    return { version: 1, classes: Object.fromEntries(classes) };
  }
};
function convertCss(css, options = {}) {
  return new Converter(options.remPx ?? 16).run(css);
}

// src/css/build.ts
var TAILWIND_VERSION = "4.3.5";
var SOURCE_EXTENSIONS = /* @__PURE__ */ new Set([".svelte", ".ts", ".js"]);
var SKIPPED_DIRECTORIES = /* @__PURE__ */ new Set(["node_modules", ".expo-svelte"]);
var LONGEST_CANDIDATE = 300;
function sourceFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const item of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const path = join(directory, item.name);
      if (item.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(item.name)) walk(path);
      } else if (SOURCE_EXTENSIONS.has(extname(item.name))) files.push(path);
    }
  };
  if (existsSync(join(root, "src"))) walk(join(root, "src"));
  return files;
}
var isClassCharacter = (code) => code >= 48 && code <= 58 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 45 || code === 95 || code === 47 || code === 46 || code === 37 || code === 35 || code === 33 || code === 64 || code === 42 || code === 40 || code === 41;
function closingBracket(source, start) {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code === 91) depth++;
    else if (code === 93 && --depth === 0) return index + 1;
    else if (code === 32 || code === 34 || code === 96 || code === 10 || code === 13 || code === 9) return -1;
  }
  return -1;
}
function candidatesIn(source, into = /* @__PURE__ */ new Set()) {
  let index = 0;
  while (index < source.length) {
    const start = index;
    while (index < source.length) {
      const code = source.charCodeAt(index);
      if (isClassCharacter(code)) index++;
      else if (code === 91) {
        const end = closingBracket(source, index);
        if (end < 0) break;
        index = end;
      } else break;
    }
    if (index === start) {
      index++;
      continue;
    }
    const token = source.slice(start, index);
    if (token.length > LONGEST_CANDIDATE) continue;
    into.add(token);
    if (token.startsWith("class:")) into.add(token.slice("class:".length));
    const trimmed = token.replace(/[:.]+$/, "");
    if (trimmed !== token && trimmed !== "") into.add(trimmed);
  }
  return into;
}
function candidatesOf(root) {
  const candidates = /* @__PURE__ */ new Set();
  for (const file of sourceFiles(root)) candidatesIn(readFileSync(file, "utf8"), candidates);
  return [...candidates].sort();
}
function loadTailwind(root) {
  const fromApp = createRequire(join(root, "package.json"));
  const install = `pnpm add -D tailwindcss@${TAILWIND_VERSION}`;
  let directory;
  let manifest;
  try {
    const manifestFile = fromApp.resolve("tailwindcss/package.json");
    directory = dirname(manifestFile);
    manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  } catch (error) {
    throw new Error(`expo-svelte: the css option needs Tailwind CSS in the app: ${install} (${error.message.split("\n")[0]})`, { cause: error });
  }
  if (!manifest.version?.startsWith("4.")) throw new Error(`expo-svelte: the css option needs Tailwind CSS 4, the app has ${manifest.version ?? "an unknown version"}: ${install}`);
  return { tailwind: fromApp("tailwindcss"), directory };
}
function exportedStylesheet(exports, key) {
  const pick = (target) => {
    if (typeof target === "string") return target;
    if (target === null || typeof target !== "object") return void 0;
    const conditions = target;
    for (const condition of ["style", "import", "require", "default"]) {
      const found = pick(conditions[condition]);
      if (found !== void 0) return found;
    }
    return void 0;
  };
  if (exports === null || typeof exports !== "object" || Array.isArray(exports)) return key === "." ? pick(exports) : void 0;
  const entries = exports;
  return Object.keys(entries).some((name) => name.startsWith(".")) ? pick(entries[key]) : key === "." ? pick(entries) : void 0;
}
function packageStylesheet(id, base) {
  const name = id.startsWith("@") ? id.split("/").slice(0, 2).join("/") : id.split("/")[0];
  const subpath = id.slice(name.length);
  for (let directory = base; ; directory = dirname(directory)) {
    const packageDirectory = join(directory, "node_modules", name);
    const manifestFile = join(packageDirectory, "package.json");
    if (existsSync(manifestFile)) {
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
      let target;
      if (subpath === "") target = exportedStylesheet(manifest.exports, ".") ?? manifest.style ?? (manifest.main?.endsWith(".css") ? manifest.main : void 0);
      else {
        for (const file of [join(packageDirectory, subpath), join(packageDirectory, `${subpath}.css`)]) if (existsSync(file) && statSync(file).isFile()) return file;
        target = exportedStylesheet(manifest.exports, `.${subpath}`);
      }
      return target === void 0 ? void 0 : resolve(packageDirectory, target);
    }
    if (dirname(directory) === directory) return void 0;
  }
}
function stylesheetLoader(tailwindDirectory, read) {
  return async (id, base) => {
    let file;
    if (id === "tailwindcss") file = join(tailwindDirectory, "index.css");
    else if (id.startsWith("tailwindcss/")) file = join(tailwindDirectory, `${id.slice("tailwindcss/".length).replace(/\.css$/, "")}.css`);
    else if (id.startsWith(".") || isAbsolute(id)) file = resolve(base, id);
    else {
      const next = resolve(base, id);
      file = existsSync(next) && statSync(next).isFile() ? next : packageStylesheet(id, base);
      if (file === void 0) {
        try {
          file = createRequire(join(base, "noop.js")).resolve(id);
        } catch (error) {
          throw new Error(`expo-svelte: cannot resolve @import "${id}" from ${base}: ${error.message.split("\n")[0]}`, { cause: error });
        }
        if (!file.endsWith(".css")) throw new Error(`expo-svelte: cannot resolve @import "${id}" from ${base}: ${id} has no CSS file (a "style" export condition or field, or a .css file)`);
      }
    }
    let content;
    try {
      content = readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`expo-svelte: cannot read @import "${id}" from ${base}: ${error.code ?? error.message}`, { cause: error });
    }
    read.add(file);
    return { path: file, base: dirname(file), content };
  };
}
var noPlugin = Object.assign(() => ({ handler: () => {
} }), { __isOptionsFunction: true });
function tableSource(table) {
  const lines = (entries) => Object.entries(entries).map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`);
  const block = (name, entries) => entries.length === 0 ? "" : `  ${JSON.stringify(name)}: {
    ${entries.join(",\n    ")}
  },
`;
  return `// Generated by expo-svelte (the css option of withExpoSvelte): the classes of the app's CSS as React Native styles.
import type Table from "expo-svelte/classes-table";

export default {
  "version": ${JSON.stringify(table.version)},
${block("classes", lines(table.classes)) || '  "classes": {},\n'}${block("unsupported", lines(table.unsupported ?? {}))}} as typeof Table;
`;
}
function unsupportedReasons(unsupported) {
  const reasons = /* @__PURE__ */ new Map();
  for (const { className, property, reason } of unsupported) {
    const line = `${property}: ${reason}`;
    const lines = reasons.get(className) ?? [];
    if (!lines.includes(line)) lines.push(line);
    reasons.set(className, lines);
  }
  return Object.fromEntries([...reasons].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([className, lines]) => [className, lines.join("; ")]));
}
function writeIfChanged(file, content) {
  let current;
  try {
    current = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current === content) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return true;
}
var built = /* @__PURE__ */ new Map();
function inputsOf(candidates, entry, stylesheets) {
  const hash = createHash("sha256");
  hash.update(candidates.join("\n"));
  for (const sheet of /* @__PURE__ */ new Set([entry, ...stylesheets])) {
    hash.update("\0");
    try {
      hash.update(readFileSync(sheet));
    } catch {
      hash.update("missing");
    }
  }
  return hash.digest("hex");
}
async function buildClasses(options) {
  const root = resolve(options.root);
  const entry = resolve(root, options.css);
  const file = join(root, ".expo-svelte", classesTableFile(options.variant));
  if (!existsSync(entry)) throw new Error(`expo-svelte: the css option names ${options.css}, which is not a file (relative to ${root})`);
  const candidates = candidatesOf(root);
  const previous = built.get(file);
  const inputs = inputsOf(candidates, entry, previous?.result.stylesheets ?? []);
  if (previous !== void 0 && previous.inputs === inputs && existsSync(file)) return { ...previous.result, changed: false };
  const { tailwind, directory } = loadTailwind(root);
  const read = /* @__PURE__ */ new Set([entry]);
  const skipped = /* @__PURE__ */ new Set();
  const compiler = await tailwind.compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    from: entry,
    loadStylesheet: stylesheetLoader(directory, read),
    loadModule: async (id, base, hint) => {
      skipped.add(`@${hint} "${id}"`);
      return { path: id, base, module: hint === "plugin" ? noPlugin : {} };
    }
  });
  const { table, unsupported } = (options.convert ?? convertCss)(compiler.build(candidates));
  const reasons = unsupportedReasons(unsupported);
  const written = Object.keys(reasons).length === 0 ? table : { ...table, unsupported: { ...table.unsupported, ...reasons } };
  const result = { file, changed: writeIfChanged(file, tableSource(written)), unsupported, stylesheets: [...read], skipped: [...skipped] };
  built.set(file, { inputs: inputsOf(candidates, entry, result.stylesheets), result });
  return result;
}
function buildClassesSync(options) {
  const root = resolve(options.root);
  const entry = resolve(root, options.css);
  const file = join(root, ".expo-svelte", classesTableFile(options.variant));
  const previous = built.get(file);
  const candidates = candidatesOf(root);
  const inputs = existsSync(entry) ? inputsOf(candidates, entry, previous?.result.stylesheets ?? []) : "";
  if (previous !== void 0 && previous.inputs === inputs && existsSync(file)) return { ...previous.result, changed: false };
  const cli = process.versions.bun !== void 0 && import.meta.filename.endsWith(".ts") ? sourceFile("cli.ts") : join(packageRoot, "dist/node/cli.js");
  const run = spawnSync(process.execPath, [cli, "css", options.css, "--variant", options.variant, "--json"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (run.error) throw new Error(`expo-svelte: could not run the CSS build (${run.error.message})`, { cause: run.error });
  if (run.status !== 0) throw new Error(run.stderr.trim() || `expo-svelte: the CSS build exited with ${run.status}`);
  const result = JSON.parse(run.stdout);
  built.set(file, { inputs: inputsOf(candidates, entry, result.stylesheets), result });
  return result;
}
var reported = /* @__PURE__ */ new Set();
function reportUnsupported(unsupported, development = process.env.NODE_ENV === "development") {
  if (!development) return;
  const before = reported.size;
  for (const { className } of unsupported) reported.add(className);
  if (reported.size === before) return;
  const count = reported.size;
  console.warn(`expo-svelte: ${count} ${count === 1 ? "class the sources mention is" : "classes the sources mention are"} not supported on native; a class that is used warns when it renders`);
}
var reportedSkipped = /* @__PURE__ */ new Set();
function resetReports() {
  reported.clear();
  reportedSkipped.clear();
}
function reportSkipped(skipped) {
  const fresh = skipped.filter((line) => !reportedSkipped.has(line));
  if (fresh.length === 0) return;
  for (const line of fresh) reportedSkipped.add(line);
  console.warn(`expo-svelte: plugins and JS config do not apply on native: ${fresh.join(", ")} ${fresh.length === 1 ? "is" : "are"} ignored`);
}
function watchClasses(options, stylesheets = [], debounceMs = 100) {
  const root = resolve(options.root);
  const source = join(root, "src");
  const watchers = /* @__PURE__ */ new Map();
  let timer;
  let running = Promise.resolve();
  let closed = false;
  const watchDirectory = (directory, recursive) => {
    if (closed || watchers.has(directory) || !existsSync(directory)) return;
    const watcher = watch(directory, { recursive }, schedule);
    watcher.unref();
    watchers.set(directory, watcher);
  };
  const followStylesheets = (files) => {
    for (const directory of new Set(files.map((file) => dirname(file))))
      if (!directory.split(sep).includes("node_modules") && relative(source, directory).startsWith("..")) watchDirectory(directory, false);
  };
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(rebuild, debounceMs);
    unrefTimer(timer);
  }
  const rebuild = () => {
    running = running.then(async () => {
      if (closed) return;
      try {
        const result = await buildClasses(options);
        reportSkipped(result.skipped);
        reportUnsupported(result.unsupported);
        followStylesheets(result.stylesheets);
      } catch (error) {
        console.error(error);
      }
    });
  };
  const tree = watchTree(source, schedule, { debounceMs: 0, skip: (name) => SKIPPED_DIRECTORIES.has(name) });
  followStylesheets([resolve(root, options.css), ...stylesheets]);
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      tree.close();
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    }
  };
}

export {
  TAILWIND_VERSION,
  sourceFiles,
  candidatesIn,
  candidatesOf,
  unsupportedReasons,
  buildClasses,
  buildClassesSync,
  reportUnsupported,
  resetReports,
  reportSkipped,
  watchClasses
};

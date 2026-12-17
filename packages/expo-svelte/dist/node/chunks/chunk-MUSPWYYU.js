import {
  convertCss
} from "./chunk-JU34VD7Y.js";
import {
  classesTableFile
} from "./chunk-N4LYWA6A.js";

// src/css/build.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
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
  const varsBlock = table.vars === void 0 ? "" : `  "vars": ${JSON.stringify(table.vars)},
`;
  return `// Generated by expo-svelte (the css option of withExpoSvelte): the classes of the app's CSS as React Native styles.
import type Table from "expo-svelte/classes-table";

export default {
  "version": ${JSON.stringify(table.version)},
${block("classes", lines(table.classes)) || '  "classes": {},\n'}${block("keyframes", lines(table.keyframes ?? {}))}${varsBlock}${block("fontRanges", lines(table.fontRanges ?? {}))}${block("unsupported", lines(table.unsupported ?? {}))}} as typeof Table;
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
function inputsOf(candidates, entry, stylesheets, includeUnsupported, continuousCorners) {
  const hash = createHash("sha256");
  hash.update(includeUnsupported ? "1\0" : "0\0");
  hash.update(continuousCorners ? "1\0" : "0\0");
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
  const includeUnsupported = options.includeUnsupported ?? true;
  const continuousCorners = options.continuousCorners === true;
  const previous = built.get(file);
  const inputs = inputsOf(candidates, entry, previous?.result.stylesheets ?? [], includeUnsupported, continuousCorners);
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
  const { table, unsupported } = (options.convert ?? convertCss)(compiler.build(candidates), continuousCorners ? { continuousCorners: true } : void 0);
  const reasons = includeUnsupported ? unsupportedReasons(unsupported) : {};
  const written = Object.keys(reasons).length === 0 ? table : { ...table, unsupported: { ...table.unsupported, ...reasons } };
  const result = { file, changed: writeIfChanged(file, tableSource(written)), unsupported, stylesheets: [...read], skipped: [...skipped] };
  built.set(file, { inputs: inputsOf(candidates, entry, result.stylesheets, includeUnsupported, continuousCorners), result });
  return result;
}

export {
  TAILWIND_VERSION,
  sourceFiles,
  candidatesIn,
  candidatesOf,
  unsupportedReasons,
  buildClasses
};

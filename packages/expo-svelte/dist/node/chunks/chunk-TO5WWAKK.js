// src/doctor/resolve.ts
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
function readerFor(directory) {
  return {
    read(path) {
      try {
        return readFileSync(join(directory, path), "utf8");
      } catch {
        return void 0;
      }
    },
    list(path) {
      try {
        return readdirSync(join(directory, path));
      } catch {
        return [];
      }
    }
  };
}
function readJson(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function findPackage(name, from) {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    const candidate = join(basename(directory) === "node_modules" ? directory : join(directory, "node_modules"), name);
    const json = readJson(join(candidate, "package.json"));
    if (json && typeof json.version === "string") return { name, version: json.version, directory: realpathSync(candidate), json };
    if (dirname(directory) === directory) return void 0;
  }
}
function findUp(file, from) {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    if (existsSync(join(directory, file))) return directory;
    if (dirname(directory) === directory) return void 0;
  }
}

// src/doctor/integration.ts
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
var VITE_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"];
var APP_CONFIG_FILES = ["app.config.ts", "app.config.js", "app.config.cjs", "app.config.mjs", "app.config.mts", "app.config.cts"];
function withoutJsComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}
var firstExisting = (root, names) => names.find((name) => existsSync2(join2(root, name)));
function viteFinding(appRoot) {
  const file = firstExisting(appRoot, VITE_FILES);
  if (!file) return { state: "no-file" };
  const code = withoutJsComments(readFileSync2(join2(appRoot, file), "utf8"));
  return { state: /\bexpoSvelte\b/.test(code) ? "found" : "unclear", file };
}
var pluginName = (entry) => typeof entry === "string" ? entry : Array.isArray(entry) && typeof entry[0] === "string" ? entry[0] : void 0;
function expoPluginFinding(appRoot, library) {
  const names = [library, `${library}/app.plugin`, `${library}/app.plugin.js`];
  const removed = `${library}/expo`;
  const json = firstExisting(appRoot, ["app.json"]);
  const code = firstExisting(appRoot, APP_CONFIG_FILES);
  const parsed = json ? readJson(join2(appRoot, json)) : void 0;
  const expo = parsed?.expo ?? parsed;
  const plugins = Array.isArray(expo?.plugins) ? expo.plugins : [];
  const listedInJson = (name) => plugins.some((entry) => pluginName(entry) === name);
  const source = code ? withoutJsComments(readFileSync2(join2(appRoot, code), "utf8")) : "";
  const namedInCode = (name) => ['"', "'", "`"].some((quote) => source.includes(`${quote}${name}${quote}`));
  if (json && listedInJson(removed)) return { state: "removed", file: json, name: removed };
  if (code && namedInCode(removed)) return { state: "removed", file: code, name: removed };
  const listed = json ? names.find(listedInJson) : void 0;
  if (listed) return { state: "found", file: json, name: listed };
  if (code) {
    const named = names.find(namedInCode);
    return named ? { state: "found", file: code, name: named } : { state: "unclear", file: code };
  }
  return json ? { state: "absent", file: json } : { state: "no-file" };
}
var record = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
function appJson(appRoot, library) {
  const file = firstExisting(appRoot, ["app.json"]);
  const parsed = file ? readJson(join2(appRoot, file)) : void 0;
  if (!file || !parsed) return void 0;
  const expo = record(parsed.expo ?? parsed);
  const names = [library, `${library}/app.plugin`, `${library}/app.plugin.js`];
  const entry = (Array.isArray(expo.plugins) ? expo.plugins : []).find((candidate) => names.includes(pluginName(candidate) ?? ""));
  return { file, expo, plugin: entry === void 0 ? void 0 : record(Array.isArray(entry) ? entry[1] : void 0) };
}
var codeConfig = (appRoot) => firstExisting(appRoot, APP_CONFIG_FILES);

export {
  readerFor,
  readJson,
  findPackage,
  findUp,
  withoutJsComments,
  viteFinding,
  expoPluginFinding,
  record,
  appJson,
  codeConfig
};

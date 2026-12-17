import {
  sourceDirectory
} from "./chunk-VV3FTVYI.js";

// src/remote/kit.ts
import { createRequire } from "node:module";
import { dirname } from "node:path";
var require2 = createRequire(import.meta.url);
var kitRootCache;
function findKitRoot() {
  if (kitRootCache === void 0) {
    try {
      kitRootCache = dirname(require2.resolve("@sveltejs/kit/package.json"));
    } catch {
      kitRootCache = null;
    }
  }
  return kitRootCache;
}
function kitMissingMessage(what) {
  return `${what} needs \`@sveltejs/kit\`, which is not installed (an optional peer dependency of expo-svelte: only remote functions and the web target use it). Install the version the package was written against: \`pnpm add @sveltejs/kit@3.4.0\`, and copy its patch (README, "Apply the patches").`;
}
function kitRoot(what = "The remote function runtime (`expo-svelte/remote`)") {
  const found = findKitRoot();
  if (found === null) throw new Error(kitMissingMessage(what));
  return found;
}

// src/compile-options.ts
import { realpathSync } from "node:fs";
import { sep } from "node:path";
var RUNES_ENVIRONMENT_VARIABLE = "EXPO_SVELTE_RUNES";
function runesDefaultEnabled(env = process.env) {
  return !/^(?:0|false|off|no)$/i.test(env[RUNES_ENVIRONMENT_VARIABLE]?.trim() ?? "");
}
var ASYNC_ENVIRONMENT_VARIABLE = "EXPO_SVELTE_ASYNC";
function asyncEnabled(env = process.env) {
  return /^(?:1|true|on|yes)$/i.test(env[ASYNC_ENVIRONMENT_VARIABLE]?.trim() ?? "");
}
var IN_NODE_MODULES = /(?:^|[\\/])node_modules[\\/]/;
var ownSources = sourceDirectory + sep;
function isLibrarySource(filename) {
  if (filename.startsWith(ownSources)) return true;
  if (!IN_NODE_MODULES.test(filename)) return false;
  try {
    return realpathSync(filename).startsWith(ownSources);
  } catch {
    return false;
  }
}
function runesOption(filename, enabled = runesDefaultEnabled()) {
  if (isLibrarySource(filename)) return true;
  if (!enabled || IN_NODE_MODULES.test(filename)) return void 0;
  return true;
}
function matchesPackage(filename, packages) {
  if (!packages || packages.length === 0) return false;
  if (!IN_NODE_MODULES.test(filename)) return false;
  const normalized = filename.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/node_modules/");
  if (idx === -1) return false;
  const tail = normalized.slice(idx + "/node_modules/".length);
  return packages.some((pkg) => tail === pkg || tail.startsWith(`${pkg}/`));
}
function lowersHtml(filename, lowerPackages) {
  if (isLibrarySource(filename)) return false;
  if (!IN_NODE_MODULES.test(filename)) return true;
  return matchesPackage(filename, lowerPackages);
}
var CUSTOM_RENDERER = "expo-svelte/renderer";
function componentOptions(filename, enabled = runesDefaultEnabled(), async = asyncEnabled()) {
  return {
    filename,
    dev: false,
    css: "external",
    runes: runesOption(filename, enabled),
    experimental: { customRenderer: CUSTOM_RENDERER, ...async ? { async: true } : {} }
  };
}
function moduleOptions(filename, async = asyncEnabled()) {
  return { filename, dev: false, generate: "client", ...async ? { experimental: { async: true } } : {} };
}
function webDynamicCompileOptions(app, enabled = true) {
  return async (data) => {
    const own = isLibrarySource(data.filename) || data.compileOptions.runes === void 0 && runesOption(data.filename, enabled) === true;
    const theirs = await app?.(data);
    return own ? { runes: true, ...theirs } : theirs;
  };
}
function withWebRunes(kit, enabled = true) {
  const app = kit?.dynamicCompileOptions;
  return { ...kit, dynamicCompileOptions: webDynamicCompileOptions(app, enabled) };
}
function withWebAsync(kit, enabled) {
  if (!enabled) return kit;
  return { ...kit, compilerOptions: { ...kit?.compilerOptions, experimental: { async: true, ...kit?.compilerOptions?.experimental } } };
}

export {
  findKitRoot,
  kitMissingMessage,
  kitRoot,
  matchesPackage,
  lowersHtml,
  componentOptions,
  moduleOptions,
  withWebRunes,
  withWebAsync
};

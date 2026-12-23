import {
  checkPushConfig,
  pushIsOn
} from "./chunk-IR7J4VIG.js";
import {
  packageRoot
} from "./chunk-VV3FTVYI.js";
import {
  labIncludedFor,
  variantName
} from "./chunk-N4LYWA6A.js";

// src/vite-native/options.ts
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
var PLUGIN_NAMES = /* @__PURE__ */ new Set(["expo-svelte", "expo-svelte/app.plugin", "expo-svelte/app.plugin.js", "expo-svelte/expo"]);
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function isLibraryPlugin(entry) {
  if (typeof entry !== "string") return false;
  if (PLUGIN_NAMES.has(entry)) return true;
  const path = entry.replace(/\\/g, "/").replace(/\/$/, "").replace(/\.js$/, "");
  return [...PLUGIN_NAMES].some((name) => path.endsWith(`/node_modules/${name}`));
}
function appPluginOptions(projectRoot, from = import.meta.url) {
  let plugins;
  try {
    const { getConfig } = createRequire(from)("expo/config");
    plugins = getConfig(projectRoot, { skipSDKVersionRequirement: true }).exp.plugins;
  } catch (error) {
    return { unknown: `could not read the app's config: ${error instanceof Error ? error.message : String(error)}` };
  }
  const entry = (Array.isArray(plugins) ? plugins : []).find((plugin) => isLibraryPlugin(Array.isArray(plugin) ? plugin[0] : plugin));
  if (entry === void 0) return { unknown: "no entry of the app's `plugins` names expo-svelte" };
  const opts = Array.isArray(entry) ? entry[1] : void 0;
  return { options: isRecord(opts) ? opts : void 0 };
}
function pushPlatformsOf(options) {
  const push = isRecord(options?.capabilities) ? options.capabilities.push : void 0;
  if (!pushIsOn(push)) return { android: false, ios: false };
  const checked = checkPushConfig(push);
  return "config" in checked ? { android: checked.config.android !== void 0, ios: checked.config.ios !== void 0 } : void 0;
}
var USER_VITE_CONFIG_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"];
async function flattenPluginOptions(input, depth = 0) {
  if (depth > 4 || input == null || input === false) return [];
  const awaited = await input;
  if (Array.isArray(awaited)) {
    const out = [];
    for (const item of awaited) out.push(...await flattenPluginOptions(item, depth + 1));
    return out;
  }
  if (typeof awaited === "object" && awaited !== null && typeof awaited.name === "string") {
    return [awaited];
  }
  return [];
}
function partitionNativePlugins(plugins, command) {
  const mode = command === "serve" ? "development" : "production";
  const pre = [];
  const normal = [];
  const post = [];
  for (const plugin of plugins) {
    if (!plugin || typeof plugin !== "object") continue;
    if (plugin.apply === "serve" && command !== "serve") continue;
    if (plugin.apply === "build" && command !== "build") continue;
    if (typeof plugin.apply === "function" && !plugin.apply({}, { command, mode })) continue;
    if (plugin.enforce === "pre") pre.push(plugin);
    else if (plugin.enforce === "post") post.push(plugin);
    else normal.push(plugin);
  }
  return { pre, normal, post };
}
async function flattenPlugins(input, depth = 0) {
  if (depth > 4 || input == null) return [];
  const awaited = await input;
  if (Array.isArray(awaited)) {
    const out = [];
    for (const item of awaited) out.push(...await flattenPlugins(item, depth + 1));
    return out;
  }
  if (typeof awaited === "object") return [awaited];
  return [];
}
async function withViteSafeErrorCapture(fn) {
  const errCtor = Error;
  const prevPrepare = errCtor.prepareStackTrace;
  const origCapture = errCtor.captureStackTrace;
  if (prevPrepare !== void 0) Reflect.deleteProperty(errCtor, "prepareStackTrace");
  if (typeof origCapture === "function") {
    errCtor.captureStackTrace = function safeCaptureStackTrace(targetObject, constructorOpt) {
      try {
        origCapture.call(this, targetObject, constructorOpt);
      } catch {
        if (targetObject && typeof targetObject === "object") {
          targetObject.stack = new Error().stack;
        }
      }
    };
  }
  try {
    return await fn();
  } finally {
    if (typeof origCapture === "function") errCtor.captureStackTrace = origCapture;
    if (prevPrepare !== void 0) errCtor.prepareStackTrace = prevPrepare;
  }
}
async function loadVite(root) {
  try {
    const viteEntry = createRequire(join(resolve(root), "package.json")).resolve("vite");
    return await import(pathToFileURL(viteEntry).href);
  } catch {
    return await import("vite");
  }
}
var USER_OPTION_KEYS = [
  "css",
  "continuousCorners",
  "runes",
  "async",
  "variant",
  "lowerPackages",
  "rasterizeSvgPackages",
  "rasterizeIconSize",
  "htmlImage",
  "stubbedPackages",
  "stubbedFiles",
  "stubbedDirectories",
  "liveDirection"
];
function mergeUserViteConfig(input, userConfig) {
  const merged = { ...input };
  for (const key of USER_OPTION_KEYS) {
    if (merged[key] === void 0 && userConfig[key] !== void 0) {
      merged[key] = userConfig[key];
    }
  }
  return merged;
}
function buildNativeDefines(options, extraDefine) {
  const mode = options.dev ? "development" : "production";
  const define = {
    ...extraDefine,
    __DEV__: JSON.stringify(options.dev),
    "process.env.NODE_ENV": JSON.stringify(mode),
    "process.env.EXPO_OS": JSON.stringify(options.platform),
    global: "globalThis"
  };
  for (const [key, value] of Object.entries(options.publicEnv)) {
    const serialized = JSON.stringify(value);
    define[`process.env.${key}`] = serialized;
    define[`import.meta.env.${key}`] = serialized;
  }
  define["import.meta.env.DEV"] = JSON.stringify(options.dev);
  define["import.meta.env.PROD"] = JSON.stringify(!options.dev);
  define["import.meta.env.MODE"] = JSON.stringify(mode);
  return define;
}
var COPY_PROPS_RE = /(for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\s+__getOwnPropNames\(([A-Za-z_$][\w$]*)\)\)[\s\S]{0,300}?:\s*)\(\)\s*=>\s*\3\[\2\],/g;
var UNSAFE_COPY_PROPS_RE = /for\s*\(\s*let\s+[A-Za-z_$][\w$]*\s+of\s+__getOwnPropNames\([^)]+\)\)[\s\S]{0,300}?:\s*\(\)\s*=>/;
function patchCopyPropsForHermes(code, bundler) {
  if (!code.includes("var __copyProps")) return code;
  const patched = code.replace(COPY_PROPS_RE, "$1((__k) => () => $3[__k])($2),");
  if (UNSAFE_COPY_PROPS_RE.test(patched)) {
    throw new Error(`expo-svelte: failed to patch ${bundler} __copyProps for Hermes block-scoping safety`);
  }
  return patched;
}
async function loadUserViteNativeConfig(root, command) {
  const empty = { alias: {}, define: {}, nativePlugins: [] };
  const absRoot = resolve(root);
  if (!USER_VITE_CONFIG_FILES.some((file) => existsSync(join(absRoot, file)))) return empty;
  try {
    return await withViteSafeErrorCapture(async () => {
      const { loadConfigFromFile } = await loadVite(absRoot);
      if (!loadConfigFromFile) return empty;
      const result = await loadConfigFromFile(
        { command, mode: command === "serve" ? "development" : "production" },
        void 0,
        absRoot,
        "silent"
      );
      const config = result?.config;
      if (!config) return empty;
      const alias = {};
      const rawAlias = config.resolve?.alias;
      if (Array.isArray(rawAlias)) {
        for (const entry of rawAlias) {
          if (entry && typeof entry.find === "string" && typeof entry.replacement === "string") {
            alias[entry.find] = entry.replacement;
          }
        }
      } else if (rawAlias && typeof rawAlias === "object") {
        for (const [k, v] of Object.entries(rawAlias)) {
          if (typeof v === "string") alias[k] = v;
        }
      }
      const define = {};
      if (config.define && typeof config.define === "object") {
        for (const [k, v] of Object.entries(config.define)) {
          if (v !== void 0) define[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
      }
      const extracted = {};
      const nativePlugins = [];
      const plugins = await flattenPlugins(config.plugins);
      for (const plugin of plugins) {
        const opts = plugin._expoSvelteOptions;
        if (opts && typeof opts === "object") {
          for (const key of USER_OPTION_KEYS) {
            if (opts[key] !== void 0) extracted[key] = opts[key];
          }
          if (opts.nativePlugins !== void 0) {
            nativePlugins.push(...await flattenPluginOptions(opts.nativePlugins));
          }
        }
      }
      return { ...extracted, alias, define, nativePlugins };
    });
  } catch {
    return empty;
  }
}
function readPackageJson(root) {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return void 0;
  try {
    return JSON.parse(readFileSync(manifest, "utf8"));
  } catch {
    return void 0;
  }
}
function resolveLiveDirectionShimDir(req, name) {
  try {
    const pkgDir = dirname(req.resolve(`${name}/package.json`));
    if (!existsSync(join(pkgDir, "src", "shims", "I18nManager.js"))) return void 0;
    try {
      return realpathSync(pkgDir);
    } catch {
      return pkgDir;
    }
  } catch {
    return void 0;
  }
}
function detectLiveDirectionRoot(root, setting, stubbedPackages) {
  if (setting === false) return void 0;
  const stubbed = new Set(stubbedPackages);
  const pkg = readPackageJson(root);
  if (pkg) {
    const req = createRequire(join(root, "package.json"));
    const depNames = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {})
    ];
    for (const name of depNames) {
      if (stubbed.has(name)) continue;
      const dir = resolveLiveDirectionShimDir(req, name);
      if (dir) return dir;
    }
  }
  if (!stubbed.has("react-native-live-direction")) {
    const libraryReq = createRequire(join(packageRoot, "package.json"));
    const dir = resolveLiveDirectionShimDir(libraryReq, "react-native-live-direction");
    if (dir) return dir;
  }
  return void 0;
}
function hasDeclaredDependency(root, name) {
  const pkg = readPackageJson(root);
  if (!pkg) return false;
  return Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name] || pkg.optionalDependencies?.[name]);
}
function parseDotEnvFile(file) {
  if (!existsSync(file)) return {};
  const out = {};
  try {
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'")) {
        val = val.slice(1, -1);
      }
      if (/^[A-Za-z_$][\w$]*$/.test(key)) out[key] = val;
    }
  } catch {
  }
  return out;
}
function collectPublicEnv(root, extra) {
  const out = {};
  const isPublic = (key) => key.startsWith("EXPO_PUBLIC_") || key.startsWith("PUBLIC_") || key.startsWith("VITE_");
  const dirs = [];
  let cur = root;
  for (let i = 0; i < 3; i++) {
    dirs.unshift(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const dir of dirs) {
    for (const name of [".env", ".env.local"]) {
      for (const [key, value] of Object.entries(parseDotEnvFile(join(dir, name)))) {
        if (isPublic(key)) out[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== void 0 && isPublic(key)) out[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) out[key] = value;
  }
  return out;
}
function resolveNativeOptions(options) {
  const root = resolve(options.root ?? process.cwd());
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const dev = options.dev ?? false;
  const read = appPluginOptions(root);
  const pushOn = "unknown" in read ? void 0 : pushPlatformsOf(read.options);
  const pushOff = pushOn !== void 0 && (options.platform === "ios" ? !pushOn.ios : !pushOn.android);
  const expoCryptoShim = options.expoCrypto ?? !hasDeclaredDependency(root, "expo-crypto");
  const userStubbed = options.stubbedPackages ?? [];
  const stubbedPackages = !hasDeclaredDependency(root, "react-native-worklets") && !userStubbed.includes("react-native-worklets") ? [...userStubbed, "react-native-worklets"] : userStubbed;
  return {
    root,
    platform: options.platform,
    dev,
    variant,
    lab,
    runes: options.runes ?? true,
    async: options.async ?? false,
    css: options.css,
    continuousCorners: options.continuousCorners ?? false,
    pushOff,
    lowerPackages: options.lowerPackages ?? [],
    rasterizeSvgPackages: options.rasterizeSvgPackages ?? [],
    rasterizeIconSize: options.rasterizeIconSize ?? 72,
    htmlImage: options.htmlImage ?? "native",
    stubbedPackages,
    stubbedFiles: options.stubbedFiles ?? [],
    stubbedDirectories: options.stubbedDirectories ?? [],
    customRoot: options.customRoot ?? process.env.EXPO_SVELTE_ROOT,
    liveDirectionRoot: detectLiveDirectionRoot(root, options.liveDirection, stubbedPackages),
    expoCryptoShim,
    publicEnv: collectPublicEnv(root, options.env),
    cacheDir: options.cacheDir ?? join(root, ".expo-svelte", "cache"),
    resetCache: options.resetCache ?? false,
    entryFile: options.entryFile
  };
}

export {
  flattenPluginOptions,
  partitionNativePlugins,
  withViteSafeErrorCapture,
  loadVite,
  mergeUserViteConfig,
  buildNativeDefines,
  patchCopyPropsForHermes,
  loadUserViteNativeConfig,
  resolveNativeOptions
};

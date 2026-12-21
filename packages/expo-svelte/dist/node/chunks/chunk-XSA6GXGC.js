import {
  appPluginOptions,
  enableMessage,
  enabledLibraries,
  libraryNames,
  pushPlatformsOf
} from "./chunk-4GFM5AKX.js";
import {
  lowerWithMap
} from "./chunk-6U5WSGPB.js";
import {
  NODE_CRYPTO,
  QUICK_CRYPTO,
  componentOptions,
  esmStubSource,
  findKitRoot,
  isInPackage,
  isLiteOrigin,
  isServerOnlyFile,
  isServerOnlySpecifier,
  kitRoot,
  lowersHtml,
  matchesPackage,
  moduleOptions,
  platformExtensions,
  realOr,
  redirectVendoredNodeModule,
  rewriteResolvedFile,
  splitCompoundExt
} from "./chunk-QDYKAL7I.js";
import {
  findRootLayoutFile,
  hooksFile,
  routeFilesSync,
  serializeRouteTree
} from "./chunk-WGFAFAWQ.js";
import {
  buildClasses
} from "./chunk-XBOQCQFC.js";
import {
  labIncludedFor,
  variantName
} from "./chunk-N4LYWA6A.js";
import {
  assertCustomRenderer,
  requiredSvelte
} from "./chunk-G2WOYHQL.js";
import {
  fabricBridgePackages,
  vendoredImport,
  vendoredRoot,
  withRequired
} from "./chunk-ZWP6OUZA.js";
import {
  buildTree
} from "./chunk-RAGXMI4K.js";
import {
  packageRoot,
  sourceDirectory,
  sourceFile
} from "./chunk-VV3FTVYI.js";

// src/vite-native/assets.ts
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
var ASSET_EXTENSIONS = /* @__PURE__ */ new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".psd",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".mp4",
  ".mov",
  ".m4v",
  ".webm",
  ".pdf",
  ".lottie",
  ".riv"
]);
var DRAWABLE_EXTENSIONS = /* @__PURE__ */ new Set([".gif", ".heic", ".heif", ".jpeg", ".jpg", ".ktx", ".png", ".webp", ".xml"]);
var ANDROID_SCALE_DIRS = {
  0.75: "drawable-ldpi",
  1: "drawable-mdpi",
  1.5: "drawable-hdpi",
  2: "drawable-xhdpi",
  3: "drawable-xxhdpi",
  4: "drawable-xxxhdpi"
};
function isAssetPath(filePath) {
  const clean = filePath.split("?")[0];
  return ASSET_EXTENSIONS.has(extname(clean).toLowerCase());
}
function readImageDimensions(buffer, ext) {
  const lower = ext.toLowerCase();
  if (lower === ".png" && buffer.length >= 24 && buffer.readUInt32BE(0) === 2303741511) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (lower === ".gif" && buffer.length >= 10 && buffer.toString("ascii", 0, 3) === "GIF") {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if ((lower === ".jpg" || lower === ".jpeg") && buffer.length >= 4 && buffer[0] === 255 && buffer[1] === 216) {
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 255) {
        offset++;
        continue;
      }
      const marker = buffer[offset + 1];
      if (marker === 217 || marker === 218) break;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) break;
      if (marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207) {
        if (offset + 9 <= buffer.length) {
          return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
        }
      }
      offset += 2 + length;
    }
  }
  if (lower === ".webp" && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8 ") {
      return { width: buffer.readUInt16LE(26) & 16383, height: buffer.readUInt16LE(28) & 16383 };
    }
    if (chunk === "VP8L") {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 16383) + 1, height: (bits >> 14 & 16383) + 1 };
    }
    if (chunk === "VP8X") {
      const width = 1 + (buffer[24] | buffer[25] << 8 | buffer[26] << 16);
      const height = 1 + (buffer[27] | buffer[28] << 8 | buffer[29] << 16);
      return { width, height };
    }
  }
  return void 0;
}
var escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function discoverAsset(requestedPath, projectRoot, platform) {
  const abs = resolve(requestedPath.split("?")[0]);
  const dir = dirname(abs);
  if (!existsSync(dir)) return void 0;
  const ext = extname(abs);
  const rawBase = basename(abs, ext);
  const baseName = rawBase.replace(/(?:@\d+(?:\.\d+)?x)?(?:\.(?:android|ios|native))?$/, "");
  const pattern = new RegExp(`^${escapeRegex(baseName)}(?:@(\\d+(?:\\.\\d+)?)x)?(?:\\.(android|ios|native))?${escapeRegex(ext)}$`);
  const bestByScale = /* @__PURE__ */ new Map();
  for (const entry of readdirSync(dir)) {
    const match = pattern.exec(entry);
    if (!match) continue;
    const scale = match[1] ? Number(match[1]) : 1;
    const platTag = match[2];
    if (platTag && platTag !== platform && platTag !== "native") continue;
    const priority = platTag === platform ? 3 : platTag === "native" ? 2 : 1;
    const prev = bestByScale.get(scale);
    if (!prev || priority > prev.priority) {
      bestByScale.set(scale, { priority, file: join(dir, entry) });
    }
  }
  if (bestByScale.size === 0) return void 0;
  const scales = [...bestByScale.keys()].sort((a, b) => a - b);
  const filesByScale = /* @__PURE__ */ new Map();
  const hasher = createHash("md5");
  let width;
  let height;
  for (const scale of scales) {
    const file = bestByScale.get(scale).file;
    filesByScale.set(scale, file);
    const bytes = readFileSync(file);
    hasher.update(bytes);
    if (width === void 0) {
      const dims = readImageDimensions(bytes, ext);
      if (dims) {
        width = dims.width / scale;
        height = dims.height / scale;
      }
    }
  }
  const relDir = relative(projectRoot, dir).split(sep).join("/");
  const encodedDir = relDir === "" ? "" : relDir.split("/").map((seg) => seg === ".." ? "_" : seg).join("/");
  const httpServerLocation = encodedDir ? `/assets/${encodedDir}` : "/assets";
  return {
    canonicalPath: join(dir, `${baseName}${ext}`),
    name: baseName,
    type: ext.slice(1).toLowerCase(),
    httpServerLocation,
    scales,
    filesByScale,
    hash: hasher.digest("hex"),
    width,
    height
  };
}
function assetModuleSource(asset) {
  const descriptor = {
    __packager_asset: true,
    httpServerLocation: asset.httpServerLocation,
    scales: asset.scales,
    hash: asset.hash,
    name: asset.name,
    type: asset.type
  };
  if (asset.width !== void 0) descriptor.width = asset.width;
  if (asset.height !== void 0) descriptor.height = asset.height;
  return `const AssetRegistry = require("react-native/asset-registry");
module.exports = AssetRegistry.registerAsset(${JSON.stringify(descriptor)});
`;
}
function androidResourceIdentifier(asset) {
  const basePath = asset.httpServerLocation.startsWith("/") ? asset.httpServerLocation.slice(1) : asset.httpServerLocation;
  return `${basePath}/${asset.name}`.toLowerCase().replace(/\//g, "_").replace(/([^a-z0-9_])/g, "").replace(/^(?:assets|assetsunstable_path)_/, "");
}
function writeReleaseAssets(assets, destDir, platform) {
  const written = [];
  for (const asset of assets) {
    if (platform === "android") {
      const isDrawable = DRAWABLE_EXTENSIONS.has(`.${asset.type}`);
      const resName = `${androidResourceIdentifier(asset)}.${asset.type}`;
      for (const scale of asset.scales) {
        const src = asset.filesByScale.get(scale);
        if (!src) continue;
        const folder = isDrawable ? ANDROID_SCALE_DIRS[scale] ?? "drawable-mdpi" : "raw";
        const targetDir = join(destDir, folder);
        mkdirSync(targetDir, { recursive: true });
        const target = join(targetDir, resName);
        copyFileSync(src, target);
        written.push(target);
      }
    } else {
      const subDir = asset.httpServerLocation.replace(/^\//, "");
      const targetDir = join(destDir, subDir);
      mkdirSync(targetDir, { recursive: true });
      for (const scale of asset.scales) {
        const src = asset.filesByScale.get(scale);
        if (!src) continue;
        const suffix = scale === 1 ? "" : `@${scale}x`;
        const target = join(targetDir, `${asset.name}${suffix}.${asset.type}`);
        copyFileSync(src, target);
        written.push(target);
      }
    }
  }
  return written;
}

// src/vite-native/options.ts
import { existsSync as existsSync2, readFileSync as readFileSync2, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname as dirname2, join as join2, resolve as resolve2 } from "node:path";
import { pathToFileURL } from "node:url";
var USER_VITE_CONFIG_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"];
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
    const viteEntry = createRequire(join2(resolve2(root), "package.json")).resolve("vite");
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
  const empty = { alias: {}, define: {} };
  const absRoot = resolve2(root);
  if (!USER_VITE_CONFIG_FILES.some((file) => existsSync2(join2(absRoot, file)))) return empty;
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
      const plugins = await flattenPlugins(config.plugins);
      for (const plugin of plugins) {
        const opts = plugin._expoSvelteOptions;
        if (opts && typeof opts === "object") {
          for (const key of USER_OPTION_KEYS) {
            if (opts[key] !== void 0) extracted[key] = opts[key];
          }
        }
      }
      return { ...extracted, alias, define };
    });
  } catch {
    return empty;
  }
}
function readPackageJson(root) {
  const manifest = join2(root, "package.json");
  if (!existsSync2(manifest)) return void 0;
  try {
    return JSON.parse(readFileSync2(manifest, "utf8"));
  } catch {
    return void 0;
  }
}
function resolveLiveDirectionShimDir(req, name) {
  try {
    const pkgDir = dirname2(req.resolve(`${name}/package.json`));
    if (!existsSync2(join2(pkgDir, "src", "shims", "I18nManager.js"))) return void 0;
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
    const req = createRequire(join2(root, "package.json"));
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
    const libraryReq = createRequire(join2(packageRoot, "package.json"));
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
  if (!existsSync2(file)) return {};
  const out = {};
  try {
    for (const rawLine of readFileSync2(file, "utf8").split(/\r?\n/)) {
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
    const parent = dirname2(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const dir of dirs) {
    for (const name of [".env", ".env.local"]) {
      for (const [key, value] of Object.entries(parseDotEnvFile(join2(dir, name)))) {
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
  const root = resolve2(options.root ?? process.cwd());
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const dev = options.dev ?? false;
  const read = appPluginOptions(root);
  const pushOn = "unknown" in read ? void 0 : pushPlatformsOf(read.options);
  const pushOff = pushOn !== void 0 && (options.platform === "ios" ? !pushOn.ios : !pushOn.android);
  const libraries = options.libraries !== void 0 ? withRequired(options.libraries) : "unknown" in read ? void 0 : enabledLibraries(read.options)?.enabled;
  const expoCryptoShim = options.expoCrypto ?? !hasDeclaredDependency(root, "expo-crypto");
  const stubbedPackages = options.stubbedPackages ?? [];
  const pluginFabric = "unknown" in read ? void 0 : typeof read.options?.fabric === "boolean" ? read.options.fabric : void 0;
  const fabric = options.fabric ?? pluginFabric ?? true;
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
    libraries,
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
    cacheDir: options.cacheDir ?? join2(root, ".expo-svelte", "cache"),
    resetCache: options.resetCache ?? false,
    entryFile: options.entryFile,
    fabric
  };
}

// src/vite-native/resolve.ts
import { existsSync as existsSync3, readdirSync as readdirSync2, readFileSync as readFileSync3, statSync } from "node:fs";
import { createRequire as createRequire3 } from "node:module";
import { basename as basename2, dirname as dirname4, extname as extname2, isAbsolute, join as join5, relative as relative3, resolve as resolve4, sep as sep2 } from "node:path";

// src/kit/modules.ts
var KIT_MODULES = {
  "$app/navigation": "kit/navigation.ts",
  "$app/state": "kit/state.ts",
  "$app/env": "kit/env.ts",
  "$app/environment": "kit/env.ts",
  "$app/paths": "kit/paths.ts"
};
var KIT_UNAVAILABLE = {
  "$app/forms": "forms submit to a SvelteKit server's actions; use remote functions' `form` (docs: Loading data)",
  "$app/manifest": "the manifest lists the web build's files",
  "$app/service-worker": "a device has no service worker",
  "$app/stores": "SvelteKit 3 removed the stores; use `page` from `$app/state`",
  "$app/env/public": "the app has no SvelteKit environment; read what it needs from the app config (`extra`) with expo-constants"
};
function kitResolution(moduleName) {
  if (Object.hasOwn(KIT_MODULES, moduleName)) return sourceFile(KIT_MODULES[moduleName]);
  if (Object.hasOwn(KIT_UNAVAILABLE, moduleName)) throw new Error(`${moduleName} is not available on the device (expo-svelte): ${KIT_UNAVAILABLE[moduleName]}. The guide's "SvelteKit modules" page lists what is.`);
  return void 0;
}

// src/remote/transform.ts
import { dirname as dirname3, join as join4, relative as relative2, resolve as resolve3 } from "node:path";

// src/vite-native/oxc.ts
import { createRequire as createRequire2 } from "node:module";
import { join as join3 } from "node:path";
import { parse as babelParse } from "@babel/parser";
import { transformSync as esbuildTransformSync } from "esbuild";
var cachedOxc;
function tryLoadOxcFrom(anchor) {
  try {
    const mod = createRequire2(anchor)("rolldown/experimental");
    if (typeof mod.parseSync === "function" && typeof mod.transformSync === "function") {
      return mod;
    }
  } catch {
  }
  return null;
}
function loadOxc(projectRoot) {
  if (cachedOxc !== void 0) return cachedOxc;
  if (projectRoot) {
    const pkgAnchor = join3(projectRoot, "package.json");
    const direct = tryLoadOxcFrom(pkgAnchor);
    if (direct) {
      cachedOxc = direct;
      return direct;
    }
    try {
      const vitePkg = createRequire2(pkgAnchor).resolve("vite/package.json");
      const fromVite = tryLoadOxcFrom(vitePkg);
      if (fromVite) {
        cachedOxc = fromVite;
        return fromVite;
      }
    } catch {
    }
  }
  const fromSelf = tryLoadOxcFrom(import.meta.url);
  if (fromSelf) {
    cachedOxc = fromSelf;
    return fromSelf;
  }
  try {
    const vitePkg = createRequire2(import.meta.url).resolve("vite/package.json");
    const fromSelfVite = tryLoadOxcFrom(vitePkg);
    if (fromSelfVite) {
      cachedOxc = fromSelfVite;
      return fromSelfVite;
    }
  } catch {
  }
  cachedOxc = null;
  return null;
}
function inferOxcLang(filename) {
  const clean = filename.split("?")[0].toLowerCase();
  if (clean.endsWith(".tsx")) return "tsx";
  if (clean.endsWith(".ts") || clean.endsWith(".mts") || clean.endsWith(".cts")) return "ts";
  return "jsx";
}
function parseAstSync(code, filename, opts = {}) {
  const lang = opts.lang ?? inferOxcLang(filename);
  const sourceType = opts.sourceType ?? "module";
  const oxc = loadOxc(opts.projectRoot);
  if (oxc) {
    try {
      const res = oxc.parseSync(filename, code, { lang, sourceType });
      if (res.errors.length === 0) {
        return { program: res.program, engine: "oxc" };
      }
    } catch {
    }
  }
  const isTs = lang === "ts" || lang === "tsx";
  const plugins = [
    ...isTs ? ["typescript"] : [],
    ...lang === "jsx" || lang === "tsx" ? ["jsx"] : [],
    "decorators-legacy",
    "importAttributes"
  ];
  try {
    const parsed = babelParse(code, {
      sourceType,
      allowReturnOutsideFunction: opts.allowReturnOutsideFunction,
      plugins
    });
    return { program: parsed.program, engine: "babel" };
  } catch (error) {
    if (opts.strict) throw error;
    return null;
  }
}
var SKIP_WALK_KEYS = /* @__PURE__ */ new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "raw",
  "extra",
  "comments",
  "tokens",
  "leadingComments",
  "trailingComments",
  "innerComments"
]);
var TYPE_ANNOTATION_KEYS = /* @__PURE__ */ new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments"
]);
var TS_EXPR_WRAPPERS = /* @__PURE__ */ new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression"
]);
var MAX_AST_WALK_STEPS = 2e6;
function pushAstChildren(node, skipTypes, push) {
  const keys = Object.keys(node);
  for (let k = keys.length - 1; k >= 0; k--) {
    const key = keys[k];
    if (SKIP_WALK_KEYS.has(key) || skipTypes && TYPE_ANNOTATION_KEYS.has(key)) continue;
    const val = node[key];
    if (!val || typeof val !== "object") continue;
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i--) {
        const item = val[i];
        if (item && typeof item === "object" && typeof item.type === "string") {
          push(item);
        }
      }
    } else if (typeof val.type === "string") {
      push(val);
    }
  }
}
function walkAst(root, visit) {
  const stack = [root];
  for (let steps = 0, node = stack.pop(); node && steps < MAX_AST_WALK_STEPS; steps++, node = stack.pop()) {
    if (visit(node) === false) continue;
    pushAstChildren(node, false, (child) => stack.push(child));
  }
}
function readStringLiteral(node) {
  if (!node) return null;
  if (node.type === "StringLiteral" && typeof node.value === "string") return node.value;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}
function readNumericLiteral(node) {
  if (!node) return null;
  if (node.type === "NumericLiteral" && typeof node.value === "number") return node.value;
  if (node.type === "Literal" && typeof node.value === "number") return node.value;
  return null;
}
function isObjectPropertyNode(node) {
  if (!node) return false;
  return node.type === "ObjectProperty" || node.type === "Property" && node.kind === "init";
}
function readKeyName(node) {
  if (!node) return null;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  return readStringLiteral(node);
}
function offsetToLineCol(source, offset) {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl - 1 };
}
function stripTypeScriptFast(id, code, projectRoot) {
  const isTsx = id.endsWith(".tsx");
  const oxc = loadOxc(projectRoot);
  if (oxc) {
    try {
      const res = oxc.transformSync(id, code, {
        lang: isTsx ? "tsx" : "ts",
        jsx: "preserve",
        target: "es2022",
        sourcemap: true
      });
      if (res.errors.length === 0) {
        return { code: res.code, map: res.map ?? void 0 };
      }
    } catch {
    }
  }
  const stripped = esbuildTransformSync(code, {
    loader: isTsx ? "tsx" : "ts",
    jsx: "preserve",
    target: "es2022",
    sourcemap: "external",
    sourcefile: id
  });
  return { code: stripped.code, map: stripped.map };
}
function lowerAsyncGeneratorsOxc(id, code, projectRoot) {
  const oxc = loadOxc(projectRoot);
  if (!oxc) return null;
  try {
    const res = oxc.transformSync(id, code, {
      lang: inferOxcLang(id),
      jsx: "preserve",
      target: "es2017",
      sourcemap: true
    });
    if (res.errors.length === 0) {
      return { code: res.code, map: res.map ?? null };
    }
  } catch {
  }
  return null;
}
var LOOP_NODES = /* @__PURE__ */ new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement"
]);
var FUNCTION_NODES = /* @__PURE__ */ new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectMethod",
  "ClassMethod"
]);
function collectPatternNames(pattern, out) {
  if (!pattern) return;
  const stack = [pattern];
  for (let steps = 0, cur = stack.pop(); cur && steps < 4096; steps++, cur = stack.pop()) {
    if (cur.type === "Identifier" && typeof cur.name === "string") {
      out.add(cur.name);
    } else if (cur.type === "AssignmentPattern" && cur.left && typeof cur.left === "object") {
      stack.push(cur.left);
    } else if (cur.type === "RestElement" && cur.argument && typeof cur.argument === "object") {
      stack.push(cur.argument);
    } else if (cur.type === "ArrayPattern" && Array.isArray(cur.elements)) {
      for (const el of cur.elements) {
        if (el && typeof el === "object") stack.push(el);
      }
    } else if (cur.type === "ObjectPattern" && Array.isArray(cur.properties)) {
      for (const prop of cur.properties) {
        if (!prop || typeof prop !== "object") continue;
        const p = prop;
        if (p.type === "RestElement" && p.argument) stack.push(p.argument);
        else if (p.value && typeof p.value === "object") stack.push(p.value);
      }
    }
  }
}
function collectLoopLexicalNames(loop) {
  const names = /* @__PURE__ */ new Set();
  const addDecl = (decl) => {
    if (!decl || decl.type !== "VariableDeclaration" || decl.kind === "var") return;
    if (!Array.isArray(decl.declarations)) return;
    for (const d of decl.declarations) {
      if (d && typeof d === "object") collectPatternNames(d.id, names);
    }
  };
  if (loop.type === "ForStatement") addDecl(loop.init);
  else if (loop.type === "ForInStatement" || loop.type === "ForOfStatement") addDecl(loop.left);
  const body = loop.body;
  if (body) {
    walkAst(body, (node) => {
      if (FUNCTION_NODES.has(node.type) || node.type === "StaticBlock") return false;
      if (node.type === "VariableDeclaration" && node.kind !== "var") addDecl(node);
      else if (node.type === "CatchClause" && node.param && typeof node.param === "object") {
        collectPatternNames(node.param, names);
      }
      return void 0;
    });
  }
  return names;
}
function closureCapturesAny(fnNode, targets) {
  const shadowed = /* @__PURE__ */ new Set();
  const params = Array.isArray(fnNode.params) ? fnNode.params : [];
  for (const param of params) {
    if (param && typeof param === "object") {
      if (param.type === "AssignmentPattern" && param.right && typeof param.right === "object") {
        if (subtreeReferencesAny(param.right, targets, shadowed)) return true;
      }
      collectPatternNames(param, shadowed);
    }
  }
  const body = fnNode.body;
  if (!body) return false;
  return subtreeReferencesAny(body, targets, shadowed);
}
function subtreeReferencesAny(root, targets, initialShadowed) {
  const stack = [{ node: root, shadowed: initialShadowed }];
  for (let steps = 0, frame = stack.pop(); frame && steps < MAX_AST_WALK_STEPS; steps++, frame = stack.pop()) {
    const { node, shadowed } = frame;
    const t = node.type;
    if (t.startsWith("TS") && !TS_EXPR_WRAPPERS.has(t)) {
      continue;
    }
    if (t === "Identifier") {
      const name = node.name;
      if (name === "eval") return true;
      if (targets.has(name) && !shadowed.has(name)) return true;
      continue;
    }
    if (t === "MemberExpression") {
      if (node.object && typeof node.object === "object") stack.push({ node: node.object, shadowed });
      if (node.computed && node.property && typeof node.property === "object") {
        stack.push({ node: node.property, shadowed });
      }
      continue;
    }
    if (t === "Property" || t === "ObjectProperty") {
      if (node.computed && node.key && typeof node.key === "object") {
        stack.push({ node: node.key, shadowed });
      }
      if (node.value && typeof node.value === "object") stack.push({ node: node.value, shadowed });
      continue;
    }
    if (t === "MethodDefinition" || t === "PropertyDefinition" || t === "ClassProperty") {
      if (node.computed && node.key && typeof node.key === "object") {
        stack.push({ node: node.key, shadowed });
      }
      if (node.value && typeof node.value === "object") stack.push({ node: node.value, shadowed });
      continue;
    }
    if (t === "VariableDeclarator") {
      if (node.init && typeof node.init === "object") stack.push({ node: node.init, shadowed });
      if (node.id && typeof node.id === "object" && node.id.type !== "Identifier") {
        pushPatternExpressions(node.id, shadowed, stack);
      }
      continue;
    }
    if (t === "BreakStatement" || t === "ContinueStatement") continue;
    if (t === "LabeledStatement") {
      if (node.body && typeof node.body === "object") stack.push({ node: node.body, shadowed });
      continue;
    }
    if (FUNCTION_NODES.has(t)) {
      const innerShadowed = new Set(shadowed);
      if (node.computed && node.key && typeof node.key === "object") {
        stack.push({ node: node.key, shadowed });
      }
      const params = Array.isArray(node.params) ? node.params : [];
      for (const p of params) {
        if (!p || typeof p !== "object") continue;
        if (p.type === "AssignmentPattern" && p.right && typeof p.right === "object") {
          stack.push({ node: p.right, shadowed: new Set(innerShadowed) });
        }
        collectPatternNames(p, innerShadowed);
      }
      if (node.body && typeof node.body === "object") {
        stack.push({ node: node.body, shadowed: innerShadowed });
      }
      continue;
    }
    if (TS_EXPR_WRAPPERS.has(t)) {
      if (node.expression && typeof node.expression === "object") {
        stack.push({ node: node.expression, shadowed });
      }
      continue;
    }
    pushAstChildren(node, true, (child) => stack.push({ node: child, shadowed }));
  }
  return false;
}
function pushPatternExpressions(pattern, shadowed, out) {
  const work = [pattern];
  let steps = 0;
  while (work.length > 0 && steps < 4096) {
    steps++;
    const cur = work.pop();
    if (cur.type === "AssignmentPattern") {
      if (cur.right && typeof cur.right === "object") out.push({ node: cur.right, shadowed });
      if (cur.left && typeof cur.left === "object") work.push(cur.left);
    } else if (cur.type === "ArrayPattern" && Array.isArray(cur.elements)) {
      for (const el of cur.elements) if (el && typeof el === "object") work.push(el);
    } else if (cur.type === "ObjectPattern" && Array.isArray(cur.properties)) {
      for (const prop of cur.properties) {
        if (!prop || typeof prop !== "object") continue;
        const p = prop;
        if (p.computed && p.key && typeof p.key === "object") out.push({ node: p.key, shadowed });
        if (p.value && typeof p.value === "object") work.push(p.value);
      }
    }
  }
}
var FAST_LOOP_RE = /\b(?:for|while|do)\b/;
var FAST_LEXICAL_RE = /\b(?:let|const|using)\b/;
var FAST_CLOSURE_RE = /=>|\bfunction\b|\bclass\b|\b(?:get|set)\s+[\w$[\]]+\s*\(|[{,]\s*(?:async\s+)?\*?\s*(?!if\b|for\b|while\b|switch\b|catch\b|with\b)(?:[\w$]+|\[[^\]]+\])\s*\([^)]*\)\s*\{/;
function hasCandidateLoopClosure(code) {
  const len = code.length;
  const isIdent = (c) => c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
  const skipWsAndComments = (pos) => {
    let p = pos;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        p++;
        continue;
      }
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
  let unclosedQuote = false;
  const skipString = (pos) => {
    const q = code.charCodeAt(pos);
    let p = pos + 1;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 92) {
        p += 2;
        continue;
      }
      if (c === q) return p + 1;
      if (q !== 96 && (c === 10 || c === 13)) return pos + 1;
      p++;
    }
    unclosedQuote = true;
    return len;
  };
  const skipRegexIfStarts = (pos) => {
    let back = pos - 1;
    while (back >= 0 && (code.charCodeAt(back) === 32 || code.charCodeAt(back) === 9)) back--;
    if (back >= 0) {
      const prev = code.charCodeAt(back);
      if (prev === 41 || prev === 93 || prev === 125) return -1;
      if (isIdent(prev)) {
        let start = back;
        while (start > 0 && isIdent(code.charCodeAt(start - 1))) start--;
        const word = code.slice(start, back + 1);
        if (word !== "return" && word !== "case" && word !== "throw" && word !== "in" && word !== "of" && word !== "typeof" && word !== "void" && word !== "delete" && word !== "yield" && word !== "await" && word !== "else" && word !== "do" && word !== "new") {
          return -1;
        }
      }
    }
    let p = pos + 1;
    let inClass = false;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 10 || c === 13) return -1;
      if (c === 92) {
        p += 2;
        continue;
      }
      if (c === 91) inClass = true;
      else if (c === 93) inClass = false;
      else if (c === 47 && !inClass) return p + 1;
      p++;
    }
    return -1;
  };
  const skipSlash = (pos) => {
    const next = code.charCodeAt(pos + 1);
    if (next === 47 || next === 42) return skipWsAndComments(pos);
    return skipRegexIfStarts(pos);
  };
  const skipBalanced = (pos, open, close) => {
    let p = pos + 1;
    let depth = 1;
    while (p < len && depth > 0) {
      const c = code.charCodeAt(p);
      if (c === 34 || c === 39 || c === 96) {
        p = skipString(p);
        continue;
      }
      if (c === 47) {
        const end = skipSlash(p);
        if (end > p) {
          p = end;
          continue;
        }
      }
      if (c === open) depth++;
      else if (c === close) depth--;
      p++;
    }
    return p;
  };
  const scanLoopEnd = (bodyStart) => {
    const p = skipWsAndComments(bodyStart);
    if (p >= len) return len;
    if (code.charCodeAt(p) === 123) return skipBalanced(p, 123, 125);
    let q = p;
    let paren = 0;
    let brace = 0;
    while (q < len) {
      const c = code.charCodeAt(q);
      if (c === 34 || c === 39 || c === 96) {
        q = skipString(q);
        continue;
      }
      if (c === 47) {
        const end = skipSlash(q);
        if (end > q) {
          q = end;
          continue;
        }
      }
      if (c === 40) paren++;
      else if (c === 41 && paren > 0) paren--;
      else if (c === 123) brace++;
      else if (c === 125) {
        if (brace > 0) brace--;
        else return q;
      } else if (c === 59 && paren === 0 && brace === 0) {
        return q + 1;
      }
      q++;
    }
    return len;
  };
  let i = 0;
  while (i < len) {
    const c = code.charCodeAt(i);
    if (c === 34 || c === 39 || c === 96) {
      i = skipString(i);
      continue;
    }
    if (c === 47) {
      const end = skipSlash(i);
      if (end > i) {
        i = end;
        continue;
      }
    }
    const prev = i > 0 ? code.charCodeAt(i - 1) : 0;
    if (!isIdent(prev) && prev !== 46) {
      let kwLen = 0;
      let hasHeader = false;
      if (c === 102 && code.startsWith("for", i) && !isIdent(code.charCodeAt(i + 3))) {
        kwLen = 3;
        hasHeader = true;
      } else if (c === 119 && code.startsWith("while", i) && !isIdent(code.charCodeAt(i + 5))) {
        kwLen = 5;
        hasHeader = true;
      } else if (c === 100 && code.startsWith("do", i) && !isIdent(code.charCodeAt(i + 2))) {
        kwLen = 2;
        hasHeader = false;
      }
      if (kwLen > 0) {
        let p = skipWsAndComments(i + kwLen);
        if (kwLen === 3 && code.startsWith("await", p) && !isIdent(code.charCodeAt(p + 5))) {
          p = skipWsAndComments(p + 5);
        }
        let bodyStart = p;
        let headerSlice = "";
        if (hasHeader) {
          if (code.charCodeAt(p) !== 40) {
            i += kwLen;
            continue;
          }
          const headerEnd = skipBalanced(p, 40, 41);
          headerSlice = code.slice(p, headerEnd);
          bodyStart = headerEnd;
        }
        const bodyEnd = scanLoopEnd(bodyStart);
        const bodySlice = code.slice(bodyStart, bodyEnd);
        const hasLex = FAST_LEXICAL_RE.test(headerSlice) || FAST_LEXICAL_RE.test(bodySlice) || /\bcatch\s*\(/.test(bodySlice);
        const hasClos = FAST_CLOSURE_RE.test(headerSlice) || FAST_CLOSURE_RE.test(bodySlice);
        if (hasLex && hasClos) return true;
        i += kwLen;
        continue;
      }
    }
    i++;
  }
  return unclosedQuote;
}
function needsLoopBlockScoping(code, filename = "module.js", projectRoot) {
  if (!FAST_LOOP_RE.test(code) || !FAST_LEXICAL_RE.test(code) && !/\bcatch\s*\(/.test(code) || !FAST_CLOSURE_RE.test(code)) {
    return false;
  }
  if (!hasCandidateLoopClosure(code)) return false;
  const parsed = parseAstSync(code, filename, { sourceType: "unambiguous", allowReturnOutsideFunction: true, projectRoot });
  if (!parsed) return true;
  const emptyVars = /* @__PURE__ */ new Set();
  const stack = [{ node: parsed.program, activeLoopVars: emptyVars }];
  for (let steps = 0, frame = stack.pop(); frame && steps < MAX_AST_WALK_STEPS; steps++, frame = stack.pop()) {
    const { node, activeLoopVars } = frame;
    const t = node.type;
    if (LOOP_NODES.has(t)) {
      const ownVars = collectLoopLexicalNames(node);
      let combined = activeLoopVars;
      if (ownVars.size > 0) {
        if (activeLoopVars.size === 0) {
          combined = ownVars;
        } else {
          const merged = new Set(activeLoopVars);
          for (const v of ownVars) merged.add(v);
          combined = merged;
        }
      }
      for (const field of ["init", "left", "right", "test", "update", "body"]) {
        const child = node[field];
        if (child && typeof child === "object" && typeof child.type === "string") {
          stack.push({ node: child, activeLoopVars: combined });
        }
      }
      continue;
    }
    if (FUNCTION_NODES.has(t)) {
      if (activeLoopVars.size > 0 && closureCapturesAny(node, activeLoopVars)) {
        return true;
      }
      if (node.body && typeof node.body === "object") {
        stack.push({ node: node.body, activeLoopVars: emptyVars });
      }
      continue;
    }
    pushAstChildren(node, true, (child) => stack.push({ node: child, activeLoopVars }));
  }
  return false;
}

// src/remote/transform.ts
var REMOTE_RUNTIME = "expo-svelte/remote/runtime";
var REMOTE_GLOBALS = "expo-svelte/remote/globals";
var remoteModulePattern = /[/.]remote\.[^/]+$/;
var posix = (path) => path.replaceAll("\\", "/");
function isRemoteModule(filename) {
  const path = posix(filename);
  return remoteModulePattern.test(path) && /\.[cm]?[jt]s$/.test(path) && !path.includes("/node_modules/");
}
function hash(value) {
  let result = 5381;
  let index = value.length;
  while (index) result = result * 33 ^ value.charCodeAt(--index);
  return (result >>> 0).toString(36);
}
function remoteHash(filename, root) {
  return hash(posix(relative2(root, filename)));
}
var RemoteModuleError = class extends Error {
  constructor(filename, message, node) {
    super(`${filename}${node?.loc ? `:${node.loc.start.line}:${node.loc.start.column + 1}` : ""}: ${message}`);
    this.name = "RemoteModuleError";
  }
};
var FUNCTIONS = /* @__PURE__ */ new Set(["query", "command", "form", "prerender"]);
var WRAPPERS = /* @__PURE__ */ new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression", "ParenthesizedExpression"]);
var unwrap = (node) => WRAPPERS.has(node.type) ? unwrap(node.expression) : node;
var propertyName = (member) => {
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed) return readStringLiteral(member.property) ?? void 0;
  return void 0;
};
var exportedName = (node) => node.type === "Identifier" ? node.name : String(node.value);
function serverImports(program) {
  const functions = /* @__PURE__ */ new Map();
  const namespaces = /* @__PURE__ */ new Set();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || statement.source.value !== "$app/server") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
      else if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
        const imported = exportedName(specifier.imported);
        if (FUNCTIONS.has(imported)) functions.set(specifier.local.name, imported);
      }
    }
  }
  return { functions, namespaces };
}
function kindOf(expression, imports) {
  const call = unwrap(expression);
  if (call.type !== "CallExpression") return void 0;
  const callee = unwrap(call.callee);
  const named2 = (node) => {
    const target = unwrap(node);
    if (target.type === "Identifier") return imports.functions.get(target.name);
    if (target.type === "MemberExpression" && unwrap(target.object).type === "Identifier" && imports.namespaces.has(unwrap(target.object).name)) {
      const name = propertyName(target);
      return name !== void 0 && FUNCTIONS.has(name) ? name : void 0;
    }
    return void 0;
  };
  if (callee.type === "MemberExpression") {
    const member = propertyName(callee);
    if ((member === "batch" || member === "live") && named2(callee.object) === "query") return member === "batch" ? "query_batch" : "query_live";
  }
  return named2(callee);
}
function remoteExports(source, filename) {
  const typescript = /\.[cm]?tsx?$/.test(filename);
  let program;
  try {
    program = parseAstSync(source, filename, { lang: typescript ? "ts" : "js", sourceType: "module", strict: true }).program;
  } catch (error) {
    throw new RemoteModuleError(filename, `cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const withLoc = (node) => node.loc || typeof node.start !== "number" ? node : { ...node, loc: { start: offsetToLineCol(source, node.start) } };
  const imports = serverImports(program);
  const declared = /* @__PURE__ */ new Map();
  for (const statement of program.body) {
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations) if (declarator.id.type === "Identifier" && declarator.init) declared.set(declarator.id.name, declarator.init);
    }
  }
  const found = [];
  const add = (name, expression, at) => {
    const kind = expression && kindOf(expression, imports);
    if (!kind) throw new RemoteModuleError(filename, `\`${name}\` is exported from a remote module but is not the result of a call to \`query\`, \`query.batch\`, \`query.live\`, \`command\`, \`form\` or \`prerender\` imported from "$app/server". All exports from this file must be remote functions, and Metro finds them in the source, so create them in the export itself (\`export const ${name} = query(...)\`).`, withLoc(at));
    found.push({ name, kind });
  };
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") throw new RemoteModuleError(filename, "Cannot export `default` from a remote module: use named exports instead", withLoc(statement));
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind === "type") continue;
      throw new RemoteModuleError(filename, "`export *` cannot be used in a remote module: the exports are found in the source of this file", withLoc(statement));
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
    if (statement.source) throw new RemoteModuleError(filename, "A remote module cannot re-export from another module: the exports are found in the source of this file", withLoc(statement));
    const declaration = statement.declaration;
    if (declaration) {
      if (declaration.type === "TSTypeAliasDeclaration" || declaration.type === "TSInterfaceDeclaration") continue;
      if (declaration.type !== "VariableDeclaration") throw new RemoteModuleError(filename, `\`${declaration.id?.name ?? "default"}\` exported from a remote module is invalid: all exports from this file must be remote functions`, withLoc(declaration));
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier") throw new RemoteModuleError(filename, "A remote module cannot export a destructured declaration: each export is one remote function", withLoc(declarator));
        add(declarator.id.name, declarator.init, declarator);
      }
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.exportKind === "type") continue;
      add(exportedName(specifier.exported), declared.get(specifier.local.name), specifier);
    }
  }
  return found;
}
var RESERVED = /* @__PURE__ */ new Set(["do", "if", "in", "for", "let", "new", "try", "var", "case", "else", "enum", "eval", "null", "this", "true", "void", "with", "await", "break", "catch", "class", "const", "false", "super", "throw", "while", "yield", "delete", "export", "import", "public", "return", "static", "switch", "typeof", "default", "extends", "finally", "package", "private", "continue", "debugger", "function", "arguments", "interface", "protected", "implements", "instanceof"]);
var VALID_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
function remoteStub(exports, moduleHash) {
  const names = new Set(exports.map((entry) => entry.name));
  let namespace = "__remote";
  for (let index = 0; names.has(namespace); index++) namespace = `__remote${index}`;
  let alias = 0;
  const declarations = [];
  const reexports = [];
  for (const { name, kind } of exports) {
    const expression = `${namespace}.${kind}(${JSON.stringify(`${moduleHash}/${name}`)})`;
    if (VALID_IDENTIFIER.test(name) && !RESERVED.has(name)) {
      declarations.push(`export const ${name} = ${expression};`);
      continue;
    }
    let local = `_${alias++}`;
    while (names.has(local)) local = `_${alias++}`;
    declarations.push(`const ${local} = ${expression};`);
    reexports.push(`${local} as ${VALID_IDENTIFIER.test(name) ? name : JSON.stringify(name)}`);
  }
  return `import * as ${namespace} from ${JSON.stringify(REMOTE_RUNTIME)};

${declarations.join("\n")}${reexports.length > 0 ? `
export { ${reexports.join(", ")} };` : ""}
`;
}
function transformRemoteModule(source, filename, root) {
  return remoteStub(remoteExports(source, filename), remoteHash(filename, root));
}
var SHADOWS = [
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/client\/remote-functions\//, names: ["fetch", "location", "navigator", "window", "FinalizationRegistry", "WeakRef", "__SVELTEKIT_DEV__"] },
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/form-utils\.js$/, names: ["Blob"] },
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/utils\.js$/, names: ["btoa", "atob"] }
];
function kitGlobalsImport(filename) {
  const path = posix(filename);
  const shadow = SHADOWS.find(({ pattern }) => pattern.test(path));
  return shadow && `
import { ${shadow.names.join(", ")} } from ${JSON.stringify(REMOTE_GLOBALS)};
`;
}
var shim = (name) => join4(sourceDirectory, "remote/shims", name);
function remoteResolution(specifier, origin) {
  if (specifier.startsWith("@sveltejs/kit/src/")) return join4(kitRoot(), specifier.slice("@sveltejs/kit/".length));
  if (specifier === "@sveltejs/kit/internal") return join4(kitRoot(), "src/exports/internal/index.js");
  const kit = findKitRoot();
  if (kit === null) return void 0;
  const inside = posix(origin).startsWith(`${posix(kit)}/`);
  if (!inside) return void 0;
  switch (specifier) {
    case "#internal":
      return join4(kit, "src/exports/internal/client.js");
    case "#app/internal/transport":
      return join4(kit, "src/runtime/app/internal/transport.js");
    case "#app/paths":
      return shim("paths.ts");
    case "#app/state/client":
      return shim("state.ts");
    case "$app/env":
      return shim("env.ts");
  }
  if (specifier.startsWith(".")) {
    const target = resolve3(dirname3(origin), specifier);
    if (target === join4(kit, "src/runtime/client/client.js")) return shim("client.ts");
    if (target === join4(kit, "src/runtime/client/fetcher.js")) return shim("fetcher.ts");
  }
  return void 0;
}

// src/vite-native/resolve.ts
var VIRTUAL_ENTRY = "\0expo-svelte:entry";
var VIRTUAL_ROUTES = "\0expo-svelte:routes";
var VIRTUAL_HOOKS = "\0expo-svelte:hooks";
var VIRTUAL_CLASSES = "\0expo-svelte:classes-table.ts";
var VIRTUAL_ENV_PUBLIC = "\0expo-svelte:env-public";
var VIRTUAL_EMPTY = "\0expo-svelte:empty";
var VIRTUAL_STUB_PREFIX = "\0expo-svelte:stub:";
var VIRTUAL_ASSET_PREFIX = "\0expo-svelte:asset:";
var VIRTUAL_RAW_PREFIX = "\0expo-svelte:raw:";
var VIRTUAL_EXPO_CRYPTO = "\0expo-svelte:expo-crypto";
var isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
function isFileExactCase(filePath, dirCache) {
  const dir = dirname4(filePath);
  const name = basename2(filePath);
  if (dirCache) {
    let entries = dirCache.get(dir);
    if (entries === void 0) {
      try {
        const map = /* @__PURE__ */ new Map();
        for (const dirent of readdirSync2(dir, { withFileTypes: true })) {
          map.set(dirent.name, dirent.isFile() ? "file" : dirent.isSymbolicLink() ? "link" : "other");
        }
        entries = map;
      } catch {
        entries = null;
      }
      dirCache.set(dir, entries);
    }
    if (entries === null) return false;
    const kind = entries.get(name);
    if (kind === void 0 || kind === "other") return false;
    if (kind === "file") return true;
    return isFile(filePath);
  }
  if (!isFile(filePath)) return false;
  try {
    return readdirSync2(dir).includes(name);
  } catch {
    return true;
  }
}
function platformSpecificExtensions(platform) {
  const platPrefix = `.${platform}.`;
  return platformExtensions(platform).filter((ext) => ext.startsWith(platPrefix) || ext.startsWith(".native."));
}
function resolveWithPlatformExtensions(basePath, platform, importer, dirCache, realPathOf = realOr) {
  const exts = platformExtensions(platform);
  const platExts = platformSpecificExtensions(platform);
  const importerReal = importer ? realPathOf(importer) : "";
  const isOk = (candidate) => isFileExactCase(candidate, dirCache) && (!importerReal || importerReal !== realPathOf(candidate));
  const { stem, ext } = splitCompoundExt(basePath);
  if (ext === ".svelte" || ext === ".svelte.ts" || ext === ".svelte.js") {
    const svelteOrder = ext === ".svelte" ? [".svelte", ".svelte.ts", ".svelte.js"] : [ext, ext === ".svelte.ts" ? ".svelte.js" : ".svelte.ts"];
    if (!stem.endsWith(`.${platform}`) && !stem.endsWith(".native")) {
      for (const sExt of svelteOrder) {
        const candidate = `${stem}.${platform}${sExt}`;
        if (isOk(candidate)) return candidate;
      }
      for (const sExt of svelteOrder) {
        const candidate = `${stem}.native${sExt}`;
        if (isOk(candidate)) return candidate;
      }
    }
    for (const sExt of svelteOrder) {
      const candidate = stem + sExt;
      if (isOk(candidate)) return candidate;
    }
    return void 0;
  }
  if (ext !== "") {
    if (!stem.endsWith(`.${platform}`) && !stem.endsWith(".native")) {
      const exactPlat = `${stem}.${platform}${ext}`;
      if (isOk(exactPlat)) return exactPlat;
      for (const pExt of platExts) {
        if (!pExt.startsWith(`.${platform}.`)) continue;
        const candidate = stem + pExt;
        if (isOk(candidate)) return candidate;
      }
      const exactNative = `${stem}.native${ext}`;
      if (isOk(exactNative)) return exactNative;
      for (const pExt of platExts) {
        if (!pExt.startsWith(".native.")) continue;
        const candidate = stem + pExt;
        if (isOk(candidate)) return candidate;
      }
    }
    if (isOk(basePath)) return basePath;
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      for (const gExt of [".ts", ".tsx", ".mts", ".cts", ".jsx"]) {
        const candidate = stem + gExt;
        if (isOk(candidate)) return candidate;
      }
    }
  }
  for (const candExt of exts) {
    const candidate = basePath + candExt;
    if (isOk(candidate)) return candidate;
  }
  for (const candExt of exts) {
    const indexCandidate = join5(basePath, `index${candExt}`);
    if (isOk(indexCandidate)) return indexCandidate;
  }
  return void 0;
}
function upgradeToPlatformVariant(filePath, importer, platform, dirCache, realPathOf = realOr) {
  const { stem, ext } = splitCompoundExt(filePath);
  if (!ext || isAssetPath(filePath)) return filePath;
  if (stem.endsWith(`.${platform}`) || stem.endsWith(".native")) return filePath;
  const importerReal = importer ? realPathOf(importer) : "";
  const isDistinct = (candidate) => isFileExactCase(candidate, dirCache) && importerReal !== realPathOf(candidate);
  const platExts = platformSpecificExtensions(platform);
  const svelteOnly = ext === ".svelte" || ext === ".svelte.ts" || ext === ".svelte.js";
  const exactPlat = `${stem}.${platform}${ext}`;
  if (isDistinct(exactPlat)) return exactPlat;
  for (const pExt of platExts) {
    if (!pExt.startsWith(`.${platform}.`)) continue;
    if (svelteOnly && !pExt.includes(".svelte")) continue;
    const candidate = stem + pExt;
    if (isDistinct(candidate)) return candidate;
  }
  const exactNative = `${stem}.native${ext}`;
  if (isDistinct(exactNative)) return exactNative;
  for (const pExt of platExts) {
    if (!pExt.startsWith(".native.")) continue;
    if (svelteOnly && !pExt.includes(".svelte")) continue;
    const candidate = stem + pExt;
    if (isDistinct(candidate)) return candidate;
  }
  return filePath;
}
function lookupPackageAliasField(spec, importer, platform, cache) {
  if (!importer || importer.startsWith("\0")) return void 0;
  let dir = dirname4(importer);
  let entry;
  const visited = [];
  for (let depth = 0; depth < 8; depth++) {
    if (cache.has(dir)) {
      entry = cache.get(dir);
      break;
    }
    visited.push(dir);
    const manifest = join5(dir, "package.json");
    if (existsSync3(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync3(manifest, "utf8"));
        const merged = {};
        for (const field of [pkg.browser, pkg["react-native"]]) {
          if (field && typeof field === "object" && !Array.isArray(field)) {
            for (const [k, v] of Object.entries(field)) {
              if (v === false || typeof v === "string") merged[k] = v;
            }
          }
        }
        entry = Object.keys(merged).length > 0 ? { dir, map: merged } : null;
      } catch {
        entry = null;
      }
      break;
    }
    const parent = dirname4(dir);
    if (parent === dir) {
      entry = null;
      break;
    }
    dir = parent;
  }
  const resolvedEntry = entry ?? null;
  for (const d of visited) cache.set(d, resolvedEntry);
  if (!resolvedEntry) return void 0;
  const { dir: pkgDir, map } = resolvedEntry;
  let mapped;
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const absTarget = resolve4(dirname4(importer), spec);
    const rel = relative3(pkgDir, absTarget).replaceAll("\\", "/");
    if (!rel.startsWith("..")) {
      const normalized = `./${rel}`;
      const candidates = [normalized];
      if (!extname2(normalized)) {
        candidates.push(`${normalized}.js`, `${normalized}.ts`, `${normalized}.cjs`, `${normalized}.mjs`);
      } else {
        candidates.push(normalized.slice(0, -extname2(normalized).length));
      }
      for (const key of candidates) {
        if (key in map) {
          mapped = map[key];
          break;
        }
      }
    }
  } else if (spec in map) {
    mapped = map[spec];
  }
  if (mapped === void 0) return void 0;
  if (mapped === false) return { kind: "empty" };
  if (mapped.startsWith("./") || mapped.startsWith("../")) {
    const targetFile = resolveWithPlatformExtensions(resolve4(pkgDir, mapped), platform);
    if (!targetFile || realOr(targetFile) === realOr(importer)) return void 0;
    return { kind: "file", path: targetFile };
  }
  return { kind: "specifier", specifier: mapped };
}
function resolvePackageWithPlatformVariants(specifier, importer, appPkgAnchor, platform) {
  const parts = specifier.split("/");
  const pkgName = specifier.startsWith("@") ? parts.length >= 2 ? `${parts[0]}/${parts[1]}` : "" : parts[0] ?? "";
  if (!pkgName) return void 0;
  const subpath = specifier.slice(pkgName.length).replace(/^\//, "");
  const resolvers = [];
  if (importer && !importer.startsWith("\0")) {
    try {
      resolvers.push(createRequire3(importer));
    } catch {
    }
  }
  resolvers.push(createRequire3(appPkgAnchor));
  let pkgJsonPath;
  for (const req of resolvers) {
    try {
      pkgJsonPath = req.resolve(`${pkgName}/package.json`);
      break;
    } catch {
    }
  }
  if (!pkgJsonPath) return void 0;
  const pkgDir = dirname4(pkgJsonPath);
  if (subpath) {
    return resolveWithPlatformExtensions(join5(pkgDir, subpath), platform);
  }
  try {
    const pkg = JSON.parse(readFileSync3(pkgJsonPath, "utf8"));
    const entries = [pkg["react-native"], pkg.module, pkg.main, "index"].filter(
      (v) => typeof v === "string" && v.length > 0
    );
    for (const entry of entries) {
      const hit = resolveWithPlatformExtensions(join5(pkgDir, entry), platform);
      if (hit) return hit;
    }
  } catch {
  }
  return void 0;
}
function generateVirtualRoutes(options) {
  const routesRoot = resolve4(options.root, "src/routes");
  const tree = buildTree(routeFilesSync(routesRoot, { lab: options.lab }));
  const code = (file) => `require(${JSON.stringify(resolve4(routesRoot, file))}).default`;
  return `export const variant = ${JSON.stringify(options.variant)};
export const lab = ${options.lab};
export const tree = ${serializeRouteTree(tree, code)};
`;
}
function generateVirtualHooks(options) {
  const file = hooksFile(options.root);
  if (file === void 0) {
    return `import { registerHooks } from "expo-svelte/app";
registerHooks({});
`;
  }
  return `import { registerHooks } from "expo-svelte/app";
import * as hooks from ${JSON.stringify(file)};
registerHooks(hooks);
`;
}
function generateVirtualEntry(options) {
  const polyfills = `import "@react-native/js-polyfills/console.js";
import "@react-native/js-polyfills/error-guard.js";
`;
  const prelude = `${polyfills}import { createFabricApp, remountSurfaces } from "expo-svelte/app";
import "expo-svelte/hooks";
`;
  const hot = options.dev ? `if (import.meta.hot) import.meta.hot.accept(() => remountSurfaces());
` : "";
  if (options.customRoot) {
    const rootComp = resolve4(options.root, options.customRoot);
    return `${prelude}import App from ${JSON.stringify(rootComp)};
createFabricApp(App, {});
${hot}`;
  }
  const routesRoot = resolve4(options.root, "src/routes");
  const layout = resolve4(routesRoot, findRootLayoutFile(routesRoot));
  return `${prelude}import App from ${JSON.stringify(layout)};
import { tree } from "expo-svelte/routes";
createFabricApp(App, { tree });
${hot}`;
}
function generateVirtualPublicEnv(env) {
  const lines = Object.entries(env).filter(([key]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`);
  return lines.length > 0 ? `${lines.join("\n")}
` : "export {};\n";
}
function expoCryptoShimSource() {
  return `import QuickCrypto from "react-native-quick-crypto";
export const CryptoDigestAlgorithm = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
  MD2: "MD2",
  MD4: "MD4",
  MD5: "MD5",
};
export const CryptoEncoding = { HEX: "hex", BASE64: "base64" };
export function randomUUID() { return QuickCrypto.randomUUID(); }
export function getRandomBytes(byteCount) { return new Uint8Array(QuickCrypto.randomBytes(byteCount)); }
export async function getRandomBytesAsync(byteCount) { return getRandomBytes(byteCount); }
export function getRandomValues(typedArray) { return QuickCrypto.getRandomValues(typedArray); }
export async function digestStringAsync(algorithm, data, options = {}) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const enc = options.encoding === "base64" ? "base64" : "hex";
  return QuickCrypto.createHash(alg).update(data, "utf8").digest(enc);
}
export async function digest(algorithm, data) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const bytes = QuickCrypto.createHash(alg).update(new Uint8Array(data)).digest();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
`;
}
function createNativeResolvePlugin(options) {
  const requireFromApp = createRequire3(join5(options.root, "package.json"));
  const reactNativeRoot = dirname4(requireFromApp.resolve("react-native/package.json"));
  const requireFromRn = createRequire3(join5(reactNativeRoot, "package.json"));
  const requireFromPkg = createRequire3(join5(packageRoot, "package.json"));
  const svelteRoot = dirname4((() => {
    try {
      return requireFromApp.resolve("svelte/package.json");
    } catch {
      return createRequire3(import.meta.url).resolve("svelte/package.json");
    }
  })());
  const appPkgAnchor = join5(options.root, "package.json");
  const normalizedPkgRoot = realOr(packageRoot).replaceAll("\\", "/");
  const normalizedAppRoot = realOr(options.root).replaceAll("\\", "/");
  const pushClient = realOr(sourceFile("push/push.svelte.ts"));
  const pushAbsent = sourceFile("push/absent.ts");
  const withoutExt = (p) => p.replace(/\.[cm]?[jt]sx?$/, "");
  const stubbedFiles = /* @__PURE__ */ new Map();
  for (const file of options.stubbedFiles) stubbedFiles.set(withoutExt(resolve4(file)), relative3(options.root, withoutExt(resolve4(file))));
  const stubbedDirs = options.stubbedDirectories.map((dir) => ({
    prefix: resolve4(dir).replace(/[\\/]+$/, "") + sep2,
    label: `${relative3(options.root, resolve4(dir))}/`
  }));
  const enabledLibs = options.libraries;
  const omitFabricBridge = options.platform === "android" && options.fabric === false;
  const fabricBridgeSet = omitFabricBridge ? new Set(fabricBridgePackages) : null;
  const disabledLibraries = new Set(
    enabledLibs !== void 0 ? libraryNames.filter((name) => !enabledLibs.includes(name)) : []
  );
  if (fabricBridgeSet) {
    for (const name of fabricBridgeSet) disabledLibraries.add(name);
  }
  const liveDirectionRedirects = /* @__PURE__ */ new Map();
  const liveDirectionRealRoot = options.liveDirectionRoot ? realOr(options.liveDirectionRoot) : void 0;
  const isInsideLiveDirection = (file) => Boolean(file && options.liveDirectionRoot && (file.startsWith(options.liveDirectionRoot) || liveDirectionRealRoot !== void 0 && realOr(file).startsWith(liveDirectionRealRoot)));
  if (options.liveDirectionRoot) {
    const shims = join5(options.liveDirectionRoot, "src", "shims");
    const i18nShim = join5(shims, "I18nManager.js");
    const modalShim = join5(shims, "Modal.js");
    const rnI18n = join5(reactNativeRoot, "Libraries/ReactNative/I18nManager.js");
    const rnModal = join5(reactNativeRoot, "Libraries/Modal/Modal.js");
    if (existsSync3(i18nShim) && existsSync3(rnI18n)) liveDirectionRedirects.set(realOr(rnI18n), i18nShim);
    if (existsSync3(modalShim) && existsSync3(rnModal)) liveDirectionRedirects.set(realOr(rnModal), modalShim);
  }
  const assets = /* @__PURE__ */ new Map();
  const stubContents = /* @__PURE__ */ new Map();
  const pkgAliasCache = /* @__PURE__ */ new Map();
  let cachedClassesCode;
  const registerStub = (name, message) => {
    const id = `${VIRTUAL_STUB_PREFIX}${name}`;
    if (!stubContents.has(id)) stubContents.set(id, esmStubSource(name, options.variant, message));
    return id;
  };
  const pickExportTarget = (baseDir, node, conditions) => {
    if (typeof node === "string") return join5(baseDir, node);
    if (node && typeof node === "object") {
      const rec = node;
      for (const cond of conditions) {
        if (cond in rec) {
          const hit = pickExportTarget(baseDir, rec[cond], conditions);
          if (hit) return hit;
        }
      }
    }
    return void 0;
  };
  const expoSvelteExports = JSON.parse(readFileSync3(join5(packageRoot, "package.json"), "utf8")).exports ?? {};
  const resolveExpoSvelteExport = (specifier) => {
    const sub = specifier === "expo-svelte" ? "." : `./${specifier.slice("expo-svelte/".length)}`;
    return pickExportTarget(packageRoot, expoSvelteExports[sub], ["expo-svelte-source", "default", "import"]);
  };
  const svelteExports = JSON.parse(readFileSync3(join5(svelteRoot, "package.json"), "utf8")).exports ?? {};
  const resolveSvelteImport = (specifier) => {
    const sub = specifier === "svelte" ? "." : `./${specifier.slice("svelte/".length)}`;
    return pickExportTarget(svelteRoot, svelteExports[sub], ["browser", "import", "default", "require"]);
  };
  const dirEntriesCache = /* @__PURE__ */ new Map();
  const realPathCache = /* @__PURE__ */ new Map();
  const cachedRealOr = (p) => {
    let hit = realPathCache.get(p);
    if (hit === void 0) {
      hit = realOr(p);
      realPathCache.set(p, hit);
    }
    return hit;
  };
  const context = {
    assets,
    invalidateVirtuals() {
      cachedClassesCode = void 0;
      dirEntriesCache.clear();
      realPathCache.clear();
    }
  };
  const plugin = {
    name: "expo-svelte:native-resolve",
    enforce: "pre",
    async resolveId(source, importer, resolveOpts) {
      if (source.startsWith("\0expo-svelte:")) return source;
      if (source === "virtual:expo-svelte/entry") return VIRTUAL_ENTRY;
      const qIdx = source.indexOf("?");
      if (qIdx >= 0) {
        const query = source.slice(qIdx + 1);
        const params = new URLSearchParams(query);
        if (params.has("raw")) {
          const bareSource = source.slice(0, qIdx);
          const candidate = isAbsolute(bareSource) ? bareSource : importer && !importer.startsWith("\0") && (bareSource.startsWith("./") || bareSource.startsWith("../")) ? resolve4(dirname4(importer), bareSource) : void 0;
          if (candidate && isFile(candidate)) return `${VIRTUAL_RAW_PREFIX}${candidate}`;
          const viaResolve = await this.resolve(bareSource, importer, { ...resolveOpts, skipSelf: true });
          const clean = viaResolve?.id.split("?")[0];
          if (clean && !clean.startsWith("\0") && isFile(clean)) return `${VIRTUAL_RAW_PREFIX}${clean}`;
        }
      }
      const fromEntry = importer === VIRTUAL_ENTRY || importer !== void 0 && importer.replaceAll("\\", "/").endsWith("/.expo-svelte/entry.ts");
      if (source === "expo-svelte/routes" || source === "./routes" && fromEntry) return VIRTUAL_ROUTES;
      if (source === "expo-svelte/hooks" || source === "./hooks" && fromEntry) return VIRTUAL_HOOKS;
      if (source === "expo-svelte/classes-table") return options.css ? VIRTUAL_CLASSES : sourceFile("css/empty-table.ts");
      if (source === "$env/static/public") return VIRTUAL_ENV_PUBLIC;
      if (isServerOnlySpecifier(source)) {
        throw new Error(`Server-only import in native bundle: ${source}`);
      }
      const aliasedCrypto = NODE_CRYPTO.has(source);
      let moduleName = aliasedCrypto ? QUICK_CRYPTO : source;
      const effectiveImporter = aliasedCrypto ? join5(packageRoot, "package.json") : importer;
      if (!aliasedCrypto) {
        const pkgAlias = lookupPackageAliasField(moduleName, effectiveImporter, options.platform, pkgAliasCache);
        if (pkgAlias?.kind === "empty") return VIRTUAL_EMPTY;
        if (pkgAlias?.kind === "file") return pkgAlias.path;
        if (pkgAlias?.kind === "specifier") moduleName = pkgAlias.specifier;
      }
      if (moduleName === "expo-crypto" && options.expoCryptoShim) {
        return VIRTUAL_EXPO_CRYPTO;
      }
      const stubbedPkg = options.stubbedPackages.find((name) => isInPackage(moduleName, name));
      if (stubbedPkg !== void 0) return registerStub(stubbedPkg);
      if (stubbedFiles.size > 0 && effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../"))) {
        const key = withoutExt(resolve4(dirname4(effectiveImporter), moduleName));
        const label = stubbedFiles.get(key);
        if (label !== void 0) return registerStub(label);
      }
      if (effectiveImporter) {
        const remote = remoteResolution(moduleName, effectiveImporter);
        if (remote !== void 0) return remote;
      }
      const kit = kitResolution(moduleName);
      if (kit !== void 0) return kit;
      if (moduleName === "expo-svelte" || moduleName.startsWith("expo-svelte/")) {
        const selfTarget = resolveExpoSvelteExport(moduleName);
        if (selfTarget) return upgradeToPlatformVariant(selfTarget, effectiveImporter, options.platform, dirEntriesCache, cachedRealOr);
      }
      if (moduleName === "svelte/reactivity/window") return sourceFile("reactivity-window.ts");
      if (moduleName === "svelte" || moduleName.startsWith("svelte/")) {
        const svelteFile = resolveSvelteImport(moduleName);
        if (svelteFile) return svelteFile;
      }
      if (moduleName === "react-native" && effectiveImporter && isLiteOrigin(effectiveImporter)) {
        return sourceFile("fabric/react-native-lite.ts");
      }
      if (moduleName === "esm-env") return sourceFile("environment.ts");
      if (options.dev && (moduleName === "react-native/Libraries/Utilities/HMRClient" || moduleName === "react-native/Libraries/Utilities/HMRClient.js" || moduleName === "@expo/metro/metro-runtime/modules/HMRClient" || moduleName === "metro-runtime/src/modules/HMRClient")) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }
      if (moduleName.startsWith("@react-native/js-polyfills/")) {
        try {
          return requireFromRn.resolve(moduleName);
        } catch {
          return requireFromApp.resolve(moduleName);
        }
      }
      if (moduleName === "react-native/asset-registry") {
        const hit = resolveWithPlatformExtensions(join5(reactNativeRoot, "src/asset-registry"), options.platform, void 0, dirEntriesCache, cachedRealOr);
        if (hit) return hit;
      }
      if (moduleName.startsWith("react-native/Libraries/") || moduleName.startsWith("react-native/src/")) {
        const subpath = moduleName.slice("react-native/".length);
        const hit = resolveWithPlatformExtensions(join5(reactNativeRoot, subpath), options.platform, void 0, dirEntriesCache, cachedRealOr);
        if (hit) {
          const rewritten2 = rewriteResolvedFile(hit);
          if (rewritten2) return rewritten2;
          const liveRedirect2 = liveDirectionRedirects.get(cachedRealOr(hit));
          if (liveRedirect2 && !isInsideLiveDirection(effectiveImporter)) {
            return liveRedirect2;
          }
          return hit;
        }
      }
      const vendored = vendoredImport(moduleName);
      const maybeOptional = vendored ?? (moduleName.startsWith("#vendor/") ? vendoredImport(moduleName.slice("#vendor/".length)) : void 0);
      if (maybeOptional && disabledLibraries.has(maybeOptional.vendored.name)) {
        const name = maybeOptional.vendored.name;
        const msg = fabricBridgeSet?.has(name) ? `${name} is not linked on Android because fabric: false is set in expo-svelte plugin options.` : enableMessage(name);
        return registerStub(name, msg);
      }
      if (vendored) {
        const target = vendored.subpath ? join5(vendoredRoot(vendored.vendored.name), vendored.subpath) : vendoredRoot(vendored.vendored.name);
        const direct = resolveWithPlatformExtensions(target, options.platform, void 0, dirEntriesCache, cachedRealOr);
        if (direct) return direct;
        const resolved2 = await this.resolve(target, effectiveImporter, { ...resolveOpts, skipSelf: true });
        if (resolved2) return upgradeToPlatformVariant(resolved2.id, effectiveImporter, options.platform, dirEntriesCache, cachedRealOr);
      }
      if (isAssetPath(moduleName)) {
        const candidatePath = isAbsolute(moduleName) ? moduleName : effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../")) ? resolve4(dirname4(effectiveImporter), moduleName) : void 0;
        if (candidatePath) {
          const discovered = discoverAsset(candidatePath, options.root, options.platform);
          if (discovered) {
            assets.set(discovered.canonicalPath, discovered);
            return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
          }
        }
      }
      const isBare = !moduleName.startsWith(".") && !isAbsolute(moduleName) && !moduleName.startsWith("#") && !moduleName.startsWith("$");
      let resolved = null;
      if (isBare) {
        if (!effectiveImporter || effectiveImporter.startsWith("\0")) {
          resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
        } else {
          const normImp = cachedRealOr(effectiveImporter).replaceAll("\\", "/");
          const outsideApp = !normImp.startsWith(`${normalizedAppRoot}/`) || normImp.startsWith(`${normalizedPkgRoot}/`);
          const inNodeModules = normImp.includes("/node_modules/") && !normImp.startsWith(`${normalizedPkgRoot}/`);
          if (outsideApp && !inNodeModules) {
            resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
          }
        }
      }
      if (!resolved) {
        resolved = await this.resolve(moduleName, effectiveImporter, { ...resolveOpts, skipSelf: true });
      }
      if (!resolved) {
        if (moduleName.startsWith("./") || moduleName.startsWith("../") || isAbsolute(moduleName)) {
          const base = isAbsolute(moduleName) ? moduleName : effectiveImporter && !effectiveImporter.startsWith("\0") ? resolve4(dirname4(effectiveImporter), moduleName) : void 0;
          const platHit = base ? resolveWithPlatformExtensions(base, options.platform, effectiveImporter) : void 0;
          if (platHit) resolved = { id: platHit, external: false };
        } else if (isBare) {
          const pkgPlatHit = resolvePackageWithPlatformVariants(moduleName, effectiveImporter, appPkgAnchor, options.platform);
          if (pkgPlatHit) resolved = { id: pkgPlatHit, external: false };
        }
      }
      if (!resolved || resolved.external) {
        if (isBare) {
          for (const candidate of [`${moduleName}/`, moduleName]) {
            for (const req of [
              ...effectiveImporter && !effectiveImporter.startsWith("\0") ? [createRequire3(effectiveImporter)] : [],
              requireFromApp,
              requireFromPkg
            ]) {
              try {
                const hit = req.resolve(candidate);
                if (isAbsolute(hit)) {
                  resolved = { id: hit, external: false };
                  break;
                }
              } catch {
              }
            }
            if (resolved && !resolved.external) break;
          }
        }
      }
      if (!resolved || resolved.external) return resolved;
      let cleanPath = resolved.id.split("?")[0];
      if (cleanPath.startsWith("\0")) return resolved;
      if (!isFileExactCase(cleanPath, dirEntriesCache)) {
        const ext = extname2(cleanPath);
        const stem = ext ? cleanPath.slice(0, -ext.length) : cleanPath;
        const exactHit = resolveWithPlatformExtensions(stem, options.platform, effectiveImporter, dirEntriesCache, cachedRealOr);
        cleanPath = exactHit ?? cachedRealOr(cleanPath);
      }
      if (isAssetPath(cleanPath)) {
        const discovered = discoverAsset(cleanPath, options.root, options.platform);
        if (discovered) {
          assets.set(discovered.canonicalPath, discovered);
          return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
        }
      }
      let finalPath = upgradeToPlatformVariant(cleanPath, effectiveImporter, options.platform, dirEntriesCache, cachedRealOr);
      if (vendored === void 0) {
        const redirected = redirectVendoredNodeModule(finalPath);
        if (redirected !== void 0) {
          if (options.stubbedPackages.includes(redirected.name)) return registerStub(redirected.name);
          if (disabledLibraries.has(redirected.name)) return registerStub(redirected.name, enableMessage(redirected.name));
          if (redirected.exactFile) {
            finalPath = upgradeToPlatformVariant(redirected.exactFile, effectiveImporter, options.platform, dirEntriesCache, cachedRealOr);
          } else {
            const vendorResolved = await this.resolve(redirected.rootDir, effectiveImporter, { ...resolveOpts, skipSelf: true });
            if (vendorResolved) finalPath = upgradeToPlatformVariant(vendorResolved.id, effectiveImporter, options.platform, dirEntriesCache, cachedRealOr);
          }
        }
      }
      const fileLabel = stubbedFiles.get(withoutExt(finalPath));
      if (fileLabel !== void 0) return registerStub(fileLabel);
      for (const dir of stubbedDirs) {
        if (finalPath.startsWith(dir.prefix)) return registerStub(dir.label);
      }
      if (finalPath.endsWith("push.svelte.ts") && options.pushOff && cachedRealOr(finalPath) === pushClient) {
        return pushAbsent;
      }
      if (options.dev && finalPath.replaceAll("\\", "/").endsWith("react-native/Libraries/Utilities/HMRClient.js")) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }
      const rewritten = rewriteResolvedFile(finalPath);
      if (rewritten) return rewritten;
      const liveRedirect = liveDirectionRedirects.get(cachedRealOr(finalPath));
      if (liveRedirect && !isInsideLiveDirection(effectiveImporter)) {
        return liveRedirect;
      }
      if (isServerOnlyFile(finalPath)) {
        throw new Error(`Server-only file in native bundle: ${finalPath}`);
      }
      return finalPath === resolved.id ? resolved : finalPath;
    },
    load: {
      filter: { id: /^\0expo-svelte:/ },
      async handler(id) {
        if (id === VIRTUAL_EMPTY) return "export default {};\n";
        if (id === VIRTUAL_ENTRY) return generateVirtualEntry(options);
        if (id === VIRTUAL_ROUTES) return generateVirtualRoutes(options);
        if (id === VIRTUAL_HOOKS) return generateVirtualHooks(options);
        if (id === VIRTUAL_ENV_PUBLIC) return generateVirtualPublicEnv(options.publicEnv);
        if (id === VIRTUAL_EXPO_CRYPTO) return expoCryptoShimSource();
        if (id === VIRTUAL_CLASSES) {
          if (cachedClassesCode === void 0 && options.css) {
            const built = await buildClasses({ root: options.root, css: options.css, variant: options.variant, includeUnsupported: options.dev, continuousCorners: options.continuousCorners });
            cachedClassesCode = readFileSync3(built.file, "utf8");
          }
          return { code: cachedClassesCode ?? "export const classes = {};\n", map: null, moduleType: "ts" };
        }
        if (id.startsWith(VIRTUAL_STUB_PREFIX)) {
          return stubContents.get(id) ?? esmStubSource(id.slice(VIRTUAL_STUB_PREFIX.length), options.variant);
        }
        if (id.startsWith(VIRTUAL_ASSET_PREFIX)) {
          const canonical = id.slice(VIRTUAL_ASSET_PREFIX.length);
          const asset = assets.get(canonical);
          if (!asset) throw new Error(`expo-svelte: missing discovered asset for ${canonical}`);
          return { code: assetModuleSource(asset), map: null, moduleType: "js" };
        }
        if (id.startsWith(VIRTUAL_RAW_PREFIX)) {
          const filePath = id.slice(VIRTUAL_RAW_PREFIX.length);
          return { code: `export default ${JSON.stringify(readFileSync3(filePath, "utf8"))};
`, map: null, moduleType: "js" };
        }
        return null;
      }
    }
  };
  return { plugin, context };
}

// src/vite-native/transform.ts
import { createHash as createHash3 } from "node:crypto";
import { existsSync as existsSync5, mkdirSync as mkdirSync3, readFileSync as readFileSync6, statSync as statSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { createRequire as createRequire6 } from "node:module";
import { join as join8 } from "node:path";
import remapping from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";

// src/svelte-compiler.ts
import * as nodeModule from "node:module";
import { readFileSync as readFileSync4, realpathSync as realpathSync2 } from "node:fs";
import { basename as basename3, dirname as dirname5, join as join6 } from "node:path";
import { fileURLToPath } from "node:url";
var require2 = nodeModule.createRequire(import.meta.url);
var compiler = null;
function svelteCompiler() {
  if (compiler) return compiler;
  const root = dirname5(require2.resolve("svelte/package.json"));
  acceptDirectivesIn(root);
  compiler = require2(join6(root, "src/compiler/index.js"));
  return compiler;
}
var VISITORS = "src/compiler/phases/2-analyze/visitors";
var REFUSAL = "incompatible_with_custom_renderer";
var REFUSALS = {
  "TransitionDirective.js": "	if (custom_renderer) {\n		const directive = node.intro && node.outro ? '`transition:`' : node.intro ? '`in:`' : '`out:`';\n		e.incompatible_with_custom_renderer(node, directive);\n	}\n\n",
  "AnimateDirective.js": "	if (custom_renderer) {\n		e.incompatible_with_custom_renderer(node, '`animate:`');\n	}\n\n"
};
function acceptDirectives(file, source) {
  if (!source.includes(REFUSAL)) return source;
  const block = REFUSALS[file];
  if (block === void 0) throw new Error(`${file} is not one of the Svelte files whose refusal of the transition directives is removed (${Object.keys(REFUSALS).join(", ")})`);
  if (!source.includes(block)) {
    throw new Error(
      `expo-svelte: ${file} of the installed Svelte refuses \`transition:\`, \`in:\`, \`out:\` and \`animate:\` on a custom renderer in a form this version of the library does not know how to remove (Svelte was updated: the library is written against Svelte ${requiredSvelte.version}, which the guide installs).`
    );
  }
  const accepted = source.replace(block, "");
  if (accepted.includes(`${REFUSAL}(`)) throw new Error(`expo-svelte: ${file} of the installed Svelte refuses a directive in more than one place`);
  return accepted;
}
var hookedFor;
function acceptDirectivesIn(root) {
  if (hookedFor !== void 0) return;
  const needed = Object.keys(REFUSALS).map((file) => realpathSync2(join6(root, VISITORS, file))).filter((path) => readFileSync4(path, "utf8").includes(REFUSAL));
  if (needed.length === 0) return;
  const register = nodeModule.registerHooks;
  if (typeof register !== "function") {
    throw new Error(
      `expo-svelte: Svelte's compiler refuses \`transition:\`, \`in:\`, \`out:\` and \`animate:\` on native elements, and the Metro transformer removes the refusal as the compiler loads (\`module.registerHooks\`), which Node ${process.version} does not have: use Node 22.15 or newer (the library asks for 22.17, 24.3 or 26).`
    );
  }
  register({
    load(url, context, next) {
      const result = next(url, context);
      if (!url.startsWith("file:") || result.source === void 0 || result.source === null) return result;
      let path;
      try {
        path = realpathSync2(fileURLToPath(url));
      } catch {
        return result;
      }
      if (!needed.includes(path)) return result;
      const text = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
      return { ...result, source: acceptDirectives(basename3(path), text) };
    }
  });
  hookedFor = root;
}

// src/vite-native/rn-imports.ts
var def = (path) => ({ path, exportKind: "default" });
var ns = (path) => ({ path, exportKind: "namespace" });
var named = (path, exportName) => ({ path, exportKind: exportName });
var RN_SYMBOL_IMPORTS = {
  // Components
  ActivityIndicator: def("react-native/Libraries/Components/ActivityIndicator/ActivityIndicator"),
  Button: def("react-native/Libraries/Components/Button"),
  EventEmitter: def("react-native/Libraries/vendor/emitter/EventEmitter"),
  FlatList: def("react-native/Libraries/Lists/FlatList"),
  Image: def("react-native/Libraries/Image/Image"),
  ImageBackground: def("react-native/Libraries/Image/ImageBackground"),
  KeyboardAvoidingView: def("react-native/Libraries/Components/Keyboard/KeyboardAvoidingView"),
  Modal: def("react-native/Libraries/Modal/Modal"),
  Pressable: def("react-native/Libraries/Components/Pressable/Pressable"),
  RefreshControl: def("react-native/Libraries/Components/RefreshControl/RefreshControl"),
  SafeAreaView: def("react-native/Libraries/Components/SafeAreaView/SafeAreaView"),
  ScrollView: def("react-native/Libraries/Components/ScrollView/ScrollView"),
  SectionList: def("react-native/Libraries/Lists/SectionList"),
  StatusBar: def("react-native/Libraries/Components/StatusBar/StatusBar"),
  Switch: def("react-native/Libraries/Components/Switch/Switch"),
  Text: def("react-native/Libraries/Text/Text"),
  TextInput: def("react-native/Libraries/Components/TextInput/TextInput"),
  TouchableHighlight: def("react-native/Libraries/Components/Touchable/TouchableHighlight"),
  TouchableNativeFeedback: def("react-native/Libraries/Components/Touchable/TouchableNativeFeedback"),
  TouchableOpacity: def("react-native/Libraries/Components/Touchable/TouchableOpacity"),
  TouchableWithoutFeedback: def("react-native/Libraries/Components/Touchable/TouchableWithoutFeedback"),
  View: def("react-native/Libraries/Components/View/View"),
  VirtualizedList: def("react-native/Libraries/Lists/VirtualizedList"),
  VirtualizedSectionList: def("react-native/Libraries/Lists/VirtualizedSectionList"),
  unstable_NativeText: named("react-native/Libraries/Text/TextNativeComponent", "NativeText"),
  unstable_NativeView: def("react-native/Libraries/Components/View/ViewNativeComponent"),
  unstable_TextAncestorContext: def("react-native/Libraries/Text/TextAncestorContext"),
  // APIs
  AccessibilityInfo: def("react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo"),
  ActionSheetIOS: def("react-native/Libraries/ActionSheetIOS/ActionSheetIOS"),
  Alert: def("react-native/Libraries/Alert/Alert"),
  Animated: def("react-native/Libraries/Animated/Animated"),
  Appearance: ns("react-native/Libraries/Utilities/Appearance"),
  AppRegistry: named("react-native/Libraries/ReactNative/AppRegistry", "AppRegistry"),
  AppState: def("react-native/Libraries/AppState/AppState"),
  AssetRegistry: named("react-native/src/private/assets/AssetRegistry", "AssetRegistry"),
  BackHandler: def("react-native/Libraries/Utilities/BackHandler"),
  codegenNativeCommands: def("react-native/Libraries/Utilities/codegenNativeCommands"),
  codegenNativeComponent: def("react-native/Libraries/Utilities/codegenNativeComponent"),
  DeviceEventEmitter: def("react-native/Libraries/EventEmitter/RCTDeviceEventEmitter"),
  DeviceInfo: def("react-native/Libraries/Utilities/DeviceInfo"),
  DevSettings: def("react-native/Libraries/Utilities/DevSettings"),
  Dimensions: def("react-native/Libraries/Utilities/Dimensions"),
  DynamicColorIOS: named("react-native/Libraries/StyleSheet/PlatformColorValueTypesIOS", "DynamicColorIOS"),
  Easing: def("react-native/Libraries/Animated/Easing"),
  findNodeHandle: named("react-native/Libraries/ReactNative/RendererProxy", "findNodeHandle"),
  I18nManager: def("react-native/Libraries/ReactNative/I18nManager"),
  Keyboard: def("react-native/Libraries/Components/Keyboard/Keyboard"),
  LayoutAnimation: def("react-native/Libraries/LayoutAnimation/LayoutAnimation"),
  Linking: def("react-native/Libraries/Linking/Linking"),
  LogBox: def("react-native/Libraries/LogBox/LogBox"),
  NativeAppEventEmitter: def("react-native/Libraries/EventEmitter/RCTNativeAppEventEmitter"),
  NativeComponentRegistry: ns("react-native/Libraries/NativeComponent/NativeComponentRegistry"),
  NativeEventEmitter: def("react-native/Libraries/EventEmitter/NativeEventEmitter"),
  NativeModules: def("react-native/Libraries/BatchedBridge/NativeModules"),
  Networking: def("react-native/Libraries/Network/RCTNetworking"),
  PanResponder: def("react-native/Libraries/Interaction/PanResponder"),
  PermissionsAndroid: def("react-native/Libraries/PermissionsAndroid/PermissionsAndroid"),
  PixelRatio: def("react-native/Libraries/Utilities/PixelRatio"),
  Platform: def("react-native/Libraries/Utilities/Platform"),
  PlatformColor: named("react-native/Libraries/StyleSheet/PlatformColorValueTypes", "PlatformColor"),
  processColor: def("react-native/Libraries/StyleSheet/processColor"),
  registerCallableModule: def("react-native/Libraries/Core/registerCallableModule"),
  requireNativeComponent: def("react-native/Libraries/ReactNative/requireNativeComponent"),
  ReactNativeVersion: def("react-native/Libraries/Core/ReactNativeVersion"),
  RootTagContext: named("react-native/Libraries/ReactNative/RootTag", "RootTagContext"),
  Settings: def("react-native/Libraries/Settings/Settings"),
  Share: def("react-native/Libraries/Share/Share"),
  StyleSheet: def("react-native/Libraries/StyleSheet/StyleSheet"),
  Systrace: ns("react-native/Libraries/Performance/Systrace"),
  ToastAndroid: def("react-native/Libraries/Components/ToastAndroid/ToastAndroid"),
  TurboModuleRegistry: ns("react-native/Libraries/TurboModule/TurboModuleRegistry"),
  UIManager: def("react-native/Libraries/ReactNative/UIManager"),
  useAnimatedColor: def("react-native/Libraries/Animated/useAnimatedColor"),
  useAnimatedValue: def("react-native/Libraries/Animated/useAnimatedValue"),
  useAnimatedValueXY: def("react-native/Libraries/Animated/useAnimatedValueXY"),
  useAppState: def("react-native/Libraries/AppState/useAppState"),
  useColorScheme: def("react-native/Libraries/Utilities/useColorScheme"),
  usePressability: def("react-native/Libraries/Pressability/usePressability"),
  useWindowDimensions: def("react-native/Libraries/Utilities/useWindowDimensions"),
  Vibration: def("react-native/Libraries/Vibration/Vibration")
};
function esmImportLine(local, target) {
  const path = JSON.stringify(target.path);
  if (target.exportKind === "default") return `import ${local} from ${path};`;
  if (target.exportKind === "namespace") return `import * as ${local} from ${path};`;
  return target.exportKind === local ? `import { ${local} } from ${path};` : `import { ${target.exportKind} as ${local} } from ${path};`;
}
function esmReexportLine(exported, target) {
  const path = JSON.stringify(target.path);
  if (target.exportKind === "default") return `export { default as ${exported} } from ${path};`;
  if (target.exportKind === "namespace") return `export * as ${exported} from ${path};`;
  return target.exportKind === exported ? `export { ${exported} } from ${path};` : `export { ${target.exportKind} as ${exported} } from ${path};`;
}
function cjsRequireExpr(target) {
  const req = `require(${JSON.stringify(target.path)})`;
  if (target.exportKind === "namespace") return req;
  if (target.exportKind === "default") {
    return `((__m) => (__m && typeof __m === "object" && "default" in __m ? __m.default : __m))(${req})`;
  }
  return `${req}.${target.exportKind}`;
}
function rewriteImportDecl(stmt) {
  const source = readStringLiteral(stmt.source);
  const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
  if (source !== "react-native" || stmt.importKind === "type" || specifiers.length === 0) return null;
  if (stmt.start == null || stmt.end == null) return null;
  const lines = [];
  for (const spec of specifiers) {
    if (spec.type !== "ImportSpecifier") return null;
    if (spec.importKind === "type") continue;
    const importedName = readKeyName(spec.imported);
    const local = spec.local;
    if (!importedName || !local || typeof local.name !== "string") return null;
    const target = RN_SYMBOL_IMPORTS[importedName];
    if (!target) return null;
    lines.push(esmImportLine(local.name, target));
  }
  if (lines.length === 0) return null;
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}
function rewriteExportDecl(stmt) {
  const source = readStringLiteral(stmt.source);
  const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : [];
  if (source !== "react-native" || stmt.exportKind === "type" || specifiers.length === 0) return null;
  if (stmt.start == null || stmt.end == null) return null;
  const lines = [];
  for (const spec of specifiers) {
    if (spec.type !== "ExportSpecifier") return null;
    if (spec.exportKind === "type") continue;
    const importedName = readKeyName(spec.local);
    const exportedName2 = readKeyName(spec.exported);
    if (!importedName || !exportedName2) return null;
    const target = RN_SYMBOL_IMPORTS[importedName];
    if (!target) return null;
    lines.push(esmReexportLine(exportedName2, target));
  }
  if (lines.length === 0) return null;
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}
function rewriteCjsDestructure(stmt) {
  const declarations = Array.isArray(stmt.declarations) ? stmt.declarations : [];
  if (declarations.length !== 1 || stmt.start == null || stmt.end == null) return null;
  const decl = declarations[0];
  const id = decl.id;
  const init = decl.init;
  if (!id || id.type !== "ObjectPattern" || !init || init.type !== "CallExpression") return null;
  const callee = init.callee;
  const args = Array.isArray(init.arguments) ? init.arguments : [];
  if (!callee || callee.type !== "Identifier" || callee.name !== "require" || args.length !== 1) return null;
  if (readStringLiteral(args[0]) !== "react-native") return null;
  const properties = Array.isArray(id.properties) ? id.properties : [];
  if (properties.length === 0) return null;
  const lines = [];
  for (const prop of properties) {
    if (!isObjectPropertyNode(prop) || prop.computed) return null;
    const keyName = readKeyName(prop.key);
    const value = prop.value;
    if (!keyName || !value || value.type !== "Identifier" || typeof value.name !== "string") return null;
    const target = RN_SYMBOL_IMPORTS[keyName];
    if (!target) return null;
    lines.push(`${String(stmt.kind)} ${value.name} = ${cjsRequireExpr(target)};`);
  }
  return { start: stmt.start, end: stmt.end, text: lines.join("\n") };
}
function rewriteMemberRequire(expr) {
  const property = expr.property;
  const object = expr.object;
  if (expr.computed || !property || property.type !== "Identifier" || typeof property.name !== "string") return null;
  if (!object || object.type !== "CallExpression" || expr.start == null || expr.end == null) return null;
  const callee = object.callee;
  const args = Array.isArray(object.arguments) ? object.arguments : [];
  if (!callee || callee.type !== "Identifier" || callee.name !== "require" || args.length !== 1) return null;
  if (readStringLiteral(args[0]) !== "react-native") return null;
  const target = RN_SYMBOL_IMPORTS[property.name];
  if (!target) return null;
  return { start: expr.start, end: expr.end, text: cjsRequireExpr(target) };
}
function rewriteReactNativeImports(code, id) {
  if (!code.includes("react-native")) return null;
  const parsed = parseAstSync(code, id, {
    sourceType: "unambiguous",
    allowReturnOutsideFunction: true
  });
  if (!parsed) return null;
  const replacements = [];
  walkAst(parsed.program, (node) => {
    if (node.type === "ImportDeclaration") {
      const rep = rewriteImportDecl(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "ExportNamedDeclaration") {
      const rep = rewriteExportDecl(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "VariableDeclaration") {
      const rep = rewriteCjsDestructure(node);
      if (rep) replacements.push(rep);
    } else if (node.type === "MemberExpression") {
      const rep = rewriteMemberRequire(node);
      if (rep) replacements.push(rep);
    }
  });
  if (replacements.length === 0) return null;
  replacements.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = code;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const rep of replacements) {
    if (rep.end > lastStart) continue;
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
    lastStart = rep.start;
  }
  return out;
}

// src/vite-native/svg-raster.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readFileSync as readFileSync5, writeFileSync } from "node:fs";
import { createRequire as createRequire5 } from "node:module";
import { dirname as dirname6, join as join7 } from "node:path";
import { deflateSync } from "node:zlib";
var SUPPORTED_PRIMITIVES = /* @__PURE__ */ new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
var IGNORED_META_TAGS = /* @__PURE__ */ new Set(["title", "desc", "metadata"]);
var UNSUPPORTED_PRESENTATION_ATTRS = /* @__PURE__ */ new Set([
  "style",
  "stroke-dasharray",
  "stroke-dashoffset",
  "clip-path",
  "mask",
  "filter",
  "vector-effect"
]);
var DEFAULT_ICON_PIXEL_SIZE = 72;
var MIN_ICON_PIXEL_SIZE = 24;
var MAX_ICON_PIXEL_SIZE = 256;
var SUPERSAMPLE = 4;
var MAX_FLATTEN_STEPS = 256;
function clampPixelSize(size) {
  return Math.max(MIN_ICON_PIXEL_SIZE, Math.min(MAX_ICON_PIXEL_SIZE, Math.round(size ?? DEFAULT_ICON_PIXEL_SIZE)));
}
var CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 3988292384 ^ c >>> 1 : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 4294967295;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}
function encodeAlphaPng(width, height, alpha) {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const a = Math.max(0, Math.min(255, Math.round(alpha[y * width + x] * 255)));
      const p = rowOff + 1 + x * 4;
      if (a > 0) {
        raw[p] = 255;
        raw[p + 1] = 255;
        raw[p + 2] = 255;
        raw[p + 3] = a;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}
var IDENTITY = [1, 0, 0, 1, 0, 0];
function mulMat(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}
function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function parseSvgTransform(raw) {
  if (raw === void 0) return IDENTITY;
  const text = String(raw).trim();
  if (!text) return IDENTITY;
  let cur = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (text.slice(lastIndex, match.index).trim() !== "") return null;
    lastIndex = re.lastIndex;
    const fn = match[1].toLowerCase();
    const nums = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    let m;
    if (fn === "translate" && (nums.length === 1 || nums.length === 2)) {
      m = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === "scale" && (nums.length === 1 || nums.length === 2)) {
      m = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === "rotate" && (nums.length === 1 || nums.length === 3)) {
      const rad = nums[0] * Math.PI / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length === 3) {
        const cx = nums[1];
        const cy = nums[2];
        m = mulMat(mulMat([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
      } else {
        m = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewx" && nums.length === 1) {
      m = [1, 0, Math.tan(nums[0] * Math.PI / 180), 1, 0, 0];
    } else if (fn === "skewy" && nums.length === 1) {
      m = [1, Math.tan(nums[0] * Math.PI / 180), 0, 1, 0, 0];
    } else if (fn === "matrix" && nums.length === 6) {
      m = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else {
      return null;
    }
    cur = mulMat(cur, m);
  }
  if (text.slice(lastIndex).trim() !== "") return null;
  return cur;
}
function parseNumberTokens(text) {
  const out = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(Number(m[0]));
  return out;
}
function flattenCubic(pts, x0, y0, x1, y1, x2, y2, x3, y3, tol) {
  const chord = Math.hypot(x3 - x0, y3 - y0);
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, (net - chord + net * 0.25) / tol)) * 3)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
    pts.push([x, y]);
  }
}
function flattenQuad(pts, x0, y0, x1, y1, x2, y2, tol) {
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, net / tol)) * 2)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2]);
  }
}
function flattenArc(pts, x1, y1, rxIn, ryIn, xAxisRotDeg, largeArc, sweep, x2, y2, tol) {
  if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    pts.push([x2, y2]);
    return;
  }
  const phi = xAxisRotDeg * Math.PI / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const sign = largeArc === sweep ? -1 : 1;
  const coef = den < 1e-12 ? 0 : sign * Math.sqrt(num / den);
  const cxp = coef * rx * y1p / ry;
  const cyp = -coef * ry * x1p / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const vecAngle = (ux, uy, vx2, vy2) => {
    const dot = ux * vx2 + uy * vy2;
    const len = Math.hypot(ux, uy) * Math.hypot(vx2, vy2);
    const cos = Math.max(-1, Math.min(1, len < 1e-12 ? 1 : dot / len));
    const ang = Math.acos(cos);
    return ux * vy2 - uy * vx2 < 0 ? -ang : ang;
  };
  const vx = (x1p - cxp) / rx;
  const vy = (y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, vx, vy);
  let dTheta = vecAngle(vx, vy, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (sweep === 0 && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep === 1 && dTheta < 0) dTheta += Math.PI * 2;
  const arcLen = Math.abs(dTheta) * Math.max(rx, ry);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(arcLen / Math.max(tol * 2, 0.15))));
  for (let i = 1; i <= steps; i++) {
    const theta = theta1 + dTheta * i / steps;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const x = cosPhi * rx * cosT - sinPhi * ry * sinT + cx;
    const y = sinPhi * rx * cosT + cosPhi * ry * sinT + cy;
    pts.push([x, y]);
  }
}
function parseSvgPath(d, tol = 0.08) {
  const subpaths = [];
  let cur = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let prevCmd = "";
  const len = d.length;
  let pos = 0;
  const skipSep = () => {
    while (pos < len) {
      const ch = d.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44) pos++;
      else break;
    }
  };
  const readNumber = () => {
    skipSep();
    if (pos >= len) return null;
    const start = pos;
    let ch = d.charCodeAt(pos);
    if (ch === 43 || ch === 45) pos++;
    let hasDigits = false;
    while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
      hasDigits = true;
      pos++;
    }
    if (pos < len && d.charCodeAt(pos) === 46) {
      pos++;
      while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
        hasDigits = true;
        pos++;
      }
    }
    if (!hasDigits) {
      pos = start;
      return null;
    }
    if (pos < len) {
      ch = d.charCodeAt(pos);
      if (ch === 101 || ch === 69) {
        const expStart = pos;
        pos++;
        if (pos < len && (d.charCodeAt(pos) === 43 || d.charCodeAt(pos) === 45)) pos++;
        let expDigits = false;
        while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
          expDigits = true;
          pos++;
        }
        if (!expDigits) pos = expStart;
      }
    }
    const val = Number(d.slice(start, pos));
    return Number.isFinite(val) ? val : null;
  };
  const readFlag = () => {
    skipSep();
    if (pos >= len) return null;
    const ch = d.charCodeAt(pos);
    if (ch === 48 || ch === 49) {
      pos++;
      return ch - 48;
    }
    return null;
  };
  const isCommandChar = (ch) => ch >= 65 && ch <= 90 || ch >= 97 && ch <= 122;
  let cmd = "";
  let guard = 0;
  while (pos < len && guard++ < 65536) {
    skipSep();
    if (pos >= len) break;
    const ch = d.charCodeAt(pos);
    if (isCommandChar(ch)) {
      cmd = d[pos];
      pos++;
    } else if (!cmd) {
      return null;
    }
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    if (upper === "Z") {
      if (cur) {
        cur.closed = true;
        cx = sx;
        cy = sy;
      }
      prevCmd = cmd;
      cmd = "";
      continue;
    }
    if (upper === "M") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      sx = cx;
      sy = cy;
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
      prevCmd = cmd;
      cmd = rel ? "l" : "L";
      continue;
    }
    if (!cur) {
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
    }
    if (upper === "L") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "H") {
      const x = readNumber();
      if (x === null) return null;
      cx = rel ? cx + x : x;
      cur.points.push([cx, cy]);
    } else if (upper === "V") {
      const y = readNumber();
      if (y === null) return null;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "C") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "S") {
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x2 === null || y2 === null || x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "C" || prevUp === "S" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "C" || prevUp === "S" ? 2 * cy - lastCtrlY : cy;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "Q") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "T") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "Q" || prevUp === "T" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "Q" || prevUp === "T" ? 2 * cy - lastCtrlY : cy;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "A") {
      const rx = readNumber();
      const ry = readNumber();
      const rot = readNumber();
      const large = readFlag();
      const sweep = readFlag();
      const x = readNumber();
      const y = readNumber();
      if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) return null;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenArc(cur.points, cx, cy, rx, ry, rot, large, sweep, ax, ay, tol);
      cx = ax;
      cy = ay;
    } else {
      return null;
    }
    prevCmd = cmd;
  }
  if (pos < len) return null;
  return subpaths;
}
function buildSegments(subpaths, halfStroke) {
  const segs = [];
  for (const sp of subpaths) {
    const pts = sp.points;
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      const [x, y] = pts[0];
      segs.push({
        ax: x,
        ay: y,
        bx: x,
        by: y,
        dx: 0,
        dy: 0,
        lenSq: 0,
        len: 0,
        minX: x - halfStroke,
        maxX: x + halfStroke,
        minY: y - halfStroke,
        maxY: y + halfStroke,
        openStart: !sp.closed,
        openEnd: !sp.closed
      });
      continue;
    }
    const count = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len < 1e-9 && count > 1) continue;
      segs.push({
        ax,
        ay,
        bx,
        by,
        dx,
        dy,
        lenSq,
        len,
        minX: Math.min(ax, bx) - halfStroke,
        maxX: Math.max(ax, bx) + halfStroke,
        minY: Math.min(ay, by) - halfStroke,
        maxY: Math.max(ay, by) + halfStroke,
        openStart: !sp.closed && i === 0,
        openEnd: !sp.closed && i === count - 1
      });
    }
  }
  return segs;
}
function pointHitsStroke(px, py, segs, halfStroke, halfSq, linecap) {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (px < s.minX || px > s.maxX || py < s.minY || py > s.maxY) continue;
    if (s.lenSq < 1e-12) {
      const ex = px - s.ax;
      const ey = py - s.ay;
      if (linecap === "round") {
        if (ex * ex + ey * ey <= halfSq) return true;
      } else if (linecap === "square") {
        if (Math.abs(ex) <= halfStroke && Math.abs(ey) <= halfStroke) return true;
      }
      continue;
    }
    const vx = px - s.ax;
    const vy = py - s.ay;
    const proj = vx * s.dx + vy * s.dy;
    const t = proj / s.lenSq;
    if (t >= 0 && t <= 1) {
      const cx = s.ax + t * s.dx - px;
      const cy = s.ay + t * s.dy - py;
      if (cx * cx + cy * cy <= halfSq) return true;
      continue;
    }
    const isStart = t < 0;
    const isOpen = isStart ? s.openStart : s.openEnd;
    if (!isOpen || linecap === "round") {
      const ex = isStart ? px - s.ax : px - s.bx;
      const ey = isStart ? py - s.ay : py - s.by;
      if (ex * ex + ey * ey <= halfSq) return true;
    } else if (linecap === "square") {
      const along = proj / s.len;
      const perp = Math.abs(vx * s.dy - vy * s.dx) / s.len;
      if (perp <= halfStroke && along >= -halfStroke && along <= s.len + halfStroke) return true;
    }
  }
  return false;
}
function pointInSubpaths(px, py, subpaths, evenOdd) {
  let winding = 0;
  let crossings = 0;
  for (let s = 0; s < subpaths.length; s++) {
    const pts = subpaths[s].points;
    const n = pts.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      if (evenOdd) {
        if (y1 > py !== y2 > py) {
          const xInt = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
          if (px < xInt) crossings++;
        }
      } else {
        if (y1 <= py) {
          if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) winding++;
        } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
          winding--;
        }
      }
    }
  }
  return evenOdd ? (crossings & 1) === 1 : winding !== 0;
}
function ellipseSubpath(cx, cy, rx, ry) {
  const steps = Math.max(24, Math.min(128, Math.ceil(Math.PI * (rx + ry) * 3)));
  const points = [];
  for (let i = 0; i < steps; i++) {
    const a = i / steps * Math.PI * 2;
    points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { points, closed: true };
}
function rectSubpath(x, y, w, h, rxIn, ryIn) {
  const rx = Math.max(0, Math.min(w / 2, rxIn));
  const ry = Math.max(0, Math.min(h / 2, ryIn));
  if (rx <= 1e-6 && ry <= 1e-6) {
    return { points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true };
  }
  const points = [];
  const corners = [
    [x + w - rx, y + ry, -Math.PI / 2, 0],
    [x + w - rx, y + h - ry, 0, Math.PI / 2],
    [x + rx, y + h - ry, Math.PI / 2, Math.PI],
    [x + rx, y + ry, Math.PI, Math.PI * 1.5]
  ];
  const cornerSteps = 8;
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= cornerSteps; i++) {
      const a = a0 + (a1 - a0) * i / cornerSteps;
      points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  }
  return { points, closed: true };
}
function nodeToSubpaths(tag, attrs) {
  const num = (k, def2 = 0) => {
    const v = attrs[k];
    if (v === void 0) return def2;
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  let subpaths;
  if (tag === "path") {
    const d = attrs.d;
    if (typeof d !== "string") return null;
    subpaths = parseSvgPath(d);
  } else if (tag === "circle") {
    const cx = num("cx");
    const cy = num("cy");
    const r = num("r", 0);
    if (cx === null || cy === null || r === null || r < 0) return null;
    subpaths = r === 0 ? [{ points: [[cx, cy]], closed: false }] : [ellipseSubpath(cx, cy, r, r)];
  } else if (tag === "ellipse") {
    const cx = num("cx");
    const cy = num("cy");
    const rx = num("rx", 0);
    const ry = num("ry", 0);
    if (cx === null || cy === null || rx === null || ry === null || rx < 0 || ry < 0) return null;
    if (rx === 0 || ry === 0) return [];
    subpaths = [ellipseSubpath(cx, cy, rx, ry)];
  } else if (tag === "rect") {
    const x = num("x");
    const y = num("y");
    const w = num("width", 0);
    const h = num("height", 0);
    if (x === null || y === null || w === null || h === null || w < 0 || h < 0) return null;
    if (w === 0 || h === 0) return [];
    const rxRaw = attrs.rx !== void 0 ? num("rx", 0) : attrs.ry !== void 0 ? num("ry", 0) : 0;
    const ryRaw = attrs.ry !== void 0 ? num("ry", 0) : rxRaw;
    if (rxRaw === null || ryRaw === null || rxRaw < 0 || ryRaw < 0) return null;
    subpaths = [rectSubpath(x, y, w, h, rxRaw, ryRaw)];
  } else if (tag === "line") {
    const x1 = num("x1");
    const y1 = num("y1");
    const x2 = num("x2");
    const y2 = num("y2");
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    subpaths = [{ points: [[x1, y1], [x2, y2]], closed: false }];
  } else if (tag === "polyline" || tag === "polygon") {
    const raw = attrs.points;
    if (typeof raw !== "string") return null;
    const nums = parseNumberTokens(raw);
    if (nums.length < 2 || nums.length % 2 !== 0) return null;
    const points = [];
    for (let i = 0; i < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
    subpaths = [{ points, closed: tag === "polygon" }];
  } else {
    return null;
  }
  if (!subpaths) return null;
  const mat = parseSvgTransform(attrs.transform);
  if (!mat) return null;
  if (mat !== IDENTITY) {
    for (const sp of subpaths) {
      for (let i = 0; i < sp.points.length; i++) {
        const [x, y] = sp.points[i];
        sp.points[i] = applyMat(mat, x, y);
      }
    }
  }
  return subpaths;
}
function isValidUnitOpacity(raw) {
  if (raw === void 0) return true;
  if (typeof raw === "string" && raw.trim() === "") return false;
  const n = Number(raw);
  return Number.isFinite(n);
}
function rasterizeMonochromeIcon(icon, targetPixelSize = DEFAULT_ICON_PIXEL_SIZE) {
  const maxPx = clampPixelSize(targetPixelSize);
  const [vbX, vbY, vbW, vbH] = icon.viewBox;
  const safeW = vbW > 0 ? vbW : 24;
  const safeH = vbH > 0 ? vbH : 24;
  const pixelWidth = safeW >= safeH ? maxPx : Math.max(3, Math.round(maxPx * safeW / safeH));
  const pixelHeight = safeH >= safeW ? maxPx : Math.max(3, Math.round(maxPx * safeH / safeW));
  const scaleX = safeW / pixelWidth;
  const scaleY = safeH / pixelHeight;
  const alpha = new Float32Array(pixelWidth * pixelHeight);
  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);
  const subOffsets = [];
  for (let s = 0; s < SUPERSAMPLE; s++) subOffsets.push((s + 0.5) / SUPERSAMPLE);
  for (const [tag, attrs] of icon.nodes) {
    const subpaths = nodeToSubpaths(tag, attrs);
    if (!subpaths || subpaths.length === 0) continue;
    const fillRaw = String(attrs.fill ?? icon.defaultFill).trim().toLowerCase();
    const strokeRaw = String(attrs.stroke ?? icon.defaultStroke).trim().toLowerCase();
    const hasFill = fillRaw !== "none" && fillRaw !== "transparent";
    const strokeWidth = attrs["stroke-width"] !== void 0 ? Number(attrs["stroke-width"]) : icon.defaultStrokeWidth;
    const hasStroke = strokeRaw !== "none" && strokeRaw !== "transparent" && Number.isFinite(strokeWidth) && strokeWidth > 0;
    if (!hasFill && !hasStroke) continue;
    const baseOpacity = attrs.opacity !== void 0 ? Number(attrs.opacity) : 1;
    const fillOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["fill-opacity"] !== void 0 ? Number(attrs["fill-opacity"]) : 1)));
    const strokeOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["stroke-opacity"] !== void 0 ? Number(attrs["stroke-opacity"]) : 1)));
    const evenOdd = String(attrs["fill-rule"] ?? "").trim().toLowerCase() === "evenodd";
    const linecap = normalizeLinecap(attrs["stroke-linecap"] ?? icon.defaultStrokeLinecap);
    const halfStroke = hasStroke ? strokeWidth / 2 : 0;
    const halfSq = halfStroke * halfStroke;
    const segs = hasStroke ? buildSegments(subpaths, halfStroke) : [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const sp of subpaths) {
      for (const [px, py] of sp.points) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    const pad = halfStroke + Math.max(scaleX, scaleY);
    const x0 = Math.max(0, Math.floor((minX - pad - vbX) / scaleX));
    const x1 = Math.min(pixelWidth - 1, Math.ceil((maxX + pad - vbX) / scaleX));
    const y0 = Math.max(0, Math.floor((minY - pad - vbY) / scaleY));
    const y1 = Math.min(pixelHeight - 1, Math.ceil((maxY + pad - vbY) / scaleY));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        let fillHits = 0;
        let strokeHits = 0;
        for (let sy = 0; sy < SUPERSAMPLE; sy++) {
          const vy = vbY + (py + subOffsets[sy]) * scaleY;
          for (let sx = 0; sx < SUPERSAMPLE; sx++) {
            const vx = vbX + (px + subOffsets[sx]) * scaleX;
            if (hasFill && pointInSubpaths(vx, vy, subpaths, evenOdd)) fillHits++;
            if (hasStroke && pointHitsStroke(vx, vy, segs, halfStroke, halfSq, linecap)) strokeHits++;
          }
        }
        const idx = py * pixelWidth + px;
        let dst = alpha[idx];
        if (fillHits > 0) {
          const srcA = fillHits * invSamples * fillOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        if (strokeHits > 0) {
          const srcA = strokeHits * invSamples * strokeOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        alpha[idx] = dst;
      }
    }
  }
  return { png: encodeAlphaPng(pixelWidth, pixelHeight, alpha), pixelWidth, pixelHeight };
}
function isMonochromePaint(value, seenColor) {
  if (value === void 0) return true;
  const norm = String(value).trim().toLowerCase();
  if (norm === "" || norm === "none" || norm === "transparent" || norm === "currentcolor" || norm === "inherit") return true;
  if (norm.startsWith("url(")) return false;
  if (seenColor.value === void 0) {
    seenColor.value = norm;
    return true;
  }
  return seenColor.value === norm;
}
function parseViewBox(raw) {
  if (!raw) return null;
  const nums = parseNumberTokens(raw);
  if (nums.length !== 4 || nums[2] <= 0 || nums[3] <= 0) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}
function normalizeLinecap(raw) {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "butt" || s === "square" ? s : "round";
}
function normalizeLinejoin(raw) {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "miter" || s === "bevel" ? s : "round";
}
function readStaticLiteral(node) {
  const str = readStringLiteral(node);
  if (str !== null) return str;
  const num = readNumericLiteral(node);
  if (num !== null) return num;
  if (node && node.type === "UnaryExpression" && node.operator === "-") {
    const argNum = readNumericLiteral(node.argument);
    if (argNum !== null) return -argNum;
  }
  return null;
}
function unwrapTsExpr(node) {
  let cur = node;
  while (cur && (cur.type === "TSAsExpression" || cur.type === "TSSatisfiesExpression" || cur.type === "TSNonNullExpression" || cur.type === "ParenthesizedExpression")) {
    cur = cur.expression;
  }
  return cur;
}
function parseStaticIconNodeArray(arrayNode, seenColor) {
  const unwrapped = unwrapTsExpr(arrayNode);
  if (!unwrapped || unwrapped.type !== "ArrayExpression" || !Array.isArray(unwrapped.elements)) return null;
  const tuples = [];
  for (const el of unwrapped.elements) {
    if (!el || el.type !== "ArrayExpression" || !Array.isArray(el.elements) || el.elements.length !== 2) return null;
    const tag = readStringLiteral(el.elements[0]);
    const attrsNode = unwrapTsExpr(el.elements[1]);
    if (tag === null || !SUPPORTED_PRIMITIVES.has(tag)) return null;
    if (!attrsNode || attrsNode.type !== "ObjectExpression" || !Array.isArray(attrsNode.properties)) return null;
    const attrs = {};
    for (const prop of attrsNode.properties) {
      if (!isObjectPropertyNode(prop) || prop.computed) return null;
      const key = readKeyName(prop.key);
      const val = readStaticLiteral(prop.value);
      if (key === null || val === null) return null;
      if (UNSUPPORTED_PRESENTATION_ATTRS.has(key)) return null;
      if ((key === "opacity" || key === "fill-opacity" || key === "stroke-opacity") && !isValidUnitOpacity(val)) return null;
      if ((key === "fill" || key === "stroke") && !isMonochromePaint(val, seenColor)) return null;
      if (key === "transform" && parseSvgTransform(val) === null) return null;
      attrs[key] = val;
    }
    tuples.push([tag, attrs]);
  }
  return tuples.length > 0 ? tuples : null;
}
function extractStaticLucideFromScripts(code) {
  const scriptRe = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g;
  let match;
  let found = null;
  const seenColor = {};
  while ((match = scriptRe.exec(code)) !== null) {
    const parsed = parseAstSync(match[1], "icon.ts", { lang: "ts", sourceType: "module" });
    if (!parsed) continue;
    const body = Array.isArray(parsed.program.body) ? parsed.program.body : [];
    for (const stmt of body) {
      const declStmt = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (!declStmt || declStmt.type !== "VariableDeclaration" || !Array.isArray(declStmt.declarations)) continue;
      for (const decl of declStmt.declarations) {
        const id = decl.id;
        const init = unwrapTsExpr(decl.init);
        if (!id || id.type !== "Identifier" || !init) continue;
        if (id.name === "__iconData" && init.type === "ObjectExpression" && Array.isArray(init.properties)) {
          let name;
          let size = 24;
          let viewBox;
          let nodes = null;
          for (const prop of init.properties) {
            if (!isObjectPropertyNode(prop) || prop.computed) continue;
            const key = readKeyName(prop.key);
            if (key === "node") {
              nodes = parseStaticIconNodeArray(prop.value, seenColor);
              if (!nodes) return null;
            } else if (key === "name") {
              const s = readStringLiteral(prop.value);
              if (s !== null) name = s;
            } else if (key === "size") {
              const n = readNumericLiteral(prop.value);
              if (n !== null && n > 0) size = n;
            } else if (key === "viewBox") {
              const vb = parseViewBox(readStringLiteral(prop.value) ?? void 0);
              if (vb) viewBox = vb;
            }
          }
          if (nodes) {
            return { name, size, viewBox, nodes, lucideDataExport: true };
          }
        } else if ((id.name === "iconNode" || id.name === "__iconNode") && init.type === "ArrayExpression") {
          const nodes = parseStaticIconNodeArray(init, seenColor);
          if (!nodes) return null;
          found = { size: 24, nodes, lucideDataExport: false };
        }
      }
    }
  }
  return found;
}
function isIgnorableSvelteNode(node) {
  return node.type === "Comment" || node.type === "Text" && String(node.data ?? "").trim() === "";
}
function staticTextAttr(attr) {
  if (attr.type !== "Attribute") return null;
  if (attr.value === true) return "";
  if (Array.isArray(attr.value)) {
    if (attr.value.length === 0) return "";
    if (attr.value.length === 1 && attr.value[0]?.type === "Text") return String(attr.value[0].data);
    return null;
  }
  if (attr.value && typeof attr.value === "object" && "type" in attr.value && attr.value.type === "Text") return String(attr.value.data);
  return null;
}
function extractStaticMonochromeIcon(code, filename) {
  if ((code.includes("__iconData") || code.includes("iconNode")) && /<Icon\b/.test(code) && !code.includes("<svg")) {
    const lucide = extractStaticLucideFromScripts(code);
    if (!lucide) return null;
    for (const [tag, attrs] of lucide.nodes) {
      if (nodeToSubpaths(tag, attrs) === null) return null;
    }
    const nameMatch = /<Icon\b[^>]*\bname=["']([^"']+)["']/.exec(code);
    const viewBox2 = lucide.viewBox ?? [0, 0, lucide.size, lucide.size];
    return {
      name: lucide.name ?? nameMatch?.[1],
      viewBox: viewBox2,
      defaultWidth: lucide.size,
      defaultHeight: lucide.size,
      defaultFill: "none",
      defaultStroke: "currentColor",
      defaultStrokeWidth: 2,
      defaultStrokeLinecap: "round",
      defaultStrokeLinejoin: "round",
      nodes: lucide.nodes,
      lucideDataExport: lucide.lucideDataExport
    };
  }
  if (!code.includes("<svg") || code.includes("<style")) return null;
  let ast;
  try {
    ast = svelteCompiler().parse(code, { filename, modern: true });
  } catch {
    return null;
  }
  const topNodes = (ast.fragment?.nodes ?? []).filter((n) => !isIgnorableSvelteNode(n));
  if (topNodes.length !== 1 || topNodes[0]?.type !== "RegularElement" || topNodes[0]?.name !== "svg") return null;
  const svgEl = topNodes[0];
  const rootAttrs = {};
  for (const attr of svgEl.attributes ?? []) {
    if (attr.type === "SpreadAttribute" || !attr.name) continue;
    const text = staticTextAttr(attr);
    if (text === null) continue;
    if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return null;
    rootAttrs[attr.name] = text;
  }
  const viewBox = parseViewBox(rootAttrs.viewBox);
  if (!viewBox) return null;
  const seenColor = {};
  const defaultFill = rootAttrs.fill ?? "currentColor";
  const defaultStroke = rootAttrs.stroke ?? "none";
  if (!isMonochromePaint(defaultFill, seenColor) || !isMonochromePaint(defaultStroke, seenColor)) return null;
  const defaultStrokeWidth = rootAttrs["stroke-width"] !== void 0 ? Number(rootAttrs["stroke-width"]) : defaultStroke !== "none" ? 2 : 0;
  if (!Number.isFinite(defaultStrokeWidth)) return null;
  const defaultStrokeLinecap = normalizeLinecap(rootAttrs["stroke-linecap"] ?? "butt");
  const defaultStrokeLinejoin = normalizeLinejoin(rootAttrs["stroke-linejoin"] ?? "miter");
  const defaultWidth = Number(rootAttrs.width) > 0 ? Number(rootAttrs.width) : viewBox[2];
  const defaultHeight = Number(rootAttrs.height) > 0 ? Number(rootAttrs.height) : viewBox[3];
  const nodes = [];
  const walk = (children, inherited) => {
    for (const child of children) {
      if (child.type === "Comment") continue;
      if (child.type === "Text") {
        if (String(child.data).trim() !== "") return false;
        continue;
      }
      if (child.type !== "RegularElement") return false;
      const tag = String(child.name);
      if (IGNORED_META_TAGS.has(tag)) continue;
      const attrs = { ...inherited };
      for (const attr of child.attributes ?? []) {
        const val = staticTextAttr(attr);
        if (val === null || !attr.name) return false;
        if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return false;
        if ((attr.name === "opacity" || attr.name === "fill-opacity" || attr.name === "stroke-opacity") && !isValidUnitOpacity(val)) return false;
        if ((attr.name === "fill" || attr.name === "stroke") && !isMonochromePaint(val, seenColor)) return false;
        if (attr.name === "transform") {
          if (parseSvgTransform(val) === null) return false;
          attrs.transform = inherited.transform ? `${inherited.transform} ${val}` : val;
        } else {
          attrs[attr.name] = val;
        }
      }
      if (tag === "g") {
        if (!walk(child.fragment?.nodes ?? [], attrs)) return false;
        continue;
      }
      if (!SUPPORTED_PRIMITIVES.has(tag)) return false;
      if ((child.fragment?.nodes ?? []).some((n) => !isIgnorableSvelteNode(n))) {
        return false;
      }
      if (nodeToSubpaths(tag, attrs) === null) return false;
      nodes.push([tag, attrs]);
    }
    return true;
  };
  if (!walk(svgEl.fragment?.nodes ?? [], {}) || nodes.length === 0) return null;
  return {
    viewBox,
    defaultWidth,
    defaultHeight,
    defaultFill,
    defaultStroke,
    defaultStrokeWidth,
    defaultStrokeLinecap,
    defaultStrokeLinejoin,
    nodes
  };
}
function tryRasterizeIconComponent(code, filename, options) {
  const icon = extractStaticMonochromeIcon(code, filename);
  if (!icon) return null;
  const pixelSize = clampPixelSize(options.pixelSize);
  const digestInput = JSON.stringify({
    v: 1,
    pixelSize,
    viewBox: icon.viewBox,
    defaultFill: icon.defaultFill,
    defaultStroke: icon.defaultStroke,
    defaultStrokeWidth: icon.defaultStrokeWidth,
    defaultStrokeLinecap: icon.defaultStrokeLinecap,
    defaultStrokeLinejoin: icon.defaultStrokeLinejoin,
    nodes: icon.nodes
  });
  const hash2 = createHash2("sha256").update(digestInput).digest("hex").slice(0, 16);
  const iconsDir = join7(options.cacheDir, "icons");
  const assetPath = join7(iconsDir, `icon_${hash2}@3x.png`);
  let cacheHit = false;
  if (!options.resetCache && existsSync4(assetPath)) {
    cacheHit = true;
  } else {
    mkdirSync2(iconsDir, { recursive: true });
    const { png } = rasterizeMonochromeIcon(icon, pixelSize);
    writeFileSync(assetPath, png);
  }
  const viewBoxStr = icon.viewBox.join(" ");
  const moduleScript = icon.lucideDataExport ? [
    `<script module lang="ts">`,
    `  export const __iconData = ${JSON.stringify({ ...icon.name ? { name: icon.name } : {}, size: icon.defaultWidth, node: icon.nodes })};`,
    `  export const __iconNode = __iconData.node;`,
    `</script>`
  ] : [];
  const generated = [
    ...moduleScript,
    `<script lang="ts">`,
    `  import { RasterIcon } from "expo-svelte/core";`,
    `  import asset from ${JSON.stringify(assetPath)};`,
    `  let props = $props();`,
    `  const iconNode = ${icon.lucideDataExport ? "__iconData.node" : JSON.stringify(icon.nodes)};`,
    `</script>`,
    `<RasterIcon`,
    `  {asset}`,
    `  {iconNode}`,
    ...icon.name ? [`  name=${JSON.stringify(icon.name)}`] : [],
    `  viewBox=${JSON.stringify(viewBoxStr)}`,
    `  defaultWidth={${icon.defaultWidth}}`,
    `  defaultHeight={${icon.defaultHeight}}`,
    `  defaultFill=${JSON.stringify(icon.defaultFill)}`,
    `  defaultStroke=${JSON.stringify(icon.defaultStroke)}`,
    `  defaultStrokeWidth={${icon.defaultStrokeWidth}}`,
    `  defaultStrokeLinecap=${JSON.stringify(icon.defaultStrokeLinecap)}`,
    `  defaultStrokeLinejoin=${JSON.stringify(icon.defaultStrokeLinejoin)}`,
    `  {...props}`,
    `/>`,
    ``
  ].join("\n");
  return { code: generated, assetPath, hash: hash2, cacheHit };
}
var LUCIDE_NON_ICON_EXPORTS = /* @__PURE__ */ new Set([
  "Icon",
  "icons",
  "defaultAttributes",
  "getLucideContext",
  "setLucideContext"
]);
var lucideMapCache = /* @__PURE__ */ new Map();
function loadLucideExportMap(projectRoot) {
  const cached = lucideMapCache.get(projectRoot);
  if (cached !== void 0) return cached;
  let pkgDist;
  try {
    const req = createRequire5(join7(projectRoot, "package.json"));
    const mainEntry = req.resolve("@lucide/svelte");
    pkgDist = dirname6(mainEntry);
  } catch {
    lucideMapCache.set(projectRoot, null);
    return null;
  }
  const map = /* @__PURE__ */ new Map();
  const exportRe = /export\s*\{[\s\S]*?\bdefault\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*['"](?:\.\.?\/icons\/|\.\/)([a-z0-9-]+)\.(?:svelte|js)['"]/g;
  for (const rel of ["icons/index.js", "aliases/aliases.js", "aliases/prefixed.js", "aliases/suffixed.js"]) {
    const file = join7(pkgDist, rel);
    if (!existsSync4(file)) continue;
    try {
      const content = readFileSync5(file, "utf8");
      exportRe.lastIndex = 0;
      let m;
      while ((m = exportRe.exec(content)) !== null) {
        map.set(m[1], m[2]);
      }
    } catch {
    }
  }
  const result = map.size > 0 ? map : null;
  lucideMapCache.set(projectRoot, result);
  return result;
}
function fallbackLucideSlug(name) {
  if (LUCIDE_NON_ICON_EXPORTS.has(name) || !/^[A-Z]/.test(name)) return null;
  let stem = name;
  if (stem.startsWith("Lucide") && stem.length > 6 && /^[A-Z]/.test(stem[6])) stem = stem.slice(6);
  if (stem.endsWith("Icon") && stem.length > 4) stem = stem.slice(0, -4);
  return stem.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/([a-zA-Z])(\d)/g, (full, a, d, offset, str) => a === "x" && offset > 0 && /\d/.test(str[offset - 1]) ? full : `${a}-${d}`).toLowerCase();
}
function rewriteLucideBarrelImports(code, id, projectRoot, explicitMap) {
  if (!code.includes("@lucide/svelte")) return null;
  const parsed = parseAstSync(code, id, { sourceType: "module", projectRoot });
  if (!parsed) return null;
  const iconMap = explicitMap !== void 0 ? explicitMap : loadLucideExportMap(projectRoot);
  const replacements = [];
  walkAst(parsed.program, (node) => {
    if (node.type !== "ImportDeclaration") return;
    const src = readStringLiteral(node.source);
    if (src !== "@lucide/svelte" && src !== "@lucide/svelte/icons") return;
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers : [];
    if (node.importKind === "type" || specifiers.length === 0 || node.start == null || node.end == null) return;
    const rewrittenLines = [];
    const remainingSpecs = [];
    for (const spec of specifiers) {
      if (spec.type !== "ImportSpecifier") return;
      if (spec.importKind === "type") {
        const imported2 = readKeyName(spec.imported);
        const localNode2 = spec.local;
        const local2 = localNode2 && typeof localNode2.name === "string" ? localNode2.name : null;
        if (!imported2 || !local2) return;
        remainingSpecs.push(imported2 === local2 ? `type ${local2}` : `type ${imported2} as ${local2}`);
        continue;
      }
      const imported = readKeyName(spec.imported);
      const localNode = spec.local;
      const local = localNode && typeof localNode.name === "string" ? localNode.name : null;
      if (!imported || !local) return;
      const slug = iconMap ? iconMap.get(imported) ?? null : fallbackLucideSlug(imported);
      if (slug) {
        rewrittenLines.push(`import ${local} from ${JSON.stringify(`@lucide/svelte/icons/${slug}`)};`);
      } else {
        remainingSpecs.push(imported === local ? local : `${imported} as ${local}`);
      }
    }
    if (rewrittenLines.length === 0) return;
    if (remainingSpecs.length > 0) {
      rewrittenLines.push(`import { ${remainingSpecs.join(", ")} } from ${JSON.stringify(src)};`);
    }
    replacements.push({ start: node.start, end: node.end, text: rewrittenLines.join("\n") });
  });
  if (replacements.length === 0) return null;
  replacements.sort((a, b) => b.start - a.start);
  let out = code;
  for (const rep of replacements) {
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  return out;
}

// src/vite-native/transform.ts
var require3 = createRequire6(import.meta.url);
var WORKLET_TRIGGER_RE = /['"]worklet['"]|\b(?:useFrameCallback|useAnimatedStyle|useAnimatedProps|createAnimatedPropAdapter|useDerivedValue|useAnimatedScrollHandler|useAnimatedReaction|withTiming|withSpring|withDecay|withRepeat|runOnUI|executeOnUIRuntimeSync|scheduleOnUI|runOnUISync|runOnUIAsync|runOnRuntime|runOnRuntimeSync|runOnRuntimeAsync|scheduleOnRuntime|runOnRuntimeSyncWithId|runOnRuntimeAsyncWithId|scheduleOnRuntimeWithId|createWorkletRuntime|createShareable|registerCustomSerializable|useHandler|useTapGesture|usePanGesture|usePinchGesture|useRotationGesture|useFlingGesture|useLongPressGesture|useNativeGesture|useManualGesture|useHoverGesture|Gesture|withCallback|progressAnimation|_WORKLETS_BUNDLE_MODE_ENABLED|__workletClass)\b|\.custom\s*\(/;
var FLOW_CODE_RE = /@flow\b|\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bexport\s+(?:interface|enum)\s+[A-Z]\w*\b|\bcomponent\s+[A-Z]\w*\s*\(/;
var FLOW_LINE_DECL_RE = /^[ \t]*(?:(?:import|export)\s+type\b|(?:export\s+)?opaque\s+type\b|export\s+(?:interface|enum)\s+[A-Z]\w*\b|(?:export\s+(?:default\s+)?)?component\s+[A-Z]\w*\s*\()/m;
var CODEGEN_CALL_RE = /\bcodegenNativeComponent\s*(?:<[\s\S]{0,120}?>)?\s*\(/;
var ASYNC_GENERATOR_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]/;
var HERMES_COMPAT_PREFILTER_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]|\b(?:for|while|do)\b/;
var SVELTE_OR_SPECIAL_ID_RE = /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;
function isFlowFile(id, code) {
  const normalized = id.replaceAll("\\", "/");
  if (!/\.[cm]?jsx?$/.test(normalized)) return false;
  if (/@flow\b/.test(code.slice(0, 2048))) return true;
  if (normalized.includes("/node_modules/react-native/") || normalized.includes("/node_modules/@react-native/")) {
    return /\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bcomponent\s+[A-Z]\w*\s*\(/.test(code);
  }
  return FLOW_LINE_DECL_RE.test(code);
}
var cachedWorkletsPluginPath;
var cachedWorkletsPluginHash;
function workletsPluginInfo() {
  if (!cachedWorkletsPluginPath || !cachedWorkletsPluginHash) {
    cachedWorkletsPluginPath = join8(vendoredRoot("react-native-worklets"), "plugin/index.js");
    cachedWorkletsPluginHash = createHash3("sha256").update(readFileSync6(cachedWorkletsPluginPath)).digest("hex").slice(0, 16);
  }
  return { path: cachedWorkletsPluginPath, hash: cachedWorkletsPluginHash };
}
function createBabelPluginResolver(projectRoot) {
  const req = createRequire6(join8(projectRoot, "package.json"));
  return (name) => {
    try {
      return req.resolve(name);
    } catch {
      try {
        return require3.resolve(name);
      } catch {
        return void 0;
      }
    }
  };
}
function resolveFlowPlugins(tryResolve) {
  const plugins = [];
  const flowParser = tryResolve("flow-parser/babel-plugin");
  if (flowParser) {
    plugins.push([flowParser, { parseLangTypes: "flow", reactRuntimeTarget: "19" }]);
  } else {
    const hermesSyntax = tryResolve("babel-plugin-syntax-hermes-parser");
    if (hermesSyntax) plugins.push(hermesSyntax);
  }
  const flowEnums = tryResolve("babel-plugin-transform-flow-enums");
  if (flowEnums) plugins.push(flowEnums);
  plugins.push(tryResolve("@babel/plugin-transform-flow-strip-types") ?? require3.resolve("@babel/plugin-transform-flow-strip-types"));
  return plugins;
}
var babelCache = /* @__PURE__ */ new Map();
function loadBabelTransformSync(projectRoot) {
  const cached = babelCache.get(projectRoot);
  if (cached) return cached;
  const tryLoad = (anchor) => {
    try {
      const mod = createRequire6(anchor)("@babel/core");
      return mod.transformSync;
    } catch {
      return void 0;
    }
  };
  const fn = tryLoad(join8(projectRoot, "package.json")) ?? tryLoad(import.meta.url);
  if (!fn) throw new Error("expo-svelte: `@babel/core` is required for Flow/Worklets/Hermes native transforms");
  babelCache.set(projectRoot, fn);
  return fn;
}
function runBabelTransform(projectRoot, code, opts) {
  const transformSync = loadBabelTransformSync(projectRoot);
  const errCtor = Error;
  const prevPrepare = errCtor.prepareStackTrace;
  try {
    return transformSync(code, opts);
  } finally {
    if (errCtor.prepareStackTrace !== prevPrepare) {
      if (prevPrepare === void 0) Reflect.deleteProperty(errCtor, "prepareStackTrace");
      else errCtor.prepareStackTrace = prevPrepare;
    }
  }
}
function sha256Short(...parts) {
  const h = createHash3("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}
var cachedSvelteFingerprint;
function svelteCompilerFingerprint() {
  if (cachedSvelteFingerprint !== void 0) return cachedSvelteFingerprint;
  const h = createHash3("sha256");
  const compiler2 = svelteCompiler();
  h.update(`svelte:${compiler2.VERSION ?? "unknown"}\0`);
  const pkgJsonPath = join8(packageRoot, "package.json");
  if (existsSync5(pkgJsonPath)) {
    const pkg = JSON.parse(readFileSync6(pkgJsonPath, "utf8"));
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
    "css/values.ts"
  ];
  for (const rel of watched) {
    const full = join8(sourceDirectory, rel);
    if (existsSync5(full)) {
      const st = statSync2(full);
      h.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
    }
  }
  cachedSvelteFingerprint = h.digest("hex").slice(0, 16);
  return cachedSvelteFingerprint;
}
function readDiskCache(dir, key, reset) {
  if (reset) return void 0;
  const file = join8(dir, `${key}.json`);
  if (!existsSync5(file)) return void 0;
  try {
    return JSON.parse(readFileSync6(file, "utf8"));
  } catch {
    return void 0;
  }
}
function writeDiskCache(dir, key, entry) {
  try {
    mkdirSync3(dir, { recursive: true });
    writeFileSync2(join8(dir, `${key}.json`), JSON.stringify(entry));
  } catch {
  }
}
function composeMaps(maps) {
  const present = maps.filter((m) => m != null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return remapping(present.slice().reverse(), () => null);
}
function hasWorkletDirective(block) {
  if (Array.isArray(block.directives)) {
    for (const d of block.directives) {
      const val = d?.value;
      if (val && val.value === "worklet") return true;
    }
  }
  if (Array.isArray(block.body)) {
    for (const stmt of block.body) {
      if (stmt?.type !== "ExpressionStatement") break;
      if (stmt.directive === "worklet") return true;
      const expr = stmt.expression;
      if (expr && (expr.type === "Literal" || expr.type === "StringLiteral") && expr.value === "worklet") return true;
      if (!stmt.directive) break;
    }
  }
  return false;
}
function assertWorkletsReadNoState(filename, code, runes, rawSource = "", appRunes = true) {
  if (!/["']worklet["']/.test(code)) return;
  const parsed = parseAstSync(code, filename.endsWith(".svelte") ? `${filename}.js` : filename, {
    lang: "js",
    sourceType: "module"
  });
  if (!parsed) return;
  const state = /* @__PURE__ */ new Set();
  let reached = false;
  walkAst(parsed.program, (node) => {
    if (!FUNCTION_NODES.has(node.type)) return;
    const body = node.body;
    if (!body || body.type !== "BlockStatement" || !hasWorkletDirective(body)) return;
    walkAst(body, (inner) => {
      if (inner.type === "MemberExpression") {
        const obj = inner.object;
        if (obj && obj.type === "Identifier" && obj.name === "$") reached = true;
      }
      if (inner.type === "CallExpression") {
        const callee = inner.callee;
        const calleeObj = callee?.type === "MemberExpression" ? callee.object : void 0;
        const firstArg = Array.isArray(inner.arguments) ? inner.arguments[0] : void 0;
        if (calleeObj && calleeObj.type === "Identifier" && calleeObj.name === "$" && firstArg && firstArg.type === "Identifier" && typeof firstArg.name === "string") {
          state.add(firstArg.name);
        }
      }
    });
  });
  if (!reached) return;
  const names = [...state].map((name) => `\`${name}\``).join(", ");
  const what = names ? `${names}, which Svelte compiled into reactive state` : "reactive state (Svelte's runtime, `$`)";
  const advice = runes ? "State in runes mode is `$state`, `$derived` and props: copy the value into a shared value (`createSharedValue`) on the JavaScript side and read that in the worklet." : /runes\s*=\s*\{\s*false\s*\}/.test(rawSource) ? "This component opted out with `runes={false}`: remove it or use `<svelte:options runes />` so a `const` shared value stays a plain constant." : !appRunes ? "The app sets `runes: false`, so Svelte inferred legacy mode for this file: add `<svelte:options runes />` so a `const` shared value stays a plain constant." : "Put the component in runes mode with `<svelte:options runes />`: there a `const` shared value stays a plain constant.";
  throw new Error(
    `${filename}: a worklet reads ${what}. A worklet runs on the UI runtime, which has no Svelte, so it cannot read state; on the device it would throw "Tried to synchronously call a Remote Function" when the screen mounts. ${advice}`
  );
}
function frameOf(source, line, column) {
  const lines = source.split("\n").map((text) => text.replace(/\r$/, ""));
  const last = Math.min(lines.length, line + 2);
  const width = String(last).length;
  const frame = [];
  for (let at = Math.max(1, line - 2); at <= last; at++) {
    const text = lines[at - 1] ?? "";
    frame.push(`${at === line ? ">" : " "} ${String(at).padStart(width)} | ${text}`);
    if (at === line) frame.push(`  ${" ".repeat(width)} | ${text.slice(0, column).replace(/[^\t]/g, " ")}^`);
  }
  return frame.join("\n");
}
function formatSvelteError(error, filename, source, locate) {
  if (!(error instanceof Error) || error.name !== "CompileError") return error;
  const { start, code } = error;
  const at = start ? locate(start.line, start.column) : void 0;
  const header = at ? `${filename}:${at.line}:${at.column + 1}: ${error.message}` : `${filename}: ${error.message}`;
  const frame = at ? frameOf(source, at.line, at.column) : void 0;
  const fullMessage = frame ? `${header}
${frame}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...code === void 0 ? {} : { code },
    ...at ? { loc: { file: filename, line: at.line, column: at.column }, frame } : {}
  });
}
function createNativeTransformPlugins(options) {
  const flowCacheDir = join8(options.cacheDir, "flow");
  const codegenCacheDir = join8(options.cacheDir, "codegen");
  const svelteCacheDir = join8(options.cacheDir, "svelte");
  const workletsCacheDir = join8(options.cacheDir, "worklets");
  const hermesCompatCacheDir = join8(options.cacheDir, "hermes-compat");
  const stats = {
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
    blockScopingCacheHits: 0
  };
  let rendererChecked = false;
  const strippedOutputById = /* @__PURE__ */ new Map();
  const isAlreadyStripped = (id, code) => strippedOutputById.get(id) === code;
  const markStripped = (id, code) => {
    strippedOutputById.set(id, code);
  };
  const tryResolveBabelPlugin = createBabelPluginResolver(options.root);
  const flowPlugins = resolveFlowPlugins(tryResolveBabelPlugin);
  const resolveBabelPlugin = (name) => {
    const found = tryResolveBabelPlugin(name);
    if (!found) throw new Error(`expo-svelte: required Babel plugin ${name} not found`);
    return found;
  };
  const asyncGenPlugin = resolveBabelPlugin("@babel/plugin-transform-async-generator-functions");
  const blockScopingPlugin = resolveBabelPlugin("@babel/plugin-transform-block-scoping");
  const rnCodegenPlugin = tryResolveBabelPlugin("@react-native/babel-plugin-codegen");
  const tsBabelPlugin = tryResolveBabelPlugin("@babel/plugin-transform-typescript");
  const stripTsIfNeeded = (id, code) => {
    if (!/\.tsx?$/.test(id) || isAlreadyStripped(id, code)) return { code };
    const stripped = stripTypeScriptFast(id, code, options.root);
    markStripped(id, stripped.code);
    return stripped;
  };
  const codegenPlugin = rnCodegenPlugin ? {
    name: "expo-svelte:transform-codegen",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/, /\.svelte/, /codegenNativeComponent\./] },
        code: { include: /\bcodegenNativeComponent\b/ }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        if (!CODEGEN_CALL_RE.test(rawCode)) return null;
        const isTs = /\.tsx?$/.test(id);
        const key = sha256Short("codegen-v1", id, rawCode);
        const hit = readDiskCache(codegenCacheDir, key, options.resetCache);
        if (hit) {
          markStripped(id, hit.code);
          return { code: hit.code, map: hit.map, moduleType: "jsx" };
        }
        const plugins2 = isTs ? [rnCodegenPlugin, ...tsBabelPlugin ? [[tsBabelPlugin, { isTSX: id.endsWith(".tsx"), allowNamespaces: true }]] : []] : [rnCodegenPlugin, ...flowPlugins];
        const result = runBabelTransform(options.root, rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          ...isTs ? { parserOpts: { plugins: ["typescript", "jsx"] } } : {},
          plugins: plugins2
        });
        if (result?.code == null) throw new Error(`expo-svelte: RN codegen returned null output for ${id}`);
        const entry = { code: result.code, map: result.map ?? null };
        writeDiskCache(codegenCacheDir, key, entry);
        markStripped(id, entry.code);
        return { code: entry.code, map: entry.map, moduleType: "jsx" };
      }
    }
  } : null;
  const flowPlugin = {
    name: "expo-svelte:transform-flow",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?jsx?$/, exclude: [/^\0/, /\.svelte/] },
        code: { include: FLOW_CODE_RE }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        if (!isFlowFile(id, rawCode)) return null;
        stats.flowFiles++;
        const key = sha256Short("flow-v3", id, rawCode);
        const hit = readDiskCache(flowCacheDir, key, options.resetCache);
        if (hit) {
          stats.flowCacheHits++;
          return { code: hit.code, map: hit.map, moduleType: "jsx" };
        }
        const result = runBabelTransform(options.root, rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          plugins: flowPlugins
        });
        if (result?.code == null) throw new Error(`expo-svelte: Flow stripping returned null output for ${id}`);
        const entry = { code: result.code, map: result.map ?? null };
        writeDiskCache(flowCacheDir, key, entry);
        return { code: entry.code, map: entry.map, moduleType: "jsx" };
      }
    }
  };
  let cachedPrefixCss;
  let cachedPrefixMtime = -1;
  const readPrefixCss = () => {
    if (!options.css) return void 0;
    const entry = join8(options.root, options.css);
    if (!existsSync5(entry)) return void 0;
    try {
      const mtime = statSync2(entry).mtimeMs;
      if (cachedPrefixCss !== void 0 && mtime === cachedPrefixMtime) return cachedPrefixCss;
      cachedPrefixCss = readFileSync6(entry, "utf8");
      cachedPrefixMtime = mtime;
      return cachedPrefixCss;
    } catch {
      return void 0;
    }
  };
  const sveltePlugin = {
    name: "expo-svelte:transform-svelte",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: SVELTE_OR_SPECIAL_ID_RE, exclude: [/^\0/] }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        let code = rawCode;
        const maps = [];
        let changed = false;
        if (isRemoteModule(id)) {
          kitRoot(`${id} is a remote function module (\`*.remote.ts\`), which`);
          code = transformRemoteModule(code, id, options.root);
          markStripped(id, code);
          return { code, map: null, moduleType: "js" };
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
              resetCache: options.resetCache
            });
            if (hit) {
              svelteSource = hit.code;
              rasterized = true;
              stats.rasterizedIcons++;
              if (hit.cacheHit) stats.rasterizedIconCacheHits++;
            }
          }
          const effectiveLowerPackages = options.rasterizeSvgPackages.length > 0 ? [...options.lowerPackages, ...options.rasterizeSvgPackages] : options.lowerPackages;
          const useHtml = lowersHtml(id, effectiveLowerPackages);
          const prefixCss = !rasterized && svelteSource.includes("<style") ? readPrefixCss() : void 0;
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
            svelteSource
          );
          const cached = readDiskCache(svelteCacheDir, svelteKey, options.resetCache);
          if (cached) {
            if (options.dev && cached.warnings) {
              for (const msg of cached.warnings) console.warn(msg);
            }
            markStripped(id, cached.code);
            return { code: cached.code, map: cached.map, moduleType: "js" };
          }
          const warnings = [];
          const lowering = rasterized ? { code: svelteSource, original: (line, column) => ({ line, column }) } : lowerWithMap(svelteSource, {
            filename: id,
            html: useHtml,
            htmlImage: options.htmlImage,
            prefixCss,
            continuousCorners: options.continuousCorners,
            warn: (msg) => {
              warnings.push(msg);
              if (options.dev) console.warn(msg);
            }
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
          if (compiled.js.map) maps.push(compiled.js.map);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, svelteKey, {
            code,
            map: composedMap,
            ...warnings.length > 0 ? { warnings } : {}
          });
          markStripped(id, code);
          return { code, map: composedMap, moduleType: "js" };
        }
        if (/\.svelte\.[jt]s$/.test(id)) {
          stats.svelteFiles++;
          const modKey = sha256Short(
            "svelte-mod-v1",
            svelteCompilerFingerprint(),
            options.dev ? "dev" : "prod",
            options.async ? "a1" : "a0",
            id,
            code
          );
          const cached = readDiskCache(svelteCacheDir, modKey, options.resetCache);
          if (cached) {
            markStripped(id, cached.code);
            return { code: cached.code, map: cached.map, moduleType: "js" };
          }
          let typeMap;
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
              return orig.line === null || orig.column === null ? void 0 : { line: orig.line, column: orig.column };
            });
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, true);
          if (compiled.js.map) maps.push(compiled.js.map);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, modKey, { code, map: composedMap });
          markStripped(id, code);
          return { code, map: composedMap, moduleType: "js" };
        }
        return changed ? { code, map: composeMaps(maps) } : null;
      }
    }
  };
  const rnImportsPlugin = {
    name: "expo-svelte:transform-rn-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]react-native[\\/]/] },
        code: { include: /['"]react-native['"]/ }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        const normalized = id.replaceAll("\\", "/");
        if (isLiteOrigin(id) || normalized.includes("/expo-svelte/src/fabric/")) return null;
        const rewritten = rewriteReactNativeImports(rawCode, id);
        if (rewritten === null) return null;
        stats.rnImportRewrites++;
        return { code: rewritten, map: null };
      }
    }
  };
  const rewriteLucideEnabled = options.rasterizeSvgPackages.includes("@lucide/svelte") || options.lowerPackages.includes("@lucide/svelte");
  const lucideBarrelPlugin = rewriteLucideEnabled ? {
    name: "expo-svelte:transform-lucide-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]@lucide[\\/]svelte[\\/]/] },
        code: { include: /@lucide\/svelte/ }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        const rewritten = rewriteLucideBarrelImports(rawCode, id, options.root);
        if (rewritten === null) return null;
        stats.lucideImportRewrites++;
        return { code: rewritten, map: null };
      }
    }
  } : null;
  const workletsPlugin = {
    name: "expo-svelte:transform-worklets",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: WORKLET_TRIGGER_RE }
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
          return { code: hit.code, map: hit.map };
        }
        const maps = [];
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
            plugins: [[wp.path, { disableInlineStylesWarning: true }]]
          });
          if (result?.code == null) throw new Error(`expo-svelte: Worklets Babel transform returned null output for ${id}`);
          maps.push(result.map ?? null);
          const composed = composeMaps(maps);
          const entry = { code: result.code, map: composed };
          writeDiskCache(workletsCacheDir, key, entry);
          markStripped(id, entry.code);
          return { code: entry.code, map: entry.map };
        } finally {
          if (prevNodeEnv === void 0) Reflect.deleteProperty(process.env, "NODE_ENV");
          else process.env.NODE_ENV = prevNodeEnv;
        }
      }
    }
  };
  const hermesCompatPlugin = {
    name: "expo-svelte:transform-hermes-compat",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: HERMES_COMPAT_PREFILTER_RE }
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
          return { code: hit.code, map: hit.map };
        }
        if (doAsyncGen && !doBlockScoping) {
          const oxcOut = lowerAsyncGeneratorsOxc(id, rawCode, options.root);
          if (oxcOut) {
            stats.asyncGenFiles++;
            markStripped(id, oxcOut.code);
            const entry2 = { code: oxcOut.code, map: oxcOut.map };
            writeDiskCache(hermesCompatCacheDir, key, entry2);
            return { code: entry2.code, map: entry2.map };
          }
        }
        const maps = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;
        if (!code.trim()) return { code, map: composeMaps(maps) };
        const runAsyncGen = ASYNC_GENERATOR_RE.test(code);
        const runBlockScoping = doBlockScoping && needsLoopBlockScoping(code, id, options.root);
        if (!runAsyncGen && !runBlockScoping) {
          return maps.length > 0 ? { code, map: composeMaps(maps) } : null;
        }
        if (runAsyncGen) stats.asyncGenFiles++;
        if (runBlockScoping) stats.blockScopingFiles++;
        const plugins2 = [];
        if (runAsyncGen) plugins2.push(asyncGenPlugin);
        if (runBlockScoping) plugins2.push(blockScopingPlugin);
        const result = runBabelTransform(options.root, code, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          parserOpts: { plugins: ["jsx", "typescript"] },
          plugins: plugins2
        });
        if (result?.code == null) throw new Error(`expo-svelte: Hermes compatibility transform returned null output for ${id}`);
        maps.push(result.map ?? null);
        const composed = composeMaps(maps);
        const entry = { code: result.code, map: composed };
        writeDiskCache(hermesCompatCacheDir, key, entry);
        markStripped(id, entry.code);
        return { code: entry.code, map: entry.map };
      }
    }
  };
  const enableWorklets = options.fabric !== false || options.platform !== "android";
  const plugins = [
    ...codegenPlugin ? [codegenPlugin] : [],
    flowPlugin,
    sveltePlugin,
    rnImportsPlugin,
    ...lucideBarrelPlugin ? [lucideBarrelPlugin] : [],
    ...enableWorklets ? [workletsPlugin] : [],
    hermesCompatPlugin
  ];
  return { plugins, stats };
}

export {
  discoverAsset,
  writeReleaseAssets,
  withViteSafeErrorCapture,
  loadVite,
  mergeUserViteConfig,
  buildNativeDefines,
  patchCopyPropsForHermes,
  loadUserViteNativeConfig,
  resolveNativeOptions,
  VIRTUAL_ENTRY,
  VIRTUAL_ROUTES,
  VIRTUAL_HOOKS,
  VIRTUAL_CLASSES,
  VIRTUAL_EMPTY,
  createNativeResolvePlugin,
  createNativeTransformPlugins
};

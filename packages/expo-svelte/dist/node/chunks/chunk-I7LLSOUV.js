import {
  packageRoot,
  sourceDirectory,
  sourceFile
} from "./chunk-VV3FTVYI.js";

// src/native-resolution.ts
import { realpathSync } from "node:fs";
import { extname } from "node:path";
var LITE_ORIGINS = /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:hermes-intl|expo|expo-modules-core|expo-file-system|expo-secure-store|expo-image-picker|expo-localization|expo-crypto|expo-constants|expo-font|expo-asset|expo-splash-screen|expo-status-bar|expo-system-ui|expo-keep-awake|expo-application|react-native-nitro-modules|react-native-mmkv|react-native-quick-crypto|react-native-quick-base64)[\\/]/;
var NODE_CRYPTO = /* @__PURE__ */ new Set(["crypto", "node:crypto"]);
var QUICK_CRYPTO = "react-native-quick-crypto";
function isLiteOrigin(path) {
  return LITE_ORIGINS.test(path);
}
var INITIALIZE_CORE = /react-native[\\/]Libraries[\\/]Core[\\/]InitializeCore\.js$/;
var RENDERER_STUBS = {
  "react-native/Libraries/ReactNative/RendererProxy.js": "./runtime/renderer-stub.ts",
  "react-native/Libraries/Renderer/shims/ReactFabric.js": "./runtime/react-fabric-stub.ts",
  "react-native/Libraries/Renderer/shims/createReactNativeComponentClass.js": "./runtime/component-class-stub.ts",
  "react-native/Libraries/ReactNative/AppRegistry.js": "./runtime/app-registry.ts",
  "react-native/Libraries/ReactNative/AppRegistryImpl.js": "./runtime/app-registry.ts",
  "react-native/Libraries/Image/NativeImageLoaderAndroid.js": "./runtime/image-loader-stub.ts",
  "react-native/src/private/specs_DEPRECATED/modules/NativeImageLoaderAndroid.js": "./runtime/image-loader-stub.ts",
  "react-native-nitro-modules/src/worklets/installWorkletsSupport.ts": "./runtime/nitro-worklets-stub.ts",
  "react-native-nitro-modules/lib/module/worklets/installWorkletsSupport.js": "./runtime/nitro-worklets-stub.ts",
  "react-native-nitro-modules/lib/commonjs/worklets/installWorkletsSupport.js": "./runtime/nitro-worklets-stub.ts"
};
var LEAN_IMPORTS = {};
var isInPackage = (moduleName, name) => moduleName === name || moduleName.startsWith(`${name}/`);
function isServerOnlySpecifier(moduleName) {
  return moduleName.startsWith("$env/") && moduleName.includes("private") || moduleName === "$app/server" || moduleName === "$app/env/private";
}
function isServerOnlyFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  return /\.server\.[cm]?[jt]s$/.test(normalized) || normalized.includes("/src/lib/server/");
}
var realOr = (path) => {
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(path) : realpathSync(path);
  } catch {
    return path;
  }
};
function rewriteResolvedFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const stub = Object.entries(RENDERER_STUBS).find(([suffix]) => normalized.endsWith(suffix)) ?? Object.entries(LEAN_IMPORTS).find(([suffix]) => normalized.endsWith(suffix));
  if (stub) return sourceFile(stub[1]);
  if (INITIALIZE_CORE.test(normalized)) return sourceFile("init.ts");
  return void 0;
}
var COMPOUND_SVELTE_EXT_RE = /\.svelte\.[cm]?[jt]s$/;
function splitCompoundExt(filePath) {
  const match = COMPOUND_SVELTE_EXT_RE.exec(filePath);
  if (match) return { stem: filePath.slice(0, match.index), ext: match[0] };
  const ext = extname(filePath);
  return { stem: ext ? filePath.slice(0, -ext.length) : filePath, ext };
}

// src/remote/kit.ts
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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
  const { peerDependencies } = require2(join(packageRoot, "package.json"));
  return `${what} needs \`@sveltejs/kit\`, which is not installed (an optional peer dependency of expo-svelte: only remote functions and the web target use it). Install the version it was written against: \`pnpm add @sveltejs/kit@${peerDependencies["@sveltejs/kit"]}\`.`;
}
function kitRoot(what = "The remote function runtime (`expo-svelte/remote`)") {
  const found = findKitRoot();
  if (found === null) throw new Error(kitMissingMessage(what));
  return found;
}

// src/compile-options.ts
import { realpathSync as realpathSync2 } from "node:fs";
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
    return realpathSync2(filename).startsWith(ownSources);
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
  NODE_CRYPTO,
  QUICK_CRYPTO,
  isLiteOrigin,
  isInPackage,
  isServerOnlySpecifier,
  isServerOnlyFile,
  realOr,
  rewriteResolvedFile,
  splitCompoundExt,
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

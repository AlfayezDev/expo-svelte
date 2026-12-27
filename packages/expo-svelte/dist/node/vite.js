import {
  withoutJsComments
} from "./chunks/chunk-TO5WWAKK.js";
import {
  findKitRoot,
  kitMissingMessage,
  splitCompoundExt,
  withWebAsync,
  withWebRunes
} from "./chunks/chunk-EQFXKVZB.js";
import {
  assertCustomRenderer
} from "./chunks/chunk-G2WOYHQL.js";
import {
  exportNative,
  syncNative
} from "./chunks/chunk-SCCLDMME.js";
import "./chunks/chunk-RAGXMI4K.js";
import "./chunks/chunk-VV3FTVYI.js";
import "./chunks/chunk-N4LYWA6A.js";

// src/vite.ts
import fs, { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

// src/web-env.ts
var MODULE = /^\$app\/env(?:ironment)?$|[\\/]@sveltejs[\\/]kit[\\/]src[\\/]runtime[\\/]app[\\/]env(?:ironment)?(?:[\\/]index\.js)?$/;
var PREFIX = "\0expo-svelte:mobile:";
function mobileFlag() {
  return {
    name: "expo-svelte:mobile",
    enforce: "pre",
    resolveId: {
      filter: { id: MODULE },
      async handler(id, importer, options) {
        if (importer?.startsWith(PREFIX)) return void 0;
        const real = await this.resolve(id, importer, { ...options, skipSelf: true });
        return real && !real.external ? `${PREFIX}${real.id}` : real;
      }
    },
    load: {
      filter: { id: { include: [new RegExp(`^${PREFIX.replace("\0", "\\0")}`)] } },
      handler(id) {
        const target = JSON.stringify(id.slice(PREFIX.length));
        return `import { browser as __expoSvelteBrowser } from ${target};
export * from ${target};
export const mobile = false;
export const client = __expoSvelteBrowser;
`;
      }
    }
  };
}

// src/vite.ts
function isKitMissingError(cause) {
  if (!(cause instanceof Error)) return false;
  const code = cause.code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  return cause.cause !== void 0 && isKitMissingError(cause.cause);
}
async function loadSvelteKit() {
  try {
    return (await import("@sveltejs/kit/vite")).sveltekit;
  } catch (cause) {
    if (cause.code === "ERR_MODULE_NOT_FOUND") throw new Error(kitMissingMessage("The web target of expoSvelte() (expo-svelte/vite)"), { cause });
    throw cause;
  }
}
var webExtensions = [".web.svelte.ts", ".web.svelte.js", ".web.svelte", ".web.mjs", ".web.js", ".web.mts", ".web.ts", ".web.jsx", ".web.tsx", ".svelte.ts", ".svelte.js", ".svelte", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
function isExactWebFile(candidate, dirCache) {
  const dir = dirname(candidate);
  const name = basename(candidate);
  let entries = dirCache.get(dir);
  if (entries === void 0) {
    try {
      entries = new Set(readdirSync(dir));
    } catch {
      entries = null;
    }
    dirCache.set(dir, entries);
  }
  if (!entries || !entries.has(name)) return false;
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}
function upgradeToWebVariant(rawPath, importer, dirCache = /* @__PURE__ */ new Map()) {
  if (!rawPath || rawPath.startsWith("\0")) return void 0;
  const qIdx = rawPath.indexOf("?");
  const clean = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  const query = qIdx >= 0 ? rawPath.slice(qIdx) : "";
  if (!isAbsolute(clean)) return void 0;
  const { stem, ext } = splitCompoundExt(clean);
  if (!ext || stem.endsWith(".web")) return void 0;
  const importerClean = importer ? importer.split("?")[0] : "";
  let candidates;
  if (ext === ".svelte") {
    candidates = [`${stem}.web.svelte`];
  } else if (ext === ".svelte.ts" || ext === ".svelte.js") {
    candidates = [`${stem}.web${ext}`, `${stem}.web.svelte.ts`, `${stem}.web.svelte.js`, `${stem}.web.ts`, `${stem}.web.js`];
  } else if (ext === ".ts" || ext === ".mts" || ext === ".js" || ext === ".mjs" || ext === ".tsx" || ext === ".jsx") {
    candidates = [`${stem}.web${ext}`, `${stem}.web.svelte.ts`, `${stem}.web.ts`, `${stem}.web.mjs`, `${stem}.web.js`, `${stem}.web.tsx`, `${stem}.web.jsx`];
  } else {
    return void 0;
  }
  for (const candidate of candidates) {
    if (candidate === importerClean) continue;
    if (isExactWebFile(candidate, dirCache)) return `${candidate}${query}`;
  }
  return void 0;
}
function viteConfigCallsSvelteKit(cwd) {
  for (const name of ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"]) {
    const file = join(cwd, name);
    if (!existsSync(file)) continue;
    try {
      const code = withoutJsComments(readFileSync(file, "utf8"));
      return /\bsveltekit\s*\(/.test(code);
    } catch {
      return false;
    }
  }
  return false;
}
var KIT_MOBILE_ROUTE_FILE = /^\+(?:mobile\.|(?:layout|error)\.mobile\.)/;
var kitReaddirFilterInstalled = false;
var wrappedWarningPreprocessors = /* @__PURE__ */ new WeakSet();
var readdirEntryName = (entry) => typeof entry === "string" ? entry : entry !== null && typeof entry === "object" && "name" in entry && typeof entry.name === "string" ? entry.name : void 0;
function installKitMobileRouteFilter() {
  if (kitReaddirFilterInstalled) return;
  kitReaddirFilterInstalled = true;
  const original = fs.readdirSync;
  const filtered = function readdirSyncForKit(...args) {
    const result = original.apply(this, args);
    if (!Array.isArray(result)) return result;
    let hasMobilePlus = false;
    for (const entry of result) {
      const name = readdirEntryName(entry);
      if (name !== void 0 && KIT_MOBILE_ROUTE_FILE.test(name)) {
        hasMobilePlus = true;
        break;
      }
    }
    if (!hasMobilePlus) return result;
    const stack = new Error().stack ?? "";
    if (!stack.includes("create_manifest_data")) return result;
    return result.filter((entry) => {
      const name = readdirEntryName(entry);
      return name === void 0 || !KIT_MOBILE_ROUTE_FILE.test(name);
    });
  };
  fs.readdirSync = filtered;
}
function patchSvelteKitWarningPreprocessor(plugins) {
  const vps = plugins.find((plugin) => plugin.name === "vite-plugin-svelte:config");
  const raw = vps?.api?.options?.preprocess;
  if (!raw) return;
  const list = Array.isArray(raw) ? raw : [raw];
  for (const pre of list) {
    if (!pre || typeof pre !== "object" || pre.name !== "sveltekit:warnings" || wrappedWarningPreprocessors.has(pre)) continue;
    wrappedWarningPreprocessors.add(pre);
    if (typeof pre.script === "function") {
      const origScript = pre.script;
      pre.script = (args) => {
        if (!args?.filename || args.filename.endsWith(".mobile.svelte")) return void 0;
        return origScript(args);
      };
    }
    if (typeof pre.markup === "function") {
      const origMarkup = pre.markup;
      pre.markup = (args) => {
        if (!args?.filename || args.filename.endsWith(".mobile.svelte")) return void 0;
        return origMarkup(args);
      };
    }
  }
}
function expoSvelte(options = {}) {
  installKitMobileRouteFilter();
  const webDirCache = /* @__PURE__ */ new Map();
  let hasSvelteKitPlugin = false;
  const webCompatPlugin = {
    name: "expo-svelte:web",
    /** Exposed so `expo-svelte dev`/`build`/`bundle` read `expoSvelte({ css, runes, async, variant })` directly from `vite.config.*`. */
    _expoSvelteOptions: options,
    config: () => ({
      ssr: { noExternal: ["expo-svelte", /^expo-svelte\//] },
      optimizeDeps: {
        exclude: ["expo-svelte"],
        entries: ["!src/routes/**/+mobile.svelte", "!src/routes/**/mobile.svelte", "!src/routes/**/*.mobile.svelte", "!src/lib/native/**"]
      },
      resolve: { extensions: webExtensions }
    }),
    configResolved(config) {
      patchSvelteKitWarningPreprocessor(config.plugins);
      hasSvelteKitPlugin = config.plugins.some((plugin) => plugin.name.startsWith("vite-plugin-sveltekit"));
    },
    async resolveId(source, importer, resolveOpts) {
      if (source.startsWith("\0") || source.startsWith("virtual:")) return null;
      const resolved = await this.resolve(source, importer, { ...resolveOpts, skipSelf: true });
      if (!resolved || resolved.external) return null;
      const upgraded = upgradeToWebVariant(resolved.id, importer, webDirCache);
      if (upgraded) return { id: upgraded, external: false };
      return null;
    },
    load(id) {
      if (!hasSvelteKitPlugin) return null;
      const clean = id.split("?")[0].replaceAll("\\", "/");
      if (clean.endsWith("/expo-svelte/src/web-kit-nav.ts")) {
        return `export { goto as kitGoto, preloadCode as kitPreloadCode } from "$app/navigation";
`;
      }
      return null;
    }
  };
  if (options.target !== "native") {
    if (options.kit === false || options.target === void 0 && options.kit === void 0 && viteConfigCallsSvelteKit(process.cwd())) {
      return [mobileFlag(), webCompatPlugin];
    }
    if (options.target === void 0 && options.kit === void 0 && findKitRoot() === null) {
      return createNativePlugin();
    }
    const kitOpts = options.kit;
    return loadSvelteKit().then(
      (kit) => [
        mobileFlag(),
        webCompatPlugin,
        kit(withWebAsync(withWebRunes(kitOpts, options.runes), options.async))
      ],
      (error) => {
        if (options.target === void 0 && options.kit === void 0 && isKitMissingError(error)) {
          return createNativePlugin();
        }
        throw error;
      }
    );
  }
  return createNativePlugin();
  function createNativePlugin() {
    assertCustomRenderer("The native target of expoSvelte() (expo-svelte/vite)");
    let root = "";
    return {
      name: "expo-svelte",
      _expoSvelteOptions: options,
      config: () => ({ build: { write: false, rolldownOptions: { input: "virtual:expo-svelte-build" } } }),
      configResolved(config) {
        root = config.root;
      },
      async buildStart() {
        await syncNative(root, { variant: options.variant });
      },
      resolveId(id) {
        if (id === "virtual:expo-svelte-build") return "\0expo-svelte-build";
      },
      load(id) {
        if (id === "virtual:expo-svelte-build") return "export {};";
      },
      async generateBundle() {
        const absRoot = resolve(root);
        await exportNative(absRoot, options.platform ?? "android", {
          css: options.css,
          continuousCorners: options.continuousCorners,
          lowerPackages: options.lowerPackages,
          rasterizeSvgPackages: options.rasterizeSvgPackages,
          rasterizeIconSize: options.rasterizeIconSize,
          htmlImage: options.htmlImage,
          nativePlugins: options.nativePlugins,
          variant: options.variant,
          runes: options.runes,
          async: options.async
        });
      }
    };
  }
}
export {
  expoSvelte,
  installKitMobileRouteFilter,
  patchSvelteKitWarningPreprocessor,
  upgradeToWebVariant
};

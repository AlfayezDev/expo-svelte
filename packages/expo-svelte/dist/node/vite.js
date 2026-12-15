import {
  kitMissingMessage,
  withWebAsync,
  withWebRunes
} from "./chunks/chunk-QTNGPQX2.js";
import {
  exportNative,
  syncNative
} from "./chunks/chunk-OORFAQ7V.js";
import "./chunks/chunk-N4LYWA6A.js";
import {
  assertCustomRenderer
} from "./chunks/chunk-G2WOYHQL.js";
import "./chunks/chunk-RAGXMI4K.js";
import "./chunks/chunk-VV3FTVYI.js";

// src/vite.ts
import fs, { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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
async function loadSvelteKit() {
  try {
    return (await import("@sveltejs/kit/vite")).sveltekit;
  } catch (cause) {
    if (cause.code === "ERR_MODULE_NOT_FOUND") throw new Error(kitMissingMessage("The web target of expoSvelte() (expo-svelte/vite)"), { cause });
    throw cause;
  }
}
var webExtensions = [".web.svelte.ts", ".web.svelte.js", ".web.mjs", ".web.js", ".web.mts", ".web.ts", ".web.jsx", ".web.tsx", ".svelte.ts", ".svelte.js", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
function viteConfigCallsSvelteKit(cwd) {
  for (const name of ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"]) {
    const file = join(cwd, name);
    if (!existsSync(file)) continue;
    try {
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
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
  const webCompatPlugin = {
    name: "expo-svelte:web",
    /** Exposed so `expo-svelte dev`/`build`/`bundle` read `expoSvelte({ css, runes, async, variant })` directly from `vite.config.*`. */
    _expoSvelteOptions: options,
    config: () => ({
      optimizeDeps: { entries: ["!src/routes/**/+mobile.svelte", "!src/routes/**/mobile.svelte", "!src/routes/**/*.mobile.svelte", "!src/lib/native/**"] },
      resolve: { extensions: webExtensions }
    }),
    configResolved(config) {
      patchSvelteKitWarningPreprocessor(config.plugins);
    }
  };
  if (options.target !== "native") {
    const peerMode = options.kit === false || options.target === void 0 && options.kit === void 0 && viteConfigCallsSvelteKit(process.cwd());
    if (peerMode) {
      return [mobileFlag(), webCompatPlugin];
    }
    const kitOpts = options.kit === false ? void 0 : options.kit;
    return loadSvelteKit().then((kit) => [
      mobileFlag(),
      webCompatPlugin,
      kit(withWebAsync(withWebRunes(kitOpts, options.runes), options.async))
    ]);
  }
  assertCustomRenderer("The native target of expoSvelte() (expo-svelte/vite)");
  let root = "";
  return {
    name: "expo-svelte",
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
        variant: options.variant,
        runes: options.runes,
        async: options.async
      });
    }
  };
}
export {
  expoSvelte,
  installKitMobileRouteFilter,
  patchSvelteKitWarningPreprocessor
};

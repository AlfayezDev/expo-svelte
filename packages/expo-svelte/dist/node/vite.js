import {
  kitMissingMessage,
  withWebAsync,
  withWebRunes
} from "./chunks/chunk-N23SDFYC.js";
import {
  exportNative,
  syncNative
} from "./chunks/chunk-GO4Z7DS5.js";
import "./chunks/chunk-N4LYWA6A.js";
import {
  assertCustomRenderer
} from "./chunks/chunk-G2WOYHQL.js";
import "./chunks/chunk-VV3FTVYI.js";

// src/vite.ts
import { existsSync, readFileSync } from "node:fs";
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
        return `export * from ${JSON.stringify(id.slice(PREFIX.length))};
export const mobile = false;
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
var webExtensions = [".web.mjs", ".web.js", ".web.mts", ".web.ts", ".web.jsx", ".web.tsx", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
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
function expoSvelte(options = {}) {
  const webCompatPlugin = {
    name: "expo-svelte:web",
    /** Exposed so `expo-svelte dev`/`build`/`bundle` read `expoSvelte({ css, runes, async, variant })` directly from `vite.config.*`. */
    _expoSvelteOptions: options,
    config: () => ({
      optimizeDeps: { entries: ["!src/routes/**/+mobile.svelte", "!src/routes/**/*.mobile.svelte", "!src/lib/native/**"] },
      resolve: { extensions: webExtensions }
    })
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
  expoSvelte
};

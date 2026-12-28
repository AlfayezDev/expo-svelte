// biome-ignore-all lint/suspicious/noTsIgnore: `@sveltejs/kit` may be absent (an optional peer), and `@ts-expect-error` would fail where it is installed
// `mobile` of `$app/env` (kit/modules.d.ts): an app's type check reaches the declaration through the plugin its `vite.config.ts` imports.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- a script of `declare module`s: it cannot be imported, only referenced
/// <reference path="./kit/modules.d.ts" />
import fs, { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Plugin, PluginOption, ResolvedConfig } from "vite";
import { exportNative, syncNative } from "./build.ts";
import { withWebAsync, withWebRunes } from "./compile-options.ts";
import { withoutJsComments } from "./doctor/integration.ts";
import { splitCompoundExt } from "./native-resolution.ts";
import { mobileFlag } from "./web-env.ts";
import { findKitRoot, kitMissingMessage } from "./remote/kit.ts";
import { assertCustomRenderer } from "./svelte-build.ts";

// `@sveltejs/kit` is an optional peer: the web target needs it, a native-only app does not have it, and without it the `kit` option is not typed.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- the module may be absent
// @ts-ignore
import type { sveltekit } from "@sveltejs/kit/vite";

/** True when `cause` (or its error chain) indicates `@sveltejs/kit` / `@sveltejs/kit/vite` is not installed. */
function isKitMissingError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = (cause as NodeJS.ErrnoException).code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  return cause.cause !== undefined && isKitMissingError(cause.cause);
}

/** SvelteKit's Vite plugin, loaded when the web target asks for it: an app that only builds for native never loads (or installs) SvelteKit. */
async function loadSvelteKit(): Promise<typeof sveltekit> {
  try {
    return (await import("@sveltejs/kit/vite")).sveltekit;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") throw new Error(kitMissingMessage("The web target of expoSvelte() (expo-svelte/vite)"), { cause });
    throw cause;
  }
}

/**
 * Vite's default extensions with React Native web's convention in front: a package that has a web implementation of one of its modules names the file `<module>.web.js`,
 * and an import of `./createMMKV` finds it first. It is what lets `expo-svelte/mmkv` build for the web: react-native-mmkv's `createMMKV` is native (Nitro, and an import of
 * `react-native`, which Vite cannot parse) unless its `createMMKV.web.js` is the file found, and that one keeps its data in the browser's `localStorage`.
 */
const webExtensions = [".web.svelte.ts", ".web.svelte.js", ".web.svelte", ".web.mjs", ".web.js", ".web.mts", ".web.ts", ".web.jsx", ".web.tsx", ".svelte.ts", ".svelte.js", ".svelte", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];

function isExactWebFile(candidate: string, dirCache: Map<string, Set<string> | null>): boolean {
  const dir = dirname(candidate);
  const name = basename(candidate);
  let entries = dirCache.get(dir);
  if (entries === undefined) {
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

/**
 * Upgrades an absolute resolved file path (`foo.ts`, `foo.svelte.ts`, `foo.svelte`, `foo.js`) to its `.web.*`
 * sibling when one exists on disk (e.g. `src/index.ts` -> `src/index.web.ts`, `src/components/List.svelte` -> `src/components/List.web.svelte`).
 * Guards against self-loops when `importer` is itself the `.web.*` sibling.
 */
export function upgradeToWebVariant(
  rawPath: string,
  importer: string | undefined,
  dirCache: Map<string, Set<string> | null> = new Map(),
): string | undefined {
  if (!rawPath || rawPath.startsWith("\0")) return undefined;
  const qIdx = rawPath.indexOf("?");
  const clean = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  const query = qIdx >= 0 ? rawPath.slice(qIdx) : "";
  if (!isAbsolute(clean)) return undefined;

  const { stem, ext } = splitCompoundExt(clean);
  if (!ext || stem.endsWith(".web")) return undefined;
  const importerClean = importer ? importer.split("?")[0] : "";

  let candidates: string[];
  if (ext === ".svelte") {
    candidates = [`${stem}.web.svelte`];
  } else if (ext === ".svelte.ts" || ext === ".svelte.js") {
    candidates = [`${stem}.web${ext}`, `${stem}.web.svelte.ts`, `${stem}.web.svelte.js`, `${stem}.web.ts`, `${stem}.web.js`];
  } else if (ext === ".ts" || ext === ".mts" || ext === ".js" || ext === ".mjs" || ext === ".tsx" || ext === ".jsx") {
    candidates = [`${stem}.web${ext}`, `${stem}.web.svelte.ts`, `${stem}.web.ts`, `${stem}.web.mjs`, `${stem}.web.js`, `${stem}.web.tsx`, `${stem}.web.jsx`];
  } else {
    return undefined;
  }

  for (const candidate of candidates) {
    if (candidate === importerClean) continue;
    if (isExactWebFile(candidate, dirCache)) return `${candidate}${query}`;
  }
  return undefined;
}

/** True when the app's `vite.config.*` already invokes `sveltekit(...)` directly (peer-plugin style: `[tailwindcss(), sveltekit(), expoSvelte()]`). */
function viteConfigCallsSvelteKit(cwd: string): boolean {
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

export type ExpoSvelteViteOptions = {
  target?: "web" | "native";
  platform?: "android" | "ios";
  /** App CSS entry file for Tailwind 4 native classes (relative to project root). */
  css?: string;
  /** Emit iOS `borderCurve: "continuous"` on non-zero `border-radius` utilities (default `false`). */
  continuousCorners?: boolean;
  /** The variant whose route table the native build writes. Default: `APP_VARIANT`, or `app` when that is empty. */
  variant?: string;
  /** Packages replaced with runtime-throwing stubs in native bundles (e.g. for variant exclusions). */
  stubbedPackages?: readonly string[];
  /** Absolute file paths replaced with runtime-throwing stubs in native bundles. */
  stubbedFiles?: readonly string[];
  /** Absolute directory paths whose files are replaced with runtime-throwing stubs in native bundles. */
  stubbedDirectories?: readonly string[];
  /** Packages under `node_modules` whose `.svelte` files should also run HTML/SVG lowering on native (e.g. `["@lucide/svelte"]`). */
  lowerPackages?: readonly string[];
  /** Opt-in packages under `node_modules` whose static monochrome SVG icons are rasterized at build time to `<native-image tintColor>`. */
  rasterizeSvgPackages?: readonly string[];
  /** Target `@3x` pixel size for rasterized monochrome SVG icons (default `72`, i.e. `24dp @3x`). */
  rasterizeIconSize?: number;
  /** Backing view for lowered HTML `<img>` elements: `"native"` (default) or `"expo-image"`. */
  htmlImage?: "native" | "expo-image";
  /** Redirect React Native `I18nManager` / `Modal` to an installed live-direction shim package (`"auto"` by default, `false` to disable). */
  liveDirection?: boolean | "auto";
  /** Extra Vite/Rolldown plugins forwarded into native dev (`expo-svelte dev`) and release (`expo-svelte bundle`/`build`) graphs. */
  nativePlugins?: PluginOption;
  /**
   * Whether the app's components are compiled in runes mode, whatever the file looks like (`<svelte:options runes={false} />` in a file opts that file out). Default `true`, for both targets,
   * so one `.svelte` file means the same in the browser and on the device.
   */
  runes?: boolean;
  /**
   * Experimental: Svelte's async mode (`experimental.async`), for `router.prepare` and for `await` in `$derived`, the markup and the top of a component. Default `false`.
   */
  async?: boolean;
  /**
   * SvelteKit plugin options (wrapper mode), or `false` when `sveltekit()` is already listed as a peer plugin
   * in `vite.config.ts` (`plugins: [tailwindcss(), sveltekit(), expoSvelte()]`). Auto-detected when omitted.
   */
  kit?: Parameters<typeof sveltekit>[0] | false;
};

const KIT_MOBILE_ROUTE_FILE = /^\+(?:mobile\.|(?:layout|error)\.mobile\.)/;
let kitReaddirFilterInstalled = false;
const wrappedWarningPreprocessors = new WeakSet<object>();

const readdirEntryName = (entry: unknown): string | undefined =>
  typeof entry === "string"
    ? entry
    : entry !== null && typeof entry === "object" && "name" in entry && typeof (entry as { name: unknown }).name === "string"
      ? (entry as { name: string }).name
      : undefined;

/**
 * Lets unpatched `@sveltejs/kit` ignore `+mobile.svelte`, `+layout.mobile.svelte`, and `+error.mobile.svelte`
 * inside `src/routes/` during both `svelte-kit sync` and `vite dev`/`build`.
 *
 * Fast path: returns untouched unless the directory actually contains a mobile `+` route file; only then
 * checks the call stack for SvelteKit's `create_manifest_data` so `expo-svelte` and user code still see all files.
 */
export function installKitMobileRouteFilter(): void {
  if (kitReaddirFilterInstalled) return;
  kitReaddirFilterInstalled = true;
  const original = fs.readdirSync;
  const filtered = function readdirSyncForKit(this: unknown, ...args: Parameters<typeof fs.readdirSync>) {
    const result = original.apply(this, args);
    if (!Array.isArray(result)) return result;
    let hasMobilePlus = false;
    for (const entry of result) {
      const name = readdirEntryName(entry);
      if (name !== undefined && KIT_MOBILE_ROUTE_FILE.test(name)) {
        hasMobilePlus = true;
        break;
      }
    }
    if (!hasMobilePlus) return result;
    const stack = new Error().stack ?? "";
    if (!stack.includes("create_manifest_data")) return result;
    return result.filter((entry) => {
      const name = readdirEntryName(entry);
      return name === undefined || !KIT_MOBILE_ROUTE_FILE.test(name);
    });
  } as typeof fs.readdirSync;
  fs.readdirSync = filtered;
}

type WarningPreprocessor = {
  name?: string;
  script?: (args: { content: string; filename?: string }) => unknown;
  markup?: (args: { content: string; filename?: string }) => unknown;
};

/** Skips SvelteKit's `sveltekit:warnings` preprocessor on `*.mobile.svelte` files without patching `@sveltejs/kit`. */
export function patchSvelteKitWarningPreprocessor(plugins: ResolvedConfig["plugins"]): void {
  const vps = plugins.find((plugin) => plugin.name === "vite-plugin-svelte:config") as
    | { api?: { options?: { preprocess?: WarningPreprocessor | WarningPreprocessor[] } } }
    | undefined;
  const raw = vps?.api?.options?.preprocess;
  if (!raw) return;
  const list = Array.isArray(raw) ? raw : [raw];
  for (const pre of list) {
    if (!pre || typeof pre !== "object" || pre.name !== "sveltekit:warnings" || wrappedWarningPreprocessors.has(pre)) continue;
    wrappedWarningPreprocessors.add(pre);
    if (typeof pre.script === "function") {
      const origScript = pre.script;
      pre.script = (args) => {
        if (!args?.filename || args.filename.endsWith(".mobile.svelte")) return undefined;
        return origScript(args);
      };
    }
    if (typeof pre.markup === "function") {
      const origMarkup = pre.markup;
      pre.markup = (args) => {
        if (!args?.filename || args.filename.endsWith(".mobile.svelte")) return undefined;
        return origMarkup(args);
      };
    }
  }
}

/**
 * Vite plugin for `expo-svelte`.
 *
 * Runs as a peer plugin alongside `tailwindcss()` and `sveltekit()` (`plugins: [tailwindcss(), sveltekit(), expoSvelte()]`)
 * with no `mode === "native"` branching or `metro.config.*`, and supports `expoSvelte({ kit })` and
 * `expoSvelte({ target: "native", platform })`.
 */
export function expoSvelte(options: ExpoSvelteViteOptions = {}): PluginOption {
  installKitMobileRouteFilter();
  const webDirCache = new Map<string, Set<string> | null>();
  let hasSvelteKitPlugin = false;
  const webCompatPlugin: Plugin & { _expoSvelteOptions: ExpoSvelteViteOptions } = {
    name: "expo-svelte:web",
    /** Exposed so `expo-svelte dev`/`build`/`bundle` read `expoSvelte({ css, runes, async, variant })` directly from `vite.config.*`. */
    _expoSvelteOptions: options,
    config: () => ({
      ssr: { noExternal: ["expo-svelte", /^expo-svelte\//] },
      optimizeDeps: {
        exclude: ["expo-svelte"],
        entries: ["!src/routes/**/+mobile.svelte", "!src/routes/**/mobile.svelte", "!src/routes/**/*.mobile.svelte", "!src/lib/native/**"],
      },
      resolve: { extensions: webExtensions },
    }),
    configResolved(config: ResolvedConfig) {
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
        return `export { goto as kitGoto, preloadCode as kitPreloadCode } from "$app/navigation";\n`;
      }
      return null;
    },
  };

  if (options.target !== "native") {
    if (options.kit === false || (options.target === undefined && options.kit === undefined && viteConfigCallsSvelteKit(process.cwd()))) {
      return [mobileFlag(), webCompatPlugin];
    }
    if (options.target === undefined && options.kit === undefined && findKitRoot() === null) {
      return createNativePlugin();
    }
    const kitOpts = options.kit;
    return loadSvelteKit().then(
      (kit) => [
        mobileFlag(),
        webCompatPlugin,
        kit(withWebAsync(withWebRunes(kitOpts, options.runes), options.async)),
      ],
      (error) => {
        if (options.target === undefined && options.kit === undefined && isKitMissingError(error)) {
          return createNativePlugin();
        }
        throw error;
      },
    );
  }
  return createNativePlugin();

  function createNativePlugin(): Plugin & { _expoSvelteOptions: ExpoSvelteViteOptions } {
    assertCustomRenderer("The native target of expoSvelte() (expo-svelte/vite)");
    let root = "";
    return {
      name: "expo-svelte",
      _expoSvelteOptions: options,
      config: () => ({ build: { write: false, rolldownOptions: { input: "virtual:expo-svelte-build" } } }),
      configResolved(config) { root = config.root; },
      async buildStart() { await syncNative(root, { variant: options.variant }); },
      resolveId(id) { if (id === "virtual:expo-svelte-build") return "\0expo-svelte-build"; },
      load(id) { if (id === "virtual:expo-svelte-build") return "export {};"; },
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
          async: options.async,
        });
      },
    };
  }
}

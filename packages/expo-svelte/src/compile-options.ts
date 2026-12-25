import { realpathSync } from "node:fs";
import { sep } from "node:path";
import type { CompileOptions } from "svelte/compiler";
import { sourceDirectory } from "./package-root.ts";

/**
 * How this library compiles Svelte, in one place: the Vite 8 native transform, the web target of the Vite plugin,
 * and the tests that compile fixtures all ask here.
 *
 * Runes mode is the default for the app's own components:
 * - A file may opt out with `<svelte:options runes={false} />`: Svelte merges a component's own `<svelte:options>` over the compile option.
 * - Svelte modules (`.svelte.ts`, `.svelte.js`) are always compiled in runes mode by Svelte (`compileModule` has no `runes` option).
 * - A file below `node_modules` keeps Svelte's own default (runes inferred from the file) so third-party Svelte libraries keep working.
 * - This library's own components are written in runes and are always compiled as such.
 * - An app migrating legacy components sets `expoSvelte({ runes: false })`.
 */

const IN_NODE_MODULES = /(?:^|[\\/])node_modules[\\/]/;
const ownSources = sourceDirectory + sep;

/** Whether `filename` is a source of this library: in its `src/` directory, or reached through a link into it (a path below `node_modules` that is a link into the package). */
export function isLibrarySource(filename: string): boolean {
  if (filename.startsWith(ownSources)) return true;
  if (!IN_NODE_MODULES.test(filename)) return false;
  try {
    return realpathSync(filename).startsWith(ownSources);
  } catch {
    return false;
  }
}

/**
 * The compiler's `runes` option for one component: `true` for the library's own sources, and for any file outside `node_modules` while the default is on; `undefined` (Svelte infers
 * the mode of the file) for the rest. The file's own `<svelte:options runes={...} />` overrides either.
 */
export function runesOption(filename: string, enabled = true): true | undefined {
  if (isLibrarySource(filename)) return true;
  if (!enabled || IN_NODE_MODULES.test(filename)) return undefined;
  return true;
}

/** Returns whether `filename` lives inside one of the named `node_modules` packages (supporting hoisted and pnpm layouts). */
export function matchesPackage(filename: string, packages?: readonly string[]): boolean {
  if (!packages || packages.length === 0) return false;
  if (!IN_NODE_MODULES.test(filename)) return false;
  const normalized = filename.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/node_modules/");
  if (idx === -1) return false;
  const tail = normalized.slice(idx + "/node_modules/".length);
  return packages.some((pkg) => tail === pkg || tail.startsWith(`${pkg}/`));
}

/**
 * Whether the native transformer lowers HTML/SVG elements of `filename` (`<div>`, `<button>`, `<svg>`, ... to native components, `lower-html.ts`):
 * the app's own files (`.mobile.svelte` and shared components under `src/lib`) and workspace packages linked outside `node_modules` always lower.
 * Third-party packages under `node_modules` stay untouched unless explicitly listed in `lowerPackages` (e.g. `["@lucide/svelte"]`), and this library's
 * own components are written with host tags directly. The web build never lowers, so a file keeps HTML semantics in the browser.
 */
export function lowersHtml(filename: string, lowerPackages?: readonly string[]): boolean {
  if (isLibrarySource(filename)) return false;
  if (!IN_NODE_MODULES.test(filename)) return true;
  return matchesPackage(filename, lowerPackages);
}

/** The renderer module the compiler's `experimental.customRenderer` names: what turns Svelte's DOM calls into host-node calls. */
export const CUSTOM_RENDERER = "expo-svelte/renderer";

/**
 * The options the library compiles a native component with: external CSS, production output, the custom renderer, and the runes
 * default. Async mode (`experimental.async`) is off unless explicitly enabled (`expoSvelte({ async: true })`): the native path
 * otherwise depends on `tick()` being a microtask flush (`tests/compiler/svelte-async-mode.test.ts`).
 */
export function componentOptions(filename: string, enabled = true, async = false) {
  return {
    filename,
    dev: false,
    css: "external",
    runes: runesOption(filename, enabled),
    experimental: { customRenderer: CUSTOM_RENDERER, ...(async ? { async: true } : {}) },
  } as const;
}

/** The options a Svelte module (`.svelte.ts`, `.svelte.js`) is compiled with: always runes (`compileModule` has no `runes` option), and async mode when requested. */
export function moduleOptions(filename: string, async = false) {
  return { filename, dev: false, generate: "client", ...(async ? { experimental: { async: true } } : {}) } as const;
}

/**
 * What vite-plugin-svelte hands `dynamicCompileOptions`, as far as this package reads it. The plugin's own types are not a dependency of this package (SvelteKit brings the
 * plugin, and the web target is optional), and the data grows between its releases (7.3 adds Vite's `environment`), so the type names the fields used and a caller's own
 * (wider) data type goes through unchanged.
 */
export type DynamicCompileData = {
  filename: string;
  code: string;
  compileOptions: Partial<CompileOptions>;
};

/** vite-plugin-svelte's `dynamicCompileOptions`. */
export type DynamicCompileOptions<Data extends DynamicCompileData = DynamicCompileData> = (data: Data) =>
  // biome-ignore lint/suspicious/noConfusingVoidType: the signature is vite-plugin-svelte's; a callback that returns nothing is a `void` one, and not assignable to `undefined`
  Promise<Partial<CompileOptions> | void> | Partial<CompileOptions> | void;

/**
 * `dynamicCompileOptions` for the web target of the Vite plugin, which SvelteKit forwards to vite-plugin-svelte (the plugin calls it for every `.svelte` file and `.svelte.ts` module it
 * compiles, node_modules libraries included). It sets `runes: true` by the same rule as `runesOption`, except that an app that gives `compilerOptions.runes` itself keeps its
 * choice for its own files, and the options the app's own `dynamicCompileOptions` returns are applied over this one's.
 *
 * The web target gets the default too, because the same `.svelte` file (a component under `src/lib` that a native and a web page both import) is compiled by Vite for the browser and
 * by Metro for the device. Two modes would make it mean two things: a variable the markup mutates would be reactive state in the browser and a plain variable on the device.
 */
export function webDynamicCompileOptions<Data extends DynamicCompileData = DynamicCompileData>(app?: DynamicCompileOptions<Data>, enabled = true): DynamicCompileOptions<Data> {
  return async (data) => {
    const own = isLibrarySource(data.filename) || (data.compileOptions.runes === undefined && runesOption(data.filename, enabled) === true);
    const theirs = await app?.(data);
    return own ? { runes: true, ...theirs } : theirs;
  };
}

/**
 * The options an app gave SvelteKit's Vite plugin (`kit` of `expoSvelte()`), with `webDynamicCompileOptions` as their `dynamicCompileOptions`. The app's own callback keeps whatever
 * data type its version of vite-plugin-svelte declares (`(data: never) => unknown` accepts any function), and so does the one that wraps it.
 */
export function withWebRunes<Kit extends { dynamicCompileOptions?: (data: never) => unknown }>(
  kit: Kit | undefined,
  enabled = true,
): Kit & { dynamicCompileOptions: NonNullable<Kit["dynamicCompileOptions"]> } {
  const app = kit?.dynamicCompileOptions as DynamicCompileOptions | undefined;
  return { ...(kit as Kit), dynamicCompileOptions: webDynamicCompileOptions(app, enabled) as NonNullable<Kit["dynamicCompileOptions"]> };
}

/**
 * The options an app gave SvelteKit's Vite plugin (`kit` of `expoSvelte()`) with async mode added to the compiler options when the app asked for it (`expoSvelte({ async: true })`).
 * What the app's own `kit.compilerOptions.experimental` says is kept, so `async: false` there still wins, and a web app that sets `experimental.async` itself needs no option.
 */
export function withWebAsync<Kit extends { compilerOptions?: { experimental?: object } }>(kit: Kit | undefined, enabled: boolean | undefined): Kit | undefined {
  if (!enabled) return kit;
  return { ...kit, compilerOptions: { ...kit?.compilerOptions, experimental: { async: true, ...kit?.compilerOptions?.experimental } } } as Kit;
}

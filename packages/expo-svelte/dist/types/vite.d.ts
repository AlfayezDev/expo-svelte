/// <reference path="./kit/modules.d.ts" />
import type { PluginOption, ResolvedConfig } from "vite";
import type { sveltekit } from "@sveltejs/kit/vite";
/**
 * Upgrades an absolute resolved file path (`foo.ts`, `foo.svelte.ts`, `foo.svelte`, `foo.js`) to its `.web.*`
 * sibling when one exists on disk (e.g. `src/index.ts` -> `src/index.web.ts`, `src/components/List.svelte` -> `src/components/List.web.svelte`).
 * Guards against self-loops when `importer` is itself the `.web.*` sibling.
 */
export declare function upgradeToWebVariant(rawPath: string, importer: string | undefined, dirCache?: Map<string, Set<string> | null>): string | undefined;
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
/**
 * Lets unpatched `@sveltejs/kit` ignore `+mobile.svelte`, `+layout.mobile.svelte`, and `+error.mobile.svelte`
 * inside `src/routes/` during both `svelte-kit sync` and `vite dev`/`build`.
 *
 * Fast path: returns untouched unless the directory actually contains a mobile `+` route file; only then
 * checks the call stack for SvelteKit's `create_manifest_data` so `expo-svelte` and user code still see all files.
 */
export declare function installKitMobileRouteFilter(): void;
/** Skips SvelteKit's `sveltekit:warnings` preprocessor on `*.mobile.svelte` files without patching `@sveltejs/kit`. */
export declare function patchSvelteKitWarningPreprocessor(plugins: ResolvedConfig["plugins"]): void;
/**
 * Vite plugin for `expo-svelte`.
 *
 * Runs as a peer plugin alongside `tailwindcss()` and `sveltekit()` (`plugins: [tailwindcss(), sveltekit(), expoSvelte()]`)
 * with no `mode === "native"` branching or `metro.config.*`, and supports `expoSvelte({ kit })` and
 * `expoSvelte({ target: "native", platform })`.
 */
export declare function expoSvelte(options?: ExpoSvelteViteOptions): PluginOption;

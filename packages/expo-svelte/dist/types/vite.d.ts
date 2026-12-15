/// <reference path="./kit/modules.d.ts" />
import type { PluginOption, ResolvedConfig } from "vite";
import type { sveltekit } from "@sveltejs/kit/vite";
export type ExpoSvelteViteOptions = {
    target?: "web" | "native";
    platform?: "android" | "ios";
    /** App CSS entry file for Tailwind 4 native classes (relative to project root). */
    css?: string;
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
    /** Redirect React Native `I18nManager` / `Modal` to an installed live-direction shim package (`"auto"` by default, `false` to disable). */
    liveDirection?: boolean | "auto";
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
export declare function expoSvelte(options?: ExpoSvelteViteOptions): PluginOption;

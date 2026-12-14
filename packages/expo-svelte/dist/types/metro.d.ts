import type { MetroConfig as ConfigT } from "expo/metro-config";
import { INITIALIZE_CORE, LEAN_IMPORTS, LITE_ORIGINS, NODE_CRYPTO, QUICK_CRYPTO, RENDERER_STUBS, isInPackage, isLiteOrigin, libraryStubSource, stubCoreSource, stubSource } from "./native-resolution.js";
export { INITIALIZE_CORE, LEAN_IMPORTS, LITE_ORIGINS, NODE_CRYPTO, QUICK_CRYPTO, RENDERER_STUBS, isInPackage, isLiteOrigin, libraryStubSource, stubCoreSource, stubSource, };
export type ExpoSvelteMetroOptions = {
    /**
     * Packages this app does not link (the same list the Expo plugin's `autolinkingExclude` gets). Metro resolves each of them, and
     * every subpath of it, to a stub module that throws `<package> is not in this app (APP_VARIANT=…)` when it is used, so a
     * `require` of one in the JavaScript (the native module smoke test's) puts a few lines in the bundle and not the package.
     */
    stubbedPackages?: readonly string[];
    /**
     * Source files (absolute paths, with or without the extension) this app does not carry, resolved to a stub the same way: the
     * smoke test's checks, which only the smoke app needs. A relative import of one is stubbed before it is resolved, any other import
     * (`#lib/…`, a package export) once it has resolved to the file.
     */
    stubbedFiles?: readonly string[];
    /**
     * Directories (absolute paths) this app does not carry: every import that resolves to a file inside one gets the directory's stub
     * (one per directory, whatever the file), so the module graph of an app without its development lab holds a line of stub where code
     * outside the lab still names a lab module, and not the module and everything it imports. The route table leaves the lab's routes
     * out at the source (`routeFiles`); this is the backstop for what is still imported.
     */
    stubbedDirectories?: readonly string[];
    /**
     * The optional libraries this app turns on (`libraries` of the plugin options, `libraries.ts`), when Metro should not read them from the app's config: the names of the packages in
     * `vendor/`. The others resolve to a stub that throws how to turn them on (`libraries: { "<name>": true }`), so a `require` of one in the app's JavaScript puts a few lines in the
     * bundle and not the library. Default: read from the config as Expo reads it; a config that cannot be read (or whose `libraries` the prebuild would refuse) keeps every library.
     */
    libraries?: readonly string[];
    /** The variant this Metro bundles (`APP_VARIANT`, `app` for none): named in the stubs' message, and the one whose route table `./routes` is. Default `variantName()`. */
    variant?: string;
    /**
     * Whether Metro writes the app's route table for `variant` (`.expo-svelte/routes.<variant>.ts`) when the config loads, before its file map
     * is built, and in development (`NODE_ENV=development`, `expo start`) again whenever a file under `src/routes` changes. On when the project
     * has a `src/routes` directory. There is one table per variant and no table they share: `./routes`, imported by the generated entry, and
     * `expo-svelte/routes` (the table's `variant`, `lab` and `tree`, which the app reads) resolve to the table of this Metro's variant,
     * so a sync for another variant never changes what this one serves, a running server's warm graph included. The entry is written
     * only when missing or when the environment names a `EXPO_SVELTE_ROOT`; `expo-svelte sync` is what rewrites it.
     */
    syncRoutes?: boolean;
    /**
     * Whether the transformer compiles the app's components in runes mode (`<svelte:options runes={false} />` in a file still opts that file out). Default `true`: legacy mode turns a top-level
     * variable that the markup mutates into reactive state even when it is a `const`, and a worklet that captures one crashes the screen on the device. `false` is for an app that is migrating
     * legacy components: the library then forces nothing and Svelte infers the mode of each file. A Svelte library below `node_modules` always keeps Svelte's own default (runes inferred per
     * file), so a legacy third-party component keeps working; the library's own components are always runes. The setting reaches Metro's workers through the environment
     * (`EXPO_SVELTE_RUNES`, set when this config loads).
     */
    runes?: boolean;
    /**
     * Experimental. Whether Svelte's async mode is on: every Svelte file the transformer compiles (the app's, the library's own and a library's below `node_modules`) gets `experimental.async`,
     * which allows `await` in `$derived`, in the markup and at the top of a component, and is what `router.prepare` needs. Default `false`. Svelte's async mode is one switch for the whole app
     * (the first module that imports its flag turns it on for all), so the option is all or none, and a precompiled Svelte package built with `experimental.async` turns it on by itself.
     * With it on, `tick()` waits for the next frame or a timer instead of a microtask, and the components of different blocks (`{#if}`, `{#each}`, `{#key}`) that change in one update run
     * their `$effect.pre` and their teardown in another order. Like `runes` it reaches Metro's workers through the environment (`EXPO_SVELTE_ASYNC`), and it is part of the transformer's cache key.
     */
    async?: boolean;
    /**
     * `class` on components: the app's CSS file (Tailwind 4: `@import "tailwindcss";` and the app's own classes), relative to the project, for example
     * `"src/global.css"`. Tailwind (`tailwindcss`, which the app installs) compiles it for the classes the files under `src/` use, and the result is
     * written as the class table (`.expo-svelte/classes.<variant>.ts`, which `expo-svelte/classes-table` resolves to) when the config loads
     * and, in development (`NODE_ENV=development`, `expo start`), again whenever a source or the CSS changes. Without it the table is empty and `class`
     * has no effect. The app does not import the CSS file (docs: styling#classes).
     */
    css?: string;
};
export declare function closeWatchers(): void;
export declare function libraryChanged(projectRoot: string, library?: string): boolean;
/**
 * The platforms `capabilities.push` names in the app's config (`appPluginOptions`). `undefined` when the options are not known or its push settings are malformed (the prebuild refuses
 * those): then the client is bundled, and the native module's `enabled` decides on the device.
 */
export declare function pushPlatforms(projectRoot: string): {
    android: boolean;
    ios: boolean;
} | undefined;
export declare function withExpoSvelte(config: ConfigT, options?: ExpoSvelteMetroOptions): ConfigT;

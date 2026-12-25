/** The builds and the development server of `vite-native`, set up for a Svelte app. */
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import type { NativePlatform } from "@alfayez-dev/vite-native/adapter";
import type * as Bundler from "@alfayez-dev/vite-native/bundler";
import type * as Server from "@alfayez-dev/vite-native/server";
import { svelteAdapter } from "./adapter.ts";
import { loadUserConfig, mergeUserViteConfig, resolveSvelteOptions, type SvelteNativeOptions } from "./options.ts";

export type NativeBuildOptions = SvelteNativeOptions &
  Pick<
    Bundler.NativeBuildOptions,
    "dev" | "outDir" | "bundleOutput" | "sourcemapOutput" | "assetsDest" | "assetCatalogDest" | "bytecode" | "minify" | "keepJs" | "report"
  > & { platform: NativePlatform };

export type NativeDevServerOptions = SvelteNativeOptions &
  Pick<Server.NativeDevServerOptions, "port" | "host" | "platforms" | "onDeviceLog" | "devMiddleware">;

async function setUp(input: SvelteNativeOptions, command: "serve" | "build") {
  const root = resolve(input.root ?? process.cwd());
  const user = input.loadViteConfig === false ? { alias: {}, define: {}, nativePlugins: [] } : await loadUserConfig(root, command);
  const options = resolveSvelteOptions({ ...mergeUserViteConfig(input, user), root });
  const plugins: Plugin[] = [...new Set([...user.nativePlugins, ...(input.plugins ?? [])])];
  return {
    root,
    entryFile: input.entryFile,
    env: input.env,
    resetCache: input.resetCache,
    cacheDir: input.cacheDir ?? join(root, ".expo-svelte/cache"),
    stubbedPackages: options.stubbedPackages,
    stubbedFiles: options.stubbedFiles,
    stubbedDirectories: options.stubbedDirectories,
    resolve: { mainFields: ["react-native", "browser", "module", "main"] },
    adapter: svelteAdapter(options),
    // The app's other plugins are SvelteKit's and Tailwind's, for the web.
    loadViteConfig: { alias: user.alias, define: user.define, plugins },
  };
}

export async function buildNativeBundle(input: NativeBuildOptions): Promise<Bundler.NativeBuildResult> {
  const shared = await setUp(input, input.dev ? "serve" : "build");
  const { platform, dev, bundleOutput, sourcemapOutput, assetsDest, assetCatalogDest, bytecode, minify, keepJs, report } = input;
  const { buildNativeBundle: build } = await import("@alfayez-dev/vite-native/bundler");
  return build({
    ...shared,
    outDir: input.outDir ?? join(shared.root, ".expo-svelte/dist", platform),
    ...{ platform, dev, bundleOutput, sourcemapOutput, assetsDest, assetCatalogDest, bytecode, minify, keepJs, report },
  });
}

export async function startNativeDevServer(input: NativeDevServerOptions = {}): Promise<Server.NativeDevServerHandle> {
  const shared = await setUp(input, "serve");
  const { port, host, platforms, onDeviceLog, devMiddleware } = input;
  const { startNativeDevServer: start } = await import("@alfayez-dev/vite-native/server");
  return start({ ...shared, port, host: host ?? true, platforms, onDeviceLog, devMiddleware });
}

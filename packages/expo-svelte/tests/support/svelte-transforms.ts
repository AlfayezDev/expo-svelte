import { join } from "node:path";
import type { Plugin } from "vite";
import type { ResolvedNativeOptions } from "@alfayez-dev/vite-native/adapter";
import { resolveSvelteOptions, type SvelteNativeOptions } from "../../src/vite-native/options.ts";
import { createSvelteTransformPlugins } from "../../src/vite-native/transform.ts";

/** The transforms `expo-svelte` adds to a release build of `vite-native`, without a cache. */
export function svelteTransforms(root: string, options: SvelteNativeOptions = {}): Plugin[] {
  const native = { root, dev: false, cacheDir: join(root, ".expo-svelte/cache"), resetCache: true, treeShakeReactNativeImports: true };
  return createSvelteTransformPlugins(resolveSvelteOptions({ ...options, root }), native as unknown as ResolvedNativeOptions);
}

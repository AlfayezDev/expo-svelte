/** Compiles Svelte apps with `vite-native`, the bundler and development server. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NativeFrameworkAdapter } from "@alfayez-dev/vite-native/adapter";
import { buildClasses } from "../css/build.ts";
import { sourceFile } from "../package-root.ts";
import type { ResolvedSvelteOptions } from "./options.ts";
import {
  createSvelteResolver,
  SVELTE_EXTENSIONS,
  VIRTUAL_CLASSES,
  VIRTUAL_ENV_PUBLIC,
  VIRTUAL_EXPO_CRYPTO,
  VIRTUAL_HOOKS,
  VIRTUAL_ROUTES,
} from "./resolve.ts";
import { createSvelteTransformPlugins, svelteCompilerFingerprint } from "./transform.ts";
import {
  expoCryptoShimSource,
  generateVirtualEntry,
  generateVirtualHooks,
  generateVirtualPublicEnv,
  generateVirtualRoutes,
} from "./virtual.ts";

export function svelteAdapter(options: ResolvedSvelteOptions): NativeFrameworkAdapter {
  const js = (code: string) => ({ code, map: null, moduleType: "js" as const });

  return {
    ...createSvelteResolver(options),
    name: "expo-svelte",
    trustsSideEffects: true,
    cacheKey: JSON.stringify([svelteCompilerFingerprint(), options]),
    extensions: () => SVELTE_EXTENSIONS,
    virtualEntry: (native) =>
      native.entryFile
        ? `import ${JSON.stringify(resolve(native.root, native.entryFile))};\n`
        : generateVirtualEntry(options, native.dev),
    hmrClientPath: (native) => (native.dev ? sourceFile("runtime/vite-hmr-client.ts") : undefined),
    stubMessage: (name) => `${name} is not in this app (APP_VARIANT=${options.variant})`,

    async load(id, native) {
      if (id === VIRTUAL_ROUTES) return js(generateVirtualRoutes(options));
      if (id === VIRTUAL_HOOKS) return js(generateVirtualHooks(options));
      if (id === VIRTUAL_ENV_PUBLIC) return js(generateVirtualPublicEnv(native.publicEnv));
      if (id === VIRTUAL_EXPO_CRYPTO) return js(expoCryptoShimSource());
      if (id === VIRTUAL_CLASSES && options.css) {
        const { file } = await buildClasses({
          root: options.root,
          css: options.css,
          variant: options.variant,
          includeUnsupported: native.dev,
          continuousCorners: options.continuousCorners,
        });
        return { code: readFileSync(file, "utf8"), map: null, moduleType: "ts" };
      }
      return null;
    },

    transformPlugins: (native) => createSvelteTransformPlugins(options, native),

    onFileEvent(_event, file, _native, { hasModule, invalidate }) {
      const path = file.replaceAll("\\", "/");
      const refresh = (id: string) => { if (hasModule(id)) invalidate(id); };
      if (path.includes("/src/routes/")) refresh(VIRTUAL_ROUTES);
      if (/\/src\/hooks\.mobile\.[jt]s$/.test(path)) refresh(VIRTUAL_HOOKS);
      const mayUseClasses = /\.(?:svelte|ts)$/.test(path) && existsSync(file) && /\bclass\b/.test(readFileSync(file, "utf8"));
      if (path.endsWith(".css") || mayUseClasses) refresh(VIRTUAL_CLASSES);
    },
  };
}

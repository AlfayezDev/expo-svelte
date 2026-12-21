import { appearanceStub, load as bundle, src } from "./bundle.ts";
import { type FakeNode, directHost, flatten, settle } from "./direct-host.ts";

/**
 * For the tests of an app started the way the platform starts one: `createFabricApp` registers the app with the app
 * registry (`RN$AppRegistry`), the Direct Engine runtime mounts the surface, and a hot update, recreation, or restore
 * runs it again.
 */
export type AppModule = Pick<typeof import("../../src/runtime/app.ts"), "createFabricApp" | "remountSurfaces" | "showError"> &
  Pick<typeof import("../../src/app-hooks.ts"), "registerHooks" | "retryInit"> &
  Pick<typeof import("./tree-app.ts"), "appTree" | "collidingFiles"> & { tick: () => Promise<void>; Fixture: never };

export type Runnable = (parameters: { rootTag: number; initialProps?: Record<string, unknown> }) => void;

const stubs: Record<string, string> = {
  "react-native/Libraries/Utilities/Platform": "export default { OS: 'android', Version: 34 };",
  "react-native/Libraries/Utilities/Appearance": appearanceStub,
  "react-native/Libraries/Utilities/PixelRatio": "export default { get: () => 2, getFontScale: () => 1, roundToNearestPixel: (value) => Math.round(value * 2) / 2 };",
  "react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }), addEventListener: () => ({ remove() {} }) };",
  "react-native/Libraries/Utilities/BackHandler": "export default { addEventListener: () => ({ remove() {} }) };",
  "react-native/Libraries/Linking/Linking": "export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(globalThis.__initialURL ?? null) };",
  "react-native/Libraries/Image/resolveAssetSource": "export default () => null;",
  "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = (name) => { const mods = globalThis.__nativeModules ?? {}; if (name === 'SvelteEngine' && 'SvelteNavigation' in mods && !('SvelteEngine' in mods)) return null; if ((name === 'SvelteEngine' || name === 'SvelteDirect') && globalThis.__svelteDirectTestEngine) return globalThis.__svelteDirectTestEngine; if (name in mods) return mods[name]; return null; };",
};

export function appSurface() {
  const runnables: Record<string, Runnable> = {};
  const registry = { registerRunnable(key: string, run: Runnable) { runnables[key] = run; return key; } };
  const host = directHost({ globals: { __DEV__: true, RN$AppRegistry: registry } });

  /** The fixture (an absolute path) bundled with the app's entry points, as a module of its own: its hot-update state (`__expoSvelteHmrState`) is new. */
  const load = (fixture: string): Promise<AppModule> => {
    delete (globalThis as { __expoSvelteHmrState?: unknown }).__expoSvelteHmrState;
    return bundle<AppModule>({
      entry: `import Fixture from ${JSON.stringify(fixture)};
        import { createFabricApp, remountSurfaces, showError } from ${JSON.stringify(src("runtime/app.ts"))};
        import { appTree, collidingFiles } from ${JSON.stringify(`${import.meta.dirname}/tree-app.ts`)};
        import { tick } from 'svelte';
        import { registerHooks, retryInit } from ${JSON.stringify(src("app-hooks.ts"))};
        export { createFabricApp, remountSurfaces, showError, tick, Fixture, appTree, collidingFiles, registerHooks, retryInit };`,
      stubs,
      converters: false,
    });
  };

  const find = (nodes: FakeNode[], name: string): FakeNode[] => flatten(nodes).filter((node) => node.name === name);
  /** The strings drawn on a surface. */
  const texts = (root: number) => find(host.roots[root] ?? [], "RCTRawText").map((node) => String(node.props.text));
  /** Forgets what the surfaces and the commits were: a test that loads a second app starts counting again. */
  const forget = () => { host.roots = {}; host.commits.length = 0; };
  /** The host stops the surface of a root tag (a recreated Activity does, and a closed screen). */
  const stopSurface = (rootTag: number) => (globalThis as { __svelteFabricStop?: (rootTag: number) => void }).__svelteFabricStop?.(rootTag);
  return { host, runnables, commits: host.commits, load, find, texts, forget, settle, stopSurface };
}

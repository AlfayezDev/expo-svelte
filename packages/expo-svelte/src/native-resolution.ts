/**
 * Native module resolution policy for `vite-native/resolve.ts`: redirects, stubs, vendored rewrites,
 * renderer shims, and server-only guards kept in one pure module.
 */
import { existsSync, realpathSync } from "node:fs";
import { extname, join } from "node:path";
import { sourceFile } from "./package-root.ts";
import { vendoredFileAs, vendoredImport, vendoredRoot } from "./vendored.ts";

export type NativePlatform = "ios" | "android";

/**
 * Packages whose `react-native` import gets the lite shim (`fabric/react-native-lite.ts`): they only read
 * non-visual APIs (`TurboModuleRegistry`, `Platform`, ...) and never need React Native's full index.
 */
export const LITE_ORIGINS =
  /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:hermes-intl|expo|expo-modules-core|expo-file-system|react-native-reanimated|react-native-worklets|react-native-is-edge-to-edge|expo-secure-store|expo-image-picker|expo-localization|expo-crypto|expo-constants|expo-font|expo-asset|expo-splash-screen|expo-status-bar|expo-system-ui|expo-keep-awake|expo-application|react-native-nitro-modules|react-native-mmkv|react-native-quick-crypto|react-native-quick-base64|react-native-svg)[\\/]/;

/** Specifiers for Node's `crypto` redirected onto vendored `react-native-quick-crypto`. */
export const NODE_CRYPTO: ReadonlySet<string> = new Set(["crypto", "node:crypto"]);
export const QUICK_CRYPTO = "react-native-quick-crypto";

const NODE_MODULES_SEGMENT = "/node_modules/";

/**
 * A vendored package reached through `node_modules` instead of `vendor/`, e.g. via a dependency's `"react-native"` browser-field alias
 * (`@craftzdog/react-native-buffer` mapping `"base64-js"` to `"react-native-quick-base64"`).
 */
export function vendoredFromNodeModules(filePath: string): ReturnType<typeof vendoredImport> {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf(NODE_MODULES_SEGMENT);
  if (idx === -1) return undefined;
  return vendoredImport(normalized.slice(idx + NODE_MODULES_SEGMENT.length));
}

/** Whether a file is one `react-native` is shimmed for (`LITE_ORIGINS`), including vendored packages. */
export function isLiteOrigin(path: string): boolean {
  if (LITE_ORIGINS.test(path)) return true;
  const vendored = vendoredFileAs(path);
  return vendored !== undefined && LITE_ORIGINS.test(`/node_modules/${vendored}`);
}

export const INITIALIZE_CORE = /react-native[\\/]Libraries[\\/]Core[\\/]InitializeCore\.js$/;

/**
 * React Native modules that reach the React renderer (118 KB + React + public-instance classes), keyed by file suffix.
 */
export const RENDERER_STUBS: Record<string, string> = {
  "react-native/Libraries/ReactNative/RendererProxy.js": "./fabric/renderer-stub.ts",
  "react-native/Libraries/Renderer/shims/ReactFabric.js": "./fabric/react-fabric-stub.ts",
  "react-native/Libraries/Renderer/shims/createReactNativeComponentClass.js": "./fabric/component-class-stub.ts",
  "react-native/Libraries/ReactNative/AppRegistry.js": "./runtime/app-registry.ts",
  "react-native/Libraries/ReactNative/AppRegistryImpl.js": "./runtime/app-registry.ts",
  "react-native/Libraries/Image/NativeImageLoaderAndroid.js": "./fabric/image-loader-stub.ts",
  "react-native/src/private/specs_DEPRECATED/modules/NativeImageLoaderAndroid.js": "./fabric/image-loader-stub.ts",
};

/**
 * Library files that import the whole `react-native` barrel for one helper, rewritten to lean deep-path helpers.
 */
export const LEAN_IMPORTS: Record<string, string> = {
  "expo-video/build/resolveAssetSource.js": "./fabric/expo-video-asset-source.ts",
};

/** Whether [moduleName] is [name] or a path inside it. */
export const isInPackage = (moduleName: string, name: string): boolean => moduleName === name || moduleName.startsWith(`${name}/`);

/** Whether [moduleName] is a SvelteKit server-only virtual specifier forbidden in native bundles. */
export function isServerOnlySpecifier(moduleName: string): boolean {
  return (moduleName.startsWith("$env/") && moduleName.includes("private")) || moduleName === "$app/server" || moduleName === "$app/env/private";
}

/** Whether a resolved absolute file path is a SvelteKit server-only module forbidden in native bundles. */
export function isServerOnlyFile(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  return /\.server\.[cm]?[jt]s$/.test(normalized) || normalized.includes("/src/lib/server/");
}

/** A path with symlinks and true on-disk filename case resolved (critical on case-insensitive macOS APFS / Windows NTFS). */
export const realOr = (path: string): string => {
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(path) : realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * Platform-first file extension order for React Native + Svelte native resolution.
 * Keeps `.ts`/`.tsx`/`.js`/`.jsx` ahead of `.svelte` (matching Metro & SvelteKit) so extensionless
 * `./text` imports resolve to `text.ts` rather than hijacking a sibling `Text.svelte` on case-insensitive macOS APFS.
 */
export function platformExtensions(platform: NativePlatform): readonly string[] {
  return [
    `.${platform}.ts`,
    `.${platform}.tsx`,
    `.${platform}.mts`,
    `.${platform}.js`,
    `.${platform}.jsx`,
    `.${platform}.mjs`,
    `.${platform}.cjs`,
    `.${platform}.svelte.ts`,
    `.${platform}.svelte.js`,
    `.${platform}.svelte`,
    ".native.ts",
    ".native.tsx",
    ".native.mts",
    ".native.js",
    ".native.jsx",
    ".native.mjs",
    ".native.cjs",
    ".native.svelte.ts",
    ".native.svelte.js",
    ".native.svelte",
    ".ts",
    ".tsx",
    ".mts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".svelte.ts",
    ".svelte.js",
    ".svelte",
    ".json",
  ];
}

/**
 * Self-contained ESM stub module used by Vite virtual stubs: throws `<name> is not in this app (APP_VARIANT=…)`
 * on any property access (other than `__esModule`/`default`/symbols), call, or construction.
 */
export function esmStubSource(name: string, variant: string, message?: string): string {
  const errorText = message || `${name} is not in this app (APP_VARIANT=${variant})`;
  return `// Virtual stub generated by expo-svelte: ${name} is not linked in this app.
const fail = () => { throw new Error(${JSON.stringify(errorText)}); };
const stub = new Proxy(function () {}.bind(null), {
  get: (_target, key) => (key === "__esModule" ? true : key === "default" ? stub : typeof key === "symbol" ? undefined : fail()),
  apply: fail,
  construct: fail,
  has: () => false,
  ownKeys: () => [],
  getOwnPropertyDescriptor: () => undefined,
});
export default stub;
`;
}

/** Post-resolution rewrite for renderer stubs, lean imports, and InitializeCore -> init.ts. */
export function rewriteResolvedFile(filePath: string): string | undefined {
  const normalized = filePath.replaceAll("\\", "/");
  const stub = Object.entries(RENDERER_STUBS).find(([suffix]) => normalized.endsWith(suffix))
    ?? Object.entries(LEAN_IMPORTS).find(([suffix]) => normalized.endsWith(suffix));
  if (stub) return sourceFile(stub[1]);
  if (INITIALIZE_CORE.test(normalized)) return sourceFile("init.ts");
  return undefined;
}

const COMPOUND_SVELTE_EXT_RE = /\.svelte\.[cm]?[jt]s$/;

/** Splits a file path into `{ stem, ext }`, keeping Svelte 5 compound rune-module extensions (`.svelte.ts`, `.svelte.js`) intact so `foo.svelte.ts` upgrades to `foo.native.svelte.ts`. */
export function splitCompoundExt(filePath: string): { stem: string; ext: string } {
  const match = COMPOUND_SVELTE_EXT_RE.exec(filePath);
  if (match) return { stem: filePath.slice(0, match.index), ext: match[0] };
  const ext = extname(filePath);
  return { stem: ext ? filePath.slice(0, -ext.length) : filePath, ext };
}

/** Checks whether a resolved node_modules file belongs to a vendored package and returns its vendor path (or root when entry differs). */
export function redirectVendoredNodeModule(filePath: string): {
  name: string;
  exactFile?: string;
  rootDir: string;
} | undefined {
  const redirected = vendoredFromNodeModules(filePath);
  if (redirected === undefined) return undefined;
  const rootDir = vendoredRoot(redirected.vendored.name);
  const candidate = join(rootDir, redirected.subpath);
  return {
    name: redirected.vendored.name,
    exactFile: existsSync(candidate) ? candidate : undefined,
    rootDir,
  };
}

/**
 * Graceful `NativeImageLoaderAndroid` wrapper for headless Android builds (`expo-svelte` drops Fresco's
 * `ImageLoader` TurboModule in `ExpoSvelteHeadlessMainPackage`).
 *
 * Third-party libraries such as `@shopify/react-native-skia` import `Image` from `"react-native"` solely for
 * `Image.resolveAssetSource`, which otherwise eagerly triggers `TurboModuleRegistry.getEnforcing("ImageLoader")`
 * at boot. Uses `TurboModuleRegistry.get("ImageLoader")` lazily instead so boot never crashes when Fresco is absent.
 */
import * as TurboModuleRegistry from "react-native/Libraries/TurboModule/TurboModuleRegistry";

export type ImageSize = { width: number; height: number };

type NativeImageLoaderSpec = {
  abortRequest(requestId: number): void;
  getConstants(): Record<string, never>;
  getSize(uri: string): Promise<ImageSize>;
  getSizeWithHeaders(uri: string, headers: Record<string, string>): Promise<ImageSize>;
  prefetchImage(uri: string, requestId: number): Promise<boolean>;
  queryCache(uris: string[]): Promise<Record<string, "disk" | "memory">>;
};

let resolved: NativeImageLoaderSpec | null | undefined;
function nativeLoader(): NativeImageLoaderSpec | null {
  if (resolved === undefined) {
    resolved = TurboModuleRegistry.get("ImageLoader") as NativeImageLoaderSpec | null;
  }
  return resolved;
}

const imageLoader: NativeImageLoaderSpec = {
  abortRequest(requestId) {
    nativeLoader()?.abortRequest(requestId);
  },
  getConstants() {
    return nativeLoader()?.getConstants() ?? {};
  },
  getSize(uri) {
    const mod = nativeLoader();
    if (mod) return mod.getSize(uri);
    return Promise.reject(new Error("ImageLoader is disabled in headless expo-svelte Android builds"));
  },
  getSizeWithHeaders(uri, headers) {
    const mod = nativeLoader();
    if (mod) return mod.getSizeWithHeaders(uri, headers);
    return Promise.reject(new Error("ImageLoader is disabled in headless expo-svelte Android builds"));
  },
  prefetchImage(uri, requestId) {
    const mod = nativeLoader();
    if (mod) return mod.prefetchImage(uri, requestId);
    return Promise.resolve(false);
  },
  queryCache(uris) {
    const mod = nativeLoader();
    if (mod) return mod.queryCache(uris);
    return Promise.resolve({});
  },
};

export default imageLoader;

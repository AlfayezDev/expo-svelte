/**
 * Bridge API for companion packages (`@expo-svelte/foreign`) that plug optional third-party
 * Fabric / SVG / React adapters into `expo-svelte`'s Direct Engine runtime.
 *
 * Core `expo-svelte` never imports `@expo-svelte/foreign`; companion packages import from
 * `expo-svelte/bridge` and register their adapter factory on startup.
 */
export { flush, flushHostNode, hostHandleFor, registerForeignSlotAdapterFactory, type HostHandle, } from "./runtime/host.js";
export type { ForeignMeasureResult, ForeignSlotAdapter, ForeignSlotBinding, ForeignSlotFrame, } from "./direct/slot-adapter.js";
export { createNativeProps, mergeHostProps, peekMergedHostProps } from "./native-props.js";
export { classStyle, mergeClass, type ClassProps } from "./classes.js";
export { parseStyleStrings } from "./html-style.js";
export declare const Platform: {
    readonly OS: "android" | "ios" | "web" | (string & {});
    readonly Version: number | string;
    select?<T>(spec: Partial<Record<"android" | "ios" | "web" | "default", T>>): T | undefined;
};
export declare const resolveAssetSource: (source: unknown) => {
    uri?: string;
    width?: number;
    height?: number;
    scale?: number;
} | null;
export { requireOptionalNativeModule } from "./runtime/deps-expo.js";
export { wantsAnimation } from "./runtime/animation-keys.js";
export { parseColorArgb, parseColorRgba } from "./runtime/color-parse.js";
export { flattenStyle } from "./runtime/flatten-style.js";
export { nativeModule, turboModule } from "./native-modules.js";
export { registerRasterIconSvgFallback, type RasterIconSvgFallback } from "./components/RasterIcon.svelte";
export { clearImageDiskCache, clearImageMemoryCache, prefetchImage, type NativeImagePrefetchCachePolicy, type NativeImagePrefetchOptions, type NativeImageSource, } from "./image-cache.js";
export type { BlurTint } from "./runtime/blur.js";

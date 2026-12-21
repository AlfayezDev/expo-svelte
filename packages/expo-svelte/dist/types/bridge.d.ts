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
export { mergeClass, type ClassProps } from "./classes.js";
export { parseStyleStrings } from "./html-style.js";
export { Platform, resolveAssetSource } from "./runtime/deps-rn.js";
export { requireOptionalNativeModule } from "./runtime/deps-expo.js";
export { wantsAnimation } from "./runtime/animation-keys.js";
export { parseColorArgb } from "./runtime/color-parse.js";
export { flattenStyle } from "./runtime/flatten-style.js";
export { nativeModule, turboModule } from "./native-modules.js";
export { registerRasterIconSvgFallback, type RasterIconSvgFallback } from "./components/RasterIcon.svelte";
export { clearImageDiskCache, clearImageMemoryCache, prefetchImage } from "./image-cache.js";
export type { BlurTint } from "./runtime/blur.js";

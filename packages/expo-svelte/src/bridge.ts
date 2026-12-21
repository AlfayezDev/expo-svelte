/**
 * Bridge API for companion packages (`@expo-svelte/foreign`) that plug optional third-party
 * Fabric / SVG / React adapters into `expo-svelte`'s Direct Engine runtime.
 *
 * Core `expo-svelte` never imports `@expo-svelte/foreign`; companion packages import from
 * `expo-svelte/bridge` and register their adapter factory on startup.
 */
export {
  flush,
  flushHostNode,
  hostHandleFor,
  registerForeignSlotAdapterFactory,
  type HostHandle,
} from "./runtime/host.ts";
export type {
  ForeignMeasureResult,
  ForeignSlotAdapter,
  ForeignSlotBinding,
  ForeignSlotFrame,
} from "./direct/slot-adapter.ts";
export { createNativeProps, mergeHostProps, peekMergedHostProps } from "./native-props.ts";
export { classStyle, mergeClass, type ClassProps } from "./classes.ts";
export { parseStyleStrings } from "./html-style.ts";
import { Platform as _Platform, resolveAssetSource as _resolveAssetSource } from "./runtime/deps-rn.ts";

export const Platform: {
  readonly OS: "android" | "ios" | "web" | (string & {});
  readonly Version: number | string;
  select?<T>(spec: Partial<Record<"android" | "ios" | "web" | "default", T>>): T | undefined;
} = _Platform as never;

export const resolveAssetSource: (
  source: unknown,
) => { uri?: string; width?: number; height?: number; scale?: number } | null = _resolveAssetSource as never;

export { requireOptionalNativeModule } from "./runtime/deps-expo.ts";
export { wantsAnimation } from "./runtime/animation-keys.ts";
export { parseColorArgb, parseColorRgba } from "./runtime/color-parse.ts";
export { flattenStyle } from "./runtime/flatten-style.ts";
export { nativeModule, turboModule } from "./native-modules.ts";
export { registerRasterIconSvgFallback, type RasterIconSvgFallback } from "./components/RasterIcon.svelte";
export {
  clearImageDiskCache,
  clearImageMemoryCache,
  prefetchImage,
  type NativeImagePrefetchCachePolicy,
  type NativeImagePrefetchOptions,
  type NativeImageSource,
} from "./image-cache.ts";
export type { BlurTint } from "./runtime/blur.ts";

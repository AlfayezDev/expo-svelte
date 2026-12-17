<script lang="ts">
  import type {} from "../elements.d.ts";
  import { mergeClass, type ClassProps } from "../classes.ts";
  import { styleText } from "../html-style.ts";
  import { createNativeProps } from "../native-props.ts";
  import { resolveAssetSource } from "../fabric/deps-rn.ts";
  import { expoViewName } from "../fabric/foreign.ts";
  import { expoImageHandlers, expoImageProps, type ExpoImageProps } from "../fabric/foreign-image.ts";
  import { Platform } from "../fabric/deps-rn.ts";
  import type { ViewProps } from "react-native";

  type LoadEvent = { cacheType: "none" | "disk" | "memory"; source: { url: string; width: number; height: number; mediaType: string | null; isAnimated?: boolean } };
  /**
   * The native image view of `expo-image` (`ExpoImage`) as a Svelte component, with the props and events of that
   * package's `Image`: `source` as a URL, an `{ uri, headers, cacheKey }` object, a `require`d asset, a list of those or a
   * blurhash or thumbhash; `contentFit`, `contentPosition`, `transition`, `placeholder`, `tintColor`, `cachePolicy`,
   * `priority`, `recyclingKey`, `blurRadius`, `autoplay`, `allowDownscaling`, `decodeFormat`, `svgVariables` (the values of the SVG's CSS custom
   * properties; numbers are sent as text) and the iOS-only ones. The
   * deprecated React Native props (`resizeMode`, `fadeDuration`, `defaultSource`, `alt`) still map to the current ones.
   * Static cache helpers (`prefetchImage`, `clearImageDiskCache`, `clearImageMemoryCache`) are exported from `expo-svelte/foreign`.
   */
  let {
    onLoadStart, onLoad, onProgress, onError, onLoadEnd, onDisplay, ref, width, height, ...attributes
  }: Omit<ViewProps, "children"> & ExpoImageProps & {
    /** Receives the host handle (`tag`, `measure`, ...), or null on unmount. */
    ref?: (handle: unknown) => void;
    /** Optional HTML-style width/height attributes placed under `class` and `style`. */
    width?: number | string;
    height?: number | string;
    onLoadStart?: () => void;
    onLoad?: (event: LoadEvent) => void;
    onProgress?: (event: { loaded: number; total: number }) => void;
    onError?: (event: { error: string }) => void;
    /** After `onLoad` or `onError`. */
    onLoadEnd?: () => void;
    onDisplay?: () => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
  // The view's only view: `ViewManagerAdapter_ExpoImage`, with the colour props the module's config does not tell from plain ones.
  const component = expoViewName("ExpoImage", undefined, { colors: "tintColor" });
  const handlers = $derived(expoImageHandlers({ onLoadStart, onLoad, onProgress, onError, onLoadEnd, onDisplay }));
  const preparedAttributes = $derived.by(() => {
    const merged = mergeClass(attributes);
    const rawStyle = typeof merged.style === "string" ? styleText(merged.style) : merged.style;
    const baseDims = width !== undefined || height !== undefined
      ? { ...(width !== undefined ? { width } : null), ...(height !== undefined ? { height } : null) }
      : undefined;
    if (baseDims === undefined && rawStyle === merged.style) return merged;
    return { ...merged, style: baseDims ? (rawStyle ? [baseDims, rawStyle] : baseDims) : rawStyle };
  });
</script>
<native-foreign {component} nativeProps={resolveProps({
  ...expoImageProps(preparedAttributes, (asset) => resolveAssetSource(asset as never) as never, Platform.OS === "android" ? "android" : "ios"),
  ...handlers,
  ref,
})}></native-foreign>

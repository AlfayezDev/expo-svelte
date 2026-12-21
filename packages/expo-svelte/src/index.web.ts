// Web counterpart of `src/index.ts`: SSR-safe universal primitives with zero React Native imports.
export * from "./core.web.ts";
export { colorScheme, getColorSchemeOverride, onColorSchemeOverride, setColorScheme } from "./color-scheme.web.ts";
export {
  addDirectionListener, direction, getDirection, setDirection,
  type DirectionChangeEvent, type DirectionSubscription, type LayoutDirection,
} from "./direction.web.ts";
export {
  addLangListener, getLang, lang, matchesLang, resetLang, setLang,
  type LangChangeEvent, type LangSubscription,
} from "./lang.web.ts";
export {
  cssVar, cssVarShared, getCssVar, tokens,
  type ResolvedCssVar,
} from "./css/tokens.web.ts";
export { isReducedMotion, prefersReducedMotion, readReducedMotion } from "./reduced-motion.web.ts";
export { setWebNavigationAdapter, useRouter, type NavigateOptions, type PreparedNavigation, type WebLocation, type WebNavigationAdapter, type WebRouter } from "./router.web.svelte.ts";
export { windowSize } from "./window-size.web.ts";
export { hasActiveModalPortal } from "./portal.web.svelte.ts";
export {
  registerBackHandler, useBackHandler,
  type BackHandlerCallback, type BackHandlerOptions,
} from "./back-handler.web.ts";
export type ImageSourceResolver = (src: string) => unknown;
/** No-op on web: browsers resolve relative `<img>` URLs and same-origin cookies natively. */
export function setImageSourceResolver(resolver: ImageSourceResolver | null): void {
  void resolver;
}
export {
  clearImageDiskCache,
  clearImageMemoryCache,
  prefetchImage,
  type NativeImageCachePolicy,
  type NativeImageContentFit,
  type NativeImageDecodeFormat,
  type NativeImagePrefetchCachePolicy,
  type NativeImagePrefetchOptions,
  type NativeImageSource,
  type NativeImageSource as ImageSource,
} from "./image-cache.web.ts";

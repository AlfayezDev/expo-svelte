/**
 * Web counterpart of `expo-svelte/universal`: SSR-safe browser implementations with zero React Native imports.
 */
export { default as List } from "./components/List.web.svelte";
export { default as Portal } from "./components/Portal.web.svelte";
export { default as PortalHost } from "./components/PortalHost.web.svelte";
export { hasActiveModalPortal } from "./portal.web.svelte.ts";
export {
  registerBackHandler, useBackHandler,
  type BackHandlerCallback, type BackHandlerOptions,
} from "./back-handler.web.ts";
export { connectInsets, insets, type KeyboardState } from "./insets.web.svelte.ts";
export { windowSize } from "./window-size.web.ts";
export { colorScheme, setColorScheme } from "./color-scheme.web.ts";
export {
  addDirectionListener, direction, getDirection, setDirection,
  type DirectionChangeEvent, type DirectionSubscription, type LayoutDirection,
} from "./direction.web.ts";
export {
  addLangListener, getLang, lang, setLang,
  type LangChangeEvent, type LangSubscription,
} from "./lang.web.ts";
export {
  cssVar, getCssVar, tokens,
  type ResolvedCssVar,
} from "./css/tokens.web.ts";
export { ResizeObserver } from "./resize-observer.web.ts";
export { useRouter } from "./router.web.svelte.ts";

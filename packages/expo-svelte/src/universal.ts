/**
 * `expo-svelte/universal`: cross-platform reactive primitives that run on native (iOS & Android)
 * and web (SvelteKit SSR + browser via `.web.*` resolution with zero React Native imports).
 */
export { default as List } from "./components/List.svelte";
export { default as Portal } from "./components/Portal.svelte";
export { default as PortalHost } from "./components/PortalHost.svelte";
export { hasActiveModalPortal } from "./portal.svelte.ts";
export {
  registerBackHandler, useBackHandler,
  type BackHandlerCallback, type BackHandlerOptions,
} from "./back-handler.svelte.ts";
export { connectInsets, insets, type KeyboardState } from "./insets.svelte.ts";
export { windowSize } from "./window-size.ts";
export { colorScheme, setColorScheme } from "./color-scheme.ts";
export {
  addDirectionListener, direction, getDirection, setDirection,
  type DirectionChangeEvent, type DirectionSubscription, type LayoutDirection,
} from "./direction.ts";
export {
  addLangListener, getLang, lang, setLang,
  type LangChangeEvent, type LangSubscription,
} from "./lang.ts";
export {
  cssVar, getCssVar, tokens,
  type ResolvedCssVar,
} from "./css/tokens.ts";
export { ResizeObserver } from "./resize-observer.ts";
export { useRouter } from "./router.svelte.ts";

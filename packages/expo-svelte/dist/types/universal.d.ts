/**
 * `expo-svelte/universal` (`#164`): the cross-platform reactive primitives that run identically on
 * native (iOS & Android) and web (SvelteKit SSR + browser via `.web.*` resolution with zero React Native imports).
 */
export { default as List } from "./components/List.svelte";
export { connectInsets, insets, type KeyboardState } from "./insets.svelte.js";
export { windowSize } from "./window-size.js";
export { colorScheme, setColorScheme } from "./color-scheme.js";
export { addDirectionListener, direction, getDirection, setDirection, type DirectionChangeEvent, type DirectionSubscription, type LayoutDirection, } from "./direction.js";
export { addLangListener, getLang, lang, setLang, type LangChangeEvent, type LangSubscription, } from "./lang.js";
export { cssVar, getCssVar, tokens, type ResolvedCssVar, } from "./css/tokens.js";
export { useRouter } from "./router.svelte-module.js";

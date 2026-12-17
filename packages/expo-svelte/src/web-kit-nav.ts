/**
 * Optional SvelteKit navigation bridge for `router.web.svelte.ts`.
 *
 * When running inside a SvelteKit app with `expoSvelte()` (`expo-svelte/vite`), the Vite plugin transparently
 * swaps this module to `export { goto as kitGoto, preloadCode as kitPreloadCode } from "$app/navigation"`.
 * Outside SvelteKit (plain Vite, SSR tests, or Bun unit tests), both exports stay `undefined` and
 * `router.web.svelte.ts` falls back cleanly to `window.history`.
 */
export const kitGoto: ((url: string, opts?: { replaceState?: boolean }) => Promise<void>) | undefined = undefined;
export const kitPreloadCode: ((...urls: string[]) => Promise<void>) | undefined = undefined;

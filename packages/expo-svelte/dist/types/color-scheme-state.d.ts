/**
 * Pure zero-dependency JS color-scheme override store.
 *
 * Kept separate from `color-scheme.ts` (which imports `svelte/reactivity`) so `fabric/host.ts` and
 * `match-media.ts` can read/subscribe without pulling `svelte/reactivity` (`class SvelteURL extends URL`)
 * into `init.ts` before `polyfills.ts` installs `expo/src/winter`'s standard `URL`.
 */
/** Current JS color-scheme override (`null` means follow the OS). */
export declare function getColorSchemeOverride(): "light" | "dark" | null;
/** Subscribes to JS `setColorScheme` overrides (for host default ink, media queries & `colorScheme.current`). */
export declare function onColorSchemeOverride(listener: () => void): () => void;
/**
 * Overrides the app's reactive light/dark mode (`colorScheme.current` and CSS `dark:` / `.dark` rules) in JavaScript
 * without touching Android's `AppCompatDelegate` (pass `null` to follow the OS again). Android's native header, tab bar, toolbar and system bars follow it.
 */
export declare function setColorScheme(next: "light" | "dark" | null): void;

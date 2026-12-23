/**
 * Pure zero-dependency JS color-scheme override store.
 *
 * Kept separate from `color-scheme.ts` (which imports `svelte/reactivity`) so `fabric/host.ts` and
 * `match-media.ts` can read/subscribe without pulling `svelte/reactivity` (`class SvelteURL extends URL`)
 * into `init.ts` before `polyfills.ts` installs `expo/src/winter`'s standard `URL`.
 */

let overrideScheme: "light" | "dark" | null = null;
const manualListeners = new Set<() => void>();

/** Current JS color-scheme override (`null` means follow the OS). */
export function getColorSchemeOverride(): "light" | "dark" | null {
  return overrideScheme;
}

/** Subscribes to JS `setColorScheme` overrides (for host default ink, media queries & `colorScheme.current`). */
export function onColorSchemeOverride(listener: () => void): () => void {
  manualListeners.add(listener);
  return () => manualListeners.delete(listener);
}

/**
 * Overrides the app's reactive light/dark mode (`colorScheme.current` and CSS `dark:` / `.dark` rules) in JavaScript
 * without touching Android's `AppCompatDelegate` (pass `null` to follow the OS again). Android's native header, tab bar, toolbar and system bars follow it.
 */
export function setColorScheme(next: "light" | "dark" | null): void {
  if (overrideScheme === next) return;
  overrideScheme = next;
  for (const listener of manualListeners) listener();
}

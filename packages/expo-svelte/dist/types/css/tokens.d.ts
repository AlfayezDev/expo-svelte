/**
 * Reactive CSS custom properties (`#158`): O(1) lookups into the build-time resolved `table.vars` table
 * (pre-converted `oklch`/`color-mix` colors and dp lengths, zero runtime CSS parsing).
 *
 * - `cssVar(name)`: reactive Svelte read (tracks `colorScheme` and `lang` ONLY when `name` varies on them).
 * - `getCssVar(name)`: non-reactive snapshot read for imperative APIs (`StatusBar`, `expo-system-ui`, callbacks).
 * - `tokens.current`: reactive frozen snapshot of all active tokens for the current `(scheme, lang)`.
 * - `cssVarShared(name)`: lazy singleton Reanimated `SharedValue` per token name — Reanimated is NEVER loaded unless called.
 */
import type { SharedValue } from "#vendor/react-native-reanimated";
export type ResolvedCssVar = string | number;
/**
 * Reads a build-time resolved CSS custom property (`"--primary"` or `"primary"`).
 * Tracks `colorScheme` and `lang` only if the token actually varies by scheme or language.
 */
export declare function cssVar(name: string): ResolvedCssVar | undefined;
export declare function cssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
/** Non-reactive snapshot read of a resolved CSS custom property (safe in event callbacks and imperative native APIs). */
export declare function getCssVar(name: string): ResolvedCssVar | undefined;
export declare function getCssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
/** Reactive snapshot object of all compiled CSS custom properties for the active `(colorScheme, lang)`. */
export declare const tokens: {
    readonly current: Readonly<Record<string, ResolvedCssVar>>;
};
/**
 * Returns a shared singleton Reanimated `SharedValue` for a CSS custom property, kept in sync with `colorScheme`,
 * `lang`, and development HMR table updates. Reanimated is only loaded when this function is called.
 */
export declare function cssVarShared(name: string, fallback?: ResolvedCssVar): SharedValue<ResolvedCssVar>;

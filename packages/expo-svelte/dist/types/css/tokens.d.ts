export type ResolvedCssVar = string | number;
export interface SharedCssVar<T extends ResolvedCssVar = ResolvedCssVar> {
    value: T;
}
/**
 * Reads a build-time resolved CSS custom property (`"--primary"` or `"primary"`).
 * Tracks `colorScheme` and `lang` only if the token varies by scheme or language.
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
 * Returns a shared singleton reactive value box for a CSS custom property, kept in sync with `colorScheme`,
 * `lang`, and development HMR table updates.
 */
export declare function cssVarShared(name: string, fallback?: ResolvedCssVar): SharedCssVar<ResolvedCssVar>;

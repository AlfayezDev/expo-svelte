export type LayoutDirection = "ltr" | "rtl";
export type DirectionChangeEvent = {
    direction: LayoutDirection;
};
export type DirectionSubscription = {
    remove(): void;
};
/**
 * Reads the current native layout direction (`"ltr"` or `"rtl"`).
 * Uses the built-in `LiveDirection` native module when linked and falls back to `I18nManager.isRTL` otherwise.
 */
export declare function getDirection(): LayoutDirection;
/** Returns the explicit RTL override set by JS `setDirection()`, or `null` if never explicitly set. */
export declare function getExplicitDirectionRtl(): boolean | null;
/**
 * Switches the native layout direction (`"ltr"` or `"rtl"`) at runtime without restarting the app:
 * Yoga re-runs, native headers and controls follow, shimmed `I18nManager` refreshes, and reactive readers of `direction.current` re-run.
 */
export declare function setDirection(next: LayoutDirection): void;
/** Subscribes to runtime layout direction changes. */
export declare function addDirectionListener(listener: (event: DirectionChangeEvent) => void): DirectionSubscription;
/**
 * The app's live layout direction (`"ltr"` or `"rtl"`), reactive like `colorScheme`: a template, `$derived`, or `$effect`
 * that reads `direction.current` re-runs when the direction switches, and assigning `direction.current = "rtl"` flips the
 * native surface live without restarting the app.
 */
export declare const direction: {
    current: LayoutDirection;
};
/**
 * Installs the lazy `globalThis.__RTL_SET_DIRECTION__` bridge consumed by the shimmed `I18nManager.setDirection()`.
 * Called from `polyfills.ts` on device startup; loads no native module until `I18nManager.setDirection()` is invoked.
 */
export declare function installDirectionBridge(scope?: Record<string, unknown>): void;

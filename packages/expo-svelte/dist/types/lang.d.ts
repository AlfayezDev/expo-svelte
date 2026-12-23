export type LangChangeEvent = {
    lang: string;
};
export type LangSubscription = {
    remove(): void;
};
/** Case-insensitive BCP-47 tag match on primary/subtag boundary (`"ar"` matches `"ar"` and `"ar-SA"`, not `"ara"`). */
export declare function matchesLang(current: string, target: string): boolean;
/** Reads the app's current BCP-47 language tag, defaulting lazily to the device locale. */
export declare function getLang(): string;
/** Updates the app's live language tag (`"ar"`, `"en-US"`, etc.), syncs OS locale when supported, and notifies reactive readers (including `:root[lang="..."]` and `:lang(...)` CSS rules). Android recreates the activity, which resets the state and scroll positions of the open screens, unless the plugin's `locales` option lists the app's languages. */
export declare function setLang(next: string): void;
/** Resets cached language to device default (for tests). */
export declare function resetLang(): void;
export declare function addLangListener(listener: (event: LangChangeEvent) => void): LangSubscription;
/**
 * The app's live BCP-47 language tag, reactive like `direction` and `colorScheme`: a template, `$derived`, `$effect`,
 * or CSS `:root[lang="..."]` / `:lang(...)` rule that reads `lang.current` re-runs when `setLang()` or `lang.current = ...` is called.
 */
export declare const lang: {
    current: string;
};

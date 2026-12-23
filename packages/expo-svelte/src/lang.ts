import { createSubscriber } from "svelte/reactivity";

export type LangChangeEvent = { lang: string };
export type LangSubscription = { remove(): void };

let currentLang: string | undefined;
const localListeners = new Set<(event: LangChangeEvent) => void>();
const reactiveUpdates = new Set<() => void>();

/** Normalizes a Java/ICU locale (`ar_SA`, `zh_CN_#Hans`) or BCP-47 tag (`ar-SA`, `en`) into canonical BCP-47 form. */
function normalizeTag(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const [base = "", extra = ""] = trimmed.replace(/@.*$/, "").split("_#");
  let candidate = trimmed;
  if (base.includes("_")) {
    const [language, country, variant] = base.split("_");
    const script = /^[A-Z][a-z]{3}/.exec(extra)?.[0];
    const extensions = (script ? extra.slice(script.length) : extra).replace(/^[_-]/, "");
    candidate = [language, script, country, variant, extensions].filter(Boolean).join("-");
  }
  try {
    return Intl.getCanonicalLocales(candidate)[0] ?? candidate;
  } catch {
    return candidate;
  }
}

function detectInitialLang(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on first read so boot pays nothing
    const loaded = require("react-native/Libraries/ReactNative/I18nManager") as {
      default?: { getConstants?: () => { localeIdentifier?: string } };
      getConstants?: () => { localeIdentifier?: string };
    };
    const i18n = loaded.default ?? loaded;
    const id = i18n.getConstants?.()?.localeIdentifier;
    if (typeof id === "string" && id.trim() !== "") {
      const tag = normalizeTag(id);
      if (tag !== "") return tag;
    }
  } catch {
    // Fall back to Intl runtime locale when outside React Native.
  }
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions().locale;
    if (resolved) {
      const tag = normalizeTag(resolved);
      if (tag !== "") return tag;
    }
  } catch {
    // Fall back to "en".
  }
  return "en";
}

function notifyReactive(): void {
  for (const update of [...reactiveUpdates]) update();
}

/** Case-insensitive BCP-47 tag match on primary/subtag boundary (`"ar"` matches `"ar"` and `"ar-SA"`, not `"ara"`). */
export function matchesLang(current: string, target: string): boolean {
  const cur = current.toLowerCase();
  const tgt = target.toLowerCase();
  return cur === tgt || cur.startsWith(`${tgt}-`);
}

/** Reads the app's current BCP-47 language tag, defaulting lazily to the device locale. */
export function getLang(): string {
  currentLang ??= detectInitialLang();
  return currentLang;
}

function syncNativeLocale(tag: string): void {
  let os: string | undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on `setLang` only; zero boot cost
    const loaded = require("react-native/Libraries/Utilities/Platform") as { default?: { OS?: string }; OS?: string };
    os = (loaded.default ?? loaded).OS;
  } catch {
    return;
  }
  if (os === "ios") {
    try {
      // UIKit chrome persistence (`SettingsManager.setValues`) for alerts/menus/pickers on next launch.
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on `setLang` only
      const loaded = require("react-native/Libraries/Settings/Settings") as {
        default?: { set?: (values: Record<string, unknown>) => void };
        set?: (values: Record<string, unknown>) => void;
      };
      (loaded.default ?? loaded).set?.({ AppleLanguages: [tag] });
    } catch {
      // Optional on simulators/hosts without SettingsManager.
    }
  } else if (os === "android") {
    try {
      // AndroidX `AppCompatDelegate.setApplicationLocales` sync via SvelteEngine module.
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on `setLang` only
      const core = require("expo-modules-core") as {
        requireOptionalNativeModule?: (name: string) => { setApplicationLocale?: (locale: string) => boolean } | null;
      };
      core.requireOptionalNativeModule?.("SvelteEngine")?.setApplicationLocale?.(tag);
    } catch {
      // Optional when SvelteEngine native binary predates `setApplicationLocale` or on test hosts.
    }
  }
}

/** Updates the app's live language tag (`"ar"`, `"en-US"`, etc.), syncs OS locale when supported, and notifies reactive readers (including `:root[lang="..."]` and `:lang(...)` CSS rules). Android recreates the activity, which resets the state and scroll positions of the open screens, unless the plugin's `locales` option lists the app's languages. */
export function setLang(next: string): void {
  if (typeof next !== "string" || next.trim() === "") {
    throw new Error(`expo-svelte: invalid lang ${JSON.stringify(next)} (expected a non-empty BCP-47 language tag)`);
  }
  const normalized = normalizeTag(next);
  if (currentLang === normalized) return;
  currentLang = normalized;
  syncNativeLocale(normalized);
  for (const listener of [...localListeners]) listener({ lang: normalized });
  notifyReactive();
}

/** Resets cached language to device default (for tests). */
export function resetLang(): void {
  currentLang = undefined;
  notifyReactive();
}

export function addLangListener(listener: (event: LangChangeEvent) => void): LangSubscription {
  localListeners.add(listener);
  return {
    remove() {
      localListeners.delete(listener);
    },
  };
}

const subscribe = createSubscriber((update) => {
  reactiveUpdates.add(update);
  return () => reactiveUpdates.delete(update);
});

/**
 * The app's live BCP-47 language tag, reactive like `direction` and `colorScheme`: a template, `$derived`, `$effect`,
 * or CSS `:root[lang="..."]` / `:lang(...)` rule that reads `lang.current` re-runs when `setLang()` or `lang.current = ...` is called.
 */
export const lang = {
  get current(): string {
    subscribe();
    return getLang();
  },
  set current(next: string) {
    setLang(next);
  },
};

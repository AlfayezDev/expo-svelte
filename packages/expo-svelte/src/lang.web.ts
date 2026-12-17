import { createSubscriber } from "svelte/reactivity";

export type LangChangeEvent = { lang: string };
export type LangSubscription = { remove(): void };

let currentLang: string | undefined;
const localListeners = new Set<(event: LangChangeEvent) => void>();
const reactiveUpdates = new Set<() => void>();

function normalizeTag(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? trimmed;
  } catch {
    return trimmed;
  }
}

function readBrowserLang(): string {
  if (typeof document !== "undefined" && document.documentElement?.lang?.trim()) {
    return normalizeTag(document.documentElement.lang) || document.documentElement.lang.trim();
  }
  if (currentLang !== undefined) return currentLang;
  if (typeof navigator !== "undefined" && typeof navigator.language === "string" && navigator.language.trim() !== "") {
    return normalizeTag(navigator.language) || navigator.language;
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

/** Reads the active BCP-47 language tag (from `document.documentElement.lang` / `navigator.language`, or `"en"` on SSR). */
export function getLang(): string {
  return readBrowserLang();
}

/** Updates `document.documentElement.lang` and notifies reactive readers of `lang.current`. */
export function setLang(next: string): void {
  if (typeof next !== "string" || next.trim() === "") {
    throw new Error(`expo-svelte: invalid lang ${JSON.stringify(next)} (expected a non-empty BCP-47 language tag)`);
  }
  const normalized = normalizeTag(next);
  currentLang = normalized;
  if (typeof document !== "undefined" && document.documentElement && document.documentElement.lang !== normalized) {
    document.documentElement.lang = normalized;
  }
  for (const listener of [...localListeners]) listener({ lang: normalized });
  notifyReactive();
}

/** Resets cached language to default (for tests). */
export function resetLang(): void {
  currentLang = undefined;
  notifyReactive();
}

/** Subscribes to runtime language changes. */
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
  let observer: MutationObserver | undefined;
  if (typeof document !== "undefined" && document.documentElement && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      const next = readBrowserLang();
      for (const listener of [...localListeners]) listener({ lang: next });
      update();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  }
  return () => {
    reactiveUpdates.delete(update);
    observer?.disconnect();
  };
});

/** Web counterpart of `lang`: reactive reader/writer over `document.documentElement.lang`, SSR-safe. */
export const lang = {
  get current(): string {
    subscribe();
    return getLang();
  },
  set current(next: string) {
    setLang(next);
  },
};

/**
 * Web counterpart of `cssVar` / `getCssVar` / `tokens` / `cssVarShared` (`#158`, `#164`).
 *
 * SSR-safe (returns `fallback` / `{}` on the server); in the browser reads live resolved custom properties
 * from `getComputedStyle(document.documentElement)` and re-runs reactively when `colorScheme` or `lang` changes.
 */
import { colorScheme } from "../color-scheme.web.ts";
import { lang as appLang } from "../lang.web.ts";

export type ResolvedCssVar = string | number;

function normalizeName(name: string): string {
  return name.startsWith("--") ? name : `--${name}`;
}

function readDomVar(name: string): string | undefined {
  if (typeof document === "undefined" || !document.documentElement || typeof getComputedStyle !== "function") return undefined;
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(normalizeName(name)).trim();
    return raw === "" ? undefined : raw;
  } catch {
    return undefined;
  }
}

/** Reactive read of a CSS custom property on `:root` (`"--primary"` or `"primary"`), re-evaluating on theme/locale switches. */
export function cssVar(name: string): ResolvedCssVar | undefined;
export function cssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
export function cssVar(name: string, fallback?: ResolvedCssVar): ResolvedCssVar | undefined {
  void colorScheme.current;
  void appLang.current;
  const value = readDomVar(name);
  return value === undefined ? fallback : value;
}

/** Non-reactive snapshot read of a CSS custom property on `:root`. */
export function getCssVar(name: string): ResolvedCssVar | undefined;
export function getCssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
export function getCssVar(name: string, fallback?: ResolvedCssVar): ResolvedCssVar | undefined {
  const value = readDomVar(name);
  return value === undefined ? fallback : value;
}

/** Collects declared CSS custom properties on `:root` / inline style / same-origin stylesheets. */
function collectDomTokens(): Readonly<Record<string, ResolvedCssVar>> {
  if (typeof document === "undefined" || !document.documentElement || typeof getComputedStyle !== "function") return Object.freeze({});
  const names = new Set<string>();
  const inline = document.documentElement.style;
  for (let i = 0; i < inline.length; i++) {
    const prop = inline[i];
    if (prop?.startsWith("--")) names.add(prop);
  }
  try {
    for (let s = 0; s < document.styleSheets.length; s++) {
      const sheet = document.styleSheets[s];
      let rules: CSSRuleList | undefined;
      try {
        rules = sheet?.cssRules;
      } catch {
        continue; // cross-origin stylesheet
      }
      if (!rules) continue;
      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r] as { style?: CSSStyleDeclaration };
        const st = rule?.style;
        if (!st) continue;
        for (let i = 0; i < st.length; i++) {
          const prop = st[i];
          if (prop?.startsWith("--")) names.add(prop);
        }
      }
    }
  } catch { /* ignore */ }
  const cs = getComputedStyle(document.documentElement);
  const out: Record<string, ResolvedCssVar> = {};
  for (const name of names) {
    const val = cs.getPropertyValue(name).trim();
    if (val !== "") out[name] = val;
  }
  return Object.freeze(out);
}

/** Reactive frozen snapshot of resolved CSS custom properties on `:root` (SSR-safe `{}`). */
export const tokens = {
  get current(): Readonly<Record<string, ResolvedCssVar>> {
    void colorScheme.current;
    void appLang.current;
    return collectDomTokens();
  },
};

/** Web shim for `cssVarShared`: returns a lightweight `{ value }` reader without importing Reanimated. */
export function cssVarShared<T extends ResolvedCssVar = string>(name: string, fallback?: T): { value: T } {
  return {
    get value(): T {
      return (getCssVar(name, fallback as ResolvedCssVar) ?? (fallback ?? "")) as T;
    },
    set value(_next: T) {
      // Read-only on web; CSS owns `:root` custom properties.
    },
  };
}

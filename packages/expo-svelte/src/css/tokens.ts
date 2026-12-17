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
import { colorScheme, getColorSchemeOverride, onColorSchemeOverride } from "../color-scheme.ts";
import { loadReanimated } from "../fabric/reanimated-load.ts";
import { addLangListener, getLang, lang as appLang, matchesLang } from "../lang.ts";
import { Appearance } from "../platform.ts";
import { getClassTable, onClassTableChange, resolveDynamicValue, subscribeClassTable } from "./runtime.ts";
import type { CssVarTable, CssVarValue } from "./table.ts";

export type ResolvedCssVar = string | number;

function normalizeName(name: string): string {
  return name.startsWith("--") ? name : `--${name}`;
}

function readSchemeNow(): "light" | "dark" {
  const override = getColorSchemeOverride();
  if (override !== null) return override;
  return Appearance.getColorScheme() === "dark" ? "dark" : "light";
}

function hasLangEntry(vars: CssVarTable, key: string): boolean {
  if (vars.lang === undefined) return false;
  for (const tag in vars.lang) {
    const entry = vars.lang[tag];
    if (entry?.light !== undefined && Object.hasOwn(entry.light, key)) return true;
    if (entry?.dark !== undefined && Object.hasOwn(entry.dark, key)) return true;
  }
  return false;
}

function hasDarkEntry(vars: CssVarTable, key: string): boolean {
  if (vars.dark !== undefined && Object.hasOwn(vars.dark, key)) return true;
  if (vars.lang !== undefined) {
    for (const tag in vars.lang) {
      const entry = vars.lang[tag];
      if (entry?.dark !== undefined && Object.hasOwn(entry.dark, key)) return true;
    }
  }
  return false;
}

function lookupRaw(vars: CssVarTable, key: string, scheme: "light" | "dark", currentLang: string): CssVarValue | undefined {
  let value: CssVarValue | undefined = Object.hasOwn(vars.light, key) ? vars.light[key] : undefined;
  if (scheme === "dark" && vars.dark !== undefined && Object.hasOwn(vars.dark, key)) value = vars.dark[key];
  if (vars.lang !== undefined && currentLang !== "") {
    // Tags are ordered shortest-first (e.g. "ar" before "ar-sa") so more-specific subtags win cleanly.
    for (const tag in vars.lang) {
      if (!matchesLang(currentLang, tag)) continue;
      const entry = vars.lang[tag];
      if (entry === undefined) continue;
      if (entry.light !== undefined && Object.hasOwn(entry.light, key)) value = entry.light[key];
      if (scheme === "dark" && entry.dark !== undefined && Object.hasOwn(entry.dark, key)) value = entry.dark[key];
    }
  }
  return value;
}

function materialize(value: CssVarValue | undefined, track: boolean): ResolvedCssVar | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" || typeof value === "number") return value;
  return resolveDynamicValue(value, track);
}

/**
 * Reads a build-time resolved CSS custom property (`"--primary"` or `"primary"`).
 * Tracks `colorScheme` and `lang` only if the token actually varies by scheme or language.
 */
export function cssVar(name: string): ResolvedCssVar | undefined;
export function cssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
export function cssVar(name: string, fallback?: ResolvedCssVar): ResolvedCssVar | undefined {
  subscribeClassTable();
  const vars = getClassTable().vars;
  if (vars === undefined) return fallback;
  const key = normalizeName(name);
  const scheme = hasDarkEntry(vars, key) ? colorScheme.current : "light";
  const currentLang = hasLangEntry(vars, key) ? appLang.current : "";
  const resolved = materialize(lookupRaw(vars, key, scheme, currentLang), true);
  return resolved === undefined ? fallback : resolved;
}

/** Non-reactive snapshot read of a resolved CSS custom property (safe in event callbacks and imperative native APIs). */
export function getCssVar(name: string): ResolvedCssVar | undefined;
export function getCssVar<T extends ResolvedCssVar>(name: string, fallback: T): ResolvedCssVar;
export function getCssVar(name: string, fallback?: ResolvedCssVar): ResolvedCssVar | undefined {
  const vars = getClassTable().vars;
  if (vars === undefined) return fallback;
  const key = normalizeName(name);
  const resolved = materialize(lookupRaw(vars, key, readSchemeNow(), getLang()), false);
  return resolved === undefined ? fallback : resolved;
}

let cachedSnapshotTable: CssVarTable | undefined;
let cachedSnapshotKey = "";
let cachedSnapshot: Readonly<Record<string, ResolvedCssVar>> = Object.freeze({});

/** Reactive snapshot object of all compiled CSS custom properties for the active `(colorScheme, lang)`. */
export const tokens = {
  get current(): Readonly<Record<string, ResolvedCssVar>> {
    subscribeClassTable();
    const vars = getClassTable().vars;
    if (vars === undefined) return Object.freeze({});
    const scheme = vars.dark !== undefined || vars.lang !== undefined ? colorScheme.current : "light";
    const currentLang = vars.lang !== undefined ? appLang.current : "";
    let hasDynamic = false;
    const key = `${scheme}\u0000${currentLang}`;
    if (vars === cachedSnapshotTable && key === cachedSnapshotKey) return cachedSnapshot;
    const out: Record<string, ResolvedCssVar> = {};
    const names = new Set<string>(Object.keys(vars.light));
    if (vars.dark !== undefined) for (const k in vars.dark) names.add(k);
    if (vars.lang !== undefined) {
      for (const tag in vars.lang) {
        const entry = vars.lang[tag];
        if (entry?.light !== undefined) for (const k in entry.light) names.add(k);
        if (entry?.dark !== undefined) for (const k in entry.dark) names.add(k);
      }
    }
    for (const k of names) {
      const raw = lookupRaw(vars, k, scheme, currentLang);
      if (raw !== undefined && typeof raw === "object") hasDynamic = true;
      const val = materialize(raw, true);
      if (val !== undefined) out[k] = val;
    }
    const frozen = Object.freeze(out);
    if (!hasDynamic) {
      cachedSnapshotTable = vars;
      cachedSnapshotKey = key;
      cachedSnapshot = frozen;
    }
    return frozen;
  },
};

// --- Lazy singleton Reanimated SharedValue bridge (0 ms boot cost unless called) ---------------------------------------------

const sharedTokens = new Map<string, { sv: SharedValue<ResolvedCssVar>; fallback: ResolvedCssVar }>();
let sharedListenersInstalled = false;

function syncSharedTokens(): void {
  if (sharedTokens.size === 0) return;
  const vars = getClassTable().vars;
  const scheme = readSchemeNow();
  const currentLang = getLang();
  for (const [key, entry] of sharedTokens) {
    const resolved = vars === undefined ? undefined : materialize(lookupRaw(vars, key, scheme, currentLang), false);
    const next = resolved === undefined ? entry.fallback : resolved;
    if (entry.sv.value !== next) entry.sv.value = next;
  }
}

function ensureSharedListeners(): void {
  if (sharedListenersInstalled) return;
  sharedListenersInstalled = true;
  Appearance.addChangeListener(syncSharedTokens);
  onColorSchemeOverride(syncSharedTokens);
  addLangListener(syncSharedTokens);
  onClassTableChange(syncSharedTokens);
}

/**
 * Returns a shared singleton Reanimated `SharedValue` for a CSS custom property, kept in sync with `colorScheme`,
 * `lang`, and development HMR table updates. Reanimated is only loaded when this function is called.
 */
export function cssVarShared(name: string, fallback: ResolvedCssVar = ""): SharedValue<ResolvedCssVar> {
  const key = normalizeName(name);
  const existing = sharedTokens.get(key);
  if (existing !== undefined) return existing.sv;
  ensureSharedListeners();
  const initial = getCssVar(key, fallback);
  const sv = loadReanimated().reanimated.makeMutable<ResolvedCssVar>(initial);
  sharedTokens.set(key, { sv, fallback });
  return sv;
}

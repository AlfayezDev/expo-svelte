/**
 * Lightweight, zero-dependency bundler detector (`"vite"` vs `"metro"`).
 *
 * Kept separate from `bundle-cli.ts` / `hermes.ts` so `expo.ts` (`dist/node/expo.cjs`, loaded by `@expo/config`)
 * and `vite.ts` never pull `rolldown` or `@babel/core` at module-load time.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const METRO_CONFIGS = [
  "metro.config.ts",
  "metro.config.mts",
  "metro.config.cts",
  "metro.config.js",
  "metro.config.cjs",
  "metro.config.mjs",
] as const;

const VITE_CONFIGS = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
] as const;

export type BundlerKind = "vite" | "metro";

/**
 * Determines which native bundler an app uses:
 *  1. Explicit `--bundler vite|metro` flag or `EXPO_SVELTE_BUNDLER` env var always wins.
 *  2. If `metro.config.*` is absent AND `vite.config.*` references `expoSvelte`, choose `"vite"`.
 *  3. Otherwise keep `"metro"` for full backwards compatibility.
 */
export function detectBundler(root: string, explicit?: string): BundlerKind {
  const chosen = explicit ?? process.env.EXPO_SVELTE_BUNDLER;
  if (chosen === "vite" || chosen === "metro") return chosen;
  if (chosen !== undefined && chosen !== "") {
    throw new Error(`expo-svelte: unknown bundler ${JSON.stringify(chosen)}; expected "vite" or "metro"`);
  }
  const hasMetro = METRO_CONFIGS.some((f) => existsSync(join(root, f)));
  if (hasMetro) return "metro";
  for (const f of VITE_CONFIGS) {
    const file = join(root, f);
    if (!existsSync(file)) continue;
    try {
      if (/\bexpoSvelte\b/.test(readFileSync(file, "utf8"))) return "vite";
    } catch { /* ignore unreadable config */ }
  }
  return "metro";
}

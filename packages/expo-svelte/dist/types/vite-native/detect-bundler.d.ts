export type BundlerKind = "vite" | "metro";
/**
 * Determines which native bundler an app uses:
 *  1. Explicit `--bundler vite|metro` flag or `EXPO_SVELTE_BUNDLER` env var always wins.
 *  2. If `metro.config.*` is absent AND `vite.config.*` references `expoSvelte`, choose `"vite"`.
 *  3. Otherwise keep `"metro"` for full backwards compatibility.
 */
export declare function detectBundler(root: string, explicit?: string): BundlerKind;

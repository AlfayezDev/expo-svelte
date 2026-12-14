/**
 * Shared configuration resolution for the Vite 8 / Rolldown native bundler (`expo-svelte/vite`).
 *
 * Every option defaults to idiomatic Svelte + Vite auto-detection (app.config.ts plugins/libraries/push,
 * react-native-live-direction, svelte.config.js compiler options, env vars) so apps never need Metro config.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { appPluginOptions, enabledLibraries, pushPlatformsOf } from "../libraries.ts";
import type { NativePlatform } from "../native-resolution.ts";
import { labIncludedFor, variantName } from "../variant.ts";
import { withRequired } from "../vendored.ts";

export type ViteNativeOptions = {
  /** Project root (defaults to Vite `config.root` or `process.cwd()`). */
  root?: string;
  /** Target platform for a single-platform build (`"android"` or `"ios"`). */
  platform: NativePlatform;
  /** Development mode (`__DEV__ = true`) vs production release (`__DEV__ = false`). */
  dev?: boolean;
  /** Variant name (`APP_VARIANT` or `"app"`). */
  variant?: string;
  /** Whether `__dev` / `lab = true` routes are included (defaults to `labIncludedFor(variant)`). */
  lab?: boolean;
  /** Compile `.svelte` components in runes mode by default (default `true`). */
  runes?: boolean;
  /** Enable Svelte `experimental.async` (default `false`). */
  async?: boolean;
  /** App CSS entry file for Tailwind 4 native class table (relative to `root`). */
  css?: string;
  /** Optional vendored libraries explicitly enabled (defaults to reading `app.config.ts`). */
  libraries?: readonly string[];
  /** Packages replaced with runtime-throwing stubs (e.g. for variant exclusions). */
  stubbedPackages?: readonly string[];
  /** Absolute file paths replaced with runtime-throwing stubs. */
  stubbedFiles?: readonly string[];
  /** Absolute directory paths whose files are replaced with runtime-throwing stubs. */
  stubbedDirectories?: readonly string[];
  /** Custom root component path relative to `root` (overrides `+layout.mobile.svelte`, mirrors `EXPO_SVELTE_ROOT`). */
  customRoot?: string;
  /** Enable `react-native-live-direction` I18nManager/Modal redirects (`"auto"` checks package.json/app.config). */
  liveDirection?: boolean | "auto";
  /** Alias `expo-crypto` onto vendored `react-native-quick-crypto` when `expo-crypto` is not installed (default `true`). */
  expoCrypto?: boolean;
  /** Additional public env variables exposed on `process.env` and `$env/static/public`. */
  env?: Record<string, string>;
  /** Persistent disk cache directory (defaults to `<root>/.expo-svelte/cache`). */
  cacheDir?: string;
  /** Disable reading/writing persistent transform caches (`--reset-cache`). */
  resetCache?: boolean;
  /** Explicit entry file path relative to `root` (defaults to virtual `virtual:expo-svelte/entry`). */
  entryFile?: string;
};

export type ResolvedNativeOptions = {
  root: string;
  platform: NativePlatform;
  dev: boolean;
  variant: string;
  lab: boolean;
  runes: boolean;
  async: boolean;
  css?: string;
  libraries?: readonly string[];
  pushOff: boolean;
  stubbedPackages: readonly string[];
  stubbedFiles: readonly string[];
  stubbedDirectories: readonly string[];
  customRoot?: string;
  liveDirectionRoot?: string;
  expoCryptoShim: boolean;
  publicEnv: Record<string, string>;
  cacheDir: string;
  resetCache: boolean;
  entryFile?: string;
};

function readPackageJson(root: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | undefined {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return undefined;
  try {
    return JSON.parse(readFileSync(manifest, "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  } catch {
    return undefined;
  }
}

function detectLiveDirectionRoot(root: string, setting: boolean | "auto" | undefined): string | undefined {
  if (setting === false) return undefined;
  const pkg = readPackageJson(root);
  const declared = Boolean(pkg?.dependencies?.["react-native-live-direction"] || pkg?.devDependencies?.["react-native-live-direction"]);
  if (setting !== true && !declared) return undefined;
  try {
    const req = createRequire(join(root, "package.json"));
    return dirname(req.resolve("react-native-live-direction/package.json"));
  } catch {
    return undefined;
  }
}

function hasInstalledPackage(root: string, name: string): boolean {
  try {
    const req = createRequire(join(root, "package.json"));
    req.resolve(`${name}/package.json`);
    return true;
  } catch {
    return false;
  }
}

function parseDotEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  try {
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (/^[A-Za-z_$][\w$]*$/.test(key)) out[key] = val;
    }
  } catch { /* ignore unreadable .env */ }
  return out;
}

function collectPublicEnv(root: string, extra: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const isPublic = (key: string) => key.startsWith("EXPO_PUBLIC_") || key.startsWith("PUBLIC_") || key.startsWith("VITE_");
  // Load `.env` and `.env.local` from workspace ancestors (up to 2 levels) then `root`, overridden by `process.env` and `extra`.
  const dirs: string[] = [];
  let cur = root;
  for (let i = 0; i < 3; i++) {
    dirs.unshift(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const dir of dirs) {
    for (const name of [".env", ".env.local"]) {
      for (const [key, value] of Object.entries(parseDotEnvFile(join(dir, name)))) {
        if (isPublic(key)) out[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && isPublic(key)) out[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) out[key] = value;
  }
  return out;
}

export function resolveNativeOptions(options: ViteNativeOptions): ResolvedNativeOptions {
  const root = resolve(options.root ?? process.cwd());
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const dev = options.dev ?? false;
  const read = appPluginOptions(root);
  const pushOn = "unknown" in read ? undefined : pushPlatformsOf(read.options);
  const pushOff = pushOn !== undefined && (options.platform === "ios" ? !pushOn.ios : !pushOn.android);
  const libraries = options.libraries !== undefined
    ? withRequired(options.libraries)
    : "unknown" in read
      ? undefined
      : enabledLibraries(read.options)?.enabled;

  // Auto-shim `expo-crypto` onto vendored quick-crypto when the app does not install expo-crypto itself.
  const expoCryptoShim = options.expoCrypto === true || (options.expoCrypto !== false && !hasInstalledPackage(root, "expo-crypto"));

  return {
    root,
    platform: options.platform,
    dev,
    variant,
    lab,
    runes: options.runes ?? true,
    async: options.async ?? false,
    css: options.css,
    libraries,
    pushOff,
    stubbedPackages: options.stubbedPackages ?? [],
    stubbedFiles: options.stubbedFiles ?? [],
    stubbedDirectories: options.stubbedDirectories ?? [],
    customRoot: options.customRoot ?? process.env.EXPO_SVELTE_ROOT,
    liveDirectionRoot: detectLiveDirectionRoot(root, options.liveDirection),
    expoCryptoShim,
    publicEnv: collectPublicEnv(root, options.env),
    cacheDir: options.cacheDir ?? join(root, ".expo-svelte", "cache"),
    resetCache: options.resetCache ?? false,
    entryFile: options.entryFile,
  };
}

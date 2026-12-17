/**
 * Shared configuration resolution for the Vite 8 / Rolldown native bundler (`expo-svelte/vite`).
 *
 * Every option defaults to idiomatic Svelte + Vite auto-detection (app.config.ts plugins/libraries/push,
 * live direction shims, svelte.config.js compiler options, env vars) so apps never need Metro config.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appPluginOptions, enabledLibraries, pushPlatformsOf } from "../libraries.ts";
import type { NativePlatform } from "../native-resolution.ts";
import { packageRoot } from "../package-root.ts";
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
  /** Automatically emit iOS `borderCurve: "continuous"` on non-zero `border-radius` utilities (default `false`). */
  continuousCorners?: boolean;
  /** Optional vendored libraries explicitly enabled (defaults to reading `app.config.ts`). */
  libraries?: readonly string[];
  /** Packages under `node_modules` whose `.svelte` files should also run HTML/SVG lowering on native (e.g. `["@lucide/svelte"]`). */
  lowerPackages?: readonly string[];
  /** Opt-in packages under `node_modules` whose static monochrome SVG icons are rasterized at build time to `<native-image tintColor>` (`#162`). */
  rasterizeSvgPackages?: readonly string[];
  /** Target `@3x` pixel size for rasterized monochrome SVG icons (default `72`, i.e. `24dp @3x`). */
  rasterizeIconSize?: number;
  /** Backing view for lowered HTML `<img>` elements: `"native"` (default) or `"expo-image"` (`#165`). */
  htmlImage?: "native" | "expo-image";
  /** Packages replaced with runtime-throwing stubs (e.g. for variant exclusions). */
  stubbedPackages?: readonly string[];
  /** Absolute file paths replaced with runtime-throwing stubs. */
  stubbedFiles?: readonly string[];
  /** Absolute directory paths whose files are replaced with runtime-throwing stubs. */
  stubbedDirectories?: readonly string[];
  /** Custom root component path relative to `root` (overrides `+layout.mobile.svelte`, mirrors `EXPO_SVELTE_ROOT`). */
  customRoot?: string;
  /** Enable installed I18nManager/Modal live-direction shims (`"auto"` scans `package.json` deps for `src/shims/I18nManager.js`). */
  liveDirection?: boolean | "auto";
  /** Alias `expo-crypto` onto `react-native-quick-crypto` unless `expo-crypto` is installed (default `true`). */
  expoCrypto?: boolean;
  /** Additional public env variables exposed on `process.env` and `$env/static/public`. */
  env?: Record<string, string>;
  /** Persistent disk cache directory (defaults to `<root>/.expo-svelte/cache`). */
  cacheDir?: string;
  /** Disable reading/writing persistent transform caches (`--reset-cache`). */
  resetCache?: boolean;
  /** Explicit entry file path relative to `root` (defaults to virtual `virtual:expo-svelte/entry`). */
  entryFile?: string;
  /** Load `resolve.alias`, `define`, and `expoSvelte(...)` options from `vite.config.*` (default `true`). */
  loadViteConfig?: boolean;
};

export type UserViteNativeConfig = {
  css?: string;
  continuousCorners?: boolean;
  runes?: boolean;
  async?: boolean;
  variant?: string;
  lowerPackages?: readonly string[];
  rasterizeSvgPackages?: readonly string[];
  rasterizeIconSize?: number;
  htmlImage?: "native" | "expo-image";
  stubbedPackages?: readonly string[];
  stubbedFiles?: readonly string[];
  stubbedDirectories?: readonly string[];
  liveDirection?: boolean | "auto";
  alias: Record<string, string>;
  define: Record<string, string>;
};

const USER_VITE_CONFIG_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"] as const;

async function flattenPlugins(input: unknown, depth = 0): Promise<Array<Record<string, unknown>>> {
  if (depth > 4 || input == null) return [];
  const awaited = await input;
  if (Array.isArray(awaited)) {
    const out: Array<Record<string, unknown>> = [];
    for (const item of awaited) out.push(...(await flattenPlugins(item, depth + 1)));
    return out;
  }
  if (typeof awaited === "object") return [awaited as Record<string, unknown>];
  return [];
}

/**
 * Runs an async Vite operation (`import("vite")`, `loadConfigFromFile`, `createServer`) with a Bun/JSC
 * compatibility guard on `Error.captureStackTrace`: once `@babel/core` installs `Error.prepareStackTrace`,
 * Bun's `Error.captureStackTrace(nonErrorTarget, ctor)` throws `First argument must be an Error object`
 * inside Vite's bundled `http-proxy-3` (`CustomError`), even after deleting `Error.prepareStackTrace`.
 */
export async function withViteSafeErrorCapture<T>(fn: () => Promise<T>): Promise<T> {
  const errCtor = Error as ErrorConstructor & {
    prepareStackTrace?: unknown;
    captureStackTrace?: (targetObject: object, constructorOpt?: unknown) => void;
  };
  const prevPrepare = errCtor.prepareStackTrace;
  const origCapture = errCtor.captureStackTrace;
  if (prevPrepare !== undefined) Reflect.deleteProperty(errCtor, "prepareStackTrace");
  if (typeof origCapture === "function") {
    errCtor.captureStackTrace = function safeCaptureStackTrace(targetObject: object, constructorOpt?: unknown) {
      try {
        origCapture.call(this, targetObject, constructorOpt);
      } catch {
        if (targetObject && typeof targetObject === "object") {
          (targetObject as { stack?: string }).stack = new Error().stack;
        }
      }
    };
  }
  try {
    return await fn();
  } finally {
    if (typeof origCapture === "function") errCtor.captureStackTrace = origCapture;
    if (prevPrepare !== undefined) errCtor.prepareStackTrace = prevPrepare;
  }
}

/**
 * Reads `expoSvelte({ css, runes, async, variant })`, `resolve.alias`, and `define` from the project's
 * `vite.config.*` using Vite's own config loader so native dev/build/bundle stay 1:1 with `vite.config.ts`.
 */
export async function loadUserViteNativeConfig(
  root: string,
  command: "serve" | "build",
): Promise<UserViteNativeConfig> {
  const empty: UserViteNativeConfig = { alias: {}, define: {} };
  const absRoot = resolve(root);
  if (!USER_VITE_CONFIG_FILES.some((file) => existsSync(join(absRoot, file)))) return empty;

  try {
    return await withViteSafeErrorCapture(async () => {
      let loadConfigFromFile: typeof import("vite").loadConfigFromFile | undefined;
      try {
        const viteEntry = createRequire(join(absRoot, "package.json")).resolve("vite");
        const loaded = (await import(pathToFileURL(viteEntry).href)) as { loadConfigFromFile?: typeof import("vite").loadConfigFromFile };
        loadConfigFromFile = loaded.loadConfigFromFile;
      } catch {
        const loaded = await import("vite");
        loadConfigFromFile = loaded.loadConfigFromFile;
      }
      if (!loadConfigFromFile) return empty;
      const result = await loadConfigFromFile(
        { command, mode: command === "serve" ? "development" : "production" },
        undefined,
        absRoot,
        "silent",
      );
      const config = result?.config;
      if (!config) return empty;

      const alias: Record<string, string> = {};
      const rawAlias = config.resolve?.alias;
      if (Array.isArray(rawAlias)) {
        for (const entry of rawAlias) {
          if (entry && typeof entry.find === "string" && typeof entry.replacement === "string") {
            alias[entry.find] = entry.replacement;
          }
        }
      } else if (rawAlias && typeof rawAlias === "object") {
        for (const [k, v] of Object.entries(rawAlias)) {
          if (typeof v === "string") alias[k] = v;
        }
      }

      const define: Record<string, string> = {};
      if (config.define && typeof config.define === "object") {
        for (const [k, v] of Object.entries(config.define)) {
          if (v !== undefined) define[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
      }

      let css: string | undefined;
      let continuousCorners: boolean | undefined;
      let runes: boolean | undefined;
      let asyncMode: boolean | undefined;
      let variant: string | undefined;
      let lowerPackages: readonly string[] | undefined;
      let rasterizeSvgPackages: readonly string[] | undefined;
      let rasterizeIconSize: number | undefined;
      let htmlImage: "native" | "expo-image" | undefined;
      let stubbedPackages: readonly string[] | undefined;
      let stubbedFiles: readonly string[] | undefined;
      let stubbedDirectories: readonly string[] | undefined;
      let liveDirection: boolean | "auto" | undefined;
      const plugins = await flattenPlugins(config.plugins);
      for (const plugin of plugins) {
        const opts = plugin._expoSvelteOptions as {
          css?: string;
          continuousCorners?: boolean;
          runes?: boolean;
          async?: boolean;
          variant?: string;
          lowerPackages?: readonly string[];
          rasterizeSvgPackages?: readonly string[];
          rasterizeIconSize?: number;
          htmlImage?: "native" | "expo-image";
          stubbedPackages?: readonly string[];
          stubbedFiles?: readonly string[];
          stubbedDirectories?: readonly string[];
          liveDirection?: boolean | "auto";
        } | undefined;
        if (opts && typeof opts === "object") {
          if (opts.css !== undefined) css = opts.css;
          if (opts.continuousCorners !== undefined) continuousCorners = opts.continuousCorners;
          if (opts.runes !== undefined) runes = opts.runes;
          if (opts.async !== undefined) asyncMode = opts.async;
          if (opts.variant !== undefined) variant = opts.variant;
          if (opts.lowerPackages !== undefined) lowerPackages = opts.lowerPackages;
          if (opts.rasterizeSvgPackages !== undefined) rasterizeSvgPackages = opts.rasterizeSvgPackages;
          if (opts.rasterizeIconSize !== undefined) rasterizeIconSize = opts.rasterizeIconSize;
          if (opts.htmlImage !== undefined) htmlImage = opts.htmlImage;
          if (opts.stubbedPackages !== undefined) stubbedPackages = opts.stubbedPackages;
          if (opts.stubbedFiles !== undefined) stubbedFiles = opts.stubbedFiles;
          if (opts.stubbedDirectories !== undefined) stubbedDirectories = opts.stubbedDirectories;
          if (opts.liveDirection !== undefined) liveDirection = opts.liveDirection;
        }
      }

      return { css, continuousCorners, runes, async: asyncMode, variant, lowerPackages, rasterizeSvgPackages, rasterizeIconSize, htmlImage, stubbedPackages, stubbedFiles, stubbedDirectories, liveDirection, alias, define };
    });
  } catch {
    return empty;
  }
}

export type ResolvedNativeOptions = {
  root: string;
  platform: NativePlatform;
  dev: boolean;
  variant: string;
  lab: boolean;
  runes: boolean;
  async: boolean;
  css?: string;
  continuousCorners: boolean;
  libraries?: readonly string[];
  pushOff: boolean;
  lowerPackages: readonly string[];
  rasterizeSvgPackages: readonly string[];
  rasterizeIconSize: number;
  htmlImage: "native" | "expo-image";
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

function resolveLiveDirectionShimDir(req: NodeRequire, name: string): string | undefined {
  try {
    const pkgDir = dirname(req.resolve(`${name}/package.json`));
    if (!existsSync(join(pkgDir, "src", "shims", "I18nManager.js"))) return undefined;
    try { return realpathSync(pkgDir); } catch { return pkgDir; }
  } catch {
    return undefined;
  }
}

function detectLiveDirectionRoot(root: string, setting: boolean | "auto" | undefined, stubbedPackages: readonly string[]): string | undefined {
  if (setting === false) return undefined;
  const stubbed = new Set(stubbedPackages);
  const pkg = readPackageJson(root);
  if (pkg) {
    const req = createRequire(join(root, "package.json"));
    const depNames = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    // Prefer an app-declared shim package when present so apps can override the version if needed.
    for (const name of depNames) {
      if (stubbed.has(name)) continue;
      const dir = resolveLiveDirectionShimDir(req, name);
      if (dir) return dir;
    }
  }
  // Fall back to `expo-svelte`'s direct `react-native-live-direction` dependency so every app gets live I18nManager/Modal shims automatically.
  if (!stubbed.has("react-native-live-direction")) {
    const libraryReq = createRequire(join(packageRoot, "package.json"));
    const dir = resolveLiveDirectionShimDir(libraryReq, "react-native-live-direction");
    if (dir) return dir;
  }
  return undefined;
}

function hasDeclaredDependency(root: string, name: string): boolean {
  const pkg = readPackageJson(root) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  } | undefined;
  if (!pkg) return false;
  return Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name] || pkg.optionalDependencies?.[name]);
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

  // Auto-shim `expo-crypto` onto fast C++ `react-native-quick-crypto` unless the app explicitly declares `expo-crypto` in its own `package.json`.
  const expoCryptoShim = options.expoCrypto === true || (options.expoCrypto !== false && !hasDeclaredDependency(root, "expo-crypto"));

  const stubbedPackages = options.stubbedPackages ?? [];

  return {
    root,
    platform: options.platform,
    dev,
    variant,
    lab,
    runes: options.runes ?? true,
    async: options.async ?? false,
    css: options.css,
    continuousCorners: options.continuousCorners === true,
    libraries,
    pushOff,
    lowerPackages: options.lowerPackages ?? [],
    rasterizeSvgPackages: options.rasterizeSvgPackages ?? [],
    rasterizeIconSize: options.rasterizeIconSize ?? 72,
    htmlImage: options.htmlImage ?? "native",
    stubbedPackages,
    stubbedFiles: options.stubbedFiles ?? [],
    stubbedDirectories: options.stubbedDirectories ?? [],
    customRoot: options.customRoot ?? process.env.EXPO_SVELTE_ROOT,
    liveDirectionRoot: detectLiveDirectionRoot(root, options.liveDirection, stubbedPackages),
    expoCryptoShim,
    publicEnv: collectPublicEnv(root, options.env),
    cacheDir: options.cacheDir ?? join(root, ".expo-svelte", "cache"),
    resetCache: options.resetCache ?? false,
    entryFile: options.entryFile,
  };
}

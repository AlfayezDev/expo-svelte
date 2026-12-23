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
import type { Plugin, PluginOption } from "vite";
import type { NativePlatform } from "../native-resolution.ts";
import { packageRoot } from "../package-root.ts";
import { checkPushConfig, pushIsOn } from "../push/config.ts";
import { labIncludedFor, variantName } from "../variant.ts";

const PLUGIN_NAMES: ReadonlySet<string> = new Set(["expo-svelte", "expo-svelte/app.plugin", "expo-svelte/app.plugin.js", "expo-svelte/expo"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isLibraryPlugin(entry: unknown): boolean {
  if (typeof entry !== "string") return false;
  if (PLUGIN_NAMES.has(entry)) return true;
  const path = entry.replace(/\\/g, "/").replace(/\/$/, "").replace(/\.js$/, "");
  return [...PLUGIN_NAMES].some((name) => path.endsWith(`/node_modules/${name}`));
}

function appPluginOptions(projectRoot: string, from: string = import.meta.url): { options: Record<string, unknown> | undefined } | { unknown: string } {
  let plugins: unknown;
  try {
    const { getConfig } = createRequire(from)("expo/config") as typeof import("expo/config");
    plugins = getConfig(projectRoot, { skipSDKVersionRequirement: true }).exp.plugins;
  } catch (error) {
    return { unknown: `could not read the app's config: ${error instanceof Error ? error.message : String(error)}` };
  }
  const entry = (Array.isArray(plugins) ? plugins : []).find((plugin: unknown) => isLibraryPlugin(Array.isArray(plugin) ? plugin[0] : plugin));
  if (entry === undefined) return { unknown: "no entry of the app's `plugins` names expo-svelte" };
  const opts: unknown = Array.isArray(entry) ? entry[1] : undefined;
  return { options: isRecord(opts) ? opts : undefined };
}

function pushPlatformsOf(options: Record<string, unknown> | undefined): { android: boolean; ios: boolean } | undefined {
  const push: unknown = isRecord(options?.capabilities) ? (options.capabilities as { push?: unknown }).push : undefined;
  if (!pushIsOn(push)) return { android: false, ios: false };
  const checked = checkPushConfig(push);
  return "config" in checked ? { android: checked.config.android !== undefined, ios: checked.config.ios !== undefined } : undefined;
}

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
  /** Emit iOS `borderCurve: "continuous"` on non-zero `border-radius` utilities (default `false`). */
  continuousCorners?: boolean;
  /** Packages under `node_modules` whose `.svelte` files should also run HTML/SVG lowering on native (e.g. `["@lucide/svelte"]`). */
  lowerPackages?: readonly string[];
  /** Opt-in packages under `node_modules` whose static monochrome SVG icons are rasterized at build time to `<native-image tintColor>`. */
  rasterizeSvgPackages?: readonly string[];
  /** Target `@3x` pixel size for rasterized monochrome SVG icons (default `72`, i.e. `24dp @3x`). */
  rasterizeIconSize?: number;
  /** Backing view for lowered HTML `<img>` elements: `"native"` (default) or `"expo-image"`. */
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
  nativePlugins: Plugin[];
  alias: Record<string, string>;
  define: Record<string, string>;
};

const USER_VITE_CONFIG_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"] as const;

export async function flattenPluginOptions(input: unknown, depth = 0): Promise<Plugin[]> {
  if (depth > 4 || input == null || input === false) return [];
  const awaited = await input;
  if (Array.isArray(awaited)) {
    const out: Plugin[] = [];
    for (const item of awaited) out.push(...(await flattenPluginOptions(item, depth + 1)));
    return out;
  }
  if (typeof awaited === "object" && awaited !== null && typeof (awaited as { name?: unknown }).name === "string") {
    return [awaited as Plugin];
  }
  return [];
}

/** Filters forwarded user plugins by Vite's `apply` hook and partitions them by `enforce` order. */
export function partitionNativePlugins(
  plugins: readonly Plugin[],
  command: "serve" | "build",
): { pre: Plugin[]; normal: Plugin[]; post: Plugin[] } {
  const mode = command === "serve" ? "development" : "production";
  const pre: Plugin[] = [];
  const normal: Plugin[] = [];
  const post: Plugin[] = [];
  for (const plugin of plugins) {
    if (!plugin || typeof plugin !== "object") continue;
    if (plugin.apply === "serve" && command !== "serve") continue;
    if (plugin.apply === "build" && command !== "build") continue;
    if (typeof plugin.apply === "function" && !plugin.apply({}, { command, mode })) continue;
    if (plugin.enforce === "pre") pre.push(plugin);
    else if (plugin.enforce === "post") post.push(plugin);
    else normal.push(plugin);
  }
  return { pre, normal, post };
}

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

/** Loads `vite` from the target project's `node_modules` first (falls back to `expo-svelte`'s own `vite`). */
export async function loadVite(root: string): Promise<typeof import("vite")> {
  try {
    const viteEntry = createRequire(join(resolve(root), "package.json")).resolve("vite");
    return (await import(pathToFileURL(viteEntry).href)) as typeof import("vite");
  } catch {
    return await import("vite");
  }
}

const USER_OPTION_KEYS = [
  "css", "continuousCorners", "runes", "async", "variant", "lowerPackages",
  "rasterizeSvgPackages", "rasterizeIconSize", "htmlImage",
  "stubbedPackages", "stubbedFiles", "stubbedDirectories", "liveDirection",
] as const;

type SharedUserOptionKey = (typeof USER_OPTION_KEYS)[number];
type SharedUserOptions = Pick<UserViteNativeConfig, SharedUserOptionKey>;

/** Merges explicit native build/dev options over values extracted from `expoSvelte(...)` in `vite.config.*`. */
export function mergeUserViteConfig<T extends Partial<SharedUserOptions>>(
  input: T,
  userConfig: Partial<SharedUserOptions>,
): T & SharedUserOptions {
  const merged = { ...input } as T & SharedUserOptions;
  for (const key of USER_OPTION_KEYS) {
    if (merged[key] === undefined && userConfig[key] !== undefined) {
      (merged as Record<string, unknown>)[key] = userConfig[key];
    }
  }
  return merged;
}

/** Builds the standard React Native / Vite compile-time `define` table for dev and release bundles. */
export function buildNativeDefines(
  options: Pick<ResolvedNativeOptions, "dev" | "platform" | "publicEnv">,
  extraDefine?: Readonly<Record<string, string>>,
): Record<string, string> {
  const mode = options.dev ? "development" : "production";
  const define: Record<string, string> = {
    ...extraDefine,
    __DEV__: JSON.stringify(options.dev),
    "process.env.NODE_ENV": JSON.stringify(mode),
    "process.env.EXPO_OS": JSON.stringify(options.platform),
    global: "globalThis",
  };
  for (const [key, value] of Object.entries(options.publicEnv)) {
    const serialized = JSON.stringify(value);
    define[`process.env.${key}`] = serialized;
    define[`import.meta.env.${key}`] = serialized;
  }
  define["import.meta.env.DEV"] = JSON.stringify(options.dev);
  define["import.meta.env.PROD"] = JSON.stringify(!options.dev);
  define["import.meta.env.MODE"] = JSON.stringify(mode);
  return define;
}

const COPY_PROPS_RE =
  /(for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\s+__getOwnPropNames\(([A-Za-z_$][\w$]*)\)\)[\s\S]{0,300}?:\s*)\(\)\s*=>\s*\3\[\2\],/g;
const UNSAFE_COPY_PROPS_RE =
  /for\s*\(\s*let\s+[A-Za-z_$][\w$]*\s+of\s+__getOwnPropNames\([^)]+\)\)[\s\S]{0,300}?:\s*\(\)\s*=>/;

/**
 * Patches esbuild/Rolldown's `__copyProps` helper so Hermes (without `-Xes6-block-scoping`)
 * captures each export key in its own function scope instead of sharing one `let key` slot.
 */
export function patchCopyPropsForHermes(code: string, bundler: string): string {
  if (!code.includes("var __copyProps")) return code;
  const patched = code.replace(COPY_PROPS_RE, "$1((__k) => () => $3[__k])($2),");
  if (UNSAFE_COPY_PROPS_RE.test(patched)) {
    throw new Error(`expo-svelte: failed to patch ${bundler} __copyProps for Hermes block-scoping safety`);
  }
  return patched;
}

/**
 * Loads the user's `vite.config.*` in `serve` or `build` mode and extracts `resolve.alias`, `define`,
 * and any options passed to `expoSvelte(...)`. Returns empty config if absent or unloadable.
 */
export async function loadUserViteNativeConfig(
  root: string,
  command: "serve" | "build",
): Promise<UserViteNativeConfig> {
  const empty: UserViteNativeConfig = { alias: {}, define: {}, nativePlugins: [] };
  const absRoot = resolve(root);
  if (!USER_VITE_CONFIG_FILES.some((file) => existsSync(join(absRoot, file)))) return empty;

  try {
    return await withViteSafeErrorCapture(async () => {
      const { loadConfigFromFile } = await loadVite(absRoot);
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

      const extracted: Partial<SharedUserOptions> = {};
      const nativePlugins: Plugin[] = [];
      const plugins = await flattenPlugins(config.plugins);
      for (const plugin of plugins) {
        const opts = plugin._expoSvelteOptions as (Partial<SharedUserOptions> & { nativePlugins?: PluginOption }) | undefined;
        if (opts && typeof opts === "object") {
          for (const key of USER_OPTION_KEYS) {
            if (opts[key] !== undefined) (extracted as Record<string, unknown>)[key] = opts[key];
          }
          if (opts.nativePlugins !== undefined) {
            nativePlugins.push(...(await flattenPluginOptions(opts.nativePlugins)));
          }
        }
      }

      return { ...extracted, alias, define, nativePlugins };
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

type PackageManifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

function readPackageJson(root: string): PackageManifest | undefined {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return undefined;
  try {
    return JSON.parse(readFileSync(manifest, "utf8")) as PackageManifest;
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
  // Fall back to `expo-svelte`'s direct `react-native-live-direction` dependency so apps get live I18nManager/Modal shims.
  if (!stubbed.has("react-native-live-direction")) {
    const libraryReq = createRequire(join(packageRoot, "package.json"));
    const dir = resolveLiveDirectionShimDir(libraryReq, "react-native-live-direction");
    if (dir) return dir;
  }
  return undefined;
}

function hasDeclaredDependency(root: string, name: string): boolean {
  const pkg = readPackageJson(root);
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

  // Auto-shim `expo-crypto` onto C++ `react-native-quick-crypto` unless the app declares `expo-crypto` in its own `package.json`.
  const expoCryptoShim = options.expoCrypto ?? !hasDeclaredDependency(root, "expo-crypto");

  const userStubbed = options.stubbedPackages ?? [];
  // `expo-modules-core` and `hermes-intl` wrap optional `require("react-native-worklets")` calls in try/catch.
  // Unless the app explicitly declares `react-native-worklets`, stub it so Rolldown drops the unused Worklets modules.
  const stubbedPackages =
    !hasDeclaredDependency(root, "react-native-worklets") && !userStubbed.includes("react-native-worklets")
      ? [...userStubbed, "react-native-worklets"]
      : userStubbed;

  return {
    root,
    platform: options.platform,
    dev,
    variant,
    lab,
    runes: options.runes ?? true,
    async: options.async ?? false,
    css: options.css,
    continuousCorners: options.continuousCorners ?? false,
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

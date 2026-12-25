/**
 * Which files the imports of a native bundle mean, where that differs from React Native: SvelteKit's and Svelte's modules, the
 * renderer in place of React's, and the `.android.*`, `.ios.*` and `.native.*` siblings of the app's own files.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import type { NativeFrameworkAdapter, NativePlatform } from "@alfayez-dev/vite-native/adapter";
import { kitResolution } from "../kit/modules.ts";
import {
  isInPackage,
  isLiteOrigin,
  isServerOnlyFile,
  isServerOnlySpecifier,
  NODE_CRYPTO,
  QUICK_CRYPTO,
  realOr,
  rewriteResolvedFile,
  splitCompoundExt,
} from "../native-resolution.ts";
import { packageRoot, sourceFile } from "../package-root.ts";
import { remoteResolution } from "../remote/transform.ts";
import type { ResolvedSvelteOptions } from "./options.ts";

const virtual = (name: string) => `\0vite-native:svelte-${name}`;
export const VIRTUAL_ROUTES = virtual("routes");
export const VIRTUAL_HOOKS = virtual("hooks");
export const VIRTUAL_CLASSES = virtual("classes.ts");
export const VIRTUAL_ENV_PUBLIC = virtual("env-public");
export const VIRTUAL_EXPO_CRYPTO = virtual("expo-crypto");
/** What an import of `react-native` becomes in the packages of `LITE_ORIGINS`. */
export const LITE_REACT_NATIVE = "virtual:expo-svelte/react-native-lite";

/** `.svelte` is last, so that `./text` is `text.ts` and not `Text.svelte` where file names ignore case. */
export const SVELTE_EXTENSIONS = [".svelte.ts", ".svelte.js", ".svelte"] as const;
const COMPONENT_FAMILY = [".svelte", ".svelte.ts", ".svelte.js"];
const SCRIPT_FAMILY = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".svelte.ts", ".svelte.js"];

type Exports = Record<string, unknown>;

function pickExport(directory: string, node: unknown, conditions: readonly string[]): string | undefined {
  if (typeof node === "string") return join(directory, node);
  if (!node || typeof node !== "object") return undefined;
  for (const condition of conditions) {
    const hit = pickExport(directory, (node as Exports)[condition], conditions);
    if (hit) return hit;
  }
  return undefined;
}

/** Resolves a package's own name and subpaths with fixed export conditions, wherever they are imported from. */
function exportsOf(directory: string, name: string, conditions: readonly string[]) {
  const { exports = {} } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { exports?: Exports };
  return (specifier: string): string | undefined =>
    isInPackage(specifier, name) ? pickExport(directory, exports[`.${specifier.slice(name.length)}`], conditions) : undefined;
}

export type SvelteResolver = Required<Pick<NativeFrameworkAdapter, "resolveFile" | "invalidateCaches">> & {
  resolveId(source: string, importer: string | undefined, native: { platform: NativePlatform }): string | null;
};

export function createSvelteResolver(options: ResolvedSvelteOptions): SvelteResolver {
  const fromApp = createRequire(join(options.root, "package.json"));
  const fromPackage = createRequire(join(packageRoot, "package.json"));
  const reactNativeRoot = dirname(fromApp.resolve("react-native/package.json"));
  const realPackageRoot = realOr(packageRoot);
  const pushClient = realOr(sourceFile("push/push.svelte.ts"));

  const ownExport = exportsOf(packageRoot, "expo-svelte", ["expo-svelte-source", "default", "import"]);
  const svelteRoot = () => {
    try { return dirname(fromApp.resolve("svelte/package.json")); }
    catch { return dirname(createRequire(import.meta.url).resolve("svelte/package.json")); }
  };
  // `browser`: the bundler's conditions would pick Svelte's server runtime.
  const svelteExport = exportsOf(svelteRoot(), "svelte", ["browser", "import", "default", "require"]);

  let quickCrypto: string | undefined;
  /** From this package, whose dependency it is: an app with isolated dependencies cannot see it. */
  const quickCryptoFile = (): string => {
    if (quickCrypto) return quickCrypto;
    const manifest = fromPackage.resolve(`${QUICK_CRYPTO}/package.json`);
    const main = join(dirname(manifest), (JSON.parse(readFileSync(manifest, "utf8")) as { "react-native": string })["react-native"]);
    quickCrypto = [main, `${main}.ts`, `${main}.js`].find((file) => extname(file) && existsSync(file));
    if (!quickCrypto) throw new Error(`expo-svelte: ${QUICK_CRYPTO} has no source at ${main}`);
    return quickCrypto;
  };

  const liveDirection = new Map<string, string>();
  const liveDirectionRoot = options.liveDirectionRoot && realOr(options.liveDirectionRoot);
  if (options.liveDirectionRoot) {
    for (const [file, name] of [["Libraries/ReactNative/I18nManager.js", "I18nManager.js"], ["Libraries/Modal/Modal.js", "Modal.js"]]) {
      const shim = join(options.liveDirectionRoot, "src/shims", name);
      const original = join(reactNativeRoot, file);
      if (existsSync(shim) && existsSync(original)) liveDirection.set(realOr(original), shim);
    }
  }

  const directories = new Map<string, ReadonlySet<string>>();
  /** By the names in the directory, because `existsSync` ignores case on macOS and Windows. */
  const exists = (file: string): boolean => {
    const directory = dirname(file);
    let names = directories.get(directory);
    if (!names) {
      try { names = new Set(readdirSync(directory)); }
      catch { names = new Set(); }
      directories.set(directory, names);
    }
    return names.has(file.slice(directory.length + 1));
  };

  /** The `.android.*`, `.ios.*` or `.native.*` sibling of a file, which can itself import the file. */
  const platformVariant = (file: string, platform: NativePlatform, importer: string | undefined): string | undefined => {
    const { stem, ext } = splitCompoundExt(file);
    if (!ext || /\.(?:android|ios|native)$/.test(stem)) return undefined;
    const family = COMPONENT_FAMILY.includes(ext) ? COMPONENT_FAMILY : SCRIPT_FAMILY.includes(ext) ? SCRIPT_FAMILY : [];
    for (const tier of [platform, "native"]) {
      for (const candidate of new Set([ext, ...family])) {
        const variant = `${stem}.${tier}${candidate}`;
        if (variant !== importer && exists(variant)) return variant;
      }
    }
    return undefined;
  };

  /** Packages on npm are written for Metro, which takes an import with an extension as it is. */
  const mayHaveVariant = (file: string): boolean =>
    !/[\\/]node_modules[\\/]/.test(file) || file.startsWith(realPackageRoot) || COMPONENT_FAMILY.includes(splitCompoundExt(file).ext);

  return {
    resolveId(source, importer, native) {
      if (source === "expo-svelte/routes") return VIRTUAL_ROUTES;
      if (source === "expo-svelte/hooks") return VIRTUAL_HOOKS;
      if (source === "expo-svelte/classes-table") return options.css ? VIRTUAL_CLASSES : sourceFile("css/empty-table.ts");
      if (source === "$env/static/public") return VIRTUAL_ENV_PUBLIC;
      if (source === LITE_REACT_NATIVE || (source === "react-native" && importer && isLiteOrigin(importer))) {
        return sourceFile("runtime/react-native-lite.ts");
      }
      if (isServerOnlySpecifier(source)) throw new Error(`Server-only import in native bundle: ${source}`);
      if (options.stubbedPackages.some((name) => isInPackage(source, name))) return null;
      if (NODE_CRYPTO.has(source)) return quickCryptoFile();
      if (source === "expo-crypto" && options.expoCryptoShim) return VIRTUAL_EXPO_CRYPTO;
      if (source === "svelte/reactivity/window") return sourceFile("reactivity-window.ts");
      if (source === "esm-env") return sourceFile("environment.ts");

      // `Card.svelte` may exist only as `Card.android.svelte` and `Card.ios.svelte`.
      if (importer && isAbsolute(importer) && /^\.\.?\//.test(source)) {
        const file = resolve(dirname(importer), source);
        if (mayHaveVariant(file) && splitCompoundExt(file).ext && !exists(file)) {
          const variant = platformVariant(file, native.platform, importer);
          if (variant) return variant;
        }
      }
      return (importer && remoteResolution(source, importer)) ?? kitResolution(source) ?? ownExport(source) ?? svelteExport(source) ?? null;
    },

    resolveFile(file, importer, native) {
      const used = (mayHaveVariant(file) && platformVariant(file, native.platform, importer)) || file;
      if (used.endsWith("push.svelte.ts") && options.push?.[native.platform] === false && realOr(used) === pushClient) {
        return sourceFile("push/absent.ts");
      }
      const replacement = rewriteResolvedFile(used);
      if (replacement) return replacement;
      const shim = liveDirection.get(used);
      if (shim && !(importer && liveDirectionRoot && realOr(importer).startsWith(liveDirectionRoot))) return shim;
      if (isServerOnlyFile(used)) throw new Error(`Server-only file in native bundle: ${used}`);
      return used === file ? null : used;
    },

    invalidateCaches() {
      directories.clear();
    },
  };
}

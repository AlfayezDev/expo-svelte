/**
 * Vite 8 / Rolldown resolution & virtual-module plugin for `expo-svelte` native environments (`ios`, `android`).
 *
 * Consumes `native-resolution.ts` (shared single-source-of-truth with `metro.ts`) so resolution stays 1:1 with Metro
 * while fixing Metro's CJS/ESM dual-package split, RN 0.89 private exports warnings, and manual `metro.config` shims.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";
import { buildTree, type PageRoute, type RouteNode } from "../route-tree.ts";
import { hooksFile, routeFilesSync } from "../build.ts";
import { buildClasses } from "../css/build.ts";
import { kitResolution } from "../kit/modules.ts";
import { enableMessage, libraryNames } from "../libraries.ts";
import {
  NODE_CRYPTO,
  QUICK_CRYPTO,
  esmStubSource,
  isInPackage,
  isLiteOrigin,
  isServerOnlyFile,
  isServerOnlySpecifier,
  platformExtensions,
  realOr,
  redirectVendoredNodeModule,
  rewriteResolvedFile,
  type NativePlatform,
} from "../native-resolution.ts";
import { packageRoot, sourceFile } from "../package-root.ts";
import { remoteResolution } from "../remote/transform.ts";
import { vendoredImport, vendoredRoot } from "../vendored.ts";
import { assetModuleSource, discoverAsset, isAssetPath, type DiscoveredAsset } from "./assets.ts";
import type { ResolvedNativeOptions } from "./options.ts";

export const VIRTUAL_ENTRY = "\0expo-svelte:entry";
export const VIRTUAL_ROUTES = "\0expo-svelte:routes";
export const VIRTUAL_HOOKS = "\0expo-svelte:hooks";
export const VIRTUAL_CLASSES = "\0expo-svelte:classes-table";
export const VIRTUAL_ENV_PUBLIC = "\0expo-svelte:env-public";
const VIRTUAL_STUB_PREFIX = "\0expo-svelte:stub:";
const VIRTUAL_ASSET_PREFIX = "\0expo-svelte:asset:";
const VIRTUAL_EXPO_CRYPTO = "\0expo-svelte:expo-crypto";

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Resolves a file path with platform-first extension probing (matching Metro's `resolveFile`). */
export function resolveWithPlatformExtensions(basePath: string, platform: NativePlatform): string | undefined {
  const exts = platformExtensions(platform);
  const hasExt = extname(basePath) !== "";
  if (hasExt) {
    // Even with explicit extension (e.g. `Platform.js`), check `Platform.<platform>.js` and `Platform.native.js` first.
    const ext = extname(basePath);
    const stem = basePath.slice(0, -ext.length);
    if (!stem.endsWith(`.${platform}`) && !stem.endsWith(".native")) {
      const platFile = `${stem}.${platform}${ext}`;
      if (isFile(platFile)) return platFile;
      const nativeFile = `${stem}.native${ext}`;
      if (isFile(nativeFile)) return nativeFile;
    }
    if (isFile(basePath)) return basePath;
  }
  for (const ext of exts) {
    const candidate = basePath + ext;
    if (isFile(candidate)) return candidate;
  }
  for (const ext of exts) {
    const indexCandidate = join(basePath, `index${ext}`);
    if (isFile(indexCandidate)) return indexCandidate;
  }
  return undefined;
}

/**
 * Upgrades a resolved file (e.g. from `package.json` `exports` pointing at `./Libraries/*.js`) to its
 * `.android.*` / `.ios.*` / `.native.*` sibling when one exists and the importer is not already that sibling.
 */
function upgradeToPlatformVariant(filePath: string, importer: string | undefined, platform: NativePlatform): string {
  const ext = extname(filePath);
  if (!ext || isAssetPath(filePath)) return filePath;
  const stem = filePath.slice(0, -ext.length);
  if (stem.endsWith(`.${platform}`) || stem.endsWith(".native")) return filePath;
  const platCandidate = `${stem}.${platform}${ext}`;
  if (isFile(platCandidate) && realOr(importer ?? "") !== realOr(platCandidate)) return platCandidate;
  const nativeCandidate = `${stem}.native${ext}`;
  if (isFile(nativeCandidate) && realOr(importer ?? "") !== realOr(nativeCandidate)) return nativeCandidate;
  return filePath;
}

function generateVirtualRoutes(options: ResolvedNativeOptions): string {
  const routesRoot = resolve(options.root, "src/routes");
  const tree = buildTree(routeFilesSync(routesRoot, { lab: options.lab }));
  const json = (v: unknown) => JSON.stringify(v);
  // Keep function-scoped `require(absPath)` so Rolldown emits lazy `__esmMin` factories (never eager boot!).
  const code = (file: string) => `require(${json(resolve(routesRoot, file))}).default`;
  const loader = (file: string, layouts: readonly string[] = []) =>
    `async () => ({ component: ${code(file)}, layouts: [${layouts.map(code).join(", ")}] })`;
  const routeOf = (route: PageRoute | RouteNode, indent: string): string => {
    if (route.kind === "page") {
      const { file = "", layouts = [] } = route;
      return `${indent}{\n${indent}  kind: "page", id: ${json(route.id)}, path: ${json(route.path)}, presentation: ${json(route.presentation)},\n${indent}  file: ${json(file)}, layouts: ${json(layouts)},\n${indent}  load: ${loader(file, layouts)},\n${indent}}`;
    }
    return nodeOf(route, indent);
  };
  const nodeOf = (node: RouteNode, indent: string): string => {
    const inner = `${indent}  `;
    const lines = [`kind: ${json(node.kind)}, id: ${json(node.id)}, path: ${json(node.path)},`];
    if (node.layoutFile !== undefined) {
      lines.push(`layoutFile: ${json(node.layoutFile)},${node.layouts ? ` layouts: ${json(node.layouts)},` : ""}`);
      lines.push(`layout: ${loader(node.layoutFile, node.layouts)},`);
    }
    if (node.kind === "stack") {
      if (node.shellFile !== undefined) lines.push(`shellFile: ${json(node.shellFile)},`);
      lines.push(`routes: [\n${node.routes.map((r) => `${routeOf(r, `${inner}  `)},`).join("\n")}\n${inner}],`);
    } else {
      lines.push(`panes: [\n${node.panes.map((p) => `${inner}  { key: ${json(p.key)}, stack: ${nodeOf(p.stack, `${inner}  `).trimStart()} },`).join("\n")}\n${inner}],`);
    }
    return `${indent}{\n${lines.map((l) => `${inner}${l}`).join("\n")}\n${indent}}`;
  };
  return `export const variant = ${json(options.variant)};\nexport const lab = ${options.lab};\nexport const tree = ${nodeOf(tree, "").trimStart()};\n`;
}

function generateVirtualHooks(options: ResolvedNativeOptions): string {
  const file = hooksFile(options.root);
  if (file === undefined) {
    return `import { registerHooks } from "expo-svelte/app";\nregisterHooks({});\n`;
  }
  return `import { registerHooks } from "expo-svelte/app";\nimport * as hooks from ${JSON.stringify(file)};\nregisterHooks(hooks);\n`;
}

function generateVirtualEntry(options: ResolvedNativeOptions): string {
  // Match Metro's `getPolyfills()` (`@react-native/js-polyfills`): install native console hook and
  // `globalThis.ErrorUtils` BEFORE `expo-svelte/app` (`init.ts`) runs.
  const polyfills =
    `import "@react-native/js-polyfills/console.js";\n`
    + `import "@react-native/js-polyfills/error-guard.js";\n`;
  const prelude = `${polyfills}import { createFabricApp, remountSurfaces } from "expo-svelte/app";\nimport "expo-svelte/hooks";\n`;
  const hot = options.dev
    ? `if (import.meta.hot) import.meta.hot.accept(() => remountSurfaces());\n`
    : "";
  if (options.customRoot) {
    const rootComp = resolve(options.root, options.customRoot);
    return `${prelude}import App from ${JSON.stringify(rootComp)};\ncreateFabricApp(App, {});\n${hot}`;
  }
  const layout = resolve(options.root, "src/routes/+layout.mobile.svelte");
  return `${prelude}import App from ${JSON.stringify(layout)};\nimport { tree } from "expo-svelte/routes";\ncreateFabricApp(App, { tree });\n${hot}`;
}

function generateVirtualPublicEnv(env: Record<string, string>): string {
  const lines = Object.entries(env)
    .filter(([key]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "export {};\n";
}

function expoCryptoShimSource(): string {
  // Implements the common `expo-crypto` API directly over vendored `react-native-quick-crypto` (`globalThis.crypto`).
  return `import QuickCrypto from "react-native-quick-crypto";
export const CryptoDigestAlgorithm = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
  MD2: "MD2",
  MD4: "MD4",
  MD5: "MD5",
};
export const CryptoEncoding = { HEX: "hex", BASE64: "base64" };
export function randomUUID() { return QuickCrypto.randomUUID(); }
export function getRandomBytes(byteCount) { return new Uint8Array(QuickCrypto.randomBytes(byteCount)); }
export async function getRandomBytesAsync(byteCount) { return getRandomBytes(byteCount); }
export function getRandomValues(typedArray) { return QuickCrypto.getRandomValues(typedArray); }
export async function digestStringAsync(algorithm, data, options = {}) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const enc = options.encoding === "base64" ? "base64" : "hex";
  return QuickCrypto.createHash(alg).update(data, "utf8").digest(enc);
}
export async function digest(algorithm, data) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const bytes = QuickCrypto.createHash(alg).update(new Uint8Array(data)).digest();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
`;
}

export type NativeResolverContext = {
  /** Assets discovered during bundling (used by `hermes.ts` and `dev-server.ts`). */
  readonly assets: Map<string, DiscoveredAsset>;
  /** Clears cached virtual class table / routes on file change. */
  invalidateVirtuals(): void;
};

export function createNativeResolvePlugin(options: ResolvedNativeOptions): { plugin: Plugin; context: NativeResolverContext } {
  const requireFromApp = createRequire(join(options.root, "package.json"));
  const reactNativeRoot = dirname(requireFromApp.resolve("react-native/package.json"));
  const svelteRoot = dirname((() => {
    try { return requireFromApp.resolve("svelte/package.json"); }
    catch { return createRequire(import.meta.url).resolve("svelte/package.json"); }
  })());
  const appPkgAnchor = join(options.root, "package.json");
  const normalizedPkgRoot = realOr(packageRoot).replaceAll("\\", "/");
  const normalizedAppRoot = realOr(options.root).replaceAll("\\", "/");
  const pushClient = realOr(sourceFile("push/push.svelte.ts"));
  const pushAbsent = sourceFile("push/absent.ts");

  const withoutExt = (p: string) => p.replace(/\.[cm]?[jt]sx?$/, "");
  const stubbedFiles = new Map<string, string>();
  for (const file of options.stubbedFiles) stubbedFiles.set(withoutExt(resolve(file)), relative(options.root, withoutExt(resolve(file))));
  const stubbedDirs = options.stubbedDirectories.map((dir) => ({
    prefix: resolve(dir).replace(/[\\/]+$/, "") + sep,
    label: `${relative(options.root, resolve(dir))}/`,
  }));
  const disabledLibraries = new Set<string>(
    options.libraries !== undefined ? libraryNames.filter((name) => !options.libraries!.includes(name)) : [],
  );

  // `react-native-live-direction` redirects (`I18nManager` and `Modal`) mirroring `react-native-live-direction/metro.js`.
  const liveDirectionRedirects = new Map<string, string>();
  if (options.liveDirectionRoot) {
    const shims = join(options.liveDirectionRoot, "src", "shims");
    const i18nShim = join(shims, "I18nManager.js");
    const modalShim = join(shims, "Modal.js");
    const rnI18n = join(reactNativeRoot, "Libraries/ReactNative/I18nManager.js");
    const rnModal = join(reactNativeRoot, "Libraries/Modal/Modal.js");
    if (existsSync(i18nShim) && existsSync(rnI18n)) liveDirectionRedirects.set(realOr(rnI18n), i18nShim);
    if (existsSync(modalShim) && existsSync(rnModal)) liveDirectionRedirects.set(realOr(rnModal), modalShim);
  }

  const assets = new Map<string, DiscoveredAsset>();
  const stubContents = new Map<string, string>();
  let cachedClassesCode: string | undefined;

  const registerStub = (name: string, message?: string): string => {
    const id = `${VIRTUAL_STUB_PREFIX}${name}`;
    if (!stubContents.has(id)) stubContents.set(id, esmStubSource(name, options.variant, message));
    return id;
  };

  /** Resolves `expo-svelte` / `expo-svelte/*` directly from `packageRoot` (so `node_modules/@sveltejs/kit` can import `expo-svelte/remote/globals`). */
  const expoSvelteExports = (JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { exports?: Record<string, unknown> }).exports ?? {};
  const resolveExpoSvelteExport = (specifier: string): string | undefined => {
    const sub = specifier === "expo-svelte" ? "." : `./${specifier.slice("expo-svelte/".length)}`;
    const entry = expoSvelteExports[sub];
    const pick = (node: unknown): string | undefined => {
      if (typeof node === "string") return join(packageRoot, node);
      if (node && typeof node === "object") {
        const rec = node as Record<string, unknown>;
        for (const cond of ["expo-svelte-source", "default", "import"]) {
          if (cond in rec) {
            const hit = pick(rec[cond]);
            if (hit) return hit;
          }
        }
      }
      return undefined;
    };
    return pick(entry);
  };

  /** Resolves a Svelte subpath using `"browser"` condition (never SSR `index-server.js`). */
  const resolveSvelteImport = (specifier: string): string | undefined => {
    const pkg = JSON.parse(readFileSync(join(svelteRoot, "package.json"), "utf8")) as { exports?: Record<string, unknown> };
    const sub = specifier === "svelte" ? "." : `./${specifier.slice("svelte/".length)}`;
    const entry = pkg.exports?.[sub];
    const pick = (node: unknown): string | undefined => {
      if (typeof node === "string") return join(svelteRoot, node);
      if (node && typeof node === "object") {
        const rec = node as Record<string, unknown>;
        for (const cond of ["browser", "import", "default", "require"]) {
          if (cond in rec) {
            const hit = pick(rec[cond]);
            if (hit) return hit;
          }
        }
      }
      return undefined;
    };
    return pick(entry);
  };

  const context: NativeResolverContext = {
    assets,
    invalidateVirtuals() {
      cachedClassesCode = undefined;
    },
  };

  const plugin: Plugin = {
    name: "expo-svelte:native-resolve",
    enforce: "pre",

    async resolveId(source, importer, resolveOpts) {
      // Virtual ids pass straight through.
      if (source.startsWith("\0expo-svelte:")) return source;
      if (source === "virtual:expo-svelte/entry") return VIRTUAL_ENTRY;
      const fromEntry = importer === VIRTUAL_ENTRY || (importer !== undefined && importer.replaceAll("\\", "/").endsWith("/.expo-svelte/entry.ts"));
      if (source === "expo-svelte/routes" || (source === "./routes" && fromEntry)) return VIRTUAL_ROUTES;
      if (source === "expo-svelte/hooks" || (source === "./hooks" && fromEntry)) return VIRTUAL_HOOKS;
      if (source === "expo-svelte/classes-table") return options.css ? VIRTUAL_CLASSES : sourceFile("css/empty-table.ts");
      if (source === "$env/static/public") return VIRTUAL_ENV_PUBLIC;

      // Server-only specifiers fail loudly.
      if (isServerOnlySpecifier(source)) {
        throw new Error(`Server-only import in native bundle: ${source}`);
      }

      // Node `crypto` / `node:crypto` -> vendored `react-native-quick-crypto`.
      const aliasedCrypto = NODE_CRYPTO.has(source);
      const moduleName = aliasedCrypto ? QUICK_CRYPTO : source;
      const effectiveImporter = aliasedCrypto ? join(options.root, "package.json") : importer;

      // `expo-crypto` compatibility shim when not installed.
      if (moduleName === "expo-crypto" && options.expoCryptoShim) {
        return VIRTUAL_EXPO_CRYPTO;
      }

      // Explicitly stubbed packages & relative stubbed files.
      const stubbedPkg = options.stubbedPackages.find((name) => isInPackage(moduleName, name));
      if (stubbedPkg !== undefined) return registerStub(stubbedPkg);
      if (stubbedFiles.size > 0 && effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../"))) {
        const key = withoutExt(resolve(dirname(effectiveImporter), moduleName));
        const label = stubbedFiles.get(key);
        if (label !== undefined) return registerStub(label);
      }

      // SvelteKit remote function client files & `$app/*` native implementations.
      if (effectiveImporter) {
        const remote = remoteResolution(moduleName, effectiveImporter);
        if (remote !== undefined) return remote;
      }
      const kit = kitResolution(moduleName);
      if (kit !== undefined) return kit;

      // Direct `expo-svelte` / `expo-svelte/*` package exports (works even from `node_modules/@sveltejs/kit`).
      if (moduleName === "expo-svelte" || moduleName.startsWith("expo-svelte/")) {
        const selfTarget = resolveExpoSvelteExport(moduleName);
        if (selfTarget) return selfTarget;
      }

      // Svelte runtime overrides (`window` -> Dimensions; `svelte/*` -> browser client condition).
      if (moduleName === "svelte/reactivity/window") return sourceFile("reactivity-window.ts");
      if (moduleName === "svelte" || moduleName.startsWith("svelte/")) {
        const svelteFile = resolveSvelteImport(moduleName);
        if (svelteFile) return svelteFile;
      }

      // `react-native` lite shim for native-module packages (`LITE_ORIGINS`).
      if (moduleName === "react-native" && effectiveImporter && isLiteOrigin(effectiveImporter)) {
        return sourceFile("fabric/react-native-lite.ts");
      }
      if (moduleName === "esm-env") return sourceFile("environment.ts");

      // Under Vite dev, replace RN/Expo Metro HMRClient with our lightweight zero-metro-runtime Vite HMR client.
      if (
        options.dev
        && (moduleName === "react-native/Libraries/Utilities/HMRClient"
          || moduleName === "react-native/Libraries/Utilities/HMRClient.js"
          || moduleName === "@expo/metro/metro-runtime/modules/HMRClient"
          || moduleName === "metro-runtime/src/modules/HMRClient")
      ) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }

      // `@react-native/js-polyfills/*` (console.js, error-guard.js) is a dependency of `react-native`:
      // resolve from `react-native/package.json` so strict pnpm layouts always find it.
      if (moduleName.startsWith("@react-native/js-polyfills/")) {
        const rnReq = createRequire(join(reactNativeRoot, "package.json"));
        try { return rnReq.resolve(moduleName); }
        catch { return requireFromApp.resolve(moduleName); }
      }

      // Direct React Native deep paths (`react-native/Libraries/*`, `react-native/src/*`, `react-native/asset-registry`):
      // resolve with platform extensions first AND avoid RN 0.89 private `exports` fallback warnings.
      if (moduleName === "react-native/asset-registry") {
        const hit = resolveWithPlatformExtensions(join(reactNativeRoot, "src/asset-registry"), options.platform);
        if (hit) return hit;
      }
      if (moduleName.startsWith("react-native/Libraries/") || moduleName.startsWith("react-native/src/")) {
        const subpath = moduleName.slice("react-native/".length);
        const hit = resolveWithPlatformExtensions(join(reactNativeRoot, subpath), options.platform);
        if (hit) {
          const rewritten = rewriteResolvedFile(hit);
          if (rewritten) return rewritten;
          const liveRedirect = liveDirectionRedirects.get(realOr(hit));
          if (liveRedirect && (!options.liveDirectionRoot || !effectiveImporter?.startsWith(options.liveDirectionRoot))) {
            return liveRedirect;
          }
          return hit;
        }
      }

      // Vendored packages & `#vendor/<name>` internal imports.
      const vendored = vendoredImport(moduleName);
      const maybeOptional = vendored ?? (moduleName.startsWith("#vendor/") ? vendoredImport(moduleName.slice("#vendor/".length)) : undefined);
      if (maybeOptional && disabledLibraries.has(maybeOptional.vendored.name)) {
        return registerStub(maybeOptional.vendored.name, enableMessage(maybeOptional.vendored.name));
      }
      if (vendored) {
        const target = vendored.subpath
          ? join(vendoredRoot(vendored.vendored.name), vendored.subpath)
          : vendoredRoot(vendored.vendored.name);
        const direct = resolveWithPlatformExtensions(target, options.platform);
        if (direct) return direct;
        // Let Rolldown resolve package.json main/exports inside vendor/<name>.
        const resolved = await this.resolve(target, effectiveImporter, { ...resolveOpts, skipSelf: true });
        if (resolved) return upgradeToPlatformVariant(resolved.id, effectiveImporter, options.platform);
      }

      // Static assets (including `@2x`/`@3x`-only assets where the 1x file does not exist).
      if (isAssetPath(moduleName)) {
        const candidatePath = isAbsolute(moduleName)
          ? moduleName
          : effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../"))
            ? resolve(dirname(effectiveImporter), moduleName)
            : undefined;
        if (candidatePath) {
          const discovered = discoverAsset(candidatePath, options.root, options.platform);
          if (discovered) {
            assets.set(discovered.canonicalPath, discovered);
            return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
          }
        }
      }

      // Standard Vite / Rolldown resolution (respects `resolve.alias`, `tsconfig` paths, pnpm workspaces, `exports`, `imports`).
      // For bare imports originating from linked `expo-svelte` or sibling monorepo workspace packages outside `options.root`,
      // resolve from `options.root/package.json` first so the bundle keeps one single copy of `react-native`, `expo`, `svelte`, etc.
      const isBare = !moduleName.startsWith(".") && !isAbsolute(moduleName) && !moduleName.startsWith("#") && !moduleName.startsWith("$");
      let resolved: Awaited<ReturnType<typeof this.resolve>> = null;
      if (isBare) {
        if (!effectiveImporter || effectiveImporter.startsWith("\0")) {
          resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
        } else {
          const normImp = realOr(effectiveImporter).replaceAll("\\", "/");
          const outsideApp = !normImp.startsWith(`${normalizedAppRoot}/`) || normImp.startsWith(`${normalizedPkgRoot}/`);
          const inNodeModules = normImp.includes("/node_modules/") && !normImp.startsWith(`${normalizedPkgRoot}/`);
          if (outsideApp && !inNodeModules) {
            resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
          }
        }
      }
      if (!resolved) {
        resolved = await this.resolve(moduleName, effectiveImporter, { ...resolveOpts, skipSelf: true });
      }
      if (!resolved || resolved.external) {
        // Vite's `consumer: "server"` marks Node builtin names (`string_decoder`, `events`, `util`) as `external: true`.
        // On Hermes there are no Node builtins: resolve the npm polyfill package (trailing `/` bypasses Node builtins).
        if (isBare) {
          const pkgReqFromPkg = createRequire(join(packageRoot, "package.json"));
          for (const candidate of [`${moduleName}/`, moduleName]) {
            for (const req of [
              ...(effectiveImporter && !effectiveImporter.startsWith("\0") ? [createRequire(effectiveImporter)] : []),
              requireFromApp,
              pkgReqFromPkg,
            ]) {
              try {
                const hit = req.resolve(candidate);
                if (isAbsolute(hit)) {
                  resolved = { id: hit, external: false } as Awaited<ReturnType<typeof this.resolve>>;
                  break;
                }
              } catch { /* try next resolver */ }
            }
            if (resolved && !resolved.external) break;
          }
        }
      }
      if (!resolved || resolved.external) return resolved;

      const cleanPath = resolved.id.split("?")[0] ?? resolved.id;
      if (cleanPath.startsWith("\0")) return resolved;

      // Asset reached via package export or alias (e.g. `expo-image` / workspace asset import).
      if (isAssetPath(cleanPath)) {
        const discovered = discoverAsset(cleanPath, options.root, options.platform);
        if (discovered) {
          assets.set(discovered.canonicalPath, discovered);
          return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
        }
      }

      // Upgrade to `.android.*` / `.ios.*` / `.native.*` sibling when package.json `exports` pointed at base `.js`.
      let finalPath = upgradeToPlatformVariant(cleanPath, effectiveImporter, options.platform);

      // Redirect any `node_modules/<vendored>` reached via browser/react-native field rewrites back to `vendor/`.
      if (vendored === undefined) {
        const redirected = redirectVendoredNodeModule(finalPath);
        if (redirected !== undefined) {
          if (options.stubbedPackages.includes(redirected.name)) return registerStub(redirected.name);
          if (disabledLibraries.has(redirected.name)) return registerStub(redirected.name, enableMessage(redirected.name));
          if (redirected.exactFile) {
            finalPath = upgradeToPlatformVariant(redirected.exactFile, effectiveImporter, options.platform);
          } else {
            const vendorResolved = await this.resolve(redirected.rootDir, effectiveImporter, { ...resolveOpts, skipSelf: true });
            if (vendorResolved) finalPath = upgradeToPlatformVariant(vendorResolved.id, effectiveImporter, options.platform);
          }
        }
      }

      // Stubbed file / directory checks.
      const fileLabel = stubbedFiles.get(withoutExt(finalPath));
      if (fileLabel !== undefined) return registerStub(fileLabel);
      for (const dir of stubbedDirs) {
        if (finalPath.startsWith(dir.prefix)) return registerStub(dir.label);
      }

      // Push off for this platform -> swap `push.svelte.ts` for `push/absent.ts`.
      if (finalPath.endsWith("push.svelte.ts") && options.pushOff && realOr(finalPath) === pushClient) {
        return pushAbsent;
      }

      // Renderer stubs, lean imports, and InitializeCore -> init.ts.
      if (options.dev && finalPath.replaceAll("\\", "/").endsWith("react-native/Libraries/Utilities/HMRClient.js")) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }
      const rewritten = rewriteResolvedFile(finalPath);
      if (rewritten) return rewritten;

      // `react-native-live-direction` shims (I18nManager / Modal), skipped when importer is inside live-direction itself.
      const liveRedirect = liveDirectionRedirects.get(realOr(finalPath));
      if (liveRedirect && (!options.liveDirectionRoot || !effectiveImporter?.startsWith(options.liveDirectionRoot))) {
        return liveRedirect;
      }

      // Server-only file guard.
      if (isServerOnlyFile(finalPath)) {
        throw new Error(`Server-only file in native bundle: ${finalPath}`);
      }

      return finalPath === resolved.id ? resolved : finalPath;
    },

    async load(id) {
      if (id === VIRTUAL_ENTRY) return generateVirtualEntry(options);
      if (id === VIRTUAL_ROUTES) return generateVirtualRoutes(options);
      if (id === VIRTUAL_HOOKS) return generateVirtualHooks(options);
      if (id === VIRTUAL_ENV_PUBLIC) return generateVirtualPublicEnv(options.publicEnv);
      if (id === VIRTUAL_EXPO_CRYPTO) return expoCryptoShimSource();
      if (id === VIRTUAL_CLASSES) {
        if (cachedClassesCode === undefined && options.css) {
          const built = await buildClasses({ root: options.root, css: options.css, variant: options.variant });
          cachedClassesCode = readFileSync(built.file, "utf8");
        }
        return cachedClassesCode ?? "export const classes = {};\n";
      }
      if (id.startsWith(VIRTUAL_STUB_PREFIX)) {
        return stubContents.get(id) ?? esmStubSource(id.slice(VIRTUAL_STUB_PREFIX.length), options.variant);
      }
      if (id.startsWith(VIRTUAL_ASSET_PREFIX)) {
        const canonical = id.slice(VIRTUAL_ASSET_PREFIX.length);
        const asset = assets.get(canonical);
        if (!asset) throw new Error(`expo-svelte: missing discovered asset for ${canonical}`);
        return assetModuleSource(asset);
      }
      return null;
    },
  };

  return { plugin, context };
}

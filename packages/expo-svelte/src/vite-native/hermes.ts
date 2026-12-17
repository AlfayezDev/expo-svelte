/**
 * Production / static native bundler (`expo-svelte build --bundler vite` & `expo-svelte bundle`).
 *
 * Uses Rolldown (Vite 8's Rust bundler) to emit a single tree-shaken Hermes-compatible IIFE script + source map,
 * compiles it to `.hbc` bytecode via `hermes-compiler`'s native `hermesc`, composes the `.hbc.map` source map
 * back to original `.svelte` / `.ts` lines, copies Android/iOS assets, and emits an optional boot/size report.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import type { Plugin as RolldownPlugin } from "rolldown";
import { platformExtensions, type NativePlatform } from "../native-resolution.ts";
import { writeReleaseAssets, type DiscoveredAsset } from "./assets.ts";
import { loadUserViteNativeConfig, resolveNativeOptions, type ViteNativeOptions } from "./options.ts";
import { createNativeResolvePlugin, VIRTUAL_ENTRY } from "./resolve.ts";
import { createNativeTransformPlugins, type TransformStats } from "./transform.ts";

export type NativeBuildOptions = ViteNativeOptions & {
  /** Output directory (defaults to `<root>/.expo-svelte/dist/<platform>`). */
  outDir?: string;
  /** Exact output path for the bundle file (overrides `<outDir>/index.hbc` or `main.jsbundle`). */
  bundleOutput?: string;
  /** Exact output path for the composed source map (overrides `<bundleOutput>.map`). */
  sourcemapOutput?: string;
  /** Exact output directory for extracted assets (overrides `<outDir>/assets`). */
  assetsDest?: string;
  /** Compile JS output to Hermes `.hbc` bytecode with `hermesc` (default `true` for release, `false` for dev). */
  bytecode?: boolean;
  /** Minify JS before `hermesc` (default `!dev`). */
  minify?: boolean;
  /** Keep the intermediate `.js` bundle beside `.hbc` for inspection (default `false`). */
  keepJs?: boolean;
  /** Write `report.json` with per-module byte sizes and boot graph stats. */
  report?: boolean;
  /** Extra Vite/Rolldown plugins from the user's `vite.config.ts`. */
  plugins?: readonly RolldownPlugin[];
  /** Extra `resolve.alias` entries from the user's `vite.config.ts`. */
  alias?: Record<string, string>;
};

export type NativeBuildResult = {
  platform: NativePlatform;
  bundlePath: string;
  sourcemapPath: string;
  assetsDir: string;
  manifestPath: string;
  reportPath?: string;
  jsBytes: number;
  hbcBytes: number;
  moduleCount: number;
  assetCount: number;
  bundleMs: number;
  hermescMs: number;
  totalMs: number;
  transformStats: TransformStats;
  discoveredAssets: readonly DiscoveredAsset[];
  modules: readonly { id: string; renderedLength: number }[];
};

/** Locates React Native's bundled `hermesc` binary for the current host OS. */
export function findHermesc(projectRoot: string): string {
  const req = createRequire(join(projectRoot, "package.json"));
  let compilerRoot: string;
  try {
    compilerRoot = dirname(req.resolve("hermes-compiler/package.json"));
  } catch {
    const fallbackReq = createRequire(import.meta.url);
    compilerRoot = dirname(fallbackReq.resolve("hermes-compiler/package.json"));
  }
  const hostDir = process.platform === "darwin" ? "osx-bin" : process.platform === "win32" ? "win64-bin" : "linux64-bin";
  const binName = process.platform === "win32" ? "hermesc.exe" : "hermesc";
  const candidate = join(compilerRoot, "hermesc", hostDir, binName);
  if (!existsSync(candidate)) {
    throw new Error(`expo-svelte: hermesc binary not found at ${candidate}`);
  }
  return candidate;
}

/**
 * Compiles a JS bundle to Hermes bytecode (`.hbc`) and composes its HBC source map with the bundler JS source map
 * so stack traces in `.hbc.map` point directly at original `.svelte` and `.ts` files.
 */
export function compileToHermesBytecode(params: {
  projectRoot: string;
  jsPath: string;
  jsMapJson: string | undefined;
  hbcPath: string;
  hbcMapPath: string;
  optimize: boolean;
}): { hermescMs: number; hbcBytes: number } {
  const hermesc = findHermesc(params.projectRoot);
  const rawHbcMap = `${params.hbcPath}.raw.map`;
  const args = [
    "-emit-binary",
    ...(params.optimize ? ["-O"] : ["-Og"]),
    "-output-source-map",
    "-out",
    params.hbcPath,
    params.jsPath,
  ];
  const t0 = performance.now();
  const res = spawnSync(hermesc, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const hermescMs = performance.now() - t0;
  if (res.status !== 0) {
    throw new Error(`hermesc failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  // `hermesc -output-source-map -out <hbcPath>` writes `<hbcPath>.map`.
  const emittedMapPath = `${params.hbcPath}.map`;
  if (existsSync(emittedMapPath)) {
    if (params.jsMapJson) {
      const hbcMap = JSON.parse(readFileSync(emittedMapPath, "utf8")) as SourceMapInput;
      const jsMap = JSON.parse(params.jsMapJson) as SourceMapInput;
      const composed = remapping([hbcMap, jsMap], () => null);
      writeFileSync(params.hbcMapPath, JSON.stringify(composed));
    } else if (emittedMapPath !== params.hbcMapPath) {
      writeFileSync(params.hbcMapPath, readFileSync(emittedMapPath));
    }
    if (existsSync(rawHbcMap)) writeFileSync(rawHbcMap, "");
  }
  return { hermescMs, hbcBytes: statSync(params.hbcPath).size };
}

const ROLLDOWN_COPY_PROPS_RE =
  /(for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\s+__getOwnPropNames\(([A-Za-z_$][\w$]*)\)\)[\s\S]{0,300}?:\s*)\(\)\s*=>\s*\3\[\2\],/g;
const UNSAFE_ROLLDOWN_COPY_PROPS_RE =
  /for\s*\(\s*let\s+[A-Za-z_$][\w$]*\s+of\s+__getOwnPropNames\([^)]+\)\)[\s\S]{0,300}?:\s*\(\)\s*=>/;

/**
 * Patches Rolldown's runtime `__copyProps` helper (including any renamed loop/object identifiers like `key2`)
 * so Hermes (which does not enable `-Xes6-block-scoping` by default) captures each export key in its own
 * function environment instead of sharing one `let key` slot.
 */
export function patchRolldownCopyPropsForHermes(code: string): string {
  if (!code.includes("var __copyProps")) return code;
  const patched = code.replace(ROLLDOWN_COPY_PROPS_RE, "$1((__k) => () => $3[__k])($2),");
  if (UNSAFE_ROLLDOWN_COPY_PROPS_RE.test(patched)) {
    throw new Error("expo-svelte: failed to patch Rolldown __copyProps for Hermes block-scoping safety");
  }
  return patched;
}

/**
 * Loads `rolldown` lazily from the project, from Vite 8's own dependency tree (critical under strict pnpm
 * where `rolldown` is a dep of `vite` rather than a direct dep of the app), or from `expo-svelte`.
 */
async function loadRolldown(projectRoot: string): Promise<typeof import("rolldown").rolldown> {
  const tryLoadFrom = async (anchor: string): Promise<typeof import("rolldown").rolldown | undefined> => {
    try {
      const req = createRequire(anchor);
      const entry = req.resolve("rolldown");
      const mod = (await import(pathToFileURL(entry).href)) as { rolldown?: typeof import("rolldown").rolldown };
      return mod.rolldown;
    } catch {
      return undefined;
    }
  };
  const projectPkg = join(projectRoot, "package.json");
  const fromProject = await tryLoadFrom(projectPkg);
  if (fromProject) return fromProject;
  try {
    const vitePkg = createRequire(projectPkg).resolve("vite/package.json");
    const fromVite = await tryLoadFrom(vitePkg);
    if (fromVite) return fromVite;
  } catch { /* try next */ }
  const fromSelf = await tryLoadFrom(import.meta.url);
  if (fromSelf) return fromSelf;
  const direct = await import("rolldown");
  return direct.rolldown;
}

export async function buildNativeBundle(input: NativeBuildOptions): Promise<NativeBuildResult> {
  const tStart = performance.now();
  const rootDir = resolve(input.root ?? process.cwd());
  const userConfig = input.loadViteConfig === false
    ? { alias: {}, define: {} }
    : await loadUserViteNativeConfig(rootDir, input.dev ? "serve" : "build");
  const options = resolveNativeOptions({
    ...input,
    root: rootDir,
    css: input.css ?? userConfig.css,
    continuousCorners: input.continuousCorners ?? userConfig.continuousCorners,
    runes: input.runes ?? userConfig.runes,
    async: input.async ?? userConfig.async,
    variant: input.variant ?? userConfig.variant,
    lowerPackages: input.lowerPackages ?? userConfig.lowerPackages,
    rasterizeSvgPackages: input.rasterizeSvgPackages ?? userConfig.rasterizeSvgPackages,
    rasterizeIconSize: input.rasterizeIconSize ?? userConfig.rasterizeIconSize,
    htmlImage: input.htmlImage ?? userConfig.htmlImage,
    stubbedPackages: input.stubbedPackages ?? userConfig.stubbedPackages,
    stubbedFiles: input.stubbedFiles ?? userConfig.stubbedFiles,
    stubbedDirectories: input.stubbedDirectories ?? userConfig.stubbedDirectories,
    liveDirection: input.liveDirection ?? userConfig.liveDirection,
  });
  const outDir = resolve(input.outDir ?? join(options.root, ".expo-svelte/dist", options.platform));
  mkdirSync(outDir, { recursive: true });

  const useBytecode = input.bytecode ?? !options.dev;
  const defaultBundleName = options.platform === "ios" ? "main.jsbundle" : useBytecode ? "index.hbc" : "index.android.bundle";
  const bundlePath = resolve(input.bundleOutput ?? join(outDir, defaultBundleName));
  const sourcemapPath = resolve(input.sourcemapOutput ?? `${bundlePath}.map`);
  const assetsDir = resolve(input.assetsDest ?? join(outDir, "assets"));
  mkdirSync(dirname(bundlePath), { recursive: true });
  mkdirSync(dirname(sourcemapPath), { recursive: true });

  const { plugin: resolvePlugin, context: resolveCtx } = createNativeResolvePlugin(options);
  const { plugins: transformPlugins, stats: transformStats } = createNativeTransformPlugins(options);

  const define: Record<string, string> = {
    ...userConfig.define,
    __DEV__: JSON.stringify(options.dev),
    "process.env.NODE_ENV": JSON.stringify(options.dev ? "development" : "production"),
    "process.env.EXPO_OS": JSON.stringify(options.platform),
    "global": "globalThis",
  };
  for (const [key, value] of Object.entries(options.publicEnv)) {
    define[`process.env.${key}`] = JSON.stringify(value);
    define[`import.meta.env.${key}`] = JSON.stringify(value);
  }
  define["import.meta.env.DEV"] = JSON.stringify(options.dev);
  define["import.meta.env.PROD"] = JSON.stringify(!options.dev);
  define["import.meta.env.MODE"] = JSON.stringify(options.dev ? "development" : "production");

  const mergedAlias = { ...userConfig.alias, ...(input.alias ?? {}) };
  const entryInput = options.entryFile ? resolve(options.root, options.entryFile) : VIRTUAL_ENTRY;
  const minify = input.minify ?? !options.dev;

  const tBundle0 = performance.now();
  const rolldown = await loadRolldown(options.root);
  const bundle = await rolldown({
    input: entryInput,
    cwd: options.root,
    platform: "neutral",
    treeshake: true,
    shimMissingExports: true,
    // React Native & third-party RN npm packages routinely ship JSX inside `.js` files without `@flow`.
    moduleTypes: { ".js": "jsx" },
    transform: {
      target: "es2022",
      define,
      jsx: { runtime: "automatic" },
    },
    resolve: {
      extensions: [...platformExtensions(options.platform)],
      mainFields: ["react-native", "browser", "module", "main"],
      aliasFields: [["react-native"], ["browser"]],
      conditionNames: ["react-native", "import", "module", "default"],
      alias: Object.keys(mergedAlias).length > 0 ? mergedAlias : undefined,
    },
    plugins: [
      ...(input.plugins ?? []),
      resolvePlugin as unknown as RolldownPlugin,
      ...(transformPlugins as unknown as RolldownPlugin[]),
      {
        name: "expo-svelte:hermes-copy-props",
        renderChunk(code) {
          const patched = patchRolldownCopyPropsForHermes(code);
          return patched === code ? null : { code: patched, map: null };
        },
      } as RolldownPlugin,
    ],
    onwarn(warning, defaultHandler) {
      // Suppress expected circular-dependency / eval / directive / empty TS-declaration shims in third-party RN/Expo libs.
      if (
        warning.code === "CIRCULAR_DEPENDENCY"
        || warning.code === "EVAL"
        || warning.code === "THIS_IS_UNDEFINED"
        || warning.code === "MODULE_LEVEL_DIRECTIVE"
      ) return;
      if (warning.code === "SHIMMED_EXPORT" && warning.message?.includes("expo-modules-core/build/ts-declarations/")) return;
      defaultHandler(warning);
    },
  });

  const { output } = await bundle.generate({
    format: "iife",
    codeSplitting: false,
    sourcemap: true,
    minify,
    // Match RN / Hermes expectations: bundle executes immediately as a classic script.
    intro: `var __BUNDLE_START_TIME__ = globalThis.nativePerformanceNow ? globalThis.nativePerformanceNow() : Date.now(); var __DEV__ = ${options.dev ? "true" : "false"}; var global = globalThis;`,
  });
  await bundle.close();
  const bundleMs = performance.now() - tBundle0;

  const chunk = output.find((item) => item.type === "chunk");
  if (!chunk || chunk.type !== "chunk") {
    throw new Error("expo-svelte: Rolldown produced no output chunk");
  }

  const jsBytes = Buffer.byteLength(chunk.code, "utf8");
  const jsMapJson = chunk.map ? JSON.stringify(chunk.map) : undefined;
  const modules = Object.entries(chunk.modules)
    .map(([id, mod]) => ({
      id: id.startsWith("\0") ? id : relative(options.root, id),
      renderedLength: mod.renderedLength,
    }))
    .sort((a, b) => b.renderedLength - a.renderedLength);

  let hermescMs = 0;
  let hbcBytes = jsBytes;
  if (useBytecode) {
    const jsPath = `${bundlePath}.js`;
    writeFileSync(jsPath, chunk.code, "utf8");
    const compiled = compileToHermesBytecode({
      projectRoot: options.root,
      jsPath,
      jsMapJson,
      hbcPath: bundlePath,
      hbcMapPath: sourcemapPath,
      optimize: !options.dev,
    });
    hermescMs = compiled.hermescMs;
    hbcBytes = compiled.hbcBytes;
    if (!input.keepJs && existsSync(jsPath)) {
      writeFileSync(jsPath, ""); // clear temp before unlink
      const { rmSync } = await import("node:fs");
      rmSync(jsPath, { force: true });
    }
  } else {
    writeFileSync(bundlePath, chunk.code, "utf8");
    if (jsMapJson) writeFileSync(sourcemapPath, jsMapJson, "utf8");
  }

  const discoveredAssets = [...resolveCtx.assets.values()];
  const writtenAssets = writeReleaseAssets(discoveredAssets, assetsDir, options.platform);

  const bundleHash = createHash("sha256").update(readFileSync(bundlePath)).digest("hex");
  const manifestPath = join(outDir, "manifest.json");
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        bundler: "expo-svelte-vite-rolldown",
        platform: options.platform,
        variant: options.variant,
        dev: options.dev,
        bytecode: useBytecode,
        bundle: relative(outDir, bundlePath),
        bundleSha256: bundleHash,
        sourcemap: relative(outDir, sourcemapPath),
        jsBytes,
        hbcBytes,
        moduleCount: modules.length,
        assets: discoveredAssets.map((a) => ({
          name: a.name,
          type: a.type,
          httpServerLocation: a.httpServerLocation,
          scales: a.scales,
          hash: a.hash,
          width: a.width,
          height: a.height,
        })),
      },
      null,
      2,
    ) + "\n",
  );

  let reportPath: string | undefined;
  if (input.report) {
    reportPath = join(outDir, "report.json");
    writeFileSync(
      reportPath,
      JSON.stringify(
        {
          platform: options.platform,
          variant: options.variant,
          jsBytes,
          hbcBytes,
          bundleMs: Math.round(bundleMs),
          hermescMs: Math.round(hermescMs),
          moduleCount: modules.length,
          assetCount: writtenAssets.length,
          transformStats,
          topModules: modules.slice(0, 50),
        },
        null,
        2,
      ) + "\n",
    );
  }

  return {
    platform: options.platform,
    bundlePath,
    sourcemapPath,
    assetsDir,
    manifestPath,
    reportPath,
    jsBytes,
    hbcBytes,
    moduleCount: modules.length,
    assetCount: writtenAssets.length,
    bundleMs,
    hermescMs,
    totalMs: performance.now() - tStart,
    transformStats,
    discoveredAssets,
    modules,
  };
}

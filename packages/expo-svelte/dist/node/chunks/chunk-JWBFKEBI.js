import {
  VIRTUAL_ENTRY,
  createNativeResolvePlugin,
  createNativeTransformPlugins,
  writeReleaseAssets
} from "./chunk-AADZ4GZT.js";
import {
  platformExtensions
} from "./chunk-WVZIFN6F.js";
import {
  buildNativeDefines,
  loadUserViteNativeConfig,
  mergeUserViteConfig,
  partitionNativePlugins,
  patchCopyPropsForHermes,
  resolveNativeOptions
} from "./chunk-D4JMI6DI.js";

// src/vite-native/hermes.ts
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import remapping from "@jridgewell/remapping";
function findHermesc(projectRoot) {
  const req = createRequire(join(projectRoot, "package.json"));
  let compilerRoot;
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
function compileToHermesBytecode(params) {
  const hermesc = findHermesc(params.projectRoot);
  const args = [
    "-emit-binary",
    ...params.optimize ? ["-O"] : ["-Og"],
    "-output-source-map",
    "-out",
    params.hbcPath,
    params.jsPath
  ];
  const t0 = performance.now();
  const res = spawnSync(hermesc, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const hermescMs = performance.now() - t0;
  if (res.status !== 0) {
    throw new Error(`hermesc failed (exit ${res.status}):
${res.stderr || res.stdout}`);
  }
  const emittedMapPath = `${params.hbcPath}.map`;
  if (existsSync(emittedMapPath)) {
    if (params.jsMapJson) {
      const hbcMap = JSON.parse(readFileSync(emittedMapPath, "utf8"));
      const jsMap = JSON.parse(params.jsMapJson);
      const composed = remapping([hbcMap, jsMap], () => null);
      writeFileSync(params.hbcMapPath, JSON.stringify(composed));
    } else if (emittedMapPath !== params.hbcMapPath) {
      writeFileSync(params.hbcMapPath, readFileSync(emittedMapPath));
    }
  }
  return { hermescMs, hbcBytes: statSync(params.hbcPath).size };
}
function patchRolldownCopyPropsForHermes(code) {
  return patchCopyPropsForHermes(code, "Rolldown");
}
async function loadRolldown(projectRoot) {
  const tryLoadFrom = async (anchor) => {
    try {
      const req = createRequire(anchor);
      const entry = req.resolve("rolldown");
      const mod = await import(pathToFileURL(entry).href);
      return mod.rolldown;
    } catch {
      return void 0;
    }
  };
  const projectPkg = join(projectRoot, "package.json");
  const fromProject = await tryLoadFrom(projectPkg);
  if (fromProject) return fromProject;
  try {
    const vitePkg = createRequire(projectPkg).resolve("vite/package.json");
    const fromVite = await tryLoadFrom(vitePkg);
    if (fromVite) return fromVite;
  } catch {
  }
  const fromSelf = await tryLoadFrom(import.meta.url);
  if (fromSelf) return fromSelf;
  const direct = await import("rolldown");
  return direct.rolldown;
}
async function buildNativeBundle(input) {
  const tStart = performance.now();
  const rootDir = resolve(input.root ?? process.cwd());
  const command = input.dev ? "serve" : "build";
  const userConfig = input.loadViteConfig === false ? { alias: {}, define: {}, nativePlugins: [] } : await loadUserViteNativeConfig(rootDir, command);
  const options = resolveNativeOptions(mergeUserViteConfig({ ...input, root: rootDir }, userConfig));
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
  const explicitPlugins = input.plugins ?? [];
  const userPlugins = partitionNativePlugins([.../* @__PURE__ */ new Set([...userConfig.nativePlugins, ...explicitPlugins])], command);
  const define = buildNativeDefines(options, userConfig.define);
  const mergedAlias = { ...userConfig.alias, ...input.alias ?? {} };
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
      jsx: { runtime: "automatic" }
    },
    resolve: {
      extensions: [...platformExtensions(options.platform)],
      mainFields: ["react-native", "browser", "module", "main"],
      aliasFields: [["react-native"], ["browser"]],
      conditionNames: ["react-native", "import", "module", "default"],
      alias: Object.keys(mergedAlias).length > 0 ? mergedAlias : void 0
    },
    plugins: [
      ...userPlugins.pre,
      resolvePlugin,
      ...userPlugins.normal,
      ...transformPlugins,
      ...userPlugins.post,
      {
        name: "expo-svelte:hermes-copy-props",
        renderChunk(code) {
          const patched = patchRolldownCopyPropsForHermes(code);
          return patched === code ? null : { code: patched, map: null };
        }
      }
    ],
    onwarn(warning, defaultHandler) {
      if (warning.code === "CIRCULAR_DEPENDENCY" || warning.code === "EVAL" || warning.code === "THIS_IS_UNDEFINED" || warning.code === "MODULE_LEVEL_DIRECTIVE") return;
      if (warning.code === "SHIMMED_EXPORT" && warning.message?.includes("expo-modules-core/build/ts-declarations/")) return;
      defaultHandler(warning);
    }
  });
  const nodeEnv = options.dev ? "development" : "production";
  const banner = [
    `var __BUNDLE_START_TIME__ = globalThis.nativePerformanceNow ? globalThis.nativePerformanceNow() : Date.now();`,
    `var __DEV__ = ${options.dev ? "true" : "false"};`,
    `var global = globalThis;`,
    `var process = globalThis.process || (globalThis.process = {});`,
    `process.env = process.env || {};`,
    `process.env.NODE_ENV = process.env.NODE_ENV || "${nodeEnv}";`
  ].join(" ");
  const intro = `var require = typeof globalThis.require === "function" ? globalThis.require : function(id) { throw new Error("Cannot find module '" + id + "'"); };`;
  const { output } = await bundle.generate({
    format: "iife",
    codeSplitting: false,
    sourcemap: true,
    minify,
    banner,
    intro
  });
  await bundle.close();
  const bundleMs = performance.now() - tBundle0;
  const chunk = output.find((item) => item.type === "chunk");
  if (!chunk || chunk.type !== "chunk") {
    throw new Error("expo-svelte: Rolldown produced no output chunk");
  }
  const jsBytes = Buffer.byteLength(chunk.code, "utf8");
  const jsMapJson = chunk.map ? JSON.stringify(chunk.map) : void 0;
  const modules = Object.entries(chunk.modules).map(([id, mod]) => ({
    id: id.startsWith("\0") ? id : relative(options.root, id),
    renderedLength: mod.renderedLength
  })).sort((a, b) => b.renderedLength - a.renderedLength);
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
      optimize: !options.dev
    });
    hermescMs = compiled.hermescMs;
    hbcBytes = compiled.hbcBytes;
    if (!input.keepJs && existsSync(jsPath)) {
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
          height: a.height
        }))
      },
      null,
      2
    ) + "\n"
  );
  let reportPath;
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
          topModules: modules.slice(0, 50)
        },
        null,
        2
      ) + "\n"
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
    modules
  };
}

export {
  findHermesc,
  compileToHermesBytecode,
  patchRolldownCopyPropsForHermes,
  buildNativeBundle
};

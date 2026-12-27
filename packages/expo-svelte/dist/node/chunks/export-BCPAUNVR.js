import {
  buildNativeBundle
} from "./chunk-ZQ5ZHLAD.js";
import "./chunk-4TX6KOXH.js";
import "./chunk-EQFXKVZB.js";
import "./chunk-G2WOYHQL.js";
import "./chunk-DIG3XE6G.js";
import "./chunk-RAGXMI4K.js";
import "./chunk-EQVVZR6Y.js";
import "./chunk-EWY66OED.js";
import "./chunk-RSNHFUUX.js";
import "./chunk-IR7J4VIG.js";
import "./chunk-W4VUWICT.js";
import "./chunk-VV3FTVYI.js";
import "./chunk-N4LYWA6A.js";

// src/vite-native/export.ts
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
var HERMES_BYTECODE_MAGIC = new Uint8Array([198, 31, 188, 3, 193, 3, 25, 31]);
var MD5_HEX_RE = /^[0-9a-f]{32}$/;
var ASSET_PATH_RE = /^assets\/([0-9a-f]{32})$/;
var ASSET_EXT_RE = /^[A-Za-z0-9]{1,16}$/;
var ENTRY_STEM_RE = /[^A-Za-z0-9._-]/g;
function hasHermesBytecodeMagic(bytes) {
  if (bytes.length < HERMES_BYTECODE_MAGIC.length) return false;
  for (let i = 0; i < HERMES_BYTECODE_MAGIC.length; i++) {
    if (bytes[i] !== HERMES_BYTECODE_MAGIC[i]) return false;
  }
  return true;
}
function md5Hex(bytes) {
  return createHash("md5").update(bytes).digest("hex");
}
function assertSafeOutputDir(projectRoot, outputDir) {
  const relToOutput = relative(outputDir, projectRoot);
  const outputContainsRoot = relToOutput !== "" && !relToOutput.startsWith("..") && !isAbsolute(relToOutput);
  if (outputDir === projectRoot || outputContainsRoot) {
    throw new Error(`expo-svelte export: --output-dir (${outputDir}) cannot be the project directory or a parent of it`);
  }
}
function resolvePlatforms(raw) {
  const requested = raw.length === 0 ? ["all"] : raw;
  const out = [];
  for (const item of requested) {
    if (item === "all") {
      for (const platform of ["android", "ios"]) {
        if (!out.includes(platform)) out.push(platform);
      }
    } else if (item === "android" || item === "ios") {
      if (!out.includes(item)) out.push(item);
    } else {
      throw new Error(`expo-svelte export: --platform must be "android", "ios", or "all", got ${JSON.stringify(item)}`);
    }
  }
  if (out.length === 0) throw new Error("expo-svelte export: at least one target platform is required");
  return out;
}
function entryBundleStem(entryFile) {
  if (!entryFile) return "entry";
  const stem = basename(entryFile, extname(entryFile)).replace(ENTRY_STEM_RE, "");
  return stem.length > 0 ? stem : "entry";
}
function assertValidSourceMapV3(path, label) {
  if (!existsSync(path)) throw new Error(`${label}: missing source map at ${path}`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${label}: invalid JSON in source map ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || parsed.version !== 3) {
    throw new Error(`${label}: expected version 3 source map at ${path}`);
  }
}
function assertPathInsideDir(baseDir, relPath, label) {
  if (!relPath || relPath.startsWith("/") || relPath.includes("\\")) {
    throw new Error(`${label}: expected relative POSIX path, got ${JSON.stringify(relPath)}`);
  }
  const abs = resolve(baseDir, relPath);
  const rel = relative(baseDir, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label}: path escapes export directory: ${JSON.stringify(relPath)}`);
  }
  return abs;
}
function validatePlatformEntry(outputDir, platform, rawEntry, options) {
  if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) {
    throw new Error(`export validation: fileMetadata.${platform} must be an object`);
  }
  const entry = rawEntry;
  if (typeof entry.bundle !== "string" || entry.bundle.length === 0) {
    throw new Error(`export validation: fileMetadata.${platform}.bundle must be a non-empty string`);
  }
  const bundleAbs = assertPathInsideDir(outputDir, entry.bundle, `fileMetadata.${platform}.bundle`);
  if (!existsSync(bundleAbs)) {
    throw new Error(`export validation: missing ${platform} bundle at ${entry.bundle}`);
  }
  const bundleBytes = readFileSync(bundleAbs);
  if (bundleBytes.length === 0) {
    throw new Error(`export validation: ${platform} bundle at ${entry.bundle} is empty`);
  }
  const requireBytecode = options.expectBytecode ?? entry.bundle.endsWith(".hbc");
  if (requireBytecode && !hasHermesBytecodeMagic(bundleBytes)) {
    throw new Error(`export validation: ${platform} bundle at ${entry.bundle} does not have valid Hermes bytecode magic bytes`);
  }
  if (options.expectSourceMaps) {
    assertValidSourceMapV3(`${bundleAbs}.map`, `export validation (${platform})`);
  }
  if (!Array.isArray(entry.assets)) {
    throw new Error(`export validation: fileMetadata.${platform}.assets must be an array`);
  }
  const seen = /* @__PURE__ */ new Set();
  const assets = [];
  for (let i = 0; i < entry.assets.length; i++) {
    const rawAsset = entry.assets[i];
    if (typeof rawAsset !== "object" || rawAsset === null || typeof rawAsset.path !== "string" || typeof rawAsset.ext !== "string") {
      throw new Error(`export validation: fileMetadata.${platform}.assets[${i}] must have string path and ext`);
    }
    const match = ASSET_PATH_RE.exec(rawAsset.path);
    if (!match) throw new Error(`export validation: invalid asset path ${JSON.stringify(rawAsset.path)}`);
    if (!ASSET_EXT_RE.test(rawAsset.ext)) throw new Error(`export validation: invalid asset ext ${JSON.stringify(rawAsset.ext)}`);
    if (seen.has(rawAsset.path)) throw new Error(`export validation: duplicate asset path ${rawAsset.path} for ${platform}`);
    seen.add(rawAsset.path);
    const assetAbs = assertPathInsideDir(outputDir, rawAsset.path, `fileMetadata.${platform}.assets[${i}].path`);
    if (!existsSync(assetAbs)) throw new Error(`export validation: missing asset file ${rawAsset.path}`);
    const actualMd5 = md5Hex(readFileSync(assetAbs));
    if (actualMd5 !== match[1]) {
      throw new Error(`export validation: asset ${rawAsset.path} has MD5 ${actualMd5}, expected ${match[1]}`);
    }
    assets.push({ path: rawAsset.path, ext: rawAsset.ext });
  }
  return { bundle: entry.bundle, assets };
}
function validateAssetMapFile(outputDir, fileMetadata) {
  const assetMapPath = join(outputDir, "assetmap.json");
  if (!existsSync(assetMapPath)) throw new Error(`export validation: missing assetmap.json at ${assetMapPath}`);
  const parsed = JSON.parse(readFileSync(assetMapPath, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("export validation: assetmap.json must be a JSON object");
  }
  const knownFileHashes = /* @__PURE__ */ new Set();
  for (const [key, raw] of Object.entries(parsed)) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`export validation: assetmap.json[${JSON.stringify(key)}] must be an object`);
    }
    const item = raw;
    if (item.__packager_asset !== true) throw new Error(`export validation: assetmap.json[${key}] missing __packager_asset: true`);
    if (typeof item.hash !== "string" || item.hash !== key) throw new Error(`export validation: assetmap.json[${key}] hash mismatch`);
    if (typeof item.name !== "string" || typeof item.type !== "string") throw new Error(`export validation: assetmap.json[${key}] missing name/type`);
    if (typeof item.httpServerLocation !== "string" || !item.httpServerLocation.startsWith("/assets")) {
      throw new Error(`export validation: assetmap.json[${key}] invalid httpServerLocation`);
    }
    if (typeof item.fileSystemLocation !== "string") throw new Error(`export validation: assetmap.json[${key}] missing fileSystemLocation`);
    if (!Array.isArray(item.scales) || !Array.isArray(item.files) || !Array.isArray(item.fileHashes)) {
      throw new Error(`export validation: assetmap.json[${key}] scales/files/fileHashes must be arrays`);
    }
    if (item.scales.length !== item.files.length || item.files.length !== item.fileHashes.length) {
      throw new Error(`export validation: assetmap.json[${key}] scales/files/fileHashes length mismatch`);
    }
    for (const h of item.fileHashes) {
      if (typeof h === "string") knownFileHashes.add(h);
    }
  }
  for (const [platform, meta] of Object.entries(fileMetadata)) {
    for (const asset of meta?.assets ?? []) {
      const hash = ASSET_PATH_RE.exec(asset.path)?.[1];
      if (!hash || !knownFileHashes.has(hash)) {
        throw new Error(`export validation: asset ${asset.path} (${platform}) is missing from assetmap.json`);
      }
    }
  }
}
function validateExportDirectory(outputDir, options = {}) {
  const absDir = resolve(outputDir);
  const metadataPath = join(absDir, "metadata.json");
  if (!existsSync(metadataPath)) throw new Error(`export validation: missing metadata.json in ${absDir}`);
  let raw;
  try {
    raw = JSON.parse(readFileSync(metadataPath, "utf8"));
  } catch (error) {
    throw new Error(`export validation: invalid JSON in metadata.json: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("export validation: metadata.json must be a JSON object");
  }
  const obj = raw;
  if (obj.version !== 0) throw new Error(`export validation: metadata.json version must be 0, got ${JSON.stringify(obj.version)}`);
  if (obj.bundler !== "metro") throw new Error(`export validation: metadata.json bundler must be "metro", got ${JSON.stringify(obj.bundler)}`);
  if (typeof obj.fileMetadata !== "object" || obj.fileMetadata === null || Array.isArray(obj.fileMetadata)) {
    throw new Error("export validation: metadata.json fileMetadata must be an object");
  }
  const rawMeta = obj.fileMetadata;
  const keys = Object.keys(rawMeta);
  if (keys.length === 0) throw new Error("export validation: metadata.json fileMetadata has no platforms");
  const fileMetadata = {};
  for (const key of keys) {
    if (key !== "android" && key !== "ios") throw new Error(`export validation: unexpected platform ${JSON.stringify(key)} in metadata.json`);
    fileMetadata[key] = validatePlatformEntry(absDir, key, rawMeta[key], options);
  }
  for (const required of options.platforms ?? []) {
    if (!fileMetadata[required]) {
      throw new Error(`export validation: requested platform ${JSON.stringify(required)} missing from metadata.json`);
    }
  }
  if (options.expectAssetMap) validateAssetMapFile(absDir, fileMetadata);
  return { version: 0, bundler: "metro", fileMetadata };
}
function toAssetMapEntry(asset) {
  return {
    __packager_asset: true,
    fileSystemLocation: dirname(asset.canonicalPath),
    httpServerLocation: asset.httpServerLocation,
    ...asset.width !== void 0 ? { width: asset.width } : {},
    ...asset.height !== void 0 ? { height: asset.height } : {},
    scales: [...asset.scales],
    files: [...asset.files],
    hash: asset.hash,
    name: asset.name,
    type: asset.type,
    fileHashes: [...asset.fileHashes]
  };
}
async function exportNativeUpdate(options) {
  const root = resolve(options.root);
  const platforms = resolvePlatforms(options.platforms ?? ["android", "ios"]);
  const outputDir = resolve(root, options.outputDir ?? "dist");
  assertSafeOutputDir(root, outputDir);
  const dev = options.dev ?? false;
  const bytecode = options.bytecode ?? !dev;
  const minify = options.minify ?? !dev;
  const sourceMaps = options.sourceMaps ?? false;
  const dumpAssetmap = options.dumpAssetmap ?? false;
  const resetCache = (options.clear ?? false) || (options.resetCache ?? false);
  const stem = entryBundleStem(options.entryFile);
  const ext = bytecode ? "hbc" : "js";
  const stageRoot = mkdtempSync(join(tmpdir(), "expo-svelte-export-"));
  try {
    const staged = [];
    for (const platform of platforms) {
      const built = await buildNativeBundle({
        root,
        platform,
        dev,
        minify,
        bytecode,
        outDir: join(stageRoot, platform),
        entryFile: options.entryFile,
        resetCache,
        css: options.css,
        variant: options.variant,
        env: options.env
      });
      const bundleBytes = readFileSync(built.bundlePath);
      if (bytecode && !hasHermesBytecodeMagic(bundleBytes)) {
        throw new Error(`expo-svelte export: hermesc output for ${platform} is missing valid Hermes bytecode magic bytes`);
      }
      if (sourceMaps) assertValidSourceMapV3(built.sourcemapPath, `expo-svelte export (${platform})`);
      const bundleMd5 = md5Hex(bundleBytes);
      staged.push({
        platform,
        built,
        bundleBytes,
        bundleMd5,
        relativeBundlePath: `_expo/static/js/${platform}/${stem}-${bundleMd5}.${ext}`
      });
    }
    rmSync(outputDir, { recursive: true, force: true });
    mkdirSync(outputDir, { recursive: true });
    const fileMetadata = {};
    const assetMap = {};
    const copiedAssets = /* @__PURE__ */ new Set();
    const platformSummaries = {};
    for (const { platform, built, bundleBytes, relativeBundlePath } of staged) {
      const destBundlePath = join(outputDir, relativeBundlePath);
      mkdirSync(dirname(destBundlePath), { recursive: true });
      writeFileSync(destBundlePath, bundleBytes);
      let destMapPath;
      if (sourceMaps) {
        destMapPath = `${destBundlePath}.map`;
        copyFileSync(built.sourcemapPath, destMapPath);
      }
      const seenPlatformAssets = /* @__PURE__ */ new Set();
      const platformAssets = [];
      for (const asset of built.discoveredAssets) {
        if (!ASSET_EXT_RE.test(asset.type)) {
          throw new Error(`expo-svelte export: unsafe asset extension ${JSON.stringify(asset.type)} for ${asset.canonicalPath}`);
        }
        if (asset.files.length !== asset.fileHashes.length || asset.files.length !== asset.scales.length) {
          throw new Error(`expo-svelte export: asset ${asset.canonicalPath} has mismatched files/fileHashes/scales lengths`);
        }
        for (let i = 0; i < asset.files.length; i++) {
          const src = asset.files[i];
          const hash = asset.fileHashes[i];
          if (!src || !hash || !MD5_HEX_RE.test(hash)) {
            throw new Error(`expo-svelte export: asset ${asset.canonicalPath} has invalid file hash ${JSON.stringify(hash)}`);
          }
          const relPath = `assets/${hash}`;
          if (!seenPlatformAssets.has(relPath)) {
            seenPlatformAssets.add(relPath);
            platformAssets.push({ path: relPath, ext: asset.type });
          }
          if (!copiedAssets.has(hash)) {
            const destAssetPath = join(outputDir, relPath);
            mkdirSync(dirname(destAssetPath), { recursive: true });
            copyFileSync(src, destAssetPath);
            copiedAssets.add(hash);
          }
        }
        if (dumpAssetmap) assetMap[asset.hash] = toAssetMapEntry(asset);
      }
      fileMetadata[platform] = { bundle: relativeBundlePath, assets: platformAssets };
      platformSummaries[platform] = {
        platform,
        bundlePath: destBundlePath,
        relativeBundlePath,
        ...destMapPath ? { sourcemapPath: destMapPath } : {},
        bytecode,
        bundleBytes: bundleBytes.length,
        moduleCount: built.moduleCount,
        assetCount: platformAssets.length,
        totalMs: built.totalMs
      };
    }
    const metadata = { version: 0, bundler: "metro", fileMetadata };
    const metadataPath = join(outputDir, "metadata.json");
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}
`);
    let assetMapPath;
    if (dumpAssetmap) {
      assetMapPath = join(outputDir, "assetmap.json");
      writeFileSync(assetMapPath, `${JSON.stringify(assetMap, null, 2)}
`);
    }
    validateExportDirectory(outputDir, {
      platforms,
      expectBytecode: bytecode,
      expectSourceMaps: sourceMaps,
      expectAssetMap: dumpAssetmap
    });
    return {
      outputDir,
      metadataPath,
      ...assetMapPath ? { assetMapPath } : {},
      metadata,
      ...dumpAssetmap ? { assetMap } : {},
      platforms: platformSummaries
    };
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
}
function readNextValue(args, index, flag) {
  const value = args[index + 1];
  if (value === void 0 || value.startsWith("-")) {
    throw new Error(`expo-svelte export: ${flag} requires a value`);
  }
  return value;
}
function parseBooleanValue(flag, raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`expo-svelte export: ${flag} expects "true" or "false", got ${JSON.stringify(raw)}`);
}
function parseSourceMapsValue(raw) {
  if (raw === "true" || raw === "external") return true;
  if (raw === "false") return false;
  throw new Error(`expo-svelte export: --source-maps expects "true", "external", or "false", got ${JSON.stringify(raw)}`);
}
function parseExportArgs(args) {
  if (args.includes("--help") || args.includes("-h")) {
    return {
      help: true,
      platforms: ["android", "ios"],
      outputDir: "dist",
      clear: false,
      sourceMaps: false,
      dumpAssetmap: false,
      dev: false,
      bytecode: true,
      minify: true,
      resetCache: false
    };
  }
  const rawPlatforms = [];
  let outputDir = "dist";
  let clear = false;
  let sourceMaps = false;
  let dumpAssetmap = false;
  let dev = false;
  let bytecode;
  let minify;
  let rawEntry;
  let resetCache = false;
  let css;
  let variant;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--platform" || arg === "-p") {
      rawPlatforms.push(readNextValue(args, i, arg));
      i++;
    } else if (arg.startsWith("--platform=")) {
      rawPlatforms.push(arg.slice("--platform=".length));
    } else if (arg === "--output-dir") {
      outputDir = readNextValue(args, i, arg);
      i++;
    } else if (arg.startsWith("--output-dir=")) {
      outputDir = arg.slice("--output-dir=".length);
    } else if (arg === "--clear") {
      clear = true;
    } else if (arg === "--reset-cache") {
      resetCache = true;
    } else if (arg === "--source-maps") {
      const next = args[i + 1];
      if (next !== void 0 && !next.startsWith("-")) {
        sourceMaps = parseSourceMapsValue(next);
        i++;
      } else {
        sourceMaps = true;
      }
    } else if (arg.startsWith("--source-maps=")) {
      sourceMaps = parseSourceMapsValue(arg.slice("--source-maps=".length));
    } else if (arg === "--no-source-maps") {
      sourceMaps = false;
    } else if (arg === "--dump-sourcemap") {
      sourceMaps = true;
    } else if (arg === "--dump-assetmap") {
      dumpAssetmap = true;
    } else if (arg.startsWith("--dump-assetmap=")) {
      dumpAssetmap = parseBooleanValue("--dump-assetmap", arg.slice("--dump-assetmap=".length));
    } else if (arg === "--no-dump-assetmap") {
      dumpAssetmap = false;
    } else if (arg === "--dev") {
      const next = args[i + 1];
      if (next === "true" || next === "false") {
        dev = next === "true";
        i++;
      } else {
        dev = true;
      }
    } else if (arg.startsWith("--dev=")) {
      dev = parseBooleanValue("--dev", arg.slice("--dev=".length));
    } else if (arg === "--no-dev") {
      dev = false;
    } else if (arg === "--bytecode") {
      bytecode = true;
    } else if (arg.startsWith("--bytecode=")) {
      bytecode = parseBooleanValue("--bytecode", arg.slice("--bytecode=".length));
    } else if (arg === "--no-bytecode") {
      bytecode = false;
    } else if (arg === "--minify") {
      minify = true;
    } else if (arg.startsWith("--minify=")) {
      minify = parseBooleanValue("--minify", arg.slice("--minify=".length));
    } else if (arg === "--no-minify") {
      minify = false;
    } else if (arg === "--entry-file") {
      rawEntry = readNextValue(args, i, arg);
      i++;
    } else if (arg.startsWith("--entry-file=")) {
      rawEntry = arg.slice("--entry-file=".length);
    } else if (arg === "--css") {
      css = readNextValue(args, i, arg);
      i++;
    } else if (arg.startsWith("--css=")) {
      css = arg.slice("--css=".length);
    } else if (arg === "--variant") {
      variant = readNextValue(args, i, arg);
      i++;
    } else if (arg.startsWith("--variant=")) {
      variant = arg.slice("--variant=".length);
    } else {
      throw new Error(`expo-svelte export: unknown option ${JSON.stringify(arg)} (run \`expo-svelte export --help\` for usage)`);
    }
  }
  const entryFile = !rawEntry || rawEntry.includes(".virtual-metro-entry") || rawEntry.replaceAll("\\", "/").endsWith(".expo-svelte/entry.ts") ? void 0 : rawEntry;
  return {
    help: false,
    platforms: resolvePlatforms(rawPlatforms),
    outputDir,
    clear,
    sourceMaps,
    dumpAssetmap,
    dev,
    bytecode: bytecode ?? !dev,
    minify: minify ?? !dev,
    entryFile,
    resetCache,
    css,
    variant
  };
}
var EXPORT_USAGE = `Usage: expo-svelte export [options]

  Export Hermes bytecode bundles, hashed assets, and metadata.json for EAS Update
  (publish with \`eas update --skip-bundler\`).

  -p, --platform <android|ios|all>   Target platform(s). Default: all (repeatable)
  --output-dir <dir>                 Output directory. Default: dist
  --clear                            Clear the output directory and bundler cache before exporting
  --source-maps                      Write composed version-3 source maps beside each bundle
  --dump-assetmap                    Write assetmap.json with Metro-compatible asset metadata
  --dev                              Build in development mode (unminified JS unless --bytecode)
  --no-bytecode                      Emit plain JavaScript (.js) instead of Hermes bytecode (.hbc)
  --no-minify                        Disable bundle minification
  --entry-file <path>                Override the generated entry module
  --css <path>                       The app's Tailwind CSS entry file
  --variant <name>                   App variant (default: APP_VARIANT or "app")
  --reset-cache                      Ignore persistent transform caches`;
async function runExportCli(root, args) {
  const parsed = parseExportArgs(args);
  if (parsed.help) {
    console.log(EXPORT_USAGE);
    return 0;
  }
  const result = await exportNativeUpdate({
    root: resolve(root),
    platforms: parsed.platforms,
    outputDir: parsed.outputDir,
    clear: parsed.clear,
    sourceMaps: parsed.sourceMaps,
    dumpAssetmap: parsed.dumpAssetmap,
    dev: parsed.dev,
    bytecode: parsed.bytecode,
    minify: parsed.minify,
    entryFile: parsed.entryFile,
    resetCache: parsed.resetCache,
    css: parsed.css,
    variant: parsed.variant
  });
  const summary = parsed.platforms.map((platform) => {
    const info = result.platforms[platform];
    if (!info) return `${platform}: ?`;
    const sizeMB = (info.bundleBytes / 1048576).toFixed(2);
    return `${platform}: ${info.relativeBundlePath} (${sizeMB} MB · ${info.moduleCount} modules · ${info.assetCount} assets · ${Math.round(info.totalMs)}ms)`;
  }).join(" · ");
  console.log(`expo-svelte export -> ${result.outputDir} (${summary})`);
  return 0;
}
export {
  HERMES_BYTECODE_MAGIC,
  exportNativeUpdate,
  hasHermesBytecodeMagic,
  parseExportArgs,
  runExportCli,
  validateExportDirectory
};

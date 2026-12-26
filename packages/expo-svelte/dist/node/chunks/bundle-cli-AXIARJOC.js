import {
  buildNativeBundle
} from "./chunk-JWYOSVYI.js";
import "./chunk-7KYVV4WB.js";
import "./chunk-EQFXKVZB.js";
import "./chunk-G2WOYHQL.js";
import "./chunk-3ICEGNIU.js";
import "./chunk-RAGXMI4K.js";
import "./chunk-EQVVZR6Y.js";
import "./chunk-EWY66OED.js";
import "./chunk-RSNHFUUX.js";
import "./chunk-IR7J4VIG.js";
import "./chunk-W4VUWICT.js";
import "./chunk-VV3FTVYI.js";
import "./chunk-N4LYWA6A.js";

// src/vite-native/bundle-cli.ts
import { resolve } from "node:path";
function readFlagValue(args, name) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return void 0;
}
function readBoolFlag(args, name, defaultValue) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === name) {
      const next = args[i + 1];
      if (next === "true") return true;
      if (next === "false") return false;
      return true;
    }
    if (arg === `${name}=true`) return true;
    if (arg === `${name}=false`) return false;
    if (arg === `--no-${name.replace(/^--/, "")}`) return false;
  }
  return defaultValue;
}
async function runBundleCli(root, args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`Usage: expo-svelte bundle [options]

  Takes the flags of React Native's own bundle command, so Gradle and Xcode can run it.

  --platform <android|ios>     Default: android
  --dev <true|false>           Default: false
  --entry-file <path>          Default: the entry that expo-svelte generates
  --bundle-output <path>       Where to write the bundle
  --sourcemap-output <path>    Where to write the source map
  --assets-dest <dir>          Where to write images and fonts
  --minify <true|false>        Default: true, or false with --dev
  --bytecode                   Compile to Hermes bytecode. Default when --bundle-output ends with .hbc
  --reset-cache                Ignore what earlier builds cached
  --css <path>                 The app's CSS file
  --variant <name>             The variant of the app (default: APP_VARIANT, or "app")
  --report                     Write report.json with the size of each module`);
    return 0;
  }
  const rawPlatform = readFlagValue(args, "--platform") ?? "android";
  if (rawPlatform !== "android" && rawPlatform !== "ios") {
    throw new Error(`expo-svelte bundle: --platform must be "android" or "ios", got ${JSON.stringify(rawPlatform)}`);
  }
  const platform = rawPlatform;
  const dev = readBoolFlag(args, "--dev", false);
  const minify = readBoolFlag(args, "--minify", !dev);
  const bundleOutput = readFlagValue(args, "--bundle-output");
  const bytecode = readBoolFlag(args, "--bytecode", bundleOutput?.endsWith(".hbc") ?? false);
  const sourcemapOutput = readFlagValue(args, "--sourcemap-output");
  const assetsDest = readFlagValue(args, "--assets-dest");
  const resetCache = args.includes("--reset-cache");
  const css = readFlagValue(args, "--css");
  const variant = readFlagValue(args, "--variant");
  const report = args.includes("--report");
  const rawEntry = readFlagValue(args, "--entry-file");
  const entryFile = !rawEntry || rawEntry.includes(".virtual-metro-entry") || rawEntry.replaceAll("\\", "/").endsWith(".expo-svelte/entry.ts") ? void 0 : rawEntry;
  const result = await buildNativeBundle({
    root: resolve(root),
    platform,
    dev,
    minify,
    bytecode,
    bundleOutput,
    sourcemapOutput,
    assetsDest,
    resetCache,
    css,
    variant,
    report,
    entryFile
  });
  const sizeMB = ((bytecode ? result.hbcBytes : result.jsBytes) / 1048576).toFixed(2);
  console.log(
    `expo-svelte bundle (${platform} · ${bytecode ? "hbc" : "js"} · ${sizeMB} MB · ${result.moduleCount} modules · ${result.assetCount} assets · ${Math.round(result.totalMs)}ms) -> ${result.bundlePath}`
  );
  return 0;
}
export {
  runBundleCli
};

/**
 * Drop-in `expo-svelte bundle` command for React Native Gradle (`BundleHermesCTask`) and Xcode
 * (`react-native-xcode.sh`), replacing `expo export:embed` / Metro when Vite is the active bundler.
 *
 * Also exports `detectBundler(root, explicit)` so `expo-svelte dev|android|ios|build` automatically
 * select Vite 8 when a project has `expoSvelte` in `vite.config.*` and no `metro.config.*`.
 */
import { resolve } from "node:path";
import type { NativePlatform } from "../native-resolution.ts";
export { detectBundler, type BundlerKind } from "./detect-bundler.ts";
import { buildNativeBundle } from "./hermes.ts";

function readFlagValue(args: readonly string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function readBoolFlag(args: readonly string[], name: string, defaultValue: boolean): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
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

/**
 * Parses React Native / Expo `bundle` / `export:embed` CLI flags and emits the requested JS or `.hbc`
 * bundle, source map, and platform asset tree via Rolldown + `hermesc`.
 */
export async function runBundleCli(root: string, args: readonly string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`Usage: expo-svelte bundle [options]

  Drop-in React Native bundle command powered by Vite 8 / Rolldown + hermesc.

  --platform <android|ios>     Target platform (default: android)
  --dev <true|false>           Development mode (default: false)
  --entry-file <path>          Entry file (virtual entry used when omitted or .expo/.virtual-metro-entry)
  --bundle-output <path>       Output path for JS or .hbc bundle
  --sourcemap-output <path>    Output path for source map
  --assets-dest <dir>          Output directory for Android drawables or iOS assets
  --minify <true|false>        Minify JS output (default: !dev)
  --bytecode                   Compile directly to Hermes .hbc bytecode with hermesc
  --reset-cache                Ignore disk transform caches
  --css <path>                 App CSS entry file for Tailwind 4 native classes
  --variant <name>             App variant (default: APP_VARIANT or "app")
  --report                     Emit report.json with module sizes and timings`);
    return 0;
  }

  const rawPlatform = readFlagValue(args, "--platform") ?? "android";
  if (rawPlatform !== "android" && rawPlatform !== "ios") {
    throw new Error(`expo-svelte bundle: --platform must be "android" or "ios", got ${JSON.stringify(rawPlatform)}`);
  }
  const platform: NativePlatform = rawPlatform;
  const dev = readBoolFlag(args, "--dev", false);
  const minify = readBoolFlag(args, "--minify", !dev);
  // Gradle's BundleHermesCTask runs hermesc itself on `--bundle-output` unless `--bytecode` is explicitly requested.
  const bundleOutput = readFlagValue(args, "--bundle-output");
  const bytecode = readBoolFlag(args, "--bytecode", bundleOutput?.endsWith(".hbc") ?? false);
  const sourcemapOutput = readFlagValue(args, "--sourcemap-output");
  const assetsDest = readFlagValue(args, "--assets-dest");
  const resetCache = args.includes("--reset-cache");
  const css = readFlagValue(args, "--css");
  const variant = readFlagValue(args, "--variant");
  const report = args.includes("--report");

  const rawEntry = readFlagValue(args, "--entry-file");
  // Expo / RN Gradle passes `.expo/.virtual-metro-entry.js` or `.expo-svelte/entry.ts` -> use our clean virtual entry.
  const entryFile =
    !rawEntry
    || rawEntry.includes(".virtual-metro-entry")
    || rawEntry.replaceAll("\\", "/").endsWith(".expo-svelte/entry.ts")
      ? undefined
      : rawEntry;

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
    entryFile,
  });

  const sizeMB = ((bytecode ? result.hbcBytes : result.jsBytes) / 1_048_576).toFixed(2);
  console.log(
    `expo-svelte bundle (${platform} · ${bytecode ? "hbc" : "js"} · ${sizeMB} MB · ${result.moduleCount} modules · ${result.assetCount} assets · ${Math.round(result.totalMs)}ms) -> ${result.bundlePath}`,
  );
  return 0;
}

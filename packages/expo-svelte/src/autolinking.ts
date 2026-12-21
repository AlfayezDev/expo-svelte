/**
 * `expo-svelte android-autolinking <command...>` and `expo-svelte ios-autolinking <command...>`: run React Native's
 * autolinking config command (the one `settings.gradle` gives `autolinkLibrariesFromCommand` and the Podfile gives
 * `use_native_modules!`, Expo's `react-native-config`) and on Android relink the Nitro modules' packages so that their
 * native libraries load after startup instead of during it.
 *
 * Each package below exists only to load its module's library, from a static initializer, which `PackageList` runs on
 * the main thread while the host is being built (7 ms of a cold start on the Galaxy A16). Linked instead:
 * `DeferredNitroPackage`, which registers the library, and around Nitro's own package `NitroGate`, which loads what is
 * registered before Nitro is installed in JavaScript (`DeferredLibraries.kt`, svelte-core).
 */
import { spawnSync } from "node:child_process";

type LinkPlatform = "android" | "ios";

type AndroidDependency = { packageImportPath?: string | null; packageInstance?: string | null; [key: string]: unknown };
type Dependency = { platforms?: { android?: AndroidDependency | null; [platform: string]: unknown }; [key: string]: unknown };
export type AutolinkingConfig = { dependencies?: Record<string, Dependency>; [key: string]: unknown };

type Linked = { packageImportPath: string; packageInstance: string };

const core = "expo.modules.sveltecore";

/** The packages that load a native library and nothing else, as autolinking links them, and the library each one loads. */
export const deferredNitroPackages: Readonly<Record<string, Linked & { library: string }>> = {
  "react-native-mmkv": { packageImportPath: "import com.margelo.nitro.mmkv.NitroMmkvPackage;", packageInstance: "new NitroMmkvPackage()", library: "NitroMmkv" },
  "react-native-quick-crypto": { packageImportPath: "import com.margelo.nitro.quickcrypto.QuickCryptoPackage;", packageInstance: "new QuickCryptoPackage()", library: "QuickCrypto" },
};

/** Nitro's own package, as autolinking links it. */
export const nitroPackage = { name: "react-native-nitro-modules", packageImportPath: "import com.margelo.nitro.NitroModulesPackage;", packageInstance: "new NitroModulesPackage()" } as const;

/**
 * The relinked packages. React Native's `PackageList` generator puts the full name of the imported class wherever its short name stands in the
 * instance (`\bName\b`), so an instance names the imported class by its short name and every other class in full.
 */
export function relinkedPackage(name: string): Linked | undefined {
  const deferred = deferredNitroPackages[name];
  if (deferred) return { packageImportPath: `import ${core}.DeferredNitroPackage;`, packageInstance: `new DeferredNitroPackage("${deferred.library}")` };
  if (name === nitroPackage.name) return { packageImportPath: `import ${core}.NitroGate;`, packageInstance: "new NitroGate(new com.margelo.nitro.NitroModulesPackage())" };
  return undefined;
}

const linkedAsDefault = (android: AndroidDependency | null | undefined, linked: Linked): android is AndroidDependency =>
  android != null && android.packageImportPath === linked.packageImportPath && android.packageInstance === linked.packageInstance;

/** The config with the deferred packages and Nitro's relinked, when Nitro's package and at least one of them are linked as autolinking links them. */
export function deferNitroLibraries(config: AutolinkingConfig): AutolinkingConfig {
  const dependencies = config.dependencies ?? {};
  if (!linkedAsDefault(dependencies[nitroPackage.name]?.platforms?.android, nitroPackage)) return config;
  const deferred = Object.keys(deferredNitroPackages).filter((name) => linkedAsDefault(dependencies[name]?.platforms?.android, deferredNitroPackages[name]!));
  if (deferred.length === 0) return config;
  const relinked = { ...dependencies };
  for (const name of [...deferred, nitroPackage.name]) {
    const dependency = dependencies[name]!;
    relinked[name] = { ...dependency, platforms: { ...dependency.platforms, android: { ...dependency.platforms!.android, ...relinkedPackage(name) } } };
  }
  return { ...config, dependencies: relinked };
}

/** The `--link <name>` / `--no-fabric` options in front of the config command, and the command that follows them. */
export function splitLinks(argv: readonly string[]): { link: string[]; command: string[]; fabric?: boolean } {
  const link: string[] = [];
  let fabric = true;
  let index = 0;
  while (index < argv.length) {
    if (argv[index] === "--link") {
      const name = argv[index + 1];
      if (name === undefined) break;
      link.push(name);
      index += 2;
    } else if (argv[index] === "--no-fabric") {
      fabric = false;
      index += 1;
    } else {
      break;
    }
  }
  const command = argv.slice(index);
  return fabric ? { link, command } : { link, command, fabric: false };
}

/**
 * Runs the config command in `given`, and prints its JSON with `transform` applied; its standard error and its exit
 * status are its own. Output that is not a JSON object is printed verbatim.
 */
function runAutolinking(name: string, platform: LinkPlatform, given: readonly string[], transform: (config: AutolinkingConfig) => AutolinkingConfig): number {
  const { command } = splitLinks(given);
  const [program, ...args] = command;
  if (!program) {
    console.error(`expo-svelte ${name}: no command (${platform === "android" ? "settings.gradle" : "the Podfile"} gives it React Native's config command)`);
    return 2;
  }
  const result = spawnSync(program, args, { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024 });
  if (result.error) {
    console.error(`expo-svelte ${name}: could not run ${program}: ${result.error.message}`);
    return 1;
  }
  if (result.status !== 0) {
    process.stdout.write(result.stdout);
    return result.status ?? 1;
  }
  let config: unknown;
  try {
    config = JSON.parse(result.stdout);
  } catch {
    process.stdout.write(result.stdout);
    return 0;
  }
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    process.stdout.write(result.stdout);
    return 0;
  }
  process.stdout.write(JSON.stringify(transform(config as AutolinkingConfig)));
  return 0;
}

/** `expo-svelte android-autolinking`: the autolinking config with Nitro libraries deferred. */
export const runAndroidAutolinking = (command: readonly string[]): number => runAutolinking("android-autolinking", "android", command, deferNitroLibraries);

/** `expo-svelte ios-autolinking`: passthrough wrapper around React Native's autolinking config command. */
export const runIosAutolinking = (command: readonly string[]): number => runAutolinking("ios-autolinking", "ios", command, (config) => config);

import {
  VendoredCollision,
  linkVendored
} from "./chunk-APA3N3RT.js";
import "./chunk-VV3FTVYI.js";

// src/autolinking.ts
import { spawnSync } from "node:child_process";
var core = "expo.modules.sveltecore";
var deferredNitroPackages = {
  "react-native-mmkv": { packageImportPath: "import com.margelo.nitro.mmkv.NitroMmkvPackage;", packageInstance: "new NitroMmkvPackage()", library: "NitroMmkv" },
  "react-native-quick-crypto": { packageImportPath: "import com.margelo.nitro.quickcrypto.QuickCryptoPackage;", packageInstance: "new QuickCryptoPackage()", library: "QuickCrypto" }
};
var nitroPackage = { name: "react-native-nitro-modules", packageImportPath: "import com.margelo.nitro.NitroModulesPackage;", packageInstance: "new NitroModulesPackage()" };
function relinkedPackage(name) {
  const deferred = deferredNitroPackages[name];
  if (deferred) return { packageImportPath: `import ${core}.DeferredNitroPackage;`, packageInstance: `new DeferredNitroPackage("${deferred.library}")` };
  if (name === nitroPackage.name) return { packageImportPath: `import ${core}.NitroGate;`, packageInstance: "new NitroGate(new com.margelo.nitro.NitroModulesPackage())" };
  return void 0;
}
var linkedAsDefault = (android, linked) => android != null && android.packageImportPath === linked.packageImportPath && android.packageInstance === linked.packageInstance;
function deferNitroLibraries(config) {
  const dependencies = config.dependencies ?? {};
  if (!linkedAsDefault(dependencies[nitroPackage.name]?.platforms?.android, nitroPackage)) return config;
  const deferred = Object.keys(deferredNitroPackages).filter((name) => linkedAsDefault(dependencies[name]?.platforms?.android, deferredNitroPackages[name]));
  if (deferred.length === 0) return config;
  const relinked = { ...dependencies };
  for (const name of [...deferred, nitroPackage.name]) {
    const dependency = dependencies[name];
    relinked[name] = { ...dependency, platforms: { ...dependency.platforms, android: { ...dependency.platforms.android, ...relinkedPackage(name) } } };
  }
  return { ...config, dependencies: relinked };
}
function splitLinks(argv) {
  const link = [];
  let fabric = true;
  let index = 0;
  while (index < argv.length) {
    if (argv[index] === "--link") {
      const name = argv[index + 1];
      if (name === void 0) break;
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
function runAutolinking(name, platform, given, transform) {
  const { link, fabric, command } = splitLinks(given);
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
  let config;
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
  try {
    process.stdout.write(JSON.stringify(transform(linkVendored(config, platform, void 0, link, { fabric: fabric !== false }))));
  } catch (error) {
    if (!(error instanceof VendoredCollision)) throw error;
    console.error(`expo-svelte ${name}: ${error.message}`);
    return 1;
  }
  return 0;
}
var runAndroidAutolinking = (command) => runAutolinking("android-autolinking", "android", command, deferNitroLibraries);
var runIosAutolinking = (command) => runAutolinking("ios-autolinking", "ios", command, (config) => config);
export {
  deferNitroLibraries,
  deferredNitroPackages,
  nitroPackage,
  relinkedPackage,
  runAndroidAutolinking,
  runIosAutolinking,
  splitLinks
};

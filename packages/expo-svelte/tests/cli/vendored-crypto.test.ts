import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { withPlugins } from "@expo/config-plugins";
import { type AutolinkingConfig, deferNitroLibraries, deferredNitroPackages, nitroPackage } from "../../src/autolinking.ts";
import expoPlugin, { applyGradleSodium, applyPodfileSodium, applyPodfileVendoredLinking } from "../../src/expo.ts";
import { createProject } from "../support/project.ts";

/**
 * Optional `react-native-quick-crypto` integration: Nitro startup deferral on Android when installed, and the `sodiumEnabled`
 * option on `expo-svelte`'s config plugin.
 */
const require = createRequire(import.meta.url);
const quickCryptoRoot = dirname(require.resolve("react-native-quick-crypto/package.json"));
const nitroRoot = dirname(require.resolve("react-native-nitro-modules/package.json"));
const readQuickCrypto = (path: string) => readFileSync(join(quickCryptoRoot, path), "utf8");
const readNitro = (path: string) => readFileSync(join(nitroRoot, path), "utf8");

function platformOf<Fields>(config: AutolinkingConfig, name: string, platform: "android" | "ios"): Fields {
  const found = config.dependencies?.[name]?.platforms?.[platform];
  if (found === undefined || found === null) throw new Error(`the config has no ${platform} entry for ${name}`);
  return found as Fields;
}

const projects: { remove(): void }[] = [];
afterAll(() => { for (const project of projects) project.remove(); });
function app(dependencies: Record<string, string> = {}) {
  const project = createProject({ "package.json": JSON.stringify({ name: "app", dependencies: { "expo-svelte": "*", ...dependencies } }) }, "vendored-crypto-");
  projects.push(project);
  return project.directory;
}

describe("quick-crypto stays deferred on Android when installed beside react-native-nitro-modules", () => {
  test("quick-crypto's Gradle project, CMake and pod ask for the installed Nitro runtime (`react-native-nitro-modules`)", () => {
    expect(readQuickCrypto("android/build.gradle")).toContain('implementation project(":react-native-nitro-modules")');
    expect(readQuickCrypto("nitrogen/generated/android/QuickCrypto+autolinking.cmake")).toContain("react-native-nitro-modules::NitroModules");
    expect(readQuickCrypto("nitrogen/generated/ios/QuickCrypto+autolinking.rb")).toContain('spec.dependency "NitroModules"');
    expect(readNitro("NitroModules.podspec")).toContain('s.name         = "NitroModules"');
    expect(existsSync(join(nitroRoot, "android/build.gradle"))).toBe(true);
    expect(JSON.parse(readQuickCrypto("package.json")).peerDependencies).toMatchObject({ "react-native-nitro-modules": expect.any(String), "react-native-quick-base64": expect.any(String) });
  });

  test("deferredNitroPackages defers quick-crypto and gates NitroModules on Android", () => {
    const config: AutolinkingConfig = {
      root: app(),
      dependencies: {
        "react-native-nitro-modules": {
          root: nitroRoot,
          name: "react-native-nitro-modules",
          platforms: { android: { sourceDir: join(nitroRoot, "android"), packageImportPath: nitroPackage.packageImportPath, packageInstance: nitroPackage.packageInstance } },
        },
        "react-native-quick-crypto": {
          root: quickCryptoRoot,
          name: "react-native-quick-crypto",
          platforms: { android: { sourceDir: join(quickCryptoRoot, "android"), packageImportPath: deferredNitroPackages["react-native-quick-crypto"]!.packageImportPath, packageInstance: deferredNitroPackages["react-native-quick-crypto"]!.packageInstance } },
        },
      },
    };
    const relinked = deferNitroLibraries(config);
    expect(platformOf<{ packageInstance?: string }>(relinked, "react-native-quick-crypto", "android").packageInstance).toBe('new DeferredNitroPackage("QuickCrypto")');
    expect(platformOf<{ packageInstance?: string }>(relinked, "react-native-nitro-modules", "android").packageInstance).toBe("new NitroGate(new com.margelo.nitro.NitroModulesPackage())");
    expect(readQuickCrypto("android/src/main/java/com/margelo/nitro/quickcrypto/QuickCryptoPackage.java")).toContain('private static final String TAG = "QuickCrypto";');
  });

  const node = Bun.which("node");

  test.skipIf(!node)("android-autolinking defers installed quick-crypto from sources and from dist/node/cli.js", () => {
    const executable = node ?? "node";
    const input: AutolinkingConfig = {
      root: app(),
      dependencies: {
        "react-native-nitro-modules": {
          root: nitroRoot,
          name: "react-native-nitro-modules",
          platforms: { android: { sourceDir: join(nitroRoot, "android"), packageImportPath: nitroPackage.packageImportPath, packageInstance: nitroPackage.packageInstance } },
        },
        "react-native-quick-crypto": {
          root: quickCryptoRoot,
          name: "react-native-quick-crypto",
          platforms: { android: { sourceDir: join(quickCryptoRoot, "android"), packageImportPath: deferredNitroPackages["react-native-quick-crypto"]!.packageImportPath, packageInstance: deferredNitroPackages["react-native-quick-crypto"]!.packageInstance } },
        },
      },
    };
    const printing = [executable, "-e", `process.stdout.write(JSON.stringify(${JSON.stringify(input)}))`];
    for (const cli of [resolve(import.meta.dirname, "../../src/cli.ts"), resolve(import.meta.dirname, "../../dist/node/cli.js")]) {
      const result = Bun.spawnSync([executable, cli, "android-autolinking", ...printing], { cwd: import.meta.dirname });
      expect([cli, result.exitCode]).toEqual([cli, 0]);
      const printed = JSON.parse(result.stdout.toString()) as AutolinkingConfig;
      expect(platformOf<{ packageInstance: string }>(printed, "react-native-quick-crypto", "android").packageInstance).toBe('new DeferredNitroPackage("QuickCrypto")');
      expect(platformOf<{ packageInstance: string }>(printed, "react-native-nitro-modules", "android").packageInstance).toBe("new NitroGate(new com.margelo.nitro.NitroModulesPackage())");
    }
  });
});

describe("`sodiumEnabled`, the option of quick-crypto's Expo plugin that moved into the library's", () => {
  const podfile = [
    "require File.join(File.dirname(`node --print \"require.resolve('expo/package.json')\"`), \"scripts/autolinking\")",
    "platform :ios, '16.4'",
    "target 'App' do",
    "  use_expo_modules!",
    "  config_command = ['npx', 'expo-modules-autolinking', 'react-native-config', '--json', '--platform', 'ios']",
    "  config = use_native_modules!(config_command)",
    "end",
    "",
  ].join("\n");

  test("iOS: `ENV['SODIUM_ENABLED'] = '1'` goes before everything else in a marked block, as quick-crypto's plugin wrote it, and is written again or taken out on every prebuild", () => {
    const on = applyPodfileSodium(podfile, true);
    expect(on.split("\n").slice(0, 3)).toEqual(["# Svelte native: libsodium for react-native-quick-crypto (generated, do not edit)", "ENV['SODIUM_ENABLED'] = '1'", "# Svelte native: end of libsodium"]);
    expect(on.slice(on.indexOf("require File.join"))).toBe(podfile);
    expect(applyPodfileSodium(on, true)).toBe(on);
    expect(on.match(/SODIUM_ENABLED/g)).toHaveLength(1);
    expect(applyPodfileSodium(on, false)).toBe(podfile);
    expect(applyPodfileSodium(podfile, false)).toBe(podfile);
    expect(applyPodfileSodium(`# mine\n${on}`, false)).toBe(`# mine\n${podfile}`);
  });

  test("Android: `sodiumEnabled=true` is a property of gradle.properties, once, and the plugin owns it: it goes when the option is off, and the app's other properties are untouched", () => {
    const properties = [{ type: "comment" as const, value: "mine" }, { type: "property" as const, key: "org.gradle.jvmargs", value: "-Xmx2g" }];
    const on = applyGradleSodium(properties, true);
    expect(on).toEqual([...properties, { type: "property", key: "sodiumEnabled", value: "true" }]);
    expect(applyGradleSodium(on, true)).toEqual(on);
    expect(applyGradleSodium([...properties, { type: "property", key: "sodiumEnabled", value: "false" }], true)).toEqual(on);
    expect(applyGradleSodium(on, false)).toEqual(properties);
    expect(applyGradleSodium(properties, false)).toEqual(properties);
  });

  async function prebuilt(options: object | undefined) {
    const root = app();
    const config = withPlugins({ name: "a", slug: "a", android: { package: "io.e.a" }, ios: { bundleIdentifier: "io.e.a" }, _internal: { projectRoot: root } }, [[expoPlugin, options]]);
    const mods = config.mods as Record<string, Record<string, (config: object) => Promise<{ modResults: unknown }>>>;
    const run = async (platform: "android" | "ios", mod: string, modResults: unknown) => (await mods[platform]?.[mod]?.({ ...config, modRequest: { projectRoot: root, platformProjectRoot: root, platform, modName: mod, introspect: false }, modResults }))?.modResults;
    return {
      podfile: ((await run("ios", "podfile", { path: join(root, "Podfile"), language: "rb", contents: podfile })) as { contents: string }).contents,
      gradle: (await run("android", "gradleProperties", [{ type: "property", key: "org.gradle.daemon", value: "true" }])) as { type: string; key?: string; value?: string }[],
    };
  }

  test("through the plugin: with `sodiumEnabled: true` both files get it, without the option (or with false) neither does, and a Podfile and properties that had it lose it", async () => {
    const on = await prebuilt({ sodiumEnabled: true });
    expect(on.podfile).toContain("ENV['SODIUM_ENABLED'] = '1'");
    expect(on.podfile.indexOf("ENV['SODIUM_ENABLED']")).toBeLessThan(on.podfile.indexOf("require File.join"));
    expect(on.podfile).toContain("'ios-autolinking'");
    expect(on.gradle.filter((item) => item.key === "sodiumEnabled")).toEqual([{ type: "property", key: "sodiumEnabled", value: "true" }]);
    expect(on.gradle.find((item) => item.key === "org.gradle.daemon")).toEqual({ type: "property", key: "org.gradle.daemon", value: "true" });
    for (const options of [undefined, {}, { sodiumEnabled: false }]) {
      const off = await prebuilt(options);
      expect(off.podfile).not.toContain("SODIUM_ENABLED");
      expect(off.gradle.filter((item) => item.key === "sodiumEnabled")).toEqual([]);
    }
    expect(applyPodfileVendoredLinking(applyPodfileSodium(applyPodfileSodium(podfile, true), true)).match(/SODIUM_ENABLED/g)).toHaveLength(1);
  });

  test("an option that is not true or false stops the prebuild, naming it", () => {
    for (const value of ["yes", 1, null, {}]) {
      expect(() => withPlugins({ name: "a", slug: "a", _internal: { projectRoot: app() } }, [[expoPlugin, { sodiumEnabled: value }]])).toThrow("sodiumEnabled must be true or false");
    }
  });

  test("quick-crypto's other plugin step is not carried, and the facts that make that safe hold: it set iOS 16.4 on every pod (for Xcode 16.x with pods built for 15.1), and the library's pod and ExpoModulesCore need 16.4 already", () => {
    const forced = "16.4";
    expect(readFileSync(resolve(import.meta.dirname, "../../native/svelte-core/ios/SvelteCore.podspec"), "utf8")).toContain(`s.platforms      = { :ios => '${forced}' }`);
    const core = resolve(import.meta.dirname, "../../../../node_modules/expo-modules-core/ExpoModulesCore.podspec");
    if (existsSync(core)) expect(readFileSync(core, "utf8")).toMatch(new RegExp(`:ios => '${forced.replace(".", "\\.")}'`));
    expect(readQuickCrypto("QuickCrypto.podspec")).toContain("min_ios_version_supported");
  });
});

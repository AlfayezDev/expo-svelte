import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { headlessExcludedPackages } from "../../../src/expo.ts";

// The Kotlin and Swift modules and the TypeScript client share a contract that no compiler checks across languages:
// the module name, its constants and functions, and how each platform finds its launch hook. These tests pin it.
const app = resolve(import.meta.dirname, "../../../../../apps/qa");
const module = resolve(import.meta.dirname, "../../../native/svelte-core");
const read = (path: string) => readFileSync(join(module, path), "utf8");
const kotlin = (file: string) => read(`android/src/main/java/expo/modules/svelteupdates/${file}`);
const names = (source: string, kind: "Constant" | "AsyncFunction") => [...source.matchAll(new RegExp(`${kind}\\("(\\w+)"\\)`, "g"))].map((match) => match[1] ?? "").sort();

const nativeType = readFileSync(resolve(import.meta.dirname, "../../../src/updates/native.ts"), "utf8").split("export type SvelteUpdatesNative = {")[1]?.split("\n};")[0] ?? "";
const typeScriptConstants = [...nativeType.matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1] ?? "").sort();
const typeScriptFunctions = [...nativeType.matchAll(/^ {2}(\w+)\(/gm)].map((match) => match[1] ?? "").sort();

describe("native module contract", () => {
  test("Android and iOS expose the constants and functions the client declares", () => {
    // The lists are read from the TypeScript declaration by a pattern: a declaration that reads as empty would make the comparisons below pass for nothing.
    expect(typeScriptConstants.length).toBeGreaterThan(5);
    expect(typeScriptFunctions).toContain("downloadAsset");
    const swift = read("ios/updates/SvelteUpdatesModule.swift");
    const android = kotlin("SvelteUpdatesModule.kt");
    expect(names(android, "Constant")).toEqual(typeScriptConstants);
    expect(names(swift, "Constant")).toEqual(typeScriptConstants);
    expect(names(android, "AsyncFunction")).toEqual(typeScriptFunctions);
    expect(names(swift, "AsyncFunction")).toEqual(typeScriptFunctions);
    expect(android).toContain('Name("SvelteUpdates")');
    expect(swift).toContain('Name("SvelteUpdates")');
  });
  test("both platforms read and write the same store layout", () => {
    for (const source of [kotlin("UpdateStore.kt"), read("ios/updates/UpdateStore.swift")]) {
      for (const field of ["clientId", "buildTime", "embeddedCreatedAt", "pending", "failedIds", "serverDefinedHeaders", "manifestFilters", "updates"]) expect(source).toContain(`"${field}"`);
    }
    expect(kotlin("UpdateStore.kt")).toContain('"index.android.bundle"');
    expect(read("ios/updates/UpdateStore.swift")).toContain('"main.jsbundle"');
  });
  test("both platforms sync a download before it gets its name, and trust an asset in place only after it hashes to the manifest's", () => {
    const android = kotlin("Http.kt");
    const swift = read("ios/updates/Http.swift");
    // The Kotlin side is run by `../updates-store.test.ts`; the Swift side is compiled only on the Mac, so its order is pinned here.
    expect(android.indexOf("fd.sync()")).toBeGreaterThan(-1);
    expect(android.indexOf("fd.sync()")).toBeLessThan(android.indexOf("renameTo"));
    expect(swift.indexOf("synchronize()")).toBeGreaterThan(-1);
    expect(swift.indexOf("synchronize()")).toBeLessThan(swift.indexOf(".moveItem(at: temporary"));
    expect(kotlin("SvelteUpdatesModule.kt")).toContain("Http.ensure(");
    expect(read("ios/updates/SvelteUpdatesModule.swift")).toContain("Http.ensure(");
    expect(kotlin("SvelteUpdatesModule.kt")).not.toContain("Http.sha256(");
    expect(read("ios/updates/SvelteUpdatesModule.swift")).not.toContain("Http.sha256(");
  });
  test("the config keys are the ones Expo's config plugin writes", () => {
    const keys = ["ENABLED", "EXPO_UPDATE_URL", "EXPO_RUNTIME_VERSION", "UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY", "EXPO_UPDATES_CHECK_ON_LAUNCH", "EXPO_UPDATES_LAUNCH_WAIT_MS", "HAS_EMBEDDED_UPDATE"];
    const android = kotlin("UpdatesConfig.kt");
    for (const key of keys) expect(android).toContain(`"${key}"`);
    const ios = read("ios/updates/UpdatesConfig.swift");
    for (const key of ["EXUpdatesEnabled", "EXUpdatesURL", "EXUpdatesRuntimeVersion", "EXUpdatesRequestHeaders", "EXUpdatesCheckOnLaunch", "EXUpdatesLaunchWaitMs", "EXUpdatesHasEmbeddedUpdate"]) expect(ios).toContain(`"${key}"`);
  });
});

describe("launch hooks", () => {
  test("the package's module config registers the module and the iOS bundle handler", () => {
    const config = JSON.parse(readFileSync(join(module, "../../expo-module.config.json"), "utf8")) as { android: { projects: { name: string; path: string; modules: string[] }[] }; apple: { podspecPath: string[]; modules: string[]; reactDelegateHandlers: string[] } };
    expect(config.android.projects.find((project) => project.name === "svelte-core")?.path).toBe("native/svelte-core/android");
    expect(config.android.projects.find((project) => project.name === "svelte-core")?.modules).toContain("expo.modules.svelteupdates.SvelteUpdatesModule");
    expect(config.apple.podspecPath).toContain("native/svelte-core/SvelteCore.podspec");
    expect(config.apple.modules).toContain("SvelteUpdatesModule");
    expect(config.apple.reactDelegateHandlers).toEqual(["SvelteUpdatesReactDelegateHandler"]);
    expect(read("ios/updates/Launch.swift")).toContain("public final class SvelteUpdatesReactDelegateHandler: ExpoReactDelegateHandler");
  });
  test("Expo autolinking finds the Android bundle handler: a *Package file that imports expo.modules.core.interfaces.Package", () => {
    const source = kotlin("SvelteUpdatesPackage.kt");
    // The same two checks `expo-modules-autolinking` makes before it adds a class to `ExpoModulesPackageList`.
    expect(source).toMatch(/\bimport\s+expo\.modules\.core\.(interfaces\.Package|BasePackage)\b/);
    expect(source).toMatch(/^package expo\.modules\.svelteupdates$/m);
    expect(source).toContain("class SvelteUpdatesPackage : Package");
    expect(source).toContain("override fun getJSBundleFile(useDeveloperSupport: Boolean)");
  });
  test("the module stays autolinked: it is not on the headless exclusion list", () => {
    // `expo-updates` itself is excluded on purpose: it is a devDependency only so that `eas update` runs; the engine ships its own module.
    expect(headlessExcludedPackages.filter((name) => /svelte-updates|updates/.test(name))).toEqual(["expo-updates", "expo-updates-interface"]);
    expect(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).expo.autolinking.exclude).not.toContain("svelte-updates");
  });
});

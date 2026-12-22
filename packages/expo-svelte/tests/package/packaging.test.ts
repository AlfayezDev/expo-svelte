import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const manifest = JSON.parse(read("package.json")) as {
  files: string[];
  exports: Record<string, string | Record<string, string>>;
  bin: Record<string, string>;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};
const entryFiles = [...Object.values(manifest.exports).flatMap((target) => (typeof target === "string" ? [target] : Object.values(target))), ...Object.values(manifest.bin)];
const config = JSON.parse(read("expo-module.config.json")) as {
  platforms: string[];
  android: { projects: { name: string; path: string; modules: string[] }[] };
  apple: { podspecPath: string[]; swiftModuleName: string[]; modules: string[]; appDelegateSubscribers: string[]; reactDelegateHandlers: string[] };
};

function filesUnder(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return ["build", ".cxx", ".gradle", "Pods"].includes(entry.name) ? [] : filesUnder(path);
    return [path];
  });
}

describe("the manifest holds nothing that only resolves inside this repository", () => {
  test("no file:, link:, workspace: or catalog: specifier is installed by a dependent, and svelte is a peer (zero react peer)", () => {
    for (const group of [manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies ?? {}])
      for (const [name, spec] of Object.entries(group)) expect([name, /^(file|link|workspace|catalog):/.test(spec)]).toEqual([name, false]);
    expect(Object.keys(manifest.dependencies)).not.toContain("svelte");
    expect(manifest.peerDependencies.svelte).toBe("5.61.0");
    expect(manifest.peerDependencies.react).toBeUndefined();
  });

  test("the entries are in the package, and package.json is an entry", () => {
    expect(manifest.exports["./package.json"]).toBe("./package.json");
    for (const target of entryFiles) expect([target, existsSync(join(root, target))]).toEqual([target, true]);
  });

  test("the config plugin is reachable by app.plugin.js and ./app.plugin; ./expo is absent", () => {
    expect(manifest.exports["./expo"]).toBeUndefined();
    expect(manifest.exports["./app.plugin"]).toEqual({ "expo-svelte-source": "./src/expo.ts", types: "./dist/types/expo.d.ts", default: "./app.plugin.js" });
    expect(manifest.exports["./app.plugin.js"]).toBe("./app.plugin.js");
    expect(manifest.files).toContain("dist/node");
    expect(manifest.files).toContain("dist/types");
    expect(manifest.files).toContain("app.plugin.js");
    expect(read("app.plugin.js")).toContain('from "./dist/node/expo.cjs"');
    expect([existsSync(join(root, "dist/node/expo.cjs")), existsSync(join(root, "src/expo.ts"))]).toEqual([true, true]);
  });

  test("optional peers are SvelteKit, Vite, Tailwind, and Babel; all seven unpatched core native libs are direct dependencies (no Reanimated/RNGH/Worklets/SVG)", () => {
    for (const name of ["expo-constants", "react-native-live-direction", "hermes-intl", "react-native-mmkv", "react-native-nitro-modules", "react-native-quick-crypto", "react-native-quick-base64"]) {
      expect([name, Boolean(manifest.dependencies[name]), manifest.peerDependencies[name]]).toEqual([name, true, undefined]);
    }
    for (const evicted of ["react-native-reanimated", "react-native-worklets", "react-native-gesture-handler", "react-native-svg", "react-reconciler"]) {
      expect([evicted, manifest.dependencies[evicted], manifest.peerDependencies[evicted]]).toEqual([evicted, undefined, undefined]);
    }
    for (const name of ["@sveltejs/kit", "vite", "tailwindcss", "@babel/core"]) {
      expect([name, manifest.peerDependenciesMeta?.[name]]).toEqual([name, { optional: true }]);
    }
    expect(manifest.peerDependencies["expo-crypto"]).toBeUndefined();
  });

  test("the license is the repository's", () => {
    expect(read("LICENSE")).toBe(readFileSync(resolve(root, "../../LICENSE"), "utf8"));
  });
});

describe("expo-module.config.json links the package's native module, once", () => {
  const modules = readdirSync(join(root, "native"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

  test("the native code is one module, svelte-core, and it carries no config of its own", () => {
    expect(modules).toEqual(["svelte-core"]);
    expect(filesUnder("native").filter((file) => file.endsWith("/expo-module.config.json"))).toEqual([]);
  });

  test("each Gradle project keeps its name at the module's android directory", () => {
    const withGradle = modules.filter((name) => existsSync(join(root, "native", name, "android/build.gradle"))).sort();
    expect(config.android.projects.map((project) => project.name).sort()).toEqual(withGradle);
    for (const project of config.android.projects) expect(project.path).toBe(`native/${project.name}/android`);
    expect(config.android.projects.map((project) => project.name)).toEqual(["svelte-core"]);
    expect(config.platforms).toEqual(["android", "apple"]);
  });

  test("every Android module class is defined where its package says", () => {
    for (const project of config.android.projects)
      for (const name of project.modules) {
        const file = `${project.path}/src/main/java/${name.replaceAll(".", "/")}.kt`;
        expect([file, existsSync(join(root, file))]).toEqual([file, true]);
        expect(read(file)).toContain(`class ${name.split(".").pop()} : Module()`);
      }
  });

  test("the one podspec under native/ is listed, and the Swift module name is its pod's", () => {
    const podspecs = filesUnder("native").filter((file) => file.endsWith(".podspec")).sort();
    expect([...config.apple.podspecPath].sort()).toEqual(podspecs);
    const definesModule = podspecs.filter((file) => /DEFINES_MODULE['"]\s*=>\s*['"]YES/.test(read(file))).map((file) => file.split("/").pop()?.replace(/\.podspec$/, ""));
    expect([...config.apple.swiftModuleName].sort()).toEqual(definesModule.sort());
    expect(config.apple.podspecPath).toEqual(["native/svelte-core/SvelteCore.podspec"]);
    expect(config.apple.swiftModuleName).toEqual(["SvelteCore"]);
    const podspec = read("native/svelte-core/SvelteCore.podspec");
    expect(podspec).toContain("'core/**/*.h'");
    expect(podspec).toContain("'ios/direct/DirectEngineJsi.h'");
    expect(podspec).not.toContain("install_modules_dependencies");
  });

  test("every Swift module, app delegate subscriber and React delegate handler is a class the pods define", () => {
    const swift = filesUnder("native").filter((file) => file.endsWith(".swift")).map(read).join("\n");
    for (const name of [...config.apple.modules, ...config.apple.appDelegateSubscribers, ...config.apple.reactDelegateHandlers]) expect(swift).toMatch(new RegExp(`class ${name}\\b`));
  });
});

describe("what `files` packs", () => {
  const packer = Bun.which("pnpm") ? ["pnpm", "pack", "--dry-run", "--json"] : ["npm", "pack", "--dry-run", "--json", "--ignore-scripts"];
  const run = Bun.spawnSync(packer, { cwd: root, stdout: "pipe", stderr: "pipe" });
  const parsed = JSON.parse(run.stdout.toString()) as { files: { path: string }[] } | { files: { path: string }[] }[];
  const listed = (Array.isArray(parsed) ? parsed[0] : parsed)?.files.map((file) => file.path) ?? [];

  test("the pack tool ran and packs zero vendor/ or patches/ files", () => {
    expect(run.exitCode).toBe(0);
    expect(listed.length).toBeGreaterThan(200);
    expect(listed.some((path) => path.startsWith("vendor/"))).toBe(false);
    expect(listed.some((path) => path.startsWith("vendor-patches/"))).toBe(false);
    expect(listed.some((path) => path.startsWith("patches/"))).toBe(false);
  });

  test("it holds the JavaScript, Direct Engine native sources (C++20, Android, iOS), linking config, and docs", () => {
    for (const path of [
      "package.json",
      "LICENSE",
      "README.md",
      "REFERENCE.md",
      "CHANGELOG.md",
      "expo-module.config.json",
      "app.plugin.js",
      "src/index.ts",
      "src/bridge.ts",
      "src/platform.ts",
      "src/cli.ts",
      "src/expo.ts",
      "native/svelte-core/core/CoreInternal.h",
      "native/svelte-core/core/DirectEngineCore.cpp",
      "native/svelte-core/core/CoreProps.cpp",
      "native/svelte-core/core/CoreLayout.cpp",
      "native/svelte-core/android/build.gradle",
      "native/svelte-core/android/CMakeLists.txt",
      "native/svelte-core/android/src/main/cpp/OnLoad.cpp",
      "native/svelte-core/android/src/main/java/expo/modules/svelteengine/SvelteEngineModule.kt",
      "native/svelte-core/android/src/main/java/expo/modules/svelteupdates/SvelteUpdatesModule.kt",
      "native/svelte-core/android/src/main/java/expo/modules/svelteblur/BlurRules.kt",
      "native/svelte-core/android/src/main/java/expo/modules/sveltecore/SvelteFetchModule.kt",
      "native/svelte-core/SvelteCore.podspec",
      "native/svelte-core/ios/direct/DirectEngineJsi.mm",
      "native/svelte-core/ios/direct/SvelteDirectModule.swift",
      "native/svelte-core/ios/fetch/SvelteFetchModule.swift",
      "native/svelte-core/ios/capture/SvelteCaptureSubscriber.swift",
      "native/svelte-core/ios/updates/SvelteUpdatesModule.swift",
    ])
      expect([path, listed.includes(path)]).toEqual([path, true]);
    for (const project of config.android.projects) expect(listed.some((path) => path.startsWith(`${project.path}/src/main/`))).toBe(true);
    for (const target of entryFiles) expect([target, listed.includes(relative(".", target))]).toEqual([target, true]);
  });

  test("it holds no test, fixture, plan, specification or build output", () => {
    const nativeBuild = (path: string) => /(^|\/)(android|ios)\/build\//.test(path) || /(^|\/)build\//.test(path);
    const unwanted = listed.filter((path) => /^tests\/|(^|\/)test\/|(^|\/)(\.cxx|\.gradle|Pods)\//.test(path) || nativeBuild(path) || /(^|\/)(SPEC|NOTES|PLAN)\.md$/.test(path) || /\.test\.ts$/.test(path));
    expect(unwanted).toEqual([]);
    expect(listed.filter((path) => path.endsWith(".md")).sort()).toEqual(["CHANGELOG.md", "README.md", "REFERENCE.md"]);
  });
});

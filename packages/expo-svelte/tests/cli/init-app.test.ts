import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patchFiles } from "../../src/doctor/patches.ts";
import { createProject } from "../support/project.ts";
import { patchVersion, peerVersion } from "../support/versions.ts";
import { fixture, library, readJson, initProjects } from "./support/init-project.ts";
import { appDependencies, appNames, installArguments, mergeWorkspaceYaml, parseInitArguments, planInit, expoSvelteViteConfig } from "../../src/init-app.ts";
import { compile } from "svelte/compiler";
import { requiredSvelte } from "../../src/svelte-build.ts";
import { collisionMessage, vendoredNames } from "../../src/vendored.ts";

// `expo-svelte init`: what it does to a project `npx sv create` made (tests/cli/fixtures/sv-minimal is what sv 1.3.0 writes for the minimal template with
// TypeScript, no add-ons and pnpm), and that running it again changes nothing.
/** The versions init pins that follow the package: the patched expo-modules-core and SvelteKit (`patches/`), and the React Native init writes. */
const coreVersion = patchVersion("expo-modules-core");
const kitVersion = patchVersion("@sveltejs/kit");
const reactNativeVersion = appDependencies["react-native"] as string;
const { project, run } = initProjects();

/** Every file under a directory, with its content: what "nothing changed" compares. */
function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (file.includes("node_modules")) continue;
    const path = join(root, file);
    try {
      files[file] = readFileSync(path, "utf8");
    } catch {
      // a directory
    }
  }
  return files;
}

describe("init in a fresh sv project", () => {
  test("adds what the library needs to package.json, keeping the project's own entries and its formatting", () => {
    const root = project();
    const before = readFileSync(join(root, "package.json"), "utf8");
    const result = run(root);
    expect(result.status).toBe(0);
    const text = readFileSync(join(root, "package.json"), "utf8");
    expect(text.startsWith("{\n\t\"name\": \"my-app\"")).toBe(true);
    expect(text.endsWith("}\n")).toBe(true);
    expect(before).toContain('"dev": "vite dev"');
    const manifest = readJson(root, "package.json");
    expect(manifest.main).toBe(".expo-svelte/entry.ts");
    expect(manifest.devDependencies.svelte).toBe(requiredSvelte.version);
    expect(manifest.dependencies["expo-svelte"]).toBe(library);
    for (const [name, version] of Object.entries(appDependencies)) expect(manifest.dependencies[name], name).toBe(version);
    // The packages the library itself carries (vendor/, VENDORING.md) are installed by init no more than by the app, and an app that lists one is refused: `crypto` (react-native-quick-crypto and the base64 module it asks for),
    // `Intl` (hermes-intl), `localStorage` (MMKV, on the Nitro runtime they share), the animation, the gestures and the SVG components (Reanimated, Worklets, gesture handler, svg) and the optional view libraries.
    for (const name of vendoredNames) expect([name, manifest.dependencies[name], appDependencies[name]]).toEqual([name, undefined, undefined]);
    // The SvelteKit sv installed is pinned to a version the library has a patch for, exactly.
    const kitVersions = patchFiles().filter((patch) => patch.package === "@sveltejs/kit").map((patch) => patch.version);
    expect(kitVersions).toContain(manifest.devDependencies["@sveltejs/kit"]);
    // The web scripts are the project's; the native ones are new and do not clash with them or with pnpm's own commands.
    expect(manifest.scripts.dev).toBe("vite dev");
    expect(manifest.scripts.build).toBe("vite build");
    expect(manifest.scripts).toMatchObject({ native: "expo-svelte dev", android: "expo-svelte android", ios: "expo-svelte ios", "check-setup": "expo-svelte doctor" });
    // Reanimated's flag for the engine's Android update is on in the library's copy: nothing is written for it.
    expect(manifest.reanimated).toBeUndefined();
    // A sorted dependency list stays sorted.
    const names = Object.keys(manifest.dependencies);
    expect(names).toEqual([...names].sort());
  });

  test("declares pnpm's settings and the patches, copies the patch files and keeps what sv wrote", () => {
    const root = project();
    run(root);
    const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
    expect(yaml.startsWith("engineStrict: true\nallowBuilds:\n  esbuild: true\n")).toBe(true);
    // pnpm hashes the name of the library's folder (which would keep `_patch_hash=<hash>`, and Android's prefab tool cannot take an "=" in a package path), and a second init leaves it.
    expect(yaml).toContain("\nvirtualStoreDirMaxLength: 60\n");
    // Both packages that come with another one by a range: the patched expo-modules-core, and the Metro config package, pinned to the React Native version init writes.
    expect(yaml).toContain(`overrides:\n  expo-modules-core: ${coreVersion}\n  "@react-native/metro-config": ${reactNativeVersion}\n`);
    const declared = [...yaml.matchAll(/^ {2}"?([^\s":]+(?:@[^\s":]+)*)"?: (patches\/expo-svelte\/\S+)$/gm)].map((match) => match[2] as string);
    expect(declared).toHaveLength(2);
    for (const path of declared) expect(existsSync(join(root, path)), path).toBe(true);
    // The library's one always-needed patch (`expo-modules-core`) and SvelteKit's, and none of the optional view libraries' and none of the packages the library carries (their patches are applied to its copies).
    // Svelte's compiler is not among them: the transformer makes it accept the transition directives.
    expect(declared.map((path) => path.replace("patches/expo-svelte/", "").replace(/@[^@]+\.patch$/, "")).sort()).toEqual(["@sveltejs__kit", "expo-modules-core"].sort());
    expect(yaml).not.toContain("lottie-react-native");
    // Each patch file is the library's own, byte for byte.
    for (const patch of patchFiles().filter((entry) => declared.some((path) => path.endsWith(entry.file)))) {
      expect(readFileSync(join(root, "patches/expo-svelte", patch.file)).equals(readFileSync(patch.path))).toBe(true);
    }
  });

  test("scaffolds Vite-native (no metro.config.cjs), app.json named after the project, peer expoSvelte() in vite.config.ts, first routes and .gitignore", () => {
    const root = project();
    run(root);
    expect(existsSync(join(root, "metro.config.cjs"))).toBe(false);
    const app = readJson(root, "app.json").expo;
    expect(app).toMatchObject({ name: "my-app", slug: "my-app", scheme: "my-app", android: { package: "dev.example.myapp" }, ios: { bundleIdentifier: "dev.example.myapp" }, plugins: ["expo-svelte"] });
    // The theme it writes has dark colours: the app follows the system's mode, where Expo's default would keep it light.
    expect(app.userInterfaceStyle).toBe("automatic");
    const vite = readFileSync(join(root, "vite.config.ts"), "utf8");
    expect(vite).toContain("import { sveltekit } from '@sveltejs/kit/vite';");
    expect(vite).toContain("import { expoSvelte } from 'expo-svelte/vite';");
    expect(vite).toContain("defineConfig({");
    expect(vite).not.toContain("mode === 'native'");
    expect(vite).toContain("sveltekit(");
    expect(vite).toContain("expoSvelte()");
    expect(vite).toContain("adapter: adapter()");
    for (const file of ["src/routes/+layout.mobile.svelte", "src/routes/+mobile.svelte", "src/routes/details/+mobile.svelte"]) expect(existsSync(join(root, file)), file).toBe(true);
    // The web routes are untouched.
    expect(readFileSync(join(root, "src/routes/+page.svelte"), "utf8")).toBe(readFileSync(join(fixture, "src/routes/+page.svelte"), "utf8"));
    const ignore = readFileSync(join(root, ".gitignore"), "utf8");
    for (const line of [".expo-svelte", ".expo", "/android", "/ios"]) expect(ignore.split("\n")).toContain(line);
    expect(ignore.startsWith(readFileSync(join(fixture, ".gitignore"), "utf8"))).toBe(true);
  });

  test("--bundler metro explicitly creates metro.config.cjs for legacy opt-in", () => {
    const root = project();
    expect(run(root, ["--bundler", "metro"]).status).toBe(0);
    expect(readFileSync(join(root, "metro.config.cjs"), "utf8")).toContain("withExpoSvelte(getDefaultConfig(__dirname))");
  });

  test("the first routes draw in the system's light or dark colours, and each screen is opaque, so a pushed one covers the one below it", () => {
    const root = project();
    run(root);
    const theme = readFileSync(join(root, "src/lib/theme.ts"), "utf8");
    expect(theme).toContain("import { colorScheme } from 'expo-svelte';");
    expect(theme).toContain("colorScheme.current === 'dark' ? dark : light");
    const routes = ["src/routes/+layout.mobile.svelte", "src/routes/+mobile.svelte", "src/routes/details/+mobile.svelte"];
    const layout = readFileSync(join(root, routes[0] as string), "utf8");
    // The stack's defaults give every screen the theme's background: without one a screen is transparent and the pushed one draws over the one below.
    expect(layout).toContain("<Stack statusBar={{ style: 'auto' }} style={{ backgroundColor: theme.colors.background }}>");
    for (const file of routes) {
      const text = readFileSync(join(root, file), "utf8");
      // sv maps #lib/*, so the routes import the theme the way sv's own files import a module of src/lib.
      expect(text, file).toContain("import { theme } from '#lib/theme.ts';");
      // Every text has a colour of the theme: React Native's default is black, which is unreadable on the dark background.
      for (const tag of text.match(/<Text\b[^>]*>/g) ?? []) expect(tag, `${file}: ${tag}`).toContain("color: theme.colors.");
      expect(() => compile(text, { filename: file, generate: "client" }), file).not.toThrow();
    }
  });

  test("the theme is imported by a relative path where #lib is not mapped, and an app's own src/lib/theme.ts is left alone", () => {
    const root = project((dir) => {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Json;
      delete manifest.imports;
      writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
      mkdirSync(join(dir, "src/lib"), { recursive: true });
      writeFileSync(join(dir, "src/lib/theme.ts"), "export const brand = 'red';\n");
    });
    expect(run(root).status).toBe(0);
    expect(readFileSync(join(root, "src/lib/theme.ts"), "utf8")).toBe("export const brand = 'red';\n");
    expect(readFileSync(join(root, "src/lib/native-theme.ts"), "utf8")).toContain("colorScheme.current");
    expect(readFileSync(join(root, "src/routes/+mobile.svelte"), "utf8")).toContain("import { theme } from '../lib/native-theme.ts';");
    expect(readFileSync(join(root, "src/routes/details/+mobile.svelte"), "utf8")).toContain("import { theme } from '../../lib/native-theme.ts';");
  });

  test("a second run changes nothing and says so", () => {
    const root = project();
    expect(run(root).status).toBe(0);
    const first = snapshot(root);
    const second = run(root);
    expect(second.status).toBe(0);
    expect(second.out).toContain("Nothing to change");
    expect(snapshot(root)).toEqual(first);
    expect(planInit(root).changes.filter((change) => change.action === "create" || change.action === "edit")).toEqual([]);
  });

  test("--dry-run prints the plan and writes nothing", () => {
    const root = project();
    const before = snapshot(root);
    const result = run(root, ["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.out).toContain("(dry run)");
    expect(result.out).toContain("package.json");
    expect(result.out).toContain("Nothing was written");
    expect(snapshot(root)).toEqual(before);
  });

  test("--name and the identifier flags override what the package name gives", () => {
    const root = project();
    run(root, ["--name", "My Great App", "--android-package", "com.acme.great", "--ios-bundle-id", "com.acme.great.ios"]);
    expect(readJson(root, "app.json").expo).toMatchObject({ name: "My Great App", slug: "my-app", android: { package: "com.acme.great" }, ios: { bundleIdentifier: "com.acme.great.ios" } });
    expect(parseInitArguments(["--name"])).toContain("--name needs a value");
    expect(parseInitArguments(["--bogus"])).toContain("Unknown option --bogus");
    expect(parseInitArguments(["--dry-run", "--no-install"])).toEqual({ dryRun: true, install: false });
  });
});

describe("init in a project that already has things", () => {
  test("never replaces a file it would write differently: it is left alone and the change is printed", () => {
    const root = project((dir) => {
      writeFileSync(join(dir, "metro.config.cjs"), "module.exports = require('expo/metro-config').getDefaultConfig(__dirname);\n");
      mkdirSync(join(dir, "src/routes"), { recursive: true });
      writeFileSync(join(dir, "src/routes/+mobile.svelte"), "<p>mine</p>\n");
    });
    const result = run(root);
    expect(result.status).toBe(1);
    expect(readFileSync(join(root, "metro.config.cjs"), "utf8")).toContain("require('expo/metro-config')");
    expect(result.out).toContain("withExpoSvelte");
    expect(result.out).toContain("YOU");
    expect(readFileSync(join(root, "src/routes/+mobile.svelte"), "utf8")).toBe("<p>mine</p>\n");
    expect(existsSync(join(root, "src/routes/details/+mobile.svelte"))).toBe(false);
    expect(existsSync(join(root, "src/routes/+layout.mobile.svelte"))).toBe(true);
  });

  test("keeps a script or a main of the project's own and says so; --force replaces the main", () => {
    const edit = (dir: string) => {
      const manifest = readJson(dir, "package.json");
      manifest.scripts.native = "echo mine";
      manifest.main = "index.js";
      writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
    };
    const root = project(edit);
    const result = run(root);
    expect(readJson(root, "package.json").scripts.native).toBe("echo mine");
    expect(readJson(root, "package.json").main).toBe("index.js");
    expect(result.out).toContain('the script "native" is "echo mine"');
    expect(result.out).toContain('"main" is "index.js"');
    const forced = project(edit);
    run(forced, ["--force"]);
    expect(readJson(forced, "package.json").main).toBe(".expo-svelte/entry.ts");
    expect(readJson(forced, "package.json").scripts.native).toBe("echo mine");
  });

  test("adds the plugin to an app.json that has other settings and keeps them", () => {
    const root = project((dir) => writeFileSync(join(dir, "app.json"), `${JSON.stringify({ expo: { name: "Mine", slug: "mine", icon: "./icon.png", plugins: ["expo-font"] } }, null, 2)}\n`));
    run(root);
    const app = readJson(root, "app.json").expo;
    expect(app).toMatchObject({ name: "Mine", slug: "mine", icon: "./icon.png", plugins: ["expo-font", "expo-svelte"] });
    expect(app.android.package).toBe("dev.example.myapp");
    // An app's own app.json keeps its mode: following the system is a change the app makes, not one init makes for it.
    expect(app.userInterfaceStyle).toBeUndefined();
    expect(readFileSync(join(root, "app.json"), "utf8").startsWith('{\n  "expo"')).toBe(true);
    expect(run(root).out).toContain("Nothing to change");
  });

  test("an app.json that lists the plugin by the path of app.plugin.js keeps it", () => {
    const name = "expo-svelte/app.plugin";
    const root = project((dir) => writeFileSync(join(dir, "app.json"), `${JSON.stringify({ expo: { name: "Mine", slug: "mine", scheme: "mine", version: "1.0.0", android: { package: "dev.example.myapp" }, ios: { bundleIdentifier: "dev.example.myapp" }, plugins: [name] } }, null, 2)}\n`));
    run(root);
    expect(readJson(root, "app.json").expo.plugins).toEqual([name]);
  });

  test("an app.json that lists the plugin by the file's name, expo-svelte/app.plugin.js, keeps it: init adds no second entry, with or without options", () => {
    const expo = { name: "Mine", slug: "mine", scheme: "mine", version: "1.0.0", android: { package: "dev.example.myapp" }, ios: { bundleIdentifier: "dev.example.myapp" } };
    for (const listed of ["expo-svelte/app.plugin.js", ["expo-svelte/app.plugin.js", { androidProfileable: true }]] as const) {
      const root = project((dir) => writeFileSync(join(dir, "app.json"), `${JSON.stringify({ expo: { ...expo, plugins: ["expo-font", listed] } }, null, 2)}\n`));
      run(root);
      expect(readJson(root, "app.json").expo.plugins).toEqual(["expo-font", listed]);
      expect(run(root).out).toContain("Nothing to change");
    }
  });

  test("an app.json that lists expo-svelte/expo, which 0.4.0-rc.7 removed, gets the package's name in its place, with the entry's options", () => {
    const expo = { name: "Mine", slug: "mine", scheme: "mine", version: "1.0.0", android: { package: "dev.example.myapp" }, ios: { bundleIdentifier: "dev.example.myapp" } };
    for (const [listed, wanted] of [["expo-svelte/expo", "expo-svelte"], [["expo-svelte/expo", { androidProfileable: true }], ["expo-svelte", { androidProfileable: true }]]] as const) {
      const root = project((dir) => writeFileSync(join(dir, "app.json"), `${JSON.stringify({ expo: { ...expo, plugins: ["expo-font", listed] } }, null, 2)}\n`));
      const result = run(root);
      expect(readJson(root, "app.json").expo.plugins).toEqual(["expo-font", wanted]);
      expect(result.out).toContain("expo-svelte/expo no longer resolves");
      expect(run(root).out).toContain("Nothing to change");
    }
  });

  test("an app configured in code gets instructions, and nothing is written for it", () => {
    const root = project((dir) => writeFileSync(join(dir, "app.config.ts"), "export default {};\n"));
    const result = run(root);
    expect(existsSync(join(root, "app.json"))).toBe(false);
    expect(result.out).toContain("app.config.ts");
    expect(result.out).toContain('plugins: ["expo-svelte"]');
  });

  test("an app configured in code that names the removed /expo plugin is told to replace it, not to add the plugin", () => {
    for (const quoted of ['"expo-svelte/expo"', "'expo-svelte/expo'"]) {
      const root = project((dir) => writeFileSync(join(dir, "app.config.ts"), `export default { plugins: ["expo-font", [${quoted}, { androidProfileable: true }]] };\n`));
      const result = run(root);
      expect(existsSync(join(root, "app.json"))).toBe(false);
      expect(result.out).toContain("app.config.ts");
      expect(result.out).toContain("expo-svelte/expo");
      expect(result.out).toMatch(/Replace .*expo-svelte\/expo.* with .*"expo-svelte"/);
      expect(result.out).toContain("no longer resolves");
      expect(result.out).not.toContain("Add the library's plugin");
    }
  });

  test("an app configured in code that names the plugin by its package name is not told to replace anything", () => {
    const root = project((dir) => writeFileSync(join(dir, "app.config.ts"), 'export default { plugins: ["expo-svelte"] };\n'));
    const result = run(root);
    expect(result.out).toContain("app.config.ts");
    expect(result.out).not.toContain("expo-svelte/expo");
    expect(result.out).not.toMatch(/Replace /);
  });

  test("a different version of SvelteKit that has no patch is pinned to the newest one that has; an installed one that has a patch is kept", () => {
    const kitPatches = patchFiles().filter((patch) => patch.package === "@sveltejs/kit");
    const root = project((dir) => {
      mkdirSync(join(dir, "node_modules/@sveltejs/kit"), { recursive: true });
      writeFileSync(join(dir, "node_modules/@sveltejs/kit/package.json"), JSON.stringify({ name: "@sveltejs/kit", version: "9.9.9" }));
    });
    run(root);
    expect(kitPatches.map((patch) => patch.version)).toContain(readJson(root, "package.json").devDependencies["@sveltejs/kit"]);
    for (const patch of kitPatches) {
      const kept = project((dir) => {
        mkdirSync(join(dir, "node_modules/@sveltejs/kit"), { recursive: true });
        writeFileSync(join(dir, "node_modules/@sveltejs/kit/package.json"), JSON.stringify({ name: "@sveltejs/kit", version: patch.version }));
      });
      run(kept);
      expect(readJson(kept, "package.json").devDependencies["@sveltejs/kit"]).toBe(patch.version);
      expect(readFileSync(join(kept, "pnpm-workspace.yaml"), "utf8")).toContain(`@sveltejs/kit@${patch.version}`);
    }
  });

  test("the view libraries the package carries have no patch for the app to declare: they are patched in the library's own copies (vendor-patches/)", () => {
    const root = project();
    run(root);
    const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
    for (const name of ["lottie-react-native", "react-native-maps", "react-native-pdf", "react-native-video"]) {
      expect([name, yaml.includes(name)]).toEqual([name, false]);
      expect(patchFiles().some((patch) => patch.package === name)).toBe(false);
    }
    expect(readdirSync(join(root, "patches/expo-svelte")).filter((file) => /lottie|maps|pdf|video/.test(file))).toEqual([]);
  });

  test("a project on another package manager than pnpm is refused before anything is written", () => {
    const root = project((dir) => {
      rmSync(join(dir, "pnpm-workspace.yaml"));
      writeFileSync(join(dir, "package-lock.json"), "{}");
    });
    const before = snapshot(root);
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.err).toContain("another package manager than pnpm");
    expect(snapshot(root)).toEqual(before);
    using empty = createProject({}, "expo-svelte-init-empty-");
    expect(run(empty.directory).err).toContain("has no package.json");
  });

  test("a native-only project (no SvelteKit) gets a minimal Vite native config, no metro.config.cjs, no SvelteKit pin and no SvelteKit patch", () => {
    const root = project((dir) => {
      rmSync(join(dir, "vite.config.ts"));
      const manifest = readJson(dir, "package.json");
      delete manifest.devDependencies["@sveltejs/kit"];
      writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
    });
    const result = run(root);
    expect(result.status).toBe(0);
    expect(existsSync(join(root, "metro.config.cjs"))).toBe(false);
    expect(readFileSync(join(root, "vite.config.ts"), "utf8")).toContain("expoSvelte()");
    expect(readJson(root, "package.json").devDependencies["@sveltejs/kit"]).toBeUndefined();
    expect(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8")).not.toContain("sveltejs/kit");
  });
});

describe("the edit of pnpm-workspace.yaml", () => {
  const wanted = { allowBuilds: { esbuild: "true" }, overrides: { "expo-modules-core": coreVersion }, patchedDependencies: { [`@sveltejs/kit@${kitVersion}`]: "patches/expo-svelte/kit.patch", [`expo-modules-core@${coreVersion}`]: "patches/expo-svelte/e.patch" } };
  /** The patched block as the file has it. */
  const patched = `patchedDependencies:\n  "@sveltejs/kit@${kitVersion}": patches/expo-svelte/kit.patch\n  expo-modules-core@${coreVersion}: patches/expo-svelte/e.patch\n`;

  test("a missing file is written whole, and blocks the project has are added to, not rewritten", () => {
    const fresh = mergeWorkspaceYaml("", wanted);
    expect(fresh.text).toBe(`allowBuilds:\n  esbuild: true\noverrides:\n  expo-modules-core: ${coreVersion}\n${patched}`);
    const merged = mergeWorkspaceYaml("# mine\nengineStrict: true\nallowBuilds:\n  esbuild: true\n  sharp: false # not this one\noverrides:\n  left-pad: 1.3.0\n", wanted);
    expect(merged.text).toBe(`# mine\nengineStrict: true\nallowBuilds:\n  esbuild: true\n  sharp: false # not this one\noverrides:\n  left-pad: 1.3.0\n  expo-modules-core: ${coreVersion}\n\n${patched}`);
    expect(mergeWorkspaceYaml(merged.text, wanted).changes).toEqual([]);
    expect(mergeWorkspaceYaml(merged.text, wanted).text).toBe(merged.text);
  });

  test("an entry with another value is replaced and said so, and a block in flow style is left to the person", () => {
    const replaced = mergeWorkspaceYaml("allowBuilds:\n  esbuild: false\noverrides:\n  expo-modules-core: 1.2.3\n", { allowBuilds: wanted.allowBuilds, overrides: wanted.overrides });
    expect(replaced.text).toBe(`allowBuilds:\n  esbuild: true\noverrides:\n  expo-modules-core: ${coreVersion}\n`);
    expect(replaced.changes).toEqual(["allowBuilds: esbuild (was false)", "overrides: expo-modules-core (was 1.2.3)"]);
    const flow = mergeWorkspaceYaml("allowBuilds: { esbuild: true }\n", { allowBuilds: wanted.allowBuilds });
    expect(flow.manual).toEqual(["allowBuilds: esbuild: true"]);
    expect(flow.text).toBe("allowBuilds: { esbuild: true }\n");
  });

  test("init's pnpm install says yes to the removal of node_modules unless a person is at both ends of a terminal (it asks, and reads the answer, there)", () => {
    const flag = "--config.confirmModulesPurge=false";
    expect(installArguments({ stdin: true, stdout: true })).toEqual(["install", "--no-frozen-lockfile"]);
    for (const terminal of [{ stdin: false, stdout: false }, { stdin: true, stdout: false }, { stdin: false, stdout: true }]) expect(installArguments(terminal), JSON.stringify(terminal)).toEqual(["install", "--no-frozen-lockfile", flag]);
  });

  test("a top-level number that must not be above a limit is added after the blocks, lowered when it is above (its comment and spacing kept), kept when it is at or below, and said so", () => {
    const limit = { virtualStoreDirMaxLength: 60 };
    expect(mergeWorkspaceYaml("", {}, limit)).toEqual({ text: "virtualStoreDirMaxLength: 60\n", changes: ["virtualStoreDirMaxLength"], manual: [] });
    expect(mergeWorkspaceYaml("allowBuilds:\n  esbuild: true\n", { overrides: wanted.overrides }, limit).text).toBe(`allowBuilds:\n  esbuild: true\n\noverrides:\n  expo-modules-core: ${coreVersion}\n\nvirtualStoreDirMaxLength: 60\n`);
    const lowered = mergeWorkspaceYaml("virtualStoreDirMaxLength: 120 # pnpm's default\nallowBuilds:\n  esbuild: true\n", {}, limit);
    expect([lowered.text, lowered.changes]).toEqual(["virtualStoreDirMaxLength: 60 # pnpm's default\nallowBuilds:\n  esbuild: true\n", ["virtualStoreDirMaxLength (was 120)"]]);
    // Quotes go with the value they were round, spacing and the comment stay.
    expect(mergeWorkspaceYaml('virtualStoreDirMaxLength:   "120"   # mine\n', {}, limit).text).toBe("virtualStoreDirMaxLength:   60   # mine\n");
    for (const kept of ["virtualStoreDirMaxLength: 60\n", "virtualStoreDirMaxLength: 40 # short\n", "virtualStoreDirMaxLength: '45'\n"]) expect(mergeWorkspaceYaml(kept, {}, limit)).toEqual({ text: kept, changes: [], manual: [] });
    expect(mergeWorkspaceYaml("virtualStoreDirMaxLength: abc\n", {}, limit)).toMatchObject({ text: "virtualStoreDirMaxLength: 60\n", changes: ["virtualStoreDirMaxLength (was abc)"] });
    const again = mergeWorkspaceYaml("allowBuilds:\n  esbuild: true\n", { overrides: wanted.overrides }, limit);
    expect(mergeWorkspaceYaml(again.text, { overrides: wanted.overrides }, limit)).toEqual({ text: again.text, changes: [], manual: [] });
  });

  test("next to a block in flow style the limit is still written, and a file that is one flow mapping is listed whole, the limit with it", () => {
    const limit = { virtualStoreDirMaxLength: 60 };
    const beside = mergeWorkspaceYaml("allowBuilds: { esbuild: true }\n", { allowBuilds: wanted.allowBuilds }, limit);
    expect(beside.manual).toEqual(["allowBuilds: esbuild: true"]);
    expect(beside.text).toBe("allowBuilds: { esbuild: true }\n\nvirtualStoreDirMaxLength: 60\n");
    expect(beside.changes).toEqual(["virtualStoreDirMaxLength"]);
    const whole = mergeWorkspaceYaml("# mine\n{ allowBuilds: { esbuild: true } }\n", { allowBuilds: wanted.allowBuilds, overrides: wanted.overrides }, limit);
    expect(whole.text).toBe("# mine\n{ allowBuilds: { esbuild: true } }\n");
    expect(whole.changes).toEqual([]);
    expect(whole.manual).toEqual(["allowBuilds: esbuild: true", `overrides: expo-modules-core: ${coreVersion}`, "virtualStoreDirMaxLength: 60"]);
  });

  test("init writes what it can edit of pnpm-workspace.yaml and lists the rest, where it dropped everything when one block was in flow style", () => {
    const root = project();
    writeFileSync(join(root, "pnpm-workspace.yaml"), "allowBuilds: { esbuild: true }\n");
    const plan = planInit(root);
    const [edit] = plan.changes.filter((change) => change.path === "pnpm-workspace.yaml" && change.action === "edit");
    expect(edit?.text).toContain("allowBuilds: { esbuild: true }");
    expect(edit?.text).toContain(`overrides:\n  expo-modules-core: ${coreVersion}\n`);
    expect(edit?.text).toContain("\nvirtualStoreDirMaxLength: 60\n");
    const [manual] = plan.changes.filter((change) => change.path === "pnpm-workspace.yaml" && change.action === "manual");
    expect(manual?.instructions).toContain("allowBuilds: esbuild: true");
    expect(manual?.instructions).not.toContain("overrides");
  });

  test("line endings and a file without a final newline are kept sensible", () => {
    const crlf = mergeWorkspaceYaml("allowBuilds:\r\n  esbuild: true\r\n", { overrides: wanted.overrides });
    expect(crlf.text).toBe(`allowBuilds:\r\n  esbuild: true\r\n\r\noverrides:\r\n  expo-modules-core: ${coreVersion}\r\n`);
    expect(mergeWorkspaceYaml("allowBuilds:\n  esbuild: true", { overrides: wanted.overrides }).text).toBe(`allowBuilds:\n  esbuild: true\n\noverrides:\n  expo-modules-core: ${coreVersion}\n`);
  });
});

describe("the edit of vite.config", () => {
  const sv = readFileSync(join(fixture, "vite.config.ts"), "utf8");

  test("sv's config keeps sveltekit() untouched and adds expoSvelte() as a peer plugin in sv's own style", () => {
    expect(expoSvelteViteConfig(sv)).toBe(`import adapter from '@sveltejs/adapter-auto';
import { sveltekit } from '@sveltejs/kit/vite';
import { expoSvelte } from 'expo-svelte/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\\\]/).includes('node_modules') ? undefined : true
			},

			// adapter-auto only supports some environments, see https://svelte.dev/docs/kit/adapter-auto for a list.
			// If your environment is not supported, or you settled on a specific environment, switch out the adapter.
			// See https://svelte.dev/docs/kit/adapters for more information about adapters.
			adapter: adapter()
		}),
		expoSvelte()
	]
});
`);
  });

  test("other plugins stay, double quotes are kept, and no mode wrapper is injected", () => {
    const withTailwind = `import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()]
});
`;
    expect(expoSvelteViteConfig(withTailwind)).toBe(`import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { expoSvelte } from "expo-svelte/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), sveltekit(), expoSvelte()]
});
`);
  });

  test("function configs and plain object configs are edited cleanly in place; configs without sveltekit() return undefined", () => {
    const asFunction = "import { sveltekit } from '@sveltejs/kit/vite';\nimport { defineConfig } from 'vite';\nexport default defineConfig(({ mode }) => ({ plugins: [sveltekit()], define: { m: mode } }));\n";
    expect(expoSvelteViteConfig(asFunction)).toContain("defineConfig(({ mode }) => ({ plugins: [sveltekit(), expoSvelte()], define: { m: mode } }));");
    const plainObj = "import { sveltekit } from '@sveltejs/kit/vite';\nexport default { plugins: [sveltekit()] };\n";
    expect(expoSvelteViteConfig(plainObj)).toContain("export default { plugins: [sveltekit(), expoSvelte()] };");
    expect(expoSvelteViteConfig("export default {};\n")).toBeUndefined();
  });

  test("a project whose config cannot be edited gets clean peer instructions, and its file is not touched", () => {
    const odd = "export default {};\n";
    const root = project((dir) => writeFileSync(join(dir, "vite.config.ts"), odd));
    const result = run(root);
    expect(readFileSync(join(root, "vite.config.ts"), "utf8")).toBe(odd);
    expect(result.out).toContain("vite.config.ts");
    expect(result.out).toContain("plugins: [sveltekit(), expoSvelte()]");
    expect(result.status).toBe(1);
  });
});

describe("a project that lists a package the library carries", () => {
  test("init says why the prebuild refuses it and does not remove it: the person's package.json is theirs", () => {
    const root = project((directory) => {
      const manifest = readJson(directory, "package.json");
      manifest.dependencies = { ...manifest.dependencies, "react-native-reanimated": "4.7.1", "react-native-gesture-handler": "~3.3.0" };
      writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
    });
    const plan = planInit(root);
    expect(plan.warnings).toContain(`package.json: ${collisionMessage(["react-native-gesture-handler", "react-native-reanimated"])}`);
    run(root);
    const manifest = readJson(root, "package.json");
    expect([manifest.dependencies["react-native-reanimated"], manifest.dependencies["react-native-gesture-handler"]]).toEqual(["4.7.1", "~3.3.0"]);
    // A project that lists none gets no such warning.
    expect(planInit(project()).warnings.filter((warning) => vendoredNames.some((name) => warning.includes(name)))).toEqual([]);
  });
});

describe("the Metro config package follows React Native", () => {
  test("a fresh app gets @react-native/metro-config pinned to the React Native version init writes, so the install does not take another React Native's beside it", () => {
    const root = project();
    const plan = planInit(root);
    const workspace = plan.changes.find((change) => change.path === "pnpm-workspace.yaml");
    expect(workspace?.summary).toContain("overrides: expo-modules-core, @react-native/metro-config");
    expect(appDependencies["react-native"]).toBe(peerVersion("react-native"));
    run(root);
    const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
    expect(yaml).toContain(`  "@react-native/metro-config": ${reactNativeVersion}\n`);
    // It is a pin to the one version, not a range, and it is written once.
    expect(yaml.match(/@react-native\/metro-config/g)).toHaveLength(1);
  });

  test("an override the project had for it at another version is replaced, and said so; one at the same version stays", () => {
    const root = project((dir) => writeFileSync(join(dir, "pnpm-workspace.yaml"), 'allowBuilds:\n  esbuild: true\noverrides:\n  "@react-native/metro-config": 0.0.1\n'));
    const result = run(root);
    expect(result.out).toContain("overrides: @react-native/metro-config (was 0.0.1)");
    const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8");
    expect(yaml).toContain(`overrides:\n  "@react-native/metro-config": ${reactNativeVersion}\n  expo-modules-core: ${coreVersion}\n`);
    expect(run(root).out).toContain("Nothing to change");
  });
});

describe("the names init derives", () => {
  test("scoped, uppercase and numeric names stay valid identifiers", () => {
    expect(appNames("my-app")).toMatchObject({ title: "my-app", slug: "my-app", androidPackage: "dev.example.myapp" });
    expect(appNames("@acme/Shop App")).toMatchObject({ slug: "shop-app", androidPackage: "dev.example.shopapp" });
    expect(appNames("123go")).toMatchObject({ slug: "app-123go", androidPackage: "dev.example.app123go" });
    expect(appNames(undefined)).toMatchObject({ slug: "app" });
  });
});

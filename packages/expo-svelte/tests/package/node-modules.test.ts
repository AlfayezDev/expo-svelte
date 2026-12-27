import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findPackage } from "../../src/doctor/resolve.ts";
import { removedSpecifiers } from "./support/removed-entries.ts";
import { packageRoot } from "../support/paths.ts";
import { copyStockSvelte } from "../support/stock-svelte.ts";

// The package is installed by apps outside this repository, so its code runs from a `node_modules`, where Node refuses to load TypeScript
// (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, Node 25 and 26). In this repository it works whatever is wrong, because the workspace link is
// not under `node_modules`. So this packs the package the way `files` ships it, unpacks it into `node_modules/expo-svelte` of a scratch app
// and loads every entry a Node process loads with plain `node` (no Bun, no loader): the command line, the Expo config plugin (under both
// of its names), and Vite's config.
const packageDirectory = packageRoot;
const fixture = join(import.meta.dirname, "fixtures/installed-app");
const manifest = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

const node = Bun.which("node");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "expo-svelte-installed-")));
const app = join(scratch, "app");
const installed = join(app, "node_modules/expo-svelte");
/** The native-only app: no `@sveltejs/kit`, no `vite`, and no app that is above it that has them. */
const bare = join(scratch, "bare");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** What an install links at the top of an app's `node_modules`: the package's dependencies and the peers the app has, as real directories of this install. */
function link(name: string, into = app, from = packageDirectory): boolean {
  const found = findPackage(name, from);
  if (!found) return false;
  mkdirSync(dirname(join(into, "node_modules", name)), { recursive: true });
  symlinkSync(found.directory, join(into, "node_modules", name));
  return true;
}

/** The names an app that has the package installs beside it: the dependencies, and the peers it has (`skip`: the ones it does not). */
const installedNames = (skip: readonly string[] = []): string[] => [...Object.keys(manifest.dependencies), ...Object.keys(manifest.peerDependencies)].filter((name) => !skip.includes(name));

/** Puts the unpacked package into `into`'s `node_modules` and the fixture's files in `into`. */
function install(into: string, from = fixture): void {
  mkdirSync(join(into, "node_modules"), { recursive: true });
  cpSync(installed, join(into, "node_modules/expo-svelte"), { recursive: true });
  cpSync(from, into, { recursive: true });
}

beforeAll(() => {
  // The tarball of the tool a dependent's install uses: `files` decides what is in it.
  const packer = Bun.which("pnpm") ? ["pnpm", "pack"] : ["npm", "pack", "--ignore-scripts"];
  const packed = join(scratch, "packed");
  mkdirSync(packed);
  const pack = Bun.spawnSync([...packer, "--pack-destination", packed], { cwd: packageDirectory, stdout: "pipe", stderr: "pipe" });
  expect(pack.stderr.toString() + pack.exitCode).toMatch(/0$/);
  const [tarball] = readdirSync(packed).filter((file) => file.endsWith(".tgz"));
  mkdirSync(installed, { recursive: true });
  const unpack = Bun.spawnSync(["tar", "-xzf", join(packed, tarball), "-C", installed, "--strip-components=1"], { stdout: "pipe", stderr: "pipe" });
  expect(unpack.stderr.toString() + unpack.exitCode).toMatch(/0$/);
  cpSync(fixture, app, { recursive: true });
  // The dependencies are installed with the package; the peers (those this repository has) by the app. `@expo/config-plugins` is what Expo brings to a hoisted install, and the
  // tool the Expo plugin is loaded by. `@expo/metro-config` is not linked: the transformer finds it through `expo`, which is.
  for (const name of [...installedNames(), "@expo/config-plugins"]) link(name);
  // The app's Svelte is the registry's, as the guide installs it, and not this repository's, which a patch has changed for Bun: the transformer has to make that compiler accept the
  // transition directives itself.
  installStockSvelte(app);

  // The native-only app. `expo-modules-core` and the two `@types` packages are what a hoisted install has at the top: the library's source imports the first (a dependency of `expo`),
  // and the app's tsconfig names the others.
  install(bare, join(import.meta.dirname, "fixtures/bare-app"));
  for (const name of [...installedNames(optionalPeers), "expo-modules-core", "@types/react", "@types/node"]) link(name, bare);
});

/** Replaces the link to this repository's Svelte by a copy of it as published (its compiler unpatched), with the dependencies it links in `into`. */
function installStockSvelte(into: string): void {
  const target = join(into, "node_modules/svelte");
  rmSync(target, { recursive: true, force: true });
  copyStockSvelte(target);
  const repositorySvelte = findPackage("svelte", packageDirectory)?.directory ?? "";
  const dependencies = Object.keys((JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies);
  for (const name of dependencies) if (!existsSync(join(into, "node_modules", name))) link(name, into, repositorySvelte);
}

/** The peers an app that builds for native only does not install. */
const optionalPeers = ["@sveltejs/kit", "vite"];

/** Runs `node` in a scratch app (the first one by default). */
function run(args: string[], cwd = app, env: Record<string, string> = {}): { stdout: string; stderr: string; exitCode: number } {
  if (!node) throw new Error("node is not on the PATH: the entries Node loads are run with it");
  const result = Bun.spawnSync([node, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...env } });
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString(), exitCode: result.exitCode ?? -1 };
}
const NOT_TYPESCRIPT = "ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING";
/** Runs a probe of the fixture and returns the JSON it printed; the run must have loaded everything without the TypeScript error. */
function probe(file: string, cwd = app): Record<string, unknown> {
  const result = run([file], cwd);
  expect(result.stderr).not.toContain(NOT_TYPESCRIPT);
  expect(result.stderr + result.exitCode).toMatch(/0$/);
  return JSON.parse(result.stdout.trim().split("\n").pop() ?? "") as Record<string, unknown>;
}

describe("the package as it is packed", () => {
  test("ships the built JavaScript next to the sources, and the bin points at it", () => {
    for (const file of ["cli.js", "expo.cjs", "lower.js", "push-server.js", "routes.js", "vite.js"]) expect([file, existsSync(join(installed, "dist/node", file))]).toEqual([file, true]);
    expect(existsSync(join(installed, "app.plugin.js"))).toBe(true);
    expect(existsSync(join(installed, "src/runtime/react-native-lite.ts"))).toBe(true);
    expect(JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).bin).toEqual({ "expo-svelte": "./dist/node/cli.js" });
  });

  test("control: the TypeScript source does not load from node_modules (which is why the entries are built)", () => {
    const result = run([join(installed, "src/cli.ts"), "doctor", "--help"]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(NOT_TYPESCRIPT);
  });
});

describe("with plain node, from node_modules", () => {
  test("expo-svelte doctor --help (the bin)", () => {
    const result = run([join(installed, "dist/node/cli.js"), "doctor", "--help"]);
    expect(result.stderr).not.toContain(NOT_TYPESCRIPT);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: expo-svelte doctor [--json]");
  });

  test("expo-svelte doctor --json runs from node_modules with zero required consumer patches", () => {
    const result = run([join(installed, "dist/node/cli.js"), "doctor", "--json"]);
    expect(result.stderr).not.toContain(NOT_TYPESCRIPT);
    const report = JSON.parse(result.stdout) as { appRoot: string; checks: { group: string; status: string; message: string }[] };
    expect(report.appRoot).toBe(app);
    expect(report.checks.filter((check) => check.group === "patches").length).toBe(0);
    expect(report.checks.find((check) => check.group === "svelte")?.status).toBe("pass");
  });

  test("an unknown command is the CLI's own error, not a loader's", () => {
    const result = run([join(installed, "dist/node/cli.js"), "nope"]);
    expect(result.stderr).toContain("Unknown command: nope");
    expect(result.stderr).not.toContain(NOT_TYPESCRIPT);
  });

  test("control: the app's Svelte is the stock build, and its compiler refuses a transition directive on a custom renderer", () => {
    const refusals = ["TransitionDirective.js", "AnimateDirective.js"].map((file) => readFileSync(join(app, "node_modules/svelte/src/compiler/phases/2-analyze/visitors", file), "utf8").includes("incompatible_with_custom_renderer"));
    expect(refusals).toEqual([true, true]);
    const result = run(["-e", `const { compile } = require(${JSON.stringify(join(app, "node_modules/svelte/src/compiler/index.js"))}); compile("<native-view in:fade></native-view>", { generate: "client", experimental: { customRenderer: "expo-svelte/renderer" } });`]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("not compatible with `customRenderer`");
  });

  test("the bare package name and expo-svelte/app.plugin: @expo/config-plugins loads the config plugin by each and runs it; expo-svelte/expo, removed in 0.4.0-rc.7, is not found", () => {
    type Summary = { mods: string[]; remote: { origin: string }; pluginFile: string; isPluginFile: boolean; kind: string };
    const result = probe("expo.cjs") as { bare: Summary; appPlugin: Summary; sameAppPlugin: boolean; removed: string; warnings: string[] };
    for (const summary of [result.bare, result.appPlugin]) {
      expect(summary.mods).toEqual(["android", "ios"]);
      expect(summary.remote.origin).toBe("https://app.example.com");
      expect(summary.kind).toBe("function");
    }
    // The bare name is the package's `app.plugin.js` (what Expo looks for first), and so is `/app.plugin` (the exports map's entry for that file); both hand out the same plugin.
    expect([result.bare.pluginFile, result.bare.isPluginFile]).toEqual([join(installed, "app.plugin.js"), true]);
    expect(result.appPlugin.pluginFile).toBe(join(installed, "app.plugin.js"));
    expect(result.sameAppPlugin).toBe(true);
    expect(result.removed).toBe("PLUGIN_NOT_FOUND");
    // Expo asks Node for `<name>/app.plugin.js` after it loaded the file by the package's name, and says so on every build when the package's `exports` does not list it (`The config plugin for "expo-svelte" was loaded from "app.plugin.js", but the "exports" field ...`).
    expect(result.warnings).toEqual([]);
  });

  test("the paths 0.4.0-rc.7 removed are not exported by the installed package: Node refuses each, and still resolves the entries that stay", () => {
    const resolveFrom = (specifier: string) => run(["-e", `try { console.log(require.resolve(${JSON.stringify(specifier)})); } catch (error) { console.log(error.code); }`]).stdout.trim();
    for (const specifier of removedSpecifiers) expect([specifier, resolveFrom(specifier)]).toEqual([specifier, "ERR_PACKAGE_PATH_NOT_EXPORTED"]);
    for (const [specifier, file] of [["expo-svelte/app.plugin", "app.plugin.js"], ["expo-svelte/app.plugin.js", "app.plugin.js"], ["expo-svelte/vite", "dist/node/vite.js"], ["expo-svelte/package.json", "package.json"]])
      expect([specifier, resolveFrom(specifier)]).toEqual([specifier, join(installed, file)]);
  });

  test("expo-svelte/vite: imported, and loaded by Vite's own config loader", () => {
    const result = probe("vite.mjs") as { config: string; plugins: string[]; direct: string[]; web: string[] };
    expect(result.config).toBe("native.vite.config.ts");
    expect(result.plugins).toEqual(["expo-svelte"]);
    expect(result.direct).toEqual(["expo-svelte"]);
    // The web target, in an app that has SvelteKit: the library's plugins (`mobile` of `$app/env`, then the web options) and SvelteKit's.
    expect(result.web.slice(0, 2)).toEqual(["expo-svelte:mobile", "expo-svelte:web"]);
    expect(result.web.some((name) => name?.startsWith("vite-plugin-sveltekit"))).toBe(true);
  });

  test("expo-svelte/push/server: imported, and it sends a message (the file in dist/node, not the TypeScript)", () => {
    const resolved = run(["-e", 'console.log(require.resolve("expo-svelte/push/server"))']).stdout.trim();
    expect(resolved).toBe(join(installed, "dist/node/push-server.js"));
    const result = probe("push-server.mjs") as { exports: string[]; result: unknown };
    expect(result.exports).toEqual(["createPush"]);
    expect(result.result).toEqual({ ok: true, id: "0:1%abc" });
  });

  test("expo-svelte/lower and /routes are importable", () => {
    const result = probe("lower.mjs") as { routes: string[]; lowered: string };
    expect(result.routes).toEqual([]);
    expect(result.lowered).toContain("native-view");
  });
});

describe("an app that builds for native only: no @sveltejs/kit, no vite", () => {
  const bareInstalled = join(bare, "node_modules/expo-svelte");

  test("control: neither package can be resolved from the app or from the package", () => {
    for (const name of optionalPeers) {
      const result = run(["-e", `require.resolve(${JSON.stringify(`${name}/package.json`)})`], bare);
      expect([name, result.exitCode === 0]).toEqual([name, false]);
      const fromPackage = run(["-e", `require("module").createRequire(${JSON.stringify(`${bareInstalled}/package.json`)}).resolve(${JSON.stringify(`${name}/package.json`)})`], bare);
      expect([name, fromPackage.exitCode === 0]).toEqual([name, false]);
    }
  });

  test("the Vite plugin's native target loads and works; default expoSvelte() auto-selects native when @sveltejs/kit is absent; explicit target: 'web' says SvelteKit is missing", () => {
    const result = probe("probe-vite.mjs", bare) as {
      native: string;
      nativeCss: string;
      auto: string;
      autoCss: string;
      autoLiveDirection: boolean;
      web: string;
    };
    expect(result.native).toBe("expo-svelte");
    expect(result.nativeCss).toBe("src/app.css");
    expect(result.auto).toBe("expo-svelte");
    expect(result.autoCss).toBe("src/auto.css");
    expect(result.autoLiveDirection).toBe(false);
    expect(result.web).toContain("The web target of expoSvelte() (expo-svelte/vite) needs `@sveltejs/kit`, which is not installed");
  });

  test("the config plugin and the command line load", () => {
    const plugin = run(["-e", 'const { withPlugins } = require("@expo/config-plugins"); const config = withPlugins({ name: "a", slug: "a", android: { package: "io.e.a" }, ios: { bundleIdentifier: "io.e.a" }, _internal: { projectRoot: process.cwd() } }, ["expo-svelte"]); console.log(Object.keys(config.mods).sort().join())'], bare);
    // `@expo/config-plugins` is not linked into this app: the plugin's own `expo/config-plugins` is what it needs, and `expo` brings it.
    expect(plugin.stderr).not.toContain("@sveltejs/kit");
    const sync = run([join(bareInstalled, "dist/node/cli.js"), "sync"], bare);
    expect(sync.stderr + sync.exitCode).toMatch(/0$/);
    expect(existsSync(join(bare, ".expo-svelte/routes.app.ts"))).toBe(true);
  });

  test("expo-svelte doctor skips optional peers when absent: nothing about SvelteKit fails", () => {
    const result = run([join(bareInstalled, "dist/node/cli.js"), "doctor", "--json"], bare);
    const report = JSON.parse(result.stdout) as { checks: { group: string; status: string; message: string }[] };
    const skipped = report.checks.find((check) => check.message.startsWith("optional peer dependencies not installed"));
    expect(skipped?.message).toContain("@sveltejs/kit");
    expect(report.checks.filter((check) => check.status === "fail" && /@sveltejs\/kit/.test(check.message))).toEqual([]);
  });

  test("svelte-check passes on an app that declares nothing of the library's: the package is in node_modules, its source is checked with the app's, and a mistake is still reported", () => {
    const check = findPackage("svelte-check", packageDirectory)?.directory ?? "";
    const result = run([join(check, "bin/svelte-check"), "--tsconfig", "tsconfig.json", "--output", "machine"], bare);
    const lines = result.stdout.split("\n");
    const errors = lines.filter((line) => / ERROR /.test(line));
    const files = errors.map((line) => /ERROR "([^"]+)"/.exec(line)?.[1]);
    // Only the control file has errors: the typed one (every documented prop and platform module) and the library's own source, which svelte-check reads from node_modules, have none.
    expect(files, errors.join("\n")).toEqual(["types/negative.svelte", "types/negative.svelte"]);
    expect(errors.some((line) => line.includes("onPressChanged") && line.includes("does not exist"))).toBe(true);
    expect(errors.some((line) => line.includes("This comparison appears to be unintentional"))).toBe(true);
    expect(lines.some((line) => / COMPLETED \d+ FILES 2 ERRORS /.test(line))).toBe(true);
  }, 120_000);
});

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runChecks } from "../../src/doctor/checks.ts";
import { isRepositoryApp } from "../../src/doctor/index.ts";
import { requirements } from "../../src/doctor/requirements.ts";
import { library, repository } from "./support/doctor-fixture.ts";

const read = (path: string) => readFileSync(join(repository, path), "utf8");

test("the package ships zero consumer patches and the root patches/ holds only the repository's Svelte Bun patch", () => {
  expect(existsSync(join(repository, "packages/expo-svelte/patches"))).toBe(false);
  expect(readdirSync(join(repository, "patches")).every((file) => file.startsWith("svelte@") && file.endsWith(".patch"))).toBe(true);
  expect(library.dependencies["react-native-live-direction"]).toBeDefined();
});

test("the tools the doctor asks for are the ones the repository names", () => {
  const root = JSON.parse(read("package.json")) as { engines: { node: string }; packageManager: string; devEngines: { runtime: { version: string } } };
  // The repository's own range; the range for an app outside it (`requirements.node.app`) is not the repository's to name: doctor.test.ts holds it, and the test below holds the docs to it.
  expect(requirements.node.repository).toBe(`>=${root.engines.node}`);
  expect(root.devEngines.runtime.version).toBe(root.engines.node);
  expect(requirements.pnpm).toBe(`>=${root.packageManager.replace(/^pnpm@/, "")}`);
});

test("the example app, installed and patched by the repository, passes every check", () => {
  const checks = runChecks({
    appRoot: join(repository, "apps/qa"),
    packageRoot: join(repository, "packages/expo-svelte"),
    // The tools are asked about in doctor.test.ts (and the Node the app runs is not the one these tests run on); everything else is the repository's own install.
    node: requirements.node.repository.slice(2),
    pnpm: () => requirements.pnpm.slice(2),
    repository: true,
  });
  // The doctor reads the app's config (`libraries`) as Expo does, and Bun cannot run Expo's loader of an `app.config.ts` ("Expected CommonJS module to have a function wrapper"): the one
  // check that skips here is that, and the test below runs the shipped doctor on Node, which reads it.
  expect(checks.filter((entry) => entry.status !== "pass" && !entry.message.startsWith("could not read the app's config"))).toEqual([]);
  expect(checks.filter((entry) => entry.group === "peer dependencies").length).toBeGreaterThan(5);
});

describe("which Node the doctor holds an app to", () => {
  const packageRoot = join(repository, "packages/expo-svelte");

  test("the apps that are members of the repository's workspace are the repository's, examples/minimal and an app elsewhere are not", () => {
    expect(isRepositoryApp(join(repository, "apps/qa"), packageRoot)).toBe(true);
    expect(isRepositoryApp(join(repository, "apps/example"), packageRoot)).toBe(true);
    // Its own workspace root: it is the template of an app, built and checked outside the repository.
    expect(isRepositoryApp(join(repository, "examples/minimal"), packageRoot)).toBe(false);
    expect(isRepositoryApp(tmpdir(), packageRoot)).toBe(false);
  });

  test("the library installed in an app (node_modules/expo-svelte, or a link to a checkout) does not make the app the repository's", () => {
    const outside = mkdtempSync(join(tmpdir(), "doctor-scope-"));
    try {
      writeFileSync(join(outside, "package.json"), "{}\n");
      writeFileSync(join(outside, "pnpm-workspace.yaml"), "allowBuilds:\n  esbuild: true\n");
      // The installed copy: its directory is not `packages/<name>` of a workspace.
      const installed = join(outside, "node_modules/expo-svelte");
      mkdirSync(installed, { recursive: true });
      expect(isRepositoryApp(outside, installed)).toBe(false);
      // A `link:` to the checkout: the package is the repository's, the app is not in its workspace.
      mkdirSync(join(outside, "node_modules"), { recursive: true });
      rmSync(installed, { recursive: true });
      symlinkSync(packageRoot, installed);
      expect(isRepositoryApp(outside, packageRoot)).toBe(false);
      // An app under the repository's directory but with a workspace root of its own is not a member either.
      expect(isRepositoryApp(join(repository, "examples/minimal"), join(repository, "packages/expo-svelte"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a directory that is not there is an app", () => {
    expect(isRepositoryApp(join(tmpdir(), "doctor-scope-missing"), packageRoot)).toBe(false);
  });
});

test.skipIf(!Bun.which("node"))("the shipped doctor, run on Node in the QA app, runs cleanly and passes every check", () => {
  const result = Bun.spawnSync(["node", join(repository, "packages/expo-svelte/dist/node/cli.js"), "doctor", "--json"], { cwd: join(repository, "apps/qa") });
  const report = JSON.parse(result.stdout.toString()) as { ok: boolean; checks: { group: string; status: string; message: string }[] };
  expect(report.checks.filter((entry) => entry.status === "fail")).toEqual([]);
  expect(report.ok).toBe(true);
  expect(result.exitCode).toBe(0);
});

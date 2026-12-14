// Phase 2 Integration Conformance:
// Verifies peer Vite plugin (`plugins: [tailwindcss(), sveltekit(), expoSvelte()]`), auto-bundler detection,
// `expo-svelte bundle` CLI (Gradle & Xcode release hook), idempotent Android Gradle / iOS Xcode config mods,
// and `expo-svelte doctor` passing on Vite-only projects with zero `metro.config.*`.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runChecks } from "../../src/doctor/checks.ts";
import { viteFinding } from "../../src/doctor/integration.ts";
import { applyGradleViteBundler, applyXcodeViteEnv } from "../../src/expo.ts";
import { expoSvelte } from "../../src/vite.ts";
import { detectBundler, runBundleCli } from "../../src/vite-native/bundle-cli.ts";
import { makeFakeApp, repository } from "../cli/support/doctor-fixture.ts";

const repoRoot = resolve(import.meta.dirname, "../../../..");

describe("Phase 2: Peer Vite plugin, bundle CLI, Gradle/Xcode hooks & Vite-only doctor", () => {
  test("detectBundler chooses vite when metro.config is absent and vite.config uses expoSvelte, and respects explicit overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-detect-bundler-"));
    try {
      expect(detectBundler(dir)).toBe("metro");
      writeFileSync(join(dir, "vite.config.ts"), `import { expoSvelte } from "expo-svelte/vite";\nexport default { plugins: [expoSvelte()] };\n`);
      expect(detectBundler(dir)).toBe("vite");
      expect(detectBundler(dir, "metro")).toBe("metro");
      writeFileSync(join(dir, "metro.config.ts"), `export default {};\n`);
      expect(detectBundler(dir)).toBe("metro");
      expect(detectBundler(dir, "vite")).toBe("vite");
      expect(() => detectBundler(dir, "webpack")).toThrow(/unknown bundler/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("expoSvelte({ kit: false }) peer mode returns mobileFlag + expo-svelte:web synchronously without duplicating sveltekit()", () => {
    const plugins = expoSvelte({ kit: false }) as Array<{ name?: string }>;
    expect(Array.isArray(plugins)).toBe(true);
    const names = plugins.map((p) => p?.name);
    expect(names).toContain("expo-svelte:web");
    expect(names.some((n) => n?.includes("sveltekit"))).toBe(false);
  });

  test("applyGradleViteBundler and applyXcodeViteEnv are idempotent and cleanly reversible", () => {
    const sampleGradle = `android {\n}\nreact {\n    entryFile = file(["node", "-e", "require('expo/scripts/resolveAppEntry')"].execute(null, rootDir).text.trim())\n}\n`;
    const withVite = applyGradleViteBundler(sampleGradle, true);
    expect(withVite).toContain(`bundleCommand = "bundle"`);
    expect(withVite).toContain(`require.resolve('expo-svelte/dist/node/cli.js')`);
    // Idempotent on second run
    expect(applyGradleViteBundler(withVite, true)).toBe(withVite);
    // Cleanly removed when switching back to Metro
    expect(applyGradleViteBundler(withVite, false)).toBe(sampleGradle);

    const sampleXcode = `export NODE_BINARY=$(command -v node)\n`;
    const xcodeVite = applyXcodeViteEnv(sampleXcode, true);
    expect(xcodeVite).toContain(`export BUNDLE_COMMAND="bundle"`);
    expect(xcodeVite).toContain(`export CLI_PATH=`);
    expect(applyXcodeViteEnv(xcodeVite, true)).toBe(xcodeVite);
    expect(applyXcodeViteEnv(xcodeVite, false)).toBe(sampleXcode);
  });

  test("runBundleCli emits JS (for Gradle BundleHermesCTask) and .hbc (with --bytecode) + source maps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-bundle-cli-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bundle-cli-test", type: "module" }));
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      symlinkSync(resolve(repoRoot, "node_modules/react-native"), join(dir, "node_modules/react-native"));
      symlinkSync(resolve(repoRoot, "node_modules/hermes-compiler"), join(dir, "node_modules/hermes-compiler"));
      writeFileSync(join(dir, "entry.ts"), `globalThis.__BUNDLE_CLI_OK = process.env.EXPO_OS;\n`);

      const jsOut = join(dir, "out/index.android.bundle");
      const jsMap = join(dir, "out/index.android.bundle.map");
      const assetsOut = join(dir, "out/res");
      const code1 = await runBundleCli(dir, [
        "--platform", "android",
        "--dev", "false",
        "--entry-file", "entry.ts",
        "--bundle-output", jsOut,
        "--sourcemap-output", jsMap,
        "--assets-dest", assetsOut,
      ]);
      expect(code1).toBe(0);
      expect(existsSync(jsOut)).toBe(true);
      expect(existsSync(jsMap)).toBe(true);
      expect(readFileSync(jsOut, "utf8")).toMatch(/["'`]android["'`]/);

      const hbcOut = join(dir, "out/main.hbc");
      const hbcMap = join(dir, "out/main.hbc.map");
      const code2 = await runBundleCli(dir, [
        "--platform", "ios",
        "--dev", "false",
        "--bytecode",
        "--entry-file", "entry.ts",
        "--bundle-output", hbcOut,
        "--sourcemap-output", hbcMap,
        "--assets-dest", join(dir, "out/ios-assets"),
      ]);
      expect(code2).toBe(0);
      const magic = readFileSync(hbcOut).subarray(0, 4);
      expect([...magic]).toEqual([0xc6, 0x1f, 0xbc, 0x03]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("expo-svelte doctor passes 100% on a Vite-only app with expoSvelte() in vite.config.ts and NO metro.config", () => {
    const root = makeFakeApp({});
    try {
      rmSync(join(root, "metro.config.js"), { force: true });
      rmSync(join(root, "metro.config.cjs"), { force: true });
      writeFileSync(
        join(root, "vite.config.ts"),
        `import { sveltekit } from "@sveltejs/kit/vite";\nimport { expoSvelte } from "expo-svelte/vite";\nexport default { plugins: [sveltekit(), expoSvelte()] };\n`,
      );
      expect(viteFinding(root)).toEqual({ state: "found", file: "vite.config.ts" });
      const checks = runChecks({
        appRoot: root,
        packageRoot: join(repository, "packages/expo-svelte"),
        node: "26.0.0",
        pnpm: () => "12.3.4",
      });
      const fails = checks.filter((c) => c.status === "fail");
      expect(fails).toEqual([]);
      expect(checks.some((c) => c.status === "pass" && c.message.includes("Vite 8 native bundler"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

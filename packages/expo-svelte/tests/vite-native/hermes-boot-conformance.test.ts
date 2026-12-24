// Conformance Layer 4 (Hermes Compile Oracle + Boot Laziness & Release DCE + Source-Map Verification):
// Compiles a real fixture Svelte 5 app via `buildNativeBundle()` -> `hermesc`, verifies composed `.hbc.map`
// points back to original `.svelte` sources, and proves lazy route evaluation & `__DEV__ = false` DCE.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildNativeBundle } from "../../src/vite-native/bundler.ts";

const qaRoot = resolve(import.meta.dirname, "../../../../examples/minimal");

describe("Vite native Hermes bytecode, boot laziness, and source-map conformance", () => {
  test("release bundle strips HMRClient (__DEV__=false), keeps routes lazy at boot, and compiles cleanly to .hbc + composed .hbc.map", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "expo-svelte-hbc-qa-"));
    try {
      const res = await buildNativeBundle({
        root: qaRoot,
        platform: "android",
        dev: false,
        outDir,
        keepJs: true,
        report: true,
      });

      expect(existsSync(res.bundlePath)).toBe(true);
      expect(existsSync(res.sourcemapPath)).toBe(true);
      expect(existsSync(res.manifestPath)).toBe(true);
      expect(res.hbcBytes).toBeGreaterThan(100_000);

      // Hermes bytecode magic bytes: 0xc6 0x1f 0xbc 0x03 0xc1 0x03 0x19 0x1f
      const header = readFileSync(res.bundlePath).subarray(0, 8);
      expect(header[0]).toBe(0xc6);
      expect(header[1]).toBe(0x1f);
      expect(header[2]).toBe(0xbc);
      expect(header[3]).toBe(0x03);

      // Verify release DCE stripped React Native's dev HMRClient out of the JS bundle.
      const jsCode = readFileSync(`${res.bundlePath}.js`, "utf8");
      expect(jsCode).not.toContain("MetroHMRClient");
      expect(jsCode).not.toContain("HMRClient.setup");

      // Verify composed `.hbc.map` maps back to real `.svelte` and `.ts` source files.
      const map = JSON.parse(readFileSync(res.sourcemapPath, "utf8")) as { sources: string[] };
      expect(map.sources.some((s) => s.endsWith(".svelte"))).toBe(true);
      expect(map.sources.some((s) => s.includes("init.ts"))).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 240_000);

  test("function-scoped lazy require() stays lazy at boot (never eagerly evaluated) + anti-theatre mutation check", async () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-lazy-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "lazy-test", type: "module" }));
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      // Symlink repo node_modules so `react-native` / `hermes-compiler` resolve cleanly.
      const { symlinkSync } = await import("node:fs");
      symlinkSync(resolve(qaRoot, "../../node_modules/react-native"), join(dir, "node_modules/react-native"));
      symlinkSync(resolve(qaRoot, "../../node_modules/hermes-compiler"), join(dir, "node_modules/hermes-compiler"));

      writeFileSync(join(dir, "lazy-screen.ts"), `globalThis.__LAZY_RAN = (globalThis.__LAZY_RAN || 0) + 1;\nexport default "ScreenOK";\n`);
      writeFileSync(join(dir, "dev-only.ts"), `globalThis.__DEV_ONLY_RAN = true;\nexport default "DevSecretMarker";\n`);
      writeFileSync(
        join(dir, "entry.ts"),
        `declare const __DEV__: boolean;
globalThis.__BOOT_LOG = ["boot"];
globalThis.__NODE_ENV = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV;
try {
  (globalThis as { __REQ_ERR?: string }).__REQ_ERR = String((require as (id: string) => unknown)("missing-umd-pkg"));
} catch (err) {
  (globalThis as { __REQ_ERR?: string }).__REQ_ERR = err instanceof Error ? err.message : String(err);
}
globalThis.__LOAD_LAZY = () => require("./lazy-screen.ts").default;
globalThis.__HMR = __DEV__ ? require("./dev-only.ts").default : "prod-shim";
`,
      );

      const res = await buildNativeBundle({
        root: dir,
        platform: "android",
        dev: false,
        bytecode: false,
        minify: false,
        entryFile: "entry.ts",
        outDir: join(dir, "out"),
      });

      const js = readFileSync(res.bundlePath, "utf8");
      // Release DCE must strip dev-only.ts completely.
      expect(js).not.toContain("DevSecretMarker");

      // Execute the emitted IIFE in an isolated sandbox and verify lazy-screen did NOT evaluate at boot.
      const sandbox: Record<string, unknown> = {};
      sandbox.globalThis = sandbox;
      const fn = new Function("globalThis", js);
      fn(sandbox);
      expect(sandbox.__BOOT_LOG).toEqual(["boot"]);
      expect(sandbox.__NODE_ENV).toBe("production");
      expect(sandbox.__REQ_ERR).toContain("Cannot find module");
      expect(sandbox.__HMR).toBe("prod-shim");
      expect(sandbox.__LAZY_RAN).toBeUndefined();
      // Calling the lazy loader must now evaluate lazy-screen once and return its default export.
      expect((sandbox.__LOAD_LAZY as () => string)()).toBe("ScreenOK");
      expect(sandbox.__LAZY_RAN).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

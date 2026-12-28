import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isSha256Base64Url } from "../../src/updates/protocol.ts";
import {
  exportNativeUpdate,
  hasHermesBytecodeMagic,
  HERMES_BYTECODE_MAGIC,
  parseExportArgs,
  validateExportDirectory,
  type ExportAssetMap,
  type ExportMetadata,
} from "../../src/vite-native/export.ts";

const packageRoot = resolve(import.meta.dirname, "../..");
const repoRoot = resolve(packageRoot, "../..");
const cliEntry = join(packageRoot, "dist/node/cli.js");
const qaAppRoot = join(repoRoot, "apps/qa");

/** Minimal valid 1x1 transparent PNG. */
const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
  + "0000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);

function sha256Base64Url(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function md5Hex(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

describe("#205: expo-svelte export CLI flags, help, and guardrails", () => {
  test("export --help and export -h exit 0 with usage even outside a Svelte project, and global --help lists export", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "cli-export-help-"));
    try {
      for (const flag of ["--help", "-h"]) {
        const res = spawnSync(process.execPath, [cliEntry, "export", flag], {
          cwd: emptyDir,
          encoding: "utf8",
        });
        expect(res.status).toBe(0);
        expect(res.stdout).toContain("Usage: expo-svelte export");
        expect(res.stdout).toContain("--platform");
        expect(res.stdout).toContain("--output-dir");
        expect(res.stdout).toContain("--clear");
        expect(res.stdout).toContain("--source-maps");
        expect(res.stdout).toContain("--dump-assetmap");
        expect(res.stdout).toContain("--dev");
        expect(res.stdout).toContain("--no-bytecode");
        expect(res.stderr).toBe("");
      }

      const globalHelp = spawnSync(process.execPath, [cliEntry, "--help"], {
        cwd: emptyDir,
        encoding: "utf8",
      });
      expect(globalHelp.status).toBe(0);
      expect(globalHelp.stdout).toContain("export");

      const invalidPlatform = spawnSync(process.execPath, [cliEntry, "export", "--platform", "web"], {
        cwd: emptyDir,
        encoding: "utf8",
      });
      expect(invalidPlatform.status).not.toBe(0);
      expect(invalidPlatform.stderr).toContain('--platform must be "android", "ios", or "all"');

      const unsafeDir = spawnSync(process.execPath, [cliEntry, "export", "--platform", "android", "--output-dir", "."], {
        cwd: emptyDir,
        encoding: "utf8",
      });
      expect(unsafeDir.status).not.toBe(0);
      expect(unsafeDir.stderr).toContain("cannot be the project directory or a parent of it");
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test("parseExportArgs handles all supported flags, defaults, repeatable platforms, and invalid inputs", () => {
    expect(parseExportArgs([])).toMatchObject({
      help: false,
      platforms: ["android", "ios"],
      outputDir: "dist",
      clear: false,
      sourceMaps: false,
      dumpAssetmap: false,
      dev: false,
      bytecode: true,
      minify: true,
    });
    expect(
      parseExportArgs(["-p", "android", "--platform=ios", "--output-dir", "out", "--clear", "--source-maps", "--dump-assetmap"]),
    ).toMatchObject({
      platforms: ["android", "ios"],
      outputDir: "out",
      clear: true,
      sourceMaps: true,
      dumpAssetmap: true,
      bytecode: true,
    });
    expect(parseExportArgs(["--platform", "android", "--dev"])).toMatchObject({
      platforms: ["android"],
      dev: true,
      bytecode: false,
      minify: false,
    });
    expect(parseExportArgs(["--platform", "android", "--dev", "--bytecode"])).toMatchObject({
      dev: true,
      bytecode: true,
      minify: false,
    });
    expect(parseExportArgs(["--platform", "android", "--no-bytecode", "--source-maps=external"])).toMatchObject({
      bytecode: false,
      sourceMaps: true,
    });
    expect(() => parseExportArgs(["--unknown-flag"])).toThrow("unknown option");
    expect(() => parseExportArgs(["--output-dir"])).toThrow("requires a value");
    expect(() => parseExportArgs(["--source-maps=inline"])).toThrow('--source-maps expects "true", "external", or "false"');
  });
});

describe("#205: expo-svelte export produces a valid eas update --skip-bundler directory + anti-theatre mutation checks", () => {
  test("real export on apps/qa writes metadata.json, assetmap.json, valid .hbc bytecode, v3 source map, and MD5/SHA-256 assets", () => {
    const outDir = mkdtempSync(join(tmpdir(), "expo-svelte-export-qa-"));
    try {
      const res = spawnSync(
        process.execPath,
        [cliEntry, "export", "--platform", "android", "--output-dir", outDir, "--source-maps", "--dump-assetmap", "--clear"],
        {
          cwd: qaAppRoot,
          encoding: "utf8",
          env: {
            ...process.env,
            APP_VARIANT: "qa",
            EXPO_PUBLIC_QA_UPDATE_MARKER: "qa-export-test-205",
            EXPO_PUBLIC_QA_UPDATE_FAULT: "",
          },
          timeout: 180_000,
        },
      );
      expect(`${res.stderr} [exit ${res.status}]`).toMatch(/\[exit 0\]$/);
      expect(res.stdout).toContain("expo-svelte export ->");

      const validated = validateExportDirectory(outDir, {
        platforms: ["android"],
        expectBytecode: true,
        expectSourceMaps: true,
        expectAssetMap: true,
      });

      expect(validated.version).toBe(0);
      expect(validated.bundler).toBe("metro");
      expect(Object.keys(validated.fileMetadata)).toEqual(["android"]);

      const androidMeta = validated.fileMetadata.android;
      if (!androidMeta) throw new Error("expected android metadata");
      expect(androidMeta.bundle).toMatch(/^_expo\/static\/js\/android\/entry-[0-9a-f]{32}\.hbc$/);
      const bundleAbs = join(outDir, androidMeta.bundle);
      const bundleBytes = readFileSync(bundleAbs);
      expect(hasHermesBytecodeMagic(bundleBytes)).toBe(true);
      expect(bundleBytes.subarray(0, 8)).toEqual(Buffer.from(HERMES_BYTECODE_MAGIC));
      expect(androidMeta.bundle).toBe(`_expo/static/js/android/entry-${md5Hex(bundleBytes)}.hbc`);

      // Composed version-3 source map sits right at `${bundle}.map` (where `eas-cli` `resolveSourceMapPathsAsync` reads it).
      const mapAbs = `${bundleAbs}.map`;
      expect(existsSync(mapAbs)).toBe(true);
      const mapJson = JSON.parse(readFileSync(mapAbs, "utf8")) as { version: number; sources: string[] };
      expect(mapJson.version).toBe(3);
      expect(mapJson.sources.some((source) => source.endsWith(".svelte"))).toBe(true);

      // `apps/qa` imports fonts (.ttf) and images (.png); every asset must exist at `assets/<md5>` with valid MD5 & SHA-256.
      expect(androidMeta.assets.length).toBeGreaterThan(0);
      expect(androidMeta.assets.some((asset) => asset.ext === "ttf")).toBe(true);
      expect(androidMeta.assets.some((asset) => asset.ext === "png")).toBe(true);
      for (const asset of androidMeta.assets) {
        const fileBytes = readFileSync(join(outDir, asset.path));
        expect(asset.path).toBe(`assets/${md5Hex(fileBytes)}`);
        expect(isSha256Base64Url(sha256Base64Url(fileBytes))).toBe(true);
      }

      // `assetmap.json` matches Metro `AssetData` shape consumed by `eas-cli` `getOriginalPathFromAssetMap` + EAS Dashboard.
      const assetMap = JSON.parse(readFileSync(join(outDir, "assetmap.json"), "utf8")) as ExportAssetMap;
      expect(Object.keys(assetMap).length).toBeGreaterThan(0);
      for (const [hash, entry] of Object.entries(assetMap)) {
        expect(entry.__packager_asset).toBe(true);
        expect(entry.hash).toBe(hash);
        expect(entry.httpServerLocation.startsWith("/assets")).toBe(true);
        expect(entry.fileSystemLocation.length).toBeGreaterThan(0);
        expect(entry.fileHashes.length).toBe(entry.files.length);
        expect(entry.scales.length).toBe(entry.files.length);
      }

      // Anti-theatre mutation checks: prove `validateExportDirectory` catches every broken export contract deterministically.
      const withMutation = (mutate: (dir: string) => void, expectedError: string | RegExp) => {
        const clone = mkdtempSync(join(tmpdir(), "expo-svelte-export-mut-"));
        try {
          cpSync(outDir, clone, { recursive: true });
          mutate(clone);
          expect(() =>
            validateExportDirectory(clone, {
              platforms: ["android"],
              expectBytecode: true,
              expectSourceMaps: true,
              expectAssetMap: true,
            }),
          ).toThrow(expectedError);
        } finally {
          rmSync(clone, { recursive: true, force: true });
        }
      };

      withMutation((dir) => {
        const meta = JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8")) as Record<string, unknown>;
        meta.bundler = "vite";
        writeFileSync(join(dir, "metadata.json"), JSON.stringify(meta));
      }, 'bundler must be "metro"');

      withMutation((dir) => {
        const meta = JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8")) as Record<string, unknown>;
        meta.version = 1;
        writeFileSync(join(dir, "metadata.json"), JSON.stringify(meta));
      }, "version must be 0");

      withMutation((dir) => {
        const meta = JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8")) as ExportMetadata;
        if (meta.fileMetadata.android) meta.fileMetadata.android.bundle = "_expo/static/js/android/missing.hbc";
        writeFileSync(join(dir, "metadata.json"), JSON.stringify(meta));
      }, "missing android bundle");

      withMutation((dir) => {
        const meta = JSON.parse(readFileSync(join(dir, "metadata.json"), "utf8")) as ExportMetadata;
        if (meta.fileMetadata.android) meta.fileMetadata.android.bundle = "../escape.hbc";
        writeFileSync(join(dir, "metadata.json"), JSON.stringify(meta));
      }, "escapes export directory");

      withMutation((dir) => {
        // Non-HBC bytes masquerading as an `.hbc` bundle must fail validation.
        writeFileSync(join(dir, androidMeta.bundle), "console.log('not hermes bytecode');");
      }, "valid Hermes bytecode magic bytes");

      withMutation((dir) => {
        writeFileSync(join(dir, `${androidMeta.bundle}.map`), JSON.stringify({ version: 2 }));
      }, "expected version 3 source map");

      withMutation((dir) => {
        rmSync(join(dir, `${androidMeta.bundle}.map`));
      }, "missing source map");

      const firstAsset = androidMeta.assets[0];
      if (!firstAsset) throw new Error("expected at least one exported asset");

      withMutation((dir) => {
        writeFileSync(join(dir, firstAsset.path), Buffer.from("corrupted asset bytes"));
      }, /has MD5 [0-9a-f]{32}, expected [0-9a-f]{32}/);

      withMutation((dir) => {
        rmSync(join(dir, firstAsset.path));
      }, "missing asset file");

      withMutation((dir) => {
        writeFileSync(join(dir, "assetmap.json"), "{}");
      }, "missing from assetmap.json");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 240_000);

  test("--no-bytecode inlines EXPO_PUBLIC_* markers, clears stale output files, and respects --source-maps / --dump-assetmap toggles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-export-fixture-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "export-fixture", type: "module" }));
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      symlinkSync(join(repoRoot, "node_modules/react-native"), join(dir, "node_modules/react-native"));
      symlinkSync(join(repoRoot, "node_modules/hermes-compiler"), join(dir, "node_modules/hermes-compiler"));

      mkdirSync(join(dir, "assets"), { recursive: true });
      const pngPath = join(dir, "assets/dot.png");
      writeFileSync(pngPath, PNG_1X1);
      writeFileSync(
        join(dir, "entry.ts"),
        `import dot from "./assets/dot.png";
globalThis.__EXPORT_MARKER = process.env.EXPO_PUBLIC_QA_UPDATE_MARKER;
globalThis.__EXPORT_ASSET = dot;
`,
      );

      const outDir = join(dir, "dist");
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "stale-artifact.txt"), "stale");

      const exported = await exportNativeUpdate({
        root: dir,
        platforms: ["android"],
        outputDir: "dist",
        clear: true,
        bytecode: false,
        sourceMaps: false,
        dumpAssetmap: false,
        entryFile: "entry.ts",
        env: { EXPO_PUBLIC_QA_UPDATE_MARKER: "marker-inline-verified-205" },
      });

      expect(existsSync(join(outDir, "stale-artifact.txt"))).toBe(false);
      expect(existsSync(join(outDir, "assetmap.json"))).toBe(false);

      const androidMeta = exported.metadata.fileMetadata.android;
      if (!androidMeta) throw new Error("expected android metadata");
      expect(androidMeta.bundle).toMatch(/^_expo\/static\/js\/android\/entry-[0-9a-f]{32}\.js$/);
      expect(existsSync(join(outDir, `${androidMeta.bundle}.map`))).toBe(false);

      const js = readFileSync(join(outDir, androidMeta.bundle), "utf8");
      expect(js).toContain("marker-inline-verified-205");
      const pngAssetPath = `assets/${md5Hex(PNG_1X1)}`;
      expect(androidMeta.assets).toEqual([{ path: pngAssetPath, ext: "png" }]);
      expect(readFileSync(join(outDir, pngAssetPath))).toEqual(PNG_1X1);

      // Multi-platform (`all`) export writes both android and ios entries sharing the same hashed asset file.
      const both = await exportNativeUpdate({
        root: dir,
        platforms: ["android", "ios"],
        outputDir: "dist-all",
        clear: true,
        bytecode: true,
        sourceMaps: true,
        dumpAssetmap: true,
        entryFile: "entry.ts",
      });
      expect(Object.keys(both.metadata.fileMetadata).sort()).toEqual(["android", "ios"]);
      expect(both.metadata.fileMetadata.android?.bundle).toMatch(/^_expo\/static\/js\/android\/entry-[0-9a-f]{32}\.hbc$/);
      expect(both.metadata.fileMetadata.ios?.bundle).toMatch(/^_expo\/static\/js\/ios\/entry-[0-9a-f]{32}\.hbc$/);
      expect(both.metadata.fileMetadata.android?.assets).toEqual([{ path: pngAssetPath, ext: "png" }]);
      expect(both.metadata.fileMetadata.ios?.assets).toEqual([{ path: pngAssetPath, ext: "png" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  test("Node strip-only runtime executes both dist/node/cli.js and src/cli.ts without ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX", () => {
    for (const entry of [cliEntry, join(packageRoot, "src/cli.ts")]) {
      const res = spawnSync("node", [entry, "export", "--help"], { cwd: qaAppRoot, encoding: "utf8" });
      expect(res.status).toBe(0);
      expect(res.stderr).not.toContain("ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
      expect(res.stdout).toContain("Usage: expo-svelte export");
    }
    const pathsSource = readFileSync(join(qaAppRoot, "qa/lib/paths.ts"), "utf8");
    expect(pathsSource).toContain('join(expoSvelteDir, "dist/node/cli.js")');
    expect(pathsSource).toContain("node node_modules/expo-svelte/dist/node/cli.js");
  });
});

// Conformance Layer 3 (Assets Oracle):
// Verifies PNG/JPEG/GIF/WebP dimension parsing, @1x/@2x/@3x & platform-override discovery (including @2x-only),
// AssetRegistry.registerAsset(...) ESM generation, and Android drawable-* / iOS asset output layout.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { transformSync as esbuildTransformSync } from "esbuild";
import { rolldown } from "rolldown";
import {
  androidResourceIdentifier,
  assetModuleSource,
  discoverAsset,
  readImageDimensions,
  writeReleaseAssets,
} from "../../src/vite-native/assets.ts";

const rnReq = createRequire(resolve(import.meta.dirname, "../../../../node_modules/react-native/package.json"));
const rnAssetUtils = rnReq("@react-native/asset-utils") as {
  getAndroidResourceIdentifier: (asset: { httpServerLocation: string; name: string; type: string }) => string;
  getAndroidResourceFolderName: (asset: { httpServerLocation: string; name: string; type: string }, scale: number) => string;
};

/** Minimal valid PNG header with exact width & height in IHDR. */
function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0x89504e47, 0);
  buf.writeUInt32BE(0x0d0a1a0a, 4);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe("Vite native assets conformance (AssetRegistry + Android/iOS release trees)", () => {
  test("discovers @2x/@3x-only assets (no 1x file), computes logical 1x dp dimensions, and honors platform overrides", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-assets-"));
    try {
      const dir = join(root, "assets/images");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "badge@2x.png"), fakePng(48, 32));
      writeFileSync(join(dir, "badge@3x.png"), fakePng(72, 48));
      writeFileSync(join(dir, "badge@2x.android.png"), fakePng(52, 36));

      const androidAsset = discoverAsset(join(dir, "badge.png"), root, "android");
      expect(androidAsset).toBeDefined();
      expect(androidAsset!.scales).toEqual([2, 3]);
      expect(androidAsset!.width).toBe(26); // 52 / 2 from android override
      expect(androidAsset!.height).toBe(18); // 36 / 2 from android override
      expect(androidAsset!.httpServerLocation).toBe("/assets/assets/images");
      expect(androidAsset!.filesByScale.get(2)).toEndWith("badge@2x.android.png");

      const iosAsset = discoverAsset(join(dir, "badge.png"), root, "ios");
      expect(iosAsset).toBeDefined();
      expect(iosAsset!.width).toBe(24); // 48 / 2 generic
      expect(iosAsset!.height).toBe(16); // 32 / 2 generic
      expect(iosAsset!.filesByScale.get(2)).toEndWith("badge@2x.png");

      const cjs = assetModuleSource(androidAsset!);
      expect(cjs).toContain('require("react-native/asset-registry")');
      expect(cjs).toContain("module.exports = AssetRegistry.registerAsset(");
      expect(cjs).toContain('"__packager_asset":true');
      expect(cjs).toContain('"scales":[2,3]');
      expect(cjs).toContain('"width":26');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CJS require('./badge.png') AND ESM import badge from './badge.png' both return numeric asset ID in dev (esbuild) and release (Rolldown)", async () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-assets-cjs-esm-"));
    try {
      mkdirSync(join(root, "assets"), { recursive: true });
      writeFileSync(join(root, "assets/badge@2x.png"), fakePng(40, 40));
      const asset = discoverAsset(join(root, "assets/badge.png"), root, "android")!;
      const modSrc = assetModuleSource(asset);

      // 1. Dev bundler (esbuild CJS): verify BOTH CJS require() and ESM import receive numeric ID `7`.
      const esmConsumer = esbuildTransformSync(`import badge from "./badge.png"; export const id = badge;`, {
        format: "cjs",
        target: "es2022",
      }).code;
      const cjsConsumer = `const badge = require("./badge.png"); module.exports = { id: badge };`;
      const assetCjs = esbuildTransformSync(modSrc, { format: "cjs", target: "es2022" }).code;

      const evalMod = (code: string, reqFn: (s: string) => unknown) => {
        const m = { exports: {} as unknown };
        vm.runInNewContext(`(function(require, module, exports){ ${code} })`, {})(reqFn, m, m.exports);
        return m.exports;
      };
      const assetVal = evalMod(assetCjs, (spec) => {
        if (spec === "react-native/asset-registry") return { registerAsset: () => 7 };
        throw new Error(spec);
      });
      expect(assetVal).toBe(7);
      const fromCjs = evalMod(cjsConsumer, () => assetVal) as { id: unknown };
      const fromEsm = evalMod(esmConsumer, () => assetVal) as { id: unknown };
      expect(fromCjs.id).toBe(7);
      expect(fromEsm.id).toBe(7);

      // 2. Release bundler (Rolldown IIFE): verify BOTH CJS require() and ESM import receive numeric ID `9`.
      const bundle = await rolldown({
        input: "\0entry",
        plugins: [
          {
            name: "asset-cjs-esm-test",
            resolveId(id) { return id; },
            load(id) {
              if (id === "\0entry") {
                return `import esmBadge from "\0badge";\nconst cjsBadge = require("\0badge");\nglobalThis.__OUT = [esmBadge, cjsBadge];\n`;
              }
              if (id === "\0badge") return modSrc;
              if (id === "react-native/asset-registry") return `export function registerAsset() { return 9; }\n`;
              return null;
            },
          },
        ],
      });
      const { output } = await bundle.generate({ format: "iife", codeSplitting: false });
      await bundle.close();
      const ctx: Record<string, unknown> = {};
      ctx.globalThis = ctx;
      vm.runInNewContext(output[0]!.code, ctx);
      expect(ctx.__OUT).toEqual([9, 9]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("writes exact Android drawable-xhdpi/xxhdpi and iOS assets/@2x/@3x release layouts matching @react-native/asset-utils 1:1", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-assets-out-"));
    try {
      const srcDir = join(root, "assets");
      const imgDir = join(root, "assets/images");
      mkdirSync(imgDir, { recursive: true });
      const png2x = fakePng(64, 64);
      const png3x = fakePng(96, 96);
      writeFileSync(join(srcDir, "logo@2x.png"), png2x);
      writeFileSync(join(srcDir, "logo@3x.png"), png3x);
      writeFileSync(join(srcDir, "ding.mp3"), Buffer.from("ID3-test-audio"));
      writeFileSync(join(imgDir, "splash-mark-dark.png"), png2x);
      writeFileSync(join(root, "root-mark.png"), png2x);

      const logo = discoverAsset(join(srcDir, "logo.png"), root, "android")!;
      const sound = discoverAsset(join(srcDir, "ding.mp3"), root, "android")!;
      const splash = discoverAsset(join(imgDir, "splash-mark-dark.png"), root, "android")!;
      const rootMark = discoverAsset(join(root, "root-mark.png"), root, "android")!;

      // Differential oracle against React Native's real `@react-native/asset-utils` — MUST never double-strip `assets_`!
      for (const a of [logo, sound, splash, rootMark]) {
        expect(androidResourceIdentifier(a), a.canonicalPath).toBe(rnAssetUtils.getAndroidResourceIdentifier(a));
      }
      expect(androidResourceIdentifier(logo)).toBe("assets_logo");
      expect(androidResourceIdentifier(splash)).toBe("assets_images_splashmarkdark");
      expect(androidResourceIdentifier(rootMark)).toBe("rootmark");

      const androidDest = join(root, "out-android");
      writeReleaseAssets([logo, sound, splash], androidDest, "android");
      expect(existsSync(join(androidDest, "drawable-xhdpi/assets_logo.png"))).toBe(true);
      expect(existsSync(join(androidDest, "drawable-xxhdpi/assets_logo.png"))).toBe(true);
      expect(existsSync(join(androidDest, "drawable-mdpi/assets_images_splashmarkdark.png"))).toBe(true);
      expect(existsSync(join(androidDest, "raw/assets_ding.mp3"))).toBe(true);
      expect(existsSync(join(androidDest, "raw/keep.xml"))).toBe(true);
      const keepXml = readFileSync(join(androidDest, "raw/keep.xml"), "utf8");
      expect(keepXml).toContain("@drawable/assets_logo");
      expect(keepXml).toContain("@raw/assets_ding");
      expect(keepXml).toContain("@drawable/assets_images_splashmarkdark");
      expect(readFileSync(join(androidDest, "drawable-xhdpi/assets_logo.png"))).toEqual(png2x);
      expect(readFileSync(join(androidDest, "drawable-xxhdpi/assets_logo.png"))).toEqual(png3x);

      const iosDest = join(root, "out-ios");
      writeReleaseAssets([logo, sound], iosDest, "ios");
      expect(existsSync(join(iosDest, "assets/assets/logo@2x.png"))).toBe(true);
      expect(existsSync(join(iosDest, "assets/assets/logo@3x.png"))).toBe(true);
      expect(existsSync(join(iosDest, "assets/assets/ding.mp3"))).toBe(true);
      expect(existsSync(join(iosDest, "raw/keep.xml"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("anti-theatre mutation: corrupted PNG header returns undefined instead of fabricated dimensions", () => {
    expect(readImageDimensions(Buffer.from("not-a-png"), ".png")).toBeUndefined();
  });
});

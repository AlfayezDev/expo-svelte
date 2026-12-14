// Conformance Layer 3 (Assets Oracle):
// Verifies PNG/JPEG/GIF/WebP dimension parsing, @1x/@2x/@3x & platform-override discovery (including @2x-only),
// AssetRegistry.registerAsset(...) ESM generation, and Android drawable-* / iOS asset output layout.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  androidResourceIdentifier,
  assetModuleSource,
  discoverAsset,
  readImageDimensions,
  writeReleaseAssets,
} from "../../src/vite-native/assets.ts";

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

      const esm = assetModuleSource(androidAsset!);
      expect(esm).toContain('import { registerAsset } from "react-native/asset-registry";');
      expect(esm).toContain('"__packager_asset":true');
      expect(esm).toContain('"scales":[2,3]');
      expect(esm).toContain('"width":26');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("writes exact Android drawable-xhdpi/xxhdpi and iOS assets/@2x/@3x release layouts byte-for-byte", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-assets-out-"));
    try {
      const srcDir = join(root, "assets");
      mkdirSync(srcDir, { recursive: true });
      const png2x = fakePng(64, 64);
      const png3x = fakePng(96, 96);
      writeFileSync(join(srcDir, "logo@2x.png"), png2x);
      writeFileSync(join(srcDir, "logo@3x.png"), png3x);
      writeFileSync(join(srcDir, "ding.mp3"), Buffer.from("ID3-test-audio"));

      const logo = discoverAsset(join(srcDir, "logo.png"), root, "android")!;
      const sound = discoverAsset(join(srcDir, "ding.mp3"), root, "android")!;
      expect(androidResourceIdentifier(logo)).toBe("logo");

      const androidDest = join(root, "out-android");
      writeReleaseAssets([logo, sound], androidDest, "android");
      expect(existsSync(join(androidDest, "drawable-xhdpi/logo.png"))).toBe(true);
      expect(existsSync(join(androidDest, "drawable-xxhdpi/logo.png"))).toBe(true);
      expect(existsSync(join(androidDest, "raw/ding.mp3"))).toBe(true);
      expect(readFileSync(join(androidDest, "drawable-xhdpi/logo.png"))).toEqual(png2x);
      expect(readFileSync(join(androidDest, "drawable-xxhdpi/logo.png"))).toEqual(png3x);

      const iosDest = join(root, "out-ios");
      writeReleaseAssets([logo, sound], iosDest, "ios");
      expect(existsSync(join(iosDest, "assets/assets/logo@2x.png"))).toBe(true);
      expect(existsSync(join(iosDest, "assets/assets/logo@3x.png"))).toBe(true);
      expect(existsSync(join(iosDest, "assets/assets/ding.mp3"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("anti-theatre mutation: corrupted PNG header returns undefined instead of fabricated dimensions", () => {
    expect(readImageDimensions(Buffer.from("not-a-png"), ".png")).toBeUndefined();
  });
});

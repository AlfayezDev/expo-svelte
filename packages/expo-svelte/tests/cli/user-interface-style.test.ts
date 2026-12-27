import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileModsAsync } from "@expo/config-plugins";
import { getPrebuildConfigAsync } from "@expo/prebuild-config";
import { applyUserInterfaceStyle, hasSystemUi, userInterfaceStyleMetaData, userInterfaceStyleOf } from "../../src/user-interface-style.ts";

/**
 * The app's light or dark mode on Android (`src/user-interface-style.ts`): the plugin writes the app's `userInterfaceStyle` as meta-data, which svelte-core sets as the night mode
 * (`SvelteAppearancePackage`, whose rules `src/test/appearance.sh` checks against this name), so Android keeps the mode iOS keeps. An app with `expo-system-ui` keeps that package's way.
 */
test("the style is Android's own, else the app's, else Expo's default, and nothing else is one", () => {
  expect(userInterfaceStyleOf({})).toBe("light");
  expect(userInterfaceStyleOf({ userInterfaceStyle: "automatic" })).toBe("automatic");
  expect(userInterfaceStyleOf({ userInterfaceStyle: "automatic", android: { userInterfaceStyle: "dark" } })).toBe("dark");
  expect(() => userInterfaceStyleOf({ userInterfaceStyle: "sepia" as never })).toThrow('userInterfaceStyle must be "light", "dark" or "automatic", not "sepia"');
});

test("the meta-data is written once, replaced by the next prebuild's, and taken away for an app with expo-system-ui", () => {
  const application = { $: { "android:name": ".MainApplication" }, "meta-data": [{ $: { "android:name": "other", "android:value": "kept" } }] } as Parameters<typeof applyUserInterfaceStyle>[0];
  applyUserInterfaceStyle(application, "light");
  applyUserInterfaceStyle(application, "automatic");
  expect(application["meta-data"]).toEqual([
    { $: { "android:name": "other", "android:value": "kept" } },
    { $: { "android:name": userInterfaceStyleMetaData, "android:value": "automatic" } },
  ]);
  applyUserInterfaceStyle(application, null);
  expect(application["meta-data"]).toEqual([{ $: { "android:name": "other", "android:value": "kept" } }]);
});

test("expo-system-ui is found among the app's dependencies or dev dependencies, and a project without a package.json has none", () => {
  const root = mkdtempSync(join(tmpdir(), "ui-style-"));
  try {
    expect(hasSystemUi(root)).toBe(false);
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { expo: "57.0.30" } }));
    expect(hasSystemUi(root)).toBe(false);
    writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { "expo-system-ui": "~57.0.0" } }));
    expect(hasSystemUi(root)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#205 item 7: suppresses false-positive expo-system-ui warning when absent while keeping UIUserInterfaceStyle & Android meta-data parity", async () => {
  const pkgRoot = resolve(import.meta.dirname, "../..");
  const pluginPath = join(pkgRoot, "app.plugin.js");

  const makeScratchProject = (withSystemUi: boolean) => {
    const root = mkdtempSync(join(tmpdir(), "expo-ui-style-prebuild-"));
    mkdirSync(join(root, "src/routes"), { recursive: true });
    mkdirSync(join(root, "android/app/src/main/java/io/e/a"), { recursive: true });
    mkdirSync(join(root, "android/app/src/main/res/values"), { recursive: true });
    mkdirSync(join(root, "ios/App"), { recursive: true });

    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        name: "ui-style-probe",
        dependencies: {
          expo: "57.0.30",
          "react-native": "0.89.0",
          ...(withSystemUi ? { "expo-system-ui": "~57.0.0" } : {}),
        },
      }),
    );
    writeFileSync(
      join(root, "app.json"),
      JSON.stringify({
        expo: {
          name: "App",
          slug: "app",
          userInterfaceStyle: "automatic",
          android: { package: "io.e.a" },
          ios: { bundleIdentifier: "io.e.a" },
          plugins: [pluginPath],
        },
      }),
    );
    writeFileSync(
      join(root, "android/app/src/main/AndroidManifest.xml"),
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:name=".MainApplication"><activity android:name=".MainActivity" /></application></manifest>`,
    );
    writeFileSync(join(root, "android/settings.gradle"), `autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)\nextensions.configure(com.facebook.react.ReactSettingsExtension) {}\n`);
    writeFileSync(join(root, "android/app/build.gradle"), `android {}\n`);
    writeFileSync(
      join(root, "android/app/src/main/java/io/e/a/MainApplication.kt"),
      `package io.e.a\nclass MainApplication {\n  // add(MyReactNativePackage())\n  override fun onCreate() {\n    loadReactNative(this)\n    ApplicationLifecycleDispatcher.onApplicationCreate(this)\n  }\n}\n`,
    );
    writeFileSync(
      join(root, "android/app/src/main/java/io/e/a/MainActivity.kt"),
      `package io.e.a\nclass MainActivity : ReactActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(null)\n  }\n  override fun createReactActivityDelegate() = DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled) {}\n}\n`,
    );
    writeFileSync(join(root, "ios/Podfile"), `use_expo_modules!\nconfig = use_native_modules!(config_command)\n`);
    writeFileSync(
      join(root, "ios/App/AppDelegate.swift"),
      `import UIKit\nclass AppDelegate {\n  var reactNativeFactory: RCTReactNativeFactory?\n}\n`,
    );
    writeFileSync(join(root, "ios/App/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict></dict></plist>\n`);
    return root;
  };

  // 1. Without expo-system-ui: zero "Install expo-system-ui" warnings, UIUserInterfaceStyle="Automatic" and Android meta-data="automatic".
  const rootWithout = makeScratchProject(false);
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const { exp } = await getPrebuildConfigAsync(rootWithout, { platforms: ["android", "ios"] });
    const compiled = await compileModsAsync(exp, {
      projectRoot: rootWithout,
      introspect: true,
      platforms: ["android", "ios"],
      assertMissingModProviders: false,
    });
    expect(warnings.some((w) => w.includes("Install expo-system-ui"))).toBe(false);
    expect((exp._internal?.pluginHistory as Record<string, unknown>)?.["expo-system-ui"]).toBeDefined();

    const modResults = compiled._internal?.modResults as {
      android?: { manifest?: { manifest?: { application?: Array<{ "meta-data"?: Array<{ $?: Record<string, string> }> }> } } };
      ios?: { infoPlist?: Record<string, unknown> };
    };
    const meta = modResults?.android?.manifest?.manifest?.application?.[0]?.["meta-data"] ?? [];
    expect(meta.find((m) => m.$?.["android:name"] === userInterfaceStyleMetaData)?.$?.["android:value"]).toBe("automatic");
    expect(modResults?.ios?.infoPlist?.UIUserInterfaceStyle).toBe("Automatic");
  } finally {
    console.warn = origWarn;
    rmSync(rootWithout, { recursive: true, force: true });
  }

  // 2. Negative/mutation check: when expo-system-ui IS listed in package.json, pluginHistory is left for expo-system-ui.
  const rootWith = makeScratchProject(true);
  try {
    const { exp } = await getPrebuildConfigAsync(rootWith, { platforms: ["android", "ios"] });
    expect((exp._internal?.pluginHistory as Record<string, { version?: string }>)?.["expo-system-ui"]?.version).not.toBe(
      "left out of autolinking",
    );
  } finally {
    rmSync(rootWith, { recursive: true, force: true });
  }
});

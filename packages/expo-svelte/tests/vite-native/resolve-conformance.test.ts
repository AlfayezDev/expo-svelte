// Conformance Layers 1 & 2: verifies Vite native resolution across every policy rule,
// platform extension upgrade, vendored/optional library redirect, SvelteKit module, dual-package ESM safety,
// server-only guard, and live-direction auto-shim — plus negative mutation checks proving the oracle catches breaks.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { platformExtensions } from "../../src/native-resolution.ts";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeResolvePlugin, resolveWithPlatformExtensions, VIRTUAL_ENV_PUBLIC, VIRTUAL_ROUTES } from "../../src/vite-native/resolve.ts";
import { sourceFile } from "../../src/package-root.ts";

const qaRoot = resolve(import.meta.dirname, "../../../../apps/qa");

async function viteResolve(
  plugin: ReturnType<typeof createNativeResolvePlugin>["plugin"],
  specifier: string,
  importer?: string,
  fallback?: (s: string, imp?: string) => string | null,
): Promise<string | null> {
  const hook = typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler;
  if (!hook) throw new Error("resolveId hook missing");
  const ctx = {
    async resolve(s: string, imp?: string) {
      const hit = fallback?.(s, imp);
      return hit ? { id: hit, external: false } : null;
    },
  };
  const out = await (hook as (this: typeof ctx, s: string, imp?: string, opts?: object) => Promise<unknown>).call(ctx, specifier, importer, {});
  if (!out) return null;
  return typeof out === "string" ? out : (out as { id: string }).id;
}

describe("Vite native resolution conformance (1:1 with Metro + Svelte/Vite defaults)", () => {
  test("platform-first resolution upgrades explicit .js imports (e.g. Platform.js -> Platform.android.js / Platform.ios.js)", async () => {
    const androidOpts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const iosOpts = resolveNativeOptions({ root: qaRoot, platform: "ios", dev: false });
    const { plugin: androidPlugin } = createNativeResolvePlugin(androidOpts);
    const { plugin: iosPlugin } = createNativeResolvePlugin(iosOpts);

    const androidPlatform = await viteResolve(androidPlugin, "react-native/Libraries/Utilities/Platform");
    const iosPlatform = await viteResolve(iosPlugin, "react-native/Libraries/Utilities/Platform");
    expect(androidPlatform).toEndWith("react-native/Libraries/Utilities/Platform.android.js");
    expect(iosPlatform).toEndWith("react-native/Libraries/Utilities/Platform.ios.js");
    // Explicit `.js` extension still upgrades to platform file (matching RN `exports` "./Libraries/*": "./Libraries/*.js").
    const androidExplicit = await viteResolve(androidPlugin, "react-native/Libraries/Utilities/Platform.js");
    expect(androidExplicit).toEndWith("react-native/Libraries/Utilities/Platform.android.js");
  });

  test("RN 0.89 private subpaths & AssetRegistry resolve cleanly without missing-exports failures", async () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const { plugin } = createNativeResolvePlugin(opts);
    const microtasks = await viteResolve(plugin, "react-native/src/private/webapis/microtasks/specs/NativeMicrotasks");
    const assetReg = await viteResolve(plugin, "react-native/asset-registry");
    const privateAssetReg = await viteResolve(plugin, "react-native/src/private/assets/AssetRegistry");
    expect(microtasks).toEndWith("NativeMicrotasks.js");
    expect(assetReg).toEndWith("src/asset-registry.js");
    expect(privateAssetReg).toEndWith("AssetRegistry.js");
  });

  test("core policy rules (LITE_ORIGINS, RENDERER_STUBS, InitializeCore, crypto, $app/*, svelte)", async () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const { plugin: vitePlugin } = createNativeResolvePlugin(opts);

    const cases: Array<{ label: string; origin: string; spec: string; expected: string; fakeReal?: string }> = [
      { label: "LITE_ORIGINS react-native", origin: "/app/node_modules/expo-file-system/build/index.js", spec: "react-native", expected: sourceFile("fabric/react-native-lite.ts") },
      { label: "react-native-svg react-native", origin: "/app/node_modules/react-native-svg/src/index.ts", spec: "react-native", expected: sourceFile("fabric/react-native-lite.ts") },
      { label: "esm-env", origin: "/app/src/a.ts", spec: "esm-env", expected: sourceFile("environment.ts") },
      { label: "svelte/reactivity/window", origin: "/app/src/a.svelte", spec: "svelte/reactivity/window", expected: sourceFile("reactivity-window.ts") },
      { label: "$app/navigation", origin: "/app/src/a.svelte", spec: "$app/navigation", expected: sourceFile("kit/navigation.ts") },
      { label: "$app/state", origin: "/app/src/a.svelte", spec: "$app/state", expected: sourceFile("kit/state.ts") },
      { label: "$app/env", origin: "/app/src/a.svelte", spec: "$app/env", expected: sourceFile("kit/env.ts") },
      { label: "$app/paths", origin: "/app/src/a.svelte", spec: "$app/paths", expected: sourceFile("kit/paths.ts") },
      { label: "AppRegistry stub", origin: "/app/node_modules/expo/index.js", spec: "react-native/Libraries/ReactNative/AppRegistry", fakeReal: "/rn/react-native/Libraries/ReactNative/AppRegistry.js", expected: sourceFile("runtime/app-registry.ts") },
      { label: "InitializeCore -> init.ts", origin: "/app/node_modules/expo/src/winter/index.js", spec: "react-native/Libraries/Core/InitializeCore", fakeReal: "/rn/react-native/Libraries/Core/InitializeCore.js", expected: sourceFile("init.ts") },
      { label: "expo-video lean resolveAssetSource", origin: "/app/vendor/expo-video/index.js", spec: "./resolveAssetSource", fakeReal: "/app/node_modules/expo-video/build/resolveAssetSource.js", expected: sourceFile("fabric/expo-video-asset-source.ts") },
    ];

    for (const entry of cases) {
      const viteTarget = await viteResolve(
        vitePlugin,
        entry.spec,
        entry.origin,
        entry.fakeReal ? () => entry.fakeReal! : undefined,
      );
      expect(viteTarget, `policy mismatch on ${entry.label}`).toBe(entry.expected);
    }
  });

  test("Svelte resolves client browser runtime (never SSR index-server.js)", async () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const { plugin } = createNativeResolvePlugin(opts);
    const svelteMain = await viteResolve(plugin, "svelte", join(qaRoot, "src/App.svelte"));
    expect(svelteMain).toBeTruthy();
    expect(svelteMain).not.toContain("index-server");
    expect(svelteMain).toContain("index-client");
  });

  test("server-only specifiers and .server.ts files fail loudly (mutation/safety gate)", async () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const { plugin } = createNativeResolvePlugin(opts);
    await expect(viteResolve(plugin, "$app/server", join(qaRoot, "src/a.ts"))).rejects.toThrow(/Server-only import/);
    await expect(viteResolve(plugin, "$env/static/private", join(qaRoot, "src/a.ts"))).rejects.toThrow(/Server-only import/);
    await expect(
      viteResolve(plugin, "./secret.server", join(qaRoot, "src/a.ts"), () => join(qaRoot, "src/secret.server.ts")),
    ).rejects.toThrow(/Server-only file/);
  });

  test("$env/static/public and virtual routes resolve as idiomatic Svelte/Vite virtual modules", async () => {
    const opts = resolveNativeOptions({
      root: qaRoot,
      platform: "android",
      dev: false,
      env: { PUBLIC_API: "https://api.example.test", EXPO_PUBLIC_FLAG: "on" },
    });
    const { plugin } = createNativeResolvePlugin(opts);
    expect(await viteResolve(plugin, "$env/static/public", join(qaRoot, "src/a.ts"))).toBe(VIRTUAL_ENV_PUBLIC);
    expect(await viteResolve(plugin, "expo-svelte/routes", join(qaRoot, "src/a.ts"))).toBe(VIRTUAL_ROUTES);

    // `crypto` / `node:crypto` resolve to `react-native-quick-crypto` via `expo-svelte`'s direct dependency,
    // and `expo-crypto` shims onto `react-native-quick-crypto` when the app doesn't install `expo-crypto`.
    const nodeCrypto = await viteResolve(plugin, "node:crypto", join(qaRoot, "src/a.ts"));
    expect(nodeCrypto).toContain("react-native-quick-crypto");
    const exampleRoot = resolve(import.meta.dirname, "../../../../apps/example");
    const exampleOpts = resolveNativeOptions({ root: exampleRoot, platform: "android", dev: false });
    expect(exampleOpts.expoCryptoShim).toBe(true);
    expect(exampleOpts.liveDirectionRoot).toContain("react-native-live-direction");
    const { plugin: examplePlugin } = createNativeResolvePlugin(exampleOpts);
    expect(await viteResolve(examplePlugin, "expo-crypto", join(exampleRoot, "src/a.ts"))).toBe("\0expo-svelte:expo-crypto");
    // Built-in live-direction shim activates automatically even when the app's own package.json does not declare `react-native-live-direction`.
    const shimmedI18n = await viteResolve(examplePlugin, "react-native/Libraries/ReactNative/I18nManager", join(exampleRoot, "src/a.ts"));
    expect(shimmedI18n).toEndWith("src/shims/I18nManager.js");
    // Explicit `liveDirection: false` disables the shim cleanly.
    const disabledLiveOpts = resolveNativeOptions({ root: exampleRoot, platform: "android", dev: false, liveDirection: false });
    expect(disabledLiveOpts.liveDirectionRoot).toBeUndefined();
    const { plugin: disabledLivePlugin } = createNativeResolvePlugin(disabledLiveOpts);
    const stockI18n = await viteResolve(disabledLivePlugin, "react-native/Libraries/ReactNative/I18nManager", join(exampleRoot, "src/a.ts"));
    expect(stockI18n).toEndWith("Libraries/ReactNative/I18nManager.js");

    const loadHook = typeof plugin.load === "function" ? plugin.load : plugin.load?.handler;
    const envCode = await (loadHook as (id: string) => Promise<string>).call({}, VIRTUAL_ENV_PUBLIC);
    expect(envCode).toContain('export const PUBLIC_API = "https://api.example.test";');
    expect(envCode).toContain('export const EXPO_PUBLIC_FLAG = "on";');
  });

  test("disabled optional libraries resolve to throwing virtual ESM stubs", async () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, libraries: [] });
    const { plugin } = createNativeResolvePlugin(opts);
    const stubId = await viteResolve(plugin, "react-native-maps", join(qaRoot, "src/a.svelte"));
    expect(stubId).toBe("\0expo-svelte:stub:react-native-maps");
    const loadHook = typeof plugin.load === "function" ? plugin.load : plugin.load?.handler;
    const code = await (loadHook as (id: string) => Promise<string>).call({}, stubId!);
    expect(code).toContain("react-native-maps");
    expect(code).toContain("libraries");
  });

  test("anti-theatre mutation: platform-extension helper distinguishes .android.ts vs .ios.ts vs .native.ts vs .ts", () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-ext-"));
    try {
      writeFileSync(join(dir, "foo.ts"), "export const p = 'base';\n");
      writeFileSync(join(dir, "foo.native.ts"), "export const p = 'native';\n");
      writeFileSync(join(dir, "foo.android.ts"), "export const p = 'android';\n");
      mkdirSync(join(dir, "nested"), { recursive: true });
      writeFileSync(join(dir, "nested/index.ios.ts"), "export const p = 'ios-index';\n");

      expect(resolveWithPlatformExtensions(join(dir, "foo"), "android")).toBe(join(dir, "foo.android.ts"));
      expect(resolveWithPlatformExtensions(join(dir, "foo"), "ios")).toBe(join(dir, "foo.native.ts"));
      expect(resolveWithPlatformExtensions(join(dir, "nested"), "ios")).toBe(join(dir, "nested/index.ios.ts"));
      // Negative check: asking for `android` on `nested` (only `index.ios.ts` exists) must return undefined.
      expect(resolveWithPlatformExtensions(join(dir, "nested"), "android")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("npm platform-extension edge cases: no-base-file explicit .js, mixed-ext siblings, and package.json react-native/browser object remaps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "expo-svelte-npm-plat-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "npm-plat-test", type: "module" }));
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      const { symlinkSync } = await import("node:fs");
      symlinkSync(resolve(qaRoot, "../../node_modules/react-native"), join(dir, "node_modules/react-native"));
      symlinkSync(resolve(qaRoot, "../../node_modules/svelte"), join(dir, "node_modules/svelte"));

      // Case 1: npm package whose `"main": "./build/index.js"` ONLY ships `index.ios.js` & `index.android.js` (no generic `index.js`),
      // plus an internal explicit `./Widget.js` import where only `Widget.ios.js` / `Widget.android.js` exist.
      const pkgSplit = join(dir, "node_modules/rn-split-only");
      mkdirSync(join(pkgSplit, "build"), { recursive: true });
      writeFileSync(join(pkgSplit, "package.json"), JSON.stringify({ name: "rn-split-only", main: "./build/index.js" }));
      writeFileSync(join(pkgSplit, "build/index.ios.js"), `export const os = "ios";\n`);
      writeFileSync(join(pkgSplit, "build/index.android.js"), `export const os = "android";\n`);
      writeFileSync(join(pkgSplit, "build/Widget.ios.js"), `export const w = "ios-widget";\n`);
      writeFileSync(join(pkgSplit, "build/Widget.android.js"), `export const w = "android-widget";\n`);

      // Case 2: Mixed-extension sibling (`Mixed.js` exists beside `Mixed.android.ts` & `Mixed.ios.mjs`).
      const pkgMixed = join(dir, "node_modules/rn-mixed-ext");
      mkdirSync(pkgMixed, { recursive: true });
      writeFileSync(join(pkgMixed, "package.json"), JSON.stringify({ name: "rn-mixed-ext", main: "./Mixed.js" }));
      writeFileSync(join(pkgMixed, "Mixed.js"), `export const m = "base";\n`);
      writeFileSync(join(pkgMixed, "Mixed.android.ts"), `export const m = "android-ts";\n`);
      writeFileSync(join(pkgMixed, "Mixed.ios.mjs"), `export const m = "ios-mjs";\n`);

      // Case 3: Package-level `"react-native"` / `"browser"` object field remaps (string file remap + `false` empty shim).
      const pkgAlias = join(dir, "node_modules/rn-alias-map");
      mkdirSync(join(pkgAlias, "lib"), { recursive: true });
      writeFileSync(
        join(pkgAlias, "package.json"),
        JSON.stringify({
          name: "rn-alias-map",
          main: "./lib/index.js",
          browser: { "./lib/transport.js": "./lib/transport.browser.js", "net": false },
          "react-native": { "./lib/transport.js": "./lib/transport.native.js", "stream": false },
        }),
      );
      writeFileSync(join(pkgAlias, "lib/index.js"), `export * from "./transport.js";\n`);
      writeFileSync(join(pkgAlias, "lib/transport.js"), `export const t = "node";\n`);
      writeFileSync(join(pkgAlias, "lib/transport.browser.js"), `export const t = "browser";\n`);
      writeFileSync(join(pkgAlias, "lib/transport.native.js"), `export const t = "rn-native";\n`);

      const appEntry = join(dir, "src/index.ts");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(appEntry, "export {};\n");

      const androidOpts = resolveNativeOptions({ root: dir, platform: "android", dev: true });
      const iosOpts = resolveNativeOptions({ root: dir, platform: "ios", dev: true });
      const androidRes = createNativeResolvePlugin(androidOpts).plugin.resolveId as (
        this: { resolve(s: string, i?: string): Promise<{ id: string } | null> },
        s: string,
        i?: string,
      ) => Promise<string | { id: string } | null | undefined>;
      const iosRes = createNativeResolvePlugin(iosOpts).plugin.resolveId as typeof androidRes;
      const stubCtx = {
        async resolve(spec: string, imp?: string) {
          // Simulate Vite/Rolldown resolving base files when they exist, returning null when base is absent.
          if (spec === "rn-mixed-ext") return { id: join(pkgMixed, "Mixed.js") };
          if (spec === "./transport.js" && imp === join(pkgAlias, "lib/index.js")) return { id: join(pkgAlias, "lib/transport.js") };
          return null;
        },
      };
      const unwrap = (r: string | { id: string } | null | undefined) => (typeof r === "string" ? r : r?.id);

      // Case 1: bare package + explicit `.js` subpath with zero generic base file
      expect(unwrap(await androidRes.call(stubCtx, "rn-split-only", appEntry))).toBe(join(pkgSplit, "build/index.android.js"));
      expect(unwrap(await iosRes.call(stubCtx, "rn-split-only", appEntry))).toBe(join(pkgSplit, "build/index.ios.js"));
      expect(unwrap(await androidRes.call(stubCtx, "./Widget.js", join(pkgSplit, "build/index.android.js")))).toBe(
        join(pkgSplit, "build/Widget.android.js"),
      );
      expect(unwrap(await iosRes.call(stubCtx, "./Widget.js", join(pkgSplit, "build/index.ios.js")))).toBe(
        join(pkgSplit, "build/Widget.ios.js"),
      );

      // Case 2: mixed-extension platform upgrade (`Mixed.js` -> `Mixed.android.ts` / `Mixed.ios.mjs`) + self-loop prevention
      expect(unwrap(await androidRes.call(stubCtx, "rn-mixed-ext", appEntry))).toBe(join(pkgMixed, "Mixed.android.ts"));
      expect(unwrap(await iosRes.call(stubCtx, "rn-mixed-ext", appEntry))).toBe(join(pkgMixed, "Mixed.ios.mjs"));
      // Importing `Mixed.js` FROM `Mixed.android.ts` must NOT loop back to `Mixed.android.ts`!
      expect(unwrap(await androidRes.call(stubCtx, "rn-mixed-ext", join(pkgMixed, "Mixed.android.ts")))).toBe(join(pkgMixed, "Mixed.js"));

      // Case 3: `"react-native"` object map beats `"browser"`, and `false` maps to virtual empty module
      const aliasImporter = join(pkgAlias, "lib/index.js");
      expect(unwrap(await androidRes.call(stubCtx, "./transport.js", aliasImporter))).toBe(join(pkgAlias, "lib/transport.native.js"));
      expect(unwrap(await androidRes.call(stubCtx, "stream", aliasImporter))).toBe("\0expo-svelte:empty");
      expect(unwrap(await androidRes.call(stubCtx, "net", aliasImporter))).toBe("\0expo-svelte:empty");
      // Self-loop guard: `transport.native.js` importing `./transport.js` must NOT loop back to itself!
      expect(unwrap(await androidRes.call(stubCtx, "./transport.js", join(pkgAlias, "lib/transport.native.js")))).toBe(
        join(pkgAlias, "lib/transport.js"),
      );

      // Case 4 (macOS APFS / Windows NTFS case-insensitive guard):
      // `Text.svelte` importing extensionless `./text` with sibling `text.ts` must resolve `text.ts`
      // even if an underlying case-insensitive resolver (`oxc_resolver` on APFS) mistakenly returns `text.svelte`.
      const uiDir = join(dir, "src/ui");
      mkdirSync(uiDir, { recursive: true });
      writeFileSync(join(uiDir, "Text.svelte"), `<script>import { textStyle } from "./text";</script>\n`);
      writeFileSync(join(uiDir, "text.ts"), `export const textStyle = () => ({});\n`);
      const apfsStubCtx = {
        async resolve(spec: string) {
          if (spec === "./text") return { id: join(uiDir, "text.svelte") }; // simulated APFS wrong-case hit!
          return null;
        },
      };
      expect(unwrap(await iosRes.call(apfsStubCtx, "./text", join(uiDir, "Text.svelte")))).toBe(join(uiDir, "text.ts"));
      // Also verify `.ts` precedes `.svelte.ts` and `.svelte` in `platformExtensions` (1:1 with Metro & SvelteKit).
      const iosExts = platformExtensions("ios");
      expect(iosExts.indexOf(".ts")).toBeLessThan(iosExts.indexOf(".svelte.ts"));
      expect(iosExts.indexOf(".ts")).toBeLessThan(iosExts.indexOf(".svelte"));
      expect(iosExts.indexOf(".ios.ts")).toBeLessThan(iosExts.indexOf(".ios.svelte.ts"));
      expect(iosExts.indexOf(".ios.ts")).toBeLessThan(iosExts.indexOf(".ios.svelte"));

      // Case 5 (sibling `.ts` vs `.svelte.ts` + `.native.svelte.ts` rune modules):
      // Extensionless `./operator-push` resolves `operator-push.ts` (never hijacked by `operator-push.svelte.ts`),
      // while `./operator-push.svelte` resolves `operator-push.svelte.ts` (and never gets hijacked by `operator-push.native.ts`),
      // and `./store.svelte` / `./store.svelte.ts` upgrades to `store.native.svelte.ts`.
      const dataDir = join(dir, "src/data");
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(join(dataDir, "operator-push.ts"), "export function createOperatorPush() {}\n");
      writeFileSync(join(dataDir, "operator-push.svelte.ts"), "export function usePushSnapshot() {}\n");
      writeFileSync(join(dataDir, "store.svelte.ts"), "export const s = 1;\n");
      writeFileSync(join(dataDir, "store.native.svelte.ts"), "export const s = 2;\n");
      writeFileSync(join(dataDir, "mixed.ts"), "export const m = 1;\n");
      writeFileSync(join(dataDir, "mixed.native.ts"), "export const m = 2;\n");
      writeFileSync(join(dataDir, "mixed.svelte.ts"), "export const m = 3;\n");
      const consumer = join(dataDir, "consumer.ts");
      expect(unwrap(await androidRes.call(stubCtx, "./operator-push", consumer))).toBe(join(dataDir, "operator-push.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./operator-push.svelte", consumer))).toBe(join(dataDir, "operator-push.svelte.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./store.svelte", consumer))).toBe(join(dataDir, "store.native.svelte.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./store.svelte.ts", consumer))).toBe(join(dataDir, "store.native.svelte.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./store.svelte", join(dataDir, "store.native.svelte.ts")))).toBe(join(dataDir, "store.svelte.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./mixed", consumer))).toBe(join(dataDir, "mixed.native.ts"));
      expect(unwrap(await androidRes.call(stubCtx, "./mixed.svelte", consumer))).toBe(join(dataDir, "mixed.svelte.ts"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

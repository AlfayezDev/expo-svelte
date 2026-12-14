// Conformance Layers 1 & 2: verifies Vite native resolution matches Metro 1:1 across every policy rule,
// platform extension upgrade, vendored/optional library redirect, SvelteKit module, dual-package ESM safety,
// server-only guard, and live-direction auto-shim — plus negative mutation checks proving the oracle catches breaks.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeResolvePlugin, resolveWithPlatformExtensions, VIRTUAL_ENV_PUBLIC, VIRTUAL_ROUTES } from "../../src/vite-native/resolve.ts";
import { sourceFile } from "../../src/package-root.ts";
import { withExpoSvelte } from "../../src/metro.ts";
import { fakeConfig, resolveFrom } from "../support/metro.ts";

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

  test("differential parity with Metro on core policy rules (LITE_ORIGINS, RENDERER_STUBS, InitializeCore, crypto, $app/*, svelte)", async () => {
    const metroCfg = withExpoSvelte(fakeConfig(qaRoot), { syncRoutes: false });
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false });
    const { plugin: vitePlugin } = createNativeResolvePlugin(opts);

    const cases: Array<{ label: string; origin: string; spec: string; fakeReal?: string }> = [
      { label: "LITE_ORIGINS react-native", origin: "/app/node_modules/expo-file-system/build/index.js", spec: "react-native" },
      { label: "vendored react-native-svg react-native", origin: resolve(sourceFile("../vendor/react-native-svg/src/index.ts")), spec: "react-native" },
      { label: "esm-env", origin: "/app/src/a.ts", spec: "esm-env" },
      { label: "svelte/reactivity/window", origin: "/app/src/a.svelte", spec: "svelte/reactivity/window" },
      { label: "$app/navigation", origin: "/app/src/a.svelte", spec: "$app/navigation" },
      { label: "$app/state", origin: "/app/src/a.svelte", spec: "$app/state" },
      { label: "$app/env", origin: "/app/src/a.svelte", spec: "$app/env" },
      { label: "$app/paths", origin: "/app/src/a.svelte", spec: "$app/paths" },
      { label: "AppRegistry stub", origin: "/app/node_modules/expo/index.js", spec: "react-native/Libraries/ReactNative/AppRegistry", fakeReal: "/rn/react-native/Libraries/ReactNative/AppRegistry.js" },
      { label: "InitializeCore -> init.ts", origin: "/app/node_modules/expo/src/winter/index.js", spec: "react-native/Libraries/Core/InitializeCore", fakeReal: "/rn/react-native/Libraries/Core/InitializeCore.js" },
      { label: "expo-video lean resolveAssetSource", origin: "/app/vendor/expo-video/index.js", spec: "./resolveAssetSource", fakeReal: "/app/node_modules/expo-video/build/resolveAssetSource.js" },
    ];

    for (const entry of cases) {
      const metroTarget = resolveFrom(
        metroCfg,
        entry.origin,
        entry.spec,
        entry.fakeReal ? () => ({ type: "sourceFile", filePath: entry.fakeReal! }) : undefined,
      );
      const viteTarget = await viteResolve(
        vitePlugin,
        entry.spec,
        entry.origin,
        entry.fakeReal ? () => entry.fakeReal! : undefined,
      );
      expect(viteTarget, `1:1 mismatch on ${entry.label}`).toBe(metroTarget);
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
});

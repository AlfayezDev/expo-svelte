import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ResolvedConfig } from "vite";
import { findRootLayoutFile, nativeTsconfig, routeFilesSync, syncRoutes } from "../../src/build.ts";
import { resolveWithPlatformExtensions } from "../../src/vite-native/resolve.ts";
import { buildTree } from "../../src/route-tree.ts";
import { installKitMobileRouteFilter, patchSvelteKitWarningPreprocessor } from "../../src/vite.ts";
import { withViteSafeErrorCapture } from "../../src/vite-native/options.ts";
import { planInit } from "../../src/init-app.ts";

describe("zero-patch @sveltejs/kit mobile route filtering", () => {
  test("unpatched SvelteKit create_manifest_data ignores +mobile.svelte, +layout.mobile.svelte, and +error.mobile.svelte after installKitMobileRouteFilter()", async () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-kit-nopatch-"));
    try {
      mkdirSync(join(root, "src/routes/settings"), { recursive: true });
      writeFileSync(join(root, "src/app.html"), "<html>%sveltekit.head%<body>%sveltekit.body%</body></html>\n");
      writeFileSync(join(root, "src/routes/+page.svelte"), "<p>web</p>\n");
      writeFileSync(join(root, "src/routes/+layout.mobile.svelte"), "<slot />\n");
      writeFileSync(join(root, "src/routes/+mobile.svelte"), "<p>home</p>\n");
      writeFileSync(join(root, "src/routes/+error.mobile.svelte"), "<p>err</p>\n");
      writeFileSync(join(root, "src/routes/settings/+mobile.svelte"), "<p>settings</p>\n");

      installKitMobileRouteFilter();

      // Load SvelteKit's real unpatched create_manifest_data and validate_config directly from node_modules.
      const kitDir = dirname(createRequire(import.meta.url).resolve("@sveltejs/kit/package.json"));
      const { createManifestData, validateConfig } = await withViteSafeErrorCapture(async () => ({
        createManifestData: (await import(pathToFileURL(join(kitDir, "src/core/sync/create_manifest_data/index.js")).href)).default,
        validateConfig: (await import(pathToFileURL(join(kitDir, "src/core/config/index.js")).href)).validate_config,
      }));
      const config = validateConfig({});
      const manifest = createManifestData(config, root);
      const routeIds = manifest.routes.map((route: { id: string }) => route.id);
      expect(routeIds).toContain("/");
      // Mobile files were skipped cleanly by create_manifest_data, while routeFilesSync still sees all of them!
      const mobileFiles = routeFilesSync(join(root, "src/routes")).map((file) => file.path);
      expect(mobileFiles).toEqual(["+layout.mobile.svelte", "+mobile.svelte", "settings/+mobile.svelte"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("patchSvelteKitWarningPreprocessor skips .mobile.svelte while preserving warnings on web +page/+layout files", () => {
    const scriptCalls: string[] = [];
    const markupCalls: string[] = [];
    const warningPreprocessor = {
      name: "sveltekit:warnings",
      script({ filename }: { content: string; filename?: string }) {
        if (filename) scriptCalls.push(filename);
      },
      markup({ filename }: { content: string; filename?: string }) {
        if (filename) markupCalls.push(filename);
      },
    };
    const plugins = [{ name: "vite-plugin-svelte:config", api: { options: { preprocess: [warningPreprocessor] } } }] as unknown as ResolvedConfig["plugins"];
    patchSvelteKitWarningPreprocessor(plugins);
    // Idempotent second call does not double-wrap.
    patchSvelteKitWarningPreprocessor(plugins);

    warningPreprocessor.script({ content: "", filename: "/app/src/routes/+layout.mobile.svelte" });
    warningPreprocessor.markup({ content: "", filename: "/app/src/routes/+layout.mobile.svelte" });
    warningPreprocessor.script({ content: "", filename: "/app/src/routes/+layout.svelte" });
    warningPreprocessor.markup({ content: "", filename: "/app/src/routes/+layout.svelte" });

    expect(scriptCalls).toEqual(["/app/src/routes/+layout.svelte"]);
    expect(markupCalls).toEqual(["/app/src/routes/+layout.svelte"]);
  });
});

describe("dual mobile route naming (+mobile.svelte and non-+ mobile.svelte)", () => {
  test("discovers, builds, and syncs patch-free mobile.svelte and layout.mobile.svelte routes", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-dual-routes-"));
    try {
      mkdirSync(join(root, "src/routes/inbox/[id]"), { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "dual-app", dependencies: {} }));
      writeFileSync(join(root, "src/routes/layout.mobile.svelte"), "<slot />\n");
      writeFileSync(join(root, "src/routes/mobile.svelte"), "<script>let x = 1;</script>\n");
      writeFileSync(join(root, "src/routes/inbox/[id]/mobile.svelte"), '<script module>export const presentation = "modal";</script>\n');

      expect(findRootLayoutFile(join(root, "src/routes"))).toBe("layout.mobile.svelte");
      const files = routeFilesSync(join(root, "src/routes"));
      expect(files.map((f) => f.path)).toEqual(["inbox/[id]/mobile.svelte", "layout.mobile.svelte", "mobile.svelte"]);
      const tree = buildTree(files);
      expect(tree.routes.map((route) => (route.kind === "page" ? `${route.path}:${route.presentation}` : route.id))).toEqual([
        "/inbox/[id]:modal",
        "/:push",
      ]);

      syncRoutes(root);
      const initPlan = planInit(root);
      expect(initPlan.changes.find((c) => c.path === "src/routes/+layout.mobile.svelte")?.action).toBe("keep");
      expect(initPlan.changes.find((c) => c.path === "src/routes")?.action).toBe("keep");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("fails loud when a directory mixes +mobile.svelte and mobile.svelte (or both root layouts)", () => {
    expect(() =>
      buildTree([
        { path: "+mobile.svelte", exports: {} },
        { path: "mobile.svelte", exports: {} },
      ]),
    ).toThrow(/conflicts with .* in the same route directory/);

    expect(() =>
      buildTree([
        { path: "+layout.mobile.svelte", exports: {} },
        { path: "layout.mobile.svelte", exports: {} },
      ]),
    ).toThrow(/conflicts with .* in the same route directory/);

    const root = mkdtempSync(join(tmpdir(), "expo-svelte-dual-conflict-"));
    try {
      mkdirSync(join(root, "src/routes"), { recursive: true });
      writeFileSync(join(root, "src/routes/+layout.mobile.svelte"), "");
      writeFileSync(join(root, "src/routes/layout.mobile.svelte"), "");
      expect(() => findRootLayoutFile(join(root, "src/routes"))).toThrow(/both \+layout\.mobile\.svelte and layout\.mobile\.svelte/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("dual-target DX: *.native.svelte.ts resolution and auto-generated .expo-svelte/tsconfig.json", () => {
  test("resolveWithPlatformExtensions resolves .native.svelte.ts and .<platform>.svelte.ts for both explicit and extensionless imports", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-native-rune-"));
    try {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/store.svelte.ts"), "export const web = true;\n");
      writeFileSync(join(root, "src/lib/store.native.svelte.ts"), "export const native = true;\n");
      writeFileSync(join(root, "src/lib/haptics.svelte.ts"), "export const web = true;\n");
      writeFileSync(join(root, "src/lib/haptics.ios.svelte.ts"), "export const ios = true;\n");

      expect(resolveWithPlatformExtensions(join(root, "src/lib/store.svelte.ts"), "android")).toBe(join(root, "src/lib/store.native.svelte.ts"));
      expect(resolveWithPlatformExtensions(join(root, "src/lib/store"), "ios")).toBe(join(root, "src/lib/store.native.svelte.ts"));
      expect(resolveWithPlatformExtensions(join(root, "src/lib/haptics.svelte.ts"), "ios")).toBe(join(root, "src/lib/haptics.ios.svelte.ts"));
      expect(resolveWithPlatformExtensions(join(root, "src/lib/haptics.svelte.ts"), "android")).toBe(join(root, "src/lib/haptics.svelte.ts"));
      // Importer guard: `store.native.svelte.ts` importing `./store.svelte.ts` reaches the base file without self-looping.
      expect(resolveWithPlatformExtensions(join(root, "src/lib/store.svelte.ts"), "android", join(root, "src/lib/store.native.svelte.ts"))).toBe(join(root, "src/lib/store.svelte.ts"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("syncRoutes writes .expo-svelte/tsconfig.json with moduleSuffixes and auto-excluded web counterparts", () => {
    const root = mkdtempSync(join(tmpdir(), "expo-svelte-tsconfig-"));
    try {
      mkdirSync(join(root, "src/routes"), { recursive: true });
      mkdirSync(join(root, "src/lib/platform"), { recursive: true });
      writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
      writeFileSync(join(root, "src/routes/+layout.mobile.svelte"), "<slot />\n");
      writeFileSync(join(root, "src/routes/+mobile.svelte"), "<p>hi</p>\n");
      writeFileSync(join(root, "src/lib/platform/token.ts"), "export const web = 1;\n");
      writeFileSync(join(root, "src/lib/platform/token.native.ts"), "export const native = 1;\n");
      writeFileSync(join(root, "src/lib/platform/auth.svelte.ts"), "export const web = 1;\n");
      writeFileSync(join(root, "src/lib/platform/auth.native.svelte.ts"), "export const native = 1;\n");
      writeFileSync(join(root, "src/lib/platform/biometric.ts"), "export const web = 1;\n");
      writeFileSync(join(root, "src/lib/platform/biometric.ios.ts"), "export const ios = 1;\n");
      writeFileSync(join(root, "src/lib/platform/biometric.android.ts"), "export const android = 1;\n");
      writeFileSync(join(root, "src/lib/platform/shared.ts"), "export const shared = 1;\n");

      syncRoutes(root);
      const written = JSON.parse(readFileSync(join(root, ".expo-svelte/tsconfig.json"), "utf8")) as {
        extends?: string;
        compilerOptions: { moduleSuffixes: string[] };
        exclude: string[];
      };
      expect(written.extends).toBe("../tsconfig.json");
      expect(written.compilerOptions.moduleSuffixes).toEqual([".native", ""]);
      expect(written.exclude).toContain("../src/lib/platform/token.ts");
      expect(written.exclude).toContain("../src/lib/platform/auth.svelte.ts");
      expect(written.exclude).toContain("../src/lib/platform/biometric.ts");
      expect(written.exclude).toContain("../src/lib/server");
      expect(written.exclude).toContain("../src/**/*.web.*");
      expect(written.exclude).not.toContain("../src/lib/platform/shared.ts");
      expect(nativeTsconfig(root)).toContain('"moduleSuffixes"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

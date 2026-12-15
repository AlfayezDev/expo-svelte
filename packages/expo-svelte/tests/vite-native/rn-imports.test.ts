import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildNativeBundle } from "../../src/vite-native/hermes.ts";
import { rewriteReactNativeImports } from "../../src/vite-native/rn-imports.ts";

describe("compile-time react-native named-import tree-shaker", () => {
  test("rewrites ESM named, aliased, and mixed type+value imports to RN deep subpaths", () => {
    const input = `import { Platform, StyleSheet as RNStyle, View, TurboModuleRegistry, AppRegistry, findNodeHandle, type ViewProps } from "react-native";\nexport const os = Platform.OS;\n`;
    const out = rewriteReactNativeImports(input, "/app/src/Canvas.tsx");
    expect(out).not.toBeNull();
    expect(out).toContain('import Platform from "react-native/Libraries/Utilities/Platform";');
    expect(out).toContain('import RNStyle from "react-native/Libraries/StyleSheet/StyleSheet";');
    expect(out).toContain('import View from "react-native/Libraries/Components/View/View";');
    expect(out).toContain('import * as TurboModuleRegistry from "react-native/Libraries/TurboModule/TurboModuleRegistry";');
    expect(out).toContain('import { AppRegistry } from "react-native/Libraries/ReactNative/AppRegistry";');
    expect(out).toContain('import { findNodeHandle } from "react-native/Libraries/ReactNative/RendererProxy";');
    expect(out).not.toContain('from "react-native"');
    expect(out).not.toContain("ViewProps");
  });

  test("leaves pure type-only imports, namespace imports, and unknown symbols untouched", () => {
    expect(rewriteReactNativeImports('import type { ViewProps } from "react-native";', "/app/a.ts")).toBeNull();
    expect(rewriteReactNativeImports('import * as RN from "react-native";', "/app/a.ts")).toBeNull();
    expect(rewriteReactNativeImports('import { Platform, NonExistentFutureExport } from "react-native";', "/app/a.ts")).toBeNull();
  });

  test("rewrites CJS destructuring and ESM re-exports", () => {
    const cjs = `const { Platform, StyleSheet: S, TurboModuleRegistry, findNodeHandle } = require("react-native");`;
    const outCjs = rewriteReactNativeImports(cjs, "/app/lib.js");
    expect(outCjs).not.toBeNull();
    expect(outCjs).toContain('require("react-native/Libraries/Utilities/Platform")');
    expect(outCjs).toContain('const S = ');
    expect(outCjs).toContain('const TurboModuleRegistry = require("react-native/Libraries/TurboModule/TurboModuleRegistry");');
    expect(outCjs).toContain('const findNodeHandle = require("react-native/Libraries/ReactNative/RendererProxy").findNodeHandle;');
    expect(outCjs).not.toContain('require("react-native")');

    const reexport = `export { Platform, StyleSheet as Styles, AppRegistry } from "react-native";`;
    const outReexport = rewriteReactNativeImports(reexport, "/app/reexport.ts");
    expect(outReexport).toContain('export { default as Platform } from "react-native/Libraries/Utilities/Platform";');
    expect(outReexport).toContain('export { default as Styles } from "react-native/Libraries/StyleSheet/StyleSheet";');
    expect(outReexport).toContain('export { AppRegistry } from "react-native/Libraries/ReactNative/AppRegistry";');
  });

  test("rewrites nested CJS destructuring inside functions/try blocks and inline require('react-native').Prop reads", () => {
    const nested = `export function init() { try { const { I18nManager } = require("react-native"); return { m: I18nManager, v: require("react-native").View }; } catch { return null; } }`;
    const out = rewriteReactNativeImports(nested, "/app/nested.js");
    expect(out).not.toBeNull();
    expect(out).toContain('require("react-native/Libraries/ReactNative/I18nManager")');
    expect(out).toContain('require("react-native/Libraries/Components/View/View")');
    expect(out).not.toContain('require("react-native")');
  });

  test("prevents Rolldown release bundles from pulling react-native/index.js when a module imports View + Platform + StyleSheet", async () => {
    const exampleRoot = resolve(import.meta.dirname, "../../../../apps/example");
    const tmp = mkdtempSync(join(tmpdir(), "expo-svelte-rn-imports-"));
    try {
      const entry = join(tmp, "entry.ts");
      mkdirSync(join(tmp, "out"), { recursive: true });
      writeFileSync(
        entry,
        `import { Platform, StyleSheet, View } from "react-native";
export const styles = StyleSheet.create({ box: { flex: 1 } });
export const info = { os: Platform.OS, view: View };
`,
      );
      const res = await buildNativeBundle({
        root: exampleRoot,
        platform: "android",
        dev: false,
        minify: false,
        bytecode: false,
        entryFile: entry,
        outDir: join(tmp, "out"),
        loadViteConfig: false,
        resetCache: true,
      });
      const ids = res.modules.map((m) => m.id.replaceAll("\\", "/"));
      expect(res.transformStats.rnImportRewrites).toBeGreaterThanOrEqual(1);
      expect(ids.some((id) => id.endsWith("react-native/index.js"))).toBe(false);
      expect(ids.some((id) => id.includes("FlatList"))).toBe(false);
      expect(ids.some((id) => id.includes("DrawerLayoutAndroid"))).toBe(false);
      expect(ids.some((id) => id.includes("Libraries/Components/View/View"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

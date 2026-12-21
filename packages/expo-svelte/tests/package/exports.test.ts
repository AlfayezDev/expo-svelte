import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { fabric as removedFabric, keptEntries, nativeModules as removedNativeModules, removedEntries, removedSpecifiers } from "./support/removed-entries.ts";

/**
 * What core `expo-svelte` entries export (Direct-only, zero Fabric/Reanimated/RNGH/SVG):
 * - `.` exports core primitives, BlurView, navigation, direct motion/gestures, and image cache helpers.
 * - `./bridge` exports the companion adapter surface for `@expo-svelte/foreign`.
 * - `./platform` exports `nativeModule` / `turboModule` and platform helpers.
 * - `./app` runs `init.ts` -> `polyfills.ts` -> `runtime/index.ts` -> `push/load.ts`.
 */
const root = resolve(import.meta.dirname, "../..");
const src = (path: string) => join(root, "src", path);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  exports: Record<string, string | Record<string, string>>;
  peerDependencies: Record<string, string>;
};

type Names = { values: Set<string>; types: Set<string> };
const all = (names: Names): string[] => [...names.values, ...names.types].sort();

function exportsOf(file: string, skip: readonly string[] = []): Names {
  const found: Names = { values: new Set(), types: new Set() };
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const add = (name: string, type: boolean) => (type ? found.types : found.values).add(name);
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) add(element.name.text, statement.isTypeOnly || element.isTypeOnly);
      } else if (specifier !== undefined) {
        const target = resolve(dirname(file), specifier);
        if (skip.includes(target) || !existsSync(target) || !/\.ts$/.test(target)) continue;
        const inner = exportsOf(target, skip);
        for (const name of inner.values) if (name !== "default") add(name, statement.isTypeOnly);
        for (const name of inner.types) add(name, true);
      }
      continue;
    }
    if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) { found.values.add("default"); continue; }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) found.values.add(declaration.name.text);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      found.values.add(statement.name.text);
    } else if ((ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) && statement.name) {
      found.types.add(statement.name.text);
    }
  }
  return found;
}

const main = exportsOf(src("index.ts"));
const core = exportsOf(src("core.ts"));
const bridge = exportsOf(src("bridge.ts"));

describe("core expo-svelte exports (Direct-only, zero Fabric/Reanimated/RNGH/SVG)", () => {
  test("the main entry exports core primitives, BlurView, image cache, direct motion/gestures, and none of the evicted Fabric/SVG/Reanimated symbols", () => {
    for (const name of core.values) expect([name, main.values.has(name)]).toEqual([name, true]);
    for (const name of ["View", "Text", "Image", "BlurView", "List", "SwipeRow", "createMotionValue", "attachPanGesture", "prefetchImage", "clearImageDiskCache", "clearImageMemoryCache"]) {
      expect([name, main.values.has(name)]).toEqual([name, true]);
    }
    for (const evicted of ["Svg", "SvgText", "SvgImage", "AnimatedView", "withSpring", "withTiming", "createSharedValue", "Gesture", "GestureDetector", "ForeignView"]) {
      expect([evicted, main.values.has(evicted)]).toEqual([evicted, false]);
    }
    expect(main.values.has("default")).toBe(false);
    expect(manifest.exports["./foreign"]).toBeUndefined();
    expect(manifest.exports["./react"]).toBeUndefined();
    expect(manifest.exports["./bridge"]).toBeDefined();
    expect(bridge.values.has("registerForeignSlotAdapterFactory")).toBe(true);
    expect(bridge.values.has("registerRasterIconSvgFallback")).toBe(true);
  });
});

describe("the removed legacy entries stay gone, and kept entries match contracts", () => {
  const app = exportsOf(src("app.ts"));
  const platform = exportsOf(src("platform.ts"));
  const has = (names: Names, wanted: { values: readonly string[]; types: readonly string[] }) =>
    [...wanted.values.filter((name) => !names.values.has(name)), ...wanted.types.filter((name) => !names.types.has(name)).map((name) => `type ${name}`)];

  test("none of the removed entries is in the exports map, and an import of one does not resolve", () => {
    expect(removedEntries).toHaveLength(8);
    for (const name of removedEntries) expect([name, Object.keys(manifest.exports).includes(name)]).toEqual([name, false]);
    expect(existsSync(src("deprecated"))).toBe(false);
    for (const dir of [root, resolve(root, "../../apps/example")]) {
      for (const specifier of removedSpecifiers) expect(() => Bun.resolveSync(specifier, dir), specifier).toThrow(/Cannot find module/);
    }
  });

  test("the other entries are all still there", () => {
    expect(Object.keys(manifest.exports)).toEqual(expect.arrayContaining([...keptEntries, "./bridge"]));
    for (const name of [...keptEntries, "./bridge"]) expect(() => Bun.resolveSync(name === "." ? "expo-svelte" : `expo-svelte/${name.slice(2)}`, root), name).not.toThrow();
  });

  test("`/native-modules` is `/platform`: the same two functions", () => {
    expect(has(platform, removedNativeModules)).toEqual([]);
    expect(readFileSync(src("platform.ts"), "utf8")).toContain('export { nativeModule, turboModule } from "./native-modules.ts";');
  });

  test("`/fabric` is `/app`: exports the five host lifecycle names plus registerHooks", () => {
    expect(has(app, removedFabric)).toEqual([]);
    expect(all(app)).toEqual(all({ values: new Set([...removedFabric.values, "registerHooks"]), types: new Set([...removedFabric.types, "MobileHooks"]) }));
  });

  test("`/init` and `/polyfills` are the modules `/app` runs, in order before the Direct runtime, and are not entries of their own", () => {
    expect(manifest.exports["./app"]).toEqual({ "expo-svelte-source": "./src/app.ts", types: "./dist/types/app.d.ts", default: "./src/app.ts" });
    expect(existsSync(src("init.ts")) && existsSync(src("polyfills.ts"))).toBe(true);
    const imports = readFileSync(src("app.ts"), "utf8").split("\n").filter((line) => line.startsWith("import "));
    expect(imports).toEqual(['import "./init.ts";', 'import "./polyfills.ts";', expect.stringMatching(/^import \{ .* \} from "\.\/runtime\/app\.ts";$/), 'import "./push/load.ts";']);
    expect(manifest.exports["./init"]).toBeUndefined();
    expect(manifest.exports["./polyfills"]).toBeUndefined();
  });

  test("the remote runtime and its globals stay two entries", () => {
    expect(manifest.exports["./remote/runtime"]).toBe("./src/remote/runtime.ts");
    expect(manifest.exports["./remote/globals"]).toBe("./src/remote/globals.ts");
    expect(Object.keys(manifest.exports)).not.toContain("./remote/internal");
  });
});

describe("the web's `localStorage` entry", () => {
  test("`/mmkv` is an entry with the three conditions, a declaration and a source that exports react-native-mmkv's createMMKV and types and localStorageMMKV", () => {
    expect(manifest.exports["./mmkv"]).toEqual({ "expo-svelte-source": "./src/mmkv.ts", types: "./dist/types/mmkv.d.ts", default: "./src/mmkv.ts" });
    expect(existsSync(join(root, "dist/types/mmkv.d.ts"))).toBe(true);
    const names = exportsOf(src("mmkv.ts"));
    expect([...names.values].sort()).toEqual(["clearSnapshot", "createMMKV", "hydrateSync", "localStorageMMKV", "saveSnapshot"]);
    expect([...names.types].sort()).toEqual(["Configuration", "HydrateOptions", "MMKV", "Mode"]);
    expect(readFileSync(src("mmkv.ts"), "utf8")).toContain('from "react-native-mmkv"');
    expect(JSON.stringify(manifest.exports["."])).not.toContain("mmkv");
    for (const entry of [src("index.ts"), src("core.ts"), src("app.ts")]) expect(readFileSync(entry, "utf8")).not.toMatch(/mmkv|quick-crypto/);
  });
});

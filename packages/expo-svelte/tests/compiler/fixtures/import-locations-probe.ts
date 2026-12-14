// Run by import-locations.test.ts under Node: feeds .svelte, .svelte.ts, and .ts sources through expo-svelte's
// Metro transformer with Metro's `importLocationsPlugin` and `collectDependencies` to verify `isESMImport`.
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { transform } from "../../../src/transformer.ts";

const require = createRequire(import.meta.url);
const expoRoot = dirname(require.resolve("expo/package.json"));
const metroConfigRoot = dirname(require.resolve("@expo/metro-config/package.json", { paths: [expoRoot] }));
const { importLocationsPlugin, locToKey } = require(
  require.resolve("@expo/metro/metro/ModuleGraph/worker/importLocationsPlugin", { paths: [metroConfigRoot, expoRoot] }),
) as { importLocationsPlugin: unknown; locToKey: (loc: unknown) => string };
const collectDependencies = (
  require(require.resolve("@expo/metro-config/build/transform-worker/collect-dependencies", { paths: [metroConfigRoot, expoRoot] })) as {
    default: (ast: unknown, options: Record<string, unknown>) => { dependencies: Array<{ name: string; data: { isESMImport: boolean } }> };
  }
).default;

type Case = { filename: string; src: string; root: string };
const cases = JSON.parse(process.argv[2]) as Case[];
const result = cases.map(({ filename, src, root }) => {
  const output = transform({
    filename,
    src,
    plugins: [importLocationsPlugin],
    options: {
      dev: true,
      projectRoot: root,
      platform: "android",
      hot: false,
      inlineRequires: false,
      minify: false,
      type: "module",
      unstable_transformProfile: "hermes-stable",
      publicPath: "/assets",
      customTransformOptions: {},
    },
  } as never) as { ast: unknown; metadata?: { metro?: { unstable_importDeclarationLocs?: Set<string> } } };
  const locs = output.metadata?.metro?.unstable_importDeclarationLocs ?? null;
  const collected = collectDependencies(output.ast, {
    asyncRequireModulePath: "metro-runtime/src/modules/asyncRequire",
    dependencyMapName: null,
    dynamicRequires: "reject",
    inlineableCalls: [],
    keepRequireNames: true,
    allowOptionalDependencies: false,
    unstable_allowRequireContext: false,
    unstable_isESMImportAtSource: locs ? (loc: unknown) => locs.has(locToKey(loc)) : null,
  });
  return {
    filename,
    deps: Object.fromEntries(collected.dependencies.map((dep) => [dep.name, dep.data.isESMImport])),
  };
});
console.log(JSON.stringify(result));

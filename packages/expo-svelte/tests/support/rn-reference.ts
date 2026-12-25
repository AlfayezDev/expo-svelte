import type { Plugin } from "esbuild";
import { transformSync } from "@babel/core";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

/**
 * Esbuild plugins that strip Flow and run React Native's codegen Babel transform on React Native's own JS modules
 * when unit tests bundle real React Native helpers (e.g. `StyleSheet/process*`, `dismissKeyboard`, `TextInputState`).
 */
export type Platform = "android" | "ios";

const require = createRequire(import.meta.url);
const hermesParser = require.resolve("babel-plugin-syntax-hermes-parser");
const stripFlow = require.resolve("@babel/plugin-transform-flow-strip-types");
const flowEnums = require.resolve("babel-plugin-transform-flow-enums");
const codegen = require.resolve("@react-native/babel-plugin-codegen");
const runtimeDirectory = resolve(import.meta.dirname, "../../src/runtime");
const reactNative = /[\\/]node_modules[\\/](?:react-native|@react-native[\\/][^\\/]+)[\\/]/;

const transformed = new Map<string, string>();
function stripped(path: string): string {
  const known = transformed.get(path);
  if (known !== undefined) return known;
  const source = readFileSync(path, "utf8");
  const plugins = [[hermesParser, { parseLangTypes: "flow" }], ...(/\bcodegenNativeComponent</.test(source) ? [codegen] : []), flowEnums, stripFlow];
  const result: { code?: string | null } | null = transformSync(source, { filename: path, babelrc: false, configFile: false, plugins, sourceType: "unambiguous" });
  const code = result?.code ?? "";
  transformed.set(path, code);
  return code;
}

/** Resolves and loads React Native's JavaScript for an esbuild bundle: Flow stripped, `Platform` fixed, the renderer left out. */
export function reactNativeSources(platform: Platform): Plugin {
  return {
    name: "react-native-sources",
    setup(builder) {
      builder.onResolve({ filter: /(^|\/)Platform$/ }, (args) => (reactNative.test(args.importer) || args.path.startsWith("react-native/") ? { path: "Platform", namespace: "rn-platform" } : undefined));
      builder.onLoad({ filter: /.*/, namespace: "rn-platform" }, () => ({ contents: `export default { OS: ${JSON.stringify(platform)}, Version: 34, select: (options) => options[${JSON.stringify(platform)}] ?? options.default };`, loader: "js" }));
      builder.onResolve({ filter: /RendererProxy$|shims\/ReactFabric$|createReactNativeComponentClass$/ }, (args) => (reactNative.test(args.importer)
        ? { path: resolve(runtimeDirectory, /RendererProxy/.test(args.path) ? "renderer-stub.ts" : /ReactFabric/.test(args.path) ? "react-fabric-stub.ts" : "component-class-stub.ts") }
        : undefined));
      builder.onLoad({ filter: reactNative }, (args) => (args.path.endsWith(".js") ? { contents: stripped(args.path), loader: "jsx" } : undefined));
    },
  };
}

/**
 * For a fixture bundle that stubs the rest of `react-native`: lets lazy `require`s of React
 * Native's own style converters (`StyleSheet/process*`) reach the real modules. The bundle needs `mainFields: ["main"]`.
 */
export function reactNativeConverters(platform: Platform): Plugin[] {
  return [
    {
      name: "react-native-converters",
      setup(builder) {
        builder.onResolve({ filter: /^react-native\/Libraries\/StyleSheet\/process/ }, (args) => ({ path: require.resolve(args.path) }));
      },
    },
    reactNativeSources(platform),
  ];
}

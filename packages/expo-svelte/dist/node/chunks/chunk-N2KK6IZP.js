import {
  buildTree,
  isMobileLayoutFile,
  isMobilePageFile
} from "./chunk-RAGXMI4K.js";
import {
  packageRoot
} from "./chunk-VV3FTVYI.js";
import {
  labIncludedFor,
  routesTableFile,
  variantName
} from "./chunk-N4LYWA6A.js";

// src/build.ts
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve, sep } from "node:path";

// src/svelte-error.ts
function frameOf(source, line, column) {
  const lines = source.split("\n").map((text) => text.replace(/\r$/, ""));
  const last = Math.min(lines.length, line + 2);
  const width = String(last).length;
  const frame = [];
  for (let at = Math.max(1, line - 2); at <= last; at++) {
    const text = lines[at - 1] ?? "";
    frame.push(`${at === line ? ">" : " "} ${String(at).padStart(width)} | ${text}`);
    if (at === line) frame.push(`  ${" ".repeat(width)} | ${text.slice(0, column).replace(/[^\t]/g, " ")}^`);
  }
  return frame.join("\n");
}
function formatSvelteError(error, filename, source, locate = (line, column) => ({ line, column })) {
  if (!(error instanceof Error) || error.name !== "CompileError") return error;
  const { start, code } = error;
  const at = start ? locate(start.line, start.column) : void 0;
  const header = at ? `${filename}:${at.line}:${at.column + 1}: ${error.message}` : `${filename}: ${error.message}`;
  const frame = at ? frameOf(source, at.line, at.column) : void 0;
  const fullMessage = frame ? `${header}
${frame}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...code === void 0 ? {} : { code },
    ...at ? { loc: { file: filename, line: at.line, column: at.column }, frame } : {}
  });
}

// src/build.ts
var require2 = createRequire(import.meta.url);
var posix = (path) => path.split(sep).join("/");
function exportedLiteral(ast, file, name, values) {
  for (const statement of ast.module?.content.body ?? []) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declarations = statement.declaration?.type === "VariableDeclaration" ? statement.declaration.declarations : [];
    const declared = declarations.find((declaration) => declaration.id.type === "Identifier" && declaration.id.name === name);
    const init = declared?.init;
    const literal = init?.type === "Literal" ? values.find((value) => value === init.value) : void 0;
    if (literal !== void 0) return literal;
    const aliased = statement.specifiers.some((specifier) => specifier.exported.type === "Identifier" && specifier.exported.name === name);
    if (declared || aliased) throw new Error(`${file}: export \`${name}\` as one of the literals ${values.map((value) => JSON.stringify(value)).join(", ")}; the route table reads it at build time`);
  }
  return void 0;
}
function exportedInInstance(ast, name) {
  return (ast.instance?.content.body ?? []).some((statement) => {
    if (statement.type !== "ExportNamedDeclaration") return false;
    const declarations = statement.declaration?.type === "VariableDeclaration" ? statement.declaration.declarations : [];
    return declarations.some((declaration) => declaration.id.type === "Identifier" && declaration.id.name === name) || statement.specifiers.some((specifier) => specifier.exported.type === "Identifier" && specifier.exported.name === name);
  });
}
var PRESENTATIONS = ["push", "modal", "transparentModal", "sheet", "formSheet"];
var NAVIGATORS = ["stack", "tabs"];
var labIncluded = (env = process.env) => labIncludedFor(variantName(env));
var LAB_DIRECTORY = "__dev";
function findRootLayoutFile(routesRoot) {
  const hasPlus = existsSync(resolve(routesRoot, "+layout.mobile.svelte"));
  const hasBare = existsSync(resolve(routesRoot, "layout.mobile.svelte"));
  if (hasPlus && hasBare) {
    throw new Error("src/routes has both +layout.mobile.svelte and layout.mobile.svelte; keep only one root mobile layout file");
  }
  return hasBare ? "layout.mobile.svelte" : "+layout.mobile.svelte";
}
function routeFilesSync(routesRoot, { lab = labIncluded() } = {}) {
  const paths = [];
  function walk(directory) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, item.name);
      if (item.isDirectory()) {
        if (lab || item.name !== LAB_DIRECTORY) walk(path);
      } else paths.push(posix(relative(routesRoot, path)));
    }
  }
  walk(routesRoot);
  const { parse } = require2("svelte/compiler");
  const files = [];
  const labDirectories = [];
  for (const path of paths.sort((a, b) => a.localeCompare(b))) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const isPage = isMobilePageFile(name);
    const isLayout = isMobileLayoutFile(name);
    if (!isPage && !isLayout) continue;
    const file = resolve(routesRoot, path);
    const source = readFileSync(file, "utf8");
    let ast;
    try {
      ast = parse(source, { modern: true, filename: path });
    } catch (error) {
      throw formatSvelteError(error, file, source);
    }
    if (exportedInInstance(ast, "lab")) throw new Error(`${path}: export \`lab\` is ignored in the instance script; move \`lab\` to \`<script module>\`, which the route table reads at build time`);
    const labOnly = exportedLiteral(ast, path, "lab", [true]) === true;
    if (labOnly && path === name && isLayout) throw new Error(`${path}: the root layout is the app shell and cannot be lab-only`);
    const marked = labOnly && !lab;
    if (isPage) {
      if (marked) continue;
      const presentation = exportedLiteral(ast, path, "presentation", PRESENTATIONS);
      files.push({ path, exports: presentation ? { presentation } : {} });
    } else {
      if (marked) {
        labDirectories.push(path.slice(0, path.length - name.length));
        continue;
      }
      const navigator = exportedLiteral(ast, path, "navigator", NAVIGATORS);
      files.push({ path, exports: navigator ? { navigator } : {} });
    }
  }
  return labDirectories.length === 0 ? files : files.filter((file) => !labDirectories.some((directory) => file.path.startsWith(directory)));
}
function serializeRouteTree(tree, resolveCode) {
  const json = (value) => JSON.stringify(value);
  const loader = (file, layouts = []) => `async () => ({ component: ${resolveCode(file)}, layouts: [${layouts.map(resolveCode).join(", ")}] })`;
  const routeOf = (route, indent) => {
    if (route.kind === "page") {
      const { file = "", layouts = [] } = route;
      return `${indent}{
${indent}  kind: "page", id: ${json(route.id)}, path: ${json(route.path)}, presentation: ${json(route.presentation)},
${indent}  file: ${json(file)}, layouts: ${json(layouts)},
${indent}  load: ${loader(file, layouts)},
${indent}}`;
    }
    return nodeOf(route, indent);
  };
  const nodeOf = (node, indent) => {
    const inner = `${indent}  `;
    const lines = [`kind: ${json(node.kind)}, id: ${json(node.id)}, path: ${json(node.path)},`];
    if (node.layoutFile !== void 0) {
      lines.push(`layoutFile: ${json(node.layoutFile)},${node.layouts ? ` layouts: ${json(node.layouts)},` : ""}`);
      lines.push(`layout: ${loader(node.layoutFile, node.layouts)},`);
    }
    if (node.kind === "stack") {
      if (node.shellFile !== void 0) lines.push(`shellFile: ${json(node.shellFile)},`);
      lines.push(`routes: [
${node.routes.map((route) => `${routeOf(route, `${inner}  `)},`).join("\n")}
${inner}],`);
    } else {
      lines.push(`panes: [
${node.panes.map((pane) => `${inner}  { key: ${json(pane.key)}, stack: ${nodeOf(pane.stack, `${inner}  `).trimStart()} },`).join("\n")}
${inner}],`);
    }
    return `${indent}{
${lines.map((line) => `${inner}${line}`).join("\n")}
${indent}}`;
  };
  return nodeOf(tree, "").trimStart();
}
function treeModule(tree, routesRoot, output, variant, lab) {
  const code = (file) => `require(${JSON.stringify(posix(relative(output, resolve(routesRoot, file))))}).default`;
  return `// Generated by expo-svelte sync for the ${variant} app${lab ? "" : " (the development lab's routes are left out)"}.
import type { StackNode } from 'expo-svelte/router';

export const variant = ${JSON.stringify(variant)};
export const lab = ${lab};
export const tree: StackNode = ${serializeRouteTree(tree, code)};
`;
}
var FORMER_NAMES = ["@alfayez/svelte-native"];
function staleEntry(source) {
  if (!/^import ['"]\.\/hooks['"];$/m.test(source)) return true;
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const patterns = Object.keys(manifest.exports);
  const exported = (key) => patterns.some((pattern) => pattern.includes("*") ? new RegExp(`^${pattern.split("*").map(literal).join(".*")}$`).test(key) : pattern === key);
  for (const [, , name, subpath] of source.matchAll(new RegExp(`(['"])(${[manifest.name, ...FORMER_NAMES].map(literal).join("|")})((?:/[^'"]*)?)\\1`, "g"))) {
    if (FORMER_NAMES.includes(name) || !exported(subpath ? `.${subpath}` : ".")) return true;
  }
  return false;
}
function hooksFile(root) {
  for (const extension of [".ts", ".js"]) {
    const path = resolve(root, `src/hooks.mobile${extension}`);
    if (existsSync(path)) return path;
  }
  return void 0;
}
function hooksModule(root) {
  const file = hooksFile(root);
  if (file === void 0) return "// Generated by expo-svelte sync: the app has no src/hooks.mobile.ts.\nimport { registerHooks } from 'expo-svelte/app';\n\nregisterHooks({});\n";
  const specifier = posix(relative(resolve(root, ".expo-svelte"), file)).replace(/\.[jt]s$/, "");
  return `// Generated by expo-svelte sync: the app's hooks (${posix(relative(root, file))}), registered before its layout and routes load.
import { registerHooks } from 'expo-svelte/app';
import * as hooks from ${JSON.stringify(specifier)};

registerHooks(hooks);
`;
}
function writeGenerated(output, file, content) {
  const destination = resolve(output, file);
  let current = "";
  try {
    current = readFileSync(destination, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current !== content) writeFileSync(destination, content);
}
var NATIVE_VARIANT_RE = /^(.*)\.(native|ios|android)(\.svelte\.[cm]?[jt]s|\.[cm]?[jt]sx?|\.svelte)$/;
var WEB_COUNTERPART_EXTS = [".svelte.ts", ".svelte.js", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".svelte"];
var TSCONFIG_SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", ".expo-svelte", ".svelte-kit", ".expo", "build", "dist", "android", "ios"]);
function nativeTsconfig(root) {
  const srcDir = resolve(root, "src");
  const output = resolve(root, ".expo-svelte");
  const shadowed = /* @__PURE__ */ new Set();
  const platformPairs = /* @__PURE__ */ new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!TSCONFIG_SKIP_DIRS.has(entry.name)) walk(resolve(dir, entry.name));
        continue;
      }
      const match = NATIVE_VARIANT_RE.exec(entry.name);
      if (!match) continue;
      const [, base, variant] = match;
      const basePath = resolve(dir, base);
      if (variant === "native") {
        for (const ext of WEB_COUNTERPART_EXTS) {
          const webPath = `${basePath}${ext}`;
          if (existsSync(webPath)) shadowed.add(posix(relative(output, webPath)));
        }
      } else {
        const set = platformPairs.get(basePath) ?? /* @__PURE__ */ new Set();
        set.add(variant);
        platformPairs.set(basePath, set);
      }
    }
  };
  if (existsSync(srcDir)) walk(srcDir);
  for (const [basePath, variants] of platformPairs) {
    if (!variants.has("ios") || !variants.has("android")) continue;
    for (const ext of WEB_COUNTERPART_EXTS) {
      const webPath = `${basePath}${ext}`;
      if (existsSync(webPath)) shadowed.add(posix(relative(output, webPath)));
    }
  }
  const config = {};
  if (existsSync(resolve(root, "tsconfig.json"))) config.extends = "../tsconfig.json";
  config.compilerOptions = {
    moduleSuffixes: [".native", ""],
    skipLibCheck: true,
    allowImportingTsExtensions: true
  };
  config.exclude = [
    "../node_modules",
    "../build",
    "../.svelte-kit",
    "../.expo-svelte",
    "../.expo",
    "../android",
    "../ios",
    "../src/lib/server",
    "../src/**/*.server.*",
    "../src/**/*.web.*",
    ...[...shadowed].sort()
  ];
  return `${JSON.stringify(config, null, 2)}
`;
}
function syncRoutes(root, options = {}) {
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const routesRoot = resolve(root, "src/routes");
  const output = resolve(root, ".expo-svelte");
  mkdirSync(output, { recursive: true });
  const manifest = treeModule(buildTree(routeFilesSync(routesRoot, { lab })), routesRoot, output, variant, lab);
  const customRoot = process.env.EXPO_SVELTE_ROOT;
  const prelude = "import { createFabricApp, remountSurfaces } from 'expo-svelte/app';\nimport './hooks';\n";
  const hot = "declare const module: { hot?: { accept(callback?: () => void): void } };\nif (__DEV__) module.hot?.accept(() => remountSurfaces());\n";
  const rootLayout = findRootLayoutFile(routesRoot);
  const entry = customRoot ? `${prelude}import App from ${JSON.stringify(posix(relative(output, resolve(root, customRoot))))};
createFabricApp(App, {});
${hot}` : `${prelude}import App from '../src/routes/${rootLayout}';
import { tree } from './routes';
createFabricApp(App, { tree });
${hot}`;
  const files = [
    [routesTableFile(variant), manifest],
    ["hooks.ts", hooksModule(root)],
    ["tsconfig.json", nativeTsconfig(root)]
  ];
  const entryPath = resolve(output, "entry.ts");
  if (options.entry !== "keep" || customRoot !== void 0 || !existsSync(entryPath) || staleEntry(readFileSync(entryPath, "utf8"))) files.push(["entry.ts", entry]);
  for (const [file, content] of files) writeGenerated(output, file, content);
  rmSync(resolve(output, "routes.ts"), { force: true });
}
async function syncNative(root, options = {}) {
  syncRoutes(root, options);
}
function expoEnvironment(args, extra = {}) {
  const env = { EXPO_NO_TYPESCRIPT_SETUP: "1", ...process.env, EXPO_NO_TELEMETRY: "1", ...extra };
  if (args.includes("--localhost")) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --dns-result-order=ipv4first`.trim();
  return env;
}
function runExpo(root, args, extraEnv = {}) {
  return spawn(process.execPath, [require2.resolve("expo/bin/cli"), ...args], {
    cwd: root,
    stdio: "inherit",
    env: expoEnvironment(args, extraEnv)
  });
}
async function exportNative(root, platform, options = {}) {
  const { buildNativeBundle } = await import("./bundler-MXN6XORO.js");
  const { flattenPluginOptions } = await import("./options-PCELCNUI.js");
  const plugins = options.nativePlugins !== void 0 ? await flattenPluginOptions(options.nativePlugins) : void 0;
  const result = await buildNativeBundle({
    root,
    platform,
    dev: false,
    variant: options.variant,
    lab: options.lab,
    runes: options.runes,
    async: options.async,
    css: options.css,
    continuousCorners: options.continuousCorners,
    lowerPackages: options.lowerPackages,
    rasterizeSvgPackages: options.rasterizeSvgPackages,
    rasterizeIconSize: options.rasterizeIconSize,
    htmlImage: options.htmlImage,
    plugins,
    report: options.report,
    keepJs: options.keepJs,
    resetCache: options.resetCache
  });
  const jsMB = (result.jsBytes / 1048576).toFixed(2);
  const hbcMB = (result.hbcBytes / 1048576).toFixed(2);
  console.log(
    `expo-svelte build (${platform} · vite/rolldown + hermesc)
  bundle:  ${result.bundlePath} (${hbcMB} MB hbc · ${jsMB} MB js · ${result.moduleCount} modules)
  assets:  ${result.assetsDir} (${result.assetCount} files)
  timing:  ${Math.round(result.totalMs)}ms (bundle ${Math.round(result.bundleMs)}ms · hermesc ${Math.round(result.hermescMs)}ms)` + (result.reportPath ? `
  report:  ${result.reportPath}` : "")
  );
}

export {
  formatSvelteError,
  findRootLayoutFile,
  routeFilesSync,
  serializeRouteTree,
  hooksFile,
  syncNative,
  runExpo,
  exportNative
};

"use strict";
var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/package-root.ts
function findPackageRoot(from) {
  for (let directory = from; ; directory = (0, import_node_path.dirname)(directory)) {
    if ((0, import_node_fs.existsSync)((0, import_node_path.join)(directory, "package.json"))) return directory;
    if ((0, import_node_path.dirname)(directory) === directory) throw new Error(`No package.json above ${from}: the package's files moved`);
  }
}
var import_node_fs, import_node_path, packageRoot, sourceDirectory;
var init_package_root = __esm({
  "src/package-root.ts"() {
    "use strict";
    import_node_fs = require("node:fs");
    import_node_path = require("node:path");
    packageRoot = findPackageRoot(__dirname);
    sourceDirectory = (0, import_node_path.join)(packageRoot, "src");
  }
});

// src/route-tree.ts
function buildTree(files) {
  const pages = /* @__PURE__ */ new Map();
  const layouts = /* @__PURE__ */ new Map();
  files.forEach((file, index) => {
    const directory = file.path.split("/");
    const name = directory.pop() ?? "";
    const source = { path: file.path, directory, key: directory.join("/"), index, exports: file.exports };
    if (isMobilePageFile(name)) {
      const existing = pages.get(source.key);
      if (existing) throw new Error(`${file.path}: conflicts with ${existing.path} in the same route directory; keep only one mobile page file`);
      pages.set(source.key, source);
    } else if (isMobileLayoutFile(name)) {
      const existing = layouts.get(source.key);
      if (existing) throw new Error(`${file.path}: conflicts with ${existing.path} in the same route directory; keep only one mobile layout file`);
      layouts.set(source.key, source);
    }
  });
  const everyDirectory = [...pages.values(), ...layouts.values()];
  const prefixes = (directory) => Array.from({ length: directory.length + 1 }, (_, length) => directory.slice(0, length).join("/"));
  const navigators = /* @__PURE__ */ new Map();
  for (const layout of layouts.values()) {
    const navigator = layout.exports.navigator;
    if (!navigator) continue;
    if (layout.key === "") throw new Error(`${layout.path}: the root layout is the app shell and cannot be a navigator`);
    navigators.set(layout.key, { ...layout, navigator });
  }
  for (const layout of navigators.values()) {
    if (layout.navigator === "tabs" && prefixes(layout.directory).slice(0, -1).some((key) => navigators.get(key)?.navigator === "tabs")) {
      throw new Error(`${layout.path}: a tab bar inside a tab bar is not supported`);
    }
  }
  const paneSources = /* @__PURE__ */ new Map();
  const paneDirectories = /* @__PURE__ */ new Set();
  for (const tabs of navigators.values()) {
    if (tabs.navigator !== "tabs") continue;
    const found = /* @__PURE__ */ new Map();
    for (const source of everyDirectory) {
      if (!source.key.startsWith(`${tabs.key}/`)) continue;
      const relative3 = source.directory.slice(tabs.directory.length);
      let groups = 0;
      while (groups < relative3.length && isGroup(relative3[groups])) groups++;
      if (groups === relative3.length) {
        const isPage = pages.get(source.key) === source;
        if (isPage || navigators.has(source.key)) throw new Error(`${source.path}: a ${isPage ? "page" : "navigator layout"} directly under a tabs layout has no pane to show in; move it into a pane directory`);
        continue;
      }
      const key = relative3[groups];
      const directory = tabs.directory.concat(relative3.slice(0, groups + 1));
      const known = found.get(key);
      if (known && known.directory.join("/") !== directory.join("/")) throw new Error(`pane ${key} of ${tabs.key} is defined twice: ${known.directory.join("/")} and ${directory.join("/")}`);
      if (key.startsWith("[")) throw new Error(`${source.path}: a pane is a fixed directory, not a parameter`);
      if (known) known.first = Math.min(known.first, source.index);
      else found.set(key, { key, directory, first: source.index });
    }
    paneSources.set(tabs.key, [...found.values()].sort((a, b) => a.first - b.first));
    for (const pane of found.values()) paneDirectories.add(pane.directory.join("/"));
  }
  for (const layout of navigators.values()) {
    const page = pages.get(layout.key);
    if (page && !paneDirectories.has(layout.key)) {
      throw new Error(`${page.path}: a ${layout.navigator} layout is the screen of its directory; move the page into ${layout.navigator === "tabs" ? "a pane" : "a child directory"}`);
    }
  }
  const contentLayouts = (directory) => prefixes(directory).slice(1).flatMap((key) => {
    const layout = layouts.get(key);
    return layout && !layout.exports.navigator ? [layout.path] : [];
  });
  const root = { kind: "stack", id: "", path: "/", routes: [] };
  const rootLayout = layouts.get("");
  if (rootLayout) root.shellFile = rootLayout.path;
  const stacks = /* @__PURE__ */ new Map([["", root]]);
  const nodes = /* @__PURE__ */ new Map();
  for (const layout of navigators.values()) {
    if (paneDirectories.has(layout.key)) continue;
    const common = { id: layout.key, path: pathOf(layout.directory), layoutFile: layout.path, layouts: contentLayouts(layout.directory.slice(0, -1)) };
    if (layout.navigator === "stack") {
      const node = { kind: "stack", ...common, routes: [] };
      stacks.set(layout.key, node);
      nodes.set(layout.key, node);
    } else {
      nodes.set(layout.key, { kind: "tabs", ...common, panes: [] });
    }
  }
  for (const [tabsKey, found] of paneSources) {
    const tabs = nodes.get(tabsKey);
    if (tabs?.kind !== "tabs") continue;
    for (const source of found) {
      const key = source.directory.join("/");
      if (!pages.has(key)) throw new Error(`pane ${source.key} of ${tabsKey} has no index page (${PAGE})`);
      const stack = { kind: "stack", id: key, path: pathOf(source.directory), routes: [] };
      const paneLayout = navigators.get(key);
      if (paneLayout) stack.layoutFile = paneLayout.path;
      stacks.set(key, stack);
      tabs.panes.push({ key: source.key, stack });
    }
  }
  const ownerOf = (directory, inclusive) => {
    const keys = prefixes(directory);
    for (let at = keys.length - (inclusive ? 1 : 2); at >= 0; at--) {
      const stack = stacks.get(keys[at]);
      if (stack) return stack;
    }
    return root;
  };
  const members = /* @__PURE__ */ new Map();
  const add = (stack, route, index) => {
    const list = members.get(stack) ?? [];
    list.push({ route, index });
    members.set(stack, list);
  };
  for (const page of pages.values()) {
    add(ownerOf(page.directory, true), {
      kind: "page",
      id: page.key,
      path: pathOf(page.directory),
      presentation: page.exports.presentation ?? "push",
      file: page.path,
      layouts: contentLayouts(page.directory)
    }, page.index);
  }
  for (const node of nodes.values()) {
    const layout = navigators.get(node.id);
    if (layout) add(ownerOf(layout.directory, false), node, layout.index);
  }
  for (const [stack, list] of members) {
    stack.routes = list.sort((a, b) => staticSegments(b.route.path) - staticSegments(a.route.path) || a.index - b.index).map(({ route }) => route);
    for (const route of stack.routes) {
      if (route.kind === "page") continue;
      const clash = stack.routes.find((other) => other !== route && other.path === route.path);
      if (clash) throw new Error(`${route.layoutFile}: ${route.path} is also the path of ${clash.kind === "page" ? clash.file : clash.layoutFile}; a navigator is a screen of its own`);
    }
  }
  return root;
}
var PAGE, isMobilePageFile, isMobileLayoutFile, isGroup, pathOf, staticSegments;
var init_route_tree = __esm({
  "src/route-tree.ts"() {
    "use strict";
    PAGE = "+mobile.svelte";
    isMobilePageFile = (name) => name === PAGE || name === "mobile.svelte";
    isMobileLayoutFile = (name) => name === "+layout.mobile.svelte" || name === "layout.mobile.svelte";
    isGroup = (segment) => segment.startsWith("(");
    pathOf = (directory) => `/${directory.filter((segment) => !isGroup(segment)).join("/")}`;
    staticSegments = (path) => path.split("/").filter((part) => part !== "" && !part.startsWith("[")).length;
  }
});

// src/variant.ts
var DEFAULT_VARIANT, variantName, labIncludedFor, routesTableFile;
var init_variant = __esm({
  "src/variant.ts"() {
    "use strict";
    DEFAULT_VARIANT = "app";
    variantName = (env = process.env) => env.APP_VARIANT || DEFAULT_VARIANT;
    labIncludedFor = (variant) => variant !== "production";
    routesTableFile = (variant) => `routes.${variant.replace(/[^A-Za-z0-9_-]/g, "_")}.ts`;
  }
});

// src/build.ts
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
function findRootLayoutFile(routesRoot) {
  const hasPlus = (0, import_node_fs2.existsSync)((0, import_node_path2.resolve)(routesRoot, "+layout.mobile.svelte"));
  const hasBare = (0, import_node_fs2.existsSync)((0, import_node_path2.resolve)(routesRoot, "layout.mobile.svelte"));
  if (hasPlus && hasBare) {
    throw new Error("src/routes has both +layout.mobile.svelte and layout.mobile.svelte; keep only one root mobile layout file");
  }
  return hasBare ? "layout.mobile.svelte" : "+layout.mobile.svelte";
}
function routeFilesSync(routesRoot, { lab = labIncluded() } = {}) {
  const paths = [];
  function walk(directory) {
    for (const item of (0, import_node_fs2.readdirSync)(directory, { withFileTypes: true })) {
      const path = (0, import_node_path2.resolve)(directory, item.name);
      if (item.isDirectory()) {
        if (lab || item.name !== LAB_DIRECTORY) walk(path);
      } else paths.push(posix((0, import_node_path2.relative)(routesRoot, path)));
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
    const ast = parse((0, import_node_fs2.readFileSync)((0, import_node_path2.resolve)(routesRoot, path), "utf8"), { modern: true, filename: path });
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
  const code = (file) => `require(${JSON.stringify(posix((0, import_node_path2.relative)(output, (0, import_node_path2.resolve)(routesRoot, file))))}).default`;
  return `// Generated by expo-svelte sync for the ${variant} app${lab ? "" : " (the development lab's routes are left out)"}.
import type { StackNode } from 'expo-svelte/router';

export const variant = ${JSON.stringify(variant)};
export const lab = ${lab};
export const tree: StackNode = ${serializeRouteTree(tree, code)};
`;
}
function staleEntry(source) {
  if (!/^import ['"]\.\/hooks['"];$/m.test(source)) return true;
  const manifest = JSON.parse((0, import_node_fs2.readFileSync)((0, import_node_path2.resolve)(packageRoot, "package.json"), "utf8"));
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
    const path = (0, import_node_path2.resolve)(root, `src/hooks.mobile${extension}`);
    if ((0, import_node_fs2.existsSync)(path)) return path;
  }
  return void 0;
}
function hooksModule(root) {
  const file = hooksFile(root);
  if (file === void 0) return "// Generated by expo-svelte sync: the app has no src/hooks.mobile.ts.\nimport { registerHooks } from 'expo-svelte/app';\n\nregisterHooks({});\n";
  const specifier = posix((0, import_node_path2.relative)((0, import_node_path2.resolve)(root, ".expo-svelte"), file)).replace(/\.[jt]s$/, "");
  return `// Generated by expo-svelte sync: the app's hooks (${posix((0, import_node_path2.relative)(root, file))}), registered before its layout and routes load.
import { registerHooks } from 'expo-svelte/app';
import * as hooks from ${JSON.stringify(specifier)};

registerHooks(hooks);
`;
}
function writeGenerated(output, file, content) {
  const destination = (0, import_node_path2.resolve)(output, file);
  let current = "";
  try {
    current = (0, import_node_fs2.readFileSync)(destination, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current !== content) (0, import_node_fs2.writeFileSync)(destination, content);
}
function nativeTsconfig(root) {
  const srcDir = (0, import_node_path2.resolve)(root, "src");
  const output = (0, import_node_path2.resolve)(root, ".expo-svelte");
  const shadowed = /* @__PURE__ */ new Set();
  const platformPairs = /* @__PURE__ */ new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = (0, import_node_fs2.readdirSync)(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!TSCONFIG_SKIP_DIRS.has(entry.name)) walk((0, import_node_path2.resolve)(dir, entry.name));
        continue;
      }
      const match = NATIVE_VARIANT_RE.exec(entry.name);
      if (!match) continue;
      const [, base, variant] = match;
      const basePath = (0, import_node_path2.resolve)(dir, base);
      if (variant === "native") {
        for (const ext of WEB_COUNTERPART_EXTS) {
          const webPath = `${basePath}${ext}`;
          if ((0, import_node_fs2.existsSync)(webPath)) shadowed.add(posix((0, import_node_path2.relative)(output, webPath)));
        }
      } else {
        const set = platformPairs.get(basePath) ?? /* @__PURE__ */ new Set();
        set.add(variant);
        platformPairs.set(basePath, set);
      }
    }
  };
  if ((0, import_node_fs2.existsSync)(srcDir)) walk(srcDir);
  for (const [basePath, variants] of platformPairs) {
    if (!variants.has("ios") || !variants.has("android")) continue;
    for (const ext of WEB_COUNTERPART_EXTS) {
      const webPath = `${basePath}${ext}`;
      if ((0, import_node_fs2.existsSync)(webPath)) shadowed.add(posix((0, import_node_path2.relative)(output, webPath)));
    }
  }
  const config = {};
  if ((0, import_node_fs2.existsSync)((0, import_node_path2.resolve)(root, "tsconfig.json"))) config.extends = "../tsconfig.json";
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
  const routesRoot = (0, import_node_path2.resolve)(root, "src/routes");
  const output = (0, import_node_path2.resolve)(root, ".expo-svelte");
  (0, import_node_fs2.mkdirSync)(output, { recursive: true });
  const manifest = treeModule(buildTree(routeFilesSync(routesRoot, { lab })), routesRoot, output, variant, lab);
  const customRoot = process.env.EXPO_SVELTE_ROOT;
  const prelude = "import { createFabricApp, remountSurfaces } from 'expo-svelte/app';\nimport './hooks';\n";
  const hot = "declare const module: { hot?: { accept(callback?: () => void): void } };\nif (__DEV__) module.hot?.accept(() => remountSurfaces());\n";
  const rootLayout = findRootLayoutFile(routesRoot);
  const entry = customRoot ? `${prelude}import App from ${JSON.stringify(posix((0, import_node_path2.relative)(output, (0, import_node_path2.resolve)(root, customRoot))))};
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
  const entryPath = (0, import_node_path2.resolve)(output, "entry.ts");
  if (options.entry !== "keep" || customRoot !== void 0 || !(0, import_node_fs2.existsSync)(entryPath) || staleEntry((0, import_node_fs2.readFileSync)(entryPath, "utf8"))) files.push(["entry.ts", entry]);
  for (const [file, content] of files) writeGenerated(output, file, content);
  (0, import_node_fs2.rmSync)((0, import_node_path2.resolve)(output, "routes.ts"), { force: true });
}
async function syncNative(root, options = {}) {
  syncRoutes(root, options);
}
var import_node_fs2, import_node_module, import_node_path2, require2, posix, PRESENTATIONS, NAVIGATORS, labIncluded, LAB_DIRECTORY, FORMER_NAMES, NATIVE_VARIANT_RE, WEB_COUNTERPART_EXTS, TSCONFIG_SKIP_DIRS;
var init_build = __esm({
  "src/build.ts"() {
    "use strict";
    import_node_fs2 = require("node:fs");
    import_node_module = require("node:module");
    import_node_path2 = require("node:path");
    init_package_root();
    init_route_tree();
    init_variant();
    require2 = (0, import_node_module.createRequire)(__importMetaUrl);
    posix = (path) => path.split(import_node_path2.sep).join("/");
    PRESENTATIONS = ["push", "modal", "transparentModal", "sheet", "formSheet"];
    NAVIGATORS = ["stack", "tabs"];
    labIncluded = (env = process.env) => labIncludedFor(variantName(env));
    LAB_DIRECTORY = "__dev";
    FORMER_NAMES = ["@alfayez/svelte-native"];
    NATIVE_VARIANT_RE = /^(.*)\.(native|ios|android)(\.svelte\.[cm]?[jt]s|\.[cm]?[jt]sx?|\.svelte)$/;
    WEB_COUNTERPART_EXTS = [".svelte.ts", ".svelte.js", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".svelte"];
    TSCONFIG_SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", ".expo-svelte", ".svelte-kit", ".expo", "build", "dist", "android", "ios"]);
  }
});

// src/push/common.ts
var isRecord;
var init_common = __esm({
  "src/push/common.ts"() {
    "use strict";
    isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  }
});

// src/push/config.ts
function findPushSecret(value, where) {
  if (typeof value === "string") {
    if (serviceAccountJson.test(value)) return { where, what: "a service account key" };
    if (pemKey.test(value)) return { where, what: "a PEM private key" };
    if (/\.p8$/i.test(value.trim())) return { where, what: "the path of a .p8 file (an APNs key)" };
    return void 0;
  }
  if (typeof value !== "object" || value === null) return void 0;
  for (const [key, item] of Object.entries(value)) {
    const at = Array.isArray(value) ? `${where}[${key}]` : `${where}.${key}`;
    if (privateKeyName.test(key)) return { where: at, what: "a private key" };
    if (key === "type" && item === "service_account") return { where, what: "a service account key" };
    const found = findPushSecret(item, at);
    if (found) return found;
  }
  return void 0;
}
function googleServicesPackages(parsed) {
  const clients = parsed?.client;
  if (!Array.isArray(clients)) return [];
  return clients.flatMap((client) => {
    const name = client?.client_info?.android_client_info?.package_name;
    return typeof name === "string" ? [name] : [];
  });
}
function section(value, where, example) {
  if (!isRecord(value)) return refuse(`${where} takes an object: ${example}`);
  return value;
}
function optionalText(value, where) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || value.trim() === "") return refuse(`${where} must be a text that is not empty.`);
  return value;
}
function readIos(value) {
  const ios = section(value, "capabilities.push.ios", '`ios: { mode: "production" }`');
  if (ios.mode !== "development" && ios.mode !== "production")
    return refuse(
      'capabilities.push.ios.mode must be "development" or "production": it is the aps-environment entitlement, "development" for a build signed for development and "production" for TestFlight and the App Store.'
    );
  return { mode: ios.mode };
}
function readAndroid(value) {
  const android = section(value, "capabilities.push.android", '`android: { googleServicesFile: "./google-services.json" }`');
  const file = android.googleServicesFile;
  if (typeof file !== "string" || file.trim() === "")
    return refuse(
      'capabilities.push.android needs googleServicesFile, the path of the Firebase project\'s google-services.json (Firebase console, Project settings, your Android app): `android: { googleServicesFile: "./google-services.json" }`. Leave `android` out for an app that has no push on Android.'
    );
  const settings = { googleServicesFile: file };
  const icon = optionalText(android.icon, "capabilities.push.android.icon");
  if (icon !== void 0) {
    if (!/\.png$/i.test(icon)) return refuse(`capabilities.push.android.icon ("${icon}") must be a PNG file: the notification's small icon, white on a transparent background.`);
    settings.icon = icon;
  }
  const color = optionalText(android.color, "capabilities.push.android.color");
  if (color !== void 0) {
    if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return refuse(`capabilities.push.android.color ("${color}") must be a hex color such as "#0a7f5a": the notification's accent color.`);
    settings.color = color;
  }
  if (android.channel !== void 0) {
    const channel = section(android.channel, "capabilities.push.android.channel", '`channel: { name: "Updates" }`');
    if (typeof channel.name !== "string" || channel.name.trim() === "")
      return refuse('capabilities.push.android.channel needs a name, as the user will read it in the app\'s notification settings: `channel: { name: "Updates" }`.');
    const id = optionalText(channel.id, "capabilities.push.android.channel.id");
    const description = optionalText(channel.description, "capabilities.push.android.channel.description");
    settings.channel = { ...id === void 0 ? {} : { id }, name: channel.name, ...description === void 0 ? {} : { description } };
  }
  return settings;
}
function checkPushConfig(push) {
  try {
    const platforms = section(push, "capabilities.push", '`push: { android: { googleServicesFile: "./google-services.json" }, ios: { mode: "production" } }`, or `push: false`');
    if (platforms.android === void 0 && platforms.ios === void 0)
      return refuse(
        "capabilities.push names no platform: give `android` (its google-services.json), `ios` (its aps-environment mode) or both, or turn the capability off with `push: false`."
      );
    const config = {};
    if (platforms.android !== void 0) config.android = readAndroid(platforms.android);
    if (platforms.ios !== void 0) config.ios = readIos(platforms.ios);
    return { config };
  } catch (error) {
    if (error instanceof Refusal) return { problem: error.message };
    throw error;
  }
}
var otherPushLibraries, apsEnvironmentEntitlement, remoteNotificationMode, pemKey, serviceAccountJson, privateKeyName, pushSecretMessage, Refusal, refuse, pushIsOn;
var init_config = __esm({
  "src/push/config.ts"() {
    "use strict";
    init_common();
    otherPushLibraries = ["expo-notifications", "@react-native-firebase/messaging"];
    apsEnvironmentEntitlement = "aps-environment";
    remoteNotificationMode = "remote-notification";
    pemKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
    serviceAccountJson = /"type"\s*:\s*"service_account"|"private_key"\s*:/;
    privateKeyName = /^private[_-]?key$/i;
    pushSecretMessage = ({ where, what }) => `${where} is ${what}: a key that can send to every user must never be in the app or its build. Keep it in the server's environment (the FCM service account, the APNs .p8 with its key id and team id) and give the app identifiers only.`;
    Refusal = class extends Error {
    };
    refuse = (message) => {
      throw new Refusal(message);
    };
    pushIsOn = (push) => push !== void 0 && push !== null && push !== false;
  }
});

// src/optional-libraries.ts
var react, expo, optionalLibraries;
var init_optional_libraries = __esm({
  "src/optional-libraries.ts"() {
    "use strict";
    react = "react-native";
    expo = "expo";
    optionalLibraries = [
      // Expo modules: found by Expo's autolinker through `expo-module.config.json`, which lists the Android class and the Swift module, so they have no `android` or `ios` entry here.
      { name: "expo-blur", version: "59.0.0", optional: { kind: expo } },
      { name: "expo-conic-gradient", version: "0.2.1", optional: { kind: expo } },
      { name: "expo-image", version: "59.0.0", optional: { kind: expo, plugin: "app.plugin.js" } },
      { name: "expo-linear-gradient", version: "59.0.0", optional: { kind: expo } },
      { name: "expo-video", version: "59.0.0", optional: { kind: expo, plugin: "app.plugin.js" } },
      // React Native packages: an entry of the autolinking config for each platform.
      {
        name: "@react-native-community/datetimepicker",
        version: "9.3.1",
        android: { packageImportPath: "import com.reactcommunity.rndatetimepicker.RNDateTimePickerPackage;", packageInstance: "new RNDateTimePickerPackage()" },
        ios: { podspec: "RNDateTimePicker.podspec" },
        optional: { kind: react, plugin: "app.plugin.js" }
      },
      {
        name: "lottie-react-native",
        version: "7.5.2",
        android: { packageImportPath: "import com.airbnb.android.react.lottie.LottiePackage;", packageInstance: "new LottiePackage()", componentDescriptors: ["LottieAnimationViewComponentDescriptor"] },
        ios: { podspec: "lottie-react-native.podspec" },
        optional: { kind: react }
      },
      {
        name: "react-native-animateable-text",
        version: "0.19.3",
        android: {
          packageImportPath: "import com.reactnativereanimatedtext.ReanimatedTextPackage;",
          packageInstance: "new ReanimatedTextPackage()",
          libraryName: "JBAnimatedText",
          componentDescriptors: ["CParagraphComponentDescriptor"],
          cmakeListsPath: "android/src/main/jni/CMakeLists.txt"
        },
        ios: { podspec: "react-native-animateable-text.podspec" },
        optional: { kind: react }
      },
      {
        name: "react-native-blob-util",
        version: "1.2.0",
        android: { packageImportPath: "import com.ReactNativeBlobUtil.ReactNativeBlobUtilPackage;", packageInstance: "new ReactNativeBlobUtilPackage()" },
        ios: { podspec: "react-native-blob-util.podspec" },
        optional: { kind: react }
      },
      {
        // No iOS code: `ShadowedView` is React Native's own `View` there (the layer's shadow), so the library has no podspec.
        name: "react-native-fast-shadow",
        version: "0.1.1",
        android: { packageImportPath: "import com.reactnativefastshadow.FastShadowPackage;", packageInstance: "new FastShadowPackage()" },
        optional: { kind: react }
      },
      {
        name: "react-native-maps",
        version: "1.29.11",
        android: {
          packageImportPath: "import com.rnmaps.maps.MapsPackage;",
          packageInstance: "new MapsPackage()",
          componentDescriptors: [
            "RNMapsCalloutComponentDescriptor",
            "RNMapsCircleComponentDescriptor",
            "RNMapsGoogleMapViewComponentDescriptor",
            "RNMapsGoogleMarkerComponentDescriptor",
            "RNMapsGooglePolygonComponentDescriptor",
            "RNMapsMapViewComponentDescriptor",
            "RNMapsMarkerComponentDescriptor",
            "RNMapsOverlayComponentDescriptor",
            "RNMapsPolygonComponentDescriptor",
            "RNMapsPolylineComponentDescriptor",
            "RNMapsUrlTileComponentDescriptor",
            "RNMapsWMSTileComponentDescriptor"
          ],
          cmakeListsPath: "android/src/main/jni/CMakeLists.txt"
        },
        ios: { podspec: "react-native-maps.podspec" },
        optional: { kind: react, plugin: "app.plugin.js" }
      },
      {
        // The PDF view reads its files through react-native-blob-util's native module, so turning it on turns that one on.
        name: "react-native-pdf",
        version: "7.0.5",
        android: { packageImportPath: "import org.wonday.pdf.RNPDFPackage;", packageInstance: "new RNPDFPackage()", componentDescriptors: ["RNPDFPdfViewComponentDescriptor"] },
        ios: { podspec: "react-native-pdf.podspec" },
        optional: { kind: react, requires: ["react-native-blob-util"] }
      },
      {
        name: "react-native-video",
        version: "6.20.0",
        android: { packageImportPath: "import com.brentvatne.react.ReactVideoPackage;", packageInstance: "new ReactVideoPackage()" },
        ios: { podspec: "react-native-video.podspec" },
        optional: { kind: react, plugin: "app.plugin.js" }
      },
      {
        name: "react-native-view-shot",
        version: "6.4.0",
        android: { packageImportPath: "import fr.greweb.reactnativeviewshot.RNViewShotPackage;", packageInstance: "new RNViewShotPackage()" },
        ios: { podspec: "react-native-view-shot.podspec" },
        optional: { kind: react }
      },
      {
        name: "react-native-webview",
        version: "14.0.1",
        android: { packageImportPath: "import com.reactnativecommunity.webview.RNCWebViewPackage;", packageInstance: "new RNCWebViewPackage()", componentDescriptors: ["RNCWebViewComponentDescriptor"] },
        ios: { podspec: "react-native-webview.podspec" },
        optional: { kind: react }
      },
      {
        name: "rive-react-native",
        version: "9.8.6",
        android: { packageImportPath: "import com.rivereactnative.RiveReactNativePackage;", packageInstance: "new RiveReactNativePackage()" },
        ios: { podspec: "rive-react-native.podspec" },
        optional: { kind: react }
      }
    ];
  }
});

// src/vendored.ts
function declaredVendored(appRoot) {
  const manifest = readJson((0, import_node_path4.join)(appRoot, "package.json"));
  if (!manifest) return [];
  const declared = /* @__PURE__ */ new Set();
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const entries = manifest[group];
    if (typeof entries === "object" && entries !== null) for (const name of Object.keys(entries)) declared.add(name);
  }
  return vendoredNames.filter((name) => declared.has(name));
}
function collisionMessage(names, library = "expo-svelte") {
  const list = names.map((name) => `${name} ${vendoredPackage(name)?.version ?? ""}`.trim());
  const them = names.length === 1 ? "it" : "them";
  const optional = names.filter((name) => vendoredPackage(name)?.optional !== void 0);
  const turnOn = optional.length === 0 ? "" : ` ${optional.length === 1 ? "It is" : "They are"} optional: turn ${optional.length === 1 ? "it" : "them"} on with \`libraries: { ${optional.map((name) => `"${name}": true`).join(", ")} }\` in the ${library} plugin's options (its own plugin options go there instead of in \`plugins\`).`;
  return `${library} includes ${list.join(" and ")}; remove ${them} from the app's dependencies (package.json) and any \`patchedDependencies\` entry for ${them} (pnpm stops on a patch of a package it no longer installs), reinstall, and prebuild again. The library links its own copy; a second one would be linked beside it. A library of the app that asks for ${them} as a peer dependency is served by the copy (Metro resolves the name to it; the Gradle project and the pod keep the name), so nothing needs to take ${them === "it" ? "its" : "their"} place.${turnOn}`;
}
function withRequired(names) {
  const all = /* @__PURE__ */ new Set();
  const add = (name) => {
    if (all.has(name)) return;
    all.add(name);
    for (const required of vendoredPackage(name)?.optional?.requires ?? []) add(required);
  };
  for (const name of names) add(name);
  return [...all];
}
var import_node_fs4, import_node_path4, vendoredPackages, vendoredNames, optionalPackages, alwaysLinkedPackages, fabricBridgePackages, fabricBridgeSet, vendoredPackage, vendorDirectory, vendoredRoot, readJson;
var init_vendored = __esm({
  "src/vendored.ts"() {
    "use strict";
    import_node_fs4 = require("node:fs");
    import_node_path4 = require("node:path");
    init_optional_libraries();
    init_package_root();
    vendoredPackages = [
      // The optional view libraries (`optional-libraries.ts`).
      ...optionalLibraries,
      {
        name: "react-native-gesture-handler",
        version: "3.5.1",
        // The three component descriptors and the CMake file its `react-native.config.js` names (`android/CMakeLists.txt` builds them with the codegen's). `libraryName` is `codegenConfig.name`.
        android: {
          packageImportPath: "import com.swmansion.gesturehandler.RNGestureHandlerPackage;",
          packageInstance: "new RNGestureHandlerPackage()",
          componentDescriptors: [
            "RNGestureHandlerButtonComponentDescriptor",
            "RNGestureHandlerDetectorComponentDescriptor",
            "RNGestureHandlerRootViewComponentDescriptor"
          ],
          cmakeListsPath: "android/CMakeLists.txt"
        },
        ios: { podspec: "RNGestureHandler.podspec" }
      },
      {
        name: "react-native-worklets",
        version: "0.14.1",
        android: { packageImportPath: "import com.swmansion.worklets.WorkletsPackage;", packageInstance: "new WorkletsPackage()" },
        ios: { podspec: "RNWorklets.podspec" }
      },
      {
        name: "react-native-reanimated",
        version: "4.8.1",
        // The one component of its `react-native.config.js` (the shared-transition boundary) and its codegen CMake file, which is in the sources and not below `android/build/` (a test reads both from the copy).
        android: {
          packageImportPath: "import com.swmansion.reanimated.ReanimatedPackage;",
          packageInstance: "new ReanimatedPackage()",
          componentDescriptors: ["REASharedTransitionBoundaryComponentDescriptor"],
          cmakeListsPath: "Common/NativeView/CMakeLists.txt"
        },
        ios: { podspec: "RNReanimated.podspec" }
      }
    ];
    vendoredNames = vendoredPackages.map((vendored) => vendored.name);
    optionalPackages = vendoredPackages.filter((vendored) => vendored.optional !== void 0);
    alwaysLinkedPackages = vendoredPackages.filter((vendored) => vendored.optional === void 0);
    fabricBridgePackages = [
      "react-native-gesture-handler",
      "react-native-worklets",
      "react-native-reanimated"
    ];
    fabricBridgeSet = new Set(fabricBridgePackages);
    vendoredPackage = (name) => vendoredPackages.find((vendored) => vendored.name === name);
    vendorDirectory = (root = packageRoot) => (0, import_node_path4.join)(root, "vendor");
    vendoredRoot = (name, root = packageRoot) => (0, import_node_path4.join)(vendorDirectory(root), name);
    readJson = (file) => {
      try {
        const parsed = JSON.parse((0, import_node_fs4.readFileSync)(file, "utf8"));
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
      } catch {
        return void 0;
      }
    };
  }
});

// src/libraries.ts
function checkLibraries(option) {
  if (option === void 0 || option === null) return { listed: /* @__PURE__ */ new Map(), enabled: [] };
  if (!isObject(option)) throw new LibrariesConfigError('`libraries` takes an object of library names: `libraries: { "react-native-maps": true }`');
  const listed = /* @__PURE__ */ new Map();
  for (const [name, value] of Object.entries(option)) {
    const vendored = vendoredPackage(name);
    if (vendored?.optional === void 0) {
      const always = vendored !== void 0 ? ` ${name} is in every app: there is nothing to turn on.` : "";
      throw new LibrariesConfigError(`\`libraries\` names "${name}", which is not one of the optional libraries expo-svelte carries.${always} The libraries: ${libraryNames.join(", ")}.`);
    }
    if (value === false) continue;
    if (value === true) {
      listed.set(name, void 0);
      continue;
    }
    if (!isObject(value)) throw new LibrariesConfigError(`libraries["${name}"] is \`true\`, \`false\` or the options of ${name}'s config plugin (an object), not ${JSON.stringify(value) ?? String(value)}`);
    if (vendored.optional.plugin === void 0 && Object.keys(value).length > 0) {
      throw new LibrariesConfigError(`libraries["${name}"] has options (${Object.keys(value).join(", ")}), and ${name} has no config plugin to give them to: write \`libraries: { "${name}": true }\``);
    }
    listed.set(name, value);
  }
  const wanted = withRequired(listed.keys());
  return { listed, enabled: libraryNames.filter((name) => wanted.includes(name)) };
}
function libraryLinks(enabled) {
  const on = new Set(withRequired(enabled));
  const ordered = libraryNames.filter((name) => on.has(name));
  return {
    enabled: ordered,
    reactNative: ordered.filter((name) => kindOf(name) === "react-native"),
    expo: ordered.filter((name) => kindOf(name) === "expo"),
    expoOff: libraryNames.filter((name) => kindOf(name) === "expo" && !on.has(name))
  };
}
function libraryPlugin(vendored, root) {
  const file = vendored.optional?.plugin;
  if (file === void 0) return void 0;
  const path = (0, import_node_path5.join)(vendoredRoot(vendored.name, root), file);
  const loaded = (0, import_node_module2.createRequire)(__importMetaUrl)(path);
  const plugin = typeof loaded === "function" ? loaded : loaded?.default;
  if (typeof plugin !== "function") throw new LibrariesConfigError(`${path} is the config plugin of ${vendored.name} and exports no function`);
  return plugin;
}
var import_node_module2, import_node_path5, LibrariesConfigError, libraryNames, isObject, kindOf;
var init_libraries = __esm({
  "src/libraries.ts"() {
    "use strict";
    import_node_module2 = require("node:module");
    import_node_path5 = require("node:path");
    init_config();
    init_vendored();
    LibrariesConfigError = class extends Error {
      name = "LibrariesConfigError";
    };
    libraryNames = optionalPackages.map((vendored) => vendored.name);
    isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    kindOf = (name) => vendoredPackage(name)?.optional?.kind ?? "react-native";
  }
});

// src/expo.ts
var expo_exports = {};
__export(expo_exports, {
  ANDROID_ADAPTIVE_CONFIG_CHANGES: () => ANDROID_ADAPTIVE_CONFIG_CHANGES,
  androidFeatureFlagsFor: () => androidFeatureFlagsFor,
  applyAndroidAdaptiveConfig: () => applyAndroidAdaptiveConfig,
  applyAndroidDirectionConfig: () => applyAndroidDirectionConfig,
  applyAppDelegate: () => applyAppDelegate,
  applyFeatureFlags: () => applyFeatureFlags,
  applyGradleCmakeFlags: () => applyGradleCmakeFlags,
  applyGradleSodium: () => applyGradleSodium,
  applyGradleViteBundler: () => applyGradleViteBundler,
  applyHeadlessApplication: () => applyHeadlessApplication,
  applyHeadlessSettings: () => applyHeadlessSettings,
  applyIosDirectionConfig: () => applyIosDirectionConfig,
  applyMainActivity: () => applyMainActivity,
  applyPodfileAutolinkingExclude: () => applyPodfileAutolinkingExclude,
  applyPodfileSodium: () => applyPodfileSodium,
  applyPodfileVendoredLinking: () => applyPodfileVendoredLinking,
  applySceneDelegate: () => applySceneDelegate,
  applyXcodeViteEnv: () => applyXcodeViteEnv,
  assertNoVendoredOriginals: () => assertNoVendoredOriginals,
  baselineProfile: () => baselineProfile,
  default: () => expo_default,
  defaultAndroidFeatureFlags: () => defaultAndroidFeatureFlags,
  headlessDroppedTurboModules: () => headlessDroppedTurboModules,
  headlessExcludedPackages: () => headlessExcludedPackages,
  headlessPackageSource: () => headlessPackageSource,
  leaveOutOfAutoPlugins: () => leaveOutOfAutoPlugins,
  localesConfigXml: () => localesConfigXml,
  onDemandForLibraries: () => onDemandForLibraries,
  onDemandPackageSource: () => onDemandPackageSource,
  validateLocales: () => validateLocales,
  withLibraries: () => withLibraries
});
module.exports = __toCommonJS(expo_exports);
var import_promises2 = require("node:fs/promises");
var import_node_path7 = require("node:path");
var import_config_plugins3 = require("expo/config-plugins");
init_build();

// src/capabilities.ts
var import_node_fs3 = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path3 = require("node:path");
var import_config_plugins = __toESM(require("expo/config-plugins"), 1);
init_config();
var { AndroidConfig: expoAndroid } = import_config_plugins.default;
var CapabilityConfigError = class extends Error {
  name = "CapabilityConfigError";
};
var locationMetaData = {
  enabled: "expo.modules.sveltelocation.enabled"
};
var locationInfoPlistFlag = "SvelteLocationEnabled";
var locationPodfileProperty = "expoSvelte.location";
var locationUsageKey = "NSLocationWhenInUseUsageDescription";
var locationAndroidPermissions = ["android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"];
function locationSettings(location) {
  const options = typeof location === "string" ? { whenInUse: location } : location;
  if (typeof options !== "object" || options === null)
    throw new CapabilityConfigError('capabilities.location needs the reason the app uses the location, as the user will read it: `capabilities: { location: "Shows the stores near you." }`');
  for (const [key, what] of [["background", "Background location"], ["motion", "The motion activity"]])
    if (key in options)
      throw new CapabilityConfigError(
        `capabilities.location.${key} is not an option any more: ${what} is not part of capabilities.location, which is \`navigator.geolocation\` while the app is in use. An app that needs it installs expo-location and lists its own plugin in \`plugins\` with its texts (\`["expo-location", { … }]\`); the two do not conflict, they are other modules with other events.`
      );
  const { whenInUse } = options;
  if (typeof whenInUse !== "string" || whenInUse.trim() === "")
    throw new CapabilityConfigError('capabilities.location needs the reason the app uses the location, as the user will read it: `capabilities: { location: "Shows the stores near you." }`');
  return { whenInUse };
}
function linkedDependencies(projectRoot) {
  let manifest = {};
  try {
    manifest = JSON.parse((0, import_node_fs3.readFileSync)((0, import_node_path3.join)(projectRoot, "package.json"), "utf8"));
  } catch {
  }
  const autolinking = manifest.expo?.autolinking;
  const excluded = /* @__PURE__ */ new Set([...autolinking?.exclude ?? [], ...autolinking?.android?.exclude ?? [], ...autolinking?.ios?.exclude ?? []]);
  const linked = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})].filter((name) => !excluded.has(name)));
  return { linked, excluded };
}
function withCapabilities(config, capabilities, options = {}) {
  const projectRoot = options.projectRoot ?? config._internal?.projectRoot ?? process.cwd();
  const dependencies = linkedDependencies(projectRoot);
  const excluded = /* @__PURE__ */ new Set([...options.excluded ?? [], ...dependencies.excluded]);
  const linked = new Set([...dependencies.linked].filter((name) => !excluded.has(name)));
  const context = { projectRoot, linked };
  return withPush(withLocation(config, capabilities?.location, context), capabilities?.push, context);
}
function locationIsOn(location) {
  return location !== void 0 && location !== null && location !== false;
}
function hasLocationFlag(application) {
  return (application["meta-data"] ?? []).some((item) => item.$["android:name"] === locationMetaData.enabled);
}
function removeLocationFlag(application) {
  const items = application["meta-data"];
  if (items !== void 0) application["meta-data"] = items.filter((item) => item.$["android:name"] !== locationMetaData.enabled);
}
var spellings = (permission) => [permission, permission.replace("android.permission.", "")];
function removeLocationPermissions(manifest, appPermissions) {
  const ours = locationAndroidPermissions.filter((permission) => !appPermissions?.some((name) => spellings(permission).includes(name)));
  if (ours.length > 0) expoAndroid.Permissions.removePermissions(manifest, ours);
}
function withLocationOn(config, location) {
  const { whenInUse } = locationSettings(location);
  const existing = config.ios?.infoPlist?.[locationUsageKey];
  if (existing !== void 0 && existing !== whenInUse)
    throw new CapabilityConfigError(
      `The app config sets ios.infoPlist.${locationUsageKey} ("${String(existing)}") and capabilities.location says "${whenInUse}": keep one. capabilities.location writes ${locationUsageKey}.`
    );
  config = { ...config, ios: { ...config.ios, infoPlist: { ...config.ios?.infoPlist, [locationUsageKey]: whenInUse, [locationInfoPlistFlag]: true } } };
  config = (0, import_config_plugins.withPodfileProperties)(config, (config2) => {
    config2.modResults[locationPodfileProperty] = "true";
    return config2;
  });
  return (0, import_config_plugins.withAndroidManifest)(config, (config2) => {
    setMetaData(expoAndroid.Manifest.getMainApplicationOrThrow(config2.modResults), locationMetaData.enabled, "value", "true");
    expoAndroid.Permissions.ensurePermissions(config2.modResults, [...locationAndroidPermissions]);
    return config2;
  });
}
function withoutLocation(config, context) {
  if ((0, import_node_fs3.existsSync)((0, import_node_path3.join)(context.projectRoot, "android"))) {
    config = (0, import_config_plugins.withAndroidManifest)(config, (config2) => {
      const application = expoAndroid.Manifest.getMainApplication(config2.modResults);
      if (application) {
        const wasOn = hasLocationFlag(application);
        removeLocationFlag(application);
        if (wasOn) removeLocationPermissions(config2.modResults, config2.android?.permissions);
      }
      return config2;
    });
  }
  if ((0, import_node_fs3.existsSync)((0, import_node_path3.join)(context.projectRoot, "ios"))) {
    config = (0, import_config_plugins.withInfoPlist)(config, (config2) => {
      delete config2.modResults[locationInfoPlistFlag];
      return config2;
    });
    config = (0, import_config_plugins.withPodfileProperties)(config, (config2) => {
      delete config2.modResults[locationPodfileProperty];
      return config2;
    });
  }
  return config;
}
function withLocation(config, location, context) {
  return locationIsOn(location) ? withLocationOn(config, location) : withoutLocation(config, context);
}
var defaultPushChannel = { id: "default", name: "Notifications" };
var pushMetaData = {
  enabled: "expo.modules.sveltepush.enabled",
  icon: "com.google.firebase.messaging.default_notification_icon",
  color: "com.google.firebase.messaging.default_notification_color",
  firebaseChannel: "com.google.firebase.messaging.default_notification_channel_id",
  channelId: "expo.modules.sveltepush.channel_id",
  channelName: "expo.modules.sveltepush.channel_name",
  channelDescription: "expo.modules.sveltepush.channel_description"
};
var pushResources = {
  icon: "svelte_push_icon",
  color: "svelte_push_color",
  channelId: "svelte_push_channel_id",
  channelName: "svelte_push_channel_name",
  channelDescription: "svelte_push_channel_description"
};
var pushFirebaseDependency = "com.google.firebase:firebase-messaging:26.0.2";
var pushMessagingService = "expo.modules.sveltepush.SveltePushMessagingService";
var firebaseMessagingEvent = "com.google.firebase.MESSAGING_EVENT";
var postNotificationsPermission = "android.permission.POST_NOTIFICATIONS";
var pushInfoPlistFlag = "SveltePushEnabled";
var pushPodfileProperty = "expoSvelte.push";
var secretError = (secret) => new CapabilityConfigError(pushSecretMessage(secret));
var unreadable = (error) => error.code === "ENOENT" ? "does not exist" : `cannot be read: ${error instanceof Error ? error.message : String(error)}`;
function checkGoogleServicesFile(file, appPackage, projectRoot) {
  const name = `capabilities.push.android.googleServicesFile ("${file}")`;
  const path = (0, import_node_path3.resolve)(projectRoot, file);
  let text;
  try {
    text = (0, import_node_fs3.readFileSync)(path, "utf8");
  } catch (error) {
    throw new CapabilityConfigError(`${name} ${unreadable(error)} (looked for ${path}): download google-services.json from the Firebase console (Project settings, your Android app) and save it there, or point googleServicesFile at it.`);
  }
  const secret = findPushSecret(text, `the file of ${name}`);
  if (secret) throw secretError(secret);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CapabilityConfigError(`${name} is not JSON (${error instanceof Error ? error.message : String(error)}): download google-services.json from the Firebase console again.`);
  }
  const packages = googleServicesPackages(parsed);
  if (!packages.includes(appPackage))
    throw new CapabilityConfigError(
      `${name} has no client for the app's package "${appPackage}" (${packages.length === 0 ? "it has no Android client" : `it has ${packages.map((item) => `"${item}"`).join(", ")}`}): add an Android app with that package to the Firebase project and download google-services.json again, or fix android.package.`
    );
}
function checkIconFile(icon, projectRoot) {
  const name = `capabilities.push.android.icon ("${icon}")`;
  const path = (0, import_node_path3.resolve)(projectRoot, icon);
  let isFile;
  try {
    isFile = (0, import_node_fs3.statSync)(path).isFile();
  } catch (error) {
    throw new CapabilityConfigError(`${name} ${unreadable(error)} (looked for ${path}): point it at the PNG of the notification's small icon.`);
  }
  if (!isFile) throw new CapabilityConfigError(`${name} is not a file (${path}): point it at the PNG of the notification's small icon.`);
}
function pushSettings(push, appPackage, projectRoot) {
  const checked = checkPushConfig(push);
  if ("problem" in checked) throw new CapabilityConfigError(checked.problem);
  const { android, ios } = checked.config;
  const settings = {};
  if (android) {
    if (!appPackage) throw new CapabilityConfigError("capabilities.push.android needs android.package in the Expo config: the Google services file is checked against it, and Firebase delivers to that package.");
    checkGoogleServicesFile(android.googleServicesFile, appPackage, projectRoot);
    if (android.icon !== void 0) checkIconFile(android.icon, projectRoot);
    const { id, name, description } = android.channel ?? {};
    settings.android = {
      googleServicesFile: android.googleServicesFile,
      ...android.icon === void 0 ? {} : { icon: android.icon },
      ...android.color === void 0 ? {} : { color: android.color },
      channel: { id: id ?? defaultPushChannel.id, name: name ?? defaultPushChannel.name, ...description === void 0 ? {} : { description } }
    };
  }
  if (ios) settings.ios = ios;
  return settings;
}
var holdBegin = "    // Svelte native: push, a launch in the background starts the React host and no screen (generated, do not edit)";
var holdEnd = "    // Svelte native: end of the launch in the background";
var oldHoldBegin = "    // Svelte native: push, the first screen of a launch in the background (generated, do not edit)";
var oldHoldOpen = "      surface: { [self] in";
var oldHoldClose = "      })";
var oldHoldEnd = "    // Svelte native: end of the first screen of a launch in the background";
var holdImportComment = "// Svelte native: push, a launch in the background starts the React host and no screen (generated, do not edit)";
var holdImport = `internal import SvelteCore ${holdImportComment}`;
var oldHoldImportComment = "// Svelte native: push, the first screen of a launch in the background (generated, do not edit)";
var escapeText = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var holdBlock = new RegExp(`\\n${escapeText(holdBegin)}\\n[\\s\\S]*?${escapeText(holdEnd)}\\n(?=\\n)`);
var oldHoldHead = new RegExp(`\\n${escapeText(oldHoldBegin)}\\n[\\s\\S]*?${escapeText(oldHoldOpen)}(?=\\n)`);
var oldHoldTail = new RegExp(`\\n${escapeText(oldHoldClose)}\\n${escapeText(oldHoldEnd)}(?=\\n)`);
var holdImportLine = new RegExp(`^internal import (?:SvelteCore|SveltePush) (?:${escapeText(holdImportComment)}|${escapeText(oldHoldImportComment)})\\n`, "m");
function removePushAppDelegate(contents) {
  return contents.replace(holdBlock, "").replace(oldHoldHead, "").replace(oldHoldTail, "").replace(holdImportLine, "");
}
function applyPushAppDelegate(contents) {
  const stripped = removePushAppDelegate(contents);
  const imports = [...stripped.matchAll(/^(?:(?:internal|public|package|private|fileprivate) |@_exported |@preconcurrency )*import [\w.]+[ \t]*$/gm)];
  const lastImport = imports.at(-1);
  const launching = /_ application: UIApplication,\s*didFinishLaunchingWithOptions launchOptions: \[UIApplication\.LaunchOptionsKey: Any\]\?/.test(stripped);
  const factory = /^[ \t]*let factory = ExpoReactNativeFactory\(delegate: \w+\)[ \t]*$/m.test(stripped);
  const last = /^[ \t]*return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)[ \t]*$/m.exec(stripped);
  if (!lastImport || !launching || !factory || !last) {
    throw new Error(
      "Svelte native could not find the imports, `let factory = ExpoReactNativeFactory(delegate: …)` and `return super.application(application, didFinishLaunchingWithOptions: launchOptions)` in application(_:didFinishLaunchingWithOptions:) of AppDelegate.swift. Push needs them to start the React host in a launch in the background (a silent push)."
    );
  }
  const block = [
    holdBegin,
    "    SveltePushBackgroundLaunch.start(",
    "      application,",
    "      host: {",
    // `-initializeReactHostWithLaunchOptions:bundleConfiguration:devMenuConfiguration:` reaches Swift as `initializeReactHost(launchOptions:…)`
    // (the compiler of Xcode 26.5 says so; `withLaunchOptions:` does not compile). Its dev menu configuration may not be nil, and `RCTDevMenuConfiguration.default()` is nil in a
    // release build (React Native has no dev menu there) and has no nullability, so Swift would unwrap it and stop the app: a plain one stands in for it there.
    "        factory.rootViewFactory.initializeReactHost(",
    "          launchOptions: launchOptions,",
    "          bundleConfiguration: factory.bundleConfiguration,",
    "          devMenuConfiguration: factory.devMenuConfiguration ?? (RCTDevMenuConfiguration.default() as RCTDevMenuConfiguration?) ?? RCTDevMenuConfiguration())",
    "      })",
    holdEnd,
    "",
    ""
  ].join("\n");
  const importEnd = lastImport.index + lastImport[0].length;
  return `${stripped.slice(0, importEnd)}
${holdImport}${stripped.slice(importEnd, last.index)}${block}${stripped.slice(last.index)}`;
}
function withPushIos(config, mode) {
  const existing = config.ios?.entitlements?.[apsEnvironmentEntitlement];
  if (existing !== void 0 && existing !== mode)
    throw new CapabilityConfigError(
      `The app config sets ios.entitlements["aps-environment"] ("${String(existing)}") and capabilities.push.ios.mode is "${mode}": keep one. capabilities.push.ios.mode writes the entitlement.`
    );
  const existingModes = config.ios?.infoPlist?.UIBackgroundModes;
  const modes = Array.isArray(existingModes) ? existingModes : [];
  config = {
    ...config,
    ios: {
      ...config.ios,
      entitlements: { ...config.ios?.entitlements, [apsEnvironmentEntitlement]: mode },
      infoPlist: { ...config.ios?.infoPlist, [pushInfoPlistFlag]: true, UIBackgroundModes: modes.includes(remoteNotificationMode) ? modes : [...modes, remoteNotificationMode] }
    }
  };
  config = (0, import_config_plugins.withPodfileProperties)(config, (config2) => {
    config2.modResults[pushPodfileProperty] = "true";
    return config2;
  });
  return (0, import_config_plugins.withAppDelegate)(config, (config2) => {
    if (config2.modResults.language !== "swift") throw new Error("Svelte native requires Expo's Swift AppDelegate");
    config2.modResults.contents = applyPushAppDelegate(config2.modResults.contents);
    return config2;
  });
}
function setMetaData(application, name, attribute, content) {
  const others = (application["meta-data"] ?? []).filter((item) => item.$["android:name"] !== name);
  application["meta-data"] = [...others, { $: { "android:name": name, [`android:${attribute}`]: content } }];
}
function hasPushFlag(application) {
  return (application["meta-data"] ?? []).some((item) => item.$["android:name"] === pushMetaData.enabled);
}
function pushService() {
  return { $: { "android:name": pushMessagingService, "android:exported": "false" }, "intent-filter": [{ action: [{ $: { "android:name": firebaseMessagingEvent } }] }] };
}
function removePushManifest(application) {
  if (application.service !== void 0) application.service = application.service.filter((item) => item.$["android:name"] !== pushMessagingService);
  const items = application["meta-data"];
  if (items === void 0) return;
  const content = (item) => item.$["android:value"] ?? item.$["android:resource"];
  const channelId = items.map((item) => item.$["android:name"] === pushMetaData.channelId ? content(item) : void 0).find((value) => value !== void 0);
  const ours = (item) => {
    switch (item.$["android:name"]) {
      case pushMetaData.enabled:
      case pushMetaData.channelId:
      case pushMetaData.channelName:
      case pushMetaData.channelDescription:
        return true;
      case pushMetaData.icon:
        return content(item) === `@drawable/${pushResources.icon}`;
      case pushMetaData.color:
        return content(item) === `@color/${pushResources.color}`;
      case pushMetaData.firebaseChannel:
        return content(item) === `@string/${pushResources.channelId}` || channelId !== void 0 && content(item) === channelId;
      default:
        return false;
    }
  };
  application["meta-data"] = items.filter((item) => !ours(item));
}
function applyPushManifest(application, android) {
  removePushManifest(application);
  setMetaData(application, pushMetaData.enabled, "value", "true");
  application.service = [...application.service ?? [], pushService()];
  if (android.icon !== void 0) setMetaData(application, pushMetaData.icon, "resource", `@drawable/${pushResources.icon}`);
  if (android.color !== void 0) setMetaData(application, pushMetaData.color, "resource", `@color/${pushResources.color}`);
  setMetaData(application, pushMetaData.firebaseChannel, "value", `@string/${pushResources.channelId}`);
  setMetaData(application, pushMetaData.channelId, "value", `@string/${pushResources.channelId}`);
  setMetaData(application, pushMetaData.channelName, "value", `@string/${pushResources.channelName}`);
  if (android.channel.description !== void 0) setMetaData(application, pushMetaData.channelDescription, "value", `@string/${pushResources.channelDescription}`);
}
var postNotificationsNames = [postNotificationsPermission, postNotificationsPermission.replace("android.permission.", "")];
function applyPushPermission(manifest) {
  expoAndroid.Permissions.ensurePermissions(manifest, [postNotificationsPermission]);
}
function removePushPermission(manifest, appPermissions) {
  if (appPermissions?.some((name) => postNotificationsNames.includes(name))) return;
  expoAndroid.Permissions.removePermissions(manifest, [postNotificationsPermission]);
}
var gradleComment = "// Svelte native: push, Firebase Messaging (generated, do not edit)";
var gradleLine = `    implementation("${pushFirebaseDependency}") ${gradleComment}`;
var gradleLines = new RegExp(`^[ \\t]*implementation\\([^\\n]*\\) ${escapeText(gradleComment)}\\n`, "gm");
function removePushGradle(contents) {
  return contents.replace(gradleLines, "");
}
function applyPushGradle(contents) {
  const stripped = removePushGradle(contents);
  const block = /^dependencies \{[ \t]*\n/m.exec(stripped);
  if (!block) {
    throw new Error(
      "Svelte native could not find the `dependencies {` block of android/app/build.gradle. Push needs it to add Firebase Messaging to the app: the library's messaging service is compiled against Firebase and runs on the app's copy of it."
    );
  }
  const end = block.index + block[0].length;
  return `${stripped.slice(0, end)}${gradleLine}
${stripped.slice(end)}`;
}
function androidStringText(text) {
  const escaped = text.replace(/[\\"]/g, "\\$&").replace(/^[@?]/, "\\$&").replace(new RegExp("\\p{Cc}", "gu"), (char) => char === "\n" ? "\\n" : char === "	" ? "\\t" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `"${escaped}"`;
}
var channelStringNames = [pushResources.channelId, pushResources.channelName, pushResources.channelDescription];
function removePushStrings(strings) {
  for (const name of channelStringNames) expoAndroid.Strings.removeStringItem(name, strings);
  return strings;
}
function applyPushStrings(strings, channel) {
  removePushStrings(strings);
  const entries = [[pushResources.channelId, channel.id], [pushResources.channelName, channel.name], [pushResources.channelDescription, channel.description]];
  const items = entries.flatMap(([name, text]) => {
    if (text === void 0) return [];
    const attributes = { name, translatable: "false", formatted: "false" };
    return [{ $: attributes, _: androidStringText(text) }];
  });
  return expoAndroid.Strings.setStringItem(items, strings);
}
async function copyPushIcon(source, platformProjectRoot) {
  const directory = (0, import_node_path3.join)(platformProjectRoot, "app/src/main/res/drawable");
  await (0, import_promises.mkdir)(directory, { recursive: true });
  await (0, import_promises.copyFile)(source, (0, import_node_path3.join)(directory, `${pushResources.icon}.png`));
}
async function removePushIcon(platformProjectRoot) {
  await (0, import_promises.rm)((0, import_node_path3.join)(platformProjectRoot, "app/src/main/res/drawable", `${pushResources.icon}.png`), { force: true });
}
function withPushAndroid(config, android, projectRoot) {
  if (android) {
    const existing = config.android?.googleServicesFile;
    if (existing !== void 0 && (0, import_node_path3.resolve)(projectRoot, existing) !== (0, import_node_path3.resolve)(projectRoot, android.googleServicesFile))
      throw new CapabilityConfigError(
        `The app config sets android.googleServicesFile ("${existing}") and capabilities.push.android.googleServicesFile is "${android.googleServicesFile}": keep one. capabilities.push.android.googleServicesFile sets android.googleServicesFile.`
      );
    config = { ...config, android: { ...config.android, googleServicesFile: android.googleServicesFile } };
  }
  config = (0, import_config_plugins.withAndroidManifest)(config, (config2) => {
    if (android) {
      applyPushManifest(expoAndroid.Manifest.getMainApplicationOrThrow(config2.modResults), android);
      applyPushPermission(config2.modResults);
    } else {
      const application = expoAndroid.Manifest.getMainApplication(config2.modResults);
      if (application) {
        const wasOn = hasPushFlag(application);
        removePushManifest(application);
        if (wasOn) removePushPermission(config2.modResults, config2.android?.permissions);
      }
    }
    return config2;
  });
  config = (0, import_config_plugins.withAppBuildGradle)(config, (config2) => {
    config2.modResults.contents = android ? applyPushGradle(config2.modResults.contents) : removePushGradle(config2.modResults.contents);
    return config2;
  });
  config = (0, import_config_plugins.withStringsXml)(config, (config2) => {
    config2.modResults = android ? applyPushStrings(config2.modResults, android.channel) : removePushStrings(config2.modResults);
    return config2;
  });
  config = (0, import_config_plugins.withAndroidColors)(config, (config2) => {
    config2.modResults = expoAndroid.Colors.assignColorValue(config2.modResults, { name: pushResources.color, value: android?.color });
    return config2;
  });
  const icon = android?.icon;
  return (0, import_config_plugins.withDangerousMod)(config, ["android", async (config2) => {
    if (icon === void 0) await removePushIcon(config2.modRequest.platformProjectRoot);
    else await copyPushIcon((0, import_node_path3.resolve)(config2.modRequest.projectRoot, icon), config2.modRequest.platformProjectRoot);
    return config2;
  }]);
}
function withoutPushIos(config, context) {
  if (!(0, import_node_fs3.existsSync)((0, import_node_path3.join)(context.projectRoot, "ios"))) return config;
  config = (0, import_config_plugins.withInfoPlist)(config, (config2) => {
    delete config2.modResults[pushInfoPlistFlag];
    return config2;
  });
  config = (0, import_config_plugins.withPodfileProperties)(config, (config2) => {
    delete config2.modResults[pushPodfileProperty];
    return config2;
  });
  return (0, import_config_plugins.withAppDelegate)(config, (config2) => {
    if (config2.modResults.language === "swift") config2.modResults.contents = removePushAppDelegate(config2.modResults.contents);
    return config2;
  });
}
function withoutPushAndroid(config, context) {
  return (0, import_node_fs3.existsSync)((0, import_node_path3.join)(context.projectRoot, "android")) ? withPushAndroid(config, void 0, context.projectRoot) : config;
}
function withPush(config, push, context) {
  if (!pushIsOn(push)) {
    return withoutPushAndroid(withoutPushIos(config, context), context);
  }
  const secret = findPushSecret(push, "capabilities.push");
  if (secret) throw secretError(secret);
  const other = otherPushLibraries.find((name) => context.linked.has(name));
  if (other !== void 0)
    throw new CapabilityConfigError(
      `capabilities.push is on, and ${other} is installed: an app has one push library (Android delivers a message to one FirebaseMessagingService, iOS has one notification center delegate). Uninstall ${other}, or turn the push capability off.`
    );
  const settings = pushSettings(push, config.android?.package, context.projectRoot);
  config = settings.ios ? withPushIos(config, settings.ios.mode) : withoutPushIos(config, context);
  return settings.android ? withPushAndroid(config, settings.android, context.projectRoot) : withoutPushAndroid(config, context);
}

// src/expo.ts
init_libraries();

// src/remote/host.ts
var RemoteConfigError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "RemoteConfigError";
  }
};
var EXTRA_KEY = "expoSvelte";
var HOW = 'Set `extra.expoSvelte.remote.origin` in app.config.ts (the "expo-svelte" plugin\'s `remote` option writes it), or call `configureRemote({ origin })` before the first remote function.';
function normalizeOrigin(value) {
  if (typeof value !== "string" || value.trim() === "") throw new RemoteConfigError(`The remote origin must be a URL string such as "https://app.example.com", not ${JSON.stringify(value)}. ${HOW}`);
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new RemoteConfigError(`The remote origin ${JSON.stringify(value)} is not a URL. ${HOW}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new RemoteConfigError(`The remote origin ${JSON.stringify(value)} must use http: or https:.`);
  if (url.username || url.password) throw new RemoteConfigError(`The remote origin ${JSON.stringify(value)} must not carry credentials.`);
  if (url.pathname !== "/" && url.pathname !== "" || url.search || url.hash) throw new RemoteConfigError(`The remote origin ${JSON.stringify(value)} must be an origin without a path, query or fragment: put a path prefix in \`base\` (SvelteKit's \`paths.base\`).`);
  return url.origin;
}
function normalizeBase(value) {
  if (value === void 0 || value === null || value === "") return "";
  if (typeof value !== "string" || !value.startsWith("/") || value.endsWith("/")) throw new RemoteConfigError(`The remote base ${JSON.stringify(value)} must be "" or a path that starts with "/" and does not end with one (SvelteKit's \`paths.base\`).`);
  return value;
}
function normalizeAppDir(value) {
  if (value === void 0 || value === null || value === "") return "_app";
  if (typeof value !== "string" || value.startsWith("/") || value.endsWith("/")) throw new RemoteConfigError(`The remote appDir ${JSON.stringify(value)} must be a path segment without a leading or trailing "/" (SvelteKit's \`appDir\`, "_app" by default).`);
  return value;
}

// src/remote/plugin.ts
var import_config_plugins2 = require("expo/config-plugins");
function remoteExtra(extra, remote) {
  const host = { origin: normalizeOrigin(remote.origin), base: normalizeBase(remote.base), appDir: normalizeAppDir(remote.appDir) };
  return { ...extra, [EXTRA_KEY]: { ...extra?.[EXTRA_KEY], remote: host } };
}
var isCleartext = (origin) => new URL(origin).protocol === "http:";
function atsExceptionDomain(origin) {
  const { hostname } = new URL(origin);
  const address = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.startsWith("[");
  return address || !hostname.includes(".") || hostname.endsWith(".local") ? void 0 : hostname;
}
function allowAndroidCleartext(application) {
  application.$ = { ...application.$, "android:usesCleartextTraffic": "true" };
}
function allowIosCleartext(infoPlist, origin) {
  const domain = atsExceptionDomain(origin);
  if (domain === void 0) return;
  const security = infoPlist.NSAppTransportSecurity ?? {};
  security.NSExceptionDomains = { ...security.NSExceptionDomains, [domain]: { ...security.NSExceptionDomains?.[domain], NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: false } };
  infoPlist.NSAppTransportSecurity = security;
}
var withRemoteHost = (config, remote) => {
  config.extra = remoteExtra(config.extra, remote);
  const { origin } = config.extra[EXTRA_KEY].remote;
  if (!isCleartext(origin)) return config;
  config = (0, import_config_plugins2.withAndroidManifest)(config, (config2) => {
    const application = config2.modResults.manifest.application?.[0];
    if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
    allowAndroidCleartext(application);
    return config2;
  });
  return (0, import_config_plugins2.withInfoPlist)(config, (config2) => {
    allowIosCleartext(config2.modResults, origin);
    return config2;
  });
};

// src/user-interface-style.ts
var import_node_fs5 = require("node:fs");
var import_node_path6 = require("node:path");
var userInterfaceStyleMetaData = "expo.modules.svelteappearance.user_interface_style";
function userInterfaceStyleOf(config) {
  const style = config.android?.userInterfaceStyle ?? config.userInterfaceStyle ?? "light";
  if (style !== "light" && style !== "dark" && style !== "automatic") throw new Error(`Svelte native: userInterfaceStyle must be "light", "dark" or "automatic", not ${JSON.stringify(style)}`);
  return style;
}
function hasSystemUi(projectRoot) {
  let manifest;
  try {
    manifest = JSON.parse((0, import_node_fs5.readFileSync)((0, import_node_path6.join)(projectRoot, "package.json"), "utf8"));
  } catch {
    return false;
  }
  return ["dependencies", "devDependencies"].some((group) => {
    const entries = manifest[group];
    return typeof entries === "object" && entries !== null && Object.hasOwn(entries, "expo-system-ui");
  });
}
function applyUserInterfaceStyle(application, style) {
  const others = (application["meta-data"] ?? []).filter((item) => item.$["android:name"] !== userInterfaceStyleMetaData);
  application["meta-data"] = style === null ? others : [...others, { $: { "android:name": userInterfaceStyleMetaData, "android:value": style } }];
}

// src/expo.ts
init_vendored();

// src/android-adaptive.ts
var ANDROID_ADAPTIVE_CONFIG_CHANGES = [
  "keyboard",
  "keyboardHidden",
  "orientation",
  "screenLayout",
  "screenSize",
  "smallestScreenSize",
  "uiMode",
  "density"
];

// src/expo.ts
var headlessExcludedPackages = [
  "react-native-screens",
  "react-native-safe-area-context",
  "expo-updates",
  // the engine host ships its own updates module (native/svelte-core); this package only lets `eas update` run
  "expo-dev-client",
  "expo-dev-launcher",
  "expo-dev-menu",
  "expo-dev-menu-interface",
  "expo-updates-interface",
  "expo-manifests",
  "expo-json-utils",
  "@expo/log-box",
  "@expo/dom-webview"
];
var headlessDroppedTurboModules = ["FrescoModule", "ImageLoader", "ImageStoreManager"];
var bundleMarker = "// Svelte native: bundle the current Metro graph on every release build.";
var flagsBegin = "    // Svelte native: React Native feature flags (generated, do not edit)";
var flagsEnd = "    // Svelte native: end of React Native feature flags";
var headlessPackageName = "ExpoSvelteHeadlessMainPackage";
var onDemandPackageName = "ExpoSvelteOnDemandPackage";
var onDemandLegacyPackageName = "ExpoSvelteOnDemandLegacyPackage";
var onDemandFactoryName = "expoSvelteOnDemand";
var packagesBegin = "          // Svelte native: headless package list (generated, do not edit)";
var packagesEnd = "          // Svelte native: end of headless package list";
var attachBegin = "  // Svelte native: the native libraries the start needs load while the Application is set up (generated, do not edit)";
var attachEnd = "  // Svelte native: end of native library preload";
var startBegin = "    // Svelte native: headless host start (generated, do not edit)";
var startEnd = "    // Svelte native: end of headless host start";
var activityBegin = "  // Svelte native: navigation state across recreation and process death (generated, do not edit)";
var activityEnd = "  // Svelte native: end of navigation state";
var savedBegin = "    // Svelte native: the navigation this Activity was saved with (generated, do not edit)";
var savedEnd = "    // Svelte native: end of saved navigation";
var warmBegin = "    // Svelte native: the process was started for the screen; the view the first screen creates is built off the main thread (generated, do not edit)";
var warmEnd = "    // Svelte native: end of view warm-up";
var chromeBegin = "    // Svelte native: frame-0 native startup chrome pre-paint before Hermes boots (generated, do not edit)";
var chromeEnd = "    // Svelte native: end of startup chrome";
var launchBegin = "            // Svelte native: the saved navigation reaches JavaScript as initialProps.navigation (generated, do not edit)";
var launchEnd = "            // Svelte native: end of launch options";
var delegateBegin = "  // Svelte native: navigation state restoration (generated, do not edit)";
var delegateEnd = "  // Svelte native: end of navigation state restoration";
var delegateImport = "internal import SvelteCore // Svelte native: navigation state restoration (generated, do not edit)";
var delegateImportLine = /^internal import \w+ \/\/ Svelte native: navigation state restoration \(generated, do not edit\)\n/m;
var sceneUiKitImport = "import UIKit // Svelte native: navigation state restoration (generated, do not edit)";
var sceneImportLines = /^(?:internal )?import \w+ \/\/ Svelte native: navigation state restoration \(generated, do not edit\)\n/gm;
var gradleBegin = "// Svelte native: headless autolinking excludes (generated, do not edit)";
var gradleEnd = "// Svelte native: end of headless autolinking excludes";
var gradleViteBegin = "    // Svelte native: Vite 8 / Rolldown bundler (generated, do not edit)";
var gradleViteEnd = "    // Svelte native: end of Vite 8 / Rolldown bundler";
var xcodeViteBegin = "# Svelte native: Vite 8 / Rolldown bundler (generated, do not edit)";
var xcodeViteEnd = "# Svelte native: end of Vite 8 / Rolldown bundler";
var libraryPackage = "expo-svelte";
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function recyclingOverrides(option) {
  const recycling = option === true ? { view: true, text: true } : option || {};
  const names = [
    recycling.view && "enableViewRecyclingForView",
    recycling.text && "enableViewRecyclingForText",
    recycling.image && "enableViewRecyclingForImage",
    recycling.scrollView && "enableViewRecyclingForScrollView"
  ].filter((name) => typeof name === "string");
  return names.length ? ["enableViewRecycling", ...names] : [];
}
var defaultAndroidFeatureFlags = { disableViewPreallocationAndroid: true, enablePreparedTextLayout: true };
function androidFeatureFlagsFor(options) {
  return {
    ...defaultAndroidFeatureFlags,
    ...Object.fromEntries(recyclingOverrides(options?.androidViewRecycling).map((name) => [name, true])),
    ...options?.androidFeatureFlags
  };
}
function applyFeatureFlags(contents, overrides) {
  const flags = Array.isArray(overrides) ? Object.fromEntries(overrides.map((name) => [name, true])) : overrides;
  const stripped = contents.replace(new RegExp(`\\n${escapeRegExp(flagsBegin)}[\\s\\S]*?${escapeRegExp(flagsEnd)}`), "");
  if (Object.keys(flags).length === 0) return stripped;
  const anchor = /^[ \t]*loadReactNative\(this\)[ \t]*$/m.exec(stripped);
  if (!anchor) throw new Error("Svelte native could not find loadReactNative(this) in MainApplication.kt");
  const block = [
    flagsBegin,
    "    val expoSvelteAccessedFlags = com.facebook.react.internal.featureflags.ReactNativeFeatureFlags.dangerouslyForceOverride(",
    "      object : com.facebook.react.internal.featureflags.ReactNativeNewArchitectureFeatureFlagsDefaults() {",
    ...Object.entries(flags).map(([name, value]) => `        override fun ${name}(): Boolean = ${value}`),
    "      }",
    "    )",
    '    if (expoSvelteAccessedFlags != null) android.util.Log.w("ExpoSvelte", "React Native feature flags were read before override: " + expoSvelteAccessedFlags)',
    flagsEnd
  ].join("\n");
  const end = anchor.index + anchor[0].length;
  return `${stripped.slice(0, end)}
${block}${stripped.slice(end)}`;
}
var blockPattern = (begin, end) => new RegExp(`\\n${escapeRegExp(begin)}[\\s\\S]*?${escapeRegExp(end)}`);
function applyHeadlessApplication(contents, onDemand = {}) {
  const stripped = contents.replace(blockPattern(packagesBegin, packagesEnd), "").replace(blockPattern(startBegin, startEnd), "").replace(blockPattern(attachBegin, attachEnd), "");
  const ownAttach = /\boverride\s+fun\s+attachBaseContext\s*\(/.test(stripped);
  if (ownAttach && !stripped.includes("BootBoost.preloadLibraries(")) {
    throw new Error("Svelte native: MainApplication.kt already overrides attachBaseContext. Call expo.modules.svelteengine.BootBoost.preloadLibraries(base) in it, after super.attachBaseContext(base); the plugin adds its own override only where there is none.");
  }
  const packagesAnchor = /^[ \t]*\/\/ add\(MyReactNativePackage\(\)\)[ \t]*$/m.exec(stripped);
  const startAnchor = /^[ \t]*ApplicationLifecycleDispatcher\.onApplicationCreate\(this\)[ \t]*$/m.exec(stripped);
  if (!packagesAnchor || !startAnchor) throw new Error("Svelte native could not find the package list or onApplicationCreate in MainApplication.kt");
  const packages = [
    packagesBegin,
    "          for (index in indices) {",
    `            if (this[index] is com.facebook.react.shell.MainReactPackage) this[index] = ${headlessPackageName}()`,
    ...Object.entries(onDemand).map(([packageClass, names]) => `            if (this[index] is ${packageClass}) this[index] = ${onDemandFactoryName}(this[index], listOf(${names.map((name) => `"${name}"`).join(", ")}))`),
    "          }",
    packagesEnd
  ].join("\n");
  const start = [
    startBegin,
    "    // This thread stays on the big cores while the host starts: the pool thread that initializes Hermes and the TurboModules, and the",
    "    // JavaScript thread it creates, inherit that and keep them until the first mount (BootBoost in the engine module).",
    "    expo.modules.svelteengine.BootBoost.begin()",
    "    // Hermes and TurboModule setup run on a pool thread; beginning now overlaps them with activity creation.",
    "    reactHost.start()",
    "    expo.modules.svelteengine.BootBoost.handOver()",
    startEnd
  ].join("\n");
  const createAnchor = /^[ \t]*override fun onCreate\(\) \{[ \t]*$/m.exec(stripped);
  if (!createAnchor) throw new Error("Svelte native could not find onCreate in MainApplication.kt");
  const attach = [
    attachBegin,
    "  override fun attachBaseContext(base: android.content.Context) {",
    "    super.attachBaseContext(base)",
    "    expo.modules.svelteengine.BootBoost.preloadLibraries(base)",
    "  }",
    attachEnd,
    ""
  ].join("\n");
  const packagesAt = packagesAnchor.index + packagesAnchor[0].length;
  const startAt = startAnchor.index + startAnchor[0].length;
  if (packagesAt > createAnchor.index || createAnchor.index > startAt) throw new Error("Svelte native expected the package list, onCreate and onApplicationCreate in that order in MainApplication.kt");
  return `${stripped.slice(0, packagesAt)}
${packages}${stripped.slice(packagesAt, createAnchor.index)}${ownAttach ? "" : attach}${stripped.slice(createAnchor.index, startAt)}
${start}${stripped.slice(startAt)}`;
}
function applyMainActivity(contents) {
  const stripped = contents.replace(blockPattern(activityBegin, activityEnd), "").replace(blockPattern(savedBegin, savedEnd), "").replace(blockPattern(warmBegin, warmEnd), "").replace(blockPattern(chromeBegin, chromeEnd), "").replace(blockPattern(launchBegin, launchEnd), "");
  const classAnchor = /^class MainActivity : ReactActivity\(\) \{[ \t]*$/m.exec(stripped);
  const createAnchor = /^[ \t]*super\.onCreate\(null\)[ \t]*$/m.exec(stripped);
  const delegateAnchor = /((?:fabricEnabled|mainComponentName)\s*\))\s*\{\s*\}/.exec(stripped);
  if (!classAnchor || !createAnchor || !delegateAnchor || !(classAnchor.index < createAnchor.index && createAnchor.index < delegateAnchor.index)) {
    throw new Error("Svelte native could not find the class, super.onCreate(null) and the ReactActivityDelegate in MainActivity.kt");
  }
  const members = [
    activityBegin,
    "  private var svelteNavigation: String? = null",
    "",
    "  override fun onSaveInstanceState(outState: Bundle) {",
    "    super.onSaveInstanceState(outState)",
    "    expo.modules.svelteengine.NavigationState.saveTo(outState)",
    "  }",
    "",
    "  override fun onDestroy() {",
    "    expo.modules.svelteengine.NavigationState.destroyed(isFinishing)",
    "    super.onDestroy()",
    "  }",
    activityEnd
  ].join("\n");
  const saved = [
    warmBegin,
    "    expo.modules.svelteengine.BootBoost.activityCreated()",
    "    expo.modules.svelteengine.views.ViewWarmup.begin(this)",
    warmEnd,
    savedBegin,
    "    svelteNavigation = expo.modules.svelteengine.NavigationState.restoredFrom(savedInstanceState)",
    savedEnd,
    ""
  ].join("\n");
  const launch = [
    `${delegateAnchor[1]} {`,
    launchBegin,
    "            override fun getLaunchOptions(): android.os.Bundle? =",
    '              svelteNavigation?.let { json -> android.os.Bundle().apply { putString("navigation", json) } }',
    launchEnd,
    "          }"
  ].join("\n");
  const classEnd = classAnchor.index + classAnchor[0].length;
  const delegateEnd2 = delegateAnchor.index + delegateAnchor[0].length;
  const createEnd = createAnchor.index + createAnchor[0].length;
  const chromeAttach = [
    "",
    chromeBegin,
    "    expo.modules.svelteengine.StartupChrome.attachToActivity(this)",
    chromeEnd
  ].join("\n");
  return `${stripped.slice(0, classEnd)}
${members}${stripped.slice(classEnd, createAnchor.index)}${saved}${stripped.slice(createAnchor.index, createEnd)}${chromeAttach}${stripped.slice(createEnd, delegateAnchor.index)}${launch}${stripped.slice(delegateEnd2)}`;
}
function applyAppDelegate(contents) {
  const stripped = contents.replace(blockPattern(delegateBegin, delegateEnd), "").replace(delegateImportLine, "");
  const imports = [...stripped.matchAll(/^(?:(?:internal|public|package|private|fileprivate) |@_exported |@preconcurrency )*import [\w.]+[ \t]*$/gm)];
  const lastImport = imports.at(-1);
  const property = /^[ \t]*var reactNativeFactory: RCTReactNativeFactory\?[ \t]*$/m.exec(stripped);
  if (!lastImport || !property) throw new Error("Svelte native could not find the imports and `var reactNativeFactory: RCTReactNativeFactory?` in AppDelegate.swift");
  const block = [
    delegateBegin,
    "  @objc(application:shouldSaveSecureApplicationState:)",
    "  func svelteNavigationShouldSave(_ application: UIApplication, _ coder: NSCoder) -> Bool {",
    "    SvelteNavigationRestoration.shouldSave(coder)",
    "  }",
    "",
    "  @objc(application:willEncodeRestorableStateWithCoder:)",
    "  func svelteNavigationEncode(_ application: UIApplication, _ coder: NSCoder) {",
    "    SvelteNavigationRestoration.encode(coder)",
    "  }",
    "",
    "  @objc(application:shouldRestoreSecureApplicationState:)",
    "  func svelteNavigationShouldRestore(_ application: UIApplication, _ coder: NSCoder) -> Bool {",
    "    SvelteNavigationRestoration.shouldRestore(coder)",
    "  }",
    "",
    "  @objc(application:didDecodeRestorableStateWithCoder:)",
    "  func svelteNavigationDidDecode(_ application: UIApplication, _ coder: NSCoder) {",
    "    SvelteNavigationRestoration.didDecode(coder)",
    "  }",
    delegateEnd
  ].join("\n");
  const propertyEnd = property.index + property[0].length;
  const importEnd = lastImport.index + lastImport[0].length;
  return `${stripped.slice(0, importEnd)}
${delegateImport}${stripped.slice(importEnd, propertyEnd)}
${block}${stripped.slice(propertyEnd)}`;
}
function applySceneDelegate(contents) {
  const stripped = contents.replace(blockPattern(delegateBegin, delegateEnd), "").replace(sceneImportLines, "");
  const imports = [...stripped.matchAll(/^(?:(?:internal|public|package|private|fileprivate) |@_exported |@preconcurrency )*import [\w.]+[ \t]*$/gm)];
  const lastImport = imports.at(-1);
  const declaration = /^[ \t]*(?:(?:public|open|final|internal) )*class \w+[ \t]*:[ \t]*ExpoAppSceneDelegate\b[^{\n]*\{[ \t]*$/m.exec(stripped);
  if (!lastImport || !declaration) throw new Error("Svelte native could not find the imports and `class SceneDelegate: ExpoAppSceneDelegate` in SceneDelegate.swift");
  const block = [
    delegateBegin,
    "  func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {",
    "    SvelteNavigationRestoration.stateRestorationActivity()",
    "  }",
    "",
    "  override func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {",
    "    SvelteNavigationRestoration.sceneWillConnect(session.stateRestorationActivity)",
    "    super.scene(scene, willConnectTo: session, options: connectionOptions)",
    "  }",
    delegateEnd
  ].join("\n");
  const declarationEnd = declaration.index + declaration[0].length;
  const importEnd = lastImport.index + lastImport[0].length;
  return `${stripped.slice(0, importEnd)}
${delegateImport}
${sceneUiKitImport}${stripped.slice(importEnd, declarationEnd)}
${block}${stripped.slice(declarationEnd)}`;
}
var communityCall = "expoSvelteConfigCommand + expoSvelteCommunityCommand, expoSvelteAppRoot.asFile, expoSvelteLockFiles";
function applyHeadlessSettings(contents, extra = [], links, fabric = true) {
  const stripped = contents.replace(blockPattern(gradleBegin, gradleEnd), "").replace(/autolinkLibrariesFromCommand\((?:(?:expoSvelte|svelteNative)ConfigCommand \+ )?expoAutolinking\.rnConfigCommand \+ (?:expoSvelte|svelteNative)ExcludeArgs(?:, (?:expoSvelte|svelteNative)AppRoot\.asFile, (?:expoSvelte|svelteNative)LockFiles)?\)/, "autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)").replace(`autolinkLibrariesFromCommand(${communityCall})`, "autolinkLibrariesFromCommand()");
  const anchor = /^extensions\.configure\(com\.facebook\.react\.ReactSettingsExtension\)/m.exec(stripped);
  if (!anchor || !stripped.includes("autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)")) throw new Error("Svelte native could not find the autolinking block in settings.gradle");
  const quoted = (names) => names.map((name) => `"${name}"`).join(", ");
  const fabricExcludes = fabric ? [] : fabricBridgePackages;
  const list = quoted([.../* @__PURE__ */ new Set([...headlessExcludedPackages, ...fabricExcludes, ...extra, ...links?.expoOff ?? []])]);
  const expoModules = links?.expo ?? [];
  const reactNative = links?.reactNative ?? [];
  const fabricFlag = fabric ? "" : ', "--no-fabric"';
  const block = [
    gradleBegin,
    `def expoSvelteExclude = [${list}]`,
    'def expoSvelteExcludeArgs = expoSvelteExclude.collectMany { ["--exclude", it] }',
    "expoAutolinking.exclude = expoSvelteExclude",
    `def expoSvelteCli = new File(providers.exec { workingDir(rootDir); commandLine("node", "--print", "require.resolve('${libraryPackage}/package.json')") }.standardOutput.asText.get().trim()).getParentFile().toPath().resolve("dist/node/cli.js").toString()`,
    ...expoModules.length === 0 ? [] : [
      `// The Expo modules the app turned on (libraries): the directories of their copies in the library are Expo's search paths. "--" first: see applyHeadlessSettings.`,
      `def expoSvelteExpoModules = [${quoted(expoModules)}]`,
      "def expoSvelteLibrary = new File(expoSvelteCli).getParentFile().getParentFile().getParentFile()",
      'expoAutolinking.searchPaths = ["--"] + expoSvelteExpoModules.collect { new File(expoSvelteLibrary, "vendor/" + it).toString() }'
    ],
    `def expoSvelteConfigCommand = ["node", expoSvelteCli, "android-autolinking"${fabricFlag}${reactNative.map((name) => `, "--link", "${name}"`).join("")}]`,
    'def expoSvelteCommunityCommand = (System.getProperty("os.name").toLowerCase().contains("windows") ? ["cmd", "/c"] : []) + ["npx", "@react-native-community/cli", "config"]',
    // React Native keeps the command's output until a lockfile of the app changes: React Native's own list, the CLI, and this file, so that a new version of the
    // library (a workspace or file: dependency changes no lockfile) and a changed `libraries` (the `--link` arguments above) run the command again.
    'def expoSvelteAppRoot = settings.layout.rootDirectory.dir("../")',
    'def expoSvelteLockFiles = expoSvelteAppRoot.files("yarn.lock", "package-lock.json", "package.json", "react-native.config.js", expoSvelteCli, new File(settingsDir, "settings.gradle").toString())',
    gradleEnd,
    ""
  ].join("\n");
  return `${stripped.slice(0, anchor.index)}${block}${stripped.slice(anchor.index)}`.replace("autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)", "autolinkLibrariesFromCommand(expoSvelteConfigCommand + expoAutolinking.rnConfigCommand + expoSvelteExcludeArgs, expoSvelteAppRoot.asFile, expoSvelteLockFiles)").replace("autolinkLibrariesFromCommand()", `autolinkLibrariesFromCommand(${communityCall})`);
}
var podfileBegin = "  # Svelte native: autolinking excludes (generated, do not edit)";
var podfileEnd = "  # Svelte native: end of autolinking excludes";
var podfileCommandBegin = "  # Svelte native: autolinking excludes for React Native's config command (generated, do not edit)";
var podfileCommandEnd = "  # Svelte native: end of config command excludes";
function applyPodfileAutolinkingExclude(contents, names, expoModules = []) {
  const stripped = contents.replace(blockPattern(podfileBegin, podfileEnd), "").replace(blockPattern(podfileCommandBegin, podfileCommandEnd), "").replace(/use_expo_modules!\((?:exclude: (?:expo_svelte|svelte_native)_exclude)?(?:, )?(?:searchPaths: [^\n]*?)?\)(?=[ \t]*$)/m, "use_expo_modules!");
  if (names.length === 0 && expoModules.length === 0) return stripped;
  const useAnchor = /^[ \t]*use_expo_modules!(?!\()[ \t]*$/m.exec(stripped);
  const commandAnchor = /^[ \t]*config = use_native_modules!\(config_command\)[ \t]*$/m.exec(stripped);
  if (!useAnchor || !commandAnchor || useAnchor.index > commandAnchor.index) throw new Error("Svelte native could not find use_expo_modules! and use_native_modules!(config_command) in the Podfile");
  const list = [
    podfileBegin,
    `  expo_svelte_exclude = [${[...new Set(names)].map((name) => `"${name}"`).join(", ")}]`,
    ...expoModules.length === 0 ? [] : [
      `  expo_svelte_expo_modules = [${expoModules.map((name) => `"${name}"`).join(", ")}]`,
      `  expo_svelte_library = File.dirname(\`node --print "require.resolve('${libraryPackage}/package.json')"\`)`
    ],
    podfileEnd
  ].join("\n");
  const command = [
    podfileCommandBegin,
    "  config_command += expo_svelte_exclude.flat_map { |name| ['--exclude', name] } if ENV['EXPO_USE_COMMUNITY_AUTOLINKING'] != '1'",
    podfileCommandEnd
  ].join("\n");
  const useCall = `use_expo_modules!(exclude: expo_svelte_exclude${expoModules.length === 0 ? "" : ", searchPaths: expo_svelte_expo_modules.map { |name| File.join(expo_svelte_library, 'vendor', name) }"})`;
  const useEnd = useAnchor.index + useAnchor[0].length;
  return `${stripped.slice(0, useAnchor.index)}${list}
${stripped.slice(useAnchor.index, useEnd).replace("use_expo_modules!", useCall)}${stripped.slice(useEnd, commandAnchor.index)}${command}
${stripped.slice(commandAnchor.index)}`;
}
var podfileLinkBegin = "  # Svelte native: the packages the library carries are linked from its own directory (generated, do not edit)";
var podfileLinkEnd = "  # Svelte native: end of the library's own packages";
function applyPodfileVendoredLinking(contents, links = [], fabric = true) {
  const stripped = contents.replace(blockPattern(podfileLinkBegin, podfileLinkEnd), "");
  const anchor = /^[ \t]*config = use_native_modules!\(config_command\)[ \t]*$/m.exec(stripped);
  if (!anchor) throw new Error("Svelte native could not find use_native_modules!(config_command) in the Podfile");
  const fabricFlag = fabric ? "" : ", '--no-fabric'";
  const block = [
    podfileLinkBegin,
    `  expo_svelte_cli = File.join(File.dirname(\`node --print "require.resolve('${libraryPackage}/package.json')"\`), 'dist/node/cli.js')`,
    `  config_command = ['node', expo_svelte_cli, 'ios-autolinking'${fabricFlag}${links.map((name) => `, '--link', '${name}'`).join("")}] + config_command`,
    podfileLinkEnd
  ].join("\n");
  return `${stripped.slice(0, anchor.index)}${block}
${stripped.slice(anchor.index)}`;
}
var podfileSodiumBegin = "# Svelte native: libsodium for react-native-quick-crypto (generated, do not edit)";
var podfileSodiumEnd = "# Svelte native: end of libsodium";
function applyPodfileSodium(contents, enabled) {
  const stripped = contents.replace(new RegExp(`(^|\\n)${escapeRegExp(podfileSodiumBegin)}[\\s\\S]*?${escapeRegExp(podfileSodiumEnd)}(?:\\n|$)`), "$1");
  return enabled ? `${[podfileSodiumBegin, "ENV['SODIUM_ENABLED'] = '1'", podfileSodiumEnd].join("\n")}
${stripped}` : stripped;
}
function applyGradleSodium(properties, enabled) {
  const others = properties.filter((item) => !(item.type === "property" && item.key === "sodiumEnabled"));
  return enabled ? [...others, { type: "property", key: "sodiumEnabled", value: "true" }] : others;
}
function headlessPackageSource(applicationId) {
  const dropped = headlessDroppedTurboModules.map((name) => `"${name}"`).join(", ");
  return `package ${applicationId}

import com.facebook.react.BaseReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.ModuleSpec
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.shell.MainReactPackage
import com.facebook.react.uimanager.ViewManager

// Generated by expo-svelte. MainReactPackage without the modules the engine does not use.
// View managers stay on demand through MainReactPackage, so nothing is created at startup.
@OptIn(UnstableReactNativeAPI::class)
class ${headlessPackageName} : BaseReactPackage(), ViewManagerOnDemandReactPackage {
  private val main = MainReactPackage()
  private val dropped = setOf(${dropped})

  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name in dropped) null else main.getModule(name, reactContext)

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    val infos = main.getReactModuleInfoProvider().getReactModuleInfos().filterKeys { it !in dropped }
    return ReactModuleInfoProvider { infos }
  }

  @Suppress("DEPRECATION")
  override fun getViewManagers(reactContext: ReactApplicationContext): List<ModuleSpec> = main.getViewManagers(reactContext)

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> = main.getViewManagerNames(reactContext)

  override fun createViewManager(reactContext: ReactApplicationContext, viewManagerName: String): ViewManager<*, *>? =
    main.createViewManager(reactContext, viewManagerName)
}
`;
}
function onDemandPackageSource(applicationId) {
  return `package ${applicationId}

import com.facebook.react.BaseReactPackage
import com.facebook.react.ReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager

// Generated by expo-svelte. A package whose view managers React Native creates on first use: the host would
// create all of them when it starts. The package's TurboModules are served as before; its managers are built together
// (the package creates them as a set) the first time one of its components is mounted. The names are not announced:
// React Native's JavaScript reads one property of \`UIManager\` per announced name when it starts, and each read creates the
// manager. \`createViewManager\` is asked for any component name a mount needs, announced or not.
@OptIn(UnstableReactNativeAPI::class)
class ${onDemandPackageName}(private val delegate: ReactPackage, private val names: Collection<String>) : BaseReactPackage(), ViewManagerOnDemandReactPackage {
  private var managers: Map<String, ViewManager<*, *>>? = null

  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    (delegate as? BaseReactPackage)?.getModule(name, reactContext)

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
    (delegate as? BaseReactPackage)?.getReactModuleInfoProvider() ?: ReactModuleInfoProvider { emptyMap() }

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> = emptyList()

  @Synchronized
  override fun createViewManager(reactContext: ReactApplicationContext, viewManagerName: String): ViewManager<*, *>? {
    if (viewManagerName !in names) return null
    val created = managers ?: delegate.createViewManagers(reactContext).associateBy { it.name }.also { managers = it }
    return created[viewManagerName]
  }
}

// The same for a package that still builds its native modules with \`createNativeModules\` (react-native-video's \`VideoManager\`,
// which the library's functions call with the view's tag): React Native reads such a package's modules from that method, and a
// \`BaseReactPackage\` would hide them.
@OptIn(UnstableReactNativeAPI::class)
class ${onDemandLegacyPackageName}(private val delegate: ReactPackage, private val names: Collection<String>) : ReactPackage, ViewManagerOnDemandReactPackage {
  private var managers: Map<String, ViewManager<*, *>>? = null

  @Suppress("DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = delegate.createNativeModules(reactContext)

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> = emptyList()

  @Synchronized
  override fun createViewManager(reactContext: ReactApplicationContext, viewManagerName: String): ViewManager<*, *>? {
    if (viewManagerName !in names) return null
    val created = managers ?: delegate.createViewManagers(reactContext).associateBy { it.name }.also { managers = it }
    return created[viewManagerName]
  }
}

/** The wrapper that keeps the kind of package it wraps: modules through \`getModule\` for a \`BaseReactPackage\`, through \`createNativeModules\` for any other. */
fun ${onDemandFactoryName}(delegate: ReactPackage, names: Collection<String>): ReactPackage =
  if (delegate is BaseReactPackage) ${onDemandPackageName}(delegate, names) else ${onDemandLegacyPackageName}(delegate, names)
`;
}
function leaveOutOfAutoPlugins(config, names) {
  if (names.length === 0) return config;
  config._internal ??= {};
  const internal = config._internal;
  internal.pluginHistory ??= {};
  const history = internal.pluginHistory;
  for (const name of names) history[name] ??= { name, version: "left out of autolinking" };
  return config;
}
function assertNoVendoredOriginals(projectRoot) {
  const declared = declaredVendored(projectRoot);
  if (declared.length > 0) throw new Error(collisionMessage(declared, libraryPackage));
}
function onDemandForLibraries(onDemand, enabled) {
  if (onDemand === void 0) return void 0;
  const absent = optionalPackages.filter((vendored) => !enabled.includes(vendored.name)).map((vendored) => /^import ([\w.]+);$/.exec(vendored.android?.packageImportPath ?? "")?.[1]);
  return Object.fromEntries(Object.entries(onDemand).filter(([packageClass]) => !absent.includes(packageClass)));
}
var withLibraries = (config, libraries) => {
  const listedPlugins = (config.plugins ?? []).map((plugin) => String(Array.isArray(plugin) ? plugin[0] : plugin)).filter((name) => vendoredPackage(name) !== void 0);
  const optionalPlugins = listedPlugins.filter((name) => vendoredPackage(name)?.optional !== void 0);
  if (optionalPlugins.length > 0) {
    throw new LibrariesConfigError(`\`plugins\` lists ${optionalPlugins.join(", ")}, which ${libraryPackage} carries and is not installed: its plugin runs from the library's copy, with its options under \`libraries\` (\`["${libraryPackage}", { libraries: { ${optionalPlugins.map((name) => `"${name}": { … }`).join(", ")} } }]\`). Remove it from \`plugins\`.`);
  }
  if (listedPlugins.length > 0) {
    throw new LibrariesConfigError(`\`plugins\` lists ${listedPlugins.join(", ")}, which ${libraryPackage} carries and links itself, and is not installed. Remove it from \`plugins\`.`);
  }
  for (const name of libraries.enabled) {
    const vendored = vendoredPackage(name);
    const plugin = vendored && libraryPlugin(vendored);
    if (plugin) config = plugin(config, libraries.listed.get(name));
  }
  const expoSvelte = config.extra?.[EXTRA_KEY] ?? {};
  return { ...config, extra: { ...config.extra, [EXTRA_KEY]: { ...expoSvelte, libraries: [...libraries.enabled] } } };
};
function validateLocales(locales) {
  if (!Array.isArray(locales)) throw new Error(`Svelte native: locales must be an array of BCP-47 locale tags, not ${JSON.stringify(locales)}`);
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const entry of locales) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`Svelte native: invalid locale ${JSON.stringify(entry)} (expected a BCP-47 tag like "en" or "ar")`);
    }
    try {
      new Intl.Locale(entry);
    } catch {
      throw new Error(`Svelte native: invalid BCP-47 locale tag ${JSON.stringify(entry)}`);
    }
    if (!seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out;
}
function localesConfigXml(locales) {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<locale-config xmlns:android="http://schemas.android.com/apk/res/android">',
    ...locales.map((locale) => `  <locale android:name="${locale}"/>`),
    "</locale-config>",
    ""
  ].join("\n");
}
function applyAndroidAdaptiveConfig(manifest, enabled = true) {
  if (!enabled) return;
  const application = manifest.manifest.application?.[0];
  if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
  if (application.$?.["android:resizeableActivity"] === "false") {
    delete application.$["android:resizeableActivity"];
  }
  const activities = application.activity ?? [];
  const mainActivity = activities.find((item) => /(?:^|\.)MainActivity$/.test(item.$?.["android:name"] ?? "")) ?? activities[0];
  if (!mainActivity) return;
  mainActivity.$ ??= {};
  const parts = (mainActivity.$["android:configChanges"] ?? "").split("|").filter(Boolean);
  for (const flag of ANDROID_ADAPTIVE_CONFIG_CHANGES) {
    if (!parts.includes(flag)) parts.push(flag);
  }
  mainActivity.$["android:configChanges"] = parts.join("|");
  if (mainActivity.$["android:resizeableActivity"] === "false") {
    delete mainActivity.$["android:resizeableActivity"];
  }
}
function applyAndroidDirectionConfig(manifest, locales = []) {
  const application = manifest.manifest.application?.[0];
  if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
  application.$ ??= {};
  if (application.$["android:supportsRtl"] !== "false") application.$["android:supportsRtl"] = "true";
  if (locales.length > 0) {
    application.$["android:localeConfig"] = "@xml/locales_config";
    const activities = application.activity ?? [];
    const mainActivity = activities.find((item) => item.$?.["android:name"] === ".MainActivity") ?? activities[0];
    if (mainActivity) {
      mainActivity.$ ??= {};
      const parts = (mainActivity.$["android:configChanges"] ?? "").split("|").filter(Boolean);
      for (const flag of ["locale", "layoutDirection"]) {
        if (!parts.includes(flag)) parts.push(flag);
      }
      mainActivity.$["android:configChanges"] = parts.join("|");
    }
  }
}
function applyIosDirectionConfig(infoPlist, locales = []) {
  if (infoPlist.CFBundleAllowMixedLocalizations === void 0) infoPlist.CFBundleAllowMixedLocalizations = true;
  if (locales.length > 0) infoPlist.CFBundleLocalizations = [...locales];
}
var withExpoSvelte = (config, options) => {
  if (options?.sodiumEnabled !== void 0 && typeof options.sodiumEnabled !== "boolean") throw new Error(`Svelte native: sodiumEnabled must be true or false, not ${JSON.stringify(options.sodiumEnabled)}`);
  if (options?.androidAdaptiveConfigChanges !== void 0 && typeof options.androidAdaptiveConfigChanges !== "boolean") throw new Error(`Svelte native: androidAdaptiveConfigChanges must be true or false, not ${JSON.stringify(options.androidAdaptiveConfigChanges)}`);
  if (options?.fabric !== void 0 && typeof options.fabric !== "boolean") throw new Error(`Svelte native: fabric must be true or false, not ${JSON.stringify(options.fabric)}`);
  if (options?.direct !== void 0 && typeof options.direct !== "boolean") throw new Error(`Svelte native: direct must be true or false, not ${JSON.stringify(options.direct)}`);
  const sodium = options?.sodiumEnabled === true;
  const fabric = options?.fabric !== false;
  const direct = options?.direct ?? !fabric;
  const adaptiveConfigChanges = options?.androidAdaptiveConfigChanges !== false;
  const locales = options?.locales !== void 0 ? validateLocales(options.locales) : [];
  const libraries = checkLibraries(options?.libraries);
  const links = libraryLinks(libraries.enabled);
  config = leaveOutOfAutoPlugins(config, options?.autolinkingExclude ?? []);
  config = withLibraries(config, libraries);
  config = withCapabilities(config, options?.capabilities, { excluded: options?.autolinkingExclude });
  if (options?.remote) config = withRemoteHost(config, options.remote);
  for (const platform of ["android", "ios"]) {
    config = (0, import_config_plugins3.withDangerousMod)(config, [platform, async (config2) => {
      assertNoVendoredOriginals(config2.modRequest.projectRoot);
      await syncNative(config2.modRequest.projectRoot, { variant: options?.variant });
      return config2;
    }]);
  }
  config = (0, import_config_plugins3.withDangerousMod)(config, ["android", async (config2) => {
    const applicationId = config2.android?.package;
    if (!applicationId) throw new Error("Svelte native needs android.package in the Expo config");
    const directory = (0, import_node_path7.join)(config2.modRequest.platformProjectRoot, "app/src/main/java", ...applicationId.split("."));
    const file = (0, import_node_path7.join)(directory, `${headlessPackageName}.kt`);
    await (0, import_promises2.mkdir)(directory, { recursive: true });
    await (0, import_promises2.writeFile)(file, headlessPackageSource(applicationId));
    await (0, import_promises2.writeFile)((0, import_node_path7.join)(directory, `${onDemandPackageName}.kt`), onDemandPackageSource(applicationId));
    return config2;
  }]);
  config = (0, import_config_plugins3.withAndroidManifest)(config, (config2) => {
    const manifest = config2.modResults.manifest;
    const application = manifest.application?.[0];
    if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
    const emoji = "androidx.emoji2.text.EmojiCompatInitializer";
    const providers = application.provider ?? [];
    const startup = providers.find((provider) => provider.$["android:name"] === "androidx.startup.InitializationProvider");
    manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
    const entry = { $: { "android:name": emoji, "tools:node": "remove" } };
    if (startup) startup["meta-data"] = [...(startup["meta-data"] ?? []).filter((item) => item.$["android:name"] !== emoji), entry];
    else providers.push({ $: { "android:name": "androidx.startup.InitializationProvider", "android:authorities": `${config2.android?.package}.androidx-startup`, "android:exported": "false", "tools:node": "merge" }, "meta-data": [entry] });
    application.provider = providers;
    const appMeta = application["meta-data"];
    const directMetaName = "expo.modules.svelteengine.direct";
    const filteredMeta = (appMeta ?? []).filter((item) => item.$["android:name"] !== directMetaName);
    if (direct) {
      filteredMeta.push({ $: { "android:name": directMetaName, "android:value": "true" } });
    }
    if (filteredMeta.length > 0 || appMeta !== void 0) {
      application["meta-data"] = filteredMeta;
    }
    applyAndroidAdaptiveConfig(config2.modResults, adaptiveConfigChanges);
    applyAndroidDirectionConfig(config2.modResults, locales);
    applyUserInterfaceStyle(application, hasSystemUi(config2.modRequest.projectRoot) ? null : userInterfaceStyleOf(config2));
    return config2;
  });
  config = (0, import_config_plugins3.withInfoPlist)(config, (config2) => {
    applyIosDirectionConfig(config2.modResults, locales);
    if (options?.direct === false) {
      config2.modResults.ExpoSvelteDirectEngine = false;
    } else {
      delete config2.modResults.ExpoSvelteDirectEngine;
    }
    return config2;
  });
  if (locales.length > 0) {
    config = (0, import_config_plugins3.withDangerousMod)(config, ["android", async (config2) => {
      const xmlDir = (0, import_node_path7.join)(config2.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      await (0, import_promises2.mkdir)(xmlDir, { recursive: true });
      await (0, import_promises2.writeFile)((0, import_node_path7.join)(xmlDir, "locales_config.xml"), localesConfigXml(locales));
      return config2;
    }]);
  }
  config = (0, import_config_plugins3.withSettingsGradle)(config, (config2) => {
    config2.modResults.contents = applyHeadlessSettings(config2.modResults.contents, options?.autolinkingExclude, links, fabric);
    return config2;
  });
  config = (0, import_config_plugins3.withPodfile)(config, (config2) => {
    const iosExcludes = [...options?.autolinkingExclude ?? [], ...links.expoOff, ...fabric ? [] : fabricBridgePackages];
    config2.modResults.contents = applyPodfileSodium(applyPodfileVendoredLinking(applyPodfileAutolinkingExclude(config2.modResults.contents, iosExcludes, links.expo), links.reactNative, fabric), sodium);
    return config2;
  });
  config = (0, import_config_plugins3.withGradleProperties)(config, (config2) => {
    config2.modResults = applyGradleSodium(config2.modResults, sodium);
    return config2;
  });
  if (options?.androidProfileable) {
    config = (0, import_config_plugins3.withAndroidManifest)(config, (config2) => {
      const application = config2.modResults.manifest.application?.[0];
      if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
      application.profileable = [{ $: { "android:shell": "true" } }];
      return config2;
    });
  }
  config = (0, import_config_plugins3.withDangerousMod)(config, ["android", async (config2) => {
    const dir = (0, import_node_path7.join)(config2.modRequest.platformProjectRoot, "app", "src", "main");
    await (0, import_promises2.mkdir)(dir, { recursive: true });
    await (0, import_promises2.writeFile)((0, import_node_path7.join)(dir, "baseline-prof.txt"), baselineProfile());
    return config2;
  }]);
  config = (0, import_config_plugins3.withMainActivity)(config, (config2) => {
    if (config2.modResults.language !== "kt") throw new Error("Svelte native requires Expo's Kotlin MainActivity");
    config2.modResults.contents = applyMainActivity(config2.modResults.contents);
    return config2;
  });
  config = (0, import_config_plugins3.withAppDelegate)(config, (config2) => {
    if (config2.modResults.language !== "swift") throw new Error("Svelte native requires Expo's Swift AppDelegate");
    config2.modResults.contents = applyAppDelegate(config2.modResults.contents);
    return config2;
  });
  config = (0, import_config_plugins3.withDangerousMod)(config, ["ios", async (config2) => {
    const root = config2.modRequest.platformProjectRoot;
    const folders = (await (0, import_promises2.readdir)(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    for (const folder of folders) {
      const file = (0, import_node_path7.join)(root, folder, "SceneDelegate.swift");
      const contents = await (0, import_promises2.readFile)(file, "utf8").catch(() => void 0);
      if (contents !== void 0) await (0, import_promises2.writeFile)(file, applySceneDelegate(contents));
    }
    return config2;
  }]);
  config = (0, import_config_plugins3.withMainApplication)(config, (config2) => {
    if (config2.modResults.language !== "kt") throw new Error("Svelte native requires Expo's Kotlin MainApplication");
    config2.modResults.contents = applyHeadlessApplication(applyFeatureFlags(config2.modResults.contents, androidFeatureFlagsFor(options)), onDemandForLibraries(options?.androidOnDemandViewManagers, links.enabled));
    return config2;
  });
  config = (0, import_config_plugins3.withDangerousMod)(config, ["ios", async (config2) => {
    const xcodeEnvPath = (0, import_node_path7.join)(config2.modRequest.platformProjectRoot, ".xcode.env.local");
    const existing = await (0, import_promises2.readFile)(xcodeEnvPath, "utf8").catch(() => void 0);
    const updated = applyXcodeViteEnv(existing ?? "", true);
    if (updated !== (existing ?? "")) {
      await (0, import_promises2.writeFile)(xcodeEnvPath, updated);
    }
    return config2;
  }]);
  return (0, import_config_plugins3.withAppBuildGradle)(config, (config2) => {
    if (config2.modResults.language !== "groovy") throw new Error("Svelte native requires Expo's Groovy Android template");
    config2.modResults.contents = applyGradleCmakeFlags(applyGradleViteBundler(config2.modResults.contents, true));
    if (!config2.modResults.contents.includes(bundleMarker)) {
      config2.modResults.contents += `
${bundleMarker}
tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {
    outputs.upToDateWhen { false }
}
`;
    }
    return config2;
  });
};
function findMatchingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      if (nl < 0) return -1;
      i = nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
function applyGradleViteBundler(contents, enableVite) {
  const stripped = contents.replace(blockPattern(gradleViteBegin, gradleViteEnd), "");
  if (!enableVite) return stripped;
  const anchor = /^[ \t]*react\s*\{[ \t]*$/m.exec(stripped);
  if (!anchor) return stripped;
  const openBrace = stripped.indexOf("{", anchor.index);
  const closeBrace = findMatchingBrace(stripped, openBrace);
  const block = [
    gradleViteBegin,
    `    cliFile = new File(new File(["node", "--print", "require.resolve('${libraryPackage}/package.json')"].execute(null, rootDir).text.trim()).getParentFile(), "dist/node/cli.js")`,
    `    bundleCommand = "bundle"`,
    gradleViteEnd
  ].join("\n");
  if (closeBrace < 0) {
    const at = anchor.index + anchor[0].length;
    return `${stripped.slice(0, at)}
${block}${stripped.slice(at)}`;
  }
  const beforeClose = stripped.slice(0, closeBrace);
  const sep3 = beforeClose.endsWith("\n") ? "" : "\n";
  return `${beforeClose}${sep3}${block}
${stripped.slice(closeBrace)}`;
}
function applyXcodeViteEnv(contents, enableVite) {
  const stripped = contents.replace(new RegExp(`${escapeRegExp(xcodeViteBegin)}[\\s\\S]*?${escapeRegExp(xcodeViteEnd)}\\n?`), "");
  if (!enableVite) return stripped;
  const block = [
    xcodeViteBegin,
    `export CLI_PATH="$("$NODE_BINARY" --print "require('path').join(require('path').dirname(require.resolve('${libraryPackage}/package.json')), 'dist/node/cli.js')")"`,
    `export BUNDLE_COMMAND="bundle"`,
    xcodeViteEnd,
    ""
  ].join("\n");
  const prefix = stripped.length > 0 && !stripped.endsWith("\n") ? `${stripped}
` : stripped;
  return `${prefix}${block}`;
}
function applyGradleCmakeFlags(contents) {
  const begin = "        // Svelte native: CMake flags (generated, do not edit)";
  const end = "        // Svelte native: end of CMake flags";
  const stripped = contents.replace(blockPattern(begin, end), "");
  const anchor = /^[ \t]*defaultConfig\s*\{[ \t]*$/m.exec(stripped);
  if (!anchor) return stripped;
  const openBrace = stripped.indexOf("{", anchor.index);
  const closeBrace = findMatchingBrace(stripped, openBrace);
  if (closeBrace < 0) return stripped;
  const block = [
    begin,
    "        externalNativeBuild {",
    "            cmake {",
    '                cppFlags "-Wno-deprecated-declarations"',
    "            }",
    "        }",
    end
  ].join("\n");
  const beforeClose = stripped.slice(0, closeBrace);
  const sep3 = beforeClose.endsWith("\n") ? "" : "\n";
  return `${beforeClose}${sep3}${block}
${stripped.slice(closeBrace)}`;
}
var expo_default = withExpoSvelte;
function baselineProfile() {
  return [
    "HSPLexpo/modules/svelteengine/**->**(**)**",
    "HSPLexpo/modules/svelteupdates/**->**(**)**",
    "Lexpo/modules/svelteengine/**;",
    "Lexpo/modules/svelteupdates/**;",
    ""
  ].join("\n");
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ANDROID_ADAPTIVE_CONFIG_CHANGES,
  androidFeatureFlagsFor,
  applyAndroidAdaptiveConfig,
  applyAndroidDirectionConfig,
  applyAppDelegate,
  applyFeatureFlags,
  applyGradleCmakeFlags,
  applyGradleSodium,
  applyGradleViteBundler,
  applyHeadlessApplication,
  applyHeadlessSettings,
  applyIosDirectionConfig,
  applyMainActivity,
  applyPodfileAutolinkingExclude,
  applyPodfileSodium,
  applyPodfileVendoredLinking,
  applySceneDelegate,
  applyXcodeViteEnv,
  assertNoVendoredOriginals,
  baselineProfile,
  defaultAndroidFeatureFlags,
  headlessDroppedTurboModules,
  headlessExcludedPackages,
  headlessPackageSource,
  leaveOutOfAutoPlugins,
  localesConfigXml,
  onDemandForLibraries,
  onDemandPackageSource,
  validateLocales,
  withLibraries
});

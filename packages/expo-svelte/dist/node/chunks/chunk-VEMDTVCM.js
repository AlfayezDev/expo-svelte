import {
  packageRoot
} from "./chunk-VV3FTVYI.js";

// src/variant.ts
var DEFAULT_VARIANT = "app";
var variantName = (env = process.env) => env.APP_VARIANT || DEFAULT_VARIANT;
var labIncludedFor = (variant) => variant !== "production";
var routesTableFile = (variant) => `routes.${variant.replace(/[^A-Za-z0-9_-]/g, "_")}.ts`;
var classesTableFile = (variant) => `classes.${variant.replace(/[^A-Za-z0-9_-]/g, "_")}.ts`;

// src/watch-tree.ts
import { readdirSync, statSync, watch } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
function watchTree(root, onChange, options = {}) {
  const base = resolve(root);
  const debounceMs = options.debounceMs ?? 50;
  const skip = options.skip ?? ((name) => name === "node_modules" || name.startsWith("."));
  const watchers = /* @__PURE__ */ new Map();
  let waiting = null;
  let timer;
  let closed = false;
  const changed = () => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
    timer.unref?.();
  };
  const add = (directory) => {
    if (closed || watchers.has(directory)) return;
    let watcher;
    try {
      watcher = watch(directory, (_event, name) => {
        if (name) seen(join(directory, name.toString()), name.toString());
        changed();
      });
    } catch (error) {
      refused(directory, error);
      return;
    }
    watcher.unref();
    watcher.on("error", (error) => {
      refused(directory, error);
      dropTree(directory);
    });
    watchers.set(directory, watcher);
  };
  const seen = (path, name) => {
    if (watchers.has(path)) dropTree(path);
    if (!skip(name) && isDirectory(path)) addTree(path);
  };
  const addTree = (directory) => {
    add(directory);
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) if (entry.isDirectory() && !skip(entry.name)) addTree(join(directory, entry.name));
  };
  const dropTree = (directory) => {
    for (const [path, watcher] of watchers) {
      if (path === directory || path.startsWith(directory + sep)) {
        watcher.close();
        watchers.delete(path);
      }
    }
  };
  const waitForRoot = () => {
    let above = dirname(base);
    while (!isDirectory(above) && dirname(above) !== above) above = dirname(above);
    try {
      waiting = watch(above, () => {
        if (!isDirectory(base)) return;
        waiting?.close();
        waiting = null;
        addTree(base);
        changed();
      });
      waiting.unref();
    } catch (error) {
      refused(above, error);
    }
  };
  if (isDirectory(base)) addTree(base);
  else waitForRoot();
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      waiting?.close();
      waiting = null;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    }
  };
}
var warned = false;
function refused(directory, error) {
  const code = error.code;
  if (code === "ENOENT" || code === "ENOTDIR" || warned) return;
  warned = true;
  const hint = code === "ENOSPC" ? " The system's limit on watches is reached: raise fs.inotify.max_user_watches (sysctl)." : "";
  console.warn(`expo-svelte: cannot watch ${directory} (${code ?? String(error)}); changes below it are not picked up until Metro restarts.${hint}`);
}
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// src/build.ts
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync as readdirSync2, rmSync, watch as watch2, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve as resolve2, sep as sep2 } from "node:path";

// src/route-tree.ts
var PAGE = "+mobile.svelte";
var LAYOUT = "+layout.mobile.svelte";
var isGroup = (segment) => segment.startsWith("(");
var pathOf = (directory) => `/${directory.filter((segment) => !isGroup(segment)).join("/")}`;
var staticSegments = (path) => path.split("/").filter((part) => part !== "" && !part.startsWith("[")).length;
function buildTree(files) {
  const pages = /* @__PURE__ */ new Map();
  const layouts = /* @__PURE__ */ new Map();
  files.forEach((file, index) => {
    const directory = file.path.split("/");
    const name = directory.pop();
    const source = { path: file.path, directory, key: directory.join("/"), index, exports: file.exports };
    if (name === PAGE) pages.set(source.key, source);
    else if (name === LAYOUT) layouts.set(source.key, source);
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
      const relative2 = source.directory.slice(tabs.directory.length);
      let groups = 0;
      while (groups < relative2.length && isGroup(relative2[groups])) groups++;
      if (groups === relative2.length) {
        const isPage = pages.get(source.key) === source;
        if (isPage || navigators.has(source.key)) throw new Error(`${source.path}: a ${isPage ? "page" : "navigator layout"} directly under a tabs layout has no pane to show in; move it into a pane directory`);
        continue;
      }
      const key = relative2[groups];
      const directory = tabs.directory.concat(relative2.slice(0, groups + 1));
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

// src/build.ts
var require2 = createRequire(import.meta.url);
var posix = (path) => path.split(sep2).join("/");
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
function routeFilesSync(routesRoot, { lab = labIncluded() } = {}) {
  const paths = [];
  function walk(directory) {
    for (const item of readdirSync2(directory, { withFileTypes: true })) {
      const path = resolve2(directory, item.name);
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
    if (name !== "+mobile.svelte" && name !== "+layout.mobile.svelte") continue;
    const ast = parse(readFileSync(resolve2(routesRoot, path), "utf8"), { modern: true, filename: path });
    if (exportedInInstance(ast, "lab")) throw new Error(`${path}: export \`lab\` is ignored in the instance script; move \`lab\` to \`<script module>\`, which the route table reads at build time`);
    const labOnly = exportedLiteral(ast, path, "lab", [true]) === true;
    if (labOnly && path === name && name === "+layout.mobile.svelte") throw new Error(`${path}: the root layout is the app shell and cannot be lab-only`);
    const marked = labOnly && !lab;
    if (name === "+mobile.svelte") {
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
function treeModule(tree, routesRoot, output, variant, lab) {
  const json = (value) => JSON.stringify(value);
  const code = (file) => `require(${json(posix(relative(output, resolve2(routesRoot, file))))}).default`;
  const loader = (file, layouts = []) => `async () => ({ component: ${code(file)}, layouts: [${layouts.map(code).join(", ")}] })`;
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
  return `// Generated by expo-svelte sync for the ${variant} app${lab ? "" : " (the development lab's routes are left out)"}.
import type { StackNode } from 'expo-svelte/router';

export const variant = ${json(variant)};
export const lab = ${lab};
export const tree: StackNode = ${nodeOf(tree, "").trimStart()};
`;
}
var FORMER_NAMES = ["@alfayez/svelte-native"];
function staleEntry(source) {
  if (!/^import ['"]\.\/hooks['"];$/m.test(source)) return true;
  const manifest = JSON.parse(readFileSync(resolve2(packageRoot, "package.json"), "utf8"));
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
    const path = resolve2(root, `src/hooks.mobile${extension}`);
    if (existsSync(path)) return path;
  }
  return void 0;
}
function hooksModule(root) {
  const file = hooksFile(root);
  if (file === void 0) return "// Generated by expo-svelte sync: the app has no src/hooks.mobile.ts.\nimport { registerHooks } from 'expo-svelte/app';\n\nregisterHooks({});\n";
  const specifier = posix(relative(resolve2(root, ".expo-svelte"), file)).replace(/\.[jt]s$/, "");
  return `// Generated by expo-svelte sync: the app's hooks (${posix(relative(root, file))}), registered before its layout and routes load.
import { registerHooks } from 'expo-svelte/app';
import * as hooks from ${JSON.stringify(specifier)};

registerHooks(hooks);
`;
}
function writeGenerated(output, file, content) {
  const destination = resolve2(output, file);
  let current = "";
  try {
    current = readFileSync(destination, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current !== content) writeFileSync(destination, content);
}
function syncRoutes(root, options = {}) {
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const routesRoot = resolve2(root, "src/routes");
  const output = resolve2(root, ".expo-svelte");
  mkdirSync(output, { recursive: true });
  const manifest = treeModule(buildTree(routeFilesSync(routesRoot, { lab })), routesRoot, output, variant, lab);
  const customRoot = process.env.EXPO_SVELTE_ROOT;
  const prelude = "import { createFabricApp, remountSurfaces } from 'expo-svelte/app';\nimport './hooks';\n";
  const hot = "declare const module: { hot?: { accept(callback?: () => void): void } };\nif (__DEV__) module.hot?.accept(() => remountSurfaces());\n";
  const entry = customRoot ? `${prelude}import App from ${JSON.stringify(posix(relative(output, resolve2(root, customRoot))))};
createFabricApp(App, {});
${hot}` : `${prelude}import App from '../src/routes/+layout.mobile.svelte';
import { tree } from './routes';
createFabricApp(App, { tree });
${hot}`;
  const files = [[routesTableFile(variant), manifest], ["hooks.ts", hooksModule(root)]];
  const entryPath = resolve2(output, "entry.ts");
  if (options.entry !== "keep" || customRoot !== void 0 || !existsSync(entryPath) || staleEntry(readFileSync(entryPath, "utf8"))) files.push(["entry.ts", entry]);
  for (const [file, content] of files) writeGenerated(output, file, content);
  rmSync(resolve2(output, "routes.ts"), { force: true });
}
async function syncNative(root, options = {}) {
  syncRoutes(root, options);
}
function unrefTimer(timer) {
  timer.unref?.();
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
  const { buildNativeBundle } = await import("./hermes-LQTOFQZQ.js");
  const result = await buildNativeBundle({
    root,
    platform,
    dev: false,
    variant: options.variant,
    lab: options.lab,
    runes: options.runes,
    async: options.async,
    css: options.css,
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
  buildTree,
  variantName,
  labIncludedFor,
  classesTableFile,
  watchTree,
  routeFilesSync,
  hooksFile,
  syncNative,
  unrefTimer,
  runExpo,
  exportNative
};

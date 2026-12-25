import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve, sep } from "node:path";
import type { AST, parse as parseSvelte } from "svelte/compiler";
import { packageRoot } from "./package-root.ts";
import { buildTree, isMobileLayoutFile, isMobilePageFile, type PageRoute, type RouteFile, type RouteNode, type StackNode } from "./route-tree.ts";
import { formatSvelteError } from "./svelte-error.ts";
import { labIncludedFor, routesTableFile, variantName } from "./variant.ts";

const require = createRequire(import.meta.url);
const posix = (path: string) => path.split(sep).join("/");

/**
 * What a route module's script exports as a literal. The route table carries `presentation` (a page) and `navigator` (a layout)
 * so a screen's container and a layout's role are known before any module loads, which makes both a literal read here. `lab` (a route
 * only the development lab has) is read the same way, so the product's discovery can leave the route out without loading it.
 */
function exportedLiteral<Value extends string | boolean>(ast: AST.Root, file: string, name: string, values: readonly Value[]): Value | undefined {
  for (const statement of ast.module?.content.body ?? []) {
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declarations = statement.declaration?.type === "VariableDeclaration" ? statement.declaration.declarations : [];
    const declared = declarations.find((declaration) => declaration.id.type === "Identifier" && declaration.id.name === name);
    const init = declared?.init;
    const literal = init?.type === "Literal" ? values.find((value) => value === init.value) : undefined;
    if (literal !== undefined) return literal;
    const aliased = statement.specifiers.some((specifier) => specifier.exported.type === "Identifier" && specifier.exported.name === name);
    if (declared || aliased) throw new Error(`${file}: export \`${name}\` as one of the literals ${values.map((value) => JSON.stringify(value)).join(", ")}; the route table reads it at build time`);
  }
  return undefined;
}

/** Whether the instance script (`<script>`, not `<script module>`) exports `name`: the table does not read it there, so it would be ignored. */
function exportedInInstance(ast: AST.Root, name: string): boolean {
  return (ast.instance?.content.body ?? []).some((statement) => {
    if (statement.type !== "ExportNamedDeclaration") return false;
    const declarations = statement.declaration?.type === "VariableDeclaration" ? statement.declaration.declarations : [];
    return declarations.some((declaration) => declaration.id.type === "Identifier" && declaration.id.name === name)
      || statement.specifiers.some((specifier) => specifier.exported.type === "Identifier" && specifier.exported.name === name);
  });
}
const PRESENTATIONS = ["push", "modal", "transparentModal", "sheet", "formSheet"] as const;
const NAVIGATORS = ["stack", "tabs"] as const;

/**
 * Whether the app carries its development lab: every variant but the product (`APP_VARIANT=production`, shared by `app.config.ts`,
 * `vite.config.ts` and `eas.json`). The lab is the routes under a `__dev` directory and any route whose module script exports
 * `lab = true`; the product's route tree, route table and module graph never name them.
 */
export const labIncluded = (env: NodeJS.ProcessEnv = process.env): boolean => labIncludedFor(variantName(env));
const LAB_DIRECTORY = "__dev";

export type RouteFilesOptions = {
  /** Whether the lab's routes are discovered; `labIncluded()` by default. */
  lab?: boolean;
};

/** Finds the root mobile layout filename under `routesRoot` (`+layout.mobile.svelte` or `layout.mobile.svelte`), failing loud if both exist. */
export function findRootLayoutFile(routesRoot: string): string {
  const hasPlus = existsSync(resolve(routesRoot, "+layout.mobile.svelte"));
  const hasBare = existsSync(resolve(routesRoot, "layout.mobile.svelte"));
  if (hasPlus && hasBare) {
    throw new Error("src/routes has both +layout.mobile.svelte and layout.mobile.svelte; keep only one root mobile layout file");
  }
  return hasBare ? "layout.mobile.svelte" : "+layout.mobile.svelte";
}

/**
 * The route files under `src/routes` (`+mobile.svelte`/`mobile.svelte` pages and `+layout.mobile.svelte`/`layout.mobile.svelte` layouts)
 * with the literals they export, in a stable order. Without the lab, a file in a `__dev` directory is not read at all, a page that
 * exports `lab = true` is left out, and a layout that does takes its whole directory with it.
 */
export function routeFilesSync(routesRoot: string, { lab = labIncluded() }: RouteFilesOptions = {}): RouteFile[] {
  const paths: string[] = [];
  function walk(directory: string) {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, item.name);
      if (item.isDirectory()) {
        if (lab || item.name !== LAB_DIRECTORY) walk(path);
      } else paths.push(posix(relative(routesRoot, path)));
    }
  }
  walk(routesRoot);
  // The compiler is large; every Expo command that reads the app's config loads this module, so it is loaded only here.
  const { parse } = require("svelte/compiler") as { parse: typeof parseSvelte };
  const files: RouteFile[] = [];
  const labDirectories: string[] = [];
  for (const path of paths.sort((a, b) => a.localeCompare(b))) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const isPage = isMobilePageFile(name);
    const isLayout = isMobileLayoutFile(name);
    if (!isPage && !isLayout) continue;
    const file = resolve(routesRoot, path);
    const source = readFileSync(file, "utf8");
    let ast: AST.Root;
    try { ast = parse(source, { modern: true, filename: path }); }
    catch (error) { throw formatSvelteError(error, file, source); }
    // Read in every variant, so a marker the product's sync could not read fails the lab builds' as well.
    if (exportedInInstance(ast, "lab")) throw new Error(`${path}: export \`lab\` is ignored in the instance script; move \`lab\` to \`<script module>\`, which the route table reads at build time`);
    const labOnly = exportedLiteral(ast, path, "lab", [true] as const) === true;
    if (labOnly && path === name && isLayout) throw new Error(`${path}: the root layout is the app shell and cannot be lab-only`);
    const marked = labOnly && !lab;
    if (isPage) {
      if (marked) continue;
      const presentation = exportedLiteral(ast, path, "presentation", PRESENTATIONS);
      files.push({ path, exports: presentation ? { presentation } : {} });
    } else {
      if (marked) { labDirectories.push(path.slice(0, path.length - name.length)); continue; }
      const navigator = exportedLiteral(ast, path, "navigator", NAVIGATORS);
      files.push({ path, exports: navigator ? { navigator } : {} });
    }
  }
  return labDirectories.length === 0 ? files : files.filter((file) => !labDirectories.some((directory) => file.path.startsWith(directory)));
}

/** `routeFilesSync` for the callers that wait (the tests and the generator's older callers). */
export const routeFiles = async (routesRoot: string, options: RouteFilesOptions = {}): Promise<RouteFile[]> => routeFilesSync(routesRoot, options);

/** Serializes a `StackNode` route tree into a TypeScript/JS object expression using `resolveCode` for each route/layout file. */
export function serializeRouteTree(tree: StackNode, resolveCode: (file: string) => string): string {
  const json = (value: unknown) => JSON.stringify(value);
  const loader = (file: string, layouts: readonly string[] = []) => `async () => ({ component: ${resolveCode(file)}, layouts: [${layouts.map(resolveCode).join(", ")}] })`;
  const routeOf = (route: PageRoute | RouteNode, indent: string): string => {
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
  const nodeOf = (node: RouteNode, indent: string): string => {
    const inner = `${indent}  `;
    const lines = [`kind: ${json(node.kind)}, id: ${json(node.id)}, path: ${json(node.path)},`];
    if (node.layoutFile !== undefined) {
      lines.push(`layoutFile: ${json(node.layoutFile)},${node.layouts ? ` layouts: ${json(node.layouts)},` : ""}`);
      lines.push(`layout: ${loader(node.layoutFile, node.layouts)},`);
    }
    if (node.kind === "stack") {
      if (node.shellFile !== undefined) lines.push(`shellFile: ${json(node.shellFile)},`);
      lines.push(`routes: [\n${node.routes.map((route) => `${routeOf(route, `${inner}  `)},`).join("\n")}\n${inner}],`);
    } else {
      lines.push(`panes: [\n${node.panes.map((pane) => `${inner}  { key: ${json(pane.key)}, stack: ${nodeOf(pane.stack, `${inner}  `).trimStart()} },`).join("\n")}\n${inner}],`);
    }
    return `${indent}{\n${lines.map((line) => `${inner}${line}`).join("\n")}\n${indent}}`;
  };
  return nodeOf(tree, "").trimStart();
}

/**
 * The tree as the module `.expo-svelte/routes.<variant>.ts`: `buildTree`'s data with a loader per page and per navigator layout, and
 * the `variant` and `lab` the table was made for, which the app reads as the one source of what its bundle carries.
 */
function treeModule(tree: StackNode, routesRoot: string, output: string, variant: string, lab: boolean): string {
  const code = (file: string) => `require(${JSON.stringify(posix(relative(output, resolve(routesRoot, file))))}).default`;
  // Each route is a loader whose `require`s run when it is called, so a screen's modules evaluate when first needed, not at boot,
  // while keeping the page in the entry's module graph so hot updates propagate to the entry's accept handler.
  return `// Generated by expo-svelte sync for the ${variant} app${lab ? "" : " (the development lab's routes are left out)"}.\nimport type { StackNode } from 'expo-svelte/router';\n\nexport const variant = ${JSON.stringify(variant)};\nexport const lab = ${lab};\nexport const tree: StackNode = ${serializeRouteTree(tree, code)};\n`;
}

/** What the package was called before: `@alfayez/svelte-native` up to 0.4.0-rc.9. An entry that imports it is from before a rename. */
const FORMER_NAMES: readonly string[] = ["@alfayez/svelte-native"];

/**
 * Whether an entry (`.expo-svelte/entry.ts`) was written by a release whose imports the package no longer has: a string that names the package and a subpath its `exports` map does not (0.4.0-rc.7
 * removed `/init`, `/polyfills` and `/fabric`, which every entry before it imported, and `/animation`, `/gestures`, `/svg`, `/native-modules` and `/expo`), or its name before the rename. Such an
 * entry would stop Metro with a resolution error, so a Metro that keeps the entry writes it again. So is an entry that does not import `./hooks` (one from before 0.4.0-rc.8): it would leave
 * `src/hooks.mobile.ts` unloaded.
 */
export function staleEntry(source: string): boolean {
  // An entry from before 0.4.0-rc.8 does not load the app's hooks (`./hooks`, see `hooksModule`).
  if (!/^import ['"]\.\/hooks['"];$/m.test(source)) return true;
  const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8")) as { name: string; exports: Record<string, unknown> };
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const patterns = Object.keys(manifest.exports);
  const exported = (key: string) => patterns.some((pattern) => (pattern.includes("*") ? new RegExp(`^${pattern.split("*").map(literal).join(".*")}$`).test(key) : pattern === key));
  for (const [, , name, subpath] of source.matchAll(new RegExp(`(['"])(${[manifest.name, ...FORMER_NAMES].map(literal).join("|")})((?:/[^'"]*)?)\\1`, "g"))) {
    if (FORMER_NAMES.includes(name as string) || !exported(subpath ? `.${subpath}` : ".")) return true;
  }
  return false;
}

/** The app's hooks file, `src/hooks.mobile.ts` or `.js` (the counterpart of SvelteKit's `src/hooks.client.ts`), if it has one. */
export function hooksFile(root: string): string | undefined {
  for (const extension of [".ts", ".js"]) {
    const path = resolve(root, `src/hooks.mobile${extension}`);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/**
 * `.expo-svelte/hooks.ts`, which the entry imports after the boot modules and before the app's layout and routes: it registers the exports of
 * `src/hooks.mobile.ts` (`registerHooks`, `app-hooks.ts`), or registers none for an app without the file. The entry imports it whether or not the file
 * exists, so adding or removing the file changes this module alone (Metro serves the new one as a hot update) and never the entry.
 */
function hooksModule(root: string): string {
  const file = hooksFile(root);
  // No file is an empty registration, so a development app that loses the file drops what it registered.
  if (file === undefined) return "// Generated by expo-svelte sync: the app has no src/hooks.mobile.ts.\nimport { registerHooks } from 'expo-svelte/app';\n\nregisterHooks({});\n";
  const specifier = posix(relative(resolve(root, ".expo-svelte"), file)).replace(/\.[jt]s$/, "");
  return `// Generated by expo-svelte sync: the app's hooks (${posix(relative(root, file))}), registered before its layout and routes load.\nimport { registerHooks } from 'expo-svelte/app';\nimport * as hooks from ${JSON.stringify(specifier)};\n\nregisterHooks(hooks);\n`;
}

/** Writes `file` under `.expo-svelte` when its content differs (an unchanged file keeps its time, so Metro does not see a change). */
function writeGenerated(output: string, file: string, content: string): void {
  const destination = resolve(output, file);
  let current = "";
  try { current = readFileSync(destination, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (current !== content) writeFileSync(destination, content);
}

/** Writes `.expo-svelte/hooks.ts` for the hooks file the app has now. */
export function syncHooks(root: string): void {
  const output = resolve(root, ".expo-svelte");
  mkdirSync(output, { recursive: true });
  writeGenerated(output, "hooks.ts", hooksModule(root));
}

const NATIVE_VARIANT_RE = /^(.*)\.(native|ios|android)(\.svelte\.[cm]?[jt]s|\.[cm]?[jt]sx?|\.svelte)$/;
const WEB_COUNTERPART_EXTS = [".svelte.ts", ".svelte.js", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".svelte"] as const;
const TSCONFIG_SKIP_DIRS = new Set(["node_modules", ".expo-svelte", ".svelte-kit", ".expo", "build", "dist", "android", "ios"]);

/**
 * Generates `.expo-svelte/tsconfig.json`: sets `moduleSuffixes: [".native", ""]` and excludes server-only
 * files, `*.web.*` files, and every web counterpart (`foo.ts`, `foo.svelte.ts`, `foo.svelte`) shadowed by a `foo.native.*`
 * (or paired `foo.ios.*` + `foo.android.*`) sibling under `src/`. An app's `tsconfig.native.json` can extend it.
 */
export function nativeTsconfig(root: string): string {
  const srcDir = resolve(root, "src");
  const output = resolve(root, ".expo-svelte");
  const shadowed = new Set<string>();
  const platformPairs = new Map<string, Set<string>>();

  const walk = (dir: string): void => {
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
        const set = platformPairs.get(basePath) ?? new Set<string>();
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

  const config: Record<string, unknown> = {};
  if (existsSync(resolve(root, "tsconfig.json"))) config.extends = "../tsconfig.json";
  config.compilerOptions = {
    moduleSuffixes: [".native", ""],
    skipLibCheck: true,
    allowImportingTsExtensions: true,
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
    ...[...shadowed].sort(),
  ];
  return `${JSON.stringify(config, null, 2)}\n`;
}

export type SyncOptions = RouteFilesOptions & {
  /** The variant the table is synced for; `variantName()` (`APP_VARIANT`) by default. `lab` follows it unless given. */
  variant?: string;
  /**
   * `write` (the default, `expo-svelte sync` and the prebuild plugin) writes `.expo-svelte/entry.ts` for `EXPO_SVELTE_ROOT` as the
   * environment has it. `keep` writes it only when it is missing, the environment names a root, or it imports something the package no longer has (`staleEntry`),
   * so starting the bundler without `EXPO_SVELTE_ROOT` does not revert an entry synced with it.
   */
  entry?: "write" | "keep";
};

/**
 * Writes `.expo-svelte/routes.<variant>.ts` (the variant's route table, which exports `variant`, `lab` and `tree`) and `entry.ts`.
 * Each variant has a table of its own, so syncing one never changes another's.
 */
export function syncRoutes(root: string, options: SyncOptions = {}): void {
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const routesRoot = resolve(root, "src/routes");
  const output = resolve(root, ".expo-svelte");
  mkdirSync(output, { recursive: true });
  const manifest = treeModule(buildTree(routeFilesSync(routesRoot, { lab })), routesRoot, output, variant, lab);
  // The entry boots the app layout, the shell around the generated tree's root navigator; EXPO_SVELTE_ROOT=<path> renders that
  // component as the root instead (the lab's spike roots).
  const customRoot = process.env.EXPO_SVELTE_ROOT;
  // `/app` runs the boot modules (`init`, then `polyfills`) before it loads the Fabric host, and exports what the entry calls. `./hooks`
  // (`hooksModule`) runs the app's `src/hooks.mobile.ts` next, before any of the app's own modules.
  const prelude = "import { createFabricApp, remountSurfaces } from 'expo-svelte/app';\nimport './hooks';\n";
  // In development the entry accepts every hot update itself (see `fabric/hmr.ts`): the dev server re-runs the edited module and its importers up to
  // here, which re-registers the app, and the handler remounts the running surfaces.
  const hot = "declare const module: { hot?: { accept(callback?: () => void): void } };\nif (__DEV__) module.hot?.accept(() => remountSurfaces());\n";
  // `./routes` resolves to the bundling variant's route table in `vite-native/resolve.ts`.
  const rootLayout = findRootLayoutFile(routesRoot);
  const entry = customRoot
    ? `${prelude}import App from ${JSON.stringify(posix(relative(output, resolve(root, customRoot))))};\ncreateFabricApp(App, {});\n${hot}`
    : `${prelude}import App from '../src/routes/${rootLayout}';\nimport { tree } from './routes';\ncreateFabricApp(App, { tree });\n${hot}`;
  const files: [string, string][] = [
    [routesTableFile(variant), manifest],
    ["hooks.ts", hooksModule(root)],
    ["tsconfig.json", nativeTsconfig(root)],
  ];
  const entryPath = resolve(output, "entry.ts");
  if (options.entry !== "keep" || customRoot !== undefined || !existsSync(entryPath) || staleEntry(readFileSync(entryPath, "utf8"))) files.push(["entry.ts", entry]);
  for (const [file, content] of files) writeGenerated(output, file, content);
  // The table the variants used to share.
  rmSync(resolve(output, "routes.ts"), { force: true });
}

export async function syncNative(root: string, options: SyncOptions = {}): Promise<void> {
  syncRoutes(root, options);
}

/**
 * The environment `expo` runs in: this process's, with `extra` over it. Expo's TypeScript setup is off unless the environment turns it on: it is for React apps,
 * and stops the first run of a Svelte app, whose TypeScript is SvelteKit's, to ask to install `@types/react`.
 */
export function expoEnvironment(args: string[], extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { EXPO_NO_TYPESCRIPT_SETUP: "1", ...process.env, EXPO_NO_TELEMETRY: "1", ...extra };
  // adb reverse connects over IPv4; Node may otherwise bind localhost to ::1.
  if (args.includes("--localhost")) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --dns-result-order=ipv4first`.trim();
  return env;
}

export function runExpo(root: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawn(process.execPath, [require.resolve("expo/bin/cli"), ...args], {
    cwd: root,
    stdio: "inherit",
    env: expoEnvironment(args, extraEnv),
  });
}

export type ExportOptions = SyncOptions & {
  /** Emit `report.json` with per-module byte breakdown. */
  report?: boolean;
  /** Keep intermediate `.js` beside `.hbc`. */
  keepJs?: boolean;
  /** Disable persistent transform caches. */
  resetCache?: boolean;
  /** App CSS entry file for Tailwind 4 class table. */
  css?: string;
  /** Emit iOS `borderCurve: "continuous"` on non-zero `border-radius` utilities. */
  continuousCorners?: boolean;
  /** Packages under `node_modules` whose `.svelte` files also lower HTML/SVG on native. */
  lowerPackages?: readonly string[];
  /** Opt-in packages under `node_modules` whose static monochrome SVG icons are rasterized at build time to `<native-image tintColor>`. */
  rasterizeSvgPackages?: readonly string[];
  /** Target `@3x` pixel size for rasterized monochrome SVG icons (default `72`). */
  rasterizeIconSize?: number;
  /** Backing view for lowered HTML `<img>` elements: `"native"` (default) or `"expo-image"`. */
  htmlImage?: "native" | "expo-image";
  /** The app's `runes` setting for the bundler; default `true`. */
  runes?: boolean;
  /** The app's `async` setting for the bundler; default `false`. */
  async?: boolean;
  /** Extra Vite/Rolldown plugins forwarded into the native bundle graph. */
  nativePlugins?: unknown;
};

export async function exportNative(root: string, platform: "android" | "ios", options: ExportOptions = {}): Promise<void> {
  const { buildNativeBundle } = await import("./vite-native/bundler.ts");
  const { flattenPluginOptions } = await import("./vite-native/options.ts");
  const plugins = options.nativePlugins !== undefined ? await flattenPluginOptions(options.nativePlugins) : undefined;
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
    plugins: plugins as Parameters<typeof buildNativeBundle>[0]["plugins"],
    report: options.report,
    keepJs: options.keepJs,
    resetCache: options.resetCache,
  });
  const jsMB = (result.jsBytes / 1_048_576).toFixed(2);
  const hbcMB = (result.hbcBytes / 1_048_576).toFixed(2);
  console.log(
    `expo-svelte build (${platform} · vite/rolldown + hermesc)\n`
    + `  bundle:  ${result.bundlePath} (${hbcMB} MB hbc · ${jsMB} MB js · ${result.moduleCount} modules)\n`
    + `  assets:  ${result.assetsDir} (${result.assetCount} files)\n`
    + `  timing:  ${Math.round(result.totalMs)}ms (bundle ${Math.round(result.bundleMs)}ms · hermesc ${Math.round(result.hermescMs)}ms)`
    + (result.reportPath ? `\n  report:  ${result.reportPath}` : ""),
  );
}

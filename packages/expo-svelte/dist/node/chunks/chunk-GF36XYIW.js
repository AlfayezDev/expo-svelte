import {
  lowerWithMap
} from "./chunk-RT5RIWO5.js";
import {
  NODE_CRYPTO,
  QUICK_CRYPTO,
  componentOptions,
  findKitRoot,
  isInPackage,
  isLiteOrigin,
  isServerOnlyFile,
  isServerOnlySpecifier,
  kitRoot,
  lowersHtml,
  matchesPackage,
  moduleOptions,
  realOr,
  rewriteResolvedFile,
  splitCompoundExt
} from "./chunk-I7LLSOUV.js";
import {
  assertCustomRenderer,
  requiredSvelte
} from "./chunk-G2WOYHQL.js";
import {
  findRootLayoutFile,
  formatSvelteError,
  hooksFile,
  routeFilesSync,
  serializeRouteTree
} from "./chunk-N2KK6IZP.js";
import {
  buildTree
} from "./chunk-RAGXMI4K.js";
import {
  buildClasses
} from "./chunk-CX3UC4FT.js";
import {
  loadUserConfig,
  mergeUserViteConfig,
  resolveSvelteOptions
} from "./chunk-RSNHFUUX.js";
import {
  packageRoot,
  sourceDirectory,
  sourceFile
} from "./chunk-VV3FTVYI.js";

// src/vite-native/bundler.ts
import { join as join7, resolve as resolve5 } from "node:path";

// src/vite-native/adapter.ts
import { existsSync as existsSync4, readFileSync as readFileSync5 } from "node:fs";
import { resolve as resolve4 } from "node:path";

// src/vite-native/resolve.ts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { dirname as dirname2, extname, isAbsolute, join as join3, resolve as resolve2 } from "node:path";

// src/kit/modules.ts
var KIT_MODULES = {
  "$app/navigation": "kit/navigation.ts",
  "$app/state": "kit/state.ts",
  "$app/env": "kit/env.ts",
  "$app/environment": "kit/env.ts",
  "$app/paths": "kit/paths.ts"
};
var KIT_UNAVAILABLE = {
  "$app/forms": "forms submit to a SvelteKit server's actions; use remote functions' `form` (docs: Loading data)",
  "$app/manifest": "the manifest lists the web build's files",
  "$app/service-worker": "a device has no service worker",
  "$app/stores": "SvelteKit 3 removed the stores; use `page` from `$app/state`",
  "$app/env/public": "the app has no SvelteKit environment; read what it needs from the app config (`extra`) with expo-constants"
};
function kitResolution(moduleName) {
  if (Object.hasOwn(KIT_MODULES, moduleName)) return sourceFile(KIT_MODULES[moduleName]);
  if (Object.hasOwn(KIT_UNAVAILABLE, moduleName)) throw new Error(`${moduleName} is not available on the device (expo-svelte): ${KIT_UNAVAILABLE[moduleName]}. The guide's "SvelteKit modules" page lists what is.`);
  return void 0;
}

// src/remote/transform.ts
import { dirname, join as join2, relative, resolve } from "node:path";

// src/vite-native/oxc.ts
import { createRequire } from "node:module";
import { join } from "node:path";
import { parse as babelParse } from "@babel/parser";
import { transformSync as esbuildTransformSync } from "esbuild";
var cachedOxc;
function tryLoadOxcFrom(anchor) {
  try {
    const mod = createRequire(anchor)("rolldown/experimental");
    if (typeof mod.parseSync === "function" && typeof mod.transformSync === "function") {
      return mod;
    }
  } catch {
  }
  return null;
}
function loadOxc(projectRoot) {
  if (cachedOxc !== void 0) return cachedOxc;
  if (projectRoot) {
    const pkgAnchor = join(projectRoot, "package.json");
    const direct = tryLoadOxcFrom(pkgAnchor);
    if (direct) {
      cachedOxc = direct;
      return direct;
    }
    try {
      const vitePkg = createRequire(pkgAnchor).resolve("vite/package.json");
      const fromVite = tryLoadOxcFrom(vitePkg);
      if (fromVite) {
        cachedOxc = fromVite;
        return fromVite;
      }
    } catch {
    }
  }
  const fromSelf = tryLoadOxcFrom(import.meta.url);
  if (fromSelf) {
    cachedOxc = fromSelf;
    return fromSelf;
  }
  try {
    const vitePkg = createRequire(import.meta.url).resolve("vite/package.json");
    const fromSelfVite = tryLoadOxcFrom(vitePkg);
    if (fromSelfVite) {
      cachedOxc = fromSelfVite;
      return fromSelfVite;
    }
  } catch {
  }
  cachedOxc = null;
  return null;
}
function inferOxcLang(filename) {
  const clean = filename.split("?")[0].toLowerCase();
  if (clean.endsWith(".tsx")) return "tsx";
  if (clean.endsWith(".ts") || clean.endsWith(".mts") || clean.endsWith(".cts")) return "ts";
  return "jsx";
}
function parseAstSync(code, filename, opts = {}) {
  const lang = opts.lang ?? inferOxcLang(filename);
  const sourceType = opts.sourceType ?? "module";
  const oxc = loadOxc(opts.projectRoot);
  if (oxc) {
    try {
      const res = oxc.parseSync(filename, code, { lang, sourceType });
      if (res.errors.length === 0) {
        return { program: res.program, engine: "oxc" };
      }
    } catch {
    }
  }
  const isTs = lang === "ts" || lang === "tsx";
  const plugins = [
    ...isTs ? ["typescript"] : [],
    ...lang === "jsx" || lang === "tsx" ? ["jsx"] : [],
    "decorators-legacy",
    "importAttributes"
  ];
  try {
    const parsed = babelParse(code, {
      sourceType,
      allowReturnOutsideFunction: opts.allowReturnOutsideFunction,
      plugins
    });
    return { program: parsed.program, engine: "babel" };
  } catch (error) {
    if (opts.strict) throw error;
    return null;
  }
}
var SKIP_WALK_KEYS = /* @__PURE__ */ new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "raw",
  "extra",
  "comments",
  "tokens",
  "leadingComments",
  "trailingComments",
  "innerComments"
]);
var TYPE_ANNOTATION_KEYS = /* @__PURE__ */ new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments"
]);
var MAX_AST_WALK_STEPS = 2e6;
function pushAstChildren(node, skipTypes, push) {
  const keys = Object.keys(node);
  for (let k = keys.length - 1; k >= 0; k--) {
    const key = keys[k];
    if (SKIP_WALK_KEYS.has(key) || skipTypes && TYPE_ANNOTATION_KEYS.has(key)) continue;
    const val = node[key];
    if (!val || typeof val !== "object") continue;
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i--) {
        const item = val[i];
        if (item && typeof item === "object" && typeof item.type === "string") {
          push(item);
        }
      }
    } else if (typeof val.type === "string") {
      push(val);
    }
  }
}
function walkAst(root, visit) {
  const stack = [root];
  for (let steps = 0, node = stack.pop(); node && steps < MAX_AST_WALK_STEPS; steps++, node = stack.pop()) {
    if (visit(node) === false) continue;
    pushAstChildren(node, false, (child) => stack.push(child));
  }
}
function readStringLiteral(node) {
  if (!node) return null;
  if (node.type === "StringLiteral" && typeof node.value === "string") return node.value;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}
function readNumericLiteral(node) {
  if (!node) return null;
  if (node.type === "NumericLiteral" && typeof node.value === "number") return node.value;
  if (node.type === "Literal" && typeof node.value === "number") return node.value;
  return null;
}
function isObjectPropertyNode(node) {
  if (!node) return false;
  return node.type === "ObjectProperty" || node.type === "Property" && node.kind === "init";
}
function readKeyName(node) {
  if (!node) return null;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  return readStringLiteral(node);
}
function offsetToLineCol(source, offset) {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl - 1 };
}
function stripTypeScriptFast(id, code, projectRoot) {
  const isTsx = id.endsWith(".tsx");
  const oxc = loadOxc(projectRoot);
  if (oxc) {
    try {
      const res = oxc.transformSync(id, code, {
        lang: isTsx ? "tsx" : "ts",
        jsx: "preserve",
        target: "es2022",
        sourcemap: true
      });
      if (res.errors.length === 0) {
        return { code: res.code, map: res.map ?? void 0 };
      }
    } catch {
    }
  }
  const stripped = esbuildTransformSync(code, {
    loader: isTsx ? "tsx" : "ts",
    jsx: "preserve",
    target: "es2022",
    sourcemap: "external",
    sourcefile: id
  });
  return { code: stripped.code, map: stripped.map };
}

// src/remote/transform.ts
var REMOTE_RUNTIME = "expo-svelte/remote/runtime";
var REMOTE_GLOBALS = "expo-svelte/remote/globals";
var remoteModulePattern = /[/.]remote\.[^/]+$/;
var posix = (path) => path.replaceAll("\\", "/");
function isRemoteModule(filename) {
  const path = posix(filename);
  return remoteModulePattern.test(path) && /\.[cm]?[jt]s$/.test(path) && !path.includes("/node_modules/");
}
function hash(value) {
  let result = 5381;
  let index = value.length;
  while (index) result = result * 33 ^ value.charCodeAt(--index);
  return (result >>> 0).toString(36);
}
function remoteHash(filename, root) {
  return hash(posix(relative(root, filename)));
}
var RemoteModuleError = class extends Error {
  constructor(filename, message, node) {
    super(`${filename}${node?.loc ? `:${node.loc.start.line}:${node.loc.start.column + 1}` : ""}: ${message}`);
    this.name = "RemoteModuleError";
  }
};
var FUNCTIONS = /* @__PURE__ */ new Set(["query", "command", "form", "prerender"]);
var WRAPPERS = /* @__PURE__ */ new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression", "ParenthesizedExpression"]);
var unwrap = (node) => WRAPPERS.has(node.type) ? unwrap(node.expression) : node;
var propertyName = (member) => {
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed) return readStringLiteral(member.property) ?? void 0;
  return void 0;
};
var exportedName = (node) => node.type === "Identifier" ? node.name : String(node.value);
function serverImports(program) {
  const functions = /* @__PURE__ */ new Map();
  const namespaces = /* @__PURE__ */ new Set();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || statement.source.value !== "$app/server") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
      else if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
        const imported = exportedName(specifier.imported);
        if (FUNCTIONS.has(imported)) functions.set(specifier.local.name, imported);
      }
    }
  }
  return { functions, namespaces };
}
function kindOf(expression, imports) {
  const call = unwrap(expression);
  if (call.type !== "CallExpression") return void 0;
  const callee = unwrap(call.callee);
  const named = (node) => {
    const target = unwrap(node);
    if (target.type === "Identifier") return imports.functions.get(target.name);
    if (target.type === "MemberExpression" && unwrap(target.object).type === "Identifier" && imports.namespaces.has(unwrap(target.object).name)) {
      const name = propertyName(target);
      return name !== void 0 && FUNCTIONS.has(name) ? name : void 0;
    }
    return void 0;
  };
  if (callee.type === "MemberExpression") {
    const member = propertyName(callee);
    if ((member === "batch" || member === "live") && named(callee.object) === "query") return member === "batch" ? "query_batch" : "query_live";
  }
  return named(callee);
}
function remoteExports(source, filename) {
  const typescript = /\.[cm]?tsx?$/.test(filename);
  let program;
  try {
    program = parseAstSync(source, filename, { lang: typescript ? "ts" : "js", sourceType: "module", strict: true }).program;
  } catch (error) {
    throw new RemoteModuleError(filename, `cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const withLoc = (node) => node.loc || typeof node.start !== "number" ? node : { ...node, loc: { start: offsetToLineCol(source, node.start) } };
  const imports = serverImports(program);
  const declared = /* @__PURE__ */ new Map();
  for (const statement of program.body) {
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations) if (declarator.id.type === "Identifier" && declarator.init) declared.set(declarator.id.name, declarator.init);
    }
  }
  const found = [];
  const add = (name, expression, at) => {
    const kind = expression && kindOf(expression, imports);
    if (!kind) throw new RemoteModuleError(filename, `\`${name}\` is exported from a remote module but is not the result of a call to \`query\`, \`query.batch\`, \`query.live\`, \`command\`, \`form\` or \`prerender\` imported from "$app/server". All exports from this file must be remote functions, and Metro finds them in the source, so create them in the export itself (\`export const ${name} = query(...)\`).`, withLoc(at));
    found.push({ name, kind });
  };
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") throw new RemoteModuleError(filename, "Cannot export `default` from a remote module: use named exports instead", withLoc(statement));
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind === "type") continue;
      throw new RemoteModuleError(filename, "`export *` cannot be used in a remote module: the exports are found in the source of this file", withLoc(statement));
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
    if (statement.source) throw new RemoteModuleError(filename, "A remote module cannot re-export from another module: the exports are found in the source of this file", withLoc(statement));
    const declaration = statement.declaration;
    if (declaration) {
      if (declaration.type === "TSTypeAliasDeclaration" || declaration.type === "TSInterfaceDeclaration") continue;
      if (declaration.type !== "VariableDeclaration") throw new RemoteModuleError(filename, `\`${declaration.id?.name ?? "default"}\` exported from a remote module is invalid: all exports from this file must be remote functions`, withLoc(declaration));
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier") throw new RemoteModuleError(filename, "A remote module cannot export a destructured declaration: each export is one remote function", withLoc(declarator));
        add(declarator.id.name, declarator.init, declarator);
      }
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.exportKind === "type") continue;
      add(exportedName(specifier.exported), declared.get(specifier.local.name), specifier);
    }
  }
  return found;
}
var RESERVED = /* @__PURE__ */ new Set(["do", "if", "in", "for", "let", "new", "try", "var", "case", "else", "enum", "eval", "null", "this", "true", "void", "with", "await", "break", "catch", "class", "const", "false", "super", "throw", "while", "yield", "delete", "export", "import", "public", "return", "static", "switch", "typeof", "default", "extends", "finally", "package", "private", "continue", "debugger", "function", "arguments", "interface", "protected", "implements", "instanceof"]);
var VALID_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
function remoteStub(exports, moduleHash) {
  const names = new Set(exports.map((entry) => entry.name));
  let namespace = "__remote";
  for (let index = 0; names.has(namespace); index++) namespace = `__remote${index}`;
  let alias = 0;
  const declarations = [];
  const reexports = [];
  for (const { name, kind } of exports) {
    const expression = `${namespace}.${kind}(${JSON.stringify(`${moduleHash}/${name}`)})`;
    if (VALID_IDENTIFIER.test(name) && !RESERVED.has(name)) {
      declarations.push(`export const ${name} = ${expression};`);
      continue;
    }
    let local = `_${alias++}`;
    while (names.has(local)) local = `_${alias++}`;
    declarations.push(`const ${local} = ${expression};`);
    reexports.push(`${local} as ${VALID_IDENTIFIER.test(name) ? name : JSON.stringify(name)}`);
  }
  return `import * as ${namespace} from ${JSON.stringify(REMOTE_RUNTIME)};

${declarations.join("\n")}${reexports.length > 0 ? `
export { ${reexports.join(", ")} };` : ""}
`;
}
function transformRemoteModule(source, filename, root) {
  return remoteStub(remoteExports(source, filename), remoteHash(filename, root));
}
var SHADOWS = [
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/client\/remote-functions\//, names: ["fetch", "location", "navigator", "window", "FinalizationRegistry", "WeakRef", "__SVELTEKIT_DEV__"] },
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/form-utils\.js$/, names: ["Blob"] },
  { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/utils\.js$/, names: ["btoa", "atob"] }
];
function kitGlobalsImport(filename) {
  const path = posix(filename);
  const shadow = SHADOWS.find(({ pattern }) => pattern.test(path));
  return shadow && `
import { ${shadow.names.join(", ")} } from ${JSON.stringify(REMOTE_GLOBALS)};
`;
}
var shim = (name) => join2(sourceDirectory, "remote/shims", name);
function remoteResolution(specifier, origin) {
  if (specifier.startsWith("@sveltejs/kit/src/")) return join2(kitRoot(), specifier.slice("@sveltejs/kit/".length));
  if (specifier === "@sveltejs/kit/internal") return join2(kitRoot(), "src/exports/internal/index.js");
  const kit = findKitRoot();
  if (kit === null) return void 0;
  const inside = posix(origin).startsWith(`${posix(kit)}/`);
  if (!inside) return void 0;
  switch (specifier) {
    case "#internal":
      return join2(kit, "src/exports/internal/client.js");
    case "#app/internal/transport":
      return join2(kit, "src/runtime/app/internal/transport.js");
    case "#app/paths":
      return shim("paths.ts");
    case "#app/state/client":
      return shim("state.ts");
    case "$app/env":
      return shim("env.ts");
  }
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(origin), specifier);
    if (target === join2(kit, "src/runtime/client/client.js")) return shim("client.ts");
    if (target === join2(kit, "src/runtime/client/fetcher.js")) return shim("fetcher.ts");
  }
  return void 0;
}

// src/vite-native/resolve.ts
var virtual = (name) => `\0vite-native:svelte-${name}`;
var VIRTUAL_ROUTES = virtual("routes");
var VIRTUAL_HOOKS = virtual("hooks");
var VIRTUAL_CLASSES = virtual("classes.ts");
var VIRTUAL_ENV_PUBLIC = virtual("env-public");
var VIRTUAL_EXPO_CRYPTO = virtual("expo-crypto");
var LITE_REACT_NATIVE = "virtual:expo-svelte/react-native-lite";
var SVELTE_EXTENSIONS = [".svelte.ts", ".svelte.js", ".svelte"];
var COMPONENT_FAMILY = [".svelte", ".svelte.ts", ".svelte.js"];
var SCRIPT_FAMILY = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".svelte.ts", ".svelte.js"];
function pickExport(directory, node, conditions) {
  if (typeof node === "string") return join3(directory, node);
  if (!node || typeof node !== "object") return void 0;
  for (const condition of conditions) {
    const hit = pickExport(directory, node[condition], conditions);
    if (hit) return hit;
  }
  return void 0;
}
function exportsOf(directory, name, conditions) {
  const { exports = {} } = JSON.parse(readFileSync(join3(directory, "package.json"), "utf8"));
  return (specifier) => isInPackage(specifier, name) ? pickExport(directory, exports[`.${specifier.slice(name.length)}`], conditions) : void 0;
}
function createSvelteResolver(options) {
  const fromApp = createRequire2(join3(options.root, "package.json"));
  const fromPackage = createRequire2(join3(packageRoot, "package.json"));
  const reactNativeRoot = dirname2(fromApp.resolve("react-native/package.json"));
  const realPackageRoot = realOr(packageRoot);
  const pushClient = realOr(sourceFile("push/push.svelte.ts"));
  const ownExport = exportsOf(packageRoot, "expo-svelte", ["expo-svelte-source", "default", "import"]);
  const svelteRoot = () => {
    try {
      return dirname2(fromApp.resolve("svelte/package.json"));
    } catch {
      return dirname2(createRequire2(import.meta.url).resolve("svelte/package.json"));
    }
  };
  const svelteExport = exportsOf(svelteRoot(), "svelte", ["browser", "import", "default", "require"]);
  let quickCrypto;
  const quickCryptoFile = () => {
    if (quickCrypto) return quickCrypto;
    const manifest = fromPackage.resolve(`${QUICK_CRYPTO}/package.json`);
    const main = join3(dirname2(manifest), JSON.parse(readFileSync(manifest, "utf8"))["react-native"]);
    quickCrypto = [main, `${main}.ts`, `${main}.js`].find((file) => extname(file) && existsSync(file));
    if (!quickCrypto) throw new Error(`expo-svelte: ${QUICK_CRYPTO} has no source at ${main}`);
    return quickCrypto;
  };
  const liveDirection = /* @__PURE__ */ new Map();
  const liveDirectionRoot = options.liveDirectionRoot && realOr(options.liveDirectionRoot);
  if (options.liveDirectionRoot) {
    for (const [file, name] of [["Libraries/ReactNative/I18nManager.js", "I18nManager.js"], ["Libraries/Modal/Modal.js", "Modal.js"]]) {
      const shim2 = join3(options.liveDirectionRoot, "src/shims", name);
      const original = join3(reactNativeRoot, file);
      if (existsSync(shim2) && existsSync(original)) liveDirection.set(realOr(original), shim2);
    }
  }
  const directories = /* @__PURE__ */ new Map();
  const exists = (file) => {
    const directory = dirname2(file);
    let names = directories.get(directory);
    if (!names) {
      try {
        names = new Set(readdirSync(directory));
      } catch {
        names = /* @__PURE__ */ new Set();
      }
      directories.set(directory, names);
    }
    return names.has(file.slice(directory.length + 1));
  };
  const platformVariant = (file, platform, importer) => {
    const { stem, ext } = splitCompoundExt(file);
    if (!ext || /\.(?:android|ios|native)$/.test(stem)) return void 0;
    const family = COMPONENT_FAMILY.includes(ext) ? COMPONENT_FAMILY : SCRIPT_FAMILY.includes(ext) ? SCRIPT_FAMILY : [];
    for (const tier of [platform, "native"]) {
      for (const candidate of /* @__PURE__ */ new Set([ext, ...family])) {
        const variant = `${stem}.${tier}${candidate}`;
        if (variant !== importer && exists(variant)) return variant;
      }
    }
    return void 0;
  };
  const mayHaveVariant = (file) => !/[\\/]node_modules[\\/]/.test(file) || file.startsWith(realPackageRoot) || COMPONENT_FAMILY.includes(splitCompoundExt(file).ext);
  return {
    resolveId(source, importer, native) {
      if (source === "expo-svelte/routes") return VIRTUAL_ROUTES;
      if (source === "expo-svelte/hooks") return VIRTUAL_HOOKS;
      if (source === "expo-svelte/classes-table") return options.css ? VIRTUAL_CLASSES : sourceFile("css/empty-table.ts");
      if (source === "$env/static/public") return VIRTUAL_ENV_PUBLIC;
      if (source === LITE_REACT_NATIVE || source === "react-native" && importer && isLiteOrigin(importer)) {
        return sourceFile("runtime/react-native-lite.ts");
      }
      if (isServerOnlySpecifier(source)) throw new Error(`Server-only import in native bundle: ${source}`);
      if (options.stubbedPackages.some((name) => isInPackage(source, name))) return null;
      if (NODE_CRYPTO.has(source)) return quickCryptoFile();
      if (source === "expo-crypto" && options.expoCryptoShim) return VIRTUAL_EXPO_CRYPTO;
      if (source === "svelte/reactivity/window") return sourceFile("reactivity-window.ts");
      if (source === "esm-env") return sourceFile("environment.ts");
      if (importer && isAbsolute(importer) && /^\.\.?\//.test(source)) {
        const file = resolve2(dirname2(importer), source);
        if (mayHaveVariant(file) && splitCompoundExt(file).ext && !exists(file)) {
          const variant = platformVariant(file, native.platform, importer);
          if (variant) return variant;
        }
      }
      return (importer && remoteResolution(source, importer)) ?? kitResolution(source) ?? ownExport(source) ?? svelteExport(source) ?? null;
    },
    resolveFile(file, importer, native) {
      const used = mayHaveVariant(file) && platformVariant(file, native.platform, importer) || file;
      if (used.endsWith("push.svelte.ts") && options.push?.[native.platform] === false && realOr(used) === pushClient) {
        return sourceFile("push/absent.ts");
      }
      const replacement = rewriteResolvedFile(used);
      if (replacement) return replacement;
      const shim2 = liveDirection.get(used);
      if (shim2 && !(importer && liveDirectionRoot && realOr(importer).startsWith(liveDirectionRoot))) return shim2;
      if (isServerOnlyFile(used)) throw new Error(`Server-only file in native bundle: ${used}`);
      return used === file ? null : used;
    },
    invalidateCaches() {
      directories.clear();
    }
  };
}

// src/vite-native/transform.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync3, mkdirSync as mkdirSync2, readFileSync as readFileSync4, statSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join6 } from "node:path";
import remapping from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";

// src/svelte-compiler.ts
import * as nodeModule from "node:module";
import { readFileSync as readFileSync2, realpathSync } from "node:fs";
import { basename, dirname as dirname3, join as join4 } from "node:path";
import { fileURLToPath } from "node:url";
var require2 = nodeModule.createRequire(import.meta.url);
var compiler = null;
function svelteCompiler() {
  if (compiler) return compiler;
  const root = dirname3(require2.resolve("svelte/package.json"));
  acceptDirectivesIn(root);
  compiler = require2(join4(root, "src/compiler/index.js"));
  return compiler;
}
var VISITORS = "src/compiler/phases/2-analyze/visitors";
var REFUSAL = "incompatible_with_custom_renderer";
var REFUSALS = {
  "TransitionDirective.js": "	if (custom_renderer) {\n		const directive = node.intro && node.outro ? '`transition:`' : node.intro ? '`in:`' : '`out:`';\n		e.incompatible_with_custom_renderer(node, directive);\n	}\n\n",
  "AnimateDirective.js": "	if (custom_renderer) {\n		e.incompatible_with_custom_renderer(node, '`animate:`');\n	}\n\n"
};
function acceptDirectives(file, source) {
  if (!source.includes(REFUSAL)) return source;
  const block = REFUSALS[file];
  if (block === void 0) throw new Error(`${file} is not one of the Svelte files whose refusal of the transition directives is removed (${Object.keys(REFUSALS).join(", ")})`);
  if (!source.includes(block)) {
    throw new Error(
      `expo-svelte: ${file} of the installed Svelte refuses \`transition:\`, \`in:\`, \`out:\` and \`animate:\` on a custom renderer in a form this version of the library does not know how to remove (Svelte was updated: the library is written against Svelte ${requiredSvelte.version}, which the guide installs).`
    );
  }
  const accepted = source.replace(block, "");
  if (accepted.includes(`${REFUSAL}(`)) throw new Error(`expo-svelte: ${file} of the installed Svelte refuses a directive in more than one place`);
  return accepted;
}
var hookedFor;
function acceptDirectivesIn(root) {
  if (hookedFor !== void 0) return;
  const needed = Object.keys(REFUSALS).map((file) => realpathSync(join4(root, VISITORS, file))).filter((path) => readFileSync2(path, "utf8").includes(REFUSAL));
  if (needed.length === 0) return;
  const register = nodeModule.registerHooks;
  if (typeof register !== "function") {
    throw new Error(
      `expo-svelte: Svelte's compiler refuses \`transition:\`, \`in:\`, \`out:\` and \`animate:\` on native elements, and the Metro transformer removes the refusal as the compiler loads (\`module.registerHooks\`), which Node ${process.version} does not have: use Node 22.15 or newer (the library asks for 22.17, 24.3 or 26).`
    );
  }
  register({
    load(url, context, next) {
      const result = next(url, context);
      if (!url.startsWith("file:") || result.source === void 0 || result.source === null) return result;
      let path;
      try {
        path = realpathSync(fileURLToPath(url));
      } catch {
        return result;
      }
      if (!needed.includes(path)) return result;
      const text = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
      return { ...result, source: acceptDirectives(basename(path), text) };
    }
  });
  hookedFor = root;
}

// src/vite-native/svg-raster.ts
import { createHash } from "node:crypto";
import { existsSync as existsSync2, mkdirSync, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import { createRequire as createRequire4 } from "node:module";
import { dirname as dirname4, join as join5 } from "node:path";
import { deflateSync } from "node:zlib";
var SUPPORTED_PRIMITIVES = /* @__PURE__ */ new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
var IGNORED_META_TAGS = /* @__PURE__ */ new Set(["title", "desc", "metadata"]);
var UNSUPPORTED_PRESENTATION_ATTRS = /* @__PURE__ */ new Set([
  "style",
  "stroke-dasharray",
  "stroke-dashoffset",
  "clip-path",
  "mask",
  "filter",
  "vector-effect"
]);
var DEFAULT_ICON_PIXEL_SIZE = 72;
var MIN_ICON_PIXEL_SIZE = 24;
var MAX_ICON_PIXEL_SIZE = 256;
var SUPERSAMPLE = 4;
var MAX_FLATTEN_STEPS = 256;
function clampPixelSize(size) {
  return Math.max(MIN_ICON_PIXEL_SIZE, Math.min(MAX_ICON_PIXEL_SIZE, Math.round(size ?? DEFAULT_ICON_PIXEL_SIZE)));
}
var CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 3988292384 ^ c >>> 1 : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes) {
  let crc = 4294967295;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}
function encodeAlphaPng(width, height, alpha) {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const a = Math.max(0, Math.min(255, Math.round(alpha[y * width + x] * 255)));
      const p = rowOff + 1 + x * 4;
      if (a > 0) {
        raw[p] = 255;
        raw[p + 1] = 255;
        raw[p + 2] = 255;
        raw[p + 3] = a;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}
var IDENTITY = [1, 0, 0, 1, 0, 0];
function mulMat(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5]
  ];
}
function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function parseSvgTransform(raw) {
  if (raw === void 0) return IDENTITY;
  const text = String(raw).trim();
  if (!text) return IDENTITY;
  let cur = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (text.slice(lastIndex, match.index).trim() !== "") return null;
    lastIndex = re.lastIndex;
    const fn = match[1].toLowerCase();
    const nums = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    let m;
    if (fn === "translate" && (nums.length === 1 || nums.length === 2)) {
      m = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === "scale" && (nums.length === 1 || nums.length === 2)) {
      m = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === "rotate" && (nums.length === 1 || nums.length === 3)) {
      const rad = nums[0] * Math.PI / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length === 3) {
        const cx = nums[1];
        const cy = nums[2];
        m = mulMat(mulMat([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
      } else {
        m = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewx" && nums.length === 1) {
      m = [1, 0, Math.tan(nums[0] * Math.PI / 180), 1, 0, 0];
    } else if (fn === "skewy" && nums.length === 1) {
      m = [1, Math.tan(nums[0] * Math.PI / 180), 0, 1, 0, 0];
    } else if (fn === "matrix" && nums.length === 6) {
      m = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else {
      return null;
    }
    cur = mulMat(cur, m);
  }
  if (text.slice(lastIndex).trim() !== "") return null;
  return cur;
}
function parseNumberTokens(text) {
  const out = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(Number(m[0]));
  return out;
}
function flattenCubic(pts, x0, y0, x1, y1, x2, y2, x3, y3, tol) {
  const chord = Math.hypot(x3 - x0, y3 - y0);
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, (net - chord + net * 0.25) / tol)) * 3)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
    pts.push([x, y]);
  }
}
function flattenQuad(pts, x0, y0, x1, y1, x2, y2, tol) {
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, net / tol)) * 2)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2]);
  }
}
function flattenArc(pts, x1, y1, rxIn, ryIn, xAxisRotDeg, largeArc, sweep, x2, y2, tol) {
  if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    pts.push([x2, y2]);
    return;
  }
  const phi = xAxisRotDeg * Math.PI / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const sign = largeArc === sweep ? -1 : 1;
  const coef = den < 1e-12 ? 0 : sign * Math.sqrt(num / den);
  const cxp = coef * rx * y1p / ry;
  const cyp = -coef * ry * x1p / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const vecAngle = (ux, uy, vx2, vy2) => {
    const dot = ux * vx2 + uy * vy2;
    const len = Math.hypot(ux, uy) * Math.hypot(vx2, vy2);
    const cos = Math.max(-1, Math.min(1, len < 1e-12 ? 1 : dot / len));
    const ang = Math.acos(cos);
    return ux * vy2 - uy * vx2 < 0 ? -ang : ang;
  };
  const vx = (x1p - cxp) / rx;
  const vy = (y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, vx, vy);
  let dTheta = vecAngle(vx, vy, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (sweep === 0 && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep === 1 && dTheta < 0) dTheta += Math.PI * 2;
  const arcLen = Math.abs(dTheta) * Math.max(rx, ry);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(arcLen / Math.max(tol * 2, 0.15))));
  for (let i = 1; i <= steps; i++) {
    const theta = theta1 + dTheta * i / steps;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const x = cosPhi * rx * cosT - sinPhi * ry * sinT + cx;
    const y = sinPhi * rx * cosT + cosPhi * ry * sinT + cy;
    pts.push([x, y]);
  }
}
function parseSvgPath(d, tol = 0.08) {
  const subpaths = [];
  let cur = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let prevCmd = "";
  const len = d.length;
  let pos = 0;
  const skipSep = () => {
    while (pos < len) {
      const ch = d.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44) pos++;
      else break;
    }
  };
  const readNumber = () => {
    skipSep();
    if (pos >= len) return null;
    const start = pos;
    let ch = d.charCodeAt(pos);
    if (ch === 43 || ch === 45) pos++;
    let hasDigits = false;
    while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
      hasDigits = true;
      pos++;
    }
    if (pos < len && d.charCodeAt(pos) === 46) {
      pos++;
      while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
        hasDigits = true;
        pos++;
      }
    }
    if (!hasDigits) {
      pos = start;
      return null;
    }
    if (pos < len) {
      ch = d.charCodeAt(pos);
      if (ch === 101 || ch === 69) {
        const expStart = pos;
        pos++;
        if (pos < len && (d.charCodeAt(pos) === 43 || d.charCodeAt(pos) === 45)) pos++;
        let expDigits = false;
        while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
          expDigits = true;
          pos++;
        }
        if (!expDigits) pos = expStart;
      }
    }
    const val = Number(d.slice(start, pos));
    return Number.isFinite(val) ? val : null;
  };
  const readFlag = () => {
    skipSep();
    if (pos >= len) return null;
    const ch = d.charCodeAt(pos);
    if (ch === 48 || ch === 49) {
      pos++;
      return ch - 48;
    }
    return null;
  };
  const isCommandChar = (ch) => ch >= 65 && ch <= 90 || ch >= 97 && ch <= 122;
  let cmd = "";
  let guard = 0;
  while (pos < len && guard++ < 65536) {
    skipSep();
    if (pos >= len) break;
    const ch = d.charCodeAt(pos);
    if (isCommandChar(ch)) {
      cmd = d[pos];
      pos++;
    } else if (!cmd) {
      return null;
    }
    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;
    if (upper === "Z") {
      if (cur) {
        cur.closed = true;
        cx = sx;
        cy = sy;
      }
      prevCmd = cmd;
      cmd = "";
      continue;
    }
    if (upper === "M") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      sx = cx;
      sy = cy;
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
      prevCmd = cmd;
      cmd = rel ? "l" : "L";
      continue;
    }
    if (!cur) {
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
    }
    if (upper === "L") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "H") {
      const x = readNumber();
      if (x === null) return null;
      cx = rel ? cx + x : x;
      cur.points.push([cx, cy]);
    } else if (upper === "V") {
      const y = readNumber();
      if (y === null) return null;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "C") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "S") {
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x2 === null || y2 === null || x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "C" || prevUp === "S" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "C" || prevUp === "S" ? 2 * cy - lastCtrlY : cy;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "Q") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "T") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "Q" || prevUp === "T" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "Q" || prevUp === "T" ? 2 * cy - lastCtrlY : cy;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "A") {
      const rx = readNumber();
      const ry = readNumber();
      const rot = readNumber();
      const large = readFlag();
      const sweep = readFlag();
      const x = readNumber();
      const y = readNumber();
      if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) return null;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenArc(cur.points, cx, cy, rx, ry, rot, large, sweep, ax, ay, tol);
      cx = ax;
      cy = ay;
    } else {
      return null;
    }
    prevCmd = cmd;
  }
  if (pos < len) return null;
  return subpaths;
}
function buildSegments(subpaths, halfStroke) {
  const segs = [];
  for (const sp of subpaths) {
    const pts = sp.points;
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      const [x, y] = pts[0];
      segs.push({
        ax: x,
        ay: y,
        bx: x,
        by: y,
        dx: 0,
        dy: 0,
        lenSq: 0,
        len: 0,
        minX: x - halfStroke,
        maxX: x + halfStroke,
        minY: y - halfStroke,
        maxY: y + halfStroke,
        openStart: !sp.closed,
        openEnd: !sp.closed
      });
      continue;
    }
    const count = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len < 1e-9 && count > 1) continue;
      segs.push({
        ax,
        ay,
        bx,
        by,
        dx,
        dy,
        lenSq,
        len,
        minX: Math.min(ax, bx) - halfStroke,
        maxX: Math.max(ax, bx) + halfStroke,
        minY: Math.min(ay, by) - halfStroke,
        maxY: Math.max(ay, by) + halfStroke,
        openStart: !sp.closed && i === 0,
        openEnd: !sp.closed && i === count - 1
      });
    }
  }
  return segs;
}
function pointHitsStroke(px, py, segs, halfStroke, halfSq, linecap) {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (px < s.minX || px > s.maxX || py < s.minY || py > s.maxY) continue;
    if (s.lenSq < 1e-12) {
      const ex = px - s.ax;
      const ey = py - s.ay;
      if (linecap === "round") {
        if (ex * ex + ey * ey <= halfSq) return true;
      } else if (linecap === "square") {
        if (Math.abs(ex) <= halfStroke && Math.abs(ey) <= halfStroke) return true;
      }
      continue;
    }
    const vx = px - s.ax;
    const vy = py - s.ay;
    const proj = vx * s.dx + vy * s.dy;
    const t = proj / s.lenSq;
    if (t >= 0 && t <= 1) {
      const cx = s.ax + t * s.dx - px;
      const cy = s.ay + t * s.dy - py;
      if (cx * cx + cy * cy <= halfSq) return true;
      continue;
    }
    const isStart = t < 0;
    const isOpen = isStart ? s.openStart : s.openEnd;
    if (!isOpen || linecap === "round") {
      const ex = isStart ? px - s.ax : px - s.bx;
      const ey = isStart ? py - s.ay : py - s.by;
      if (ex * ex + ey * ey <= halfSq) return true;
    } else if (linecap === "square") {
      const along = proj / s.len;
      const perp = Math.abs(vx * s.dy - vy * s.dx) / s.len;
      if (perp <= halfStroke && along >= -halfStroke && along <= s.len + halfStroke) return true;
    }
  }
  return false;
}
function pointInSubpaths(px, py, subpaths, evenOdd) {
  let winding = 0;
  let crossings = 0;
  for (let s = 0; s < subpaths.length; s++) {
    const pts = subpaths[s].points;
    const n = pts.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      if (evenOdd) {
        if (y1 > py !== y2 > py) {
          const xInt = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
          if (px < xInt) crossings++;
        }
      } else {
        if (y1 <= py) {
          if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) winding++;
        } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
          winding--;
        }
      }
    }
  }
  return evenOdd ? (crossings & 1) === 1 : winding !== 0;
}
function ellipseSubpath(cx, cy, rx, ry) {
  const steps = Math.max(24, Math.min(128, Math.ceil(Math.PI * (rx + ry) * 3)));
  const points = [];
  for (let i = 0; i < steps; i++) {
    const a = i / steps * Math.PI * 2;
    points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { points, closed: true };
}
function rectSubpath(x, y, w, h, rxIn, ryIn) {
  const rx = Math.max(0, Math.min(w / 2, rxIn));
  const ry = Math.max(0, Math.min(h / 2, ryIn));
  if (rx <= 1e-6 && ry <= 1e-6) {
    return { points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true };
  }
  const points = [];
  const corners = [
    [x + w - rx, y + ry, -Math.PI / 2, 0],
    [x + w - rx, y + h - ry, 0, Math.PI / 2],
    [x + rx, y + h - ry, Math.PI / 2, Math.PI],
    [x + rx, y + ry, Math.PI, Math.PI * 1.5]
  ];
  const cornerSteps = 8;
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= cornerSteps; i++) {
      const a = a0 + (a1 - a0) * i / cornerSteps;
      points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  }
  return { points, closed: true };
}
function nodeToSubpaths(tag, attrs) {
  const num = (k, def = 0) => {
    const v = attrs[k];
    if (v === void 0) return def;
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  let subpaths;
  if (tag === "path") {
    const d = attrs.d;
    if (typeof d !== "string") return null;
    subpaths = parseSvgPath(d);
  } else if (tag === "circle") {
    const cx = num("cx");
    const cy = num("cy");
    const r = num("r", 0);
    if (cx === null || cy === null || r === null || r < 0) return null;
    subpaths = r === 0 ? [{ points: [[cx, cy]], closed: false }] : [ellipseSubpath(cx, cy, r, r)];
  } else if (tag === "ellipse") {
    const cx = num("cx");
    const cy = num("cy");
    const rx = num("rx", 0);
    const ry = num("ry", 0);
    if (cx === null || cy === null || rx === null || ry === null || rx < 0 || ry < 0) return null;
    if (rx === 0 || ry === 0) return [];
    subpaths = [ellipseSubpath(cx, cy, rx, ry)];
  } else if (tag === "rect") {
    const x = num("x");
    const y = num("y");
    const w = num("width", 0);
    const h = num("height", 0);
    if (x === null || y === null || w === null || h === null || w < 0 || h < 0) return null;
    if (w === 0 || h === 0) return [];
    const rxRaw = attrs.rx !== void 0 ? num("rx", 0) : attrs.ry !== void 0 ? num("ry", 0) : 0;
    const ryRaw = attrs.ry !== void 0 ? num("ry", 0) : rxRaw;
    if (rxRaw === null || ryRaw === null || rxRaw < 0 || ryRaw < 0) return null;
    subpaths = [rectSubpath(x, y, w, h, rxRaw, ryRaw)];
  } else if (tag === "line") {
    const x1 = num("x1");
    const y1 = num("y1");
    const x2 = num("x2");
    const y2 = num("y2");
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    subpaths = [{ points: [[x1, y1], [x2, y2]], closed: false }];
  } else if (tag === "polyline" || tag === "polygon") {
    const raw = attrs.points;
    if (typeof raw !== "string") return null;
    const nums = parseNumberTokens(raw);
    if (nums.length < 2 || nums.length % 2 !== 0) return null;
    const points = [];
    for (let i = 0; i < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
    subpaths = [{ points, closed: tag === "polygon" }];
  } else {
    return null;
  }
  if (!subpaths) return null;
  const mat = parseSvgTransform(attrs.transform);
  if (!mat) return null;
  if (mat !== IDENTITY) {
    for (const sp of subpaths) {
      for (let i = 0; i < sp.points.length; i++) {
        const [x, y] = sp.points[i];
        sp.points[i] = applyMat(mat, x, y);
      }
    }
  }
  return subpaths;
}
function isValidUnitOpacity(raw) {
  if (raw === void 0) return true;
  if (typeof raw === "string" && raw.trim() === "") return false;
  const n = Number(raw);
  return Number.isFinite(n);
}
function rasterizeMonochromeIcon(icon, targetPixelSize = DEFAULT_ICON_PIXEL_SIZE) {
  const maxPx = clampPixelSize(targetPixelSize);
  const [vbX, vbY, vbW, vbH] = icon.viewBox;
  const safeW = vbW > 0 ? vbW : 24;
  const safeH = vbH > 0 ? vbH : 24;
  const pixelWidth = safeW >= safeH ? maxPx : Math.max(3, Math.round(maxPx * safeW / safeH));
  const pixelHeight = safeH >= safeW ? maxPx : Math.max(3, Math.round(maxPx * safeH / safeW));
  const scaleX = safeW / pixelWidth;
  const scaleY = safeH / pixelHeight;
  const alpha = new Float32Array(pixelWidth * pixelHeight);
  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);
  const subOffsets = [];
  for (let s = 0; s < SUPERSAMPLE; s++) subOffsets.push((s + 0.5) / SUPERSAMPLE);
  for (const [tag, attrs] of icon.nodes) {
    const subpaths = nodeToSubpaths(tag, attrs);
    if (!subpaths || subpaths.length === 0) continue;
    const fillRaw = String(attrs.fill ?? icon.defaultFill).trim().toLowerCase();
    const strokeRaw = String(attrs.stroke ?? icon.defaultStroke).trim().toLowerCase();
    const hasFill = fillRaw !== "none" && fillRaw !== "transparent";
    const strokeWidth = attrs["stroke-width"] !== void 0 ? Number(attrs["stroke-width"]) : icon.defaultStrokeWidth;
    const hasStroke = strokeRaw !== "none" && strokeRaw !== "transparent" && Number.isFinite(strokeWidth) && strokeWidth > 0;
    if (!hasFill && !hasStroke) continue;
    const baseOpacity = attrs.opacity !== void 0 ? Number(attrs.opacity) : 1;
    const fillOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["fill-opacity"] !== void 0 ? Number(attrs["fill-opacity"]) : 1)));
    const strokeOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["stroke-opacity"] !== void 0 ? Number(attrs["stroke-opacity"]) : 1)));
    const evenOdd = String(attrs["fill-rule"] ?? "").trim().toLowerCase() === "evenodd";
    const linecap = normalizeLinecap(attrs["stroke-linecap"] ?? icon.defaultStrokeLinecap);
    const halfStroke = hasStroke ? strokeWidth / 2 : 0;
    const halfSq = halfStroke * halfStroke;
    const segs = hasStroke ? buildSegments(subpaths, halfStroke) : [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const sp of subpaths) {
      for (const [px, py] of sp.points) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    const pad = halfStroke + Math.max(scaleX, scaleY);
    const x0 = Math.max(0, Math.floor((minX - pad - vbX) / scaleX));
    const x1 = Math.min(pixelWidth - 1, Math.ceil((maxX + pad - vbX) / scaleX));
    const y0 = Math.max(0, Math.floor((minY - pad - vbY) / scaleY));
    const y1 = Math.min(pixelHeight - 1, Math.ceil((maxY + pad - vbY) / scaleY));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        let fillHits = 0;
        let strokeHits = 0;
        for (let sy = 0; sy < SUPERSAMPLE; sy++) {
          const vy = vbY + (py + subOffsets[sy]) * scaleY;
          for (let sx = 0; sx < SUPERSAMPLE; sx++) {
            const vx = vbX + (px + subOffsets[sx]) * scaleX;
            if (hasFill && pointInSubpaths(vx, vy, subpaths, evenOdd)) fillHits++;
            if (hasStroke && pointHitsStroke(vx, vy, segs, halfStroke, halfSq, linecap)) strokeHits++;
          }
        }
        const idx = py * pixelWidth + px;
        let dst = alpha[idx];
        if (fillHits > 0) {
          const srcA = fillHits * invSamples * fillOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        if (strokeHits > 0) {
          const srcA = strokeHits * invSamples * strokeOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        alpha[idx] = dst;
      }
    }
  }
  return { png: encodeAlphaPng(pixelWidth, pixelHeight, alpha), pixelWidth, pixelHeight };
}
function isMonochromePaint(value, seenColor) {
  if (value === void 0) return true;
  const norm = String(value).trim().toLowerCase();
  if (norm === "" || norm === "none" || norm === "transparent" || norm === "currentcolor" || norm === "inherit") return true;
  if (norm.startsWith("url(")) return false;
  if (seenColor.value === void 0) {
    seenColor.value = norm;
    return true;
  }
  return seenColor.value === norm;
}
function parseViewBox(raw) {
  if (!raw) return null;
  const nums = parseNumberTokens(raw);
  if (nums.length !== 4 || nums[2] <= 0 || nums[3] <= 0) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}
function normalizeLinecap(raw) {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "butt" || s === "square" ? s : "round";
}
function normalizeLinejoin(raw) {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "miter" || s === "bevel" ? s : "round";
}
function readStaticLiteral(node) {
  const str = readStringLiteral(node);
  if (str !== null) return str;
  const num = readNumericLiteral(node);
  if (num !== null) return num;
  if (node && node.type === "UnaryExpression" && node.operator === "-") {
    const argNum = readNumericLiteral(node.argument);
    if (argNum !== null) return -argNum;
  }
  return null;
}
function unwrapTsExpr(node) {
  let cur = node;
  while (cur && (cur.type === "TSAsExpression" || cur.type === "TSSatisfiesExpression" || cur.type === "TSNonNullExpression" || cur.type === "ParenthesizedExpression")) {
    cur = cur.expression;
  }
  return cur;
}
function parseStaticIconNodeArray(arrayNode, seenColor) {
  const unwrapped = unwrapTsExpr(arrayNode);
  if (!unwrapped || unwrapped.type !== "ArrayExpression" || !Array.isArray(unwrapped.elements)) return null;
  const tuples = [];
  for (const el of unwrapped.elements) {
    if (!el || el.type !== "ArrayExpression" || !Array.isArray(el.elements) || el.elements.length !== 2) return null;
    const tag = readStringLiteral(el.elements[0]);
    const attrsNode = unwrapTsExpr(el.elements[1]);
    if (tag === null || !SUPPORTED_PRIMITIVES.has(tag)) return null;
    if (!attrsNode || attrsNode.type !== "ObjectExpression" || !Array.isArray(attrsNode.properties)) return null;
    const attrs = {};
    for (const prop of attrsNode.properties) {
      if (!isObjectPropertyNode(prop) || prop.computed) return null;
      const key = readKeyName(prop.key);
      const val = readStaticLiteral(prop.value);
      if (key === null || val === null) return null;
      if (UNSUPPORTED_PRESENTATION_ATTRS.has(key)) return null;
      if ((key === "opacity" || key === "fill-opacity" || key === "stroke-opacity") && !isValidUnitOpacity(val)) return null;
      if ((key === "fill" || key === "stroke") && !isMonochromePaint(val, seenColor)) return null;
      if (key === "transform" && parseSvgTransform(val) === null) return null;
      attrs[key] = val;
    }
    tuples.push([tag, attrs]);
  }
  return tuples.length > 0 ? tuples : null;
}
function extractStaticLucideFromScripts(code) {
  const scriptRe = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g;
  let match;
  let found = null;
  const seenColor = {};
  while ((match = scriptRe.exec(code)) !== null) {
    const parsed = parseAstSync(match[1], "icon.ts", { lang: "ts", sourceType: "module" });
    if (!parsed) continue;
    const body = Array.isArray(parsed.program.body) ? parsed.program.body : [];
    for (const stmt of body) {
      const declStmt = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (!declStmt || declStmt.type !== "VariableDeclaration" || !Array.isArray(declStmt.declarations)) continue;
      for (const decl of declStmt.declarations) {
        const id = decl.id;
        const init = unwrapTsExpr(decl.init);
        if (!id || id.type !== "Identifier" || !init) continue;
        if (id.name === "__iconData" && init.type === "ObjectExpression" && Array.isArray(init.properties)) {
          let name;
          let size = 24;
          let viewBox;
          let nodes = null;
          for (const prop of init.properties) {
            if (!isObjectPropertyNode(prop) || prop.computed) continue;
            const key = readKeyName(prop.key);
            if (key === "node") {
              nodes = parseStaticIconNodeArray(prop.value, seenColor);
              if (!nodes) return null;
            } else if (key === "name") {
              const s = readStringLiteral(prop.value);
              if (s !== null) name = s;
            } else if (key === "size") {
              const n = readNumericLiteral(prop.value);
              if (n !== null && n > 0) size = n;
            } else if (key === "viewBox") {
              const vb = parseViewBox(readStringLiteral(prop.value) ?? void 0);
              if (vb) viewBox = vb;
            }
          }
          if (nodes) {
            return { name, size, viewBox, nodes, lucideDataExport: true };
          }
        } else if ((id.name === "iconNode" || id.name === "__iconNode") && init.type === "ArrayExpression") {
          const nodes = parseStaticIconNodeArray(init, seenColor);
          if (!nodes) return null;
          found = { size: 24, nodes, lucideDataExport: false };
        }
      }
    }
  }
  return found;
}
function isIgnorableSvelteNode(node) {
  return node.type === "Comment" || node.type === "Text" && String(node.data ?? "").trim() === "";
}
function staticTextAttr(attr) {
  if (attr.type !== "Attribute") return null;
  if (attr.value === true) return "";
  if (Array.isArray(attr.value)) {
    if (attr.value.length === 0) return "";
    if (attr.value.length === 1 && attr.value[0]?.type === "Text") return String(attr.value[0].data);
    return null;
  }
  if (attr.value && typeof attr.value === "object" && "type" in attr.value && attr.value.type === "Text") return String(attr.value.data);
  return null;
}
function extractStaticMonochromeIcon(code, filename) {
  if ((code.includes("__iconData") || code.includes("iconNode")) && /<Icon\b/.test(code) && !code.includes("<svg")) {
    const lucide = extractStaticLucideFromScripts(code);
    if (!lucide) return null;
    for (const [tag, attrs] of lucide.nodes) {
      if (nodeToSubpaths(tag, attrs) === null) return null;
    }
    const nameMatch = /<Icon\b[^>]*\bname=["']([^"']+)["']/.exec(code);
    const viewBox2 = lucide.viewBox ?? [0, 0, lucide.size, lucide.size];
    return {
      name: lucide.name ?? nameMatch?.[1],
      viewBox: viewBox2,
      defaultWidth: lucide.size,
      defaultHeight: lucide.size,
      defaultFill: "none",
      defaultStroke: "currentColor",
      defaultStrokeWidth: 2,
      defaultStrokeLinecap: "round",
      defaultStrokeLinejoin: "round",
      nodes: lucide.nodes,
      lucideDataExport: lucide.lucideDataExport
    };
  }
  if (!code.includes("<svg") || code.includes("<style")) return null;
  let ast;
  try {
    ast = svelteCompiler().parse(code, { filename, modern: true });
  } catch {
    return null;
  }
  const topNodes = (ast.fragment?.nodes ?? []).filter((n) => !isIgnorableSvelteNode(n));
  if (topNodes.length !== 1 || topNodes[0]?.type !== "RegularElement" || topNodes[0]?.name !== "svg") return null;
  const svgEl = topNodes[0];
  const rootAttrs = {};
  for (const attr of svgEl.attributes ?? []) {
    if (attr.type === "SpreadAttribute" || !attr.name) continue;
    const text = staticTextAttr(attr);
    if (text === null) continue;
    if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return null;
    rootAttrs[attr.name] = text;
  }
  const viewBox = parseViewBox(rootAttrs.viewBox);
  if (!viewBox) return null;
  const seenColor = {};
  const defaultFill = rootAttrs.fill ?? "currentColor";
  const defaultStroke = rootAttrs.stroke ?? "none";
  if (!isMonochromePaint(defaultFill, seenColor) || !isMonochromePaint(defaultStroke, seenColor)) return null;
  const defaultStrokeWidth = rootAttrs["stroke-width"] !== void 0 ? Number(rootAttrs["stroke-width"]) : defaultStroke !== "none" ? 2 : 0;
  if (!Number.isFinite(defaultStrokeWidth)) return null;
  const defaultStrokeLinecap = normalizeLinecap(rootAttrs["stroke-linecap"] ?? "butt");
  const defaultStrokeLinejoin = normalizeLinejoin(rootAttrs["stroke-linejoin"] ?? "miter");
  const defaultWidth = Number(rootAttrs.width) > 0 ? Number(rootAttrs.width) : viewBox[2];
  const defaultHeight = Number(rootAttrs.height) > 0 ? Number(rootAttrs.height) : viewBox[3];
  const nodes = [];
  const walk = (children, inherited) => {
    for (const child of children) {
      if (child.type === "Comment") continue;
      if (child.type === "Text") {
        if (String(child.data).trim() !== "") return false;
        continue;
      }
      if (child.type !== "RegularElement") return false;
      const tag = String(child.name);
      if (IGNORED_META_TAGS.has(tag)) continue;
      const attrs = { ...inherited };
      for (const attr of child.attributes ?? []) {
        const val = staticTextAttr(attr);
        if (val === null || !attr.name) return false;
        if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return false;
        if ((attr.name === "opacity" || attr.name === "fill-opacity" || attr.name === "stroke-opacity") && !isValidUnitOpacity(val)) return false;
        if ((attr.name === "fill" || attr.name === "stroke") && !isMonochromePaint(val, seenColor)) return false;
        if (attr.name === "transform") {
          if (parseSvgTransform(val) === null) return false;
          attrs.transform = inherited.transform ? `${inherited.transform} ${val}` : val;
        } else {
          attrs[attr.name] = val;
        }
      }
      if (tag === "g") {
        if (!walk(child.fragment?.nodes ?? [], attrs)) return false;
        continue;
      }
      if (!SUPPORTED_PRIMITIVES.has(tag)) return false;
      if ((child.fragment?.nodes ?? []).some((n) => !isIgnorableSvelteNode(n))) {
        return false;
      }
      if (nodeToSubpaths(tag, attrs) === null) return false;
      nodes.push([tag, attrs]);
    }
    return true;
  };
  if (!walk(svgEl.fragment?.nodes ?? [], {}) || nodes.length === 0) return null;
  return {
    viewBox,
    defaultWidth,
    defaultHeight,
    defaultFill,
    defaultStroke,
    defaultStrokeWidth,
    defaultStrokeLinecap,
    defaultStrokeLinejoin,
    nodes
  };
}
function tryRasterizeIconComponent(code, filename, options) {
  const icon = extractStaticMonochromeIcon(code, filename);
  if (!icon) return null;
  const pixelSize = clampPixelSize(options.pixelSize);
  const digestInput = JSON.stringify({
    v: 1,
    pixelSize,
    viewBox: icon.viewBox,
    defaultFill: icon.defaultFill,
    defaultStroke: icon.defaultStroke,
    defaultStrokeWidth: icon.defaultStrokeWidth,
    defaultStrokeLinecap: icon.defaultStrokeLinecap,
    defaultStrokeLinejoin: icon.defaultStrokeLinejoin,
    nodes: icon.nodes
  });
  const hash2 = createHash("sha256").update(digestInput).digest("hex").slice(0, 16);
  const iconsDir = join5(options.cacheDir, "icons");
  const assetPath = join5(iconsDir, `icon_${hash2}@3x.png`);
  let cacheHit = false;
  if (!options.resetCache && existsSync2(assetPath)) {
    cacheHit = true;
  } else {
    mkdirSync(iconsDir, { recursive: true });
    const { png } = rasterizeMonochromeIcon(icon, pixelSize);
    writeFileSync(assetPath, png);
  }
  const viewBoxStr = icon.viewBox.join(" ");
  const moduleScript = icon.lucideDataExport ? [
    `<script module lang="ts">`,
    `  export const __iconData = ${JSON.stringify({ ...icon.name ? { name: icon.name } : {}, size: icon.defaultWidth, node: icon.nodes })};`,
    `  export const __iconNode = __iconData.node;`,
    `</script>`
  ] : [];
  const generated = [
    ...moduleScript,
    `<script lang="ts">`,
    `  import { RasterIcon } from "expo-svelte/core";`,
    `  import asset from ${JSON.stringify(assetPath)};`,
    `  let props = $props();`,
    `  const iconNode = ${icon.lucideDataExport ? "__iconData.node" : JSON.stringify(icon.nodes)};`,
    `</script>`,
    `<RasterIcon`,
    `  {asset}`,
    `  {iconNode}`,
    ...icon.name ? [`  name=${JSON.stringify(icon.name)}`] : [],
    `  viewBox=${JSON.stringify(viewBoxStr)}`,
    `  defaultWidth={${icon.defaultWidth}}`,
    `  defaultHeight={${icon.defaultHeight}}`,
    `  defaultFill=${JSON.stringify(icon.defaultFill)}`,
    `  defaultStroke=${JSON.stringify(icon.defaultStroke)}`,
    `  defaultStrokeWidth={${icon.defaultStrokeWidth}}`,
    `  defaultStrokeLinecap=${JSON.stringify(icon.defaultStrokeLinecap)}`,
    `  defaultStrokeLinejoin=${JSON.stringify(icon.defaultStrokeLinejoin)}`,
    `  {...props}`,
    `/>`,
    ``
  ].join("\n");
  return { code: generated, assetPath, hash: hash2, cacheHit };
}
var LUCIDE_NON_ICON_EXPORTS = /* @__PURE__ */ new Set([
  "Icon",
  "icons",
  "defaultAttributes",
  "getLucideContext",
  "setLucideContext"
]);
var lucideMapCache = /* @__PURE__ */ new Map();
function loadLucideExportMap(projectRoot) {
  const cached = lucideMapCache.get(projectRoot);
  if (cached !== void 0) return cached;
  let pkgDist;
  try {
    const req = createRequire4(join5(projectRoot, "package.json"));
    const mainEntry = req.resolve("@lucide/svelte");
    pkgDist = dirname4(mainEntry);
  } catch {
    lucideMapCache.set(projectRoot, null);
    return null;
  }
  const map = /* @__PURE__ */ new Map();
  const exportRe = /export\s*\{[\s\S]*?\bdefault\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*['"](?:\.\.?\/icons\/|\.\/)([a-z0-9-]+)\.(?:svelte|js)['"]/g;
  for (const rel of ["icons/index.js", "aliases/aliases.js", "aliases/prefixed.js", "aliases/suffixed.js"]) {
    const file = join5(pkgDist, rel);
    if (!existsSync2(file)) continue;
    try {
      const content = readFileSync3(file, "utf8");
      exportRe.lastIndex = 0;
      let m;
      while ((m = exportRe.exec(content)) !== null) {
        map.set(m[1], m[2]);
      }
    } catch {
    }
  }
  const result = map.size > 0 ? map : null;
  lucideMapCache.set(projectRoot, result);
  return result;
}
function fallbackLucideSlug(name) {
  if (LUCIDE_NON_ICON_EXPORTS.has(name) || !/^[A-Z]/.test(name)) return null;
  let stem = name;
  if (stem.startsWith("Lucide") && stem.length > 6 && /^[A-Z]/.test(stem[6])) stem = stem.slice(6);
  if (stem.endsWith("Icon") && stem.length > 4) stem = stem.slice(0, -4);
  return stem.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/([a-zA-Z])(\d)/g, (full, a, d, offset, str) => a === "x" && offset > 0 && /\d/.test(str[offset - 1]) ? full : `${a}-${d}`).toLowerCase();
}
function rewriteLucideBarrelImports(code, id, projectRoot, explicitMap) {
  if (!code.includes("@lucide/svelte")) return null;
  const parsed = parseAstSync(code, id, { sourceType: "module", projectRoot });
  if (!parsed) return null;
  const iconMap = explicitMap !== void 0 ? explicitMap : loadLucideExportMap(projectRoot);
  const replacements = [];
  walkAst(parsed.program, (node) => {
    if (node.type !== "ImportDeclaration") return;
    const src = readStringLiteral(node.source);
    if (src !== "@lucide/svelte" && src !== "@lucide/svelte/icons") return;
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers : [];
    if (node.importKind === "type" || specifiers.length === 0 || node.start == null || node.end == null) return;
    const rewrittenLines = [];
    const remainingSpecs = [];
    for (const spec of specifiers) {
      if (spec.type !== "ImportSpecifier") return;
      if (spec.importKind === "type") {
        const imported2 = readKeyName(spec.imported);
        const localNode2 = spec.local;
        const local2 = localNode2 && typeof localNode2.name === "string" ? localNode2.name : null;
        if (!imported2 || !local2) return;
        remainingSpecs.push(imported2 === local2 ? `type ${local2}` : `type ${imported2} as ${local2}`);
        continue;
      }
      const imported = readKeyName(spec.imported);
      const localNode = spec.local;
      const local = localNode && typeof localNode.name === "string" ? localNode.name : null;
      if (!imported || !local) return;
      const slug = iconMap ? iconMap.get(imported) ?? null : fallbackLucideSlug(imported);
      if (slug) {
        rewrittenLines.push(`import ${local} from ${JSON.stringify(`@lucide/svelte/icons/${slug}`)};`);
      } else {
        remainingSpecs.push(imported === local ? local : `${imported} as ${local}`);
      }
    }
    if (rewrittenLines.length === 0) return;
    if (remainingSpecs.length > 0) {
      rewrittenLines.push(`import { ${remainingSpecs.join(", ")} } from ${JSON.stringify(src)};`);
    }
    replacements.push({ start: node.start, end: node.end, text: rewrittenLines.join("\n") });
  });
  if (replacements.length === 0) return null;
  replacements.sort((a, b) => b.start - a.start);
  let out = code;
  for (const rep of replacements) {
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  return out;
}

// src/vite-native/transform.ts
var SVELTE_OR_SPECIAL_ID_RE = /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;
function sha256Short(...parts) {
  const h = createHash2("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}
var cachedSvelteFingerprint;
function svelteCompilerFingerprint() {
  if (cachedSvelteFingerprint !== void 0) return cachedSvelteFingerprint;
  const h = createHash2("sha256");
  const compiler2 = svelteCompiler();
  h.update(`svelte:${compiler2.VERSION ?? "unknown"}\0`);
  const pkgJsonPath = join6(packageRoot, "package.json");
  if (existsSync3(pkgJsonPath)) {
    const pkg = JSON.parse(readFileSync4(pkgJsonPath, "utf8"));
    h.update(`expo-svelte:${pkg.version ?? "unknown"}\0`);
  }
  const watched = [
    "lower.ts",
    "lower-html.ts",
    "compile-options.ts",
    "css/scoped.ts",
    "css/convert.ts",
    "css/properties.ts",
    "css/table.ts",
    "css/values.ts"
  ];
  for (const rel of watched) {
    const full = join6(sourceDirectory, rel);
    if (existsSync3(full)) {
      const st = statSync(full);
      h.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}\0`);
    }
  }
  cachedSvelteFingerprint = h.digest("hex").slice(0, 16);
  return cachedSvelteFingerprint;
}
function readDiskCache(dir, key, reset) {
  if (reset) return void 0;
  const file = join6(dir, `${key}.json`);
  if (!existsSync3(file)) return void 0;
  try {
    return JSON.parse(readFileSync4(file, "utf8"));
  } catch {
    return void 0;
  }
}
function writeDiskCache(dir, key, entry) {
  try {
    mkdirSync2(dir, { recursive: true });
    writeFileSync2(join6(dir, `${key}.json`), JSON.stringify(entry));
  } catch {
  }
}
function composeMaps(maps) {
  const present = maps.filter((m) => m != null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return remapping(present.slice().reverse(), () => null);
}
function createSvelteTransformPlugins(options, native) {
  const svelteCacheDir = join6(native.cacheDir, "svelte");
  let rendererChecked = false;
  let cachedPrefixCss;
  let cachedPrefixMtime = -1;
  const readPrefixCss = () => {
    if (!options.css) return void 0;
    const entry = join6(options.root, options.css);
    if (!existsSync3(entry)) return void 0;
    try {
      const mtime = statSync(entry).mtimeMs;
      if (cachedPrefixCss !== void 0 && mtime === cachedPrefixMtime) return cachedPrefixCss;
      cachedPrefixCss = readFileSync4(entry, "utf8");
      cachedPrefixMtime = mtime;
      return cachedPrefixCss;
    } catch {
      return void 0;
    }
  };
  const sveltePlugin = {
    name: "expo-svelte:transform-svelte",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: SVELTE_OR_SPECIAL_ID_RE, exclude: [/^\0/] }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        let code = rawCode;
        const maps = [];
        let changed = false;
        if (isRemoteModule(id)) {
          kitRoot(`${id} is a remote function module (\`*.remote.ts\`), which`);
          code = transformRemoteModule(code, id, options.root);
          return { code, map: null, moduleType: "js" };
        }
        const globals = kitGlobalsImport(id);
        if (globals) {
          code += globals;
          changed = true;
        }
        if (id.replaceAll("\\", "/").endsWith("react-native-quick-crypto/src/index.ts") && code.includes("module.exports")) {
          code = code.replace(/\/\/ Additional exports for CommonJS compatibility[\s\S]*$/m, "");
          changed = true;
        }
        if (id.endsWith(".svelte")) {
          if (!rendererChecked) {
            assertCustomRenderer("The Vite native transformer of expo-svelte");
            rendererChecked = true;
          }
          let svelteSource = code;
          let rasterized = false;
          if (options.rasterizeSvgPackages.length > 0 && matchesPackage(id, options.rasterizeSvgPackages)) {
            const hit = tryRasterizeIconComponent(code, id, {
              cacheDir: native.cacheDir,
              pixelSize: options.rasterizeIconSize,
              resetCache: native.resetCache
            });
            if (hit) {
              svelteSource = hit.code;
              rasterized = true;
            }
          }
          const effectiveLowerPackages = options.rasterizeSvgPackages.length > 0 ? [...options.lowerPackages, ...options.rasterizeSvgPackages] : options.lowerPackages;
          const useHtml = lowersHtml(id, effectiveLowerPackages);
          const prefixCss = !rasterized && svelteSource.includes("<style") ? readPrefixCss() : void 0;
          if (prefixCss !== void 0 && options.css) this.addWatchFile(join6(options.root, options.css));
          const svelteKey = sha256Short(
            "svelte-v1",
            svelteCompilerFingerprint(),
            native.dev ? "dev" : "prod",
            options.runes ? "r1" : "r0",
            options.async ? "a1" : "a0",
            useHtml ? "h1" : "h0",
            options.htmlImage ? "i1" : "i0",
            options.continuousCorners ? "c1" : "c0",
            rasterized ? "rast" : "norm",
            prefixCss ?? "",
            id,
            svelteSource
          );
          const cached = readDiskCache(svelteCacheDir, svelteKey, native.resetCache);
          if (cached) {
            if (native.dev && cached.warnings) {
              for (const msg of cached.warnings) console.warn(msg);
            }
            return { code: cached.code, map: cached.map, moduleType: "js" };
          }
          const warnings = [];
          let original;
          let compiled;
          try {
            let lowered = svelteSource;
            if (!rasterized) {
              const lowering = lowerWithMap(svelteSource, {
                filename: id,
                html: useHtml,
                htmlImage: options.htmlImage,
                prefixCss,
                continuousCorners: options.continuousCorners,
                warn: (msg) => {
                  warnings.push(msg);
                  if (native.dev) console.warn(msg);
                }
              });
              lowered = lowering.code;
              original = lowering.original;
            }
            compiled = svelteCompiler().compile(lowered, componentOptions(id, options.runes, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, original);
          }
          if (compiled.css?.code.trim()) {
            const msg = `${id}: unhandled <style> block left over after lowering (dropped on native)`;
            warnings.push(msg);
            if (native.dev) console.warn(msg);
          }
          code = compiled.js.code;
          if (compiled.js.map) maps.push(compiled.js.map);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, svelteKey, {
            code,
            map: composedMap,
            ...warnings.length > 0 ? { warnings } : {}
          });
          return { code, map: composedMap, moduleType: "js" };
        }
        if (/\.svelte\.[jt]s$/.test(id)) {
          const modKey = sha256Short(
            "svelte-mod-v1",
            svelteCompilerFingerprint(),
            native.dev ? "dev" : "prod",
            options.async ? "a1" : "a0",
            id,
            code
          );
          const cached = readDiskCache(svelteCacheDir, modKey, native.resetCache);
          if (cached) {
            return { code: cached.code, map: cached.map, moduleType: "js" };
          }
          let typeMap;
          if (id.endsWith(".ts")) {
            const stripped = stripTypeScriptFast(id, code, options.root);
            code = stripped.code;
            if (stripped.map) {
              maps.push(stripped.map);
              typeMap = new TraceMap(stripped.map);
            }
          }
          let compiled;
          try {
            compiled = svelteCompiler().compileModule(code, moduleOptions(id, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, (line, column) => {
              if (!typeMap) return { line, column };
              const orig = originalPositionFor(typeMap, { line, column });
              return orig.line === null || orig.column === null ? void 0 : { line: orig.line, column: orig.column };
            });
          }
          code = compiled.js.code;
          if (compiled.js.map) maps.push(compiled.js.map);
          const composedMap = composeMaps(maps);
          writeDiskCache(svelteCacheDir, modKey, { code, map: composedMap });
          return { code, map: composedMap, moduleType: "js" };
        }
        return changed ? { code, map: composeMaps(maps) } : null;
      }
    }
  };
  const litePlugin = {
    name: "expo-svelte:react-native-lite",
    transform: {
      filter: { id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/] }, code: { include: /['"]react-native['"]/ } },
      handler(rawCode, rawId) {
        if (!isLiteOrigin(rawId.split("?")[0])) return null;
        const code = rawCode.replace(/(\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)(['"])react-native\2/g, `$1"${LITE_REACT_NATIVE}"`);
        return code === rawCode ? null : { code, map: null };
      }
    }
  };
  const rewriteLucideEnabled = options.rasterizeSvgPackages.includes("@lucide/svelte") || options.lowerPackages.includes("@lucide/svelte");
  const lucideBarrelPlugin = rewriteLucideEnabled ? {
    name: "expo-svelte:transform-lucide-imports",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/, /[\\/]node_modules[\\/]@lucide[\\/]svelte[\\/]/] },
        code: { include: /@lucide\/svelte/ }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0];
        const rewritten = rewriteLucideBarrelImports(rawCode, id, options.root);
        if (rewritten === null) return null;
        return { code: rewritten, map: null };
      }
    }
  } : null;
  return [sveltePlugin, ...native.treeShakeReactNativeImports ? [litePlugin] : [], ...lucideBarrelPlugin ? [lucideBarrelPlugin] : []];
}

// src/vite-native/virtual.ts
import { resolve as resolve3 } from "node:path";
function generateVirtualRoutes(options) {
  const routesRoot = resolve3(options.root, "src/routes");
  const tree = buildTree(routeFilesSync(routesRoot, { lab: options.lab }));
  const code = (file) => `require(${JSON.stringify(resolve3(routesRoot, file))}).default`;
  return `export const variant = ${JSON.stringify(options.variant)};
export const lab = ${options.lab};
export const tree = ${serializeRouteTree(tree, code)};
`;
}
function generateVirtualHooks(options) {
  const file = hooksFile(options.root);
  if (file === void 0) {
    return `import { registerHooks } from "expo-svelte/app";
registerHooks({});
`;
  }
  return `import { registerHooks } from "expo-svelte/app";
import * as hooks from ${JSON.stringify(file)};
registerHooks(hooks);
`;
}
function generateVirtualEntry(options, dev) {
  const polyfills = `import "@react-native/js-polyfills/console.js";
import "@react-native/js-polyfills/error-guard.js";
`;
  const prelude = `${polyfills}import { createFabricApp, remountSurfaces } from "expo-svelte/app";
import "expo-svelte/hooks";
`;
  const hot = dev ? `if (import.meta.hot) import.meta.hot.accept(() => remountSurfaces());
` : "";
  if (options.customRoot) {
    const rootComp = resolve3(options.root, options.customRoot);
    return `${prelude}import App from ${JSON.stringify(rootComp)};
createFabricApp(App, {});
${hot}`;
  }
  const routesRoot = resolve3(options.root, "src/routes");
  const layout = resolve3(routesRoot, findRootLayoutFile(routesRoot));
  return `${prelude}import App from ${JSON.stringify(layout)};
import { tree } from "expo-svelte/routes";
createFabricApp(App, { tree });
${hot}`;
}
function generateVirtualPublicEnv(env) {
  const lines = Object.entries(env).filter(([key]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`);
  return lines.length > 0 ? `${lines.join("\n")}
` : "export {};\n";
}
function expoCryptoShimSource() {
  return `import QuickCrypto from "react-native-quick-crypto";
export const CryptoDigestAlgorithm = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
  MD2: "MD2",
  MD4: "MD4",
  MD5: "MD5",
};
export const CryptoEncoding = { HEX: "hex", BASE64: "base64" };
export function randomUUID() { return QuickCrypto.randomUUID(); }
export function getRandomBytes(byteCount) { return new Uint8Array(QuickCrypto.randomBytes(byteCount)); }
export async function getRandomBytesAsync(byteCount) { return getRandomBytes(byteCount); }
export function getRandomValues(typedArray) { return QuickCrypto.getRandomValues(typedArray); }
export async function digestStringAsync(algorithm, data, options = {}) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const enc = options.encoding === "base64" ? "base64" : "hex";
  return QuickCrypto.createHash(alg).update(data, "utf8").digest(enc);
}
export async function digest(algorithm, data) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const bytes = QuickCrypto.createHash(alg).update(new Uint8Array(data)).digest();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
`;
}

// src/vite-native/adapter.ts
function svelteAdapter(options) {
  const js = (code) => ({ code, map: null, moduleType: "js" });
  return {
    ...createSvelteResolver(options),
    name: "expo-svelte",
    trustsSideEffects: true,
    cacheKey: JSON.stringify([svelteCompilerFingerprint(), options]),
    extensions: () => SVELTE_EXTENSIONS,
    virtualEntry: (native) => native.entryFile ? `import ${JSON.stringify(resolve4(native.root, native.entryFile))};
` : generateVirtualEntry(options, native.dev),
    hmrClientPath: (native) => native.dev ? sourceFile("runtime/vite-hmr-client.ts") : void 0,
    stubMessage: (name) => `${name} is not in this app (APP_VARIANT=${options.variant})`,
    async load(id, native) {
      if (id === VIRTUAL_ROUTES) return js(generateVirtualRoutes(options));
      if (id === VIRTUAL_HOOKS) return js(generateVirtualHooks(options));
      if (id === VIRTUAL_ENV_PUBLIC) return js(generateVirtualPublicEnv(native.publicEnv));
      if (id === VIRTUAL_EXPO_CRYPTO) return js(expoCryptoShimSource());
      if (id === VIRTUAL_CLASSES && options.css) {
        const { file } = await buildClasses({
          root: options.root,
          css: options.css,
          variant: options.variant,
          includeUnsupported: native.dev,
          continuousCorners: options.continuousCorners
        });
        return { code: readFileSync5(file, "utf8"), map: null, moduleType: "ts" };
      }
      return null;
    },
    transformPlugins: (native) => createSvelteTransformPlugins(options, native),
    onFileEvent(_event, file, _native, { hasModule, invalidate }) {
      const path = file.replaceAll("\\", "/");
      const refresh = (id) => {
        if (hasModule(id)) invalidate(id);
      };
      if (path.includes("/src/routes/")) refresh(VIRTUAL_ROUTES);
      if (/\/src\/hooks\.mobile\.[jt]s$/.test(path)) refresh(VIRTUAL_HOOKS);
      const mayUseClasses = /\.(?:svelte|ts)$/.test(path) && existsSync4(file) && /\bclass\b/.test(readFileSync5(file, "utf8"));
      if (path.endsWith(".css") || mayUseClasses) refresh(VIRTUAL_CLASSES);
    }
  };
}

// src/vite-native/bundler.ts
async function setUp(input, command) {
  const root = resolve5(input.root ?? process.cwd());
  const user = input.loadViteConfig === false ? { alias: {}, define: {}, nativePlugins: [] } : await loadUserConfig(root, command);
  const options = resolveSvelteOptions({ ...mergeUserViteConfig(input, user), root });
  const plugins = [.../* @__PURE__ */ new Set([...user.nativePlugins, ...input.plugins ?? []])];
  return {
    root,
    entryFile: input.entryFile,
    env: input.env,
    resetCache: input.resetCache,
    cacheDir: input.cacheDir ?? join7(root, ".expo-svelte/cache"),
    stubbedPackages: options.stubbedPackages,
    stubbedFiles: options.stubbedFiles,
    stubbedDirectories: options.stubbedDirectories,
    resolve: { mainFields: ["react-native", "browser", "module", "main"] },
    adapter: svelteAdapter(options),
    // The app's other plugins are SvelteKit's and Tailwind's, for the web.
    loadViteConfig: { alias: user.alias, define: user.define, plugins }
  };
}
async function buildNativeBundle(input) {
  const shared = await setUp(input, input.dev ? "serve" : "build");
  const { platform, dev, bundleOutput, sourcemapOutput, assetsDest, assetCatalogDest, bytecode, minify, keepJs, report } = input;
  const { buildNativeBundle: build } = await import("@alfayez-dev/vite-native/bundler");
  return build({
    ...shared,
    outDir: input.outDir ?? join7(shared.root, ".expo-svelte/dist", platform),
    ...{ platform, dev, bundleOutput, sourcemapOutput, assetsDest, assetCatalogDest, bytecode, minify, keepJs, report }
  });
}
async function startNativeDevServer(input = {}) {
  const shared = await setUp(input, "serve");
  const { port, host, platforms, onDeviceLog, devMiddleware } = input;
  const { startNativeDevServer: start } = await import("@alfayez-dev/vite-native/server");
  return start({ ...shared, port, host: host ?? true, platforms, onDeviceLog, devMiddleware });
}

export {
  buildNativeBundle,
  startNativeDevServer
};

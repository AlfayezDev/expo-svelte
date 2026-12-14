var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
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

// src/package-root.ts
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
function findPackageRoot(from) {
  for (let directory = from; ; directory = dirname(directory)) {
    if (existsSync(join(directory, "package.json"))) return directory;
    if (dirname(directory) === directory) throw new Error(`No package.json above ${from}: the package's files moved`);
  }
}
function sourceFile(path) {
  const file = resolve(sourceDirectory, path);
  if (!existsSync(file)) throw new Error(`${file} is not in the package: the Node-side code names a source file that is missing`);
  return file;
}
var packageRoot, sourceDirectory;
var init_package_root = __esm({
  "src/package-root.ts"() {
    "use strict";
    packageRoot = findPackageRoot(import.meta.dirname);
    sourceDirectory = join(packageRoot, "src");
  }
});

// src/compile-options.ts
import { realpathSync } from "node:fs";
import { sep } from "node:path";
function runesDefaultEnabled(env = process.env) {
  return !/^(?:0|false|off|no)$/i.test(env[RUNES_ENVIRONMENT_VARIABLE]?.trim() ?? "");
}
function asyncEnabled(env = process.env) {
  return /^(?:1|true|on|yes)$/i.test(env[ASYNC_ENVIRONMENT_VARIABLE]?.trim() ?? "");
}
function isLibrarySource(filename) {
  if (filename.startsWith(ownSources)) return true;
  if (!IN_NODE_MODULES.test(filename)) return false;
  try {
    return realpathSync(filename).startsWith(ownSources);
  } catch {
    return false;
  }
}
function runesOption(filename, enabled = runesDefaultEnabled()) {
  if (isLibrarySource(filename)) return true;
  if (!enabled || IN_NODE_MODULES.test(filename)) return void 0;
  return true;
}
function lowersHtml(filename) {
  return !IN_NODE_MODULES.test(filename) && !isLibrarySource(filename);
}
function componentOptions(filename, enabled = runesDefaultEnabled(), async = asyncEnabled()) {
  return {
    filename,
    dev: false,
    css: "external",
    runes: runesOption(filename, enabled),
    experimental: { customRenderer: CUSTOM_RENDERER, ...async ? { async: true } : {} }
  };
}
function moduleOptions(filename, async = asyncEnabled()) {
  return { filename, dev: false, generate: "client", ...async ? { experimental: { async: true } } : {} };
}
function webDynamicCompileOptions(app, enabled = true) {
  return async (data) => {
    const own2 = isLibrarySource(data.filename) || data.compileOptions.runes === void 0 && runesOption(data.filename, enabled) === true;
    const theirs = await app?.(data);
    return own2 ? { runes: true, ...theirs } : theirs;
  };
}
function withWebRunes(kit, enabled = true) {
  const app = kit?.dynamicCompileOptions;
  return { ...kit, dynamicCompileOptions: webDynamicCompileOptions(app, enabled) };
}
function withWebAsync(kit, enabled) {
  if (!enabled) return kit;
  return { ...kit, compilerOptions: { ...kit?.compilerOptions, experimental: { async: true, ...kit?.compilerOptions?.experimental } } };
}
var RUNES_ENVIRONMENT_VARIABLE, runesEnvironment, ASYNC_ENVIRONMENT_VARIABLE, asyncEnvironment, IN_NODE_MODULES, ownSources, CUSTOM_RENDERER;
var init_compile_options = __esm({
  "src/compile-options.ts"() {
    "use strict";
    init_package_root();
    RUNES_ENVIRONMENT_VARIABLE = "EXPO_SVELTE_RUNES";
    runesEnvironment = (runes) => runes === void 0 ? {} : { [RUNES_ENVIRONMENT_VARIABLE]: runes ? "1" : "0" };
    ASYNC_ENVIRONMENT_VARIABLE = "EXPO_SVELTE_ASYNC";
    asyncEnvironment = (enabled) => enabled === void 0 ? {} : { [ASYNC_ENVIRONMENT_VARIABLE]: enabled ? "1" : "0" };
    IN_NODE_MODULES = /(?:^|[\\/])node_modules[\\/]/;
    ownSources = sourceDirectory + sep;
    CUSTOM_RENDERER = "expo-svelte/renderer";
  }
});

// src/route-tree.ts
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
      const relative8 = source.directory.slice(tabs.directory.length);
      let groups = 0;
      while (groups < relative8.length && isGroup(relative8[groups])) groups++;
      if (groups === relative8.length) {
        const isPage = pages.get(source.key) === source;
        if (isPage || navigators.has(source.key)) throw new Error(`${source.path}: a ${isPage ? "page" : "navigator layout"} directly under a tabs layout has no pane to show in; move it into a pane directory`);
        continue;
      }
      const key = relative8[groups];
      const directory = tabs.directory.concat(relative8.slice(0, groups + 1));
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
var PAGE, LAYOUT, isGroup, pathOf, staticSegments;
var init_route_tree = __esm({
  "src/route-tree.ts"() {
    "use strict";
    PAGE = "+mobile.svelte";
    LAYOUT = "+layout.mobile.svelte";
    isGroup = (segment) => segment.startsWith("(");
    pathOf = (directory) => `/${directory.filter((segment) => !isGroup(segment)).join("/")}`;
    staticSegments = (path) => path.split("/").filter((part) => part !== "" && !part.startsWith("[")).length;
  }
});

// src/variant.ts
var DEFAULT_VARIANT, variantName, labIncludedFor, routesTableFile, classesTableFile;
var init_variant = __esm({
  "src/variant.ts"() {
    "use strict";
    DEFAULT_VARIANT = "app";
    variantName = (env = process.env) => env.APP_VARIANT || DEFAULT_VARIANT;
    labIncludedFor = (variant) => variant !== "production";
    routesTableFile = (variant) => `routes.${variant.replace(/[^A-Za-z0-9_-]/g, "_")}.ts`;
    classesTableFile = (variant) => `classes.${variant.replace(/[^A-Za-z0-9_-]/g, "_")}.ts`;
  }
});

// src/watch-tree.ts
var init_watch_tree = __esm({
  "src/watch-tree.ts"() {
    "use strict";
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
var Refusal, refuse, pushIsOn;
var init_config = __esm({
  "src/push/config.ts"() {
    "use strict";
    init_common();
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
import { readFileSync, realpathSync as realpathSync2 } from "node:fs";
import { isAbsolute, join as join2, relative, sep as sep2 } from "node:path";
function vendoredImport(request) {
  for (const vendored of vendoredPackages) {
    if (request === vendored.name) return { vendored, subpath: "" };
    if (request.startsWith(`${vendored.name}/`)) return { vendored, subpath: request.slice(vendored.name.length + 1) };
  }
  return void 0;
}
function vendorSpellings(root) {
  let found = spellings.get(root);
  if (found === void 0) {
    found = [.../* @__PURE__ */ new Set([vendorDirectory(root), real(vendorDirectory(root))])];
    spellings.set(root, found);
  }
  return found;
}
function vendoredFileAs(path, root = packageRoot) {
  for (const directory of vendorSpellings(root)) {
    const relativePath = relative(directory, path);
    if (relativePath !== "" && !relativePath.startsWith("..") && !isAbsolute(relativePath)) {
      const inside = relativePath.split(sep2).join("/");
      if (vendoredPackages.some((vendored) => inside === vendored.name || inside.startsWith(`${vendored.name}/`))) return inside;
    }
  }
  return void 0;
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
var vendoredPackages, vendoredNames, optionalPackages, alwaysLinkedPackages, vendoredPackage, vendorDirectory, vendoredRoot, real, spellings;
var init_vendored = __esm({
  "src/vendored.ts"() {
    "use strict";
    init_optional_libraries();
    init_package_root();
    vendoredPackages = [
      // The optional view libraries (`optional-libraries.ts`).
      ...optionalLibraries,
      {
        name: "react-native-nitro-modules",
        version: "0.37.2",
        android: { packageImportPath: "import com.margelo.nitro.NitroModulesPackage;", packageInstance: "new NitroModulesPackage()" },
        ios: { podspec: "NitroModules.podspec" }
      },
      {
        name: "react-native-mmkv",
        version: "4.3.2",
        android: { packageImportPath: "import com.margelo.nitro.mmkv.NitroMmkvPackage;", packageInstance: "new NitroMmkvPackage()" },
        ios: { podspec: "NitroMmkv.podspec" }
      },
      {
        // The base64 module quick-crypto and its Buffer ask for: pure C++ TurboModule in 3.x (no Gradle/Java ReactPackage).
        name: "react-native-quick-base64",
        version: "3.0.3",
        android: {
          packageImportPath: null,
          packageInstance: null,
          cmakeListsPath: "android/generated/jni/CMakeLists.txt",
          cxxModule: { cmakeListsModuleName: "react-native-quick-base64", cmakeListsPath: "android/CMakeLists.txt", headerName: "QuickBase64Impl" },
          isPureCxxDependency: true
        },
        ios: { podspec: "react-native-quick-base64.podspec" }
      },
      {
        // `crypto` and `crypto.subtle`: a Nitro module over OpenSSL (and libsodium, when the plugin's `sodiumEnabled` is on). It links the vendored Nitro runtime by its project name and pod.
        name: "react-native-quick-crypto",
        version: "1.1.11",
        android: { packageImportPath: "import com.margelo.nitro.quickcrypto.QuickCryptoPackage;", packageInstance: "new QuickCryptoPackage()" },
        ios: { podspec: "QuickCrypto.podspec" }
      },
      {
        // The `Intl` constructors Hermes lacks: a pure C++ TurboModule (no view, no module class: the `ReactPackage` is empty), so Android adds its CMake module to the app's build.
        name: "hermes-intl",
        version: "0.5.0",
        android: { packageImportPath: "import dev.hermesintl.HermesIntlPackage;", packageInstance: "new HermesIntlPackage()", cxxModule: { cmakeListsModuleName: "hermesintl", cmakeListsPath: "android/CMakeLists.txt", headerName: "NativeHermesIntl" } },
        ios: { podspec: "HermesIntl.podspec" }
      },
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
      },
      {
        name: "react-native-svg",
        version: "15.16.2",
        // The 29 components of its `react-native.config.js`, and its codegen CMake file, which is in the sources and not below `android/build/` (a test reads both from the copy).
        android: {
          packageImportPath: "import com.horcrux.svg.SvgPackage;",
          packageInstance: "new SvgPackage()",
          componentDescriptors: [
            "RNSVGCircleComponentDescriptor",
            "RNSVGClipPathComponentDescriptor",
            "RNSVGDefsComponentDescriptor",
            "RNSVGFeBlendComponentDescriptor",
            "RNSVGFeColorMatrixComponentDescriptor",
            "RNSVGFeCompositeComponentDescriptor",
            "RNSVGFeFloodComponentDescriptor",
            "RNSVGFeGaussianBlurComponentDescriptor",
            "RNSVGFeMergeComponentDescriptor",
            "RNSVGFeOffsetComponentDescriptor",
            "RNSVGFilterComponentDescriptor",
            "RNSVGEllipseComponentDescriptor",
            "RNSVGForeignObjectComponentDescriptor",
            "RNSVGGroupComponentDescriptor",
            "RNSVGImageComponentDescriptor",
            "RNSVGLinearGradientComponentDescriptor",
            "RNSVGLineComponentDescriptor",
            "RNSVGMarkerComponentDescriptor",
            "RNSVGMaskComponentDescriptor",
            "RNSVGPathComponentDescriptor",
            "RNSVGPatternComponentDescriptor",
            "RNSVGRadialGradientComponentDescriptor",
            "RNSVGRectComponentDescriptor",
            "RNSVGSvgViewAndroidComponentDescriptor",
            "RNSVGSymbolComponentDescriptor",
            "RNSVGTextComponentDescriptor",
            "RNSVGTextPathComponentDescriptor",
            "RNSVGTSpanComponentDescriptor",
            "RNSVGUseComponentDescriptor"
          ],
          cmakeListsPath: "android/src/main/jni/CMakeLists.txt"
        },
        ios: { podspec: "RNSVG.podspec" }
      }
    ];
    vendoredNames = vendoredPackages.map((vendored) => vendored.name);
    optionalPackages = vendoredPackages.filter((vendored) => vendored.optional !== void 0);
    alwaysLinkedPackages = vendoredPackages.filter((vendored) => vendored.optional === void 0);
    vendoredPackage = (name) => vendoredPackages.find((vendored) => vendored.name === name);
    vendorDirectory = (root = packageRoot) => join2(root, "vendor");
    vendoredRoot = (name, root = packageRoot) => join2(vendorDirectory(root), name);
    real = (path) => {
      try {
        return realpathSync2(path);
      } catch {
        return path;
      }
    };
    spellings = /* @__PURE__ */ new Map();
  }
});

// src/libraries.ts
import { createRequire } from "node:module";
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
function isLibraryPlugin(entry) {
  if (typeof entry !== "string") return false;
  if (PLUGIN_NAMES.has(entry)) return true;
  const path = entry.replace(/\\/g, "/").replace(/\/$/, "").replace(/\.js$/, "");
  return [...PLUGIN_NAMES].some((name) => path.endsWith(`/node_modules/${name}`));
}
function appPluginOptions(projectRoot, from = import.meta.url) {
  let plugins;
  try {
    const { getConfig } = createRequire(from)("expo/config");
    plugins = getConfig(projectRoot, { skipSDKVersionRequirement: true }).exp.plugins;
  } catch (error) {
    return { unknown: `could not read the app's config: ${error instanceof Error ? error.message : String(error)}`, error };
  }
  const entry = (Array.isArray(plugins) ? plugins : []).find((plugin) => isLibraryPlugin(Array.isArray(plugin) ? plugin[0] : plugin));
  if (entry === void 0) return { unknown: "no entry of the app's `plugins` names expo-svelte" };
  const options = Array.isArray(entry) ? entry[1] : void 0;
  return { options: isObject(options) ? options : void 0 };
}
function pushPlatformsOf(options) {
  const push = isObject(options?.capabilities) ? options.capabilities.push : void 0;
  if (!pushIsOn(push)) return { android: false, ios: false };
  const checked = checkPushConfig(push);
  return "config" in checked ? { android: checked.config.android !== void 0, ios: checked.config.ios !== void 0 } : void 0;
}
function enabledLibraries(options) {
  try {
    return checkLibraries(options?.libraries);
  } catch (error) {
    if (error instanceof LibrariesConfigError) return void 0;
    throw error;
  }
}
var LibrariesConfigError, libraryNames, enableMessage, isObject, PLUGIN_NAMES;
var init_libraries = __esm({
  "src/libraries.ts"() {
    "use strict";
    init_config();
    init_vendored();
    LibrariesConfigError = class extends Error {
      name = "LibrariesConfigError";
    };
    libraryNames = optionalPackages.map((vendored) => vendored.name);
    enableMessage = (name) => `${name} is not in this app: turn it on with \`libraries: { "${name}": true }\` in the expo-svelte plugin options (app.json or app.config.*), then prebuild and build the app again`;
    isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    PLUGIN_NAMES = /* @__PURE__ */ new Set(["expo-svelte", "expo-svelte/app.plugin", "expo-svelte/app.plugin.js", "expo-svelte/expo"]);
  }
});

// src/native-resolution.ts
import { existsSync as existsSync2, realpathSync as realpathSync3 } from "node:fs";
import { join as join3 } from "node:path";
function vendoredFromNodeModules(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf(NODE_MODULES_SEGMENT);
  if (idx === -1) return void 0;
  return vendoredImport(normalized.slice(idx + NODE_MODULES_SEGMENT.length));
}
function isLiteOrigin(path) {
  if (LITE_ORIGINS.test(path)) return true;
  const vendored = vendoredFileAs(path);
  return vendored !== void 0 && LITE_ORIGINS.test(`/node_modules/${vendored}`);
}
function isServerOnlySpecifier(moduleName) {
  return moduleName.startsWith("$env/") && moduleName.includes("private") || moduleName === "$app/server" || moduleName === "$app/env/private";
}
function isServerOnlyFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  return /\.server\.[cm]?[jt]s$/.test(normalized) || normalized.includes("/src/lib/server/");
}
function platformExtensions(platform) {
  return [
    `.${platform}.ts`,
    `.${platform}.tsx`,
    `.${platform}.mts`,
    `.${platform}.js`,
    `.${platform}.jsx`,
    `.${platform}.mjs`,
    `.${platform}.cjs`,
    `.${platform}.svelte`,
    ".native.ts",
    ".native.tsx",
    ".native.mts",
    ".native.js",
    ".native.jsx",
    ".native.mjs",
    ".native.cjs",
    ".native.svelte",
    ".ts",
    ".tsx",
    ".mts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".svelte",
    ".json"
  ];
}
function esmStubSource(name, variant, message) {
  const errorText = message || `${name} is not in this app (APP_VARIANT=${variant})`;
  return `// Virtual stub generated by expo-svelte: ${name} is not linked in this app.
const fail = () => { throw new Error(${JSON.stringify(errorText)}); };
const stub = new Proxy(function () {}.bind(null), {
  get: (_target, key) => (key === "__esModule" ? true : key === "default" ? stub : typeof key === "symbol" ? undefined : fail()),
  apply: fail,
  construct: fail,
  has: () => false,
  ownKeys: () => [],
  getOwnPropertyDescriptor: () => undefined,
});
export default stub;
`;
}
function rewriteResolvedFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const stub = Object.entries(RENDERER_STUBS).find(([suffix]) => normalized.endsWith(suffix)) ?? Object.entries(LEAN_IMPORTS).find(([suffix]) => normalized.endsWith(suffix));
  if (stub) return sourceFile(stub[1]);
  if (INITIALIZE_CORE.test(normalized)) return sourceFile("init.ts");
  return void 0;
}
function redirectVendoredNodeModule(filePath) {
  const redirected = vendoredFromNodeModules(filePath);
  if (redirected === void 0) return void 0;
  const rootDir = vendoredRoot(redirected.vendored.name);
  const candidate = join3(rootDir, redirected.subpath);
  return {
    name: redirected.vendored.name,
    exactFile: existsSync2(candidate) ? candidate : void 0,
    rootDir
  };
}
var LITE_ORIGINS, NODE_CRYPTO, QUICK_CRYPTO, NODE_MODULES_SEGMENT, INITIALIZE_CORE, RENDERER_STUBS, LEAN_IMPORTS, isInPackage, realOr;
var init_native_resolution = __esm({
  "src/native-resolution.ts"() {
    "use strict";
    init_libraries();
    init_package_root();
    init_vendored();
    LITE_ORIGINS = /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:hermes-intl|expo|expo-modules-core|expo-file-system|react-native-reanimated|react-native-worklets|react-native-is-edge-to-edge|expo-secure-store|expo-image-picker|expo-localization|expo-crypto|expo-constants|expo-font|expo-asset|expo-splash-screen|expo-status-bar|expo-system-ui|expo-keep-awake|expo-application|react-native-nitro-modules|react-native-mmkv|react-native-quick-crypto|react-native-quick-base64|react-native-svg)[\\/]/;
    NODE_CRYPTO = /* @__PURE__ */ new Set(["crypto", "node:crypto"]);
    QUICK_CRYPTO = "react-native-quick-crypto";
    NODE_MODULES_SEGMENT = "/node_modules/";
    INITIALIZE_CORE = /react-native[\\/]Libraries[\\/]Core[\\/]InitializeCore\.js$/;
    RENDERER_STUBS = {
      "react-native/Libraries/ReactNative/RendererProxy.js": "./fabric/renderer-stub.ts",
      "react-native/Libraries/Renderer/shims/ReactFabric.js": "./fabric/react-fabric-stub.ts",
      "react-native/Libraries/Renderer/shims/createReactNativeComponentClass.js": "./fabric/component-class-stub.ts",
      "react-native/Libraries/ReactNative/AppRegistry.js": "./fabric/app-registry.ts",
      "react-native/Libraries/ReactNative/AppRegistryImpl.js": "./fabric/app-registry.ts"
    };
    LEAN_IMPORTS = {
      "expo-video/build/resolveAssetSource.js": "./fabric/expo-video-asset-source.ts"
    };
    isInPackage = (moduleName, name) => moduleName === name || moduleName.startsWith(`${name}/`);
    realOr = (path) => {
      try {
        return typeof realpathSync3.native === "function" ? realpathSync3.native(path) : realpathSync3(path);
      } catch {
        return path;
      }
    };
  }
});

// src/vite-native/assets.ts
import { createHash } from "node:crypto";
import { copyFileSync, existsSync as existsSync3, mkdirSync, readdirSync, readFileSync as readFileSync2 } from "node:fs";
import { basename, dirname as dirname2, extname, join as join4, relative as relative2, resolve as resolve2, sep as sep3 } from "node:path";
function isAssetPath(filePath) {
  const clean2 = filePath.split("?")[0] ?? filePath;
  return ASSET_EXTENSIONS.has(extname(clean2).toLowerCase());
}
function readImageDimensions(buffer, ext) {
  const lower = ext.toLowerCase();
  if (lower === ".png" && buffer.length >= 24 && buffer.readUInt32BE(0) === 2303741511) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (lower === ".gif" && buffer.length >= 10 && buffer.toString("ascii", 0, 3) === "GIF") {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if ((lower === ".jpg" || lower === ".jpeg") && buffer.length >= 4 && buffer[0] === 255 && buffer[1] === 216) {
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 255) {
        offset++;
        continue;
      }
      const marker = buffer[offset + 1] ?? 0;
      if (marker === 217 || marker === 218) break;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) break;
      if (marker >= 192 && marker <= 195 || marker >= 197 && marker <= 199 || marker >= 201 && marker <= 203 || marker >= 205 && marker <= 207) {
        if (offset + 9 <= buffer.length) {
          return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
        }
      }
      offset += 2 + length;
    }
  }
  if (lower === ".webp" && buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8 " && buffer.length >= 30) {
      return { width: buffer.readUInt16LE(26) & 16383, height: buffer.readUInt16LE(28) & 16383 };
    }
    if (chunk === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 16383) + 1, height: (bits >> 14 & 16383) + 1 };
    }
    if (chunk === "VP8X" && buffer.length >= 30) {
      const width = 1 + (buffer[24] | buffer[25] << 8 | buffer[26] << 16);
      const height = 1 + (buffer[27] | buffer[28] << 8 | buffer[29] << 16);
      return { width, height };
    }
  }
  return void 0;
}
function discoverAsset(requestedPath, projectRoot, platform) {
  const abs = resolve2(requestedPath.split("?")[0] ?? requestedPath);
  const dir = dirname2(abs);
  if (!existsSync3(dir)) return void 0;
  const ext = extname(abs);
  const rawBase = basename(abs, ext);
  const baseName = rawBase.replace(/(?:@\d+(?:\.\d+)?x)?(?:\.(?:android|ios|native))?$/, "");
  const pattern = new RegExp(`^${escapeRegex(baseName)}(?:@(\\d+(?:\\.\\d+)?)x)?(?:\\.(android|ios|native))?${escapeRegex(ext)}$`);
  const bestByScale = /* @__PURE__ */ new Map();
  for (const entry of readdirSync(dir)) {
    const match = pattern.exec(entry);
    if (!match) continue;
    const scale2 = match[1] ? Number(match[1]) : 1;
    const platTag = match[2];
    if (platTag && platTag !== platform && platTag !== "native") continue;
    const priority = platTag === platform ? 3 : platTag === "native" ? 2 : 1;
    const prev = bestByScale.get(scale2);
    if (!prev || priority > prev.priority) {
      bestByScale.set(scale2, { priority, file: join4(dir, entry) });
    }
  }
  if (bestByScale.size === 0) return void 0;
  const scales = [...bestByScale.keys()].sort((a, b) => a - b);
  const filesByScale = /* @__PURE__ */ new Map();
  const hasher = createHash("md5");
  let width;
  let height;
  for (const scale2 of scales) {
    const file = bestByScale.get(scale2).file;
    filesByScale.set(scale2, file);
    const bytes = readFileSync2(file);
    hasher.update(bytes);
    if (width === void 0) {
      const dims = readImageDimensions(bytes, ext);
      if (dims) {
        width = dims.width / scale2;
        height = dims.height / scale2;
      }
    }
  }
  const relDir = relative2(projectRoot, dir).split(sep3).join("/");
  const encodedDir = relDir === "" ? "" : relDir.split("/").map((seg) => seg === ".." ? "_" : seg).join("/");
  const httpServerLocation = encodedDir ? `/assets/${encodedDir}` : "/assets";
  return {
    canonicalPath: join4(dir, `${baseName}${ext}`),
    name: baseName,
    type: ext.slice(1).toLowerCase(),
    httpServerLocation,
    scales,
    filesByScale,
    hash: hasher.digest("hex"),
    width,
    height
  };
}
function assetModuleSource(asset) {
  const descriptor = {
    __packager_asset: true,
    httpServerLocation: asset.httpServerLocation,
    scales: asset.scales,
    hash: asset.hash,
    name: asset.name,
    type: asset.type
  };
  if (asset.width !== void 0) descriptor.width = asset.width;
  if (asset.height !== void 0) descriptor.height = asset.height;
  return `const AssetRegistry = require("react-native/asset-registry");
module.exports = AssetRegistry.registerAsset(${JSON.stringify(descriptor)});
`;
}
function androidResourceIdentifier(asset) {
  const basePath = asset.httpServerLocation.startsWith("/") ? asset.httpServerLocation.slice(1) : asset.httpServerLocation;
  return `${basePath}/${asset.name}`.toLowerCase().replace(/\//g, "_").replace(/([^a-z0-9_])/g, "").replace(/^(?:assets|assetsunstable_path)_/, "");
}
function writeReleaseAssets(assets, destDir, platform) {
  const written = [];
  for (const asset of assets) {
    if (platform === "android") {
      const isDrawable = DRAWABLE_EXTENSIONS.has(`.${asset.type}`);
      const resName = `${androidResourceIdentifier(asset)}.${asset.type}`;
      for (const scale2 of asset.scales) {
        const src = asset.filesByScale.get(scale2);
        if (!src) continue;
        const folder = isDrawable ? ANDROID_SCALE_DIRS[scale2] ?? "drawable-mdpi" : "raw";
        const targetDir = join4(destDir, folder);
        mkdirSync(targetDir, { recursive: true });
        const target = join4(targetDir, resName);
        copyFileSync(src, target);
        written.push(target);
      }
    } else {
      const subDir = asset.httpServerLocation.replace(/^\//, "");
      const targetDir = join4(destDir, subDir);
      mkdirSync(targetDir, { recursive: true });
      for (const scale2 of asset.scales) {
        const src = asset.filesByScale.get(scale2);
        if (!src) continue;
        const suffix = scale2 === 1 ? "" : `@${scale2}x`;
        const target = join4(targetDir, `${asset.name}${suffix}.${asset.type}`);
        copyFileSync(src, target);
        written.push(target);
      }
    }
  }
  return written;
}
var ASSET_EXTENSIONS, DRAWABLE_EXTENSIONS, ANDROID_SCALE_DIRS, escapeRegex;
var init_assets = __esm({
  "src/vite-native/assets.ts"() {
    "use strict";
    ASSET_EXTENSIONS = /* @__PURE__ */ new Set([
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".webp",
      ".bmp",
      ".ico",
      ".psd",
      ".ttf",
      ".otf",
      ".woff",
      ".woff2",
      ".mp3",
      ".wav",
      ".m4a",
      ".aac",
      ".ogg",
      ".flac",
      ".mp4",
      ".mov",
      ".m4v",
      ".webm",
      ".pdf",
      ".lottie",
      ".riv"
    ]);
    DRAWABLE_EXTENSIONS = /* @__PURE__ */ new Set([".gif", ".heic", ".heif", ".jpeg", ".jpg", ".ktx", ".png", ".webp", ".xml"]);
    ANDROID_SCALE_DIRS = {
      0.75: "drawable-ldpi",
      1: "drawable-mdpi",
      1.5: "drawable-hdpi",
      2: "drawable-xhdpi",
      3: "drawable-xxhdpi",
      4: "drawable-xxxhdpi"
    };
    escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
});

// src/vite-native/options.ts
import { existsSync as existsSync4, readFileSync as readFileSync3 } from "node:fs";
import { createRequire as createRequire2 } from "node:module";
import { dirname as dirname3, join as join5, resolve as resolve3 } from "node:path";
import { pathToFileURL } from "node:url";
async function flattenPlugins(input, depth = 0) {
  if (depth > 4 || input == null) return [];
  const awaited = await input;
  if (Array.isArray(awaited)) {
    const out = [];
    for (const item of awaited) out.push(...await flattenPlugins(item, depth + 1));
    return out;
  }
  if (typeof awaited === "object") return [awaited];
  return [];
}
async function withViteSafeErrorCapture(fn) {
  const errCtor = Error;
  const prevPrepare = errCtor.prepareStackTrace;
  const origCapture = errCtor.captureStackTrace;
  if (prevPrepare !== void 0) Reflect.deleteProperty(errCtor, "prepareStackTrace");
  if (typeof origCapture === "function") {
    errCtor.captureStackTrace = function safeCaptureStackTrace(targetObject, constructorOpt) {
      try {
        origCapture.call(this, targetObject, constructorOpt);
      } catch {
        if (targetObject && typeof targetObject === "object") {
          targetObject.stack = new Error().stack;
        }
      }
    };
  }
  try {
    return await fn();
  } finally {
    if (typeof origCapture === "function") errCtor.captureStackTrace = origCapture;
    if (prevPrepare !== void 0) errCtor.prepareStackTrace = prevPrepare;
  }
}
async function loadUserViteNativeConfig(root, command) {
  const empty = { alias: {}, define: {} };
  const absRoot = resolve3(root);
  if (!USER_VITE_CONFIG_FILES.some((file) => existsSync4(join5(absRoot, file)))) return empty;
  try {
    return await withViteSafeErrorCapture(async () => {
      let loadConfigFromFile;
      try {
        const viteEntry = createRequire2(join5(absRoot, "package.json")).resolve("vite");
        const loaded = await import(pathToFileURL(viteEntry).href);
        loadConfigFromFile = loaded.loadConfigFromFile;
      } catch {
        const loaded = await import("vite");
        loadConfigFromFile = loaded.loadConfigFromFile;
      }
      if (!loadConfigFromFile) return empty;
      const result = await loadConfigFromFile(
        { command, mode: command === "serve" ? "development" : "production" },
        void 0,
        absRoot,
        "silent"
      );
      const config = result?.config;
      if (!config) return empty;
      const alias = {};
      const rawAlias = config.resolve?.alias;
      if (Array.isArray(rawAlias)) {
        for (const entry of rawAlias) {
          if (entry && typeof entry.find === "string" && typeof entry.replacement === "string") {
            alias[entry.find] = entry.replacement;
          }
        }
      } else if (rawAlias && typeof rawAlias === "object") {
        for (const [k, v] of Object.entries(rawAlias)) {
          if (typeof v === "string") alias[k] = v;
        }
      }
      const define = {};
      if (config.define && typeof config.define === "object") {
        for (const [k, v] of Object.entries(config.define)) {
          if (v !== void 0) define[k] = typeof v === "string" ? v : JSON.stringify(v);
        }
      }
      let css;
      let runes;
      let asyncMode;
      let variant;
      const plugins = await flattenPlugins(config.plugins);
      for (const plugin of plugins) {
        const opts = plugin._expoSvelteOptions;
        if (opts && typeof opts === "object") {
          if (opts.css !== void 0) css = opts.css;
          if (opts.runes !== void 0) runes = opts.runes;
          if (opts.async !== void 0) asyncMode = opts.async;
          if (opts.variant !== void 0) variant = opts.variant;
        }
      }
      return { css, runes, async: asyncMode, variant, alias, define };
    });
  } catch {
    return empty;
  }
}
function readPackageJson(root) {
  const manifest = join5(root, "package.json");
  if (!existsSync4(manifest)) return void 0;
  try {
    return JSON.parse(readFileSync3(manifest, "utf8"));
  } catch {
    return void 0;
  }
}
function detectLiveDirectionRoot(root, setting) {
  if (setting === false) return void 0;
  const pkg = readPackageJson(root);
  if (!pkg) return void 0;
  const req = createRequire2(join5(root, "package.json"));
  const depNames = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {})
  ];
  for (const name of depNames) {
    try {
      const pkgDir = dirname3(req.resolve(`${name}/package.json`));
      if (existsSync4(join5(pkgDir, "src", "shims", "I18nManager.js"))) return pkgDir;
    } catch {
    }
  }
  return void 0;
}
function hasInstalledPackage(root, name) {
  try {
    const req = createRequire2(join5(root, "package.json"));
    req.resolve(`${name}/package.json`);
    return true;
  } catch {
    return false;
  }
}
function parseDotEnvFile(file) {
  if (!existsSync4(file)) return {};
  const out = {};
  try {
    for (const rawLine of readFileSync3(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'")) {
        val = val.slice(1, -1);
      }
      if (/^[A-Za-z_$][\w$]*$/.test(key)) out[key] = val;
    }
  } catch {
  }
  return out;
}
function collectPublicEnv(root, extra) {
  const out = {};
  const isPublic = (key) => key.startsWith("EXPO_PUBLIC_") || key.startsWith("PUBLIC_") || key.startsWith("VITE_");
  const dirs = [];
  let cur = root;
  for (let i = 0; i < 3; i++) {
    dirs.unshift(cur);
    const parent = dirname3(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const dir of dirs) {
    for (const name of [".env", ".env.local"]) {
      for (const [key, value] of Object.entries(parseDotEnvFile(join5(dir, name)))) {
        if (isPublic(key)) out[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== void 0 && isPublic(key)) out[key] = value;
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) out[key] = value;
  }
  return out;
}
function resolveNativeOptions(options) {
  const root = resolve3(options.root ?? process.cwd());
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const dev = options.dev ?? false;
  const read = appPluginOptions(root);
  const pushOn = "unknown" in read ? void 0 : pushPlatformsOf(read.options);
  const pushOff = pushOn !== void 0 && (options.platform === "ios" ? !pushOn.ios : !pushOn.android);
  const libraries = options.libraries !== void 0 ? withRequired(options.libraries) : "unknown" in read ? void 0 : enabledLibraries(read.options)?.enabled;
  const expoCryptoShim = options.expoCrypto === true || options.expoCrypto !== false && !hasInstalledPackage(root, "expo-crypto");
  return {
    root,
    platform: options.platform,
    dev,
    variant,
    lab,
    runes: options.runes ?? true,
    async: options.async ?? false,
    css: options.css,
    libraries,
    pushOff,
    stubbedPackages: options.stubbedPackages ?? [],
    stubbedFiles: options.stubbedFiles ?? [],
    stubbedDirectories: options.stubbedDirectories ?? [],
    customRoot: options.customRoot ?? process.env.EXPO_SVELTE_ROOT,
    liveDirectionRoot: detectLiveDirectionRoot(root, options.liveDirection),
    expoCryptoShim,
    publicEnv: collectPublicEnv(root, options.env),
    cacheDir: options.cacheDir ?? join5(root, ".expo-svelte", "cache"),
    resetCache: options.resetCache ?? false,
    entryFile: options.entryFile
  };
}
var USER_VITE_CONFIG_FILES;
var init_options = __esm({
  "src/vite-native/options.ts"() {
    "use strict";
    init_libraries();
    init_variant();
    init_vendored();
    USER_VITE_CONFIG_FILES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cjs"];
  }
});

// src/css/parse.ts
function readChunk(css, from) {
  let text = "";
  let depth = 0;
  let i = from;
  let space = false;
  while (i < css.length) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
      space = true;
      continue;
    }
    if (c === "\\") {
      if (space && text !== "") text += " ";
      space = false;
      text += c + (css[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      if (space && text !== "") text += " ";
      space = false;
      let j = i + 1;
      while (j < css.length && css[j] !== c) j += css[j] === "\\" ? 2 : 1;
      text += css.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (depth === 0 && (c === ";" || c === "{" || c === "}")) break;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    if (c === " " || c === "\n" || c === "	" || c === "\r" || c === "\f") {
      space = true;
      i++;
      continue;
    }
    if (space && text !== "") text += " ";
    space = false;
    text += c;
    i++;
  }
  return { text, end: i };
}
function skipBlank(css, from) {
  let i = from;
  while (i < css.length) {
    const c = css[i];
    if (c === " " || c === "\n" || c === "	" || c === "\r" || c === "\f") i++;
    else if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
    } else break;
  }
  return i;
}
function parseBody(css, from, nested) {
  const items = [];
  let i = from;
  while (true) {
    i = skipBlank(css, i);
    if (i >= css.length) return { items, end: i };
    const c = css[i];
    if (c === "}" && nested) return { items, end: i + 1 };
    if (c === ";" || c === "}") {
      i++;
      continue;
    }
    if (c === "@") {
      const { text: text2, end: end2 } = readChunk(css, i + 1);
      const space = text2.search(/[\s(]/);
      const name = (space < 0 ? text2 : text2.slice(0, space)).toLowerCase();
      const prelude = space < 0 ? "" : text2.slice(space).trim();
      if (css[end2] === "{") {
        const inner = parseBody(css, end2 + 1, true);
        items.push({ kind: "at", name, prelude, body: inner.items });
        i = inner.end;
      } else {
        items.push({ kind: "at", name, prelude, body: null });
        i = end2 + 1;
      }
      continue;
    }
    const { text, end } = readChunk(css, i);
    if (css[end] === "{") {
      const inner = parseBody(css, end + 1, true);
      items.push({ kind: "rule", selector: text, body: inner.items });
      i = inner.end;
      continue;
    }
    i = css[end] === ";" ? end + 1 : end;
    const colon = indexOfTop(text, ":");
    if (colon <= 0) continue;
    const property = text.slice(0, colon).trim();
    let value = text.slice(colon + 1).trim();
    let important = false;
    const bang = /\s*!\s*important\s*$/i.exec(value);
    if (bang) {
      important = true;
      value = value.slice(0, bang.index);
    }
    items.push({ kind: "decl", property: property.startsWith("--") ? property : property.toLowerCase(), value, important });
  }
}
function parseCss(css) {
  return parseBody(css, 0, false).items;
}
function indexOfTop(text, char) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && c === char) return i;
  }
  return -1;
}
function splitTop(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  const push = (end) => {
    const part = text.slice(start, end).trim();
    if (part !== "" || separator === ",") parts.push(part);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && (separator === "," ? c === "," : c === " ")) {
      push(i);
      start = i + 1;
    }
  }
  push(text.length);
  return parts;
}
function readIdent(text, from) {
  let name = "";
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      const hex = /^[0-9a-fA-F]{1,6}/.exec(text.slice(i + 1, i + 7));
      if (hex) {
        const code = Number.parseInt(hex[0], 16);
        name += String.fromCodePoint(code === 0 || code > 1114111 ? 65533 : code);
        i += 1 + hex[0].length;
        if (/\s/.test(text[i] ?? "")) i++;
      } else {
        name += text[i + 1] ?? "";
        i += 2;
      }
    } else if (/[\w-]/.test(c) || c.charCodeAt(0) > 127) {
      name += c;
      i++;
    } else break;
  }
  return { name, end: i };
}
function classifySelector(selector) {
  const text = selector.trim();
  if (ROOT_SELECTORS.has(text)) return { kind: "root" };
  if (text[0] === "." && text.length > 1) {
    const { name, end } = readIdent(text, 1);
    if (end === text.length && name !== "") return { kind: "class", className: name };
  }
  const last = /^:is\(:where\(\.(?:group|peer)\b/.test(text);
  return { kind: "unsupported", className: classOf(text, last), reason: describeSelector(text) };
}
function classOf(text, last = false) {
  let found = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "[") {
      const close = text.indexOf("]", i);
      i = close < 0 ? text.length : close;
    } else if (c === ".") {
      const { name, end } = readIdent(text, i + 1);
      if (name !== "") {
        if (!last) return name;
        found = name;
      }
      i = end;
    }
  }
  return found;
}
function describeSelector(text) {
  const pseudo = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === ":") {
      const element2 = text[i + 1] === ":";
      const { name, end } = readIdent(text, i + (element2 ? 2 : 1));
      pseudo.push({ element: element2, name });
      i = end - 1;
    }
  }
  const element = pseudo.find((p) => p.element);
  if (element) return `pseudo-element ::${element.name} (selector ${text})`;
  if (/[>~]|\s\+\s/.test(text)) return `combinator in selector ${text}`;
  const wrappers = /* @__PURE__ */ new Set(["is", "where", "not", "has", "matches"]);
  const named = pseudo.find((p) => !wrappers.has(p.name));
  if (named) return `pseudo-class :${named.name} (selector ${text})`;
  if (pseudo.length > 0) return `functional pseudo-class :${pseudo[0].name}() depends on other elements (selector ${text})`;
  if (splitTop(text, " ").length > 1) return `combinator in selector ${text}`;
  if (text.startsWith(".") && text.indexOf(".", 1) > 0) return `several classes in selector ${text}`;
  if (text[0] !== ".") return `not a class selector (${text})`;
  return `selector ${text} is not a single class`;
}
var ROOT_SELECTORS;
var init_parse = __esm({
  "src/css/parse.ts"() {
    "use strict";
    ROOT_SELECTORS = /* @__PURE__ */ new Set([":root", ":host", "html"]);
  }
});

// src/css/color.ts
function toLinear(c) {
  const s = Math.sign(c);
  const v = Math.abs(c);
  return s * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
}
function toGamma(x) {
  const s = Math.sign(x);
  const v = Math.abs(x);
  return s * (v <= 31308e-7 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}
function oklabToSrgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ];
}
function srgbToOklab([r, g, b]) {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}
function hex2(v) {
  return Math.round(clamp01(v) * 255).toString(16).padStart(2, "0");
}
function toRgbString(color) {
  const srgb = color.space === "srgb" ? color.c : oklabToSrgb(color.c);
  const alpha = clamp01(color.alpha);
  if (alpha >= 1) return `#${hex2(srgb[0])}${hex2(srgb[1])}${hex2(srgb[2])}`;
  const channel = (v) => Math.round(clamp01(v) * 255);
  return `rgba(${channel(srgb[0])}, ${channel(srgb[1])}, ${channel(srgb[2])}, ${Number(alpha.toFixed(3))})`;
}
function toOklab(color) {
  return color.space === "oklab" ? color.c : srgbToOklab(color.c);
}
function toSrgb(color) {
  return color.space === "srgb" ? color.c : oklabToSrgb(color.c);
}
function component(text, percentScale) {
  if (text === "none") return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/i.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  return match[2] === "%" ? n / 100 * percentScale : n;
}
function angle(text) {
  if (text === "none") return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  switch ((match[2] ?? "deg").toLowerCase()) {
    case "grad":
      return n * 0.9;
    case "rad":
      return n * 180 / Math.PI;
    case "turn":
      return n * 360;
    default:
      return n;
  }
}
function alphaOf(text) {
  if (text === void 0) return 1;
  const value = component(text, 1);
  return value === null ? null : clamp01(value);
}
function functionArgs(inner) {
  const slash = indexOfTop(inner, "/");
  if (slash >= 0) return { channels: splitTop(inner.slice(0, slash).replaceAll(",", " "), " "), alpha: inner.slice(slash + 1).trim() };
  const commas = splitTop(inner, ",");
  if (commas.length > 1) return { channels: commas.slice(0, 3), alpha: commas[3] };
  const spaced = splitTop(inner, " ");
  return { channels: spaced.slice(0, 3), alpha: spaced[3] };
}
function parseFunction(name, inner) {
  const { channels, alpha: alphaText } = functionArgs(inner);
  if (channels.length !== 3) return { error: `${name}() takes three channels` };
  const alpha = alphaOf(alphaText);
  if (alpha === null) return { error: `alpha ${alphaText} is not a number` };
  const [x, y, z] = channels;
  switch (name) {
    case "rgb":
    case "rgba": {
      const r = component(x, 255);
      const g = component(y, 255);
      const b = component(z, 255);
      if (r === null || g === null || b === null) return { error: `rgb(${inner}) is not understood` };
      return { space: "srgb", c: [r / 255, g / 255, b / 255], alpha };
    }
    case "hsl":
    case "hsla": {
      const h = angle(x);
      const s = component(y, 1);
      const l = component(z, 1);
      if (h === null || s === null || l === null) return { error: `hsl(${inner}) is not understood` };
      return { space: "srgb", c: hslToSrgb(h, clamp01(s), clamp01(l)), alpha };
    }
    case "oklab": {
      const L = component(x, 1);
      const a = component(y, 0.4);
      const b = component(z, 0.4);
      if (L === null || a === null || b === null) return { error: `oklab(${inner}) is not understood` };
      return { space: "oklab", c: [L, a, b], alpha };
    }
    case "oklch": {
      const L = component(x, 1);
      const C = component(y, 0.4);
      const h = angle(z);
      if (L === null || C === null || h === null) return { error: `oklch(${inner}) is not understood` };
      const rad = h * Math.PI / 180;
      return { space: "oklab", c: [L, C * Math.cos(rad), C * Math.sin(rad)], alpha };
    }
    default:
      return { error: `${name}() is not supported` };
  }
}
function hslToSrgb(h, s, l) {
  const hue = (h % 360 + 360) % 360 / 30;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + hue) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
function parseHex(text) {
  const digits = text.slice(1);
  if (!/^[0-9a-f]+$/i.test(digits) || ![3, 4, 6, 8].includes(digits.length)) return { error: `${text} is not a hex color` };
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join("") : digits;
  const byte = (i) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255;
  return { space: "srgb", c: [byte(0), byte(1), byte(2)], alpha: full.length === 8 ? byte(3) : 1 };
}
function parseColor(text) {
  const value = text.trim();
  const lower = value.toLowerCase();
  if (value.startsWith("#")) return parseHex(value);
  if (lower === "transparent") return { space: "srgb", c: [0, 0, 0], alpha: 0 };
  const hexOfName = Object.hasOwn(NAMED, lower) ? NAMED[lower] : void 0;
  if (hexOfName !== void 0) return parseHex(`#${hexOfName}`);
  if (lower === "currentcolor" || lower === "inherit") return { error: `${lower} depends on the element and is not supported` };
  const open = value.indexOf("(");
  if (open > 0 && value.endsWith(")")) {
    const name = lower.slice(0, open);
    const inner = value.slice(open + 1, -1).trim();
    if (name === "color-mix") return parseColorMix(inner);
    return parseFunction(name, inner);
  }
  return { error: `${value} is not a color this converter understands` };
}
function parseColorMix(inner) {
  const parts = splitTop(inner, ",");
  const method = /^in\s+(\S+)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?$/i.exec(parts[0] ?? "");
  if (!method || parts.length !== 3) return { error: `color-mix(${inner}) is not understood` };
  const space = method[1].toLowerCase();
  if (space !== "srgb" && space !== "oklab" && space !== "oklch") return { error: `color-mix in ${space} is not supported (srgb, oklab and oklch are)` };
  if (method[2] !== void 0 && method[2].toLowerCase() !== "shorter") return { error: "color-mix hue interpolation other than shorter is not supported" };
  const entries = [];
  for (const part of parts.slice(1)) {
    let percent = null;
    let text = part;
    const lead = /^(\d+\.?\d*|\.\d+)%\s+(.+)$/.exec(part);
    const tail = /^(.+?)\s+(\d+\.?\d*|\.\d+)%$/.exec(part);
    if (lead) {
      percent = Number(lead[1]);
      text = lead[2];
    } else if (tail) {
      percent = Number(tail[2]);
      text = tail[1];
    }
    const color = parseColor(text);
    if (isError(color)) return color;
    entries.push({ color, percent });
  }
  const [first, second] = entries;
  let p1 = first.percent;
  let p2 = second.percent;
  if (p1 === null && p2 === null) {
    p1 = 50;
    p2 = 50;
  } else if (p1 === null) p1 = 100 - p2;
  else if (p2 === null) p2 = 100 - p1;
  const sum = p1 + p2;
  if (sum <= 0) return { error: "color-mix percentages add up to 0" };
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const multiplier = sum < 100 ? sum / 100 : 1;
  const alpha = first.color.alpha * w1 + second.color.alpha * w2;
  if (alpha === 0) return { space: "srgb", c: [0, 0, 0], alpha: 0 };
  const mixed = mixChannels(space, first.color, second.color, w1, w2, alpha);
  return { space: space === "srgb" ? "srgb" : "oklab", c: mixed, alpha: alpha * multiplier };
}
function mixChannels(space, c1, c2, w1, w2, alpha) {
  const a1 = c1.alpha;
  const a2 = c2.alpha;
  const mixPremultiplied = (x2, y2) => (x2 * a1 * w1 + y2 * a2 * w2) / alpha;
  if (space === "srgb") {
    const x2 = toSrgb(c1);
    const y2 = toSrgb(c2);
    return [mixPremultiplied(x2[0], y2[0]), mixPremultiplied(x2[1], y2[1]), mixPremultiplied(x2[2], y2[2])];
  }
  const x = toOklab(c1);
  const y = toOklab(c2);
  if (space === "oklab") return [mixPremultiplied(x[0], y[0]), mixPremultiplied(x[1], y[1]), mixPremultiplied(x[2], y[2])];
  const polar = (v) => ({ L: v[0], C: Math.hypot(v[1], v[2]), h: Math.atan2(v[2], v[1]) * 180 / Math.PI });
  const p = polar(x);
  const q = polar(y);
  const none1 = p.C < 1e-6 || a1 === 0;
  const none2 = q.C < 1e-6 || a2 === 0;
  let h1 = none1 ? q.h : p.h;
  let h2 = none2 ? p.h : q.h;
  if (none1 && none2) {
    h1 = 0;
    h2 = 0;
  }
  const delta = ((h2 - h1) % 360 + 540) % 360 - 180;
  const hue = (h1 + delta * w2) * Math.PI / 180;
  const L = mixPremultiplied(p.L, q.L);
  const C = mixPremultiplied(p.C, q.C);
  return [L, C * Math.cos(hue), C * Math.sin(hue)];
}
function convertColor(text) {
  const parsed = parseColor(text);
  if (isError(parsed)) return parsed;
  return { color: toRgbString(parsed) };
}
function colorAlpha(color) {
  const match = /^rgba\(.*,\s*([\d.]+)\)$/.exec(color);
  return match ? Number(match[1]) : 1;
}
var NAMED, clamp01, isError;
var init_color = __esm({
  "src/css/color.ts"() {
    "use strict";
    init_parse();
    NAMED = {
      aliceblue: "f0f8ff",
      antiquewhite: "faebd7",
      aqua: "00ffff",
      aquamarine: "7fffd4",
      azure: "f0ffff",
      beige: "f5f5dc",
      bisque: "ffe4c4",
      black: "000000",
      blanchedalmond: "ffebcd",
      blue: "0000ff",
      blueviolet: "8a2be2",
      brown: "a52a2a",
      burlywood: "deb887",
      cadetblue: "5f9ea0",
      chartreuse: "7fff00",
      chocolate: "d2691e",
      coral: "ff7f50",
      cornflowerblue: "6495ed",
      cornsilk: "fff8dc",
      crimson: "dc143c",
      cyan: "00ffff",
      darkblue: "00008b",
      darkcyan: "008b8b",
      darkgoldenrod: "b8860b",
      darkgray: "a9a9a9",
      darkgreen: "006400",
      darkgrey: "a9a9a9",
      darkkhaki: "bdb76b",
      darkmagenta: "8b008b",
      darkolivegreen: "556b2f",
      darkorange: "ff8c00",
      darkorchid: "9932cc",
      darkred: "8b0000",
      darksalmon: "e9967a",
      darkseagreen: "8fbc8f",
      darkslateblue: "483d8b",
      darkslategray: "2f4f4f",
      darkslategrey: "2f4f4f",
      darkturquoise: "00ced1",
      darkviolet: "9400d3",
      deeppink: "ff1493",
      deepskyblue: "00bfff",
      dimgray: "696969",
      dimgrey: "696969",
      dodgerblue: "1e90ff",
      firebrick: "b22222",
      floralwhite: "fffaf0",
      forestgreen: "228b22",
      fuchsia: "ff00ff",
      gainsboro: "dcdcdc",
      ghostwhite: "f8f8ff",
      gold: "ffd700",
      goldenrod: "daa520",
      gray: "808080",
      green: "008000",
      greenyellow: "adff2f",
      grey: "808080",
      honeydew: "f0fff0",
      hotpink: "ff69b4",
      indianred: "cd5c5c",
      indigo: "4b0082",
      ivory: "fffff0",
      khaki: "f0e68c",
      lavender: "e6e6fa",
      lavenderblush: "fff0f5",
      lawngreen: "7cfc00",
      lemonchiffon: "fffacd",
      lightblue: "add8e6",
      lightcoral: "f08080",
      lightcyan: "e0ffff",
      lightgoldenrodyellow: "fafad2",
      lightgray: "d3d3d3",
      lightgreen: "90ee90",
      lightgrey: "d3d3d3",
      lightpink: "ffb6c1",
      lightsalmon: "ffa07a",
      lightseagreen: "20b2aa",
      lightskyblue: "87cefa",
      lightslategray: "778899",
      lightslategrey: "778899",
      lightsteelblue: "b0c4de",
      lightyellow: "ffffe0",
      lime: "00ff00",
      limegreen: "32cd32",
      linen: "faf0e6",
      magenta: "ff00ff",
      maroon: "800000",
      mediumaquamarine: "66cdaa",
      mediumblue: "0000cd",
      mediumorchid: "ba55d3",
      mediumpurple: "9370db",
      mediumseagreen: "3cb371",
      mediumslateblue: "7b68ee",
      mediumspringgreen: "00fa9a",
      mediumturquoise: "48d1cc",
      mediumvioletred: "c71585",
      midnightblue: "191970",
      mintcream: "f5fffa",
      mistyrose: "ffe4e1",
      moccasin: "ffe4b5",
      navajowhite: "ffdead",
      navy: "000080",
      oldlace: "fdf5e6",
      olive: "808000",
      olivedrab: "6b8e23",
      orange: "ffa500",
      orangered: "ff4500",
      orchid: "da70d6",
      palegoldenrod: "eee8aa",
      palegreen: "98fb98",
      paleturquoise: "afeeee",
      palevioletred: "db7093",
      papayawhip: "ffefd5",
      peachpuff: "ffdab9",
      peru: "cd853f",
      pink: "ffc0cb",
      plum: "dda0dd",
      powderblue: "b0e0e6",
      purple: "800080",
      rebeccapurple: "663399",
      red: "ff0000",
      rosybrown: "bc8f8f",
      royalblue: "4169e1",
      saddlebrown: "8b4513",
      salmon: "fa8072",
      sandybrown: "f4a460",
      seagreen: "2e8b57",
      seashell: "fff5ee",
      sienna: "a0522d",
      silver: "c0c0c0",
      skyblue: "87ceeb",
      slateblue: "6a5acd",
      slategray: "708090",
      slategrey: "708090",
      snow: "fffafa",
      springgreen: "00ff7f",
      steelblue: "4682b4",
      tan: "d2b48c",
      teal: "008080",
      thistle: "d8bfd8",
      tomato: "ff6347",
      turquoise: "40e0d0",
      violet: "ee82ee",
      wheat: "f5deb3",
      white: "ffffff",
      whitesmoke: "f5f5f5",
      yellow: "ffff00",
      yellowgreen: "9acd32"
    };
    clamp01 = (v) => Math.min(1, Math.max(0, v));
    isError = (value) => "error" in value;
  }
});

// src/css/table.ts
var TRANSFORM_KEYS;
var init_table = __esm({
  "src/css/table.ts"() {
    "use strict";
    TRANSFORM_KEYS = ["transform:translateX", "transform:translateY", "transform:rotate", "transform:rotateX", "transform:rotateY", "transform:scaleX", "transform:scaleY"];
  }
});

// src/css/values.ts
function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}
function nextVar(text, from) {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "v" && text.startsWith("var(", i) && !/[\w-]/.test(text[i - 1] ?? " ")) return i;
  }
  return -1;
}
function substituteVars(text, lookup, depth = 0) {
  if (depth > 32) return { error: "var() references itself" };
  let out = "";
  let i = 0;
  while (i < text.length) {
    const at = nextVar(text, i);
    if (at < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, at);
    const close = closingParen(text, at + 3);
    if (close < 0) return { error: `unbalanced var() in ${text}` };
    const inner = text.slice(at + 4, close);
    const comma = indexOfTop(inner, ",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? void 0 : inner.slice(comma + 1).trim();
    const found = lookup(name);
    const source = found !== void 0 ? found.value : fallback;
    if (source === void 0) return { error: `${name} is not defined` };
    const resolved = substituteVars(source, lookup, depth + 1);
    if ("error" in resolved) return resolved;
    out += resolved.text;
    i = close + 1;
  }
  return { text: out };
}
function soleVar(text) {
  const match = /^var\(\s*(--[^\s,()]+)\s*\)$/.exec(text.trim());
  return match ? match[1] : null;
}
function clean(x) {
  const rounded = Math.round(x * 1e6) / 1e6;
  return Math.abs(rounded - x) < 1e-9 ? rounded : x;
}
function singleUnit(args) {
  let unit = null;
  for (const arg of args) {
    const keys = Object.keys(arg);
    if (keys.length !== 1) return null;
    if (unit !== null && unit !== keys[0]) return null;
    unit = keys[0];
  }
  return unit;
}
function evaluate(text, remPx) {
  return new Evaluator(text.trim(), remPx).run();
}
function toLength(q, options) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.includes("")) return { error: "a number without a unit is not a length" };
  if (dims.includes("deg")) return { error: "an angle is not a length" };
  if (dims.includes("em")) return { error: "em is relative to the font size and is not supported here" };
  for (const k of dims) if (!Number.isFinite(q[k])) return { error: "an infinite length" };
  if (dims.length === 0) return { value: 0 };
  const px = q.px ?? 0;
  const others = dims.filter((k) => k !== "px");
  if (others.length === 0) return { value: clean(px) };
  if (others.length > 1) return { error: `mixes ${others.join(" and ")}${px !== 0 ? " and px" : ""}, which cannot be one value` };
  const unit = others[0];
  const amount = q[unit];
  if (unit === "%") {
    if (px !== 0) return { error: "mixes a percentage and a length, which needs the parent's size" };
    return options.percent ? { value: `${Number(amount.toFixed(6))}%` } : { error: "a percentage is not supported here" };
  }
  const add = px !== 0 ? { add: clean(px) } : {};
  if (unit === "vw" || unit === "vh") return { dynamic: { window: unit === "vw" ? "width" : "height", scale: clean(amount / 100), ...add } };
  const inset = unit;
  return { dynamic: { inset, ...amount !== 1 ? { scale: clean(amount) } : {}, ...add } };
}
function toNumber(q, options = {}) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  let value;
  if (dims.length === 0) value = 0;
  else if (dims.length === 1 && dims[0] === "") value = q[""];
  else if (dims.length === 1 && dims[0] === "%" && options.percent) value = q["%"] / 100;
  else return { error: "not a number" };
  return Number.isFinite(value) ? { value: clean(value) } : { error: "an infinite number" };
}
function toAngle(q) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.length === 0) return { value: "0deg" };
  if (dims.length === 1 && dims[0] === "deg") return { value: `${clean(q.deg)}deg` };
  return { error: "not an angle" };
}
var INSETS, ABSOLUTE_PX, WINDOW_WIDTH_UNITS, WINDOW_HEIGHT_UNITS, isNumber, merge, scale, Evaluator;
var init_values = __esm({
  "src/css/values.ts"() {
    "use strict";
    init_parse();
    INSETS = ["top", "right", "bottom", "left"];
    ABSOLUTE_PX = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
    WINDOW_WIDTH_UNITS = /* @__PURE__ */ new Set(["vw", "svw", "lvw", "dvw"]);
    WINDOW_HEIGHT_UNITS = /* @__PURE__ */ new Set(["vh", "svh", "lvh", "dvh"]);
    isNumber = (q) => Object.keys(q).every((k) => k === "");
    merge = (a, b, sign) => {
      const hasPlain = (q) => "" in q;
      if (hasPlain(a) !== hasPlain(b)) return null;
      const out = { ...a };
      for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + sign * v;
      return out;
    };
    scale = (q, factor) => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v * factor]));
    Evaluator = class _Evaluator {
      pos = 0;
      // Fields, not parameter properties: Node strips the types of a file it loads itself (the transformer from the sources) and does not do those.
      text;
      remPx;
      constructor(text, remPx) {
        this.text = text;
        this.remPx = remPx;
      }
      run() {
        try {
          const q = this.sum();
          this.blank();
          if (this.pos < this.text.length) throw new Error(`unexpected ${this.text.slice(this.pos, this.pos + 12)} in ${this.text}`);
          return { q };
        } catch (error) {
          if (error instanceof Error) return { error: error.message };
          throw error;
        }
      }
      blank() {
        while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
      }
      sum() {
        let left = this.product();
        while (true) {
          this.blank();
          const op = this.text[this.pos];
          if (op !== "+" && op !== "-") return left;
          this.pos++;
          const right = this.product();
          const next = merge(left, right, op === "+" ? 1 : -1);
          if (next === null) throw new Error(`cannot add a number and a length in ${this.text}`);
          left = next;
        }
      }
      product() {
        let left = this.unary();
        while (true) {
          this.blank();
          const op = this.text[this.pos];
          if (op !== "*" && op !== "/") return left;
          this.pos++;
          const right = this.unary();
          if (op === "*") {
            if (isNumber(right)) left = scale(left, right[""] ?? 0);
            else if (isNumber(left)) left = scale(right, left[""] ?? 0);
            else throw new Error(`cannot multiply two lengths in ${this.text}`);
          } else {
            if (!isNumber(right)) throw new Error(`cannot divide by a length in ${this.text}`);
            const divisor = right[""] ?? 1;
            left = Object.fromEntries(Object.entries(left).map(([k, v]) => [k, v / divisor]));
          }
        }
      }
      unary() {
        this.blank();
        const sign = this.text[this.pos];
        if ((sign === "+" || sign === "-") && !/[\d.]/.test(this.text[this.pos + 1] ?? "")) {
          this.pos++;
          const value = this.unary();
          return sign === "-" ? scale(value, -1) : value;
        }
        return this.primary();
      }
      primary() {
        this.blank();
        const rest = this.text.slice(this.pos);
        const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
        if (number) {
          this.pos += number[0].length;
          const n = Number(number[0]);
          const unit = /^(%|[a-z]+)/i.exec(this.text.slice(this.pos));
          if (!unit) return { "": n };
          this.pos += unit[0].length;
          return this.dimension(n, unit[0].toLowerCase());
        }
        if (rest[0] === "(") {
          this.pos++;
          const inner = this.sum();
          this.blank();
          if (this.text[this.pos] !== ")") throw new Error(`missing ) in ${this.text}`);
          this.pos++;
          return inner;
        }
        const ident = /^[a-z][\w-]*/i.exec(rest);
        if (!ident) throw new Error(`unexpected ${rest.slice(0, 12)} in ${this.text}`);
        const name = ident[0].toLowerCase();
        this.pos += ident[0].length;
        if (this.text[this.pos] === "(") {
          const close = closingParen(this.text, this.pos);
          if (close < 0) throw new Error(`missing ) in ${this.text}`);
          const inner = this.text.slice(this.pos + 1, close);
          this.pos = close + 1;
          return this.call(name, inner);
        }
        if (name === "infinity") return { "": Number.POSITIVE_INFINITY };
        if (name === "pi") return { "": Math.PI };
        if (name === "e") return { "": Math.E };
        throw new Error(`${ident[0]} is not a number or a length`);
      }
      dimension(n, unit) {
        if (unit === "%") return { "%": n };
        if (unit === "rem") return { px: n * this.remPx };
        if (unit === "em") return { em: n };
        const absolute = Object.hasOwn(ABSOLUTE_PX, unit) ? ABSOLUTE_PX[unit] : void 0;
        if (absolute !== void 0) return { px: n * absolute };
        if (WINDOW_WIDTH_UNITS.has(unit)) return { vw: n };
        if (WINDOW_HEIGHT_UNITS.has(unit)) return { vh: n };
        if (unit === "deg") return { deg: n };
        if (unit === "grad") return { deg: n * 0.9 };
        if (unit === "rad") return { deg: n * 180 / Math.PI };
        if (unit === "turn") return { deg: n * 360 };
        throw new Error(`the unit ${unit} is not supported`);
      }
      sub(text) {
        const result = new _Evaluator(text, this.remPx).run();
        if ("error" in result) throw new Error(result.error);
        return result.q;
      }
      call(name, inner) {
        if (name === "calc") return this.sub(inner);
        if (name === "env") {
          const [first] = splitTop(inner, ",");
          const match = /^safe-area-inset-(top|right|bottom|left)$/.exec((first ?? "").trim());
          if (!match) throw new Error(`env(${first ?? ""}) is not supported (only the safe-area insets are)`);
          return { [match[1]]: 1 };
        }
        if (name === "min" || name === "max" || name === "clamp") {
          const args = splitTop(inner, ",").map((arg) => this.sub(arg));
          const unit = singleUnit(args);
          if (unit === null || INSETS.some((side) => side === unit) || unit === "vw" || unit === "vh") {
            throw new Error(`${name}() over different units, or over the device's insets or window, cannot be resolved at build time`);
          }
          const values = args.map((arg) => arg[unit] ?? 0);
          let result;
          if (name === "min") result = Math.min(...values);
          else if (name === "max") result = Math.max(...values);
          else {
            if (values.length !== 3) throw new Error("clamp() takes three arguments");
            result = Math.max(values[0], Math.min(values[1], values[2]));
          }
          return { [unit]: result };
        }
        throw new Error(`${name}() is not supported`);
      }
    };
  }
});

// src/css/properties.ts
function own(table2, key) {
  return Object.hasOwn(table2, key) ? table2[key] : void 0;
}
function around(parts) {
  const [a, b, c, d] = parts;
  if (a === void 0 || parts.length > 4) return null;
  if (b === void 0) return [a, a, a, a];
  if (c === void 0) return [a, b, a, b];
  if (d === void 0) return [a, b, c, b];
  return [a, b, c, d];
}
function pair(parts) {
  const [a, b] = parts;
  if (a === void 0 || parts.length > 2) return null;
  return [a, b ?? a];
}
function edges(keys, write) {
  return (d, text) => {
    const values = around(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one to four values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i]);
  };
}
function twoEdges(keys, write) {
  return (d, text) => {
    const values = pair(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one or two values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i]);
  };
}
function one(key, write) {
  return (d, text) => write(d, key, text);
}
function boxFamily(prefix, cssPrefix, suffix, cssSuffix, write, handlers2) {
  const [top, right, bottom, left] = SIDE_KEYS(prefix, suffix);
  const sides = [top, right, bottom, left];
  handlers2[`${cssPrefix}${cssSuffix}`] = edges(sides, write);
  for (const [name, key] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]]) handlers2[`${cssPrefix}-${name}${cssSuffix}`] = one(key, write);
  handlers2[`${cssPrefix}-inline${cssSuffix}`] = twoEdges([left, right], write);
  handlers2[`${cssPrefix}-block${cssSuffix}`] = twoEdges([top, bottom], write);
  handlers2[`${cssPrefix}-inline-start${cssSuffix}`] = one(`${prefix}Start${suffix}`, write);
  handlers2[`${cssPrefix}-inline-end${cssSuffix}`] = one(`${prefix}End${suffix}`, write);
  handlers2[`${cssPrefix}-block-start${cssSuffix}`] = one(top, write);
  handlers2[`${cssPrefix}-block-end${cssSuffix}`] = one(bottom, write);
}
function noBorder(d) {
  d.set("borderStyle", null);
  for (const key of SIDE_KEYS("border", "Width")) d.set(key, 0);
}
function borderShorthand(widthKeys, colorKeys) {
  return (d, text) => {
    for (const part of splitTop(text, " ")) {
      const word = part.toLowerCase();
      if (word === "solid" || word === "dashed" || word === "dotted") d.set("borderStyle", word);
      else if (word === "none" || word === "hidden") {
        d.set("borderStyle", null);
        for (const key of widthKeys) d.set(key, 0);
      } else if (["double", "groove", "ridge", "inset", "outset"].includes(word)) d.fail(`border style ${word} is not supported`);
      else if (["thin", "medium", "thick"].includes(word) || "q" in evaluate(part, d.env.remPx)) for (const key of widthKeys) borderWidth(d, key, part);
      else d.color([...colorKeys], part);
    }
  };
}
function components(d, text) {
  const out = [];
  for (const part of splitTop(text, " ")) {
    const name = soleVar(part);
    if (name !== null && d.env.lookup(name)?.source === "default") {
      out.push(null);
      continue;
    }
    const resolved = substituteVars(part, d.env.lookup);
    if ("error" in resolved) {
      d.fail(resolved.error);
      return null;
    }
    out.push(resolved.text);
  }
  return out;
}
function convertDeclaration(property, value, env, out, report) {
  const raw = own(rawHandlers, property);
  const handler = raw ?? own(handlers, property);
  const declaration = new Declaration(property, env, out, report);
  if (handler === void 0) {
    declaration.fail(`no React Native style for ${property}`);
    return;
  }
  if (raw !== void 0) {
    raw(declaration, value);
    return;
  }
  const sole = soleVar(value);
  if (sole !== null && env.lookup(sole)?.source === "default") return;
  const resolved = substituteVars(value, env.lookup);
  if ("error" in resolved) {
    declaration.fail(resolved.error);
    return;
  }
  const text = resolved.text.trim();
  if (GLOBAL_KEYWORDS.has(text.toLowerCase())) declaration.fail(`${text} has no meaning in a class table`);
  else if (text === "") declaration.fail("empty value");
  else handler(declaration, text);
}
var emptyResult, isEmptyResult, Declaration, same, spacing, margin, sizing, maxSizing, borderWidth, borderColor, radius, SIDE_KEYS, handlers, decorationLine, rawHandlers, GLOBAL_KEYWORDS;
var init_properties = __esm({
  "src/css/properties.ts"() {
    "use strict";
    init_color();
    init_parse();
    init_table();
    init_values();
    emptyResult = () => ({ style: {}, dynamic: {}, fontRelative: {} });
    isEmptyResult = (result) => Object.keys(result.style).length + Object.keys(result.dynamic).length + Object.keys(result.fontRelative).length === 0;
    Declaration = class {
      // Fields, not parameter properties: Node strips the types of a file it loads itself (the transformer from the sources, `lower-html.ts` through `inline.ts`) and does not do those.
      property;
      env;
      out;
      report;
      constructor(property, env, out, report) {
        this.property = property;
        this.env = env;
        this.out = out;
        this.report = report;
      }
      fail(reason) {
        this.report(this.property, reason);
      }
      // A later declaration of the same key replaces an earlier one, whichever of the three places the earlier one put it in.
      set(key, value) {
        delete this.out.dynamic[key];
        if (key === "lineHeight" || key === "letterSpacing") delete this.out.fontRelative[key];
        this.out.style[key] = value;
      }
      setDynamic(key, value) {
        delete this.out.style[key];
        this.out.dynamic[key] = value;
      }
      setRelative(key, value) {
        delete this.out.style[key];
        this.out.fontRelative[key] = value;
      }
      /** Writes a length to `key`: dp, a percentage string, a keyword (`null` for one that resets the key), or a dynamic value. Returns false (after reporting) when it is none of them. */
      length(key, text, options = {}) {
        const keyword = options.keywords === void 0 ? void 0 : own(options.keywords, text.trim().toLowerCase());
        if (keyword !== void 0) {
          this.set(key, keyword);
          return true;
        }
        if (/^[a-z][a-z-]*$/i.test(text.trim()) && !/^(infinity|pi|e)$/i.test(text.trim())) return this.bad(`${text} has no React Native equivalent`);
        const evaluated = evaluate(text, this.env.remPx);
        if ("error" in evaluated) return this.bad(evaluated.error);
        const length = toLength(evaluated.q, { percent: options.percent === true });
        if ("error" in length) return this.bad(`${text}: ${length.error}`);
        if ("dynamic" in length) this.setDynamic(key, length.dynamic);
        else this.set(key, length.value);
        return true;
      }
      number(key, text, options = {}) {
        const evaluated = evaluate(text, this.env.remPx);
        if ("error" in evaluated) return this.bad(evaluated.error);
        const number = toNumber(evaluated.q, options);
        if ("error" in number) return this.bad(`${text} is not a number`);
        this.set(key, number.value);
        return true;
      }
      color(keys, text) {
        const color = convertColor(text);
        if ("error" in color) return this.bad(color.error);
        for (const key of keys) this.set(key, color.color);
        return true;
      }
      keyword(key, text, map) {
        const value = own(map, text.trim().toLowerCase());
        if (value === void 0) return this.bad(`${text} has no React Native equivalent`);
        this.set(key, value);
        return true;
      }
      quantity(text) {
        const evaluated = evaluate(text, this.env.remPx);
        if ("error" in evaluated) {
          this.bad(evaluated.error);
          return null;
        }
        return evaluated.q;
      }
      bad(reason) {
        this.fail(reason);
        return false;
      }
    };
    same = (...words) => Object.fromEntries(words.map((word) => [word, word]));
    spacing = (d, key, text) => d.length(key, text, { percent: true });
    margin = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
    sizing = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
    maxSizing = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto", none: null } });
    borderWidth = (d, key, text) => d.length(key, text, { keywords: { thin: 1, medium: 3, thick: 5 } });
    borderColor = (d, key, text) => void d.color([key], text);
    radius = (d, key, text) => {
      const q = d.quantity(text);
      if (q === null) return;
      const px = q.px ?? 0;
      if (Object.keys(q).length === 1 && "px" in q && px > 1e6) d.set(key, 9999);
      else d.length(key, text, { percent: true });
    };
    SIDE_KEYS = (prefix, suffix = "") => [`${prefix}Top${suffix}`, `${prefix}Right${suffix}`, `${prefix}Bottom${suffix}`, `${prefix}Left${suffix}`];
    handlers = {};
    boxFamily("padding", "padding", "", "", spacing, handlers);
    boxFamily("margin", "margin", "", "", margin, handlers);
    boxFamily("border", "border", "Width", "-width", borderWidth, handlers);
    boxFamily("border", "border", "Color", "-color", borderColor, handlers);
    {
      const keys = ["top", "right", "bottom", "left"];
      handlers.inset = edges(keys, sizing);
      for (const key of keys) handlers[key] = one(key, sizing);
      handlers["inset-inline"] = twoEdges(["left", "right"], sizing);
      handlers["inset-block"] = twoEdges(["top", "bottom"], sizing);
      handlers["inset-inline-start"] = one("start", sizing);
      handlers["inset-inline-end"] = one("end", sizing);
      handlers["inset-block-start"] = one("top", sizing);
      handlers["inset-block-end"] = one("bottom", sizing);
    }
    for (const [property, key] of [["width", "width"], ["height", "height"], ["min-width", "minWidth"], ["min-height", "minHeight"]]) {
      handlers[property] = one(key, sizing);
    }
    handlers["max-width"] = one("maxWidth", maxSizing);
    handlers["max-height"] = one("maxHeight", maxSizing);
    handlers["border-radius"] = (d, text) => {
      if (text.includes("/")) return d.fail("elliptical radii (a / b) are not supported");
      const values = around(splitTop(text, " "));
      if (values === null) return d.fail(`${text} is not one to four values`);
      const keys = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
      for (const [i, key] of keys.entries()) radius(d, key, values[i]);
    };
    for (const [property, key] of [
      ["border-top-left-radius", "borderTopLeftRadius"],
      ["border-top-right-radius", "borderTopRightRadius"],
      ["border-bottom-right-radius", "borderBottomRightRadius"],
      ["border-bottom-left-radius", "borderBottomLeftRadius"],
      ["border-start-start-radius", "borderStartStartRadius"],
      ["border-start-end-radius", "borderStartEndRadius"],
      ["border-end-start-radius", "borderEndStartRadius"],
      ["border-end-end-radius", "borderEndEndRadius"]
    ]) {
      handlers[property] = (d, text) => {
        if (splitTop(text, " ").length > 1) return d.fail("elliptical radii (two values) are not supported");
        radius(d, key, text);
      };
    }
    handlers["border-style"] = (d, text) => {
      const values = splitTop(text, " ");
      if (values.some((value) => value !== values[0])) return d.fail("a different border style per side is not supported");
      if (values[0] === "none" || values[0] === "hidden") return noBorder(d);
      d.keyword("borderStyle", values[0] ?? "", same("solid", "dashed", "dotted"));
    };
    for (const side of ["top", "right", "bottom", "left", "inline", "block", "inline-start", "inline-end", "block-start", "block-end"]) {
      handlers[`border-${side}-style`] = (d) => d.fail("a border style per side is not supported (React Native has one borderStyle)");
    }
    handlers.border = borderShorthand(SIDE_KEYS("border", "Width"), SIDE_KEYS("border", "Color"));
    for (const side of ["Top", "Right", "Bottom", "Left"]) handlers[`border-${side.toLowerCase()}`] = borderShorthand([`border${side}Width`], [`border${side}Color`]);
    handlers["border-inline"] = borderShorthand(["borderLeftWidth", "borderRightWidth"], ["borderLeftColor", "borderRightColor"]);
    handlers["border-block"] = borderShorthand(["borderTopWidth", "borderBottomWidth"], ["borderTopColor", "borderBottomColor"]);
    handlers["background-color"] = (d, text) => void d.color(["backgroundColor"], text);
    handlers.color = (d, text) => void d.color(["color"], text);
    handlers.background = (d, text) => {
      if (splitTop(text, " ").length > 1 || /^(url|linear-gradient|radial-gradient|conic-gradient)\(/i.test(text)) return d.fail("only a background color is supported");
      d.color(["backgroundColor"], text);
    };
    handlers.display = (d, text) => {
      if (d.keyword("display", text, { flex: "flex", "inline-flex": "flex", block: "flex", "inline-block": "flex", inline: "flex", "flow-root": "flex", none: "none", contents: "contents" })) d.set("htmlDisplay", text.trim().toLowerCase());
    };
    handlers.position = (d, text) => void d.keyword("position", text, same("absolute", "relative", "static"));
    handlers.direction = (d, text) => void d.keyword("direction", text, same("ltr", "rtl"));
    handlers["z-index"] = (d, text) => text.trim() === "auto" ? d.set("zIndex", null) : void d.number("zIndex", text);
    handlers.overflow = (d, text) => {
      const values = splitTop(text, " ");
      if (values.length > 1 && values[0] !== values[1]) return d.fail("a different overflow per axis is not supported");
      d.keyword("overflow", values[0] ?? "", { visible: "visible", hidden: "hidden", clip: "hidden", scroll: "scroll", auto: "scroll" });
    };
    handlers.opacity = (d, text) => void d.number("opacity", text, { percent: true });
    handlers["flex-direction"] = (d, text) => void d.keyword("flexDirection", text, same("row", "row-reverse", "column", "column-reverse"));
    handlers["flex-wrap"] = (d, text) => void d.keyword("flexWrap", text, same("wrap", "nowrap", "wrap-reverse"));
    handlers["flex-grow"] = (d, text) => void d.number("flexGrow", text);
    handlers["flex-shrink"] = (d, text) => void d.number("flexShrink", text);
    handlers["flex-basis"] = (d, text) => void d.length("flexBasis", text, { percent: true, keywords: { auto: "auto" } });
    handlers.flex = (d, text) => {
      const word = text.trim().toLowerCase();
      const presets = { none: [0, 0, "auto"], auto: [1, 1, "auto"], initial: [0, 1, "auto"] };
      const preset = own(presets, word);
      if (preset !== void 0) {
        d.set("flexGrow", preset[0]);
        d.set("flexShrink", preset[1]);
        d.set("flexBasis", preset[2]);
        return;
      }
      const parts = splitTop(text, " ");
      const isFactor = (part) => /^[+-]?(\d+\.?\d*|\.\d+)$/.test(part) || /^calc\(\s*[\d.\s*/+-]+\)$/.test(part);
      const factors = [];
      while (parts.length > 0 && factors.length < 2 && isFactor(parts[0])) factors.push(parts.shift());
      if (parts.length > 1) return d.fail(`${text} is not a flex shorthand`);
      d.number("flexGrow", factors[0] ?? "1");
      d.number("flexShrink", factors[1] ?? "1");
      if (parts[0] === void 0) return d.set("flexBasis", 0);
      d.length("flexBasis", parts[0], { percent: true, keywords: { auto: "auto" } });
      if (d.out.style.flexBasis === "0%") d.set("flexBasis", 0);
    };
    handlers["align-items"] = (d, text) => void d.keyword("alignItems", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", baseline: "baseline" });
    handlers["align-self"] = (d, text) => void d.keyword("alignSelf", text, { auto: "auto", "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", baseline: "baseline" });
    handlers["align-content"] = (d, text) => {
      d.keyword("alignContent", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
    };
    handlers["justify-content"] = (d, text) => {
      d.keyword("justifyContent", text, { "flex-start": "flex-start", start: "flex-start", normal: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
    };
    handlers.gap = (d, text) => {
      const values = pair(splitTop(text, " "));
      if (values === null) return d.fail(`${text} is not one or two values`);
      d.length("rowGap", values[0]);
      d.length("columnGap", values[1]);
    };
    handlers["row-gap"] = (d, text) => void d.length("rowGap", text);
    handlers["column-gap"] = (d, text) => void d.length("columnGap", text);
    handlers["aspect-ratio"] = (d, text) => {
      if (text.trim() === "auto") return d.set("aspectRatio", null);
      const [a, b, extra] = text.split("/");
      if (extra !== void 0 || a?.trim() === "auto") return d.fail(`${text} has no React Native equivalent`);
      const ratio = (part) => {
        const q = d.quantity(part);
        const n = q === null ? null : toNumber(q);
        return n === null || "error" in n ? null : n.value;
      };
      const numerator = ratio(a ?? "");
      const denominator = b === void 0 ? 1 : ratio(b);
      if (numerator === null || denominator === null || denominator === 0) return d.fail(`${text} is not a ratio`);
      d.set("aspectRatio", numerator / denominator);
    };
    handlers["font-size"] = (d, text) => void d.length("fontSize", text);
    handlers["font-weight"] = (d, text) => {
      const word = text.trim().toLowerCase();
      if (word === "normal") return d.set("fontWeight", "400");
      if (word === "bold") return d.set("fontWeight", "700");
      const q = d.quantity(text);
      const n = q === null ? null : toNumber(q);
      if (n === null || "error" in n) return d.fail(`font-weight ${text} is not a number`);
      d.set("fontWeight", String(n.value));
    };
    handlers["font-style"] = (d, text) => void d.keyword("fontStyle", text, { normal: "normal", italic: "italic", oblique: "italic" });
    handlers["font-family"] = (d, text) => {
      const first = (splitTop(text, ",")[0] ?? "").replace(/^["']|["']$/g, "").trim();
      if (first === "") return d.fail("empty font-family");
      const alias = { "ui-monospace": "monospace", "ui-serif": "serif", "ui-sans-serif": "System", "ui-rounded": "System", "system-ui": "System", "-apple-system": "System", blinkmacsystemfont: "System" };
      d.set("fontFamily", own(alias, first.toLowerCase()) ?? first);
    };
    handlers["line-height"] = (d, text) => {
      if (text.trim().toLowerCase() === "normal") return d.set("lineHeight", null);
      const q = d.quantity(text);
      if (q === null) return;
      const dims = Object.keys(q).filter((k) => q[k] !== 0);
      if (dims.length === 1 && dims[0] === "") d.setRelative("lineHeight", clean(q[""]));
      else if (dims.length === 1 && dims[0] === "em") d.setRelative("lineHeight", clean(q.em));
      else if (dims.length === 1 && dims[0] === "%") d.setRelative("lineHeight", clean(q["%"] / 100));
      else d.length("lineHeight", text);
    };
    handlers["letter-spacing"] = (d, text) => {
      if (text.trim().toLowerCase() === "normal") return d.set("letterSpacing", 0);
      const q = d.quantity(text);
      if (q === null) return;
      const dims = Object.keys(q).filter((k) => q[k] !== 0);
      if (dims.length === 1 && dims[0] === "em") d.setRelative("letterSpacing", clean(q.em));
      else d.length("letterSpacing", text);
    };
    handlers["text-align"] = (d, text) => void d.keyword("textAlign", text, { left: "left", right: "right", center: "center", justify: "justify", start: "auto" });
    handlers["text-transform"] = (d, text) => void d.keyword("textTransform", text, same("none", "uppercase", "lowercase", "capitalize"));
    decorationLine = (d, text) => {
      const words = splitTop(text.toLowerCase(), " ");
      if (words.some((word) => !["underline", "line-through", "none"].includes(word))) return d.fail(`${text} is not supported (underline, line-through and none are)`);
      d.set("textDecorationLine", words.join(" "));
    };
    handlers["text-decoration-line"] = decorationLine;
    handlers["text-decoration"] = (d, text) => {
      if (splitTop(text, " ").length > 1) return d.fail("only the decoration line is supported in text-decoration");
      decorationLine(d, text);
    };
    rawHandlers = {
      translate(d, text) {
        if (text.trim() === "none") {
          d.set("transform:translateX", null);
          d.set("transform:translateY", null);
          return;
        }
        const resolved = components(d, text);
        if (resolved === null) return;
        const [x, y, z] = resolved;
        for (const [key, part] of [["transform:translateX", x], ["transform:translateY", y]]) {
          if (part === null || part === void 0) continue;
          const q = d.quantity(part);
          if (q === null) continue;
          if ((q["%"] ?? 0) !== 0) {
            d.fail("a percentage translation depends on the element's own size, which a style cannot express");
            continue;
          }
          const length = toLength(q, { percent: false });
          if ("error" in length) d.fail(`${part}: ${length.error}`);
          else if ("dynamic" in length) d.setDynamic(key, length.dynamic);
          else d.set(key, length.value);
        }
        if (z !== null && z !== void 0 && z !== "0" && z !== "0px") d.fail("translateZ has no React Native equivalent");
      },
      scale(d, text) {
        if (text.trim() === "none") {
          d.set("transform:scaleX", null);
          d.set("transform:scaleY", null);
          return;
        }
        const resolved = components(d, text);
        if (resolved === null) return;
        const [x, y] = resolved;
        const factor = (part) => {
          const q = d.quantity(part);
          const n = q === null ? null : toNumber(q, { percent: true });
          if (n === null || "error" in n) {
            d.fail(`${part} is not a scale factor`);
            return null;
          }
          return n.value;
        };
        if (x !== null && x !== void 0) {
          const value = factor(x);
          if (value !== null) {
            d.set("transform:scaleX", value);
            if (resolved.length === 1) d.set("transform:scaleY", value);
          }
        }
        if (y !== null && y !== void 0) {
          const value = factor(y);
          if (value !== null) d.set("transform:scaleY", value);
        }
      },
      rotate(d, text) {
        if (text.trim() === "none") {
          for (const key of ["transform:rotate", "transform:rotateX", "transform:rotateY"]) d.set(key, null);
          return;
        }
        const resolved = components(d, text);
        if (resolved === null) return;
        const words = resolved.filter((part) => part !== null).join(" ").split(/\s+/);
        const axis = /^[xyz]$/i.test(words[0] ?? "") ? words.shift().toLowerCase() : "z";
        const q = d.quantity(words.join(" "));
        if (q === null) return;
        const angle2 = toAngle(q);
        if ("error" in angle2) return d.fail(`${words.join(" ")} is not an angle`);
        d.set(axis === "x" ? "transform:rotateX" : axis === "y" ? "transform:rotateY" : "transform:rotate", angle2.value);
      }
    };
    handlers["box-shadow"] = (d, text) => {
      if (text.trim().toLowerCase() === "none") return d.set("boxShadow", null);
      const layers = [];
      for (const layer of splitTop(text, ",")) {
        if (layer === "") continue;
        const tokens = splitTop(layer, " ");
        let inset = false;
        let colorText;
        const lengths = [];
        for (const token of tokens) {
          if (token.toLowerCase() === "inset") {
            inset = true;
            continue;
          }
          const q = evaluate(token, d.env.remPx);
          if ("q" in q) {
            const length = toLength(q.q, { percent: false });
            if ("error" in length || "dynamic" in length) return d.fail(`box-shadow length ${token} cannot be resolved at build time`);
            lengths.push(length.value);
          } else colorText = token;
        }
        if (lengths.length < 2 || lengths.length > 4) return d.fail(`box-shadow layer ${layer} needs two to four lengths`);
        if (colorText === void 0) return d.fail("a box-shadow layer without a color takes the text color (currentColor), which is not supported");
        const color = convertColor(colorText);
        if ("error" in color) return d.fail(`box-shadow color: ${color.error}`);
        if (colorAlpha(color.color) === 0) continue;
        const [x, y, blur = 0, spread = 0] = lengths;
        layers.push(`${inset ? "inset " : ""}${x}px ${y}px ${blur}px ${spread}px ${color.color}`);
      }
      d.set("boxShadow", layers.length > 0 ? layers.join(", ") : null);
    };
    handlers.transform = (d, text) => {
      if (text.trim().toLowerCase() !== "none") return d.fail(`transform: ${text} is not supported (the translate, rotate and scale properties are)`);
      for (const key of TRANSFORM_KEYS) d.set(key, null);
    };
    GLOBAL_KEYWORDS = /* @__PURE__ */ new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
  }
});

// src/css/convert.ts
function combine(a, b) {
  const out = { ...a };
  if (b.scheme !== void 0) {
    if (out.scheme !== void 0 && out.scheme !== b.scheme) return null;
    out.scheme = b.scheme;
  }
  if (b.platform !== void 0) {
    if (out.platform !== void 0 && out.platform !== b.platform) return null;
    out.platform = b.platform;
  }
  if (b.minWidth !== void 0) out.minWidth = Math.max(out.minWidth ?? 0, b.minWidth);
  if (b.maxWidth !== void 0) out.maxWidth = Math.min(out.maxWidth ?? Number.POSITIVE_INFINITY, b.maxWidth);
  if (out.minWidth !== void 0 && out.maxWidth !== void 0 && out.minWidth >= out.maxWidth) return null;
  return out;
}
function narrow(base, prelude, remPx) {
  let when = base;
  const queries = splitTop(prelude.toLowerCase(), ",");
  if (queries.length !== 1) return { error: `media query list ${prelude} is not supported` };
  const text = queries[0].replace(/^only\s+/, "");
  if (/^not\s/.test(text)) return { error: `@media ${prelude} is not supported` };
  for (const part of text.split(/\s+and\s+/)) {
    const word = part.trim();
    if (word === "all" || word === "screen") continue;
    const feature = /^\((.*)\)$/.exec(word);
    if (!feature) return { error: `media type ${word} is not supported` };
    const next = parseFeature(feature[1].trim(), remPx);
    if ("error" in next) return next;
    when = when === null ? null : combine(when, next.when);
  }
  return { when };
}
function pixels(text, remPx) {
  const q = evaluate(text, remPx);
  if ("error" in q) return null;
  const dims = Object.keys(q.q).filter((k) => q.q[k] !== 0);
  if (dims.length === 0) return 0;
  return dims.length === 1 && dims[0] === "px" ? q.q.px : null;
}
function parseFeature(feature, remPx) {
  const unsupported = { error: `media feature (${feature}) is not supported` };
  const scheme = /^prefers-color-scheme\s*:\s*(dark|light)$/.exec(feature);
  if (scheme) return { when: { scheme: scheme[1] } };
  const platform = /^platform\s*:\s*(ios|android)$/.exec(feature);
  if (platform) return { when: { platform: platform[1] } };
  const legacy = /^(min|max)-width\s*:\s*(.+)$/.exec(feature);
  if (legacy) {
    const px = pixels(legacy[2], remPx);
    if (px === null) return unsupported;
    return { when: legacy[1] === "min" ? { minWidth: px } : { maxWidth: px } };
  }
  const double = /^(.+?)\s*(<=|<)\s*width\s*(<=|<)\s*(.+)$/.exec(feature);
  if (double) {
    const low = pixels(double[1], remPx);
    const high = pixels(double[4], remPx);
    return low === null || high === null ? unsupported : { when: { minWidth: low, maxWidth: high } };
  }
  const feat = /^width\s*(>=|<=|>|<)\s*(.+)$/.exec(feature);
  if (feat) {
    const px = pixels(feat[2], remPx);
    if (px === null) return unsupported;
    return { when: feat[1] === ">=" || feat[1] === ">" ? { minWidth: px } : { maxWidth: px } };
  }
  const reversed = /^(.+?)\s*(>=|<=|>|<)\s*width$/.exec(feature);
  if (reversed) {
    const px = pixels(reversed[1], remPx);
    if (px === null) return unsupported;
    return { when: reversed[2] === "<=" || reversed[2] === "<" ? { minWidth: px } : { maxWidth: px } };
  }
  return unsupported;
}
function supportsColorMix(prelude) {
  return /^\(\s*color\s*:\s*color-mix\(.*\)\s*\)$/i.test(prelude.trim());
}
function inlineSupports(items) {
  return items.flatMap((item) => item.kind === "at" && item.name === "supports" && item.body !== null && supportsColorMix(item.prelude) ? inlineSupports(item.body) : [item]);
}
function convertCss(css, options = {}) {
  return new Converter(options.remPx ?? 16).run(css);
}
var SILENT_AT_RULES, Converter;
var init_convert = __esm({
  "src/css/convert.ts"() {
    "use strict";
    init_parse();
    init_properties();
    init_values();
    SILENT_AT_RULES = /* @__PURE__ */ new Set(["property", "keyframes", "font-face", "import", "charset", "namespace", "page", "counter-style", "font-palette-values", "font-feature-values", "view-transition"]);
    Converter = class {
      constructor(remPx) {
        this.remPx = remPx;
      }
      remPx;
      layers = /* @__PURE__ */ new Map();
      themeVars = /* @__PURE__ */ new Map();
      propertyDefaults = /* @__PURE__ */ new Map();
      pending = [];
      unsupported = [];
      seen = /* @__PURE__ */ new Set();
      seq = 0;
      run(css) {
        const items = parseCss(css);
        this.registerLayers(items, null);
        this.collect(items, { layer: null, when: {}, blocked: null });
        this.emit(items, { layer: null, when: {}, blocked: null });
        return { table: this.table(), unsupported: this.unsupported };
      }
      // Layers: ranked by the first time a name appears, in a statement or a block.
      registerLayers(items, parent) {
        for (const item of items) {
          if (item.kind === "at" && item.name === "layer") {
            const names = splitTop(item.prelude, ",").filter((name) => name !== "");
            for (const name of names) {
              const qualified = parent === null ? name : `${parent}.${name}`;
              if (!this.layers.has(qualified)) this.layers.set(qualified, this.layers.size);
              if (item.body !== null && names.length === 1) this.registerLayers(item.body, qualified);
            }
          } else if (item.kind === "at" && item.body !== null) this.registerLayers(item.body, parent);
          else if (item.kind === "rule") this.registerLayers(item.body, parent);
        }
      }
      rank(layer, important) {
        if (important) return this.layers.size + 1;
        return layer === null ? this.layers.size : this.layers.get(layer) ?? this.layers.size;
      }
      /** The layer a `@layer` block puts its rules in (an anonymous block stays in the layer around it). */
      qualify(layer, prelude) {
        if (prelude === "") return layer;
        return layer === null ? prelude : `${layer}.${prelude}`;
      }
      // --- Pass 1: variables ---------------------------------------------------------------------------------------------------
      /** Theme variables (`:root`, `:host`), `@property` initial values and the `@layer properties` defaults. */
      collect(items, ctx) {
        for (const item of items) {
          if (item.kind === "at") {
            if (item.name === "layer" && item.body !== null) this.collect(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
            else if (item.name === "property") this.collectProperty(item);
            else if (item.name === "media" && item.body !== null) {
              const media = narrow(ctx.when, item.prelude, this.remPx);
              if (!("error" in media) && media.when !== null) this.collect(item.body, { ...ctx, when: media.when });
            } else if (item.name === "supports" && item.body !== null) {
              if (supportsColorMix(item.prelude) || ctx.layer === "properties") this.collect(item.body, ctx);
            }
          } else if (item.kind === "rule") this.collectRule(item.selector, item.body, ctx);
        }
      }
      collectProperty(item) {
        const initial = item.body?.find((i) => i.kind === "decl" && i.property === "initial-value");
        if (initial !== void 0) this.propertyDefaults.set(item.prelude.trim(), initial.value);
      }
      collectRule(selector, body, ctx) {
        const parts = splitTop(selector, ",").map((part) => classifySelector(part));
        if (ctx.layer === "properties") {
          for (const decl of inlineSupports(body)) {
            if (decl.kind !== "decl" || !decl.property.startsWith("--")) continue;
            if (decl.value.trim() === "initial") this.propertyDefaults.delete(decl.property);
            else this.propertyDefaults.set(decl.property, decl.value);
          }
          return;
        }
        if (!parts.some((part) => part.kind === "root")) return;
        this.collectRootBody(body, ctx);
      }
      collectRootBody(body, ctx) {
        for (const item of inlineSupports(body)) {
          if (item.kind === "decl") {
            if (!item.property.startsWith("--")) continue;
            if (ctx.when.minWidth !== void 0 || ctx.when.maxWidth !== void 0 || ctx.when.platform !== void 0) continue;
            const defs = this.themeVars.get(item.property) ?? [];
            defs.push({ value: item.value, scheme: ctx.when.scheme, rank: this.rank(ctx.layer, item.important), seq: this.seq++ });
            this.themeVars.set(item.property, defs);
          } else if (item.kind === "at" && item.name === "media" && item.body !== null) {
            const media = narrow(ctx.when, item.prelude, this.remPx);
            if (!("error" in media) && media.when !== null) this.collectRootBody(item.body, { ...ctx, when: media.when });
          }
        }
      }
      // --- Pass 2: classes -----------------------------------------------------------------------------------------------------
      emit(items, ctx) {
        for (const item of items) {
          if (item.kind === "decl") continue;
          if (item.kind === "rule") this.emitRule(item.selector, item.body, ctx);
          else if (item.body === null || SILENT_AT_RULES.has(item.name)) continue;
          else if (item.name === "layer") this.emit(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
          else if (item.name === "media") {
            const media = narrow(ctx.when, item.prelude, this.remPx);
            if ("error" in media) this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@media", reason: media.error } });
            else if (media.when !== null) this.emit(item.body, { ...ctx, when: media.when });
          } else if (item.name === "supports") {
            if (supportsColorMix(item.prelude)) this.emit(item.body, ctx);
            else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@supports", reason: `@supports ${item.prelude} is not supported` } });
          } else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: `@${item.name}`, reason: `@${item.name} is not supported` } });
        }
      }
      report(className, property, reason) {
        const key = `${className}\0${property}\0${reason}`;
        if (this.seen.has(key)) return;
        this.seen.add(key);
        this.unsupported.push({ className, property, reason });
      }
      /** What to say about a selector the table cannot hold; element selectors in Tailwind's own layers are not classes and not worth a word. */
      reportSelector(sel, part, ctx) {
        if (sel.className === null) {
          if (ctx.layer === "theme" || ctx.layer === "base" || ctx.layer === "properties") return;
          this.report(part.trim(), "selector", sel.reason);
          return;
        }
        this.report(sel.className, "selector", sel.reason);
      }
      emitRule(selector, body, ctx) {
        for (const part of splitTop(selector, ",")) {
          const sel = classifySelector(part);
          if (sel.kind === "root") continue;
          if (sel.kind === "unsupported") this.reportSelector(sel, part, ctx);
          else if (ctx.blocked !== null) this.report(sel.className, ctx.blocked.property, ctx.blocked.reason);
          else this.emitBody(sel.className, part.trim(), body, ctx, /* @__PURE__ */ new Map());
        }
      }
      /** The rules of one class from a rule body: its declarations in runs, a nested block ending the run before it. */
      emitBody(className, selector, body, ctx, inherited) {
        const items = inlineSupports(body);
        const own2 = new Map(inherited);
        for (const item of items) if (item.kind === "decl" && item.property.startsWith("--")) own2.set(item.property, item.value);
        if (items.length > 0 && items.every((item) => item.kind === "decl" && item.property.startsWith("--"))) {
          this.report(className, [...new Set(items.map((item) => item.property))].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
        }
        let run = [];
        const flush = () => {
          if (run.length > 0) this.emitDeclarations(className, run, ctx, own2);
          run = [];
        };
        for (const item of items) {
          if (item.kind === "decl") {
            if (!item.property.startsWith("--")) run.push(item);
            continue;
          }
          flush();
          this.emitNested(className, selector, item, ctx, own2);
        }
        flush();
      }
      emitNested(className, selector, item, ctx, own2) {
        if (item.kind === "rule") {
          for (const part of splitTop(item.selector, ",")) {
            const full = part.includes("&") ? part.replaceAll("&", selector) : `${selector} ${part}`;
            const sel = classifySelector(full);
            if (sel.kind === "class") this.emitBody(sel.className, full.trim(), item.body, ctx, own2);
            else if (sel.kind === "unsupported") this.report(sel.className ?? className, "selector", sel.reason);
          }
          return;
        }
        if (item.body === null || SILENT_AT_RULES.has(item.name)) return;
        if (item.name === "layer") this.emitBody(className, selector, item.body, ctx, own2);
        else if (item.name === "media") {
          const media = narrow(ctx.when, item.prelude, this.remPx);
          if ("error" in media) this.report(className, "@media", media.error);
          else if (media.when !== null) this.emitBody(className, selector, item.body, { ...ctx, when: media.when }, own2);
        } else this.report(className, `@${item.name}`, `@${item.name} ${item.prelude} is not supported`);
      }
      /** Converts one run of declarations (normal ones, then the `!important` ones above every layer) into rules, once per scheme the values depend on. */
      emitDeclarations(className, decls, ctx, own2) {
        for (const important of [false, true]) {
          const group = decls.filter((decl) => decl.important === important);
          if (group.length === 0) continue;
          const seq = this.seq++;
          const rank = this.rank(ctx.layer, important);
          const results = this.resultsFor(className, group, ctx.when.scheme, own2);
          for (const { scheme, result } of results) {
            if (isEmptyResult(result)) continue;
            const when = { ...ctx.when, ...scheme !== void 0 ? { scheme } : {} };
            const rule = { ...Object.keys(when).length > 0 ? { when } : {}, style: result.style };
            if (Object.keys(result.dynamic).length > 0) rule.dynamic = result.dynamic;
            if (Object.keys(result.fontRelative).length > 0) rule.fontRelative = result.fontRelative;
            this.pending.push({ className, rank, seq, rule });
          }
        }
      }
      /**
       * The declarations' style under each scheme they could apply in: one result when no variable they read has a light/dark pair
       * (or the rule is already in a scheme), two when some does and the styles differ.
       */
      resultsFor(className, decls, scheme, own2) {
        if (scheme !== void 0) return [{ result: this.evaluateDecls(className, decls, scheme, own2).result }];
        const light = this.evaluateDecls(className, decls, "light", own2);
        if (!light.dependsOnScheme) return [{ result: light.result }];
        const dark = this.evaluateDecls(className, decls, "dark", own2);
        if (JSON.stringify(light.result) === JSON.stringify(dark.result)) return [{ result: light.result }];
        return [
          { scheme: "light", result: light.result },
          { scheme: "dark", result: dark.result }
        ];
      }
      evaluateDecls(className, decls, scheme, own2) {
        let dependsOnScheme = false;
        const lookup = (name) => {
          const mine = own2.get(name);
          if (mine !== void 0) return mine.trim() === "initial" ? void 0 : { value: mine, source: "own" };
          const defs = this.themeVars.get(name);
          if (defs !== void 0) {
            if (defs.some((def) => def.scheme !== void 0)) dependsOnScheme = true;
            const applicable = defs.filter((def) => def.scheme === void 0 || def.scheme === scheme);
            const best = applicable.reduce((a, b) => a === void 0 || b.rank > a.rank || b.rank === a.rank && b.seq > a.seq ? b : a, void 0);
            if (best !== void 0) return { value: best.value, source: "theme" };
          }
          const fallback = this.propertyDefaults.get(name);
          return fallback === void 0 ? void 0 : { value: fallback, source: "default" };
        };
        const result = emptyResult();
        for (const decl of decls) convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup }, result, (property, reason) => this.report(className, property, reason));
        return { result, dependsOnScheme };
      }
      // --- Output --------------------------------------------------------------------------------------------------------------
      /** Orders the rules by layer, then source (the light and dark twins of one rule share a place), and groups them by class. */
      table() {
        const sorted = [...this.pending].sort((a, b) => a.rank - b.rank || a.seq - b.seq);
        const classes = /* @__PURE__ */ new Map();
        let order = 0;
        let last = "";
        for (const { className, rank, seq, rule } of sorted) {
          const key = `${rank}:${seq}`;
          if (key !== last) order++;
          last = key;
          const rules = classes.get(className) ?? [];
          rules.push({ order, ...rule });
          classes.set(className, rules);
        }
        return { version: 1, classes: Object.fromEntries(classes) };
      }
    };
  }
});

// src/css/build.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync5, mkdirSync as mkdirSync2, readdirSync as readdirSync2, readFileSync as readFileSync4, statSync, watch, writeFileSync } from "node:fs";
import { createRequire as createRequire3 } from "node:module";
import { dirname as dirname4, extname as extname2, isAbsolute as isAbsolute2, join as join6, relative as relative3, resolve as resolve4, sep as sep4 } from "node:path";
function sourceFiles(root) {
  const files = [];
  const walk2 = (directory) => {
    for (const item of readdirSync2(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const path = join6(directory, item.name);
      if (item.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(item.name)) walk2(path);
      } else if (SOURCE_EXTENSIONS.has(extname2(item.name))) files.push(path);
    }
  };
  if (existsSync5(join6(root, "src"))) walk2(join6(root, "src"));
  return files;
}
function closingBracket(source, start) {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code === 91) depth++;
    else if (code === 93 && --depth === 0) return index + 1;
    else if (code === 32 || code === 34 || code === 96 || code === 10 || code === 13 || code === 9) return -1;
  }
  return -1;
}
function candidatesIn(source, into = /* @__PURE__ */ new Set()) {
  let index = 0;
  while (index < source.length) {
    const start = index;
    while (index < source.length) {
      const code = source.charCodeAt(index);
      if (isClassCharacter(code)) index++;
      else if (code === 91) {
        const end = closingBracket(source, index);
        if (end < 0) break;
        index = end;
      } else break;
    }
    if (index === start) {
      index++;
      continue;
    }
    const token = source.slice(start, index);
    if (token.length > LONGEST_CANDIDATE) continue;
    into.add(token);
    if (token.startsWith("class:")) into.add(token.slice("class:".length));
    const trimmed = token.replace(/[:.]+$/, "");
    if (trimmed !== token && trimmed !== "") into.add(trimmed);
  }
  return into;
}
function candidatesOf(root) {
  const candidates = /* @__PURE__ */ new Set();
  for (const file of sourceFiles(root)) candidatesIn(readFileSync4(file, "utf8"), candidates);
  return [...candidates].sort();
}
function loadTailwind(root) {
  const fromApp = createRequire3(join6(root, "package.json"));
  const install = `pnpm add -D tailwindcss@${TAILWIND_VERSION}`;
  let directory;
  let manifest;
  try {
    const manifestFile = fromApp.resolve("tailwindcss/package.json");
    directory = dirname4(manifestFile);
    manifest = JSON.parse(readFileSync4(manifestFile, "utf8"));
  } catch (error) {
    throw new Error(`expo-svelte: the css option needs Tailwind CSS in the app: ${install} (${error.message.split("\n")[0]})`, { cause: error });
  }
  if (!manifest.version?.startsWith("4.")) throw new Error(`expo-svelte: the css option needs Tailwind CSS 4, the app has ${manifest.version ?? "an unknown version"}: ${install}`);
  return { tailwind: fromApp("tailwindcss"), directory };
}
function exportedStylesheet(exports, key) {
  const pick = (target) => {
    if (typeof target === "string") return target;
    if (target === null || typeof target !== "object") return void 0;
    const conditions = target;
    for (const condition of ["style", "import", "require", "default"]) {
      const found = pick(conditions[condition]);
      if (found !== void 0) return found;
    }
    return void 0;
  };
  if (exports === null || typeof exports !== "object" || Array.isArray(exports)) return key === "." ? pick(exports) : void 0;
  const entries = exports;
  return Object.keys(entries).some((name) => name.startsWith(".")) ? pick(entries[key]) : key === "." ? pick(entries) : void 0;
}
function packageStylesheet(id, base) {
  const name = id.startsWith("@") ? id.split("/").slice(0, 2).join("/") : id.split("/")[0];
  const subpath = id.slice(name.length);
  for (let directory = base; ; directory = dirname4(directory)) {
    const packageDirectory = join6(directory, "node_modules", name);
    const manifestFile = join6(packageDirectory, "package.json");
    if (existsSync5(manifestFile)) {
      const manifest = JSON.parse(readFileSync4(manifestFile, "utf8"));
      let target;
      if (subpath === "") target = exportedStylesheet(manifest.exports, ".") ?? manifest.style ?? (manifest.main?.endsWith(".css") ? manifest.main : void 0);
      else {
        for (const file of [join6(packageDirectory, subpath), join6(packageDirectory, `${subpath}.css`)]) if (existsSync5(file) && statSync(file).isFile()) return file;
        target = exportedStylesheet(manifest.exports, `.${subpath}`);
      }
      return target === void 0 ? void 0 : resolve4(packageDirectory, target);
    }
    if (dirname4(directory) === directory) return void 0;
  }
}
function stylesheetLoader(tailwindDirectory, read) {
  return async (id, base) => {
    let file;
    if (id === "tailwindcss") file = join6(tailwindDirectory, "index.css");
    else if (id.startsWith("tailwindcss/")) file = join6(tailwindDirectory, `${id.slice("tailwindcss/".length).replace(/\.css$/, "")}.css`);
    else if (id.startsWith(".") || isAbsolute2(id)) file = resolve4(base, id);
    else {
      const next = resolve4(base, id);
      file = existsSync5(next) && statSync(next).isFile() ? next : packageStylesheet(id, base);
      if (file === void 0) {
        try {
          file = createRequire3(join6(base, "noop.js")).resolve(id);
        } catch (error) {
          throw new Error(`expo-svelte: cannot resolve @import "${id}" from ${base}: ${error.message.split("\n")[0]}`, { cause: error });
        }
        if (!file.endsWith(".css")) throw new Error(`expo-svelte: cannot resolve @import "${id}" from ${base}: ${id} has no CSS file (a "style" export condition or field, or a .css file)`);
      }
    }
    let content;
    try {
      content = readFileSync4(file, "utf8");
    } catch (error) {
      throw new Error(`expo-svelte: cannot read @import "${id}" from ${base}: ${error.code ?? error.message}`, { cause: error });
    }
    read.add(file);
    return { path: file, base: dirname4(file), content };
  };
}
function tableSource(table2) {
  const lines2 = (entries) => Object.entries(entries).map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`);
  const block = (name, entries) => entries.length === 0 ? "" : `  ${JSON.stringify(name)}: {
    ${entries.join(",\n    ")}
  },
`;
  return `// Generated by expo-svelte (the css option of withExpoSvelte): the classes of the app's CSS as React Native styles.
import type Table from "expo-svelte/classes-table";

export default {
  "version": ${JSON.stringify(table2.version)},
${block("classes", lines2(table2.classes)) || '  "classes": {},\n'}${block("unsupported", lines2(table2.unsupported ?? {}))}} as typeof Table;
`;
}
function unsupportedReasons(unsupported) {
  const reasons = /* @__PURE__ */ new Map();
  for (const { className, property, reason } of unsupported) {
    const line = `${property}: ${reason}`;
    const lines2 = reasons.get(className) ?? [];
    if (!lines2.includes(line)) lines2.push(line);
    reasons.set(className, lines2);
  }
  return Object.fromEntries([...reasons].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([className, lines2]) => [className, lines2.join("; ")]));
}
function writeIfChanged(file, content) {
  let current;
  try {
    current = readFileSync4(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current === content) return false;
  mkdirSync2(dirname4(file), { recursive: true });
  writeFileSync(file, content);
  return true;
}
function inputsOf(candidates, entry, stylesheets) {
  const hash2 = createHash2("sha256");
  hash2.update(candidates.join("\n"));
  for (const sheet of /* @__PURE__ */ new Set([entry, ...stylesheets])) {
    hash2.update("\0");
    try {
      hash2.update(readFileSync4(sheet));
    } catch {
      hash2.update("missing");
    }
  }
  return hash2.digest("hex");
}
async function buildClasses(options) {
  const root = resolve4(options.root);
  const entry = resolve4(root, options.css);
  const file = join6(root, ".expo-svelte", classesTableFile(options.variant));
  if (!existsSync5(entry)) throw new Error(`expo-svelte: the css option names ${options.css}, which is not a file (relative to ${root})`);
  const candidates = candidatesOf(root);
  const previous = built.get(file);
  const inputs = inputsOf(candidates, entry, previous?.result.stylesheets ?? []);
  if (previous !== void 0 && previous.inputs === inputs && existsSync5(file)) return { ...previous.result, changed: false };
  const { tailwind, directory } = loadTailwind(root);
  const read = /* @__PURE__ */ new Set([entry]);
  const skipped = /* @__PURE__ */ new Set();
  const compiler2 = await tailwind.compile(readFileSync4(entry, "utf8"), {
    base: dirname4(entry),
    from: entry,
    loadStylesheet: stylesheetLoader(directory, read),
    loadModule: async (id, base, hint) => {
      skipped.add(`@${hint} "${id}"`);
      return { path: id, base, module: hint === "plugin" ? noPlugin : {} };
    }
  });
  const { table: table2, unsupported } = (options.convert ?? convertCss)(compiler2.build(candidates));
  const reasons = unsupportedReasons(unsupported);
  const written = Object.keys(reasons).length === 0 ? table2 : { ...table2, unsupported: { ...table2.unsupported, ...reasons } };
  const result = { file, changed: writeIfChanged(file, tableSource(written)), unsupported, stylesheets: [...read], skipped: [...skipped] };
  built.set(file, { inputs: inputsOf(candidates, entry, result.stylesheets), result });
  return result;
}
var TAILWIND_VERSION, SOURCE_EXTENSIONS, SKIPPED_DIRECTORIES, LONGEST_CANDIDATE, isClassCharacter, noPlugin, built;
var init_build = __esm({
  "src/css/build.ts"() {
    "use strict";
    init_build2();
    init_package_root();
    init_variant();
    init_convert();
    init_watch_tree();
    TAILWIND_VERSION = "4.3.5";
    SOURCE_EXTENSIONS = /* @__PURE__ */ new Set([".svelte", ".ts", ".js"]);
    SKIPPED_DIRECTORIES = /* @__PURE__ */ new Set(["node_modules", ".expo-svelte"]);
    LONGEST_CANDIDATE = 300;
    isClassCharacter = (code) => code >= 48 && code <= 58 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 45 || code === 95 || code === 47 || code === 46 || code === 37 || code === 35 || code === 33 || code === 64 || code === 42 || code === 40 || code === 41;
    noPlugin = Object.assign(() => ({ handler: () => {
    } }), { __isOptionsFunction: true });
    built = /* @__PURE__ */ new Map();
  }
});

// src/kit/modules.ts
function kitResolution(moduleName) {
  if (Object.hasOwn(KIT_MODULES, moduleName)) return sourceFile(KIT_MODULES[moduleName]);
  if (Object.hasOwn(KIT_UNAVAILABLE, moduleName)) throw new Error(`${moduleName} is not available on the device (expo-svelte): ${KIT_UNAVAILABLE[moduleName]}. The guide's "SvelteKit modules" page lists what is.`);
  return void 0;
}
var KIT_MODULES, KIT_UNAVAILABLE;
var init_modules = __esm({
  "src/kit/modules.ts"() {
    "use strict";
    init_package_root();
    KIT_MODULES = {
      "$app/navigation": "kit/navigation.ts",
      "$app/state": "kit/state.ts",
      "$app/env": "kit/env.ts",
      "$app/environment": "kit/env.ts",
      "$app/paths": "kit/paths.ts"
    };
    KIT_UNAVAILABLE = {
      "$app/forms": "forms submit to a SvelteKit server's actions; use remote functions' `form` (docs: Loading data)",
      "$app/manifest": "the manifest lists the web build's files",
      "$app/service-worker": "a device has no service worker",
      "$app/stores": "SvelteKit 3 removed the stores; use `page` from `$app/state`",
      "$app/env/public": "the app has no SvelteKit environment; read what it needs from the app config (`extra`) with expo-constants"
    };
  }
});

// src/remote/kit.ts
import { createRequire as createRequire4 } from "node:module";
import { dirname as dirname5 } from "node:path";
function findKitRoot() {
  if (kitRootCache === void 0) {
    try {
      kitRootCache = dirname5(require2.resolve("@sveltejs/kit/package.json"));
    } catch {
      kitRootCache = null;
    }
  }
  return kitRootCache;
}
function kitMissingMessage(what) {
  return `${what} needs \`@sveltejs/kit\`, which is not installed (an optional peer dependency of expo-svelte: only remote functions and the web target use it). Install the version the package was written against: \`pnpm add @sveltejs/kit@3.4.0\`, and copy its patch (README, "Apply the patches").`;
}
function kitRoot(what = "The remote function runtime (`expo-svelte/remote`)") {
  const found = findKitRoot();
  if (found === null) throw new Error(kitMissingMessage(what));
  return found;
}
var require2, kitRootCache;
var init_kit = __esm({
  "src/remote/kit.ts"() {
    "use strict";
    require2 = createRequire4(import.meta.url);
  }
});

// src/remote/transform.ts
import { dirname as dirname6, join as join7, relative as relative4, resolve as resolve5 } from "node:path";
import { parse } from "@babel/parser";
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
  return hash(posix(relative4(root, filename)));
}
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
  let ast;
  try {
    ast = parse(source, { sourceType: "module", plugins: typescript ? ["typescript"] : [] });
  } catch (error) {
    throw new RemoteModuleError(filename, `cannot be parsed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { program } = ast;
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
    if (!kind) throw new RemoteModuleError(filename, `\`${name}\` is exported from a remote module but is not the result of a call to \`query\`, \`query.batch\`, \`query.live\`, \`command\`, \`form\` or \`prerender\` imported from "$app/server". All exports from this file must be remote functions, and Metro finds them in the source, so create them in the export itself (\`export const ${name} = query(...)\`).`, at);
    found.push({ name, kind });
  };
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") throw new RemoteModuleError(filename, "Cannot export `default` from a remote module: use named exports instead", statement);
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind === "type") continue;
      throw new RemoteModuleError(filename, "`export *` cannot be used in a remote module: the exports are found in the source of this file", statement);
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
    if (statement.source) throw new RemoteModuleError(filename, "A remote module cannot re-export from another module: the exports are found in the source of this file", statement);
    const declaration = statement.declaration;
    if (declaration) {
      if (declaration.type === "TSTypeAliasDeclaration" || declaration.type === "TSInterfaceDeclaration") continue;
      if (declaration.type !== "VariableDeclaration") throw new RemoteModuleError(filename, `\`${declaration.id?.name ?? "default"}\` exported from a remote module is invalid: all exports from this file must be remote functions`, declaration);
      for (const declarator of declaration.declarations) {
        if (declarator.id.type !== "Identifier") throw new RemoteModuleError(filename, "A remote module cannot export a destructured declaration: each export is one remote function", declarator);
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
function kitGlobalsImport(filename) {
  const path = posix(filename);
  const shadow = SHADOWS.find(({ pattern }) => pattern.test(path));
  return shadow && `
import { ${shadow.names.join(", ")} } from ${JSON.stringify(REMOTE_GLOBALS)};
`;
}
function remoteResolution(specifier, origin) {
  if (specifier.startsWith("@sveltejs/kit/src/")) return join7(kitRoot(), specifier.slice("@sveltejs/kit/".length));
  if (specifier === "@sveltejs/kit/internal") return join7(kitRoot(), "src/exports/internal/index.js");
  const kit = findKitRoot();
  if (kit === null) return void 0;
  const inside = posix(origin).startsWith(`${posix(kit)}/`);
  if (!inside) return void 0;
  switch (specifier) {
    case "#internal":
      return join7(kit, "src/exports/internal/client.js");
    case "#app/internal/transport":
      return join7(kit, "src/runtime/app/internal/transport.js");
    case "#app/paths":
      return shim("paths.ts");
    case "#app/state/client":
      return shim("state.ts");
    case "$app/env":
      return shim("env.ts");
  }
  if (specifier.startsWith(".")) {
    const target = resolve5(dirname6(origin), specifier);
    if (target === join7(kit, "src/runtime/client/client.js")) return shim("client.ts");
    if (target === join7(kit, "src/runtime/client/fetcher.js")) return shim("fetcher.ts");
  }
  return void 0;
}
var REMOTE_RUNTIME, REMOTE_GLOBALS, remoteModulePattern, posix, RemoteModuleError, FUNCTIONS, WRAPPERS, unwrap, propertyName, exportedName, RESERVED, VALID_IDENTIFIER, SHADOWS, shim;
var init_transform = __esm({
  "src/remote/transform.ts"() {
    "use strict";
    init_package_root();
    init_kit();
    init_kit();
    REMOTE_RUNTIME = "expo-svelte/remote/runtime";
    REMOTE_GLOBALS = "expo-svelte/remote/globals";
    remoteModulePattern = /[/.]remote\.[^/]+$/;
    posix = (path) => path.replaceAll("\\", "/");
    RemoteModuleError = class extends Error {
      constructor(filename, message, node) {
        super(`${filename}${node?.loc ? `:${node.loc.start.line}:${node.loc.start.column + 1}` : ""}: ${message}`);
        this.name = "RemoteModuleError";
      }
    };
    FUNCTIONS = /* @__PURE__ */ new Set(["query", "command", "form", "prerender"]);
    WRAPPERS = /* @__PURE__ */ new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression", "ParenthesizedExpression"]);
    unwrap = (node) => WRAPPERS.has(node.type) ? unwrap(node.expression) : node;
    propertyName = (member) => !member.computed && member.property.type === "Identifier" ? member.property.name : member.computed && member.property.type === "StringLiteral" ? member.property.value : void 0;
    exportedName = (node) => node.type === "Identifier" ? node.name : String(node.value);
    RESERVED = /* @__PURE__ */ new Set(["do", "if", "in", "for", "let", "new", "try", "var", "case", "else", "enum", "eval", "null", "this", "true", "void", "with", "await", "break", "catch", "class", "const", "false", "super", "throw", "while", "yield", "delete", "export", "import", "public", "return", "static", "switch", "typeof", "default", "extends", "finally", "package", "private", "continue", "debugger", "function", "arguments", "interface", "protected", "implements", "instanceof"]);
    VALID_IDENTIFIER = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
    SHADOWS = [
      { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/client\/remote-functions\//, names: ["fetch", "location", "navigator", "window", "FinalizationRegistry", "WeakRef", "__SVELTEKIT_DEV__"] },
      { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/form-utils\.js$/, names: ["Blob"] },
      { pattern: /\/node_modules\/@sveltejs\/kit\/src\/runtime\/utils\.js$/, names: ["btoa", "atob"] }
    ];
    shim = (name) => join7(sourceDirectory, "remote/shims", name);
  }
});

// src/vite-native/resolve.ts
import { existsSync as existsSync6, readdirSync as readdirSync3, readFileSync as readFileSync5, statSync as statSync2 } from "node:fs";
import { createRequire as createRequire5 } from "node:module";
import { basename as basename2, dirname as dirname7, extname as extname3, isAbsolute as isAbsolute3, join as join8, relative as relative5, resolve as resolve6, sep as sep5 } from "node:path";
function isFileExactCase(filePath, dirCache) {
  if (!isFile(filePath)) return false;
  const dir = dirname7(filePath);
  const name = basename2(filePath);
  let entries = dirCache?.get(dir);
  if (entries === void 0) {
    try {
      entries = new Set(readdirSync3(dir));
    } catch {
      entries = null;
    }
    dirCache?.set(dir, entries);
  }
  return entries ? entries.has(name) : true;
}
function platformSpecificExtensions(platform) {
  const platPrefix = `.${platform}.`;
  return platformExtensions(platform).filter((ext) => ext.startsWith(platPrefix) || ext.startsWith(".native."));
}
function resolveWithPlatformExtensions(basePath, platform, importer, dirCache) {
  const exts = platformExtensions(platform);
  const platExts = platformSpecificExtensions(platform);
  const importerReal = importer ? realOr(importer) : "";
  const isOk = (candidate) => isFileExactCase(candidate, dirCache) && (!importerReal || importerReal !== realOr(candidate));
  const hasExt = extname3(basePath) !== "";
  if (hasExt) {
    const ext = extname3(basePath);
    const stem = basePath.slice(0, -ext.length);
    if (!stem.endsWith(`.${platform}`) && !stem.endsWith(".native")) {
      const exactPlat = `${stem}.${platform}${ext}`;
      if (isOk(exactPlat)) return exactPlat;
      for (const pExt of platExts) {
        if (!pExt.startsWith(`.${platform}.`)) continue;
        const candidate = stem + pExt;
        if (isOk(candidate)) return candidate;
      }
      const exactNative = `${stem}.native${ext}`;
      if (isOk(exactNative)) return exactNative;
      for (const pExt of platExts) {
        if (!pExt.startsWith(".native.")) continue;
        const candidate = stem + pExt;
        if (isOk(candidate)) return candidate;
      }
    }
    if (isOk(basePath)) return basePath;
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      for (const gExt of [".ts", ".tsx", ".mts", ".cts", ".jsx"]) {
        const candidate = stem + gExt;
        if (isOk(candidate)) return candidate;
      }
    }
  }
  for (const ext of exts) {
    const candidate = basePath + ext;
    if (isOk(candidate)) return candidate;
  }
  for (const ext of exts) {
    const indexCandidate = join8(basePath, `index${ext}`);
    if (isOk(indexCandidate)) return indexCandidate;
  }
  return void 0;
}
function upgradeToPlatformVariant(filePath, importer, platform, dirCache) {
  const ext = extname3(filePath);
  if (!ext || isAssetPath(filePath)) return filePath;
  const stem = filePath.slice(0, -ext.length);
  if (stem.endsWith(`.${platform}`) || stem.endsWith(".native")) return filePath;
  const importerReal = importer ? realOr(importer) : "";
  const isDistinct = (candidate) => isFileExactCase(candidate, dirCache) && importerReal !== realOr(candidate);
  const platExts = platformSpecificExtensions(platform);
  const exactPlat = `${stem}.${platform}${ext}`;
  if (isDistinct(exactPlat)) return exactPlat;
  for (const pExt of platExts) {
    if (!pExt.startsWith(`.${platform}.`)) continue;
    const candidate = stem + pExt;
    if (isDistinct(candidate)) return candidate;
  }
  const exactNative = `${stem}.native${ext}`;
  if (isDistinct(exactNative)) return exactNative;
  for (const pExt of platExts) {
    if (!pExt.startsWith(".native.")) continue;
    const candidate = stem + pExt;
    if (isDistinct(candidate)) return candidate;
  }
  return filePath;
}
function lookupPackageAliasField(spec, importer, platform, cache) {
  if (!importer || importer.startsWith("\0")) return void 0;
  let dir = dirname7(importer);
  let entry;
  const visited = [];
  for (let depth = 0; depth < 8; depth++) {
    if (cache.has(dir)) {
      entry = cache.get(dir);
      break;
    }
    visited.push(dir);
    const manifest = join8(dir, "package.json");
    if (existsSync6(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync5(manifest, "utf8"));
        const merged = {};
        for (const field of [pkg.browser, pkg["react-native"]]) {
          if (field && typeof field === "object" && !Array.isArray(field)) {
            for (const [k, v] of Object.entries(field)) {
              if (v === false || typeof v === "string") merged[k] = v;
            }
          }
        }
        entry = Object.keys(merged).length > 0 ? { dir, map: merged } : null;
      } catch {
        entry = null;
      }
      break;
    }
    const parent = dirname7(dir);
    if (parent === dir) {
      entry = null;
      break;
    }
    dir = parent;
  }
  const resolvedEntry = entry ?? null;
  for (const d of visited) cache.set(d, resolvedEntry);
  if (!resolvedEntry) return void 0;
  const { dir: pkgDir, map } = resolvedEntry;
  let mapped;
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const absTarget = resolve6(dirname7(importer), spec);
    const rel = relative5(pkgDir, absTarget).replaceAll("\\", "/");
    if (!rel.startsWith("..")) {
      const normalized = `./${rel}`;
      const candidates = [normalized];
      if (!extname3(normalized)) {
        candidates.push(`${normalized}.js`, `${normalized}.ts`, `${normalized}.cjs`, `${normalized}.mjs`);
      } else {
        candidates.push(normalized.slice(0, -extname3(normalized).length));
      }
      for (const key of candidates) {
        if (key in map) {
          mapped = map[key];
          break;
        }
      }
    }
  } else if (spec in map) {
    mapped = map[spec];
  }
  if (mapped === void 0) return void 0;
  if (mapped === false) return { kind: "empty" };
  if (mapped.startsWith("./") || mapped.startsWith("../")) {
    const targetFile = resolveWithPlatformExtensions(resolve6(pkgDir, mapped), platform);
    if (!targetFile || realOr(targetFile) === realOr(importer)) return void 0;
    return { kind: "file", path: targetFile };
  }
  return { kind: "specifier", specifier: mapped };
}
function resolvePackageWithPlatformVariants(specifier, importer, appPkgAnchor, platform) {
  const parts = specifier.split("/");
  const pkgName = specifier.startsWith("@") ? parts.length >= 2 ? `${parts[0]}/${parts[1]}` : "" : parts[0] ?? "";
  if (!pkgName) return void 0;
  const subpath = specifier.slice(pkgName.length).replace(/^\//, "");
  const resolvers = [];
  if (importer && !importer.startsWith("\0")) {
    try {
      resolvers.push(createRequire5(importer));
    } catch {
    }
  }
  resolvers.push(createRequire5(appPkgAnchor));
  let pkgJsonPath;
  for (const req of resolvers) {
    try {
      pkgJsonPath = req.resolve(`${pkgName}/package.json`);
      break;
    } catch {
    }
  }
  if (!pkgJsonPath) return void 0;
  const pkgDir = dirname7(pkgJsonPath);
  if (subpath) {
    return resolveWithPlatformExtensions(join8(pkgDir, subpath), platform);
  }
  try {
    const pkg = JSON.parse(readFileSync5(pkgJsonPath, "utf8"));
    const entries = [pkg["react-native"], pkg.module, pkg.main, "index"].filter(
      (v) => typeof v === "string" && v.length > 0
    );
    for (const entry of entries) {
      const hit = resolveWithPlatformExtensions(join8(pkgDir, entry), platform);
      if (hit) return hit;
    }
  } catch {
  }
  return void 0;
}
function generateVirtualRoutes(options) {
  const routesRoot = resolve6(options.root, "src/routes");
  const tree = buildTree(routeFilesSync(routesRoot, { lab: options.lab }));
  const json = (v) => JSON.stringify(v);
  const code = (file) => `require(${json(resolve6(routesRoot, file))}).default`;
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
    const lines2 = [`kind: ${json(node.kind)}, id: ${json(node.id)}, path: ${json(node.path)},`];
    if (node.layoutFile !== void 0) {
      lines2.push(`layoutFile: ${json(node.layoutFile)},${node.layouts ? ` layouts: ${json(node.layouts)},` : ""}`);
      lines2.push(`layout: ${loader(node.layoutFile, node.layouts)},`);
    }
    if (node.kind === "stack") {
      if (node.shellFile !== void 0) lines2.push(`shellFile: ${json(node.shellFile)},`);
      lines2.push(`routes: [
${node.routes.map((r) => `${routeOf(r, `${inner}  `)},`).join("\n")}
${inner}],`);
    } else {
      lines2.push(`panes: [
${node.panes.map((p) => `${inner}  { key: ${json(p.key)}, stack: ${nodeOf(p.stack, `${inner}  `).trimStart()} },`).join("\n")}
${inner}],`);
    }
    return `${indent}{
${lines2.map((l) => `${inner}${l}`).join("\n")}
${indent}}`;
  };
  return `export const variant = ${json(options.variant)};
export const lab = ${options.lab};
export const tree = ${nodeOf(tree, "").trimStart()};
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
function generateVirtualEntry(options) {
  const polyfills = `import "@react-native/js-polyfills/console.js";
import "@react-native/js-polyfills/error-guard.js";
`;
  const prelude = `${polyfills}import { createFabricApp, remountSurfaces } from "expo-svelte/app";
import "expo-svelte/hooks";
`;
  const hot = options.dev ? `if (import.meta.hot) import.meta.hot.accept(() => remountSurfaces());
` : "";
  if (options.customRoot) {
    const rootComp = resolve6(options.root, options.customRoot);
    return `${prelude}import App from ${JSON.stringify(rootComp)};
createFabricApp(App, {});
${hot}`;
  }
  const layout = resolve6(options.root, "src/routes/+layout.mobile.svelte");
  return `${prelude}import App from ${JSON.stringify(layout)};
import { tree } from "expo-svelte/routes";
createFabricApp(App, { tree });
${hot}`;
}
function generateVirtualPublicEnv(env) {
  const lines2 = Object.entries(env).filter(([key]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`);
  return lines2.length > 0 ? `${lines2.join("\n")}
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
function createNativeResolvePlugin(options) {
  const requireFromApp = createRequire5(join8(options.root, "package.json"));
  const reactNativeRoot = dirname7(requireFromApp.resolve("react-native/package.json"));
  const svelteRoot = dirname7((() => {
    try {
      return requireFromApp.resolve("svelte/package.json");
    } catch {
      return createRequire5(import.meta.url).resolve("svelte/package.json");
    }
  })());
  const appPkgAnchor = join8(options.root, "package.json");
  const normalizedPkgRoot = realOr(packageRoot).replaceAll("\\", "/");
  const normalizedAppRoot = realOr(options.root).replaceAll("\\", "/");
  const pushClient = realOr(sourceFile("push/push.svelte.ts"));
  const pushAbsent = sourceFile("push/absent.ts");
  const withoutExt = (p) => p.replace(/\.[cm]?[jt]sx?$/, "");
  const stubbedFiles = /* @__PURE__ */ new Map();
  for (const file of options.stubbedFiles) stubbedFiles.set(withoutExt(resolve6(file)), relative5(options.root, withoutExt(resolve6(file))));
  const stubbedDirs = options.stubbedDirectories.map((dir) => ({
    prefix: resolve6(dir).replace(/[\\/]+$/, "") + sep5,
    label: `${relative5(options.root, resolve6(dir))}/`
  }));
  const disabledLibraries = new Set(
    options.libraries !== void 0 ? libraryNames.filter((name) => !options.libraries.includes(name)) : []
  );
  const liveDirectionRedirects = /* @__PURE__ */ new Map();
  if (options.liveDirectionRoot) {
    const shims = join8(options.liveDirectionRoot, "src", "shims");
    const i18nShim = join8(shims, "I18nManager.js");
    const modalShim = join8(shims, "Modal.js");
    const rnI18n = join8(reactNativeRoot, "Libraries/ReactNative/I18nManager.js");
    const rnModal = join8(reactNativeRoot, "Libraries/Modal/Modal.js");
    if (existsSync6(i18nShim) && existsSync6(rnI18n)) liveDirectionRedirects.set(realOr(rnI18n), i18nShim);
    if (existsSync6(modalShim) && existsSync6(rnModal)) liveDirectionRedirects.set(realOr(rnModal), modalShim);
  }
  const assets = /* @__PURE__ */ new Map();
  const stubContents = /* @__PURE__ */ new Map();
  const pkgAliasCache = /* @__PURE__ */ new Map();
  let cachedClassesCode;
  const registerStub = (name, message) => {
    const id = `${VIRTUAL_STUB_PREFIX}${name}`;
    if (!stubContents.has(id)) stubContents.set(id, esmStubSource(name, options.variant, message));
    return id;
  };
  const expoSvelteExports = JSON.parse(readFileSync5(join8(packageRoot, "package.json"), "utf8")).exports ?? {};
  const resolveExpoSvelteExport = (specifier) => {
    const sub = specifier === "expo-svelte" ? "." : `./${specifier.slice("expo-svelte/".length)}`;
    const entry = expoSvelteExports[sub];
    const pick = (node) => {
      if (typeof node === "string") return join8(packageRoot, node);
      if (node && typeof node === "object") {
        const rec = node;
        for (const cond of ["expo-svelte-source", "default", "import"]) {
          if (cond in rec) {
            const hit = pick(rec[cond]);
            if (hit) return hit;
          }
        }
      }
      return void 0;
    };
    return pick(entry);
  };
  const resolveSvelteImport = (specifier) => {
    const pkg = JSON.parse(readFileSync5(join8(svelteRoot, "package.json"), "utf8"));
    const sub = specifier === "svelte" ? "." : `./${specifier.slice("svelte/".length)}`;
    const entry = pkg.exports?.[sub];
    const pick = (node) => {
      if (typeof node === "string") return join8(svelteRoot, node);
      if (node && typeof node === "object") {
        const rec = node;
        for (const cond of ["browser", "import", "default", "require"]) {
          if (cond in rec) {
            const hit = pick(rec[cond]);
            if (hit) return hit;
          }
        }
      }
      return void 0;
    };
    return pick(entry);
  };
  const dirEntriesCache = /* @__PURE__ */ new Map();
  const context = {
    assets,
    invalidateVirtuals() {
      cachedClassesCode = void 0;
      dirEntriesCache.clear();
    }
  };
  const plugin = {
    name: "expo-svelte:native-resolve",
    enforce: "pre",
    async resolveId(source, importer, resolveOpts) {
      if (source.startsWith("\0expo-svelte:")) return source;
      if (source === "virtual:expo-svelte/entry") return VIRTUAL_ENTRY;
      const qIdx = source.indexOf("?");
      if (qIdx >= 0) {
        const query = source.slice(qIdx + 1);
        const params = new URLSearchParams(query);
        if (params.has("raw")) {
          const bareSource = source.slice(0, qIdx);
          const candidate = isAbsolute3(bareSource) ? bareSource : importer && !importer.startsWith("\0") && (bareSource.startsWith("./") || bareSource.startsWith("../")) ? resolve6(dirname7(importer), bareSource) : void 0;
          if (candidate && isFile(candidate)) return `${VIRTUAL_RAW_PREFIX}${candidate}`;
          const viaResolve = await this.resolve(bareSource, importer, { ...resolveOpts, skipSelf: true });
          const clean2 = viaResolve?.id.split("?")[0];
          if (clean2 && !clean2.startsWith("\0") && isFile(clean2)) return `${VIRTUAL_RAW_PREFIX}${clean2}`;
        }
      }
      const fromEntry = importer === VIRTUAL_ENTRY || importer !== void 0 && importer.replaceAll("\\", "/").endsWith("/.expo-svelte/entry.ts");
      if (source === "expo-svelte/routes" || source === "./routes" && fromEntry) return VIRTUAL_ROUTES;
      if (source === "expo-svelte/hooks" || source === "./hooks" && fromEntry) return VIRTUAL_HOOKS;
      if (source === "expo-svelte/classes-table") return options.css ? VIRTUAL_CLASSES : sourceFile("css/empty-table.ts");
      if (source === "$env/static/public") return VIRTUAL_ENV_PUBLIC;
      if (isServerOnlySpecifier(source)) {
        throw new Error(`Server-only import in native bundle: ${source}`);
      }
      const aliasedCrypto = NODE_CRYPTO.has(source);
      let moduleName = aliasedCrypto ? QUICK_CRYPTO : source;
      const effectiveImporter = aliasedCrypto ? join8(options.root, "package.json") : importer;
      if (!aliasedCrypto) {
        const pkgAlias = lookupPackageAliasField(moduleName, effectiveImporter, options.platform, pkgAliasCache);
        if (pkgAlias?.kind === "empty") return VIRTUAL_EMPTY;
        if (pkgAlias?.kind === "file") return pkgAlias.path;
        if (pkgAlias?.kind === "specifier") moduleName = pkgAlias.specifier;
      }
      if (moduleName === "expo-crypto" && options.expoCryptoShim) {
        return VIRTUAL_EXPO_CRYPTO;
      }
      const stubbedPkg = options.stubbedPackages.find((name) => isInPackage(moduleName, name));
      if (stubbedPkg !== void 0) return registerStub(stubbedPkg);
      if (stubbedFiles.size > 0 && effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../"))) {
        const key = withoutExt(resolve6(dirname7(effectiveImporter), moduleName));
        const label = stubbedFiles.get(key);
        if (label !== void 0) return registerStub(label);
      }
      if (effectiveImporter) {
        const remote = remoteResolution(moduleName, effectiveImporter);
        if (remote !== void 0) return remote;
      }
      const kit = kitResolution(moduleName);
      if (kit !== void 0) return kit;
      if (moduleName === "expo-svelte" || moduleName.startsWith("expo-svelte/")) {
        const selfTarget = resolveExpoSvelteExport(moduleName);
        if (selfTarget) return selfTarget;
      }
      if (moduleName === "svelte/reactivity/window") return sourceFile("reactivity-window.ts");
      if (moduleName === "svelte" || moduleName.startsWith("svelte/")) {
        const svelteFile = resolveSvelteImport(moduleName);
        if (svelteFile) return svelteFile;
      }
      if (moduleName === "react-native" && effectiveImporter && isLiteOrigin(effectiveImporter)) {
        return sourceFile("fabric/react-native-lite.ts");
      }
      if (moduleName === "esm-env") return sourceFile("environment.ts");
      if (options.dev && (moduleName === "react-native/Libraries/Utilities/HMRClient" || moduleName === "react-native/Libraries/Utilities/HMRClient.js" || moduleName === "@expo/metro/metro-runtime/modules/HMRClient" || moduleName === "metro-runtime/src/modules/HMRClient")) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }
      if (moduleName.startsWith("@react-native/js-polyfills/")) {
        const rnReq = createRequire5(join8(reactNativeRoot, "package.json"));
        try {
          return rnReq.resolve(moduleName);
        } catch {
          return requireFromApp.resolve(moduleName);
        }
      }
      if (moduleName === "react-native/asset-registry") {
        const hit = resolveWithPlatformExtensions(join8(reactNativeRoot, "src/asset-registry"), options.platform);
        if (hit) return hit;
      }
      if (moduleName.startsWith("react-native/Libraries/") || moduleName.startsWith("react-native/src/")) {
        const subpath = moduleName.slice("react-native/".length);
        const hit = resolveWithPlatformExtensions(join8(reactNativeRoot, subpath), options.platform);
        if (hit) {
          const rewritten2 = rewriteResolvedFile(hit);
          if (rewritten2) return rewritten2;
          const liveRedirect2 = liveDirectionRedirects.get(realOr(hit));
          if (liveRedirect2 && (!options.liveDirectionRoot || !effectiveImporter?.startsWith(options.liveDirectionRoot))) {
            return liveRedirect2;
          }
          return hit;
        }
      }
      const vendored = vendoredImport(moduleName);
      const maybeOptional = vendored ?? (moduleName.startsWith("#vendor/") ? vendoredImport(moduleName.slice("#vendor/".length)) : void 0);
      if (maybeOptional && disabledLibraries.has(maybeOptional.vendored.name)) {
        return registerStub(maybeOptional.vendored.name, enableMessage(maybeOptional.vendored.name));
      }
      if (vendored) {
        const target = vendored.subpath ? join8(vendoredRoot(vendored.vendored.name), vendored.subpath) : vendoredRoot(vendored.vendored.name);
        const direct = resolveWithPlatformExtensions(target, options.platform);
        if (direct) return direct;
        const resolved2 = await this.resolve(target, effectiveImporter, { ...resolveOpts, skipSelf: true });
        if (resolved2) return upgradeToPlatformVariant(resolved2.id, effectiveImporter, options.platform);
      }
      if (isAssetPath(moduleName)) {
        const candidatePath = isAbsolute3(moduleName) ? moduleName : effectiveImporter && (moduleName.startsWith("./") || moduleName.startsWith("../")) ? resolve6(dirname7(effectiveImporter), moduleName) : void 0;
        if (candidatePath) {
          const discovered = discoverAsset(candidatePath, options.root, options.platform);
          if (discovered) {
            assets.set(discovered.canonicalPath, discovered);
            return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
          }
        }
      }
      const isBare = !moduleName.startsWith(".") && !isAbsolute3(moduleName) && !moduleName.startsWith("#") && !moduleName.startsWith("$");
      let resolved = null;
      if (isBare) {
        if (!effectiveImporter || effectiveImporter.startsWith("\0")) {
          resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
        } else {
          const normImp = realOr(effectiveImporter).replaceAll("\\", "/");
          const outsideApp = !normImp.startsWith(`${normalizedAppRoot}/`) || normImp.startsWith(`${normalizedPkgRoot}/`);
          const inNodeModules = normImp.includes("/node_modules/") && !normImp.startsWith(`${normalizedPkgRoot}/`);
          if (outsideApp && !inNodeModules) {
            resolved = await this.resolve(moduleName, appPkgAnchor, { ...resolveOpts, skipSelf: true });
          }
        }
      }
      if (!resolved) {
        resolved = await this.resolve(moduleName, effectiveImporter, { ...resolveOpts, skipSelf: true });
      }
      if (!resolved) {
        if (moduleName.startsWith("./") || moduleName.startsWith("../") || isAbsolute3(moduleName)) {
          const base = isAbsolute3(moduleName) ? moduleName : effectiveImporter && !effectiveImporter.startsWith("\0") ? resolve6(dirname7(effectiveImporter), moduleName) : void 0;
          const platHit = base ? resolveWithPlatformExtensions(base, options.platform, effectiveImporter) : void 0;
          if (platHit) resolved = { id: platHit, external: false };
        } else if (isBare) {
          const pkgPlatHit = resolvePackageWithPlatformVariants(moduleName, effectiveImporter, appPkgAnchor, options.platform);
          if (pkgPlatHit) resolved = { id: pkgPlatHit, external: false };
        }
      }
      if (!resolved || resolved.external) {
        if (isBare) {
          const pkgReqFromPkg = createRequire5(join8(packageRoot, "package.json"));
          for (const candidate of [`${moduleName}/`, moduleName]) {
            for (const req of [
              ...effectiveImporter && !effectiveImporter.startsWith("\0") ? [createRequire5(effectiveImporter)] : [],
              requireFromApp,
              pkgReqFromPkg
            ]) {
              try {
                const hit = req.resolve(candidate);
                if (isAbsolute3(hit)) {
                  resolved = { id: hit, external: false };
                  break;
                }
              } catch {
              }
            }
            if (resolved && !resolved.external) break;
          }
        }
      }
      if (!resolved || resolved.external) return resolved;
      let cleanPath = resolved.id.split("?")[0] ?? resolved.id;
      if (cleanPath.startsWith("\0")) return resolved;
      if (!isFileExactCase(cleanPath, dirEntriesCache)) {
        const ext = extname3(cleanPath);
        const stem = ext ? cleanPath.slice(0, -ext.length) : cleanPath;
        const exactHit = resolveWithPlatformExtensions(stem, options.platform, effectiveImporter, dirEntriesCache);
        cleanPath = exactHit ?? realOr(cleanPath);
      }
      if (isAssetPath(cleanPath)) {
        const discovered = discoverAsset(cleanPath, options.root, options.platform);
        if (discovered) {
          assets.set(discovered.canonicalPath, discovered);
          return `${VIRTUAL_ASSET_PREFIX}${discovered.canonicalPath}`;
        }
      }
      let finalPath = upgradeToPlatformVariant(cleanPath, effectiveImporter, options.platform, dirEntriesCache);
      if (vendored === void 0) {
        const redirected = redirectVendoredNodeModule(finalPath);
        if (redirected !== void 0) {
          if (options.stubbedPackages.includes(redirected.name)) return registerStub(redirected.name);
          if (disabledLibraries.has(redirected.name)) return registerStub(redirected.name, enableMessage(redirected.name));
          if (redirected.exactFile) {
            finalPath = upgradeToPlatformVariant(redirected.exactFile, effectiveImporter, options.platform);
          } else {
            const vendorResolved = await this.resolve(redirected.rootDir, effectiveImporter, { ...resolveOpts, skipSelf: true });
            if (vendorResolved) finalPath = upgradeToPlatformVariant(vendorResolved.id, effectiveImporter, options.platform);
          }
        }
      }
      const fileLabel = stubbedFiles.get(withoutExt(finalPath));
      if (fileLabel !== void 0) return registerStub(fileLabel);
      for (const dir of stubbedDirs) {
        if (finalPath.startsWith(dir.prefix)) return registerStub(dir.label);
      }
      if (finalPath.endsWith("push.svelte.ts") && options.pushOff && realOr(finalPath) === pushClient) {
        return pushAbsent;
      }
      if (options.dev && finalPath.replaceAll("\\", "/").endsWith("react-native/Libraries/Utilities/HMRClient.js")) {
        return sourceFile("fabric/vite-hmr-client.ts");
      }
      const rewritten = rewriteResolvedFile(finalPath);
      if (rewritten) return rewritten;
      const liveRedirect = liveDirectionRedirects.get(realOr(finalPath));
      if (liveRedirect && (!options.liveDirectionRoot || !effectiveImporter?.startsWith(options.liveDirectionRoot))) {
        return liveRedirect;
      }
      if (isServerOnlyFile(finalPath)) {
        throw new Error(`Server-only file in native bundle: ${finalPath}`);
      }
      return finalPath === resolved.id ? resolved : finalPath;
    },
    async load(id) {
      if (id === VIRTUAL_EMPTY) return "export default {};\n";
      if (id === VIRTUAL_ENTRY) return generateVirtualEntry(options);
      if (id === VIRTUAL_ROUTES) return generateVirtualRoutes(options);
      if (id === VIRTUAL_HOOKS) return generateVirtualHooks(options);
      if (id === VIRTUAL_ENV_PUBLIC) return generateVirtualPublicEnv(options.publicEnv);
      if (id === VIRTUAL_EXPO_CRYPTO) return expoCryptoShimSource();
      if (id === VIRTUAL_CLASSES) {
        if (cachedClassesCode === void 0 && options.css) {
          const built2 = await buildClasses({ root: options.root, css: options.css, variant: options.variant });
          cachedClassesCode = readFileSync5(built2.file, "utf8");
        }
        return cachedClassesCode ?? "export const classes = {};\n";
      }
      if (id.startsWith(VIRTUAL_STUB_PREFIX)) {
        return stubContents.get(id) ?? esmStubSource(id.slice(VIRTUAL_STUB_PREFIX.length), options.variant);
      }
      if (id.startsWith(VIRTUAL_ASSET_PREFIX)) {
        const canonical = id.slice(VIRTUAL_ASSET_PREFIX.length);
        const asset = assets.get(canonical);
        if (!asset) throw new Error(`expo-svelte: missing discovered asset for ${canonical}`);
        return { code: assetModuleSource(asset), map: null, moduleType: "js" };
      }
      if (id.startsWith(VIRTUAL_RAW_PREFIX)) {
        const filePath = id.slice(VIRTUAL_RAW_PREFIX.length);
        return { code: `export default ${JSON.stringify(readFileSync5(filePath, "utf8"))};
`, map: null, moduleType: "js" };
      }
      return null;
    }
  };
  return { plugin, context };
}
var VIRTUAL_ENTRY, VIRTUAL_ROUTES, VIRTUAL_HOOKS, VIRTUAL_CLASSES, VIRTUAL_ENV_PUBLIC, VIRTUAL_EMPTY, VIRTUAL_STUB_PREFIX, VIRTUAL_ASSET_PREFIX, VIRTUAL_RAW_PREFIX, VIRTUAL_EXPO_CRYPTO, isFile;
var init_resolve = __esm({
  "src/vite-native/resolve.ts"() {
    "use strict";
    init_route_tree();
    init_build2();
    init_build();
    init_modules();
    init_libraries();
    init_native_resolution();
    init_package_root();
    init_transform();
    init_vendored();
    init_assets();
    VIRTUAL_ENTRY = "\0expo-svelte:entry";
    VIRTUAL_ROUTES = "\0expo-svelte:routes";
    VIRTUAL_HOOKS = "\0expo-svelte:hooks";
    VIRTUAL_CLASSES = "\0expo-svelte:classes-table";
    VIRTUAL_ENV_PUBLIC = "\0expo-svelte:env-public";
    VIRTUAL_EMPTY = "\0expo-svelte:empty";
    VIRTUAL_STUB_PREFIX = "\0expo-svelte:stub:";
    VIRTUAL_ASSET_PREFIX = "\0expo-svelte:asset:";
    VIRTUAL_RAW_PREFIX = "\0expo-svelte:raw:";
    VIRTUAL_EXPO_CRYPTO = "\0expo-svelte:expo-crypto";
    isFile = (p) => {
      try {
        return statSync2(p).isFile();
      } catch {
        return false;
      }
    };
  }
});

// src/css/inline.ts
function convertInlineStyle(text) {
  const out = emptyResult();
  const problems = [];
  const env = { remPx: 16, lookup: () => void 0 };
  for (const item of parseCss(text)) {
    if (item.kind !== "decl") {
      problems.push(`${item.kind === "rule" ? item.selector : `@${item.name}`} is not a declaration`);
      continue;
    }
    convertDeclaration(item.property, item.value, env, out, (property, reason) => problems.push(`${property}: ${reason}`));
  }
  for (const key in out.dynamic) problems.push(`${key}: a viewport or safe-area unit is only for classes (\`w-[50vw]\`); a style written at build time cannot know the device`);
  if (problems.length > 0) return { error: problems.join("; ") };
  const style = {};
  for (const key in out.style) {
    const value = out.style[key];
    if (value !== null && value !== void 0) style[key] = value;
  }
  const transform = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in style)) continue;
    transform.push({ [key.slice(TRANSFORM_PREFIX.length)]: style[key] });
    delete style[key];
  }
  if (transform.length > 0) style.transform = [...transform, ...Array.isArray(style.transform) ? style.transform : []];
  if (Object.keys(out.fontRelative).length > 0) style.fontRelative = out.fontRelative;
  return { style };
}
var TRANSFORM_PREFIX;
var init_inline = __esm({
  "src/css/inline.ts"() {
    "use strict";
    init_parse();
    init_properties();
    init_table();
    TRANSFORM_PREFIX = "transform:";
  }
});

// src/html-tags.ts
function hostTagOf(name) {
  const kind = Object.hasOwn(ELEMENTS, name) ? ELEMENTS[name] : void 0;
  return kind === void 0 ? void 0 : HOST_TAGS[kind];
}
var ELEMENTS, INLINE, HOST_TAGS, USER_AGENT_STYLES;
var init_html_tags = __esm({
  "src/html-tags.ts"() {
    "use strict";
    ELEMENTS = {};
    for (const name of "div section header footer main nav article aside ul ol li form label figure fieldset dl dd".split(" ")) ELEMENTS[name] = "view";
    for (const name of "p span h1 h2 h3 h4 h5 h6 strong b em i small code blockquote figcaption dt mark kbd time abbr s u del ins q cite sub sup var samp dfn data".split(" ")) ELEMENTS[name] = "text";
    Object.assign(ELEMENTS, { button: "button", a: "link", img: "image", input: "input", textarea: "textarea", dialog: "dialog", pre: "pre", br: "br", hr: "rule" });
    INLINE = new Set("span strong b em i small code a br mark kbd time abbr s u del ins q cite sub sup var samp dfn data".split(" "));
    HOST_TAGS = {
      view: "native-view",
      rule: "native-view",
      text: "native-text",
      pre: "native-text",
      button: "native-pressable",
      link: "native-pressable",
      image: "native-image"
    };
    USER_AGENT_STYLES = new Set("b strong em i cite dfn var u ins s del code kbd samp pre small sub sup mark h1 h2 h3 h4 h5 h6".split(" "));
  }
});

// src/lower-html.ts
function mayHaveHtml(content) {
  return OPENING.test(content);
}
function unflattenable(text) {
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"' || char === "'") {
      for (at++; at < text.length && text[at] !== char; at++) if (text[at] === "\\") at++;
    } else if (char === "`") {
      const from = at;
      for (at++; at < text.length && text[at] !== "`"; at++) if (text[at] === "\\") at++;
      if (text.slice(from, at).includes("\n")) return true;
    } else if (char === "/" && text[at + 1] === "/") return true;
    else if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 1;
    }
  }
  return false;
}
function isFunctionLiteral(expression) {
  return expression.type === "ArrowFunctionExpression" || expression.type === "FunctionExpression";
}
function oneLine(text) {
  return unflattenable(text) ? text : text.replace(/[ \t]*\r?\n[ \t]*/g, " ");
}
function repeatableSource(content, expression) {
  const reads = (node) => {
    if (!READ_ONLY.has(node.type) || node.type === "TemplateElement" && node.value.raw.includes("\n")) return false;
    for (const key in node) {
      if (key === "metadata" || key === "type" || key === "start" || key === "end" || key === "loc") continue;
      const value = node[key];
      if (value && typeof value === "object" && !(Array.isArray(value) ? value.every((item) => item === null || typeof item !== "object" || reads(item)) : typeof value.type !== "string" || reads(value))) return false;
    }
    return true;
  };
  const source = content.slice(expression.start, expression.end);
  if (!reads(expression)) return void 0;
  const flat = oneLine(source);
  return flat.includes("\n") ? void 0 : flat;
}
function bindThisText(content, attribute, spreads) {
  const expression = attribute.expression;
  if (expression.type === "SequenceExpression") return void 0;
  const keys = [];
  const collect = (node) => {
    if (node.type !== "MemberExpression") return;
    collect(node.object);
    if (node.computed && node.property.type !== "Literal") keys.push(node.property);
  };
  collect(expression);
  let target = content.slice(expression.start, expression.end);
  for (let index = keys.length - 1; index >= 0; index--) {
    const key = keys[index];
    target = `${target.slice(0, key.start - expression.start)}__k[${index}]${target.slice(key.end - expression.start)}`;
  }
  target = oneLine(target);
  const call = `${BIND_HELPER}((__k, __v) => (${target} = __v), (__k) => ${target}, [${keys.map((key) => content.slice(key.start, key.end)).join(", ")}])`;
  return `ref={${spreads ? `${VALUE_HELPER}(${call})` : call}}`;
}
function lowerHtml(ast, content, filename, warn = () => {
}) {
  const out = { elements: /* @__PURE__ */ new Map(), edits: [], helpers: /* @__PURE__ */ new Set(), imports: [], setup: [] };
  const problems = [];
  const components2 = /* @__PURE__ */ new Set();
  let link = false;
  const slice = (node) => content.slice(node.start, node.end);
  const where = (node) => {
    const before2 = content.slice(0, node.start);
    return `${filename ?? "component"}:${lines(before2) + 1}:${node.start - before2.lastIndexOf("\n")}`;
  };
  const fail = (node, message) => {
    problems.push(`${where(node)} ${message}`);
  };
  const replace = (start, end, text) => {
    const lost = lines(content.slice(start, end)) - lines(text);
    out.edits.push({ start, end, text: lost > 0 ? text + "\n".repeat(lost) : text });
  };
  const edited = /* @__PURE__ */ new Set();
  const replaceNode = (node, text) => {
    edited.add(node);
    replace(node.start, node.end, text);
  };
  const moveOut = (node, written) => {
    edited.add(node);
    out.edits.push({ start: node.start, end: node.end, text: "" });
    const lost = lines(slice(node)) - lines(written);
    return lost > 0 ? written + "\n".repeat(lost) : written;
  };
  const rename = (attribute, to) => {
    edited.add(attribute);
    if (content[attribute.start] === "{") out.edits.push({ start: attribute.start, end: attribute.start, text: `${to}=` });
    else out.edits.push({ start: attribute.start, end: attribute.start + attribute.name.length, text: to });
  };
  const helper = (name) => {
    out.helpers.add(name);
    return name;
  };
  const attributeNamed = (node, name) => node.attributes.find((attribute) => attribute.type === "Attribute" && attribute.name === name);
  const directive = (node, type, name) => node.attributes.find((attribute) => attribute.type === type && attribute.name === name);
  const expressionSource = (expression) => content.slice(expression.start, expression.end);
  const staticText = (attribute) => {
    const value = attribute.value;
    if (value === true) return void 0;
    if (Array.isArray(value)) return value.every((part) => part.type === "Text") ? value.map((part) => part.data).join("") : void 0;
    return value.type === "ExpressionTag" && value.expression.type === "Literal" && typeof value.expression.value === "string" ? value.expression.value : void 0;
  };
  const valueSource = (attribute) => {
    const value = attribute.value;
    if (value === true) return "true";
    if (!Array.isArray(value)) return expressionSource(value.expression);
    const parts = value;
    if (parts.length === 1 && parts[0].type === "ExpressionTag") return expressionSource(parts[0].expression);
    if (parts.every((part) => part.type === "Text")) return JSON.stringify(parts.map((part) => part.data).join(""));
    let template = "`";
    for (const part of parts) template += part.type === "Text" ? part.data.replace(/[`\\$]/g, (match) => `\\${match}`) : `\${(${expressionSource(part.expression)}) ?? ""}`;
    return `${template}\``;
  };
  const handlerSource = (attribute, web2) => {
    if (attribute.type === "Attribute" && attribute.name === `on${web2}` && attribute.value !== true && !Array.isArray(attribute.value)) return { source: expressionSource(attribute.value.expression), expression: attribute.value.expression };
    if (attribute.type === "OnDirective" && attribute.name === web2 && attribute.expression && attribute.modifiers.length === 0) return { source: expressionSource(attribute.expression), expression: attribute.expression };
    return void 0;
  };
  const handlerOf = (node, web2) => {
    const spread = node.attributes.some((attribute) => attribute.type === "SpreadAttribute");
    for (const attribute of node.attributes) {
      const found = handlerSource(attribute, web2);
      if (found !== void 0) return { attribute, ...found, spread };
    }
    return void 0;
  };
  const nativeHandler = (found, to) => {
    const name = to === "onPress" && !found.spread && !isFunctionLiteral(found.expression) ? "nativeOnPress" : to;
    if (found.attribute.type === "Attribute") rename(found.attribute, name);
    else replaceNode(found.attribute, `${name}={${found.source}}`);
  };
  const wrappedHandler = (found, to, parameter, call) => {
    replaceNode(found.attribute, `${to}={(${parameter}) => (${found.source})?.(${call})}`);
  };
  const numberAttribute = (attribute, name = attribute.name) => {
    const text = staticText(attribute);
    if (text === void 0 || !NUMBER.test(text.trim())) return false;
    replaceNode(attribute, `${name}={${Number.parseFloat(text)}}`);
    return true;
  };
  const unsupportedBinding = (node, attribute, hint) => {
    fail(attribute, `bind:${attribute.name} on <${node.name}> is not supported on native: ${hint}`);
  };
  const rejectDirectives = (node, allowed = () => false) => {
    for (const attribute of node.attributes) {
      if (attribute.type === "ClassDirective" && !allowed(attribute)) fail(attribute, `class:${attribute.name} on <${node.name}> is not supported on native here: give \`class\` an array or an object (\`class={[...]}\`)`);
      else if (attribute.type === "BindDirective" && attribute.name !== "this" && !allowed(attribute)) {
        const sizes = /^(?:client|offset)(?:Width|Height)$|^contentRect$|^contentBoxSize$|^borderBoxSize$|^devicePixelContentBoxSize$/;
        unsupportedBinding(node, attribute, sizes.test(attribute.name) ? "measure with `onLayout`" : "there is nothing to bind to on a native view");
      }
    }
  };
  const warnUnhandled = (node, handled) => {
    for (const attribute of node.attributes) {
      if (attribute.type === "OnDirective" && !edited.has(attribute)) {
        const modifiers = attribute.modifiers.map((modifier) => `|${modifier}`).join("");
        const source = handlerSource(attribute, attribute.name);
        if (source === void 0) {
          fail(attribute, `on:${attribute.name}${modifiers} on <${node.name}> is not supported on native: write the \`on${attribute.name}\` attribute with a function, and call \`event.preventDefault()\` in it for a modifier`);
          continue;
        }
        replaceNode(attribute, `on${attribute.name}={${source.source}}`);
      }
      const event = attribute.type === "Attribute" && attribute.value !== true && /^on[a-z]+$/.test(attribute.name) ? attribute.name.slice(2) : attribute.type === "OnDirective" ? attribute.name : void 0;
      if (event === void 0 || handled.includes(event)) continue;
      warn(`${where(attribute)} ${attribute.type === "Attribute" ? attribute.name : `on:${event}`} on <${node.name}> never runs on a device: a native element has no "${event}" event (the web still calls it)`);
    }
  };
  const lowerStyle = (node, property, handled, generated) => {
    const attribute = attributeNamed(node, "style");
    const directives = node.attributes.filter((other) => other.type === "StyleDirective");
    let own2;
    let rewrite = directives.length > 0;
    if (attribute && attribute.value !== true) {
      if (!Array.isArray(attribute.value)) own2 = expressionSource(attribute.value.expression);
      else {
        const text2 = staticText(attribute);
        if (text2 === void 0) {
          fail(attribute, `style="..." with {...} in it is not supported on native: write the style as an object (\`style={{ ... }}\`), give the element a class, or use \`style:property={value}\``);
          return;
        }
        const converted = convertInlineStyle(text2);
        if ("error" in converted) {
          fail(attribute, `style="${text2.trim()}" on <${node.name}> cannot be converted: ${converted.error}`);
          return;
        }
        if (Object.keys(converted.style).length > 0) own2 = JSON.stringify(converted.style);
        rewrite = true;
      }
    }
    if (!rewrite) return;
    const parts = own2 === void 0 ? [] : [own2];
    if (directives.length > 0) {
      const entries = [];
      for (const style of directives) {
        if (style.value === true && !/^[A-Za-z_$][\w$]*$/.test(style.name)) fail(style, `style:${style.name} needs a value: write style:${style.name}={...}`);
        entries.push(moveOut(style, `${JSON.stringify(style.name)}: ${style.value === true ? style.name : valueSource(style)}`));
        handled?.add(style);
      }
      parts.push(`${helper(STYLE_HELPER)}({ ${entries.join(", ")} })`);
    }
    const text = parts.length === 0 ? void 0 : parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`;
    if (attribute) {
      handled?.add(attribute);
      replaceNode(attribute, text === void 0 ? "" : `${property}={${text}}`);
    } else if (text !== void 0) generated.push(`${property}={${text}}`);
  };
  const hasRole = (node) => node.attributes.some((attribute) => attribute.type === "Attribute" && (attribute.name === "role" || attribute.name === "accessibilityRole"));
  const press = (node, handled, generated, after) => {
    const click = handlerOf(node, "click");
    if (click) handled.add(click.attribute);
    if (after === void 0) {
      if (click) nativeHandler(click, "onPress");
      return click !== void 0;
    }
    const call = `onPress={(__event) => ${helper(CLICK_HELPER)}(__event, ${click ? click.source : "undefined"}, ${after})}`;
    if (click) replaceNode(click.attribute, call);
    else generated.push(call);
    return click !== void 0;
  };
  const host = (node, kind, context) => {
    const handled = /* @__PURE__ */ new Set();
    const inline = kind === "text" && INLINE.has(node.name) || kind === "link" && context === "text";
    const generated = kind === "image" ? [] : [inline ? 'nativeHtml="inline"' : "nativeHtml={true}"];
    if (USER_AGENT_STYLES.has(node.name)) generated.push(`nativeBase="${node.name}"`);
    const events = ["click", ...TRANSITION_EVENTS];
    const role = (name) => {
      if (!hasRole(node)) generated.push(`accessibilityRole="${name}"`);
    };
    let tag = "native-view";
    let inside = "view";
    let isVoid = false;
    let spreadHelper = WEB_SPREAD_HELPER;
    if (kind === "text" || kind === "pre") {
      tag = "native-text";
      inside = "text";
      if (/^h[1-6]$/.test(node.name)) role("header");
      press(node, handled, generated);
    } else if (kind === "link") {
      const inText = context === "text";
      tag = inText ? "native-text" : "native-pressable";
      inside = inText ? "text" : "view";
      role("link");
      link = true;
      spreadHelper = WEB_CLICK_SPREAD_HELPER;
      press(node, handled, generated, `(__event) => ${LINK}(${helper(HREF_HELPER)}(__event))`);
    } else if (kind === "button") {
      tag = "native-pressable";
      role("button");
      generated.push("nativeButton={true}");
      spreadHelper = WEB_CLICK_SPREAD_HELPER;
      press(node, handled, generated, `(__event) => ${helper(SUBMIT_HELPER)}(__event)`);
    } else if (kind === "image") {
      tag = "native-image";
      isVoid = true;
      imageAttributes(node, handled);
      press(node, handled, generated);
      events.push("load", "error");
    } else if (kind === "rule") {
      isVoid = true;
      generated.push('nativeBase="hairline"');
    } else {
      if (node.name === "form") {
        generated.push("nativeForm={true}");
        events.push("submit");
      }
      if (press(node, handled, generated)) tag = "native-pressable";
    }
    lowerStyle(node, "nativeStyle", handled, generated);
    rejectDirectives(node, (attribute) => attribute.type === "ClassDirective");
    warnUnhandled(node, events);
    out.elements.set(node, { tag, handled, attributes: generated.map((attribute) => ` ${attribute}`).join(""), isVoid, spreadHelper });
    return kind === "image" || kind === "rule" ? "unknown" : inside;
  };
  const imageAttributes = (node, handled) => {
    for (const attribute of node.attributes) {
      if (attribute.type !== "Attribute") continue;
      if (attribute.name === "src" && attribute.value !== true) {
        handled.add(attribute);
        const text = staticText(attribute);
        replaceNode(attribute, `source={${text === void 0 ? `${helper(SOURCE_HELPER)}(${valueSource(attribute)})` : `{ uri: ${JSON.stringify(text)} }`}}`);
      } else if ((attribute.name === "width" || attribute.name === "height") && numberAttribute(attribute)) handled.add(attribute);
      else if (attribute.name === "onload" || attribute.name === "onerror") {
        handled.add(attribute);
        rename(attribute, attribute.name === "onload" ? "onLoad" : "onError");
      }
    }
  };
  const asComponent = (node, component2, generated) => {
    components2.add(component2);
    for (const attribute of node.attributes) {
      if (attribute.type !== "UseDirective" && attribute.type !== "TransitionDirective" && attribute.type !== "AnimateDirective") continue;
      const kind = attribute.type === "UseDirective" ? "use:" : attribute.type === "AnimateDirective" ? "animate:" : attribute.intro && !attribute.outro ? "in:" : attribute.outro && !attribute.intro ? "out:" : "transition:";
      warn(`${where(attribute)} ${kind}${attribute.name} on <${node.name}> is left out on native: the control is a component, which takes no DOM directive, and a native element runs none`);
      replaceNode(attribute, "");
    }
    out.edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: COMPONENTS[component2] + generated.map((attribute) => ` ${attribute}`).join("") });
    if (slice(node).endsWith("/>")) return;
    if (node.name === "input") out.edits.push({ start: node.end - 1, end: node.end - 1, text: " /" });
    else {
      const close = content.lastIndexOf(`</${node.name}`, node.end - 1);
      if (close > node.start) out.edits.push({ start: close + 2, end: close + 2 + node.name.length, text: COMPONENTS[component2] });
    }
  };
  const thisAsRef = (attribute, spreads = false) => {
    const text = bindThisText(content, attribute, spreads);
    if (text === void 0) return;
    helper(BIND_HELPER);
    if (spreads) helper(VALUE_HELPER);
    replaceNode(attribute, text);
  };
  const textareaValue = (node, generated) => {
    const nodes = node.fragment.nodes;
    if (nodes.length === 0 || attributeNamed(node, "value") || directive(node, "BindDirective", "value")) return;
    if (!nodes.every((child) => child.type === "Text" || child.type === "ExpressionTag")) return;
    let template = "`";
    let lost = 0;
    for (const [index, child] of nodes.entries()) {
      if (child.type === "Text") {
        let data = child.data;
        if (index === 0 && data.startsWith("\n")) {
          data = data.slice(1);
          lost++;
        }
        template += data.replace(/[`\\]|\$\{/g, (match) => `\\${match}`);
      } else template += `\${(${expressionSource(child.expression)}) ?? ""}`;
    }
    const written = `value={${template}\`}${"\n".repeat(lost)}`;
    const range = { start: nodes[0].start, end: nodes[nodes.length - 1].end };
    generated.push(moveOut(range, written));
  };
  const lowerTextInput = (node, multiline) => {
    const generated = ["nativeHtml={true}"];
    const typeAttribute = multiline ? void 0 : attributeNamed(node, "type");
    if (typeAttribute && typeAttribute.value !== true) {
      const text = staticText(typeAttribute);
      if (text !== void 0) {
        const type = text.trim().toLowerCase();
        if (type === "checkbox") {
          lowerCheckbox(node, typeAttribute);
          return;
        }
        if (Object.hasOwn(UNSUPPORTED_TYPES, type)) {
          fail(node, `<input type="${text}"> is not supported on native: ${UNSUPPORTED_TYPES[type]}`);
          return;
        }
      }
    }
    if (multiline) {
      if (!attributeNamed(node, "multiline")) generated.push("multiline={true}");
      textareaValue(node, generated);
    }
    for (const attribute of node.attributes) {
      if (attribute.type === "OnDirective" && INPUT_EVENTS.includes(attribute.name)) {
        const found = handlerOf(node, attribute.name);
        if (found?.attribute === attribute) replaceNode(attribute, `on${attribute.name}={${found.source}}`);
      } else if (attribute.type === "BindDirective") {
        if (attribute.name === "this") thisAsRef(attribute);
        else if (attribute.name !== "value") unsupportedBinding(node, attribute, "bind:value is the one a text input has");
      }
    }
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "BindDirective");
    warnUnhandled(node, INPUT_EVENTS);
    asComponent(node, "TextInput", generated);
  };
  const lowerCheckbox = (node, typeAttribute) => {
    replaceNode(typeAttribute, "");
    const element = [`type: "checkbox"`];
    for (const name of ["name", "id"]) {
      const text = attributeNamed(node, name);
      const value = text && staticText(text);
      if (value !== void 0 && value !== "") element.push(`${name}: ${JSON.stringify(value)}`);
    }
    const change = () => `${helper(INPUT_EVENT_HELPER)}("change", __value, { ${element.join(", ")} })`;
    for (const attribute of node.attributes) {
      if (attribute.type === "Attribute") {
        if (attribute.name === "checked") {
          if (attribute.value === true || staticText(attribute) !== void 0) replaceNode(attribute, "value={true}");
          else rename(attribute, "value");
        } else if (attribute.name === "value") replaceNode(attribute, "");
        else if (attribute.name === "onchange") {
          const found = handlerOf(node, "change");
          if (found?.attribute === attribute) wrappedHandler(found, "onValueChange", "__value", change());
        }
      } else if (attribute.type === "OnDirective" && attribute.name === "change") {
        const found = handlerOf(node, "change");
        if (found) wrappedHandler(found, "onValueChange", "__value", change());
      } else if (attribute.type === "BindDirective") {
        if (attribute.name === "checked") replaceNode(attribute, `bind:value={${expressionSource(attribute.expression)}}`);
        else if (attribute.name === "this") thisAsRef(attribute);
        else unsupportedBinding(node, attribute, attribute.name === "group" ? "keep the choice in state" : "`bind:checked` is the one a checkbox has");
      }
    }
    const generated = [];
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "BindDirective");
    warnUnhandled(node, ["change"]);
    asComponent(node, "Switch", generated);
  };
  const lowerDialog = (node) => {
    const generated = ["nativeHtml={true}"];
    const open = attributeNamed(node, "open");
    const bound = directive(node, "BindDirective", "open");
    if (!open && !bound) generated.push("open={false}");
    const close = handlerOf(node, "close");
    if (close) nativeHandler(close, "onRequestClose");
    for (const attribute of node.attributes) if (attribute.type === "BindDirective" && attribute.name === "this") thisAsRef(attribute);
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute === bound);
    warnUnhandled(node, ["close"]);
    asComponent(node, "Modal", generated);
  };
  const blank = (node) => node.type === "Comment" || node.type === "Text" && WHITESPACE.test(node.data);
  const inlineNode = (node) => node.type === "Text" || node.type === "ExpressionTag" || node.type === "Comment" || node.type === "RegularElement" && INLINE.has(node.name);
  const lineMembers = (nodes) => {
    const members = /* @__PURE__ */ new Set();
    let run = [];
    const finish = () => {
      let from = 0;
      let to = run.length;
      while (from < to && blank(run[from])) from++;
      while (to > from && blank(run[to - 1])) to--;
      const body = run.slice(from, to);
      run = [];
      if (!body.some((node) => node.type === "ExpressionTag" || node.type === "Text" && !WHITESPACE.test(node.data))) return;
      for (const node of body) members.add(node);
    };
    for (const node of nodes) {
      if (inlineNode(node)) run.push(node);
      else finish();
    }
    finish();
    return members;
  };
  const preformatted = (text, first) => {
    let data = text.data;
    let prefix = "";
    if (first && data.startsWith("\n")) {
      data = data.slice(1);
      prefix = "\n";
    }
    if (data === "") return;
    replace(text.start, text.end, `${prefix}{\`${data.replace(/[`\\]|\$\{/g, (match) => `\\${match}`)}\`}`);
  };
  const visitFragment = (fragment, context, pre) => {
    const nodes = fragment.nodes;
    const members = context === "view" ? lineMembers(nodes) : /* @__PURE__ */ new Set();
    for (const [index, node] of nodes.entries()) {
      if (pre && node.type === "Text") preformatted(node, pre === "start" && index === 0);
      else visitNode(node, members.has(node) ? "text" : context, pre === void 0 ? void 0 : "inside");
    }
  };
  const visitDynamic = (node) => {
    const tag = node.tag;
    let marker = " nativeHtml={true}";
    if (tag.type === "Literal" && typeof tag.value === "string") {
      const host2 = tag.value.startsWith("native-") ? tag.value : hostTagOf(tag.value);
      if (host2 === void 0) fail(tag, `<svelte:element this="${tag.value}"> has no native equivalent: ${Object.hasOwn(HINTS, tag.value) ? HINTS[tag.value] : DEFAULT_HINT}`);
      else if (host2 !== tag.value) out.edits.push({ start: tag.start, end: tag.end, text: host2 });
      if (INLINE.has(tag.value) && host2 === "native-text") marker = ' nativeHtml="inline"';
    } else {
      out.edits.push({ start: tag.start, end: tag.start, text: `${helper(TAG_HELPER)}(` }, { start: tag.end, end: tag.end, text: ")" });
      const again = repeatableSource(content, tag);
      if (again !== void 0) marker = ` nativeHtml={${helper(INLINE_HELPER)}(${again})}`;
    }
    out.edits.push({ start: node.start + 1 + "svelte:element".length, end: node.start + 1 + "svelte:element".length, text: marker });
    for (const attribute of node.attributes) {
      if (attribute.type === "BindDirective") {
        if (attribute.name === "this") thisAsRef(attribute, true);
        else unsupportedBinding(node, attribute, "there is nothing to bind to on a native view");
      } else if (attribute.type === "Attribute" && attribute.name === "onclick" && attribute.value !== true) {
        rename(attribute, "onPress");
      } else if (attribute.type === "OnDirective") {
        if (attribute.expression && attribute.modifiers.length === 0) replaceNode(attribute, `on${attribute.name === "click" ? "Press" : attribute.name}={${expressionSource(attribute.expression)}}`);
        else fail(attribute, `on:${attribute.name}${attribute.modifiers.map((modifier) => `|${modifier}`).join("")} on <svelte:element> is not supported on native: write the \`on${attribute.name}\` attribute, and call \`event.preventDefault()\` in it for a modifier`);
      } else if (attribute.type === "Attribute" && (attribute.name === "class" || attribute.name === "style" || /^on[a-z]+$/.test(attribute.name)) || attribute.type === "ClassDirective" || attribute.type === "StyleDirective") {
        warn(`${where(attribute)} ${attribute.type === "Attribute" ? attribute.name : `${attribute.type === "ClassDirective" ? "class" : "style"}:${attribute.name}`} on <svelte:element> is not adapted on native (a class, a style and the web's events are for the elements written out): write the element, or use \`native-*\` attributes`);
      }
    }
    visitFragment(node.fragment, "unknown");
  };
  const visitNode = (node, context, pre) => {
    if (node.type === "RegularElement") {
      visitElement(node, context, pre);
      return;
    }
    if (node.type === "SvelteHead") {
      replaceNode(node, "");
      return;
    }
    if (node.type === "SvelteWindow" || node.type === "SvelteDocument" || node.type === "SvelteBody") {
      const name = node.type === "SvelteWindow" ? "svelte:window" : node.type === "SvelteDocument" ? "svelte:document" : "svelte:body";
      fail(node, `<${name}> is not supported on native: there is no ${name.slice(7)} to listen to (read the window's size with \`windowSize\` or \`svelte/reactivity/window\`, and use the events of the elements)`);
      return;
    }
    if (node.type === "SvelteElement") {
      visitDynamic(node);
      return;
    }
    const inherit = node.type === "IfBlock" || node.type === "EachBlock" || node.type === "KeyBlock" || node.type === "AwaitBlock";
    for (const key in node) {
      const value = node[key];
      if (key !== "metadata" && value && typeof value === "object" && value.type === "Fragment") visitFragment(value, inherit ? context : "unknown", inherit ? pre : void 0);
    }
  };
  const visitElement = (node, context, pre) => {
    const name = node.name;
    if (name.startsWith("native-")) {
      visitFragment(node.fragment, "unknown");
      return;
    }
    if (!HTML_NAMES.has(name)) {
      fail(node, name.includes("-") ? `<${name}> is a custom element, which is not supported on native: write a component, or a host tag (\`native-view\`)` : `<${name}> is not supported on native: ${DEFAULT_HINT}`);
      return;
    }
    const kind = ELEMENTS[name];
    if (kind === void 0) fail(node, `<${name}> is not supported on native: ${Object.hasOwn(HINTS, name) ? HINTS[name] : DEFAULT_HINT}`);
    else if (kind === "input" || kind === "textarea") lowerTextInput(node, kind === "textarea");
    else if (kind === "dialog") {
      lowerDialog(node);
      visitFragment(node.fragment, "view");
    } else if (kind === "br") {
      if (context === "text") replaceNode(node, `{"\\n"}`);
      else fail(node, '<br> is not supported on native outside text: put a newline in the text instead (`{"\\n"}`), or use a margin');
    } else {
      const inside = host(node, kind, context);
      if (kind !== "image" && kind !== "rule") visitFragment(node.fragment, inside, kind === "pre" ? "start" : pre ? "inside" : void 0);
    }
  };
  visitFragment(ast.fragment, "unknown");
  if (problems.length) throw new Error(problems.length === 1 ? problems[0] : `${problems.length} HTML elements or attributes have no native equivalent:
${problems.map((problem) => `  ${problem}`).join("\n")}`);
  if (components2.size) out.imports.push(`import { ${[...components2].sort().map((component2) => `${component2} as ${COMPONENTS[component2]}`).join(", ")} } from "${CORE}";`);
  if (link) {
    out.imports.push(`import { useLink as __expoSvelteUseLink } from "${ROUTER}";`);
    out.setup.push(`const ${LINK} = __expoSvelteUseLink();`);
  }
  return out;
}
var PACKAGE, CORE, ROUTER, SOURCE_HELPER, INPUT_EVENT_HELPER, WEB_SPREAD_HELPER, WEB_CLICK_SPREAD_HELPER, HTML_CLASS_HELPER, CLICK_HELPER, SUBMIT_HELPER, HREF_HELPER, STYLE_HELPER, BIND_HELPER, TAG_HELPER, INLINE_HELPER, VALUE_HELPER, HTML_HELPER_EXPORTS, LINK, COMPONENTS, table, select, web, textLike, blockLike, HINTS, DEFAULT_HINT, HTML_NAMES, OPENING, UNSUPPORTED_TYPES, TRANSITION_EVENTS, INPUT_EVENTS, lines, WHITESPACE, NUMBER, READ_ONLY;
var init_lower_html = __esm({
  "src/lower-html.ts"() {
    "use strict";
    init_inline();
    init_html_tags();
    PACKAGE = "expo-svelte";
    CORE = `${PACKAGE}/core`;
    ROUTER = `${PACKAGE}/router`;
    SOURCE_HELPER = "__expoSvelteSource";
    INPUT_EVENT_HELPER = "__expoSvelteInputEvent";
    WEB_SPREAD_HELPER = "__expoSvelteWebSpread";
    WEB_CLICK_SPREAD_HELPER = "__expoSvelteWebClickSpread";
    HTML_CLASS_HELPER = "__expoSvelteHtmlClass";
    CLICK_HELPER = "__expoSvelteClick";
    SUBMIT_HELPER = "__expoSvelteSubmit";
    HREF_HELPER = "__expoSvelteHref";
    STYLE_HELPER = "__expoSvelteStyleProps";
    BIND_HELPER = "__expoSvelteBind";
    TAG_HELPER = "__expoSvelteTag";
    INLINE_HELPER = "__expoSvelteInline";
    VALUE_HELPER = "__expoSvelteValue";
    HTML_HELPER_EXPORTS = {
      [SOURCE_HELPER]: "hostSource",
      [INPUT_EVENT_HELPER]: "hostInputEvent",
      [WEB_SPREAD_HELPER]: "hostWebSpread",
      [WEB_CLICK_SPREAD_HELPER]: "hostWebClickSpread",
      [HTML_CLASS_HELPER]: "hostHtmlClass",
      [CLICK_HELPER]: "hostClick",
      [SUBMIT_HELPER]: "hostSubmit",
      [HREF_HELPER]: "hostHref",
      [STYLE_HELPER]: "hostStyleProps",
      [BIND_HELPER]: "hostBind",
      [TAG_HELPER]: "hostTag",
      [INLINE_HELPER]: "hostInline"
    };
    LINK = "__expoSvelteLink";
    COMPONENTS = { TextInput: "ExpoSvelteTextInput", Switch: "ExpoSvelteSwitch", Modal: "ExpoSvelteModal" };
    table = "tables have no native equivalent: lay the rows out with flex `div`s (`flex flex-row`)";
    select = "there is no native select: show the choices as a list of `button`s, in a `Modal` if they should cover the screen";
    web = "use `WebView` from `expo-svelte/foreign`";
    textLike = "use a `span` (or `p`)";
    blockLike = "use a `div`";
    HINTS = {
      table,
      thead: table,
      tbody: table,
      tfoot: table,
      tr: table,
      td: table,
      th: table,
      caption: table,
      colgroup: table,
      col: table,
      canvas: "there is no canvas: draw with the SVG components of `expo-svelte` (react-native-svg)",
      svg: "SVG is react-native-svg here: import `Svg`, `Path`, ... from `expo-svelte`",
      video: "use `Video` (react-native-video) or `VideoView` (expo-video) from `expo-svelte/foreign`",
      audio: "there is no audio element: play sound with a native module such as expo-audio",
      iframe: web,
      embed: web,
      object: web,
      select,
      option: select,
      optgroup: select,
      datalist: select,
      progress: "use `ActivityIndicator`, or a `div` whose width follows the value",
      meter: "use a `div` whose width follows the value",
      picture: "use an `img`",
      source: "use `img`, or `Video` from `expo-svelte/foreign`",
      details: blockLike,
      summary: blockLike,
      menu: "use a `ul`",
      legend: textLike,
      address: blockLike,
      hgroup: blockLike,
      search: blockLike,
      bdi: textLike,
      bdo: textLike,
      rp: textLike,
      rt: textLike,
      ruby: textLike,
      wbr: textLike,
      output: textLike,
      map: "image maps have no native equivalent",
      area: "image maps have no native equivalent",
      track: "use `Video` from `expo-svelte/foreign`",
      template: "there is no template element: use a snippet (`{#snippet}`)",
      noscript: "there is no noscript on a device",
      link: "there is nothing to link on a device",
      meta: "there is nothing to describe on a device",
      base: "there is no base URL on a device",
      param: "use `WebView` from `expo-svelte/foreign`"
    };
    DEFAULT_HINT = "use a `div` (View) or a `span` (Text), or a component of `expo-svelte`";
    HTML_NAMES = /* @__PURE__ */ new Set([...Object.keys(ELEMENTS), ...Object.keys(HINTS)]);
    OPENING = /<(?!native-|script[\s>]|style[\s>])[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?=[\s/>])|<svelte:(?:head|window|document|body|element)(?=[\s/>])/;
    UNSUPPORTED_TYPES = {
      radio: "there is no native radio: use a `button` per choice and keep the chosen one in state",
      submit: "use a `button`",
      reset: "use a `button`",
      button: "use a `button`",
      image: "use a `button` around an `img`",
      file: "there is no file input: pick files with a native module such as expo-document-picker",
      range: "there is no slider here: build one with gestures (`Gesture` from `expo-svelte`)",
      color: "there is no color picker",
      hidden: "keep the value in a variable",
      date: "use `DateTimePicker` from `expo-svelte/foreign`",
      time: "use `DateTimePicker` from `expo-svelte/foreign`",
      "datetime-local": "use `DateTimePicker` from `expo-svelte/foreign`",
      month: "use `DateTimePicker` from `expo-svelte/foreign`",
      week: "use `DateTimePicker` from `expo-svelte/foreign`"
    };
    TRANSITION_EVENTS = ["introstart", "introend", "outrostart", "outroend"];
    INPUT_EVENTS = ["input", "change", "focus", "blur", "keydown", "keyup"];
    lines = (text) => text.split("\n").length - 1;
    WHITESPACE = /^[ \t\n\r\f]*$/;
    NUMBER = /^\d+(?:\.\d+)?(?:px)?$/;
    READ_ONLY = /* @__PURE__ */ new Set(["Identifier", "Literal", "ObjectExpression", "ArrayExpression", "Property", "SpreadElement", "MemberExpression", "ChainExpression", "ConditionalExpression", "LogicalExpression", "BinaryExpression", "TemplateLiteral", "TemplateElement"]);
  }
});

// src/lower.ts
import { parse as parse2 } from "svelte/compiler";
function fromPackage(source) {
  return typeof source === "string" && (source === PACKAGE2 || source.startsWith(`${PACKAGE2}/`));
}
function collectImports(program, locals, actions) {
  for (const statement of program?.body ?? []) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !fromPackage(statement.source?.value)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
      const imported = specifier.imported.name ?? specifier.imported.value;
      if (Object.hasOwn(LOWERED_TAGS, imported)) locals.set(specifier.local.name, imported);
      if (imported === "gesture" && statement.source?.value === PACKAGE2) actions.add(specifier.local.name);
    }
  }
}
function mustStayComponent(node, primitive) {
  for (const attribute of node.attributes) {
    if (attribute.type === "LetDirective") return true;
    if (attribute.type === "BindDirective" && attribute.name !== "this") return true;
    if (attribute.type === "Attribute" && attribute.name === "children") return true;
    if (primitive === "Pressable" && attribute.type === "Attribute" && attribute.name === "style") {
      const value = attribute.value;
      const isStatic = value === true || (Array.isArray(value) ? value.every((part) => part.type === "Text") : value.type === "ExpressionTag" && value.expression.type === "ObjectExpression");
      if (!isStatic) return true;
    }
  }
  return (node.fragment?.nodes ?? []).some((child) => child.type === "SnippetBlock");
}
function classExpression(content, attribute) {
  const value = attribute.value;
  if (value === true) return "true";
  if (!Array.isArray(value)) return content.slice(value.expression.start, value.expression.end);
  let template = "`";
  for (const part of value) {
    template += part.type === "Text" ? part.data.replace(/[`\\]/g, (match) => `\\${match}`) : `\${(${content.slice(part.expression.start, part.expression.end)}) ?? ""}`;
  }
  return `${template}\``;
}
function classSpans(attribute) {
  const value = attribute.value;
  if (value === true) return [];
  if (!Array.isArray(value)) return [value.expression];
  return value.filter((part) => part.type !== "Text").map((part) => part.expression);
}
function copiedSpans(content, text, firstAt, spans) {
  const copies = [];
  let from = firstAt;
  for (const span of spans) {
    const source = content.slice(span.start, span.end);
    if (!source) continue;
    const at = text.indexOf(source, from);
    if (at < 0) continue;
    copies.push({ at, source: span.start, length: source.length });
    from = at + source.length;
  }
  return copies;
}
function couldBeFunction(expression) {
  switch (expression.type) {
    case "Literal":
    case "TemplateLiteral":
    case "ObjectExpression":
    case "ArrayExpression":
    case "BinaryExpression":
    case "UnaryExpression":
    case "UpdateExpression":
      return false;
    default:
      return true;
  }
}
function walk(value, visit) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  const node = value;
  if (typeof node.type === "string") visit(node);
  for (const key in node) if (key !== "metadata") walk(node[key], visit);
}
function lowerWithMap(content, options = {}) {
  const unchanged = () => ({ code: content, original: (line, column) => ({ line, column }) });
  if (!content.includes(PACKAGE2) && !(options.html && mayHaveHtml(content))) return unchanged();
  let ast;
  try {
    ast = parse2(content, { modern: true, filename: options.filename });
  } catch {
    return unchanged();
  }
  const locals = /* @__PURE__ */ new Map();
  const actions = /* @__PURE__ */ new Set();
  collectImports(ast.instance?.content, locals, actions);
  collectImports(ast.module?.content, locals, actions);
  const warn = options.warn ?? ((message) => console.warn(message));
  const html = options.html ? lowerHtml(ast, content, options.filename, warn) : void 0;
  if (!locals.size && !html?.elements.size && !html?.edits.length) return unchanged();
  const edits = html ? [...html.edits] : [];
  const helpers = new Set(html?.helpers);
  const wrap = (expression, helper) => {
    helpers.add(helper);
    edits.push({ start: expression.start, end: expression.start, text: `${helper}(` }, { start: expression.end, end: expression.end, text: ")" });
  };
  const seen = /* @__PURE__ */ new Set();
  walk(ast.fragment, (node) => {
    if (node.type !== "Component" && node.type !== "RegularElement" || seen.has(node)) return;
    seen.add(node);
    const lowered = node.type === "RegularElement" ? html?.elements.get(node) : void 0;
    const primitive = lowered ? void 0 : locals.get(node.name);
    if (node.type === "RegularElement" ? !lowered : !primitive || mustStayComponent(node, primitive)) return;
    const tag = lowered?.tag ?? LOWERED_TAGS[primitive];
    const spreadHelper = lowered ? lowered.spreadHelper : SPREAD_HELPER;
    const classHelper = lowered ? HTML_CLASS_HELPER : CLASS_HELPER;
    const spreads = node.attributes.some((attribute) => attribute.type === "SpreadAttribute");
    const classes = node.attributes.filter((attribute) => attribute.type === "Attribute" && attribute.name === "class" || attribute.type === "ClassDirective");
    const directives = classes.filter((attribute) => attribute.type === "ClassDirective");
    const toggles = directives.length === 0 ? void 0 : `{ ${directives.map((directive) => `${JSON.stringify(directive.name)}: ${oneLine(content.slice(directive.expression.start, directive.expression.end))}`).join(", ")} }`;
    if (classes.length > 0) {
      const own2 = classes.find((attribute) => attribute.type === "Attribute");
      const parts = [...own2 ? [classExpression(content, own2)] : [], ...toggles ? [toggles] : []];
      const style = lowered ? void 0 : node.attributes.find((attribute) => attribute.type === "Attribute" && attribute.name === "style" && attribute.value !== true && !Array.isArray(attribute.value));
      const copy = style === void 0 ? void 0 : repeatableSource(content, style.value.expression);
      const styleArgument = copy === void 0 ? "" : `, ${copy}`;
      const written = `nativeClass={${classHelper}(${parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`}${styleArgument})}`;
      const dropped = classes.reduce((count, attribute) => count + content.slice(attribute.start, attribute.end).split("\n").length - 1, 0) - (written.split("\n").length - 1);
      const value = dropped > 0 ? written + "\n".repeat(dropped) : written;
      const copies = copiedSpans(content, written, `nativeClass={${classHelper}(`.length, [
        ...own2 ? classSpans(own2) : [],
        ...directives.map((directive) => directive.expression),
        ...style !== void 0 && copy !== void 0 ? [style.value.expression] : []
      ]);
      helpers.add(classHelper);
      const at = own2 ?? (spreads ? void 0 : classes[0]);
      if (at === void 0) edits.push({ start: node.attributes[0].start, end: node.attributes[0].start, text: `${value} ` });
      for (const attribute of classes) edits.push({ start: attribute.start, end: attribute.end, text: attribute === at ? value : "", ...attribute === at && copies.length ? { copies } : {} });
    }
    for (const attribute of node.attributes) {
      if (classes.includes(attribute) || lowered?.handled.has(attribute)) continue;
      if (attribute.type === "BindDirective" && attribute.name === "this") {
        const text = bindThisText(content, attribute, spreads);
        if (text !== void 0) {
          if (spreads) helpers.add(VALUE_HELPER2);
          helpers.add("__expoSvelteBind");
          const lost = content.slice(attribute.start, attribute.end).split("\n").length - text.split("\n").length;
          edits.push({ start: attribute.start, end: attribute.end, text: lost > 0 ? text + "\n".repeat(lost) : text });
          continue;
        }
      }
      if (spreads && attribute.type === "SpreadAttribute") {
        if (toggles === void 0) wrap(attribute.expression, spreadHelper);
        else {
          helpers.add(spreadHelper);
          edits.push({ start: attribute.expression.start, end: attribute.expression.start, text: `${spreadHelper}(` }, { start: attribute.expression.end, end: attribute.expression.end, text: `, ${toggles})` });
        }
      }
      if (spreads && attribute.type === "Attribute" && !attribute.name.startsWith("on") && attribute.name !== "style" && attribute.value !== true && !Array.isArray(attribute.value) && attribute.value.type === "ExpressionTag" && couldBeFunction(attribute.value.expression)) {
        if (content[attribute.start] === "{") edits.push({ start: attribute.start, end: attribute.start, text: `${attribute.name}=` });
        wrap(attribute.value.expression, VALUE_HELPER2);
      }
      if (!spreads && attribute.type === "Attribute" && PRESS_HANDLERS.has(attribute.name) && attribute.value !== true && !Array.isArray(attribute.value) && attribute.value.type === "ExpressionTag" && !isFunctionLiteral(attribute.value.expression)) {
        const renamed = `native${attribute.name[0].toUpperCase()}${attribute.name.slice(1)}`;
        if (content[attribute.start] === "{") edits.push({ start: attribute.start, end: attribute.start, text: `${renamed}=` });
        else edits.push({ start: attribute.start, end: attribute.start + attribute.name.length, text: renamed });
      }
      if (attribute.type === "Attribute" && attribute.name === "style" && content.startsWith("style", attribute.start)) {
        edits.push({ start: attribute.start, end: attribute.start + "style".length, text: "nativeStyle" });
      }
      if (attribute.type === "Attribute" && attribute.value === true) {
        edits.push({ start: attribute.end, end: attribute.end, text: "={true}" });
      }
      if (attribute.type === "UseDirective" && !actions.has(attribute.name)) {
        warn(`${options.filename ?? "component"}: use:${attribute.name} on <${node.name}> is passed to <${tag}> unchanged; native elements do not run DOM actions`);
      }
    }
    edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: tag + (lowered?.attributes ?? "") });
    const source = content.slice(node.start, node.end);
    if (source.endsWith("/>")) {
      edits.push({ start: node.end - 2, end: node.end, text: `></${tag}>` });
    } else if (lowered?.isVoid) {
      edits.push({ start: node.end, end: node.end, text: `</${tag}>` });
    } else {
      const close = content.lastIndexOf(`</${node.name}`, node.end - 1);
      if (close < node.start) return;
      edits.push({ start: close + 2, end: close + 2 + node.name.length, text: tag });
    }
  });
  if (!edits.length) return unchanged();
  const script = ast.instance ?? ast.module;
  const names = [...helpers].sort().map((helper) => `${HELPER_EXPORTS[helper]} as ${helper}`);
  const setup = html?.setup ?? [];
  const injected = [...names.length ? [`import { ${names.join(", ")} } from "${RENDERER}";`] : [], ...html?.imports ?? [], ...setup].join(" ");
  if (injected && script && (ast.instance || !setup.length)) edits.push({ start: script.content.start, end: script.content.start, text: ` ${injected}` });
  else if (injected) edits.push({ start: 0, end: 0, text: `<script>${injected}</script>` });
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = content;
  for (const edit of edits) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  return { code: output, original: (line, column) => positionIn(content, output, edits, line, column) };
}
function offsetAt(text, line, column) {
  let offset = 0;
  for (let at = 1; at < line; at++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  return offset + column;
}
function lineAndColumn(text, offset) {
  const before2 = text.slice(0, offset);
  const line = before2.split("\n").length;
  return { line, column: offset - (before2.lastIndexOf("\n") + 1) };
}
function positionIn(content, lowered, edits, line, column) {
  const target = offsetAt(lowered, line, column);
  let delta = 0;
  for (let at = edits.length - 1; at >= 0; at--) {
    const edit = edits[at];
    const from = edit.start + delta;
    if (target < from) break;
    if (target < from + edit.text.length) {
      const copy = edit.copies?.find((one2) => target >= from + one2.at && target < from + one2.at + one2.length);
      return lineAndColumn(content, copy ? copy.source + (target - from - copy.at) : edit.start);
    }
    delta += edit.text.length - (edit.end - edit.start);
  }
  return lineAndColumn(content, Math.max(0, Math.min(content.length, target - delta)));
}
var PACKAGE2, RENDERER, SPREAD_HELPER, VALUE_HELPER2, CLASS_HELPER, HELPER_EXPORTS, LOWERED_TAGS, PRESS_HANDLERS;
var init_lower = __esm({
  "src/lower.ts"() {
    "use strict";
    init_lower_html();
    PACKAGE2 = "expo-svelte";
    RENDERER = `${PACKAGE2}/renderer`;
    SPREAD_HELPER = "__expoSvelteSpread";
    VALUE_HELPER2 = "__expoSvelteValue";
    CLASS_HELPER = "__expoSvelteClass";
    HELPER_EXPORTS = { [SPREAD_HELPER]: "hostSpread", [VALUE_HELPER2]: "hostValue", [CLASS_HELPER]: "hostClass", ...HTML_HELPER_EXPORTS };
    LOWERED_TAGS = {
      View: "native-view",
      Text: "native-text",
      ScrollView: "native-scroll",
      Image: "native-image",
      ActivityIndicator: "native-spinner",
      Pressable: "native-pressable"
    };
    PRESS_HANDLERS = /* @__PURE__ */ new Set(["onPress", "onPressIn", "onPressOut", "onLongPress", "onPressChange"]);
  }
});

// src/svelte-build.ts
import { existsSync as existsSync7, readFileSync as readFileSync6 } from "node:fs";
import { createRequire as createRequire6 } from "node:module";
import { dirname as dirname8, join as join9 } from "node:path";
function before(version, release) {
  const parse3 = (v) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(v);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1] : null;
  };
  const a = parse3(version);
  const b = parse3(release);
  if (!a) return true;
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
function inspectSvelte(from) {
  let manifestPath;
  try {
    manifestPath = from ?? createRequire6(import.meta.url).resolve("svelte/package.json");
  } catch {
    return { ok: false, version: null, directory: null, reason: "missing" };
  }
  const directory = dirname8(manifestPath);
  const manifest = JSON.parse(readFileSync6(manifestPath, "utf8"));
  const version = manifest.version ?? null;
  const exported = manifest.exports !== void 0 && "./renderer" in manifest.exports;
  if (!exported || !existsSync7(join9(directory, "src/renderer/index.js"))) return { ok: false, version, directory, reason: "no-renderer" };
  if (version === null || before(version, requiredSvelte.firstWithRenderer)) return { ok: false, version, directory, reason: "before-release" };
  return { ok: true, version: version ?? "unknown", directory };
}
function customRendererMessage(inspection, what) {
  const installed = `The installed svelte${inspection.version ? ` ${inspection.version}` : ""} (${inspection.directory})`;
  const found = inspection.reason === "missing" ? "No `svelte` package can be resolved from it." : inspection.reason === "no-renderer" ? `${installed} has no \`./renderer\` export: custom renderers came with Svelte ${requiredSvelte.firstWithRenderer}.` : `${installed} is from before Svelte ${requiredSvelte.firstWithRenderer}, the release with custom renderers: a build of the pull request (pkg.pr.new or a tarball) has a \`./renderer\` export with other method names.`;
  return [`${what} needs Svelte ${requiredSvelte.version}, with custom renderers. ${found}`, "Install it from the registry:", `  pnpm add svelte@${requiredSvelte.version}`].join("\n");
}
function assertCustomRenderer(what, from) {
  const inspection = inspectSvelte(from);
  if (!inspection.ok) throw new Error(customRendererMessage(inspection, what));
}
var requiredSvelte;
var init_svelte_build = __esm({
  "src/svelte-build.ts"() {
    "use strict";
    requiredSvelte = {
      version: "5.61.0",
      /** The first release with custom renderers. */
      firstWithRenderer: "5.59.0"
    };
  }
});

// src/svelte-compiler.ts
import * as nodeModule from "node:module";
import { readFileSync as readFileSync7, realpathSync as realpathSync4 } from "node:fs";
import { basename as basename3, dirname as dirname9, join as join10 } from "node:path";
import { fileURLToPath } from "node:url";
function svelteCompiler() {
  if (compiler) return compiler;
  const root = dirname9(require3.resolve("svelte/package.json"));
  acceptDirectivesIn(root);
  compiler = require3(join10(root, "src/compiler/index.js"));
  return compiler;
}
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
function acceptDirectivesIn(root) {
  if (hookedFor !== void 0) return;
  const needed = Object.keys(REFUSALS).map((file) => realpathSync4(join10(root, VISITORS, file))).filter((path) => readFileSync7(path, "utf8").includes(REFUSAL));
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
        path = realpathSync4(fileURLToPath(url));
      } catch {
        return result;
      }
      if (!needed.includes(path)) return result;
      const text = typeof result.source === "string" ? result.source : Buffer.from(result.source).toString("utf8");
      return { ...result, source: acceptDirectives(basename3(path), text) };
    }
  });
  hookedFor = root;
}
var require3, compiler, VISITORS, REFUSAL, REFUSALS, hookedFor;
var init_svelte_compiler = __esm({
  "src/svelte-compiler.ts"() {
    "use strict";
    init_svelte_build();
    require3 = nodeModule.createRequire(import.meta.url);
    compiler = null;
    VISITORS = "src/compiler/phases/2-analyze/visitors";
    REFUSAL = "incompatible_with_custom_renderer";
    REFUSALS = {
      "TransitionDirective.js": "	if (custom_renderer) {\n		const directive = node.intro && node.outro ? '`transition:`' : node.intro ? '`in:`' : '`out:`';\n		e.incompatible_with_custom_renderer(node, directive);\n	}\n\n",
      "AnimateDirective.js": "	if (custom_renderer) {\n		e.incompatible_with_custom_renderer(node, '`animate:`');\n	}\n\n"
    };
  }
});

// src/vite-native/transform.ts
import { createHash as createHash3 } from "node:crypto";
import { existsSync as existsSync8, mkdirSync as mkdirSync3, readFileSync as readFileSync8, writeFileSync as writeFileSync2 } from "node:fs";
import { createRequire as createRequire8 } from "node:module";
import { join as join11 } from "node:path";
import { parse as babelParse } from "@babel/parser";
import { isBlockStatement, isCallExpression, isFunction, isIdentifier, isMemberExpression, traverseFast } from "@babel/types";
import remapping from "@jridgewell/remapping";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { transformSync as esbuildTransformSync } from "esbuild";
function needsLoopBlockScoping(code) {
  if (!LOOP_KEYWORD_RE.test(code) || !LEXICAL_DECL_RE.test(code) || !CLOSURE_RE.test(code)) return false;
  const len = code.length;
  const isIdent = (c) => c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
  const skipWsAndComments = (pos) => {
    let p = pos;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        p++;
        continue;
      }
      if (c === 47 && code.charCodeAt(p + 1) === 47) {
        p += 2;
        while (p < len && code.charCodeAt(p) !== 10) p++;
        continue;
      }
      if (c === 47 && code.charCodeAt(p + 1) === 42) {
        p += 2;
        while (p + 1 < len && !(code.charCodeAt(p) === 42 && code.charCodeAt(p + 1) === 47)) p++;
        p += 2;
        continue;
      }
      break;
    }
    return p;
  };
  const skipString = (pos) => {
    const q = code.charCodeAt(pos);
    let p = pos + 1;
    while (p < len) {
      const c = code.charCodeAt(p);
      if (c === 92) {
        p += 2;
        continue;
      }
      if (c === q) return p + 1;
      p++;
    }
    return len;
  };
  const skipBalanced = (pos, open, close) => {
    let p = pos + 1;
    let depth = 1;
    while (p < len && depth > 0) {
      const c = code.charCodeAt(p);
      if (c === 34 || c === 39 || c === 96) {
        p = skipString(p);
        continue;
      }
      if (c === 47 && (code.charCodeAt(p + 1) === 47 || code.charCodeAt(p + 1) === 42)) {
        p = skipWsAndComments(p);
        continue;
      }
      if (c === open) depth++;
      else if (c === close) depth--;
      p++;
    }
    return p;
  };
  const scanLoopEnd = (bodyStart) => {
    const p = skipWsAndComments(bodyStart);
    if (p >= len) return len;
    if (code.charCodeAt(p) === 123) return skipBalanced(p, 123, 125);
    let q = p;
    let paren = 0;
    let brace = 0;
    while (q < len) {
      const c = code.charCodeAt(q);
      if (c === 34 || c === 39 || c === 96) {
        q = skipString(q);
        continue;
      }
      if (c === 47 && (code.charCodeAt(q + 1) === 47 || code.charCodeAt(q + 1) === 42)) {
        q = skipWsAndComments(q);
        continue;
      }
      if (c === 40) paren++;
      else if (c === 41 && paren > 0) paren--;
      else if (c === 123) brace++;
      else if (c === 125) {
        if (brace > 0) brace--;
        else return q;
      } else if (c === 59 && paren === 0 && brace === 0) {
        return q + 1;
      }
      q++;
    }
    return len;
  };
  let i = 0;
  while (i < len) {
    const c = code.charCodeAt(i);
    if (c === 34 || c === 39 || c === 96) {
      i = skipString(i);
      continue;
    }
    if (c === 47 && (code.charCodeAt(i + 1) === 47 || code.charCodeAt(i + 1) === 42)) {
      i = skipWsAndComments(i);
      continue;
    }
    const prev = i > 0 ? code.charCodeAt(i - 1) : 0;
    if (!isIdent(prev) && prev !== 46) {
      let kwLen = 0;
      let hasHeader = false;
      if (c === 102 && code.startsWith("for", i) && !isIdent(code.charCodeAt(i + 3))) {
        kwLen = 3;
        hasHeader = true;
      } else if (c === 119 && code.startsWith("while", i) && !isIdent(code.charCodeAt(i + 5))) {
        kwLen = 5;
        hasHeader = true;
      } else if (c === 100 && code.startsWith("do", i) && !isIdent(code.charCodeAt(i + 2))) {
        kwLen = 2;
        hasHeader = false;
      }
      if (kwLen > 0) {
        let p = skipWsAndComments(i + kwLen);
        if (kwLen === 3 && code.startsWith("await", p) && !isIdent(code.charCodeAt(p + 5))) {
          p = skipWsAndComments(p + 5);
        }
        let bodyStart = p;
        let headerSlice = "";
        if (hasHeader) {
          if (code.charCodeAt(p) !== 40) {
            i += kwLen;
            continue;
          }
          const headerEnd = skipBalanced(p, 40, 41);
          headerSlice = code.slice(p, headerEnd);
          bodyStart = headerEnd;
        }
        const bodyEnd = scanLoopEnd(bodyStart);
        const bodySlice = code.slice(bodyStart, bodyEnd);
        if ((LEXICAL_DECL_RE.test(headerSlice) || LEXICAL_DECL_RE.test(bodySlice)) && CLOSURE_RE.test(bodySlice)) {
          return true;
        }
        i = i + kwLen;
        continue;
      }
    }
    i++;
  }
  return false;
}
function isFlowFile(id, code) {
  const normalized = id.replaceAll("\\", "/");
  if (normalized.endsWith(".ts") || normalized.endsWith(".tsx") || normalized.endsWith(".svelte") || normalized.endsWith(".json")) {
    return false;
  }
  if (!/\.[cm]?jsx?$/.test(normalized)) return false;
  if (/@flow\b/.test(code.slice(0, 2048))) return true;
  if (normalized.includes("/node_modules/react-native/") || normalized.includes("/node_modules/@react-native/")) {
    return /\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bcomponent\s+[A-Z]\w*\s*\(/.test(code);
  }
  return FLOW_LINE_DECL_RE.test(code);
}
function workletsPluginInfo() {
  if (!cachedWorkletsPluginPath || !cachedWorkletsPluginHash) {
    cachedWorkletsPluginPath = join11(vendoredRoot("react-native-worklets"), "plugin/index.js");
    cachedWorkletsPluginHash = createHash3("sha256").update(readFileSync8(cachedWorkletsPluginPath)).digest("hex").slice(0, 16);
  }
  return { path: cachedWorkletsPluginPath, hash: cachedWorkletsPluginHash };
}
function resolveFlowPlugins(projectRoot) {
  const req = createRequire8(join11(projectRoot, "package.json"));
  const tryResolve = (name) => {
    try {
      return req.resolve(name);
    } catch {
      try {
        return require4.resolve(name);
      } catch {
        return void 0;
      }
    }
  };
  const plugins = [];
  const flowParser = tryResolve("flow-parser/babel-plugin");
  if (flowParser) {
    plugins.push([flowParser, { parseLangTypes: "flow", reactRuntimeTarget: "19" }]);
  } else {
    const hermesSyntax = tryResolve("babel-plugin-syntax-hermes-parser");
    if (hermesSyntax) plugins.push(hermesSyntax);
  }
  const flowEnums = tryResolve("babel-plugin-transform-flow-enums");
  if (flowEnums) plugins.push(flowEnums);
  plugins.push(tryResolve("@babel/plugin-transform-flow-strip-types") ?? require4.resolve("@babel/plugin-transform-flow-strip-types"));
  return plugins;
}
function loadBabelTransformSync(projectRoot) {
  const cached = babelCache.get(projectRoot);
  if (cached) return cached;
  const tryLoad = (anchor) => {
    try {
      const mod = createRequire8(anchor)("@babel/core");
      return mod.transformSync;
    } catch {
      return void 0;
    }
  };
  const fn = tryLoad(join11(projectRoot, "package.json")) ?? tryLoad(import.meta.url);
  if (!fn) throw new Error("expo-svelte: `@babel/core` is required for Flow/Worklets/Hermes native transforms");
  babelCache.set(projectRoot, fn);
  return fn;
}
function runBabelTransform(projectRoot, code, opts) {
  const transformSync = loadBabelTransformSync(projectRoot);
  const errCtor = Error;
  const prevPrepare = errCtor.prepareStackTrace;
  try {
    return transformSync(code, opts);
  } finally {
    if (errCtor.prepareStackTrace !== prevPrepare) {
      if (prevPrepare === void 0) Reflect.deleteProperty(errCtor, "prepareStackTrace");
      else errCtor.prepareStackTrace = prevPrepare;
    }
  }
}
function sha256Short(...parts) {
  const h = createHash3("sha256");
  for (const part of parts) {
    h.update(part);
    h.update("\0");
  }
  return h.digest("hex").slice(0, 32);
}
function readDiskCache(dir, key, reset) {
  if (reset) return void 0;
  const file = join11(dir, `${key}.json`);
  if (!existsSync8(file)) return void 0;
  try {
    return JSON.parse(readFileSync8(file, "utf8"));
  } catch {
    return void 0;
  }
}
function writeDiskCache(dir, key, entry) {
  try {
    mkdirSync3(dir, { recursive: true });
    writeFileSync2(join11(dir, `${key}.json`), JSON.stringify(entry));
  } catch {
  }
}
function composeMaps(maps) {
  const present = maps.filter((m) => m != null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return remapping(present.slice().reverse(), () => null);
}
function assertWorkletsReadNoState(filename, code, runes) {
  if (!/["']worklet["']/.test(code)) return;
  const state = /* @__PURE__ */ new Set();
  let reached = false;
  traverseFast(babelParse(code, { sourceType: "module" }), (node) => {
    if (!isFunction(node) || !isBlockStatement(node.body) || !node.body.directives.some((d) => d.value.value === "worklet")) return;
    traverseFast(node.body, (inner) => {
      if (isMemberExpression(inner) && isIdentifier(inner.object, { name: "$" })) reached = true;
      if (isCallExpression(inner) && isMemberExpression(inner.callee) && isIdentifier(inner.callee.object, { name: "$" }) && isIdentifier(inner.arguments[0])) {
        state.add(inner.arguments[0].name);
      }
    });
  });
  if (!reached) return;
  const names = [...state].map((name) => `\`${name}\``).join(", ");
  const what = names ? `${names}, which Svelte compiled into reactive state` : "reactive state (Svelte's runtime, `$`)";
  throw new Error(
    `${filename}: a worklet reads ${what}. A worklet runs on the UI runtime, which has no Svelte, so it cannot read state; on the device it would throw "Tried to synchronously call a Remote Function" when the screen mounts. ${runes ? "State in runes mode is `$state`, `$derived` and props: copy the value into a shared value (`createSharedValue`) on the JavaScript side and read that in the worklet." : "Put the component in runes mode with `<svelte:options runes />`: there a `const` shared value stays a plain constant."}`
  );
}
function frameOf(source, line, column) {
  const lines2 = source.split("\n").map((text) => text.replace(/\r$/, ""));
  const last = Math.min(lines2.length, line + 2);
  const width = String(last).length;
  const frame = [];
  for (let at = Math.max(1, line - 2); at <= last; at++) {
    const text = lines2[at - 1] ?? "";
    frame.push(`${at === line ? ">" : " "} ${String(at).padStart(width)} | ${text}`);
    if (at === line) frame.push(`  ${" ".repeat(width)} | ${text.slice(0, column).replace(/[^\t]/g, " ")}^`);
  }
  return frame.join("\n");
}
function formatSvelteError(error, filename, source, locate) {
  if (!(error instanceof Error) || error.name !== "CompileError") return error;
  const { start, code } = error;
  const at = start ? locate(start.line, start.column) : void 0;
  const header = at ? `${filename}:${at.line}:${at.column + 1}: ${error.message}` : `${filename}: ${error.message}`;
  const fullMessage = at ? `${header}
${frameOf(source, at.line, at.column)}` : header;
  return Object.assign(new Error(fullMessage), {
    name: error.name,
    ...code === void 0 ? {} : { code },
    ...at ? { loc: { file: filename, line: at.line, column: at.column }, frame: frameOf(source, at.line, at.column) } : {}
  });
}
function createNativeTransformPlugins(options) {
  const flowCacheDir = join11(options.cacheDir, "flow");
  const codegenCacheDir = join11(options.cacheDir, "codegen");
  const workletsCacheDir = join11(options.cacheDir, "worklets");
  const hermesCompatCacheDir = join11(options.cacheDir, "hermes-compat");
  const stats = {
    flowFiles: 0,
    flowCacheHits: 0,
    svelteFiles: 0,
    workletFiles: 0,
    workletCacheHits: 0,
    asyncGenFiles: 0,
    blockScopingFiles: 0,
    blockScopingCacheHits: 0
  };
  let rendererChecked = false;
  const strippedIds = /* @__PURE__ */ new Set();
  const flowPlugins = resolveFlowPlugins(options.root);
  const tryResolveBabelPlugin = (name) => {
    const req = createRequire8(join11(options.root, "package.json"));
    try {
      return req.resolve(name);
    } catch {
      try {
        return require4.resolve(name);
      } catch {
        return void 0;
      }
    }
  };
  const resolveBabelPlugin = (name) => {
    const found = tryResolveBabelPlugin(name);
    if (!found) throw new Error(`expo-svelte: required Babel plugin ${name} not found`);
    return found;
  };
  const asyncGenPlugin = resolveBabelPlugin("@babel/plugin-transform-async-generator-functions");
  const blockScopingPlugin = resolveBabelPlugin("@babel/plugin-transform-block-scoping");
  const rnCodegenPlugin = tryResolveBabelPlugin("@react-native/babel-plugin-codegen");
  const tsBabelPlugin = tryResolveBabelPlugin("@babel/plugin-transform-typescript");
  const stripTsIfNeeded = (id, code) => {
    if (!/\.tsx?$/.test(id) || strippedIds.has(id)) return { code };
    const stripped = esbuildTransformSync(code, {
      loader: id.endsWith(".tsx") ? "tsx" : "ts",
      jsx: "preserve",
      target: "es2022",
      sourcemap: "external",
      sourcefile: id
    });
    strippedIds.add(id);
    return { code: stripped.code, map: stripped.map };
  };
  const codegenPlugin = {
    name: "expo-svelte:transform-codegen",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?[jt]sx?$/, exclude: [/^\0/, /\.svelte/, /codegenNativeComponent\./] },
        code: { include: /\bcodegenNativeComponent\b/ }
      },
      handler(rawCode, rawId) {
        if (!rnCodegenPlugin) return null;
        const id = rawId.split("?")[0] ?? rawId;
        if (!CODEGEN_CALL_RE.test(rawCode)) return null;
        const isTs = /\.tsx?$/.test(id);
        const key = sha256Short("codegen-v1", id, rawCode);
        const hit = readDiskCache(codegenCacheDir, key, options.resetCache);
        if (hit) {
          strippedIds.add(id);
          return { code: hit.code, map: hit.map, moduleType: "jsx" };
        }
        const plugins = isTs ? [rnCodegenPlugin, ...tsBabelPlugin ? [[tsBabelPlugin, { isTSX: id.endsWith(".tsx"), allowNamespaces: true }]] : []] : [rnCodegenPlugin, ...flowPlugins];
        const result = runBabelTransform(options.root, rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          ...isTs ? { parserOpts: { plugins: ["typescript", "jsx"] } } : {},
          plugins
        });
        if (result?.code == null) throw new Error(`expo-svelte: RN codegen returned null output for ${id}`);
        const entry = { code: result.code, map: result.map ?? null };
        writeDiskCache(codegenCacheDir, key, entry);
        strippedIds.add(id);
        return { code: entry.code, map: entry.map, moduleType: "jsx" };
      }
    }
  };
  const flowPlugin = {
    name: "expo-svelte:transform-flow",
    enforce: "pre",
    transform: {
      filter: {
        id: { include: /\.[cm]?jsx?$/, exclude: [/^\0/, /\.svelte/] },
        code: { include: FLOW_CODE_RE }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        if (!isFlowFile(id, rawCode)) return null;
        stats.flowFiles++;
        const key = sha256Short("flow-v3", id, rawCode);
        const hit = readDiskCache(flowCacheDir, key, options.resetCache);
        if (hit) {
          stats.flowCacheHits++;
          return { code: hit.code, map: hit.map, moduleType: "jsx" };
        }
        const result = runBabelTransform(options.root, rawCode, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          plugins: flowPlugins
        });
        if (result?.code == null) throw new Error(`expo-svelte: Flow stripping returned null output for ${id}`);
        const entry = { code: result.code, map: result.map ?? null };
        writeDiskCache(flowCacheDir, key, entry);
        return { code: entry.code, map: entry.map, moduleType: "jsx" };
      }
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
        const id = rawId.split("?")[0] ?? rawId;
        let code = rawCode;
        const maps = [];
        let changed = false;
        if (isRemoteModule(id)) {
          kitRoot(`${id} is a remote function module (\`*.remote.ts\`), which`);
          code = transformRemoteModule(code, id, options.root);
          strippedIds.add(id);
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
          stats.svelteFiles++;
          const lowering = lowerWithMap(code, { filename: id, html: lowersHtml(id) });
          let compiled;
          try {
            compiled = svelteCompiler().compile(lowering.code, componentOptions(id, options.runes, options.async));
          } catch (error) {
            throw formatSvelteError(error, id, rawCode, lowering.original);
          }
          if (compiled.css?.code.trim()) {
            throw new Error(`${id}: use native style props; browser CSS is not supported`);
          }
          code = compiled.js.code;
          assertWorkletsReadNoState(id, code, compiled.metadata.runes);
          if (compiled.js.map) maps.push(compiled.js.map);
          strippedIds.add(id);
          return { code, map: composeMaps(maps), moduleType: "js" };
        }
        if (/\.svelte\.[jt]s$/.test(id)) {
          stats.svelteFiles++;
          let typeMap;
          if (id.endsWith(".ts")) {
            const stripped = esbuildTransformSync(code, {
              loader: "ts",
              jsx: "preserve",
              target: "es2022",
              sourcemap: "external",
              sourcefile: id
            });
            code = stripped.code;
            maps.push(stripped.map);
            typeMap = new TraceMap(stripped.map);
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
          assertWorkletsReadNoState(id, code, true);
          if (compiled.js.map) maps.push(compiled.js.map);
          strippedIds.add(id);
          return { code, map: composeMaps(maps), moduleType: "js" };
        }
        return changed ? { code, map: composeMaps(maps) } : null;
      }
    }
  };
  const workletsPlugin = {
    name: "expo-svelte:transform-worklets",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: WORKLET_TRIGGER_RE }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        stats.workletFiles++;
        const maps = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;
        const wp = workletsPluginInfo();
        const key = sha256Short("worklets-v1", wp.hash, options.dev ? "dev" : "prod", id, code);
        const hit = readDiskCache(workletsCacheDir, key, options.resetCache);
        if (hit) {
          stats.workletCacheHits++;
          maps.push(hit.map);
          return { code: hit.code, map: composeMaps(maps) };
        }
        const prevNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = options.dev ? "development" : "production";
        try {
          const result = runBabelTransform(options.root, code, {
            filename: id,
            babelrc: false,
            configFile: false,
            sourceMaps: true,
            parserOpts: { plugins: ["jsx", "typescript"] },
            plugins: [[wp.path, { disableInlineStylesWarning: true }]]
          });
          if (result?.code == null) throw new Error(`expo-svelte: Worklets Babel transform returned null output for ${id}`);
          const entry = { code: result.code, map: result.map ?? null };
          writeDiskCache(workletsCacheDir, key, entry);
          maps.push(entry.map);
          return { code: entry.code, map: composeMaps(maps) };
        } finally {
          if (prevNodeEnv === void 0) Reflect.deleteProperty(process.env, "NODE_ENV");
          else process.env.NODE_ENV = prevNodeEnv;
        }
      }
    }
  };
  const hermesCompatPlugin = {
    name: "expo-svelte:transform-hermes-compat",
    transform: {
      filter: {
        id: { exclude: [/^\0/, /\.json$/] },
        code: { include: HERMES_COMPAT_PREFILTER_RE }
      },
      handler(rawCode, rawId) {
        const id = rawId.split("?")[0] ?? rawId;
        const doAsyncGen = ASYNC_GENERATOR_RE.test(rawCode);
        const doBlockScoping = needsLoopBlockScoping(rawCode);
        if (!doAsyncGen && !doBlockScoping) return null;
        const maps = [];
        const tsStep = stripTsIfNeeded(id, rawCode);
        if (tsStep.map) maps.push(tsStep.map);
        const code = tsStep.code;
        if (!code.trim()) return { code, map: composeMaps(maps) };
        const runAsyncGen = ASYNC_GENERATOR_RE.test(code);
        const runBlockScoping = needsLoopBlockScoping(code);
        if (!runAsyncGen && !runBlockScoping) {
          return maps.length > 0 ? { code, map: composeMaps(maps) } : null;
        }
        if (runAsyncGen) stats.asyncGenFiles++;
        if (runBlockScoping) stats.blockScopingFiles++;
        const mode = `${runAsyncGen ? "ag" : ""}${runBlockScoping ? "bs" : ""}`;
        const key = sha256Short("hermes-compat-v1", mode, id, code);
        const hit = readDiskCache(hermesCompatCacheDir, key, options.resetCache);
        if (hit) {
          if (runBlockScoping) stats.blockScopingCacheHits++;
          maps.push(hit.map);
          return { code: hit.code, map: composeMaps(maps) };
        }
        const plugins = [];
        if (runAsyncGen) plugins.push(asyncGenPlugin);
        if (runBlockScoping) plugins.push(blockScopingPlugin);
        const result = runBabelTransform(options.root, code, {
          filename: id,
          babelrc: false,
          configFile: false,
          sourceMaps: true,
          parserOpts: { plugins: ["jsx", "typescript"] },
          plugins
        });
        if (result?.code == null) throw new Error(`expo-svelte: Hermes compatibility transform returned null output for ${id}`);
        const entry = { code: result.code, map: result.map ?? null };
        writeDiskCache(hermesCompatCacheDir, key, entry);
        maps.push(entry.map);
        return { code: entry.code, map: composeMaps(maps) };
      }
    }
  };
  return { plugins: [codegenPlugin, flowPlugin, sveltePlugin, workletsPlugin, hermesCompatPlugin], stats };
}
var require4, WORKLET_TRIGGER_RE, FLOW_CODE_RE, FLOW_LINE_DECL_RE, CODEGEN_CALL_RE, ASYNC_GENERATOR_RE, LOOP_KEYWORD_RE, LEXICAL_DECL_RE, CLOSURE_RE, HERMES_COMPAT_PREFILTER_RE, SVELTE_OR_SPECIAL_ID_RE, cachedWorkletsPluginPath, cachedWorkletsPluginHash, babelCache;
var init_transform2 = __esm({
  "src/vite-native/transform.ts"() {
    "use strict";
    init_compile_options();
    init_lower();
    init_transform();
    init_svelte_build();
    init_svelte_compiler();
    init_vendored();
    require4 = createRequire8(import.meta.url);
    WORKLET_TRIGGER_RE = /['"]worklet['"]|\b(?:useFrameCallback|useAnimatedStyle|useAnimatedProps|createAnimatedPropAdapter|useDerivedValue|useAnimatedScrollHandler|useAnimatedReaction|withTiming|withSpring|withDecay|withRepeat|runOnUI|executeOnUIRuntimeSync|scheduleOnUI|runOnUISync|runOnUIAsync|runOnRuntime|runOnRuntimeSync|runOnRuntimeAsync|scheduleOnRuntime|runOnRuntimeSyncWithId|runOnRuntimeAsyncWithId|scheduleOnRuntimeWithId|createWorkletRuntime|createShareable|registerCustomSerializable|useHandler|useTapGesture|usePanGesture|usePinchGesture|useRotationGesture|useFlingGesture|useLongPressGesture|useNativeGesture|useManualGesture|useHoverGesture|Gesture|withCallback|progressAnimation|_WORKLETS_BUNDLE_MODE_ENABLED|__workletClass)\b|\.custom\s*\(/;
    FLOW_CODE_RE = /@flow\b|\b(?:import|export)\s+type\b|\bopaque\s+type\b|\bexport\s+(?:interface|enum)\s+[A-Z]\w*\b|\bcomponent\s+[A-Z]\w*\s*\(/;
    FLOW_LINE_DECL_RE = /^[ \t]*(?:(?:import|export)\s+type\b|(?:export\s+)?opaque\s+type\b|export\s+(?:interface|enum)\s+[A-Z]\w*\b|(?:export\s+(?:default\s+)?)?component\s+[A-Z]\w*\s*\()/m;
    CODEGEN_CALL_RE = /\bcodegenNativeComponent\s*(?:<[\s\S]{0,120}?>)?\s*\(/;
    ASYNC_GENERATOR_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]/;
    LOOP_KEYWORD_RE = /\b(?:for|while|do)\b/;
    LEXICAL_DECL_RE = /\b(?:let|const)\b/;
    CLOSURE_RE = /=>|\bfunction\b/;
    HERMES_COMPAT_PREFILTER_RE = /\basync\s+function\s*\*|\bfor\s+await\b|\basync\s*\*\s*[A-Za-z0-9_$[]|\b(?:for|while|do)\b/;
    SVELTE_OR_SPECIAL_ID_RE = /\.svelte(?:\.[jt]s)?$|[/.]remote\.[^/]+$|@sveltejs[\\/]kit[\\/].*remote-functions|react-native-quick-crypto[\\/]src[\\/]index\.ts$/;
    babelCache = /* @__PURE__ */ new Map();
  }
});

// src/vite-native/hermes.ts
var hermes_exports = {};
__export(hermes_exports, {
  buildNativeBundle: () => buildNativeBundle,
  compileToHermesBytecode: () => compileToHermesBytecode,
  findHermesc: () => findHermesc,
  patchRolldownCopyPropsForHermes: () => patchRolldownCopyPropsForHermes
});
import { spawnSync } from "node:child_process";
import { createHash as createHash4 } from "node:crypto";
import { existsSync as existsSync9, mkdirSync as mkdirSync4, readFileSync as readFileSync9, statSync as statSync3, writeFileSync as writeFileSync3 } from "node:fs";
import { createRequire as createRequire9 } from "node:module";
import { dirname as dirname10, join as join12, relative as relative6, resolve as resolve7 } from "node:path";
import { pathToFileURL as pathToFileURL2 } from "node:url";
import remapping2 from "@jridgewell/remapping";
function findHermesc(projectRoot) {
  const req = createRequire9(join12(projectRoot, "package.json"));
  let compilerRoot;
  try {
    compilerRoot = dirname10(req.resolve("hermes-compiler/package.json"));
  } catch {
    const fallbackReq = createRequire9(import.meta.url);
    compilerRoot = dirname10(fallbackReq.resolve("hermes-compiler/package.json"));
  }
  const hostDir = process.platform === "darwin" ? "osx-bin" : process.platform === "win32" ? "win64-bin" : "linux64-bin";
  const binName = process.platform === "win32" ? "hermesc.exe" : "hermesc";
  const candidate = join12(compilerRoot, "hermesc", hostDir, binName);
  if (!existsSync9(candidate)) {
    throw new Error(`expo-svelte: hermesc binary not found at ${candidate}`);
  }
  return candidate;
}
function compileToHermesBytecode(params) {
  const hermesc = findHermesc(params.projectRoot);
  const rawHbcMap = `${params.hbcPath}.raw.map`;
  const args = [
    "-emit-binary",
    ...params.optimize ? ["-O"] : ["-Og"],
    "-output-source-map",
    "-out",
    params.hbcPath,
    params.jsPath
  ];
  const t0 = performance.now();
  const res = spawnSync(hermesc, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const hermescMs = performance.now() - t0;
  if (res.status !== 0) {
    throw new Error(`hermesc failed (exit ${res.status}):
${res.stderr || res.stdout}`);
  }
  const emittedMapPath = `${params.hbcPath}.map`;
  if (existsSync9(emittedMapPath)) {
    if (params.jsMapJson) {
      const hbcMap = JSON.parse(readFileSync9(emittedMapPath, "utf8"));
      const jsMap = JSON.parse(params.jsMapJson);
      const composed = remapping2([hbcMap, jsMap], () => null);
      writeFileSync3(params.hbcMapPath, JSON.stringify(composed));
    } else if (emittedMapPath !== params.hbcMapPath) {
      writeFileSync3(params.hbcMapPath, readFileSync9(emittedMapPath));
    }
    if (existsSync9(rawHbcMap)) writeFileSync3(rawHbcMap, "");
  }
  return { hermescMs, hbcBytes: statSync3(params.hbcPath).size };
}
function patchRolldownCopyPropsForHermes(code) {
  if (!code.includes("var __copyProps")) return code;
  const patched = code.replace(ROLLDOWN_COPY_PROPS_RE, "$1((__k) => () => $3[__k])($2),");
  if (UNSAFE_ROLLDOWN_COPY_PROPS_RE.test(patched)) {
    throw new Error("expo-svelte: failed to patch Rolldown __copyProps for Hermes block-scoping safety");
  }
  return patched;
}
async function loadRolldown(projectRoot) {
  const tryLoadFrom = async (anchor) => {
    try {
      const req = createRequire9(anchor);
      const entry = req.resolve("rolldown");
      const mod = await import(pathToFileURL2(entry).href);
      return mod.rolldown;
    } catch {
      return void 0;
    }
  };
  const projectPkg = join12(projectRoot, "package.json");
  const fromProject = await tryLoadFrom(projectPkg);
  if (fromProject) return fromProject;
  try {
    const vitePkg = createRequire9(projectPkg).resolve("vite/package.json");
    const fromVite = await tryLoadFrom(vitePkg);
    if (fromVite) return fromVite;
  } catch {
  }
  const fromSelf = await tryLoadFrom(import.meta.url);
  if (fromSelf) return fromSelf;
  const direct = await import("rolldown");
  return direct.rolldown;
}
async function buildNativeBundle(input) {
  const tStart = performance.now();
  const rootDir = resolve7(input.root ?? process.cwd());
  const userConfig = input.loadViteConfig === false ? { alias: {}, define: {} } : await loadUserViteNativeConfig(rootDir, input.dev ? "serve" : "build");
  const options = resolveNativeOptions({
    ...input,
    root: rootDir,
    css: input.css ?? userConfig.css,
    runes: input.runes ?? userConfig.runes,
    async: input.async ?? userConfig.async,
    variant: input.variant ?? userConfig.variant
  });
  const outDir = resolve7(input.outDir ?? join12(options.root, ".expo-svelte/dist", options.platform));
  mkdirSync4(outDir, { recursive: true });
  const useBytecode = input.bytecode ?? !options.dev;
  const defaultBundleName = options.platform === "ios" ? "main.jsbundle" : useBytecode ? "index.hbc" : "index.android.bundle";
  const bundlePath = resolve7(input.bundleOutput ?? join12(outDir, defaultBundleName));
  const sourcemapPath = resolve7(input.sourcemapOutput ?? `${bundlePath}.map`);
  const assetsDir = resolve7(input.assetsDest ?? join12(outDir, "assets"));
  mkdirSync4(dirname10(bundlePath), { recursive: true });
  mkdirSync4(dirname10(sourcemapPath), { recursive: true });
  const { plugin: resolvePlugin, context: resolveCtx } = createNativeResolvePlugin(options);
  const { plugins: transformPlugins, stats: transformStats } = createNativeTransformPlugins(options);
  const define = {
    ...userConfig.define,
    __DEV__: JSON.stringify(options.dev),
    "process.env.NODE_ENV": JSON.stringify(options.dev ? "development" : "production"),
    "process.env.EXPO_OS": JSON.stringify(options.platform),
    "global": "globalThis"
  };
  for (const [key, value] of Object.entries(options.publicEnv)) {
    define[`process.env.${key}`] = JSON.stringify(value);
    define[`import.meta.env.${key}`] = JSON.stringify(value);
  }
  define["import.meta.env.DEV"] = JSON.stringify(options.dev);
  define["import.meta.env.PROD"] = JSON.stringify(!options.dev);
  define["import.meta.env.MODE"] = JSON.stringify(options.dev ? "development" : "production");
  const mergedAlias = { ...userConfig.alias, ...input.alias ?? {} };
  const entryInput = options.entryFile ? resolve7(options.root, options.entryFile) : VIRTUAL_ENTRY;
  const minify = input.minify ?? !options.dev;
  const tBundle0 = performance.now();
  const rolldown = await loadRolldown(options.root);
  const bundle = await rolldown({
    input: entryInput,
    cwd: options.root,
    platform: "neutral",
    treeshake: true,
    shimMissingExports: true,
    // React Native & third-party RN npm packages routinely ship JSX inside `.js` files without `@flow`.
    moduleTypes: { ".js": "jsx" },
    transform: {
      target: "es2022",
      define,
      jsx: { runtime: "automatic" }
    },
    resolve: {
      extensions: [...platformExtensions(options.platform)],
      mainFields: ["react-native", "browser", "module", "main"],
      aliasFields: [["react-native"], ["browser"]],
      conditionNames: ["react-native", "import", "module", "default"],
      alias: Object.keys(mergedAlias).length > 0 ? mergedAlias : void 0
    },
    plugins: [
      ...input.plugins ?? [],
      resolvePlugin,
      ...transformPlugins,
      {
        name: "expo-svelte:hermes-copy-props",
        renderChunk(code) {
          const patched = patchRolldownCopyPropsForHermes(code);
          return patched === code ? null : { code: patched, map: null };
        }
      }
    ],
    onwarn(warning, defaultHandler) {
      if (warning.code === "CIRCULAR_DEPENDENCY" || warning.code === "EVAL" || warning.code === "THIS_IS_UNDEFINED" || warning.code === "MODULE_LEVEL_DIRECTIVE") return;
      if (warning.code === "SHIMMED_EXPORT" && warning.message?.includes("expo-modules-core/build/ts-declarations/")) return;
      defaultHandler(warning);
    }
  });
  const { output } = await bundle.generate({
    format: "iife",
    codeSplitting: false,
    sourcemap: true,
    minify,
    // Match RN / Hermes expectations: bundle executes immediately as a classic script.
    intro: `var __BUNDLE_START_TIME__ = globalThis.nativePerformanceNow ? globalThis.nativePerformanceNow() : Date.now(); var __DEV__ = ${options.dev ? "true" : "false"}; var global = globalThis;`
  });
  await bundle.close();
  const bundleMs = performance.now() - tBundle0;
  const chunk = output.find((item) => item.type === "chunk");
  if (!chunk || chunk.type !== "chunk") {
    throw new Error("expo-svelte: Rolldown produced no output chunk");
  }
  const jsBytes = Buffer.byteLength(chunk.code, "utf8");
  const jsMapJson = chunk.map ? JSON.stringify(chunk.map) : void 0;
  const modules = Object.entries(chunk.modules).map(([id, mod]) => ({
    id: id.startsWith("\0") ? id : relative6(options.root, id),
    renderedLength: mod.renderedLength
  })).sort((a, b) => b.renderedLength - a.renderedLength);
  let hermescMs = 0;
  let hbcBytes = jsBytes;
  if (useBytecode) {
    const jsPath = `${bundlePath}.js`;
    writeFileSync3(jsPath, chunk.code, "utf8");
    const compiled = compileToHermesBytecode({
      projectRoot: options.root,
      jsPath,
      jsMapJson,
      hbcPath: bundlePath,
      hbcMapPath: sourcemapPath,
      optimize: !options.dev
    });
    hermescMs = compiled.hermescMs;
    hbcBytes = compiled.hbcBytes;
    if (!input.keepJs && existsSync9(jsPath)) {
      writeFileSync3(jsPath, "");
      const { rmSync: rmSync2 } = await import("node:fs");
      rmSync2(jsPath, { force: true });
    }
  } else {
    writeFileSync3(bundlePath, chunk.code, "utf8");
    if (jsMapJson) writeFileSync3(sourcemapPath, jsMapJson, "utf8");
  }
  const discoveredAssets = [...resolveCtx.assets.values()];
  const writtenAssets = writeReleaseAssets(discoveredAssets, assetsDir, options.platform);
  const bundleHash = createHash4("sha256").update(readFileSync9(bundlePath)).digest("hex");
  const manifestPath = join12(outDir, "manifest.json");
  writeFileSync3(
    manifestPath,
    JSON.stringify(
      {
        bundler: "expo-svelte-vite-rolldown",
        platform: options.platform,
        variant: options.variant,
        dev: options.dev,
        bytecode: useBytecode,
        bundle: relative6(outDir, bundlePath),
        bundleSha256: bundleHash,
        sourcemap: relative6(outDir, sourcemapPath),
        jsBytes,
        hbcBytes,
        moduleCount: modules.length,
        assets: discoveredAssets.map((a) => ({
          name: a.name,
          type: a.type,
          httpServerLocation: a.httpServerLocation,
          scales: a.scales,
          hash: a.hash,
          width: a.width,
          height: a.height
        }))
      },
      null,
      2
    ) + "\n"
  );
  let reportPath;
  if (input.report) {
    reportPath = join12(outDir, "report.json");
    writeFileSync3(
      reportPath,
      JSON.stringify(
        {
          platform: options.platform,
          variant: options.variant,
          jsBytes,
          hbcBytes,
          bundleMs: Math.round(bundleMs),
          hermescMs: Math.round(hermescMs),
          moduleCount: modules.length,
          assetCount: writtenAssets.length,
          transformStats,
          topModules: modules.slice(0, 50)
        },
        null,
        2
      ) + "\n"
    );
  }
  return {
    platform: options.platform,
    bundlePath,
    sourcemapPath,
    assetsDir,
    manifestPath,
    reportPath,
    jsBytes,
    hbcBytes,
    moduleCount: modules.length,
    assetCount: writtenAssets.length,
    bundleMs,
    hermescMs,
    totalMs: performance.now() - tStart,
    transformStats,
    discoveredAssets,
    modules
  };
}
var ROLLDOWN_COPY_PROPS_RE, UNSAFE_ROLLDOWN_COPY_PROPS_RE;
var init_hermes = __esm({
  "src/vite-native/hermes.ts"() {
    "use strict";
    init_native_resolution();
    init_assets();
    init_options();
    init_resolve();
    init_transform2();
    ROLLDOWN_COPY_PROPS_RE = /(for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\s+__getOwnPropNames\(([A-Za-z_$][\w$]*)\)\)[\s\S]{0,300}?:\s*)\(\)\s*=>\s*\3\[\2\],/g;
    UNSAFE_ROLLDOWN_COPY_PROPS_RE = /for\s*\(\s*let\s+[A-Za-z_$][\w$]*\s+of\s+__getOwnPropNames\([^)]+\)\)[\s\S]{0,300}?:\s*\(\)\s*=>/;
  }
});

// src/build.ts
import { spawn } from "node:child_process";
import { existsSync as existsSync10, mkdirSync as mkdirSync5, readFileSync as readFileSync10, readdirSync as readdirSync4, rmSync, watch as watch2, writeFileSync as writeFileSync4 } from "node:fs";
import { createRequire as createRequire10 } from "node:module";
import { mkdir } from "node:fs/promises";
import { relative as relative7, resolve as resolve8, sep as sep6 } from "node:path";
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
function routeFilesSync(routesRoot, { lab = labIncluded() } = {}) {
  const paths = [];
  function walk2(directory) {
    for (const item of readdirSync4(directory, { withFileTypes: true })) {
      const path = resolve8(directory, item.name);
      if (item.isDirectory()) {
        if (lab || item.name !== LAB_DIRECTORY) walk2(path);
      } else paths.push(posix2(relative7(routesRoot, path)));
    }
  }
  walk2(routesRoot);
  const { parse: parse3 } = require5("svelte/compiler");
  const files = [];
  const labDirectories = [];
  for (const path of paths.sort((a, b) => a.localeCompare(b))) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (name !== "+mobile.svelte" && name !== "+layout.mobile.svelte") continue;
    const ast = parse3(readFileSync10(resolve8(routesRoot, path), "utf8"), { modern: true, filename: path });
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
  const code = (file) => `require(${json(posix2(relative7(output, resolve8(routesRoot, file))))}).default`;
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
    const lines2 = [`kind: ${json(node.kind)}, id: ${json(node.id)}, path: ${json(node.path)},`];
    if (node.layoutFile !== void 0) {
      lines2.push(`layoutFile: ${json(node.layoutFile)},${node.layouts ? ` layouts: ${json(node.layouts)},` : ""}`);
      lines2.push(`layout: ${loader(node.layoutFile, node.layouts)},`);
    }
    if (node.kind === "stack") {
      if (node.shellFile !== void 0) lines2.push(`shellFile: ${json(node.shellFile)},`);
      lines2.push(`routes: [
${node.routes.map((route) => `${routeOf(route, `${inner}  `)},`).join("\n")}
${inner}],`);
    } else {
      lines2.push(`panes: [
${node.panes.map((pane) => `${inner}  { key: ${json(pane.key)}, stack: ${nodeOf(pane.stack, `${inner}  `).trimStart()} },`).join("\n")}
${inner}],`);
    }
    return `${indent}{
${lines2.map((line) => `${inner}${line}`).join("\n")}
${indent}}`;
  };
  return `// Generated by expo-svelte sync for the ${variant} app${lab ? "" : " (the development lab's routes are left out)"}.
import type { StackNode } from 'expo-svelte/router';

export const variant = ${json(variant)};
export const lab = ${lab};
export const tree: StackNode = ${nodeOf(tree, "").trimStart()};
`;
}
function staleEntry(source) {
  if (!/^import ['"]\.\/hooks['"];$/m.test(source)) return true;
  const manifest = JSON.parse(readFileSync10(resolve8(packageRoot, "package.json"), "utf8"));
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
    const path = resolve8(root, `src/hooks.mobile${extension}`);
    if (existsSync10(path)) return path;
  }
  return void 0;
}
function hooksModule(root) {
  const file = hooksFile(root);
  if (file === void 0) return "// Generated by expo-svelte sync: the app has no src/hooks.mobile.ts.\nimport { registerHooks } from 'expo-svelte/app';\n\nregisterHooks({});\n";
  const specifier = posix2(relative7(resolve8(root, ".expo-svelte"), file)).replace(/\.[jt]s$/, "");
  return `// Generated by expo-svelte sync: the app's hooks (${posix2(relative7(root, file))}), registered before its layout and routes load.
import { registerHooks } from 'expo-svelte/app';
import * as hooks from ${JSON.stringify(specifier)};

registerHooks(hooks);
`;
}
function writeGenerated(output, file, content) {
  const destination = resolve8(output, file);
  let current = "";
  try {
    current = readFileSync10(destination, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current !== content) writeFileSync4(destination, content);
}
function syncRoutes(root, options = {}) {
  const variant = options.variant ?? variantName();
  const lab = options.lab ?? labIncludedFor(variant);
  const routesRoot = resolve8(root, "src/routes");
  const output = resolve8(root, ".expo-svelte");
  mkdirSync5(output, { recursive: true });
  const manifest = treeModule(buildTree(routeFilesSync(routesRoot, { lab })), routesRoot, output, variant, lab);
  const customRoot = process.env.EXPO_SVELTE_ROOT;
  const prelude = "import { createFabricApp, remountSurfaces } from 'expo-svelte/app';\nimport './hooks';\n";
  const hot = "declare const module: { hot?: { accept(callback?: () => void): void } };\nif (__DEV__) module.hot?.accept(() => remountSurfaces());\n";
  const entry = customRoot ? `${prelude}import App from ${JSON.stringify(posix2(relative7(output, resolve8(root, customRoot))))};
createFabricApp(App, {});
${hot}` : `${prelude}import App from '../src/routes/+layout.mobile.svelte';
import { tree } from './routes';
createFabricApp(App, { tree });
${hot}`;
  const files = [[routesTableFile(variant), manifest], ["hooks.ts", hooksModule(root)]];
  const entryPath = resolve8(output, "entry.ts");
  if (options.entry !== "keep" || customRoot !== void 0 || !existsSync10(entryPath) || staleEntry(readFileSync10(entryPath, "utf8"))) files.push(["entry.ts", entry]);
  for (const [file, content] of files) writeGenerated(output, file, content);
  rmSync(resolve8(output, "routes.ts"), { force: true });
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
  return spawn(process.execPath, [require5.resolve("expo/bin/cli"), ...args], {
    cwd: root,
    stdio: "inherit",
    env: expoEnvironment(args, extraEnv)
  });
}
async function exportNative(root, platform, options = {}) {
  if (options.bundler === "vite") {
    const { buildNativeBundle: buildNativeBundle2 } = await Promise.resolve().then(() => (init_hermes(), hermes_exports));
    const result2 = await buildNativeBundle2({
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
    const jsMB = (result2.jsBytes / 1048576).toFixed(2);
    const hbcMB = (result2.hbcBytes / 1048576).toFixed(2);
    console.log(
      `expo-svelte build (${platform} · vite/rolldown + hermesc)
  bundle:  ${result2.bundlePath} (${hbcMB} MB hbc · ${jsMB} MB js · ${result2.moduleCount} modules)
  assets:  ${result2.assetsDir} (${result2.assetCount} files)
  timing:  ${Math.round(result2.totalMs)}ms (bundle ${Math.round(result2.bundleMs)}ms · hermesc ${Math.round(result2.hermescMs)}ms)` + (result2.reportPath ? `
  report:  ${result2.reportPath}` : "")
    );
    return;
  }
  await syncNative(root, options);
  const output = resolve8(root, ".expo-svelte/dist", platform);
  await mkdir(output, { recursive: true });
  const child = runExpo(root, [
    "export:embed",
    "--platform",
    platform,
    "--entry-file",
    ".expo-svelte/entry.ts",
    "--bundle-output",
    resolve8(output, "index.hbc"),
    "--sourcemap-output",
    resolve8(output, "index.hbc.map"),
    "--assets-dest",
    resolve8(output, "assets"),
    "--dev",
    "false",
    "--bytecode",
    "--reset-cache"
  ], { ...runesEnvironment(options.runes), ...asyncEnvironment(options.async) });
  const result = await new Promise((done, reject) => {
    child.once("error", reject);
    child.once("exit", done);
  });
  if (result !== 0) throw new Error(`Native ${platform} export exited with ${result}`);
}
var require5, posix2, PRESENTATIONS, NAVIGATORS, labIncluded, LAB_DIRECTORY, FORMER_NAMES;
var init_build2 = __esm({
  "src/build.ts"() {
    "use strict";
    init_compile_options();
    init_package_root();
    init_route_tree();
    init_variant();
    init_watch_tree();
    require5 = createRequire10(import.meta.url);
    posix2 = (path) => path.split(sep6).join("/");
    PRESENTATIONS = ["push", "modal", "transparentModal", "sheet", "formSheet"];
    NAVIGATORS = ["stack", "tabs"];
    labIncluded = (env = process.env) => labIncludedFor(variantName(env));
    LAB_DIRECTORY = "__dev";
    FORMER_NAMES = ["@alfayez/svelte-native"];
  }
});

// src/vite.ts
init_build2();
init_compile_options();
import { existsSync as existsSync12, readFileSync as readFileSync12 } from "node:fs";
import { join as join14, resolve as resolve9 } from "node:path";

// src/web-env.ts
var MODULE = /^\$app\/env(?:ironment)?$|[\\/]@sveltejs[\\/]kit[\\/]src[\\/]runtime[\\/]app[\\/]env(?:ironment)?(?:[\\/]index\.js)?$/;
var PREFIX = "\0expo-svelte:mobile:";
function mobileFlag() {
  return {
    name: "expo-svelte:mobile",
    enforce: "pre",
    resolveId: {
      filter: { id: MODULE },
      async handler(id, importer, options) {
        if (importer?.startsWith(PREFIX)) return void 0;
        const real2 = await this.resolve(id, importer, { ...options, skipSelf: true });
        return real2 && !real2.external ? `${PREFIX}${real2.id}` : real2;
      }
    },
    load: {
      filter: { id: { include: [new RegExp(`^${PREFIX.replace("\0", "\\0")}`)] } },
      handler(id) {
        return `export * from ${JSON.stringify(id.slice(PREFIX.length))};
export const mobile = false;
`;
      }
    }
  };
}

// src/vite.ts
init_kit();
init_svelte_build();

// src/vite-native/detect-bundler.ts
import { existsSync as existsSync11, readFileSync as readFileSync11 } from "node:fs";
import { join as join13 } from "node:path";
var METRO_CONFIGS = [
  "metro.config.ts",
  "metro.config.mts",
  "metro.config.cts",
  "metro.config.js",
  "metro.config.cjs",
  "metro.config.mjs"
];
var VITE_CONFIGS = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs"
];
function detectBundler(root, explicit) {
  const chosen = explicit ?? process.env.EXPO_SVELTE_BUNDLER;
  if (chosen === "vite" || chosen === "metro") return chosen;
  if (chosen !== void 0 && chosen !== "") {
    throw new Error(`expo-svelte: unknown bundler ${JSON.stringify(chosen)}; expected "vite" or "metro"`);
  }
  const hasMetro = METRO_CONFIGS.some((f) => existsSync11(join13(root, f)));
  if (hasMetro) return "metro";
  for (const f of VITE_CONFIGS) {
    const file = join13(root, f);
    if (!existsSync11(file)) continue;
    try {
      if (/\bexpoSvelte\b/.test(readFileSync11(file, "utf8"))) return "vite";
    } catch {
    }
  }
  return "metro";
}

// src/vite.ts
async function loadSvelteKit() {
  try {
    return (await import("@sveltejs/kit/vite")).sveltekit;
  } catch (cause) {
    if (cause.code === "ERR_MODULE_NOT_FOUND") throw new Error(kitMissingMessage("The web target of expoSvelte() (expo-svelte/vite)"), { cause });
    throw cause;
  }
}
var webExtensions = [".web.mjs", ".web.js", ".web.mts", ".web.ts", ".web.jsx", ".web.tsx", ".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];
function viteConfigCallsSvelteKit(cwd) {
  for (const name of ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs"]) {
    const file = join14(cwd, name);
    if (!existsSync12(file)) continue;
    try {
      const code = readFileSync12(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
      return /\bsveltekit\s*\(/.test(code);
    } catch {
      return false;
    }
  }
  return false;
}
function expoSvelte(options = {}) {
  const webCompatPlugin = {
    name: "expo-svelte:web",
    /** Exposed so `expo-svelte dev`/`build`/`bundle` read `expoSvelte({ css, runes, async, variant })` directly from `vite.config.*`. */
    _expoSvelteOptions: options,
    config: () => ({
      optimizeDeps: { entries: ["!src/routes/**/+mobile.svelte", "!src/routes/**/*.mobile.svelte", "!src/lib/native/**"] },
      resolve: { extensions: webExtensions }
    })
  };
  if (options.target !== "native") {
    const peerMode = options.kit === false || options.target === void 0 && options.kit === void 0 && viteConfigCallsSvelteKit(process.cwd());
    if (peerMode) {
      return [mobileFlag(), webCompatPlugin];
    }
    const kitOpts = options.kit === false ? void 0 : options.kit;
    return loadSvelteKit().then((kit) => [
      mobileFlag(),
      webCompatPlugin,
      kit(withWebAsync(withWebRunes(kitOpts, options.runes), options.async))
    ]);
  }
  assertCustomRenderer("The native target of expoSvelte() (expo-svelte/vite)");
  let root = "";
  return {
    name: "expo-svelte",
    config: () => ({ build: { write: false, rolldownOptions: { input: "virtual:expo-svelte-build" } } }),
    configResolved(config) {
      root = config.root;
    },
    async buildStart() {
      await syncNative(root, { variant: options.variant });
    },
    resolveId(id) {
      if (id === "virtual:expo-svelte-build") return "\0expo-svelte-build";
    },
    load(id) {
      if (id === "virtual:expo-svelte-build") return "export {};";
    },
    async generateBundle() {
      const absRoot = resolve9(root);
      const bundler = options.bundler ?? detectBundler(absRoot);
      await exportNative(absRoot, options.platform ?? "android", {
        bundler,
        css: options.css,
        variant: options.variant,
        runes: options.runes,
        async: options.async
      });
    }
  };
}
export {
  expoSvelte
};

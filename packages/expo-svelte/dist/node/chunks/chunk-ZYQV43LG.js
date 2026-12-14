import {
  packageRoot
} from "./chunk-VV3FTVYI.js";

// src/vendored.ts
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

// src/optional-libraries.ts
var react = "react-native";
var expo = "expo";
var optionalLibraries = [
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

// src/vendored.ts
var vendoredPackages = [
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
var vendoredNames = vendoredPackages.map((vendored) => vendored.name);
var optionalPackages = vendoredPackages.filter((vendored) => vendored.optional !== void 0);
var alwaysLinkedPackages = vendoredPackages.filter((vendored) => vendored.optional === void 0);
var vendoredPackage = (name) => vendoredPackages.find((vendored) => vendored.name === name);
var vendorDirectory = (root = packageRoot) => join(root, "vendor");
var vendoredRoot = (name, root = packageRoot) => join(vendorDirectory(root), name);
function vendoredImport(request) {
  for (const vendored of vendoredPackages) {
    if (request === vendored.name) return { vendored, subpath: "" };
    if (request.startsWith(`${vendored.name}/`)) return { vendored, subpath: request.slice(vendored.name.length + 1) };
  }
  return void 0;
}
var real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
var spellings = /* @__PURE__ */ new Map();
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
      const inside = relativePath.split(sep).join("/");
      if (vendoredPackages.some((vendored) => inside === vendored.name || inside.startsWith(`${vendored.name}/`))) return inside;
    }
  }
  return void 0;
}
var readJson = (file) => {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
};
function gradleLibraryName(buildGradle) {
  try {
    return /^\s*libraryName\s*=\s*"([^"]+)"/m.exec(readFileSync(buildGradle, "utf8"))?.[1];
  } catch {
    return void 0;
  }
}
function vendoredDependency(vendored, platform, root = packageRoot) {
  const directory = vendoredRoot(vendored.name, root);
  const manifest = readJson(join(directory, "package.json")) ?? {};
  if (platform === "android") {
    const android = vendored.android;
    if (!android) return void 0;
    const sourceDir = join(directory, "android");
    const codegen = manifest.codegenConfig;
    const codegenName = typeof codegen === "object" && codegen !== null && "name" in codegen && typeof codegen.name === "string" ? codegen.name : void 0;
    const libraryName = android.libraryName ?? codegenName ?? gradleLibraryName(join(sourceDir, "build.gradle"));
    const cxx = android.cxxModule;
    return {
      root: directory,
      name: vendored.name,
      platforms: {
        android: {
          sourceDir,
          packageImportPath: android.packageImportPath,
          packageInstance: android.packageInstance,
          buildTypes: [],
          ...libraryName === void 0 ? {} : { libraryName },
          componentDescriptors: [...android.componentDescriptors ?? []],
          cmakeListsPath: join(directory, android.cmakeListsPath ?? "android/build/generated/source/codegen/jni/CMakeLists.txt"),
          cxxModuleCMakeListsModuleName: cxx?.cmakeListsModuleName ?? null,
          cxxModuleCMakeListsPath: cxx ? join(directory, cxx.cmakeListsPath) : null,
          cxxModuleHeaderName: cxx?.headerName ?? null,
          isPureCxxDependency: android.isPureCxxDependency ?? false
        }
      }
    };
  }
  if (!vendored.ios) return void 0;
  return {
    root: directory,
    name: vendored.name,
    platforms: { ios: { podspecPath: join(directory, vendored.ios.podspec), version: typeof manifest.version === "string" ? manifest.version : vendored.version, configurations: [], scriptPhases: [] } }
  };
}
function declaredVendored(appRoot) {
  const manifest = readJson(join(appRoot, "package.json"));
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
var VendoredCollision = class extends Error {
  names;
  constructor(names) {
    super(collisionMessage(names));
    this.name = "VendoredCollision";
    this.names = names;
  }
};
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
function linkVendored(config, platform, root = packageRoot, linked = []) {
  const on = new Set(withRequired(linked));
  const entries = vendoredPackages.flatMap((vendored) => {
    if (vendored.optional !== void 0 && !on.has(vendored.name)) return [];
    const dependency = vendoredDependency(vendored, platform, root);
    return dependency ? [[vendored.name, dependency]] : [];
  });
  const dependencies = { ...config.dependencies ?? {} };
  const others = vendoredPackages.filter((vendored) => dependencies[vendored.name] !== void 0 && real(dependencies[vendored.name]?.root ?? "") !== real(vendoredRoot(vendored.name, root))).map((vendored) => vendored.name);
  if (others.length > 0 && typeof config.root === "string") {
    const declared = declaredVendored(config.root).filter((name) => others.includes(name));
    if (declared.length > 0) throw new VendoredCollision(declared);
  }
  for (const vendored of optionalPackages) if (!on.has(vendored.name)) delete dependencies[vendored.name];
  const sorted = Object.entries({ ...dependencies, ...Object.fromEntries(entries) }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { ...config, dependencies: Object.fromEntries(sorted) };
}

export {
  vendoredPackages,
  vendoredNames,
  optionalPackages,
  vendoredPackage,
  vendoredRoot,
  vendoredImport,
  vendoredFileAs,
  declaredVendored,
  collisionMessage,
  VendoredCollision,
  withRequired,
  linkVendored
};

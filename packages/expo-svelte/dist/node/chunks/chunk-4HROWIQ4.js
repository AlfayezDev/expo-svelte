import {
  packageRoot
} from "./chunk-VV3FTVYI.js";

// src/doctor/patches.ts
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

// src/doctor/shapes.ts
var stripComments = (code) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
var neverCoalescesPattern = /(?:@Override\s+public boolean canCoalesce\(\)\s*\{\s*return false;\s*\}|override fun canCoalesce\(\): Boolean = false)/;
var neverCoalesces = (code) => neverCoalescesPattern.test(stripComments(code));
function inFile(read, path, checks, raw = false) {
  const text = read.read(path);
  if (text === void 0) return [`${path} is not in the package`];
  const code = raw ? text : stripComments(text);
  return checks.filter(([, holds]) => !holds(code)).map(([problem]) => `${path}: ${problem}`);
}
var has = (needle) => (code) => code.includes(needle);
function pdfProblems(read) {
  return [
    ...inFile(read, "android/src/main/java/org/wonday/pdf/events/TopChangeEvent.java", [["canCoalesce() is not overridden to return false", neverCoalesces]]),
    // The library carries the package (`vendor/`), so react-native is not found from the package's own place beside it in node_modules but from the app's directory upwards.
    ...inFile(read, "android/build.gradle", [
      ["does not look for react-native in the node_modules above the app's directory", has("reactNativeFromAncestor")],
      ["still looks for react-native beside the package itself", (code) => !code.includes("reactNativeFromNodeModulesWithPDF")]
    ], true)
  ];
}
function videoEmitterProblems(emitter) {
  const code = stripComments(emitter);
  const custom = /private class VideoCustomEvent\([\s\S]*?\n {4}\}\n/.exec(code)?.[0] ?? "";
  const problems = [];
  if (!/private val coalescable: Boolean/.test(custom)) problems.push("VideoCustomEvent has no coalescable flag");
  if (!/override fun canCoalesce\(\): Boolean = coalescable/.test(custom)) problems.push("VideoCustomEvent.canCoalesce() does not answer with the flag");
  if (!/fun dispatch\(event: EventTypes, coalescable: Boolean = false, paramsSetter/.test(code)) problems.push("dispatch() does not default to an event that cannot coalesce");
  if (code.match(/: Event</g)?.length !== 1) problems.push("the emitter no longer has exactly one Event class");
  const streams = [...code.matchAll(/event\.dispatch\(EventTypes\.(\w+), coalescable = true\)/g)].map((match) => match[1]).sort();
  if (streams.join(",") !== "EVENT_BANDWIDTH,EVENT_PROGRESS") problems.push(`the events that may coalesce are ${streams.join(", ") || "none"}, not EVENT_BANDWIDTH and EVENT_PROGRESS`);
  return problems;
}
function videoProblems(read) {
  const path = "android/src/main/java/com/brentvatne/common/react/VideoEventEmitter.kt";
  const emitter = read.read(path);
  return emitter === void 0 ? [`${path} is not in the package`] : videoEmitterProblems(emitter).map((problem) => `${path}: ${problem}`);
}
var mapsStreamEvents = ["OnDragEvent", "OnMarkerDragEvent", "OnPanDragEvent", "OnRegionChangeEvent", "OnUserLocationChangeEvent"];
function mapsProblems(read) {
  const directory = "android/src/main/java/com/rnmaps/fabric/event";
  const files = read.list(directory).filter((file) => file.endsWith(".java"));
  if (files.length === 0) return [`${directory} is not in the package`];
  const problems = [];
  for (const file of files) {
    const stream = mapsStreamEvents.includes(file.slice(0, -".java".length));
    problems.push(...inFile(read, `${directory}/${file}`, [stream ? ["a stream event no longer coalesces", (code) => !code.includes("canCoalesce")] : ["canCoalesce() is not overridden to return false", neverCoalesces]]));
  }
  problems.push(...inFile(read, "plugin/build/ios.js", [["the Podfile line of its iOS plugin looks for an installed react-native-maps, not the library's copy", has("require.resolve(\\'expo-svelte/package.json\\')")]], true));
  return problems;
}
function lottieProblems(read) {
  const directory = "android/src/main/java/com/airbnb/android/react/lottie";
  const events = read.list(directory).filter((file) => /^On\w+Event\.kt$/.test(file));
  const android = events.length === 0 ? [`${directory} has no event classes`] : events.flatMap((file) => inFile(read, `${directory}/${file}`, [["canCoalesce() is not overridden to return false", neverCoalesces]]));
  const ios = inFile(read, "ios/Fabric/LottieAnimationViewComponentView.mm", [["does not keep events until the view has its emitter", (code) => code.includes("_eventsBeforeEmitter") && code.includes("lottieSendEvent:")]]);
  return [...android, ...ios];
}
var rnghAdditions = {
  "apple/RNGestureHandlerManager.h": ["+ (nullable RNGestureHandlerManager *)currentManager;", "- (void)registerRootViewGestureRecognizerIfAttachedBelow:(nonnull RNGHUIView *)view;"],
  "apple/RNGestureHandlerManager.mm": ["+ (nullable RNGestureHandlerManager *)currentManager\n{", "- (void)registerRootViewGestureRecognizerIfAttachedBelow:(nonnull RNGHUIView *)view\n{"]
};
var rnghUses = ["RNGHViewHasSurfaceTouchHandler(touchHandlerView)"];
var rnghRegistration = /\[self registerViewWithGestureRecognizerAttachedIfNeeded:view\];/;
var rnghWorkletsLookup = "File.expand_path('../../react-native-worklets', __dir__)";
function rnghProblems(read) {
  return [
    ...inFile(read, "scripts/gesture_handler_utils.rb", [["does not look for the Worklets copy beside the package", has(rnghWorkletsLookup)]], true),
    ...rnghManagerProblems(read)
  ];
}
function rnghManagerProblems(read) {
  return Object.entries(rnghAdditions).flatMap(([path, lines]) => inFile(read, path, [
    ...lines.map((line) => [`does not have \`${line.split("\n")[0]}\``, has(line)]),
    ...path.endsWith(".mm") ? [
      ...rnghUses.map((use) => [`does not use \`${use}\``, has(use)]),
      ["does not register through the library's own registerViewWithGestureRecognizerAttachedIfNeeded:", (code) => rnghRegistration.test(code)]
    ] : []
  ], true));
}
function reanimatedProblems(read) {
  const base = "android/src/main";
  return [
    ...inFile(read, `${base}/java/com/swmansion/reanimated/SvelteEngineHook.kt`, [["has no `updater` hook", has("var updater")], ["has no keyboard source for the engine", has("var keyboardSubscribe")]]),
    ...inFile(read, `${base}/java/com/swmansion/reanimated/keyboard/KeyboardAnimationManager.kt`, [["does not take the keyboard's events from the engine", has("SvelteEngineHook.keyboardSubscribe")]]),
    ...inFile(read, `${base}/java/com/swmansion/reanimated/NativeProxy.kt`, [
      ["does not offer the engine's hook before React Native's prop dispatch", has("SvelteEngineHook.updater?.invoke(viewTag, props)")],
      ["has no direct path for opacity and translate/scale transforms", has("private fun applySimpleProps(")]
    ]),
    ...inFile(read, `${base}/cpp/reanimated/android/NativeProxy.cpp`, [["does not export reanimatedSetSynchronousPropsSink", has("reanimatedSetSynchronousPropsSink")], ["does not call the sink", has("synchronousPropsSink.load")]]),
    ...inFile(read, `${base}/cpp/reanimated/android/NativeProxy.h`, [["does not declare SynchronousPropsSink", has("SynchronousPropsSink")], ["does not keep the sink's rest buffers", has("sinkRestInts_")]]),
    // The Gradle task and the podspec's script find Worklets by this path (`vendor/react-native-worklets`, beside the copy of Reanimated): by name it is not a package of the app.
    ...inFile(read, "scripts/validate-worklets-version.js", [["still looks for react-native-worklets by name", has("require('../../react-native-worklets/package.json')")]], true),
    // The patched Android update (the sink above) is reached only through the synchronous update this flag turns on, which an app no longer sets itself.
    ...inFile(read, "src/featureFlags/staticFlags.json", [["has the synchronous Android update off by default", has('"ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS": true')]], true)
  ];
}
function addedLines(patch, file) {
  const start = patch.indexOf(`diff --git a/${file}`);
  if (start < 0) return "";
  const end = patch.indexOf("diff --git", start + 1);
  return patch.slice(start, end < 0 ? void 0 : end).split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1)).join("\n");
}
function block(source, header) {
  const match = header.exec(source);
  if (!match) throw new Error(`${header} not found in the registry`);
  const rest = source.slice(match.index + match[0].length);
  return rest.slice(0, rest.search(/^\s*\)\s*$/m));
}
var strings = (text) => [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "");
var moduleRegistryPath = "android/src/main/java/expo/modules/kotlin/ModuleRegistry.kt";
function lazyRegistry(patch) {
  const registry = addedLines(patch, moduleRegistryPath);
  return {
    lazyEntries: [...block(registry, /LAZY_MODULE_NAMES = mapOf\(/).matchAll(/"([\w.]+)" to "(\w+)"/g)].map((match) => [match[1] ?? "", match[2] ?? ""]),
    prewarm: strings(block(registry, /PREWARM_MODULE_NAMES = listOf\(/)),
    startup: strings(/STARTUP_MODULE_NAMES = listOf\(([^)]*)\)/.exec(registry)?.[1] ?? ""),
    definitionOnly: strings(/DEFINITION_ONLY_MODULE_NAMES = setOf\(([^)]*)\)/.exec(registry)?.[1] ?? "")
  };
}
function adapterLoadsRegistryLazily(source) {
  return !/^import .*NativeComponentRegistry/m.test(source) && /require\('react-native\/Libraries\/NativeComponent\/NativeComponentRegistry'\)/.test(source);
}
function expoModulesCoreProblems(read, patch) {
  const { lazyEntries, prewarm, startup } = lazyRegistry(patch);
  return [
    ...inFile(read, moduleRegistryPath, [
      ["does not list the lazy modules the patch defines", (text) => lazyEntries.length > 10 && lazyEntries.every(([className, name]) => text.includes(`"${className}" to "${name}"`))],
      ["does not name the prewarmed and startup modules the patch defines", (text) => [...prewarm, ...startup].every((name) => text.includes(`"${name}"`))]
    ], true),
    ...inFile(read, "android/src/main/java/expo/modules/adapters/react/NativeModulesProxy.java", [["cannot build the interop registry in the background", has("startInteropInBackground")]], true),
    ...inFile(read, "src/NativeViewManagerAdapter.native.tsx", [["imports the native component registry when it loads", adapterLoadsRegistryLazily]], true)
  ];
}
function riveProblems(read) {
  return inFile(read, "android/src/main/java/com/rivereactnative/RiveReactNativeView.kt", [
    ["an event still goes through the old architecture's event emitter (a soft exception for every event in a bridgeless app)", (code) => !code.includes("RCTEventEmitter")],
    ["the view's events are not sent through the event dispatcher", (code) => code.includes("getEventDispatcherForReactTag")]
  ]);
}

// src/doctor/patches.ts
var patchesDirectory = resolve(packageRoot, "patches");
var patchSpecs = [
  { package: "expo-modules-core", via: "expo", does: "Expo modules register lazily and the common ones are prewarmed (Android start)", inspect: expoModulesCoreProblems },
  { package: "lottie-react-native", vendored: true, does: "Lottie's events are delivered one by one (Android) and a load or failure before the emitter exists is kept (iOS)", inspect: lottieProblems },
  { package: "react-native-gesture-handler", vendored: true, does: "the root gesture recognizer can be registered for the screens the library presents, and the podspec finds the Worklets copy beside it (iOS)", inspect: rnghProblems },
  { package: "react-native-maps", vendored: true, does: "the map's discrete events are delivered one by one, its streams still coalesce (Android); its iOS plugin points the Podfile at the library's copy", inspect: mapsProblems },
  { package: "react-native-pdf", vendored: true, does: "the pdf view's one event, which carries every message, no longer coalesces, and react-native is found from the app's directory (Android)", inspect: pdfProblems },
  { package: "react-native-reanimated", vendored: true, does: "the engine's views are written natively and opacity/translate/scale skip React Native's prop path (Android), the Android synchronous update is on by default, the keyboard's events come from the engine's frames, and Worklets is the copy beside it", inspect: reanimatedProblems },
  { package: "react-native-video", vendored: true, does: "only progress and bandwidth events coalesce; every other video event is delivered (Android)", inspect: videoProblems },
  { package: "rive-react-native", vendored: true, does: "the Rive view sends its events through the event dispatcher, not the old event emitter that a bridgeless app reports for every event (Android)", inspect: riveProblems }
];
function patchFiles(directory = patchesDirectory) {
  return readdirSync(directory).filter((file) => file.endsWith(".patch")).sort().map((file) => {
    const stem = file.slice(0, -".patch".length);
    const at = stem.lastIndexOf("@");
    if (at <= 0) throw new Error(`${file}: a patch is named <package>@<version>.patch`);
    return { package: stem.slice(0, at).replaceAll("__", "/"), version: stem.slice(at + 1), file, path: resolve(directory, file) };
  });
}
var patchKey = (patch) => `${patch.package}@${patch.version}`;

export {
  patchSpecs,
  patchFiles,
  patchKey
};

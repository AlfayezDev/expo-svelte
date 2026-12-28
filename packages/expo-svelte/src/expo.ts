import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { AndroidConfig as ExpoAndroidConfig, withAndroidColors, withAndroidManifest, withAndroidStyles, withAppBuildGradle, withAppDelegate, withDangerousMod, withGradleProperties, withInfoPlist, withMainActivity, withMainApplication, withPodfile, withSettingsGradle, type AndroidConfig, type ConfigPlugin } from "expo/config-plugins";
import { syncNative } from "./build.ts";
import { withCapabilities, type Capabilities } from "./capabilities.ts";
export type { Capabilities, LocationCapability, PushCapability } from "./capabilities.ts";
import type { RemoteHostConfig } from "./remote/host.ts";
import { withRemoteHost } from "./remote/plugin.ts";
import { applyUserInterfaceStyle, hasSystemUi, userInterfaceStyleOf } from "./user-interface-style.ts";

export type ExpoSvelteOptions = {
  /** Marks the Android app `<profileable android:shell="true">`, so Perfetto and simpleperf can sample its stacks on a release build. For QA builds. */
  androidProfileable?: boolean;
  /**
   * React Native Android feature flags to force (`ReactNativeFeatureFlags.dangerouslyForceOverride`), by method name, over the library's
   * defaults ([defaultAndroidFeatureFlags]).
   */
  androidFeatureFlags?: Record<string, boolean>;
  /**
   * Packages whose view managers React Native creates on first use instead of at host start: the package's class name
   * (as autolinking lists it in `PackageList`) to the Fabric component names it provides. React Native builds the view
   * managers of every package that does not offer them on demand when the host starts (the JavaScript thread, before the
   * first commit); a package such as react-native-maps creates a dozen. The package keeps providing its modules: TurboModules
   * through `getModule`, and the legacy modules of a package that still uses `createNativeModules` (react-native-video).
   */
  androidOnDemandViewManagers?: Record<string, string[]>;
  /**
   * Packages and local Expo modules (directories of `modules/`, or packages) both autolinkers leave out of this build, by name,
   * on top of the headless ones: Expo's (`expoAutolinking.exclude` in `settings.gradle`, `use_expo_modules!(exclude:)` in the
   * Podfile) and React Native's (`--exclude` on the config command both pass). One list serves two purposes: the libraries of the
   * native module smoke test, which only the smoke app links, and code that only a QA build needs (the touch injector, the iOS QA
   * modules, the view bench), which the product leaves out so the class is not compiled into the app at all. Prebuild writes the
   * list every time, so one directory can be prebuilt for one variant and then for the other.
   */
  autolinkingExclude?: string[];
  /**
   * The SvelteKit server the app's remote functions (`*.remote.ts`) call: `{ origin, base?, appDir? }`. It is validated here, written to
   * `extra.expoSvelte.remote` (where the runtime reads it, from the manifest `expo-constants` embeds) and, for an `http:` origin, the
   * Android and iOS builds are allowed to use plain HTTP to it. Leave it out and the app has no host: a remote function throws when called
   * until `configureRemote({ origin })` sets one.
   */
  remote?: RemoteHostConfig;
  /**
   * The variant whose route table (`.expo-svelte/routes.<variant>.ts`) the prebuild writes. Default: `APP_VARIANT`, or `app` when that is empty. An app whose own default is
   * another name passes it here instead of setting the environment from its config (which every tool that imports the config would inherit).
   */
  variant?: string;
  /**
   * The web APIs that need a permission of the system, each turned on by saying why the app uses it. Their native code is part of the library, in every app, and does nothing
   * until the prebuild turns it on: nothing is installed. `location` is `navigator.geolocation` while the app is in use: `{ location: "Shows the stores near you." }`, the
   * text iOS shows when it asks, or `{ location: { whenInUse } }` (Android gets the two location permissions; background location is not part of it). `push` is push
   * notifications, from the app's identifiers: `{ push: { android: { googleServicesFile }, ios: { mode } } }`, and never a server key. A config that cannot be built as
   * it stands (a secret, an empty reason, two answers to one question) stops the prebuild (`capabilities.ts`).
   */
  capabilities?: Capabilities;
  /**
   * libsodium in `crypto` and in Node's `crypto` (`react-native-quick-crypto`): the algorithms OpenSSL lacks
   * (XSalsa20 and the other libsodium ciphers). Android: `sodiumEnabled=true` in `gradle.properties`;
   * iOS: `ENV['SODIUM_ENABLED'] = '1'` at the top of the Podfile. Default `false`.
   */
  sodiumEnabled?: boolean;
  /**
   * BCP-47 locale tags the app supports (for example `["en", "ar"]`). On iOS, sets `CFBundleLocalizations`
   * (and ensures `CFBundleAllowMixedLocalizations` is `true`); on Android, writes `res/xml/locales_config.xml`,
   * sets `android:localeConfig="@xml/locales_config"`, and keeps `locale|layoutDirection` in `android:configChanges`
   * so runtime direction switches do not recreate the Activity. Android `android:supportsRtl` is enabled by default
   * for every Expo Svelte app (unless explicitly set to `"false"`).
   */
  locales?: string[];
  /**
   * Enforces Google Play Tier 3 adaptive quality `android:configChanges` defaults (`keyboard`, `keyboardHidden`,
   * `orientation`, `screenLayout`, `screenSize`, `smallestScreenSize`, `uiMode`, `density`) and clears
   * `android:resizeableActivity="false"` on `MainActivity` so folding/unfolding and split-screen resizing update
   * `windowSize` reactively without recreating the Activity. Defaults to `true`; pass `false` to opt out.
   */
  androidAdaptiveConfigChanges?: boolean;
};

/**
 * The Android build is headless: no React host, so native boot is trimmed. AndroidX `EmojiCompatInitializer` is removed,
 * the packages below leave autolinking, `MainReactPackage` is swapped for one without Fresco (its eager initialization
 * costs ~13 ms and the engine loads images itself), and the React host starts from `Application.onCreate` so the Hermes
 * instance initializes while the activity is created.
 */
/** Autolinked packages the build leaves out, passed to both Expo and React Native autolinking in `settings.gradle` and `Podfile`. */
export const headlessExcludedPackages = [
  "react-native-screens",
  "react-native-safe-area-context",
  "expo-updates", // the engine host ships its own updates module (native/svelte-core); this package only lets `eas update` run
  "expo-dev-client",
  "expo-dev-launcher",
  "expo-dev-menu",
  "expo-dev-menu-interface",
  "expo-updates-interface",
  "expo-manifests",
  "expo-json-utils",
  "@expo/log-box",
  "@expo/dom-webview",
];
/** TurboModules the headless `MainReactPackage` replacement does not offer. Fresco is `needsEagerInit`; ImageLoader and ImageStore need it. */
export const headlessDroppedTurboModules = ["FrescoModule", "ImageLoader", "ImageStoreManager"];

const bundleMarker = "// Svelte native: bundle the current Metro graph on every release build.";
const flagsBegin = "    // Svelte native: React Native feature flags (generated, do not edit)";
const flagsEnd = "    // Svelte native: end of React Native feature flags";
const headlessPackageName = "ExpoSvelteHeadlessMainPackage";
const onDemandPackageName = "ExpoSvelteOnDemandPackage";
const onDemandLegacyPackageName = "ExpoSvelteOnDemandLegacyPackage";
const onDemandFactoryName = "expoSvelteOnDemand";
const packagesBegin = "          // Svelte native: headless package list (generated, do not edit)";
const packagesEnd = "          // Svelte native: end of headless package list";
const attachBegin = "  // Svelte native: the native libraries the start needs load while the Application is set up (generated, do not edit)";
const attachEnd = "  // Svelte native: end of native library preload";
const startBegin = "    // Svelte native: headless host start (generated, do not edit)";
const startEnd = "    // Svelte native: end of headless host start";
const activityBegin = "  // Svelte native: navigation state across recreation and process death (generated, do not edit)";
const activityEnd = "  // Svelte native: end of navigation state";
const savedBegin = "    // Svelte native: the navigation this Activity was saved with (generated, do not edit)";
const savedEnd = "    // Svelte native: end of saved navigation";
const warmBegin = "    // Svelte native: the process was started for the screen; the view the first screen creates is built off the main thread (generated, do not edit)";
const warmEnd = "    // Svelte native: end of view warm-up";
const chromeBegin = "    // Svelte native: frame-0 native startup chrome pre-paint before Hermes boots (generated, do not edit)";
const chromeEnd = "    // Svelte native: end of startup chrome";
const launchBegin = "            // Svelte native: the saved navigation reaches JavaScript as initialProps.navigation (generated, do not edit)";
const launchEnd = "            // Svelte native: end of launch options";
const delegateBegin = "  // Svelte native: navigation state restoration (generated, do not edit)";
const delegateEnd = "  // Svelte native: end of navigation state restoration";
// `internal`: Expo's generated ExpoModulesProvider imports every module as `internal import`, and Swift refuses a plain import of the same module in the app target as ambiguous ("ambiguous implicit access level").
const delegateImport = "internal import SvelteCore // Svelte native: navigation state restoration (generated, do not edit)";
// The generated import of any module, so a prebuild replaces the one an older version wrote (`SvelteNavigation`, before the native code was one pod).
const delegateImportLine = /^internal import \w+ \/\/ Svelte native: navigation state restoration \(generated, do not edit\)\n/gm;
// Push's generated `SvelteCore` (or older `SveltePush`) import: stripped when navigation writes the shared `SvelteCore` import so enabling both capabilities never emits duplicate imports.
const pushSvelteCoreImportLine = /^internal import (?:SvelteCore|SveltePush) \/\/ Svelte native: push, (?:a launch in the background starts the React host and no screen|the first screen of a launch in the background) \(generated, do not edit\)\n/gm;
const anySvelteCoreImport = /^[ \t]*(?:(?:internal|public|package|private|fileprivate) |@_exported |@preconcurrency )*import SvelteCore\b/m;
// `SceneDelegate.swift` (Expo SDK 58's scene-based template) has the same block, with UIKit imported beside SvelteCore: the scene's methods name UIKit's types, which a file that imports only `Expo` (`internal import`) does not see.
const sceneUiKitImport = "import UIKit // Svelte native: navigation state restoration (generated, do not edit)";
const sceneImportLines = /^(?:internal )?import \w+ \/\/ Svelte native: navigation state restoration \(generated, do not edit\)\n/gm;
const gradleBegin = "// Svelte native: headless autolinking excludes (generated, do not edit)";
const gradleEnd = "// Svelte native: end of headless autolinking excludes";
const gradleViteBegin = "    // Svelte native: Vite 8 / Rolldown bundler (generated, do not edit)";
const gradleViteEnd = "    // Svelte native: end of Vite 8 / Rolldown bundler";
const xcodeViteBegin = "# Svelte native: Vite 8 / Rolldown bundler (generated, do not edit)";
const xcodeViteEnd = "# Svelte native: end of Vite 8 / Rolldown bundler";
/** The package `settings.gradle` resolves to find the library's CLI (`android-autolinking`). */
const libraryPackage = "expo-svelte";
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The React Native flags the engine is built and measured with, which every app gets unless it overrides one:
 * - view & image view preallocation off (the engine mounts its own views; React Native's preallocation creates views
 *   before eager modules initialize, which crashed Image on the first screen before FrescoModule existed),
 * - idle Fabric event-dispatch and mount-item Choreographer re-arm off (without these, React Native's unused
 *   `FabricEventDispatcher$ScheduleDispatchFrameCallback` wakes the UI thread on every 90/120 Hz VSYNC forever,
 *   burning 15–27% of UI CPU even while visually idle — verified via `simpleperf` on Galaxy A16),
 * - prepared text layouts on.
 */
export const defaultAndroidFeatureFlags: Readonly<Record<string, boolean>> = {
  disableViewPreallocationAndroid: true,
  disableImageViewPreallocationAndroid: true,
  disableIdleEventDispatchFrameCallbackRearmAndroid: true,
  disableIdleMountItemFrameCallbackRearmAndroid: true,
  // RN 0.89 defaults cxxNativeAnimatedEnabled=true, which short-circuits
  // disableIdleMountItemFrameCallbackRearmAndroid in FabricUIManager$DispatchUIFrameCallback
  // and keeps waking the UI thread at 90/120 Hz forever even while idle (simpleperf proven).
  cxxNativeAnimatedEnabled: false,
  enablePreparedTextLayout: true,
};

/** The flags the plugin writes: the library's defaults, then the app's own `androidFeatureFlags`. */
export function androidFeatureFlagsFor(options?: Pick<ExpoSvelteOptions, "androidFeatureFlags">): Record<string, boolean> {
  return {
    ...defaultAndroidFeatureFlags,
    ...options?.androidFeatureFlags,
  };
}

export function applyFeatureFlags(contents: string, overrides: string[] | Record<string, boolean>): string {
  const flags: Record<string, boolean> = Array.isArray(overrides) ? Object.fromEntries(overrides.map((name) => [name, true])) : overrides;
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
    "    if (expoSvelteAccessedFlags != null) android.util.Log.w(\"ExpoSvelte\", \"React Native feature flags were read before override: \" + expoSvelteAccessedFlags)",
    flagsEnd,
  ].join("\n");
  const end = anchor.index + anchor[0].length;
  return `${stripped.slice(0, end)}\n${block}${stripped.slice(end)}`;
}

const blockPattern = (begin: string, end: string) => new RegExp(`\\n${escapeRegExp(begin)}[\\s\\S]*?${escapeRegExp(end)}`);

/** `MainApplication.kt`: swaps `MainReactPackage` and starts the React host in `onCreate`. Idempotent (prebuild re-runs on the same file). */
export function applyHeadlessApplication(contents: string, onDemand: Record<string, string[]> = {}): string {
  const stripped = contents
    .replace(blockPattern(packagesBegin, packagesEnd), "")
    .replace(blockPattern(startBegin, startEnd), "")
    .replace(blockPattern(attachBegin, attachEnd), "");
  // The plugin adds `attachBaseContext` (the native libraries load while the Application is set up). A consumer's own override is theirs: it must make the call itself.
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
    packagesEnd,
  ].join("\n");
  const start = [
    startBegin,
    "    // This thread stays on the big cores while the host starts: the pool thread that initializes Hermes and the TurboModules, and the",
    "    // JavaScript thread it creates, inherit that and keep them until the first mount (BootBoost in the engine module).",
    "    expo.modules.svelteengine.BootBoost.begin()",
    "    // Hermes and TurboModule setup run on a pool thread; beginning now overlaps them with activity creation.",
    "    reactHost.start()",
    "    expo.modules.svelteengine.BootBoost.handOver()",
    startEnd,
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
    "",
  ].join("\n");
  const packagesAt = packagesAnchor.index + packagesAnchor[0].length;
  const startAt = startAnchor.index + startAnchor[0].length;
  // The anchors come in file order: the package list (the host's lazy initializer sits above onCreate), onCreate, the application hook.
  if (packagesAt > createAnchor.index || createAnchor.index > startAt) throw new Error("Svelte native expected the package list, onCreate and onApplicationCreate in that order in MainApplication.kt");
  return `${stripped.slice(0, packagesAt)}\n${packages}${stripped.slice(packagesAt, createAnchor.index)}${ownAttach ? "" : attach}${stripped.slice(createAnchor.index, startAt)}\n${start}${stripped.slice(startAt)}`;
}

/**
 * `MainActivity.kt`: keeps the root router's navigation state in the Activity's saved instance state and passes it back to
 * JavaScript when the surface starts again (`initialProps.navigation`): after the Activity was recreated (font scale, locale)
 * and after the process was killed in the background. Expo's template calls `super.onCreate(null)`, so the saved state is read
 * in `onCreate` before that. Idempotent (prebuild re-runs on the same file).
 */
export function applyMainActivity(contents: string): string {
  const stripped = contents
    .replace(blockPattern(activityBegin, activityEnd), "")
    .replace(blockPattern(savedBegin, savedEnd), "")
    .replace(blockPattern(warmBegin, warmEnd), "")
    .replace(blockPattern(chromeBegin, chromeEnd), "")
    .replace(blockPattern(launchBegin, launchEnd), "");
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
    activityEnd,
  ].join("\n");
  const saved = [
    warmBegin,
    "    expo.modules.svelteengine.BootBoost.activityCreated()",
    "    expo.modules.svelteengine.views.ViewWarmup.begin(this)",
    warmEnd,
    savedBegin,
    "    svelteNavigation = expo.modules.svelteengine.NavigationState.restoredFrom(savedInstanceState)",
    savedEnd,
    "",
  ].join("\n");
  const launch = [
    `${delegateAnchor[1]} {`,
    launchBegin,
    "            override fun getLaunchOptions(): android.os.Bundle? =",
    "              svelteNavigation?.let { json -> android.os.Bundle().apply { putString(\"navigation\", json) } }",
    launchEnd,
    "          }",
  ].join("\n");
  const classEnd = classAnchor.index + classAnchor[0].length;
  const delegateEnd = delegateAnchor.index + delegateAnchor[0].length;
  const createEnd = createAnchor.index + createAnchor[0].length;
  const chromeAttach = [
    "",
    chromeBegin,
    "    expo.modules.svelteengine.StartupChrome.attachToActivity(this)",
    chromeEnd,
  ].join("\n");
  return `${stripped.slice(0, classEnd)}\n${members}${stripped.slice(classEnd, createAnchor.index)}${saved}${stripped.slice(createAnchor.index, createEnd)}${chromeAttach}${stripped.slice(createEnd, delegateAnchor.index)}${launch}${stripped.slice(delegateEnd)}`;
}

/**
 * `AppDelegate.swift` (iOS): the four state restoration callbacks of `UIApplicationDelegate`, which Expo's `ExpoAppDelegate` does not forward, call
 * `SvelteNavigationRestoration` (`native/svelte-core/ios/navigation`). UIKit saves the application's restorable state when the app enters the background,
 * asks `shouldRestore` at the next launch only if it still has that state, and has deleted it when the user swiped the app away: that call is how the
 * navigation module tells a process the system ended (restore) from one the user ended (start from the first screen), as Android's saved instance
 * state does. The methods keep the protocol's Objective-C selectors under names of their own, so a later `ExpoAppDelegate` that forwards them is a
 * compile error to read, not a silent override. Idempotent (prebuild re-runs on the same file).
 */
export function applyAppDelegate(contents: string): string {
  const stripped = contents
    .replace(blockPattern(delegateBegin, delegateEnd), "")
    .replace(delegateImportLine, "")
    .replace(pushSvelteCoreImportLine, "");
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
    delegateEnd,
  ].join("\n");
  // The later position first, so the earlier one is still where it was found.
  const propertyEnd = property.index + property[0].length;
  if (anySvelteCoreImport.test(stripped)) {
    return `${stripped.slice(0, propertyEnd)}\n${block}${stripped.slice(propertyEnd)}`;
  }
  const importEnd = lastImport.index + lastImport[0].length;
  return `${stripped.slice(0, importEnd)}\n${delegateImport}${stripped.slice(importEnd, propertyEnd)}\n${block}${stripped.slice(propertyEnd)}`;
}

/**
 * `SceneDelegate.swift` (iOS, Expo SDK 58): the template starts React Native from a `UIWindowSceneDelegate` (`ExpoAppSceneDelegate`, which iOS 27 requires of every app), and UIKit does not call the
 * application delegate's four state restoration callbacks (`applyAppDelegate`) of an app that has scenes. The same signal is the scene's: `stateRestorationActivity(for:)` is asked when the app
 * enters the background, and the session the system connects at the next launch has that activity only if the system kept the state (it deletes it for an app the user swiped away). The
 * scene's `willConnectTo` notes it before `ExpoAppSceneDelegate` starts React Native, which is when JavaScript can ask (`SvelteNavigationRestoration`, `native/svelte-core/ios/navigation`).
 * A project whose template has no `SceneDelegate.swift` keeps `applyAppDelegate`'s callbacks alone. Idempotent.
 */
export function applySceneDelegate(contents: string): string {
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
    delegateEnd,
  ].join("\n");
  const declarationEnd = declaration.index + declaration[0].length;
  const importEnd = lastImport.index + lastImport[0].length;
  return `${stripped.slice(0, importEnd)}\n${delegateImport}\n${sceneUiKitImport}${stripped.slice(importEnd, declarationEnd)}\n${block}${stripped.slice(declarationEnd)}`;
}

/** The community CLI's command (`EXPO_USE_COMMUNITY_AUTOLINKING=1`) through the library's: React Native's default, `cmd /c` first on Windows as React Native's `windowsAwareCommandLine` does. */
const communityCall = "expoSvelteConfigCommand + expoSvelteCommunityCommand, expoSvelteAppRoot.asFile, expoSvelteLockFiles";

/**
 * `settings.gradle`: excludes packages from Expo and React Native autolinking, the headless ones and `extra`, and runs
 * React Native's config command through the library's `android-autolinking` (`autolinking.ts`: Nitro modules' native
 * libraries load lazily after startup). Idempotent.
 */
export function applyHeadlessSettings(contents: string, extra: readonly string[] = []): string {
  const stripped = contents.replace(blockPattern(gradleBegin, gradleEnd), "").replace(/autolinkLibrariesFromCommand\((?:(?:expoSvelte|svelteNative)ConfigCommand \+ )?expoAutolinking\.rnConfigCommand \+ (?:expoSvelte|svelteNative)ExcludeArgs(?:, (?:expoSvelte|svelteNative)AppRoot\.asFile, (?:expoSvelte|svelteNative)LockFiles)?\)/, "autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)")
    .replace(`autolinkLibrariesFromCommand(${communityCall})`, "autolinkLibrariesFromCommand()");
  const anchor = /^extensions\.configure\(com\.facebook\.react\.ReactSettingsExtension\)/m.exec(stripped);
  if (!anchor || !stripped.includes("autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)")) throw new Error("Svelte native could not find the autolinking block in settings.gradle");
  const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");
  const list = quoted([...new Set([...headlessExcludedPackages, ...extra])]);
  const block = [
    gradleBegin,
    `def expoSvelteExclude = [${list}]`,
    'def expoSvelteExcludeArgs = expoSvelteExclude.collectMany { ["--exclude", it] }',
    "expoAutolinking.exclude = expoSvelteExclude",
    `def expoSvelteCli = new File(providers.exec { workingDir(rootDir); commandLine("node", "--print", "require.resolve('${libraryPackage}/package.json')") }.standardOutput.asText.get().trim()).getParentFile().toPath().resolve("dist/node/cli.js").toString()`,
    'def expoSvelteConfigCommand = ["node", expoSvelteCli, "android-autolinking"]',
    'def expoSvelteCommunityCommand = (System.getProperty("os.name").toLowerCase().contains("windows") ? ["cmd", "/c"] : []) + ["npx", "@react-native-community/cli", "config"]',
    'def expoSvelteAppRoot = settings.layout.rootDirectory.dir("../")',
    'def expoSvelteLockFiles = expoSvelteAppRoot.files("yarn.lock", "package-lock.json", "package.json", "react-native.config.js", expoSvelteCli, new File(settingsDir, "settings.gradle").toString())',
    gradleEnd,
    "",
  ].join("\n");
  return `${stripped.slice(0, anchor.index)}${block}${stripped.slice(anchor.index)}`.replace("autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)", "autolinkLibrariesFromCommand(expoSvelteConfigCommand + expoAutolinking.rnConfigCommand + expoSvelteExcludeArgs, expoSvelteAppRoot.asFile, expoSvelteLockFiles)")
    .replace("autolinkLibrariesFromCommand()", `autolinkLibrariesFromCommand(${communityCall})`);
}

const podfileBegin = "  # Svelte native: autolinking excludes (generated, do not edit)";
const podfileEnd = "  # Svelte native: end of autolinking excludes";
const podfileCommandBegin = "  # Svelte native: autolinking excludes for React Native's config command (generated, do not edit)";
const podfileCommandEnd = "  # Svelte native: end of config command excludes";

/**
 * `Podfile`: the packages Expo's `use_expo_modules!` and the React Native config command (`expo-modules-autolinking
 * react-native-config`) leave out. With `EXPO_USE_COMMUNITY_AUTOLINKING=1` the command is the community CLI's own, which
 * reads `react-native.config.js` instead. Idempotent; an empty list restores the template.
 */
export function applyPodfileAutolinkingExclude(contents: string, names: readonly string[]): string {
  const stripped = contents
    .replace(blockPattern(podfileBegin, podfileEnd), "")
    .replace(blockPattern(podfileCommandBegin, podfileCommandEnd), "")
    .replace(/use_expo_modules!\((?:exclude: (?:expo_svelte|svelte_native)_exclude)?(?:, )?(?:searchPaths: [^\n]*?)?\)(?=[ \t]*$)/m, "use_expo_modules!");
  if (names.length === 0) return stripped;
  const useAnchor = /^[ \t]*use_expo_modules!(?!\()[ \t]*$/m.exec(stripped);
  const commandAnchor = /^[ \t]*config = use_native_modules!\(config_command\)[ \t]*$/m.exec(stripped);
  if (!useAnchor || !commandAnchor || useAnchor.index > commandAnchor.index) throw new Error("Svelte native could not find use_expo_modules! and use_native_modules!(config_command) in the Podfile");
  const list = [
    podfileBegin,
    `  expo_svelte_exclude = [${[...new Set(names)].map((name) => `"${name}"`).join(", ")}]`,
    podfileEnd,
  ].join("\n");
  const command = [
    podfileCommandBegin,
    "  config_command += expo_svelte_exclude.flat_map { |name| ['--exclude', name] } if ENV['EXPO_USE_COMMUNITY_AUTOLINKING'] != '1'",
    podfileCommandEnd,
  ].join("\n");
  const useCall = "use_expo_modules!(exclude: expo_svelte_exclude)";
  const useEnd = useAnchor.index + useAnchor[0].length;
  return `${stripped.slice(0, useAnchor.index)}${list}\n${stripped.slice(useAnchor.index, useEnd).replace("use_expo_modules!", useCall)}${stripped.slice(useEnd, commandAnchor.index)}${command}\n${stripped.slice(commandAnchor.index)}`;
}

/**
 * `Podfile`: mirrors Android's `headlessExcludedPackages` plus caller-specified `extra` packages into both Expo's
 * `use_expo_modules!` and React Native's config command for Android/iOS autolinking parity. Idempotent.
 */
export function applyHeadlessPodfile(contents: string, extra: readonly string[] = []): string {
  return applyPodfileAutolinkingExclude(contents, [...new Set([...headlessExcludedPackages, ...extra])]);
}

const podfileSodiumBegin = "# Svelte native: libsodium for react-native-quick-crypto (generated, do not edit)";
const podfileSodiumEnd = "# Svelte native: end of libsodium";

/**
 * `Podfile`: `ENV['SODIUM_ENABLED'] = '1'` before anything else, which the podspec of react-native-quick-crypto reads when CocoaPods evaluates it (what quick-crypto's own Expo plugin wrote
 * at the top of the Podfile when `sodiumEnabled` was its option). Stripped and written again on every prebuild, so a project prebuilt with the option and then without it loses the line.
 */
export function applyPodfileSodium(contents: string, enabled: boolean): string {
  const stripped = contents.replace(new RegExp(`(^|\\n)${escapeRegExp(podfileSodiumBegin)}[\\s\\S]*?${escapeRegExp(podfileSodiumEnd)}(?:\\n|$)`), "$1");
  return enabled ? `${[podfileSodiumBegin, "ENV['SODIUM_ENABLED'] = '1'", podfileSodiumEnd].join("\n")}\n${stripped}` : stripped;
}

/**
 * `gradle.properties`: `sodiumEnabled=true`, which the Gradle project of react-native-quick-crypto reads (`hasProperty('sodiumEnabled')`: it passes `-DSODIUM_ENABLED` to CMake and adds
 * `io.github.ronickg:sodium`). Without the option the property is removed, so the setting is the plugin's alone and one directory can be prebuilt with and without it.
 */
export function applyGradleSodium(properties: AndroidConfig.Properties.PropertiesItem[], enabled: boolean): AndroidConfig.Properties.PropertiesItem[] {
  const others = properties.filter((item) => !(item.type === "property" && item.key === "sodiumEnabled"));
  return enabled ? [...others, { type: "property", key: "sodiumEnabled", value: "true" }] : others;
}

/** Kotlin source for the package that replaces `MainReactPackage` in headless builds. */
export function headlessPackageSource(applicationId: string): string {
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

/** Kotlin source of the wrapper that makes a package's view managers on demand (`androidOnDemandViewManagers`). */
export function onDemandPackageSource(applicationId: string): string {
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

/**
 * Expo's prebuild applies a built-in plugin for every installed package it thinks is autolinked (expo-local-authentication's biometric
 * permissions, expo-notifications', …), and it asks the autolinker with `package.json`'s options only, so
 * it never sees the excludes this plugin passes on the command line: a package left out of the build would still add its manifest
 * permissions and Info.plist texts. Every Expo plugin runs once per config (`createRunOncePlugin`, keyed by package name), so the
 * excluded packages are entered in the config's plugin history here, before the prebuild applies its own, and those plugins
 * do nothing.
 */
export function leaveOutOfAutoPlugins<Config extends { _internal?: Record<string, unknown> }>(config: Config, names: readonly string[]): Config {
  if (names.length === 0) return config;
  config._internal ??= {};
  const internal = config._internal;
  internal.pluginHistory ??= {};
  const history = internal.pluginHistory as Record<string, { name: string; version: string }>;
  for (const name of names) history[name] ??= { name, version: "left out of autolinking" };
  return config;
}

/** Validates BCP-47 locale tags for `locales` and removes duplicates while preserving order. */
export function validateLocales(locales: unknown): string[] {
  if (!Array.isArray(locales)) throw new Error(`Svelte native: locales must be an array of BCP-47 locale tags, not ${JSON.stringify(locales)}`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of locales) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`Svelte native: invalid locale ${JSON.stringify(entry)} (expected a BCP-47 tag like "en" or "ar")`);
    }
    try {
      // Throws RangeError for malformed BCP-47 tags.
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

/** Android 13+ per-app language config XML (`res/xml/locales_config.xml`). */
export function localesConfigXml(locales: readonly string[]): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<locale-config xmlns:android="http://schemas.android.com/apk/res/android">',
    ...locales.map((locale) => `  <locale android:name="${locale}"/>`),
    "</locale-config>",
    "",
  ].join("\n");
}

import { ANDROID_ADAPTIVE_CONFIG_CHANGES } from "./android-adaptive.ts";
export { ANDROID_ADAPTIVE_CONFIG_CHANGES };

/**
 * Ensures Android `MainActivity` carries the non-restarting adaptive `configChanges` flags (and is not forced
 * non-resizable on API 37+ large screens/foldables) unless the app explicitly opts out.
 */
export function applyAndroidAdaptiveConfig(
  manifest: AndroidConfig.Manifest.AndroidManifest,
  enabled = true,
): void {
  if (!enabled) return;
  const application = manifest.manifest.application?.[0] as (Record<string, unknown> & { $: Record<string, string>; activity?: { $: Record<string, string> }[] }) | undefined;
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

/**
 * Enables Android RTL support (`android:supportsRtl="true"`) unless explicitly opted out, and wires Android's
 * per-app locale config (`android:localeConfig`) and live `locale|layoutDirection` configChanges when `locales` are declared.
 */
export function applyAndroidDirectionConfig(
  manifest: AndroidConfig.Manifest.AndroidManifest,
  locales: readonly string[] = [],
): void {
  const application = manifest.manifest.application?.[0] as (Record<string, unknown> & { $: Record<string, string>; activity?: { $: Record<string, string> }[] }) | undefined;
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

/**
 * Configures iOS `Info.plist` for live layout direction (`CFBundleAllowMixedLocalizations`) and optional declared `locales` (`CFBundleLocalizations`).
 */
export function applyIosDirectionConfig(
  infoPlist: Record<string, unknown>,
  locales: readonly string[] = [],
): void {
  if (infoPlist.CFBundleAllowMixedLocalizations === undefined) infoPlist.CFBundleAllowMixedLocalizations = true;
  if (locales.length > 0) infoPlist.CFBundleLocalizations = [...locales];
}

const withExpoSvelte: ConfigPlugin<ExpoSvelteOptions | undefined> = (config, options) => {
  if (options?.sodiumEnabled !== undefined && typeof options.sodiumEnabled !== "boolean") throw new Error(`Svelte native: sodiumEnabled must be true or false, not ${JSON.stringify(options.sodiumEnabled)}`);
  if (options?.androidAdaptiveConfigChanges !== undefined && typeof options.androidAdaptiveConfigChanges !== "boolean") throw new Error(`Svelte native: androidAdaptiveConfigChanges must be true or false, not ${JSON.stringify(options.androidAdaptiveConfigChanges)}`);
  const sodium = options?.sodiumEnabled === true;
  const adaptiveConfigChanges = options?.androidAdaptiveConfigChanges !== false;
  const locales = options?.locales !== undefined ? validateLocales(options.locales) : [];
  const projectRoot = (config as { _internal?: { projectRoot?: string } })._internal?.projectRoot;
  const handleSystemUiNatively = projectRoot !== undefined && !hasSystemUi(projectRoot);
  const exclusions = handleSystemUiNatively
    ? [...(options?.autolinkingExclude ?? []), "expo-system-ui"]
    : (options?.autolinkingExclude ?? []);
  config = leaveOutOfAutoPlugins(config, exclusions);
  config = withCapabilities(config, options?.capabilities, { excluded: options?.autolinkingExclude });
  if (options?.remote) config = withRemoteHost(config, options.remote);
  for (const platform of ["android", "ios"] as const) {
    config = withDangerousMod(config, [platform, async (config) => {
      await syncNative(config.modRequest.projectRoot, { variant: options?.variant });
      return config;
    }]);
  }
  config = withDangerousMod(config, ["android", async (config) => {
    const applicationId = config.android?.package;
    if (!applicationId) throw new Error("Svelte native needs android.package in the Expo config");
    const directory = join(config.modRequest.platformProjectRoot, "app/src/main/java", ...applicationId.split("."));
    const file = join(directory, `${headlessPackageName}.kt`);
    await mkdir(directory, { recursive: true });
    await writeFile(file, headlessPackageSource(applicationId));
    if (options?.androidOnDemandViewManagers && Object.keys(options.androidOnDemandViewManagers).length > 0) {
      await writeFile(join(directory, `${onDemandPackageName}.kt`), onDemandPackageSource(applicationId));
    }
    return config;
  }]);
  config = withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const application = manifest.application?.[0] as (Record<string, unknown> & { provider?: Record<string, unknown>[] }) | undefined;
    if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
    const emoji = "androidx.emoji2.text.EmojiCompatInitializer";
    const providers = (application.provider ?? []) as { $: Record<string, string>; "meta-data"?: { $: Record<string, string> }[] }[];
    const startup = providers.find((provider) => provider.$["android:name"] === "androidx.startup.InitializationProvider");
    // The merger drops the entry the library manifest declares; the provider itself stays for ProfileInstaller and ProcessLifecycle.
    manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
    const entry = { $: { "android:name": emoji, "tools:node": "remove" } };
    if (startup) startup["meta-data"] = [...(startup["meta-data"] ?? []).filter((item) => item.$["android:name"] !== emoji), entry];
    else providers.push({ $: { "android:name": "androidx.startup.InitializationProvider", "android:authorities": `${config.android?.package}.androidx-startup`, "android:exported": "false", "tools:node": "merge" }, "meta-data": [entry] });
    application.provider = providers;
    applyAndroidAdaptiveConfig(config.modResults, adaptiveConfigChanges);
    applyAndroidDirectionConfig(config.modResults, locales);
    applyUserInterfaceStyle(application as AndroidConfig.Manifest.ManifestApplication, hasSystemUi(config.modRequest.projectRoot) ? null : userInterfaceStyleOf(config));
    return config;
  });
  config = withInfoPlist(config, (config) => {
    const infoPlist = config.modResults as Record<string, unknown>;
    applyIosDirectionConfig(infoPlist, locales);
    if (handleSystemUiNatively && infoPlist.UIUserInterfaceStyle === undefined) {
      const iosStyle = config.ios?.userInterfaceStyle ?? config.userInterfaceStyle;
      if (iosStyle === "light") infoPlist.UIUserInterfaceStyle = "Light";
      else if (iosStyle === "dark") infoPlist.UIUserInterfaceStyle = "Dark";
      else if (iosStyle === "automatic") infoPlist.UIUserInterfaceStyle = "Automatic";
    }
    return config;
  });
  if (handleSystemUiNatively) {
    const androidBg = config.android?.backgroundColor ?? config.backgroundColor ?? null;
    if (androidBg) {
      config = withAndroidColors(config, (cfg) => {
        cfg.modResults = ExpoAndroidConfig.Colors.assignColorValue(cfg.modResults, {
          value: androidBg,
          name: "activityBackground",
        });
        return cfg;
      });
      config = withAndroidStyles(config, (cfg) => {
        cfg.modResults = ExpoAndroidConfig.Styles.assignStylesValue(cfg.modResults, {
          add: true,
          parent: ExpoAndroidConfig.Styles.getAppThemeGroup(),
          name: "android:windowBackground",
          value: "@color/activityBackground",
        });
        return cfg;
      });
    }
  }
  if (locales.length > 0) {
    config = withDangerousMod(config, ["android", async (config) => {
      const xmlDir = join(config.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      await mkdir(xmlDir, { recursive: true });
      await writeFile(join(xmlDir, "locales_config.xml"), localesConfigXml(locales));
      return config;
    }]);
  }
  config = withSettingsGradle(config, (config) => {
    config.modResults.contents = applyHeadlessSettings(config.modResults.contents, options?.autolinkingExclude);
    return config;
  });
  config = withPodfile(config, (config) => {
    config.modResults.contents = applyPodfileSodium(applyHeadlessPodfile(config.modResults.contents, options?.autolinkingExclude), sodium);
    return config;
  });
  config = withGradleProperties(config, (config) => {
    config.modResults = applyGradleSodium(config.modResults, sodium);
    return config;
  });
  if (options?.androidProfileable) {
    config = withAndroidManifest(config, (config) => {
      const application = config.modResults.manifest.application?.[0] as (Record<string, unknown> & { profileable?: { $: Record<string, string> }[] }) | undefined;
      if (!application) throw new Error("Svelte native could not find <application> in AndroidManifest.xml");
      application.profileable = [{ $: { "android:shell": "true" } }];
      return config;
    });
  }
  // A baseline profile for the engine and the updates module. With it in the APK, the install-time compile of a Play
  // install (or the background dexopt after androidx.profileinstaller's first-run copy on a sideload) covers the mounting
  // path, which otherwise runs in the interpreter until the JIT catches up: a 127-view push cost 20 ms interpreted
  // against 11 ms compiled on a Galaxy A16 (26 Oct 2026).
  config = withDangerousMod(config, ["android", async (config) => {
    const dir = join(config.modRequest.platformProjectRoot, "app", "src", "main");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "baseline-prof.txt"), baselineProfile());
    return config;
  }]);
  config = withMainActivity(config, (config) => {
    if (config.modResults.language !== "kt") throw new Error("Svelte native requires Expo's Kotlin MainActivity");
    config.modResults.contents = applyMainActivity(config.modResults.contents);
    return config;
  });
  config = withAppDelegate(config, (config) => {
    if (config.modResults.language !== "swift") throw new Error("Svelte native requires Expo's Swift AppDelegate");
    config.modResults.contents = applyAppDelegate(config.modResults.contents);
    return config;
  });
  config = withDangerousMod(config, ["ios", async (config) => {
    // Expo SDK 58's template has a `SceneDelegate.swift` beside `AppDelegate.swift` (one folder below ios/, named for the project); an older template has none.
    const root = config.modRequest.platformProjectRoot;
    const folders = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    for (const folder of folders) {
      const file = join(root, folder, "SceneDelegate.swift");
      const contents = await readFile(file, "utf8").catch(() => undefined);
      if (contents !== undefined) await writeFile(file, applySceneDelegate(contents));
    }
    return config;
  }]);
  config = withMainApplication(config, (config) => {
    if (config.modResults.language !== "kt") throw new Error("Svelte native requires Expo's Kotlin MainApplication");
    config.modResults.contents = applyHeadlessApplication(applyFeatureFlags(config.modResults.contents, androidFeatureFlagsFor(options)), options?.androidOnDemandViewManagers);
    return config;
  });
  config = withDangerousMod(config, ["ios", async (config) => {
    const xcodeEnvPath = join(config.modRequest.platformProjectRoot, ".xcode.env.local");
    const existing = await readFile(xcodeEnvPath, "utf8").catch(() => undefined);
    const updated = applyXcodeViteEnv(existing ?? "", true);
    if (updated !== (existing ?? "")) {
      await writeFile(xcodeEnvPath, updated);
    }
    return config;
  }]);
  return withAppBuildGradle(config, (config) => {
    if (config.modResults.language !== "groovy") throw new Error("Svelte native requires Expo's Groovy Android template");
    config.modResults.contents = applyGradleCmakeFlags(applyGradleViteBundler(config.modResults.contents, true));
    if (!config.modResults.contents.includes(bundleMarker)) {
      // React Native's Gradle input list omits Svelte files and workspace packages.
      config.modResults.contents += `\n${bundleMarker}\ntasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {\n    outputs.upToDateWhen { false }\n}\n`;
    }
    return config;
  });
};

/** Finds the closing `}` matching the `{` at `openIndex` in Groovy/JS source, skipping strings and comments. */
function findMatchingBrace(text: string, openIndex: number): number {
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

/**
 * Idempotently configures Android Gradle `react { ... }` to bundle with `expo-svelte bundle` (Vite 8 / Rolldown)
 * or removes the block for Metro. Placed at the end of `react { ... }` so it overrides Expo's default
 * `cliFile` (`@expo/cli`) and `bundleCommand = "export:embed"`, and resolves via `expo-svelte/package.json`
 * so Node `exports` maps never reject the CLI path.
 */
export function applyGradleViteBundler(contents: string, enableVite: boolean): string {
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
    gradleViteEnd,
  ].join("\n");
  if (closeBrace < 0) {
    const at = anchor.index + anchor[0].length;
    return `${stripped.slice(0, at)}\n${block}${stripped.slice(at)}`;
  }
  const beforeClose = stripped.slice(0, closeBrace);
  const sep = beforeClose.endsWith("\n") ? "" : "\n";
  return `${beforeClose}${sep}${block}\n${stripped.slice(closeBrace)}`;
}

const minXcodeNodeMajor = 22;

function parseNodeMajor(version: string | undefined): number | null {
  const match = /^v?(\d+)\./.exec((version ?? "").trim());
  return match ? Number(match[1]) : null;
}

function isNodeExecutableName(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  return base === "node" || base === "node.exe";
}

function escapeShellDoubleQuoted(value: string): string {
  return value.replace(/[\\"$`]/g, "\\$&");
}

export type XcodeNodeProbe = {
  execPath?: string;
  nodeVersion?: string;
  pathEnv?: string;
  exists?: (candidate: string) => boolean;
  probeVersion?: (candidate: string) => number | null;
  fallbackPaths?: readonly string[];
};

/**
 * Resolves the active Node >= 22 binary to pin in `ios/.xcode.env.local` so Xcode script phases
 * (`EXConstants`'s `bash -l`, `react-native-xcode.sh`) never pick an older `/usr/local/bin/node`
 * ahead of Homebrew/NVM Node in login-shell `PATH`.
 */
export function resolveXcodeNodeBinary(probe: XcodeNodeProbe = {}): string {
  const execPath = probe.execPath ?? process.execPath;
  const nodeVersion = probe.nodeVersion ?? process.versions.node;
  const execMajor = parseNodeMajor(nodeVersion);
  if (execPath && isNodeExecutableName(execPath) && execMajor !== null && execMajor >= minXcodeNodeMajor) {
    return execPath;
  }
  const exists = probe.exists ?? existsSync;
  const probeVersion = probe.probeVersion ?? ((candidate: string): number | null => {
    try {
      const res = spawnSync(candidate, ["-v"], { encoding: "utf8", timeout: 3000 });
      return res.status === 0 ? parseNodeMajor(res.stdout) : null;
    } catch {
      return null;
    }
  });
  const pathDirs: string[] = (probe.pathEnv ?? process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const fallbacks = probe.fallbackPaths ?? ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
  const candidates = [...new Set([...pathDirs.map((dir: string) => join(dir, "node")), ...fallbacks])];
  let firstExisting: string | null = null;
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    firstExisting ??= candidate;
    const major = probeVersion(candidate);
    if (major !== null && major >= minXcodeNodeMajor) return candidate;
  }
  return firstExisting ?? (execPath || "node");
}

/**
 * Idempotently configures `ios/.xcode.env.local` so Xcode's `EXConstants` and `react-native-xcode.sh` phases
 * pin `NODE_BINARY` (and prepend its bin directory to `PATH`) and invoke `expo-svelte bundle` (Vite 8 / Rolldown).
 */
export function applyXcodeViteEnv(contents: string, enableVite: boolean, nodeBinary?: string): string {
  const stripped = contents.replace(new RegExp(`${escapeRegExp(xcodeViteBegin)}[\\s\\S]*?${escapeRegExp(xcodeViteEnd)}\\n?`), "");
  if (!enableVite) return stripped;
  const resolvedNode = nodeBinary?.trim() || resolveXcodeNodeBinary();
  const quotedNode = escapeShellDoubleQuoted(resolvedNode);
  const nodeBinDir = dirname(resolvedNode);
  const lines = [
    xcodeViteBegin,
    `export NODE_BINARY="${quotedNode}"`,
  ];
  if (nodeBinDir && nodeBinDir !== ".") {
    lines.push(`export PATH="${escapeShellDoubleQuoted(nodeBinDir)}:$PATH"`);
  }
  lines.push(
    `export CLI_PATH="$("$NODE_BINARY" --print "require('path').join(require('path').dirname(require.resolve('${libraryPackage}/package.json')), 'dist/node/cli.js')")"`,
    `export BUNDLE_COMMAND="bundle"`,
    xcodeViteEnd,
    "",
  );
  const block = lines.join("\n");
  const prefix = stripped.length > 0 && !stripped.endsWith("\n") ? `${stripped}\n` : stripped;
  return `${prefix}${block}`;
}

/**
 * Idempotently adds `-Wno-deprecated-declarations` to Android CMake `cppFlags` so pre-generated C++ TurboModule specs
 * (such as `react-native-quick-base64@3.0.3` calling deprecated `invokeJavaMethod` overloads) compile cleanly under
 * React Native 0.89's `-Wall -Werror`.
 */
export function applyGradleCmakeFlags(contents: string): string {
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
    end,
  ].join("\n");
  const beforeClose = stripped.slice(0, closeBrace);
  const sep = beforeClose.endsWith("\n") ? "" : "\n";
  return `${beforeClose}${sep}${block}\n${stripped.slice(closeBrace)}`;
}

export default withExpoSvelte;

/** Baseline profile rules (the Android Gradle plugin's text format): every method of the engine and the updates module, hot + startup + post-startup. */
export function baselineProfile(): string {
  return [
    "HSPLexpo/modules/svelteengine/**->**(**)**",
    "HSPLexpo/modules/svelteupdates/**->**(**)**",
    "Lexpo/modules/svelteengine/**;",
    "Lexpo/modules/svelteupdates/**;",
    "",
  ].join("\n");
}

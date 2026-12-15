// The packages only the smoke app links. `smoke-modules.json` lists every module the smoke test calls; those the product has too
// (`shared`: secure store, localization, constants, asset, system UI, splash screen, and the four the library carries itself, react-native-quick-crypto, react-native-quick-base64,
// react-native-mmkv and react-native-nitro-modules, which are in no package.json; every app links and bundles them, the smoke test still checks them) and pure JavaScript ones
// (`link: "js"`) stay.
// Read by app.config.ts (autolinking excludes and config plugins) and react-native.config.js (React Native community autolinking).
const { modules } = require("./smoke-modules.json");

const smokeOnlyPackages = [...new Set(modules.filter((entry) => !entry.shared && entry.link !== "js").flatMap((entry) => entry.packages))];

/**
 * The packages the product and the QA app's JavaScript bundles must not carry: the ones above, and the JavaScript-only ones (Statsig:
 * no native code to leave out of autolinking, but 87 modules of its own and the whole `react-native` index its imports reach).
 * Metro resolves them to a stub (metro.config.cjs).
 */
const smokeOnlyBundlePackages = [...new Set(modules.filter((entry) => !entry.shared).flatMap((entry) => entry.packages))];

/**
 * The patched engine packages the library carries itself (`packages/expo-svelte/vendor/`, VENDORING.md): gesture handler, Worklets and Reanimated.
 * The six unpatched core native dependencies (`react-native-mmkv`, `react-native-nitro-modules`, `react-native-svg`, `react-native-quick-crypto`, `react-native-quick-base64`, `hermes-intl`)
 * are direct dependencies of `expo-svelte` and autolink transitively on Android and iOS.
 */
const libraryVendoredPackages = ["react-native-gesture-handler", "react-native-worklets", "react-native-reanimated"];
const libraryDependencyPackages = ["react-native-mmkv", "react-native-nitro-modules", "react-native-svg", "react-native-quick-crypto", "react-native-quick-base64"];

module.exports = { modules, smokeOnlyPackages, smokeOnlyBundlePackages, libraryVendoredPackages, libraryDependencyPackages };

import type { ExpoConfig } from "expo/config";

// The SvelteKit server the Remote functions screen calls: the library reads it at run time from `extra.expoSvelte.remote`, which the plugin's
// `remote` option writes. A build with none still runs; the screen then says there is no host. An `http:` origin is for a development server.
const remoteOrigin = process.env.EXPO_SVELTE_REMOTE_ORIGIN;

export default {
  name: "Expo Svelte",
  slug: "expo-svelte-example",
  scheme: "expo-svelte",
  version: "1.0.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  icon: "./assets/images/icon.png",
  ios: {
    bundleIdentifier: "dev.alfayez.exposvelte.example",
    supportsTablet: false,
    config: { usesNonExemptEncryption: false },
  },
  android: {
    package: "dev.alfayez.exposvelte.example",
    predictiveBackGestureEnabled: true,
    adaptiveIcon: {
      backgroundColor: "#e5372b",
      foregroundImage: "./assets/images/adaptive-foreground.png",
    },
  },
  plugins: [
    // The library's Expo plugin: autolinks its native modules and wires the Android and iOS hosts. The location capability is `navigator.geolocation`, which the Web APIs
    // screen's device checks use: the library's own native code does the work, so nothing is installed for it; the text is what iOS shows when it asks.
    ["expo-svelte", {
      ...(remoteOrigin ? { remote: { origin: remoteOrigin } } : {}),
      capabilities: { location: "Expo Svelte reads your location for the Web APIs screen's geolocation check." },
    }],
    // Embeds the font files in the app, so `fontFamily: "JetBrainsMono-Regular"` works without loading code (the text screen).
    ["expo-font", { fonts: ["./assets/fonts/JetBrainsMono-Regular.ttf"] }],
    // The Any Expo view screen shows expo-camera's preview and takes a picture: the camera permission and its prompt text. It records no video, so no microphone.
    ["expo-camera", { cameraPermission: "Expo Svelte shows the camera preview on the Any Expo view screen.", microphonePermission: false, recordAudioAndroid: false }],
  ],
} satisfies ExpoConfig;

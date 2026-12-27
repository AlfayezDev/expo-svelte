---
title: Release builds
---

A _release build_ has your JavaScript bundled inside it, compiled to bytecode, so it runs without the dev server. It's what you give to testers and publish to the stores.

## Before you publish

- **Identifiers.** `expo-svelte init` sets the app identifier to `dev.example.<name>` as a placeholder. Set your own `android.package` and `ios.bundleIdentifier` in `app.json`; they can't change once the app is in a store.
- **Name, icon, and version.** `name`, `icon`, `version`, and the splash screen are in `app.json` too. See Expo's [app config reference](https://docs.expo.dev/versions/latest/config/app/).
- **Prebuild.** Run prebuild after changing any of those fields ([When to run expo prebuild](development-builds#when-to-run-expo-prebuild)).

## Android

Build and install a release build on the connected device in one step:

```sh
pnpm android --variant release
```

To share an APK file, build the generated project with Gradle:

```sh
pnpm exec expo prebuild --platform android
cd android
./gradlew :app:assembleRelease
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. Install it with `adb install -r app-release.apk`. For Google Play, build an app bundle with `./gradlew :app:bundleRelease` and sign it with your upload key; Android's guide to [signing your app](https://developer.android.com/studio/publish/app-signing) explains the keys.

## iOS

On a Mac:

```sh
pnpm ios --configuration Release
```

To publish, open `ios/<YourApp>.xcworkspace` in Xcode, choose your team under **Signing & Capabilities**, and use **Product › Archive**.

## Over-the-air updates

A release build can download new JavaScript without a new store release, from Expo's update service (`expo-svelte export` and `eas update --skip-bundler`). Expo Svelte ships its own updates client for this. See [Updates](updates).

> **info** Remote builds on EAS Build work via custom build YAML invoking `expo-svelte bundle` directly (bypassing Metro `EAGER_BUNDLE`, verified on iOS and Android). For standard builds without custom YAML, build locally with Gradle or Xcode.

---
title: Troubleshooting
---

Most problems in the first hour are one of a few. Start with the doctor: it finds many of them for you.

## Run the doctor

```sh
pnpm exec expo-svelte doctor
```

`doctor` reads your project and prints one line per check, with the fix under each failure. It changes nothing. Use `pnpm exec`: a plain `pnpm doctor` is pnpm's own command. The failures you are most likely to see:

| It says | Do this |
| --- | --- |
| `node 25.0.0 does not satisfy ^22.17.0 \|\| ^24.3.0 \|\| >=26.0.0` | Switch to Node 24 LTS (24.3 or newer), Node 22.17 or newer, or Node 26 or newer. See [below](#pnpm-stops-during-install) for why not Node 25. |
| `svelte … has no custom renderers: it has no ./renderer export` | Your Svelte is older than 5.59.0. Run `pnpm exec expo-svelte init`, which installs the Svelte Expo Svelte needs. |
| `react 19.2.6 does not satisfy 19.3.1`, or another version | Install the exact version it names. |
| `vite.config.ts does not mention expoSvelte` | Add `expoSvelte()` from `expo-svelte/vite` to your Vite plugins ([Configuration](configuration#viteconfigts)). |

## pnpm stops during install

### ERR_PNPM_UNSUPPORTED_ENGINE

```
Unsupported engine for @react-native/babel-plugin-codegen@0.89.0: wanted: {"node":"^22.13.0 || ^24.3.0 || >= 26.0.0"} (current: {"node":"25.0.0"})
```

You are on Node 25. React Native 0.89 and the tools it installs exclude Node 25 (`^22.13.0 || ^24.3.0 || >=26.0.0`), and the project created by `sv` tells pnpm to stop on that. It happens at the first `pnpm add`, before `expo-svelte init` can run, so `init` can't prevent it. Switch to Node 24 LTS (24.3 or newer; `mise use node@24`, `nvm install 24`, or the installer from nodejs.org), Node 22.17 or newer, or Node 26 or newer, and run `pnpm add` again.

On Node 22 before 22.17, the package named is `@sveltejs/kit`. The fix is the same.

### ERR_PNPM_UNUSED_PATCH

A patch is declared in `pnpm-workspace.yaml` for a package that isn't installed or is installed at another version. Expo Svelte no longer needs any consumer pnpm patches, so remove any obsolete `expo-svelte` entries (`@sveltejs/kit`, `expo-modules-core`) from `patchedDependencies` in `pnpm-workspace.yaml` and run `pnpm install`.

### ERR_PNPM_IGNORED_BUILDS

esbuild's install script isn't allowed. Add this to `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  esbuild: true
```

### no such option /…/expo-svelte@…_patch_hash (CXX1429)

The Android build stops in the `:app:` C++ build of `react-native-mmkv` or `react-native-reanimated` with `Error: no such option` and a path containing `=`. Android's prefab tool treats an `=` in a package path as a CLI option, which happens when a patched dependency in `node_modules/.pnpm` keeps `patch_hash=<hash>` in its folder name. Setting `virtualStoreDirMaxLength: 60` in `pnpm-workspace.yaml` (which `expo-svelte init` does automatically) makes pnpm hash long folder names before any `=`. Run `pnpm install` again (`pnpm install --config.confirmModulesPurge=false` in non-interactive shells) and `pnpm exec expo prebuild`. `pnpm exec expo-svelte doctor` fails on such a folder, and flags an `=` elsewhere in the project's own path (such as `/ci/job=7/app`).

### A frozen lockfile in CI

Updating dependencies or `pnpm-workspace.yaml` changes the lockfile, and with `CI=1` pnpm refuses an install that would modify it. Run `pnpm install --no-frozen-lockfile` once and commit `pnpm-lock.yaml`.

### Peer dependency warnings

`pnpm add expo-svelte@next` may print unmet peer warnings before `expo-svelte init` pins the exact versions (`svelte@5.61.0`, `react@19.3.1`, `react-native@0.89.0`, `expo@59.0.1`). Run `pnpm exec expo-svelte init` to install them and verify with `pnpm exec expo-svelte doctor`.

## init leaves something for you

`init` stops without writing anything when the project has no `package.json` (run it in your project's directory) or uses npm, Yarn or Bun (move it to pnpm).

It leaves a file alone, prints the change for you to make, and exits with status 1 when:

- `vite.config.ts` doesn't look like the one `sv` writes. Make the change it prints: [Configuration](configuration#viteconfigts) shows the result.
- The app is configured in `app.config.ts`, or `pnpm-workspace.yaml` uses the inline style (`allowBuilds: { esbuild: true }`).

A warning about `"main"` or a script means `init` kept what you had. `--force` replaces `"main"`.

## Unable to load script

The red screen says _Unable to load script_ (React Native's default text still mentions Metro). A debug build loads its JavaScript from Expo Svelte's Vite 8 dev server, and the app can't reach it:

- Check that the dev server is running: `pnpm android` or `pnpm native` is still going in a terminal.
- A phone on USB needs the port forwarded: `adb reverse tcp:8081 tcp:8081`.
- An Android emulator on your computer reaches the dev server by itself. One on another machine, reached over an `adb` tunnel, also needs the app's debug server set to `localhost:8081`: shake the device (or press <kbd>Ctrl</kbd>+<kbd>M</kbd>), open **Settings**, and set **Debug server host & port for device**.

A release build doesn't use the dev server. If you see this on one, it was built without its bundle: build it again ([Release builds](release-builds)).

## expo prebuild asks about uncommitted changes

`expo prebuild` deletes `android/` and `ios/` and writes them again, so when git has uncommitted changes it asks _Continue with uncommitted changes?_ first. Answer yes, or commit first. It only touches the generated folders, never your own files.

## Expo asks to install @types/react

_It looks like you're trying to use TypeScript but don't have the required dependencies installed._ This is Expo's TypeScript setup, which is for React apps. Expo Svelte's commands (`pnpm android`, `pnpm ios`, `pnpm native`) turn it off, so the question only comes up when you run Expo yourself (`pnpm exec expo start`) or with Expo Svelte 0.4.0-rc.9 or older. Answering no stops the command. Either answer yes, which adds `@types/react` to your dev dependencies, or skip the question with `EXPO_NO_TYPESCRIPT_SETUP=1`.

## The Android build fails

Gradle needs a JDK 17 and the Android SDK packages the project asks for: platform 36, build-tools 36.0.0, NDK 27.1.12297006 and CMake 3.22.1. Install them from Android Studio's SDK Manager, set `ANDROID_HOME` to the SDK, and set `JAVA_HOME` to a JDK 17 if your default Java is another version. The first build downloads a lot.

## Push notifications

[Push notifications](push-notifications) are on when `capabilities.push` is set ([the config](push-notifications#the-config)). `expo prebuild` stops with one of these when the setup is half made, or when the config holds something it shouldn't:

| It says | Do this |
| --- | --- |
| `capabilities.push is on, and expo-notifications is installed: an app has one push library` | Uninstall `expo-notifications` (or `@react-native-firebase/messaging`, which gets the same message), or turn `capabilities.push` off and use that library for push ([Push notifications](push-notifications) sets up each). Android delivers a message to one `FirebaseMessagingService` and iOS has one notification center delegate, so two libraries take messages from each other. |
| `capabilities.push.android.googleServicesFile ("./google-services.json") has no client for the app's package "dev.example.myapp"` | Add an Android app with that package to the Firebase project and download `google-services.json` again, or fix `android.package`. |
| `capabilities.push.android.googleServicesFile ("./google-services.json") does not exist` | Download `google-services.json` from the Firebase console (Project settings, your Android app) and save it at that path, or point the option at it. |
| `… is a service account key: a key that can send to every user must never be in the app or its build` | A server secret is in the config or in the Google services file. The message names where. It can also say a PEM private key, a private key, or the path of a `.p8` file. Move it to the server's environment (`FCM_SERVICE_ACCOUNT`, `APNS_KEY`) and give the app identifiers only. |
| `The app config sets ios.entitlements["aps-environment"] ("development") and capabilities.push.ios.mode is "production": keep one` | Remove the entitlement from `ios.entitlements`: `capabilities.push.ios.mode` writes it. `The app config sets android.googleServicesFile … keep one` is the same for the Google services file. |
| `capabilities.push names no platform` | Give `android`, `ios` or both. |
| `capabilities.push.android needs googleServicesFile` | Give the path of `google-services.json`, or leave `android` out for an app with no push on Android. |
| `capabilities.push.android needs android.package in the Expo config` | Set `android.package`: the Google services file is checked against it. |
| `capabilities.push.ios.mode must be "development" or "production"` | It is the `aps-environment` entitlement: `"development"` for a build signed for development, `"production"` for TestFlight and the App Store. |
| `Svelte native could not find the imports, let factory = ExpoReactNativeFactory(…) and return super.application(…) in application(_:didFinishLaunchingWithOptions:) of AppDelegate.swift` | The `AppDelegate.swift` is not the one Expo SDK 59's template writes, which the push patch needs ([Push notifications](push-notifications#on-ios)). Prebuild again with `--clean`, or restore the template's file. |

A build that runs and logs `[Svelte push] push is not part of this app's build` doesn't have the native package: `push.permission` reads `"denied"` and `push.subscribe` resolves with `null`. Install the package, turn `capabilities.push` on, and make a new native build. An over-the-air update can't add it.

## Still stuck?

[Open an issue](https://github.com/AlfayezDev/expo-svelte/issues/new?template=bug.yml). The form asks for what makes it quick to fix: the output of `pnpm exec expo-svelte doctor`, the library version, your device and the log. On Android, `adb logcat -d` right after the problem has the log.

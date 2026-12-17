# Expo Svelte

Svelte 5 components that run as native Android and iOS apps on React Native's Fabric, with no WebView and no React reconciler by default (React is opt-in via `expo-svelte/react`). The library compiles Svelte, at a pinned version with custom renderers, runs it in Hermes and drives Fabric's shadow tree and Yoga directly. The build and release pipeline stays Expo.

## Try it (early preview)

Expo Svelte is a way to write Android and iOS apps as Svelte 5 components that run natively: no WebView, no React unless you opt in via `expo-svelte/react`, and Expo's build pipeline underneath. It is an early preview for a few friends, so expect rough edges, and please report them.

**You need**

- Node 24 LTS (24.3 or newer), Node 22.17 or newer, or Node 26 or newer, and pnpm 12.3.4 or newer. **Not Node 25.** A fresh install takes React Native tools that exclude it, and `pnpm add` stops with `ERR_PNPM_UNSUPPORTED_ENGINE` ([troubleshooting](docs/60-appendix/20-troubleshooting.md#pnpm-stops-during-install)). `expo-svelte doctor` checks both once the library is installed.
- To run on Android: Android Studio's SDK (platform 36, NDK 27.1.12297006, CMake 3.22.1), a JDK 17, and a phone with USB debugging or an emulator. To run on iOS: a Mac with Xcode, and a simulator or an iPhone.
- It builds your own native app (a debug build served by Expo Svelte's Vite 8 native dev server), not Expo Go: Expo Go cannot load the library's native modules.

**Quick start**

```sh
npx sv create my-app
cd my-app
pnpm add expo-svelte@next
pnpm exec expo-svelte init
pnpm android        # or: pnpm ios
```

`npx sv create` makes a SvelteKit project (minimal, TypeScript, pnpm). `pnpm add` installs the library from npm (`next` is the newest release candidate). `expo-svelte init` then turns the project into an Expo Svelte one: the dependencies, the Expo plugin, the Vite 8 plugin and a first native screen (zero pnpm patches required), followed by `pnpm install` and the doctor. Run it with `--dry-run` first to see the plan, and again whenever you like: it changes nothing a second time. The first `pnpm android` / `pnpm ios` builds the native app, which can take ten minutes or more the first time. The web app is still there: `pnpm dev`.

**The guide** is in [docs/](docs/10-getting-started/10-introduction.md), and published at <https://expo-svelte.alfayez.dev>. It has the shape of SvelteKit's: getting started (what it is, creating a project, project structure, coming from the web), core concepts (routing, styling, loading data, state), a page for every component, native features (native libraries and views, [React components](docs/40-native-features/25-react-components.md) such as Skia and WebGPU, SVG, animation, gestures, platform APIs including live RTL/LTR direction, Web APIs including IndexedDB, updates), building and releasing, troubleshooting, and a reference for the command line, the configuration and every module. `apps/docs` is the site; [its README](apps/docs/README.md) says how to add a page.

**The example app** is `apps/example`, one short screen per feature (its [README](apps/example/README.md) lists them). From a checkout: `pnpm install --frozen-lockfile`, then `pnpm --dir apps/example android` or `ios`. Self-hosted package tarballs are published at <https://expo-svelte.alfayez.dev/releases/> (`latest.json` and `SHA256SUMS`).

**Not working yet**

- No Fast Refresh: a save remounts the app's root, and component state is lost.
- Tried on one Android phone (a Samsung A16) and an Android emulator, and one iPhone (an SE, 3rd generation); phones only, no tablet or foldable layouts, no tvOS.
- Screen readers (TalkBack, VoiceOver) are covered by automated checks, not yet by a person using them.
- Not supported: browser DOM libraries and the Expo dev client. React Native component and hook libraries (such as `@shopify/react-native-skia` and `react-native-webgpu`) are supported on demand via `expo-svelte/react` (not bundled unless imported).
- EAS Cloud builds work via custom EAS build YAML invoking `expo-svelte bundle` directly (bypassing Metro `EAGER_BUNDLE`, verified on both iOS and Android); push notification delivery is not tested end to end.
- Svelte and SvelteKit are pinned to one version each (Svelte 5.61.0, which has custom renderers; SvelteKit 3.5.2, for the web side of the app); a version is reviewed before the pin moves.
- Expo SDK 59, React Native 0.89, and Vite 8.

**Found a bug?** [Open an issue](https://github.com/AlfayezDev/expo-svelte/issues/new?template=bug.yml); the form asks for what is needed, including the output of `pnpm exec expo-svelte doctor`. If an install fails, start with [troubleshooting](docs/60-appendix/20-troubleshooting.md).

## Layout

| Path | What it is |
| ---- | ---------- |
| `packages/expo-svelte` | The library, `expo-svelte`: renderer, router, Vite 8 native bundler and dev server, Expo config plugin, gestures, view-library wrappers, updates client, remote functions, and its native module in `native/svelte-core` (one Gradle project and one pod: the Android engine, the iOS screens, insets, navigation and capture, the updates store, the blur view, fetch and Blob, the clipboard, location, and push, which stays off, and carries no Firebase, until the config plugin's `capabilities.push` turns it on; location likewise stays off until `capabilities.location` does), linked by the package's one `expo-module.config.json`. Apps install it from npm (`expo-svelte@next`) or as a git dependency ([its README](packages/expo-svelte/README.md), "Install in an app"). Its tests are in `tests/`. Start with [its README](packages/expo-svelte/README.md). |
| `apps/qa` | The QA app (the development lab) and the QA harness (`node qa/native-qa.ts`). It depends on the library through the workspace (`expo-svelte`), as an app outside the repository would, and links its native modules from `node_modules/expo-svelte`. It has the development lab (`src/lib/native/dev`, `src/routes/__dev`), the three QA-only local Expo modules in `modules/` (the touch injector, the iOS QA module, the view bench), and the QA harness in `qa/` (`node qa/native-qa.ts`, see [qa/README.md](apps/qa/qa/README.md)). |
| `apps/example` | The example app (`@expo-svelte/example`, "Expo Svelte"): a readable tour of the library, one short screen per feature, written like an app that installs the library and importing only its public entries. It has no lab, no QA modules and no harness. Run it with `pnpm --dir apps/example android\|ios`; [its README](apps/example/README.md) lists the features and their routes. |
| `patches/` | pnpm patches used only by this repository's workspace (`pnpm-workspace.yaml`). Consumer apps need no pnpm patches; patches to the libraries `expo-svelte` carries live in `packages/expo-svelte/vendor-patches/`. |

## Install and check

Node 25, pnpm 12.3.4 (the `packageManager` field) and Bun 1.3 (the tests run on Bun).

```sh
pnpm install --frozen-lockfile
pnpm lint         # biome, then eslint in the package and the apps
pnpm typecheck    # svelte-check in the package and the apps, tsc for the harness
pnpm test         # the package's tests, then the harness's
```

The Kotlin and C++ host checks (`packages/expo-svelte/tests`, `packages/expo-svelte/native/svelte-core/android/src/test/engine.sh`) need a JDK, `kotlinc` and `g++`, and skip themselves without them (they fail under `CI=1`; `eval "$(bash apps/qa/qa/ci/host-tools.sh)"` installs the pinned `kotlinc` and `org.json` jar). Building the apps and running the device suites also need the Android SDK or Xcode and a device; see the QA README. `scripts/consumer-check.sh all` verifies clean consumer installs and release Android APK builds across tarball, git, and starter flows.

If Node-side code or a public type changes, run `pnpm --dir packages/expo-svelte build` and commit `packages/expo-svelte/dist/`.

## Release

1. Set `"version"` in `packages/expo-svelte/package.json` (e.g. `0.4.0` or `0.4.0-rc.20`).
2. In `packages/expo-svelte/CHANGELOG.md`, move entries under `## Unreleased` to `## <version> - YYYY-MM-DD` and leave `## Unreleased` empty (`scripts/release-notes.sh <version>` prints the notes verbatim).
3. If Node-side code or any public type changed, run `pnpm --dir packages/expo-svelte build` and commit `packages/expo-svelte/dist/`.
4. Commit (`Release <version>`), push `main`, and verify the checks pass.
5. Tag that commit and push the tag:

   ```sh
   git tag -a v0.4.0 -m "expo-svelte 0.4.0"
   git push origin v0.4.0
   ```

To pack or publish manually: `pnpm --dir packages/expo-svelte pack`, then `npm publish expo-svelte-<version>.tgz --tag next --access public` for a pre-release (`--tag latest` for a stable release). Never move a tag that an app may have installed: release the next version instead.

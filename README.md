# Expo Svelte

Svelte 5 components that run as native Android and iOS apps on React Native's Fabric, with no React reconciler and no WebView. The library compiles Svelte, at a pinned version with custom renderers, runs it in Hermes and drives Fabric's shadow tree and Yoga directly. The build and release pipeline stays Expo.

## Try it (early preview)

Expo Svelte is a way to write Android and iOS apps as Svelte 5 components that run natively: no React, no WebView, and Expo's build pipeline underneath. It is an early preview for a few friends, so expect rough edges, and please report them.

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

**The example app** is `apps/example`, one short screen per feature (its [README](apps/example/README.md) lists them). From a checkout: `pnpm install --frozen-lockfile`, then `pnpm --dir apps/example android` or `ios`. A [release](https://github.com/AlfayezDev/svelte-native/releases) may also have a prebuilt Android APK attached, when a release has one (`adb install -r <file>.apk`).

**Not working yet**

- No Fast Refresh: a save remounts the app's root, and component state is lost.
- Tried on one Android phone (a Samsung A16) and an Android emulator, and one iPhone (an SE, 3rd generation); phones only, no tablet or foldable layouts, no tvOS.
- Screen readers (TalkBack, VoiceOver) are covered by automated checks, not yet by a person using them.
- Not supported: browser DOM libraries and the Expo dev client. React Native component and hook libraries (such as `@shopify/react-native-skia` and `react-native-webgpu`) are supported on demand via `expo-svelte/react` (zero cost unless imported).
- EAS Build on Expo's servers is not tried, and push notification delivery is not tested end to end.
- Svelte and SvelteKit are pinned to one version each (Svelte 5.61.0, which has custom renderers; SvelteKit 3.5.2, for the web side of the app); a version is reviewed before the pin moves.
- Expo SDK 59, React Native 0.89, and Vite 8.

**Found a bug?** [Open an issue](https://github.com/AlfayezDev/svelte-native/issues/new?template=bug.yml); the form asks for what is needed, including the output of `pnpm exec expo-svelte doctor`. If an install fails, start with [troubleshooting](docs/60-appendix/20-troubleshooting.md).

## Layout

| Path | What it is |
| ---- | ---------- |
| `packages/expo-svelte` | The library, `expo-svelte`: renderer, router, Metro and Vite integration, Expo config plugin, gestures, view-library wrappers, updates client, remote functions, and its native module in `native/svelte-core` (one Gradle project and one pod: the Android engine, the iOS screens, insets, navigation and capture, the updates store, the blur view, fetch and Blob, the clipboard, location, and push, which stays off, and carries no Firebase, until the config plugin's `capabilities.push` turns it on; location likewise stays off until `capabilities.location` does), linked by the package's one `expo-module.config.json`. Apps install it as a git dependency of this repository ([its README](packages/expo-svelte/README.md), "Install in an app"). Its tests are in `tests/`. Start with [its README](packages/expo-svelte/README.md). |
| `apps/qa` | The QA app (the development lab) and the QA harness (`node qa/native-qa.ts`). It depends on the library through the workspace (`expo-svelte`), as an app outside the repository would, and links its native modules from `node_modules/expo-svelte`. It has the development lab (`src/lib/native/dev`, `src/routes/__dev`), the three QA-only local Expo modules in `modules/` (the touch injector, the iOS QA module, the view bench), and the QA harness in `qa/` (`node qa/native-qa.ts`, see [qa/README.md](apps/qa/qa/README.md)). |
| `apps/example` | The example app (`@expo-svelte/example`, "Expo Svelte"): a readable tour of the library, one short screen per feature, written like an app that installs the library and importing only its public entries. It has no lab, no QA modules and no harness. Run it with `pnpm --dir apps/example android\|ios`; [its README](apps/example/README.md) lists the features and their routes. |
| `patches/` | pnpm patches of the third-party libraries the repository links, Svelte's among them (listed in `pnpm-workspace.yaml`). The SvelteKit patch is in `packages/expo-svelte/patches/`; the patches of the libraries the package carries are in `packages/expo-svelte/vendor-patches/`. |

## Install and check

Node 25, pnpm 12.3.4 (the `packageManager` field) and Bun 1.3 (the tests run on Bun).

```sh
pnpm install --frozen-lockfile
pnpm lint         # biome, then eslint in the package and the apps
pnpm typecheck    # svelte-check in the package and the apps, tsc for the harness
pnpm test         # the package's tests, then the harness's
```

The Kotlin and C++ host checks (`packages/expo-svelte/tests`, `packages/expo-svelte/native/svelte-core/android/src/test/engine.sh`) need a JDK, `kotlinc` and `g++`, and skip themselves without them (they fail under `CI=1`). Building the apps and running the device suites also need the Android SDK or Xcode and a device; see the QA README.

## CI

Four workflows in `.github/workflows/`. The static checks and the consumer build run on GitHub-hosted `ubuntu-latest` runners; only the emulator lane needs a machine of ours.

| Workflow | Runs when | What it does | Expected time |
| -------- | --------- | ------------ | ------------- |
| `ci.yml` | every push to main, every pull request, by hand; `release.yml` calls it | Five jobs side by side, then the aggregate status `CI`. **Lint and types.** `biome check .` at the root, eslint, `svelte-check` and `tsc` of the library, the QA app, the harness and the example app. **Library and example tests.** `bun test --timeout 60000` in `packages/expo-svelte` (with JDK 17 and the pinned kotlinc for the Kotlin host checks; includes the test that `dist/node/` is not stale, and the HTML differential test), then `pnpm build` and a check that it changed nothing, then the example app's `pnpm test`. **QA harness tests.** `bun test --timeout 120000 qa` in `apps/qa`. **Engine host checks.** The engine's Kotlin and C++ checks (`run.sh`, g++ with sanitizers, kotlinc). **Documentation site.** `pnpm --dir apps/docs build`, which prerenders `docs/` and fails on a broken link between pages (nothing is deployed). | about 10 to 15 min |
| `consumer.yml` | pushes to `main` and pull requests that touch `packages/**`, `examples/**` or `scripts/consumer-check.sh`; by hand (choose the ABI) | `scripts/consumer-check.sh` once per mode (`tarball`, `git`, `starter`), each on its own runner. The first two install the library into a copy of `examples/minimal` outside the repository and apply the patches. `starter` follows "Try it": `sv create`, `pnpm add` of this checkout's commit, `expo-svelte init` (and again, which must change nothing), `pnpm check` and the web build. All three then run `doctor` and `sync`, bundle with Metro, run `expo prebuild` and build a release APK with Gradle (JDK 17, Android SDK 36, NDK 27.1.12297006, CMake 3.22.1). The consumer jobs run on Node 24 LTS, not on the repository's Node: they are apps, and `expo-svelte doctor` holds an app to the range a fresh install accepts (24.3 or newer, 22.17 or newer, 26 or newer; not 25). The APKs are uploaded as artifacts (7 days); a failed run uploads the stage logs. | about 20 to 40 min (the first run builds with a cold Gradle cache) |
| `native-qa.yml` | every push to a branch except documentation-only ones; by hand (full lane, crash volume) | The Android emulator lane of the QA harness on the self-hosted runner `svelte-qa-emulator`. **Off until the runner is registered and the repository variable `QA_EMULATOR_RUNNER` is `true`** (until then no job of it runs): [`apps/qa/qa/ci/RUNBOOK.md`](apps/qa/qa/ci/RUNBOOK.md). What it runs and how to read it: [`apps/qa/qa/README.md`](apps/qa/qa/README.md), "CI". | 55 to 70 min a push |
| `release.yml` | a tag `v*` | `ci.yml`, then a GitHub Release: the changelog section of the version as notes, the `pnpm pack` tarball and its `SHA256SUMS` attached. See "Release". | about 15 min |

The times are estimates until the first runs: the job commands took 28 s (lint and types), 113 s (library and example), 118 s (harness) and 26 s (engine host) on 6 capped cores of a desktop, and the consumer build 100 s of Gradle per mode with a warm cache; a hosted runner of a private repository has 2 vCPUs and 7 GB, so expect several times that, plus about two minutes of setup and install per job.

Run the same commands from a checkout: `pnpm install --frozen-lockfile`, then the commands of `ci.yml` (`AGENTS.md`, "Checks"). With `CI=1`, as the workflow sets it, the Kotlin and C++ host checks fail instead of skipping when a tool is missing; `eval "$(bash apps/qa/qa/ci/host-tools.sh)"` puts the pinned kotlinc and the `org.json` jar in the shell. `scripts/consumer-check.sh all` is the consumer build (it caps its heavy commands with `systemd-run` when it can; `CAP=` turns that off, as on a runner of its own). Node (`engines.node`), pnpm (`packageManager`) and Bun (`.github/actions/setup/action.yml`) are pinned once and read from there by every job, except that `consumer.yml` runs on Node 24 (see its row above); the third-party actions are pinned by commit SHA.

When a run fails, the job log names the step. `ci.yml` runs every check of a job even when an earlier one failed, so one run lists everything that is wrong. A stale `dist/node/` or `dist/types/` is fixed with `pnpm --dir packages/expo-svelte build` and a commit of `packages/expo-svelte/dist/`. The stage logs of a failed consumer build are the `consumer-<mode>-logs` artifact. Branch rules (the status to require is `CI`) and the repository settings are in the RUNBOOK, step 10.

## Release

A release is a tag `v<version>` on a commit of `main` that is green in `ci.yml` and `consumer.yml`, and the package published to npm from that tag by `release.yml`. By hand it is `pnpm --dir packages/expo-svelte pack`, then `npm publish expo-svelte-<version>.tgz --tag next --access public` for a release candidate (`--tag latest` for a release: npm does not read the tag from a tarball's `publishConfig`), which npm confirms in the browser of the package's owner. Apps install it from npm (`pnpm add expo-svelte@next`); the GitHub Release is its notes and the same tarball.

1. Set `"version"` in `packages/expo-svelte/package.json` (`0.3.0`; a pre-release is `0.3.0-rc.1`, which the release marks as a pre-release).
2. In `packages/expo-svelte/CHANGELOG.md`, move what is under `## Unreleased` under a new heading `## 0.3.0 - YYYY-MM-DD` and leave `## Unreleased` empty. The text under the version's heading is the release notes verbatim (`scripts/release-notes.sh 0.3.0` prints it).
3. If the Node-side code or a public type changed, `pnpm --dir packages/expo-svelte build` and commit `dist/node/` and `dist/types/` (CI fails on a stale one).
4. Commit (`Release 0.3.0`), push `main`, and wait for `CI` and `Consumer` to go green on that commit.
5. Tag that commit and push the tag:

   ```sh
   git tag -a v0.3.0 -m "expo-svelte 0.3.0"
   git push origin v0.3.0
   ```

`release.yml` then runs the CI checks, refuses a tag that is not `v` plus the package's version or whose version has no changelog section, creates the Release with the notes and `expo-svelte-0.3.0.tgz`, and publishes that tarball to npm (`next` for a pre-release, `latest` for a release). A re-run of the workflow for the same tag replaces the notes and the files, and publishes nothing a second time. npm publishes from the workflow with no token because the package's settings on npmjs.com trust it: **Settings > Trusted publishing > GitHub Actions**, organization or user `AlfayezDev`, repository `svelte-native`, workflow `release.yml` (set once, by the package's owner). To undo a mistaken release, run `gh release delete v0.3.0 --cleanup-tag`, fix it and tag again (do not move a tag an app may have installed: release `0.3.1` instead).

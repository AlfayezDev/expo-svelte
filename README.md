# Expo Svelte

Write Android and iOS apps as Svelte 5 components. They become native views, not a web view, and run without React. Expo builds the app.

It is an early preview, so expect rough edges. The [package's README](packages/expo-svelte/README.md) says what it can do and what is missing, and the guide is at <https://expo-svelte.alfayez.dev>.

## Start an app

You need:

- Node 24 LTS (24.3 or newer), Node 22.17 or newer, or Node 26 or newer. Not Node 25: React Native's tools refuse it, and `pnpm add` [stops with an error](docs/60-appendix/20-troubleshooting.md#pnpm-stops-during-install).
- pnpm 12.3.4 or newer
- For Android, the SDK of Android Studio (platform 36, NDK 27.1.12297006, CMake 3.22.1), JDK 17, and a phone with USB debugging or an emulator
- For iOS, a Mac with Xcode, and a simulator or an iPhone

```sh
npx sv create my-app
cd my-app
pnpm add expo-svelte@next
pnpm exec expo-svelte init
pnpm android        # or: pnpm ios
```

`init` adds the dependencies, the Expo and Vite plugins and a first screen to the SvelteKit project. `--dry-run` shows what it would change. The first native build can take ten minutes or more. `pnpm dev` still runs the web app.

If something does not work, `pnpm exec expo-svelte doctor` checks the setup. [Troubleshooting](docs/60-appendix/20-troubleshooting.md) has the common problems, and for everything else please [open an issue](https://github.com/AlfayezDev/expo-svelte/issues/new?template=bug.yml).

## What is where

| Folder | |
| ------ | --- |
| `packages/expo-svelte` | The library, with its native code in `native/svelte-core` |
| `packages/expo-svelte-foreign` | Native views from other libraries, and React components, on npm as `@expo-svelte/foreign` |
| `docs` | The guide. `apps/docs` is the site that shows it |
| `apps/example` | An app with one short screen for each feature. Run it with `pnpm --dir apps/example android` or `ios` |
| `apps/qa` | The app and the tools that test the library on devices ([README](apps/qa/qa/README.md)) |
| `examples/minimal` | The smallest app that works |
| `deploy` | Checks, docs and releases, which run on Dokploy |

## Work on it

Node 25, pnpm 12.3.4 (the `packageManager` field) and Bun 1.3, which runs the tests.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
```

Some tests need a JDK, `kotlinc` and `g++`, and are skipped without them. With `CI=1` they fail instead. `eval "$(bash apps/qa/qa/ci/host-tools.sh)"` installs the right `kotlinc`.

After a change to code that runs in Node, or to a public type, run `pnpm --dir packages/expo-svelte build` and commit `packages/expo-svelte/dist/`. `scripts/consumer-check.sh all` installs the library in new apps and builds them for Android.

## Release

1. Set `version` in `packages/expo-svelte/package.json` and `packages/expo-svelte-foreign/package.json`: both are published, and need the same one.
2. In `packages/expo-svelte/CHANGELOG.md`, move what is under `## Unreleased` to `## <version> - YYYY-MM-DD`.
3. Build and commit `dist/` as above, commit `Release <version>`, push `main` and wait for the checks.
4. Tag the commit and push the tag, which publishes it to npm:

   ```sh
   git tag -a v0.4.0 -m "expo-svelte 0.4.0"
   git push origin v0.4.0
   ```

A version with a suffix, such as `0.4.0-rc.29`, goes to npm's `next` tag and any other to `latest`. Never move a tag that somebody may have installed.

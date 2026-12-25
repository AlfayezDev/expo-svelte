---
title: Configuration
---

What `expo-svelte init` writes, file by file, and the options of the Vite and Expo plugins. Every change is an ordinary edit: you can make them by hand, in any order, then run `pnpm install` and `pnpm exec expo-svelte doctor`.

## package.json

`init` pins the Svelte and SvelteKit that Expo Svelte needs, adds the packages React Native needs, and adds `main` and four scripts:

```json
/// file: package.json
{
	"scripts": {
		"native": "expo-svelte dev",
		"android": "expo-svelte android",
		"ios": "expo-svelte ios",
		"check-setup": "expo-svelte doctor"
	},
	"dependencies": {
		"expo-svelte": "0.4.0-rc.25",
		"expo": "59.0.1",
		"react": "19.3.1",
		"react-native": "0.89.0"
	},
	"devDependencies": {
		"@sveltejs/kit": "3.5.2",
		"svelte": "5.61.0"
	},
	"main": ".expo-svelte/entry.ts"
}
```

- `svelte` is pinned to `5.61.0` (custom renderers came with Svelte 5.59.0). The web app compiles with the same Svelte.
- `@sveltejs/kit` is pinned to `3.5.2` when present; `expoSvelte()` filters `.mobile.svelte` routes at runtime with no pnpm patch. A native-only app doesn't need SvelteKit at all.
- `expo` (`59.0.1`), `react` (`19.3.1`), and `react-native` (`0.89.0`) stay matched to the native engine build. `react` is only loaded at runtime if you opt into [`expo-svelte/react`](react-components).
- These native packages are direct dependencies of `expo-svelte` and autolink on Android and iOS (Nitro modules stay off Android cold start): `react-native-quick-crypto` and `react-native-quick-base64` (`crypto`, `node:crypto`), `hermes-intl` (`Intl`), `react-native-mmkv` and `react-native-nitro-modules` (`localStorage`), `react-native-live-direction` (live RTL/LTR), `expo-constants` and `react-native-svg` ([SVG](svg)). The patched engine libraries (`react-native-gesture-handler`, `react-native-reanimated`, `react-native-worklets`) live in `expo-svelte`'s `vendor/` folder. An app that lists any of those three in `package.json` is refused: remove it, reinstall and prebuild again.
- `main` points at the entry point Expo Svelte generates. Without it, Expo looks for `expo/AppEntry.js`.
- Nothing else is needed for animations: the fast path Expo Svelte uses for them on Android is on in the library's copy of Reanimated. (An older app has a `reanimated` entry with `staticFeatureFlags` for it; you can delete it, and what it sets still wins.)
- `dev`, `build`, `preview` and `check` stay the web app's. Don't name a script `doctor`: `pnpm doctor` is pnpm's own command.

## pnpm-workspace.yaml

`sv` writes this file for pnpm. `init` adds `allowBuilds`, `overrides` and `virtualStoreDirMaxLength` (no `patchedDependencies` needed):

```yaml
/// file: pnpm-workspace.yaml
engineStrict: true
allowBuilds:
  esbuild: true

overrides:
  expo-asset: 59.0.0
  expo-constants: 59.0.0
  expo-file-system: 59.0.0
  expo-font: 59.0.0
  expo-keep-awake: 59.0.0
  expo-modules-core: 59.0.1
  expo-modules-jsi: 59.0.1
  "@react-native/metro-config": 0.89.0

virtualStoreDirMaxLength: 60
```

- `allowBuilds` lets esbuild run its install script. Without it, pnpm stops with `ERR_PNPM_IGNORED_BUILDS`.
- `overrides` keeps packages at the versions that go with React Native 0.89.0. Otherwise a new install takes the newest, and `expo-modules-core` 59.0.3 and later do not compile with it.
- `virtualStoreDirMaxLength` is how long a folder name of `node_modules/.pnpm` may be before pnpm cuts it (at `60`, pnpm hashes before any `=` so Android's prefab tool never fails with `CXX1429`).

## Patches

Consumer apps need no pnpm patches:

- SvelteKit needs no pnpm patch: `expoSvelte()` in `vite.config.ts` hides `+mobile.svelte`, `+layout.mobile.svelte` and `+error.mobile.svelte` from SvelteKit's route scanner and warning preprocessor (`mobile.svelte` and `layout.mobile.svelte` work too).
- `expo-modules-core` runs unpatched.
- The engine-patched libraries (`react-native-gesture-handler`, `react-native-reanimated`, and the optional view libraries) are patched in `expo-svelte`'s own `vendor/` copies, so there is nothing to declare for them: see [Native views](native-views#patches).

## vite.config.ts

Expo Svelte bundles native apps with Vite 8 through [`vite-native`](https://github.com/AlfayezDev/vite-native), so you need no `metro.config.cjs` or `babel.config.js`. Add `expoSvelte()` as a peer plugin alongside `sveltekit()` (or standalone for native-only apps):

```ts
/// file: vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { expoSvelte } from 'expo-svelte/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit(),
		expoSvelte()
	]
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `css` | none | Your CSS file, relative to the project (`'src/global.css'`): its classes, Tailwind's included, become the styles of `class`. See [Classes](styling#classes). |
| `lowerPackages` | `[]` | Third-party Svelte packages in `node_modules` whose HTML and inline `<svg>` markup should be lowered on native (for example `['@lucide/svelte']`). |
| `rasterizeSvgPackages` | `[]` | Opt-in packages in `node_modules` whose static monochrome SVG icons (such as `@lucide/svelte` v0 and v1) compile at build time to tinted `<Image>` assets, falling back to `react-native-svg` when dynamic or multi-color. |
| `rasterizeIconSize` | `72` | Target `@3x` pixel size for rasterized icons (`72` renders `24` dp at `3×`). |
| `runes` | `true` | Compile every component of the app in runes mode. Set `false` while you migrate legacy components: Svelte then decides per file. |
| `async` | `false` | Experimental. Compile every Svelte file with Svelte's async mode, which [`router.prepare`](routing#preparing-a-screen-experimental) needs and which allows `await` in `$derived`, in the markup and at the top of a component. See [Preparing a screen](routing#preparing-a-screen-experimental) for what changes. |
| `variant` | `APP_VARIANT` or `'app'` | The variant whose route and class tables the native build writes. |
| `stubbedPackages` | `[]` | Packages this build doesn't link. Importing one gives a module that throws when used. |
| `kit` | auto-detected | Optional wrapper mode: pass SvelteKit's options here instead of listing `sveltekit()` separately. |

## tsconfig.json

The library ships type declarations, and an app's type checker (`tsc`, `svelte-check`, the editor) reads them. They resolve with `moduleResolution: "bundler"`, which SvelteKit's generated `.svelte-kit/tsconfig.json` sets, so a SvelteKit project needs nothing. Under `node16` or `nodenext` a relative `./View.svelte` in a declaration resolves to a `View.d.svelte.ts` and not to the `View.svelte.d.ts` that is there, and the components lose their types (every library built with `svelte-package` has this limit): use `bundler`.

`expo-svelte sync` also writes `.expo-svelte/tsconfig.json` for checking native files (`*.native.ts`, `*.native.svelte.ts`, `+mobile.svelte`). Extend it from a `tsconfig.native.json` with `"moduleSuffixes": [".native", ""]` to run `svelte-check --tsconfig ./tsconfig.native.json` alongside your web check. See [Sharing web and native code](sharing-code#type-checking-both-targets).

### Platform file resolution

In native builds, Vite resolves platform-specific files before generic ones: `.<platform>.*` (`.ios.*` or `.android.*`), then `.native.*`, then the base file. Compound Svelte rune extensions (`.ios.svelte.ts`, `.android.svelte.ts`, `.native.svelte.ts`) work alongside `.ts` and `.js`. Within each tier, `.ts` and `.js` come before `.svelte.ts` and `.svelte`, so an extensionless `import './foo'` picks `foo.ts` over a sibling `foo.svelte.ts`, while `import './foo.svelte'` stays inside the Svelte family and picks `foo.native.svelte.ts` or `foo.svelte.ts`.

## app.json

`init` adds the plugin to the `plugins` of your `app.json`, and creates the file if there is none:

```json
/// file: app.json
{
	"expo": {
		"name": "my-app",
		"slug": "my-app",
		"scheme": "my-app",
		"version": "1.0.0",
		"userInterfaceStyle": "automatic",
		"android": { "package": "dev.example.myapp" },
		"ios": { "bundleIdentifier": "dev.example.myapp" },
		"plugins": ["expo-svelte"]
	}
}
```

`"userInterfaceStyle": "automatic"` lets the app follow the system's light or dark mode; Expo's default, `"light"`, keeps it light. `init` writes it only in an `app.json` it creates. The plugin applies the style on Android as Expo does on iOS (`android.userInterfaceStyle` wins there), unless the app has `expo-system-ui`, which does it itself.

The plugin is named by the package's own name: Expo loads the package's `app.plugin.js`. (`expo-svelte/app.plugin` is that same file. `expo-svelte/expo`, the plugin's path in 0.4.0-rc.6 and before, was removed in 0.4.0-rc.7 and no longer resolves: write the package's name in its place.) If your app is configured in code, `app.config.ts`, add it there. It takes options as a second element:

```ts
/// file: app.config.ts
export default {
	expo: {
		plugins: [['expo-svelte', { remote: { origin: 'https://app.example.com' } }]]
	}
};
```

| Option | What it does |
| --- | --- |
| `remote` | `{ origin, base?, appDir? }`: the SvelteKit server your [remote functions](loading-data#remote-functions) call. An `http:` origin also allows plain HTTP to it. |
| `libraries` | The native view libraries the app uses, from the ones Expo Svelte carries: `{ 'expo-image': true, 'react-native-maps': { androidGoogleMapsApiKey } }`. See [Libraries](#libraries). |
| `androidOnDemandViewManagers` | Android: create a package's views on first use instead of at startup, by the package's class name: `{ "com.brentvatne.react.ReactVideoPackage": ["RCTVideo"] }`. Shortens startup when you link libraries with many views. The entries of a library you didn't turn on are ignored. |
| `androidAdaptiveConfigChanges` | Default `true`. Adds Android adaptive `configChanges` flags (`orientation`, `screenLayout`, `screenSize`, `smallestScreenSize`, `density`), removes `android:resizeableActivity="false"` from `<application>` and `MainActivity`, and clears portrait orientation locks when `"orientation"` is not pinned in `app.json` so tablets, foldables, and split-screen resizes keep live Svelte state without Activity recreation. Set `false` to opt out. |
| `autolinkingExclude` | Packages and local modules to leave out of this build's native code. |
| `sodiumEnabled` | `true` adds libsodium to [`crypto`](web-apis#crypto) (XSalsa20 and the other libsodium ciphers, which OpenSSL lacks): the option of the same name that react-native-quick-crypto's own Expo plugin took. An app that listed that plugin, `['react-native-quick-crypto', { sodiumEnabled: true }]`, removes it and sets the option here. Off by default; it makes the iOS build download and compile libsodium. |
| `locales` | BCP-47 locale tags your app supports (e.g. `['en', 'ar']`). Sets iOS `CFBundleLocalizations` and `CFBundleAllowMixedLocalizations`, writes Android `res/xml/locales_config.xml` (`android:localeConfig`), and preserves `locale\|layoutDirection` in `android:configChanges`. Android `android:supportsRtl` is enabled by default for every Expo Svelte app. |
| `capabilities` | What needs a permission or a service of the system, each on once you give what it needs. `{ location: 'Shows the stores near you.' }` turns on `navigator.geolocation`, with nothing to install ([Geolocation](web-apis#geolocation)). A capability that is off isn't compiled into the iOS app at all, so App Store Connect sees none of its APIs. `{ push: { … } }` turns on push notifications (below). |

Run `expo prebuild` after changing the plugin's options ([Development builds](development-builds#when-to-run-expo-prebuild)).

### Libraries

Expo Svelte carries the native view libraries of [Native views](native-views) (`expo-image`, `expo-blur`, `expo-linear-gradient`, `expo-conic-gradient`, `expo-video`, `react-native-video`, `lottie-react-native`, `rive-react-native`, `@react-native-community/datetimepicker`, `react-native-pdf` with `react-native-blob-util`, `react-native-webview`, `react-native-maps`, `react-native-view-shot`, `react-native-fast-shadow` and `react-native-animateable-text`). An app turns on the ones it uses; nothing is installed.

```ts
/// file: app.config.ts
export default {
	expo: {
		plugins: [
			[
				'expo-svelte',
				{
					libraries: {
						'expo-image': true,
						'expo-video': { supportsPictureInPicture: true },
						'react-native-maps': { androidGoogleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY }
					}
				}
			]
		]
	}
};
```

Each value is `true`, `false` (the same as leaving the library out) or the options of the library's own Expo config plugin, which Expo Svelte runs from the library's copy. A library without a config plugin takes no options. The prebuild refuses a name that isn't one of the libraries, and an app that lists a library in its `package.json` or in `plugins`: remove it there, and give its options here.

A library that is on is linked on Android and iOS, bundled by Vite and configured by its plugin. One that is off is none of those: its native code isn't in the build (on iOS it isn't even compiled), Vite gives its name a stub, and its components say how to turn it on. `pnpm exec expo-svelte doctor` lists the libraries that are on. Run `expo prebuild` after changing the option.

### capabilities.push

[Push notifications](push-notifications) are on when `capabilities.push` names a platform, with identifiers only. `push: false` (or leaving it out) is off.

```ts
/// file: app.config.ts
export default {
	expo: {
		android: { package: 'dev.example.myapp' },
		plugins: [
			[
				'expo-svelte',
				{
					capabilities: {
						push: {
							android: {
								googleServicesFile: './google-services.json',
								icon: './assets/notify.png',
								color: '#0a7f5a',
								channel: { id: 'updates', name: 'Updates', description: 'News from the team' }
							},
							ios: { mode: 'production' }
						}
					}
				}
			]
		]
	}
};
```

At least one of `android` and `ios` is needed, and a platform that isn't named isn't served. The paths are read from the app's directory.

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `android.googleServicesFile` | `string` | none (required with `android`) | The Firebase project's `google-services.json`. It needs a client for `android.package`, which the config must set. Expo's prebuild copies it into `android/app` and applies the Google services Gradle plugin. The plugin sets the config's `android.googleServicesFile` from it, and stops if the config already names another file. |
| `android.icon` | `string` | the app's icon | A PNG for the notification's small icon, white on a transparent background, as Android draws it. Copied into `res/drawable` and set as Firebase's default notification icon. |
| `android.color` | `string` | none | The accent color of a notification: `#RRGGBB`, or `#RGB`, `#ARGB` or `#AARRGGBB`. Set as Firebase's default notification color. |
| `android.channel` | `{ id?, name, description? }` | `{ id: 'default', name: 'Notifications' }` | The notification channel that notifications go to. `name` is required when `channel` is given: it is what the user reads in the app's notification settings. `id` defaults to `'default'`; `description` is optional. The channel's importance is high, so a notification is a banner with a sound. Android keeps the first version of a channel it has seen, so a new `name` reaches only a reinstalled app. |
| `ios.mode` | `'development' \| 'production'` | none (required with `ios`) | The `aps-environment` entitlement: `'development'` for a build signed for development, `'production'` for TestFlight and the App Store. The plugin also adds `remote-notification` to `UIBackgroundModes` and changes `AppDelegate.swift` so that a push that wakes the app doesn't mount a screen. It stops if `ios.entitlements` already has another `aps-environment`. |

The prebuild stops, with a message that says what to do ([Troubleshooting](troubleshooting#push-notifications)), when:

- `expo-notifications` or `@react-native-firebase/messaging` is installed beside it: an app has one push library;
- the Google services file is missing, isn't JSON, or has no client for the app's `android.package`;
- the config or the Google services file holds a server secret: a service account key, a PEM private key, or the path of a `.p8` file. Those belong to the server's environment;
- an option is malformed: no platform named, `android` without `googleServicesFile`, no `android.package`, an icon that isn't a PNG or isn't there, a color that isn't hex, a channel without a `name`, or an `ios.mode` that is neither `'development'` nor `'production'`.

Turning push off (or leaving a platform out) and prebuilding again without `--clean` removes what the capability added to that platform's native project: the `AppDelegate.swift` change, the manifest entries, and the channel, icon and color resources. The `aps-environment` entitlement, the `remote-notification` background mode and the Google services file stay, because the app or another library may need them: remove them by hand, or prebuild with `--clean`.

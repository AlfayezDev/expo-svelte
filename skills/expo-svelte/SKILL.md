---
name: expo-svelte
description: "Build, configure, and structure iOS, Android, and shared web/native apps with Expo Svelte (Vite 8, Direct Engine, Svelte 5, SvelteKit). Use when creating screens, configuring vite.config.ts or app.config.ts, splitting .native.* files, routing with +mobile.svelte, tuning scale performance, or choosing between HTML, expo-svelte components, Direct MotionGraph/Canvas/Gestures, and Web APIs. Triggers on: expo-svelte, +mobile.svelte, +layout.mobile.svelte, .native.ts, .native.svelte.ts, expoSvelte, expo-svelte sync, expo-svelte dev, expo-svelte bundle, expo-svelte doctor, Svelte Native, SvelteKit mobile."
---

# Using `expo-svelte`

`expo-svelte` compiles Svelte 5 onto the Direct Svelte Engine (C++20 `DirectEngineCore` + Yoga -> native Android Views and iOS UIKit/CoreText) with Vite 8 and Hermes. No Metro, no Babel app config, no Fabric shadow tree for core views, and no Reanimated/RNGH dependency in core.

## Element choice decision tree

Walk this tree for every UI element you write:

```text
Does this screen need to share code with the web build, or is it standard UI?
├── Box, text, button, link, input, textarea, checkbox, dialog, or <svg>
│   └── Write standard HTML (<div>, <p>, <button>, <input>, <dialog>, <svg>)
│       Why: native builds lower HTML to Direct Engine native views; web keeps it as HTML.
├── Scrollable list, swipeable row, native stack/tabs chrome, blur, safe area, gestures, or UI-thread motion/canvas
│   └── Import from `expo-svelte` (ScrollView, List, SwipeRow, Screen, Stack, Tabs, BlurView, SafeAreaView, createMotionValue, motionBind, motionBindText, createLazyMotionPress, attachPanGesture, createCanvasCommands)
│       Why: HTML has no native navigation header, virtualized list, 2D binary canvas, or UI-thread motion/gesture host.
└── React Native library with hooks, Context, or a custom reconciler (Skia, react-native-webgpu)
    └── Bridge via `sveltify()` or `<ReactView>` from `expo-svelte/react`
        Why: mounts React 19 inside the same Yoga tree with zero bundle cost unless imported.
```

## Web API vs platform file decision tree

Before creating a `.native.ts` or `.native.svelte.ts` file, walk this tree:

```text
Does the feature need:
├── Key-value or structured binary storage?
│   └── Use `localStorage` or `indexedDB` (including `IDBKeyRange` and `Uint8Array`)
│       Why: `expo-svelte` backs both lazily with MMKV.
├── Clipboard or native share sheet (text, URL, or files)?
│   └── Use `navigator.clipboard` or `navigator.share({ title, text, url, files })`
│       Why: built in; file sharing uses optional `expo-file-system` / `expo-sharing`.
├── App focus, background, or network connectivity?
│   └── Use `window.addEventListener` (`focus`, `blur`, `visibilitychange`, `online`, `offline`) and `navigator.onLine`
│       Why: lazily wired to `AppState` and optional `expo-network`; listeners clean up when removed.
├── Web Crypto or Intl?
│   └── Use standard `crypto`, `node:crypto`, and `Intl`
│       Why: `react-native-quick-crypto` and `hermes-intl` ship as direct autolinked dependencies.
├── "Am I on the client (not SSR)?" check?
│   └── Use `client` from `$app/env`, never `browser`
│       Why: `browser` is `false` on mobile; `client` is `true` on both browser and mobile.
└── A native-only SDK (SecureStore, push tokens, biometrics, native module)?
    └── Split `foo.native.ts` / `foo.native.svelte.ts` (or `foo.ios.*` / `foo.android.*`) beside `foo.ts` / `foo.svelte.ts`
```

## Strict rules

1. **Always bundle through `expoSvelte()` in `vite.config.ts`.** Never add `metro.config.cjs`, `babel.config.js`, or consumer pnpm patches for `@sveltejs/kit` or `expo-modules-core`. Vite 8 handles native bundling, Hermes `.hbc` emission, and `+mobile.svelte` route filtering out of the box.
2. **Never add vendored engine packages to the app's `package.json`.** Do not install `react-native-reanimated`, `react-native-worklets`, `react-native-gesture-handler`, or any library enabled under `plugins: [['expo-svelte', { libraries }]]`. `expo-svelte` carries patched copies; duplicates break autolinking and fail `expo-svelte doctor`.
3. **Keep `.ts` and `.svelte.ts` specifiers distinct when siblings exist.** Import `./foo` for `foo.ts` and `./foo.svelte` for `foo.svelte.ts`. Extensionless imports check `.ts`/`.js` before `.svelte.ts`/`.svelte` inside each platform tier, while explicit `.svelte` / `.svelte.ts` imports stay inside the Svelte family so an unrelated `foo.native.ts` never hijacks `./foo.svelte`.
4. **Always write route metadata as string literals.** `export const presentation = 'modal'` and `export const navigator = 'tabs'` (or `'stack'`) are parsed statically by `expo-svelte sync`. Computed expressions fail sync.
5. **Never import server modules from shared or mobile code.** Native builds reject `*.server.ts`, `src/lib/server/*`, `$app/server`, and `$env/*/private`.
6. **Never name a package script `doctor`.** Name it `check-setup: "expo-svelte doctor"`. `pnpm doctor` runs pnpm's own command, not Expo Svelte's.
7. **Always typecheck both web and native targets.** Run `svelte-check --tsconfig ./tsconfig.json` and `expo-svelte sync && svelte-check --tsconfig ./tsconfig.native.json`, where `tsconfig.native.json` extends `./.expo-svelte/tsconfig.json` with `"moduleSuffixes": [".native", ""]`. Without the native check, broken `.native.*` and `+mobile.svelte` imports go unnoticed until bundle time.
8. **Keep unvirtualized lists short and follow Direct Engine scale-perf patterns.** Use `List` (not `{#each}` in a `ScrollView`) for long or growing feeds. For 60/90/120 Hz numeric readouts (scrubbers, sliders, timers), give `<Text>` explicit `width`/`height` + `fontVariant: ['tabular-nums']` and bind via `motionBindText` (zero JS commits and zero Yoga passes). Use `createLazyMotionPress` instead of eager motion bindings on dense lists/cards, keep collapsed offscreen blocks under `display: 'none'` (lazy native view culling), and audit frame costs with `inspectEngineTelemetry()` / `enablePerfTripwires()`.
9. **Never run `expo-svelte dev` with `CI=1`.** Expo disables file watching under `CI=1` and serves stale bundles.
10. **Run `expo-svelte doctor` after dependency or plugin changes**, and run `expo prebuild` after editing `app.json` / `app.config.ts` plugin options (`libraries`, `capabilities`, `locales`, `sodiumEnabled`).

## Related skills

- Load `expo-svelte-styling` when writing Tailwind classes, dark mode tokens, RTL layouts, interactive states, or text truncation.
- Load `expo-svelte-native-views` when adding icon libraries (`lowerPackages`), optional native views (`expo-svelte/foreign`), `expo-svelte/react`, animations, or gestures.

---
name: expo-svelte-native-views
description: "Integrate icons, SVGs, Direct Canvas/Plugins, optional native view libraries, React Native reconciler libraries (Skia, WebGPU), Direct MotionGraph animations, and native gestures in Expo Svelte apps. Use when adding @lucide/svelte, native-canvas, native-plugin, expo-image, maps, video, BlurView, Skia, WebGPU, motionBind, motionBindText, or attachPanGesture. Triggers on: lowerPackages, expo-svelte/foreign, expo-svelte/react, sveltify, ReactView, Skia, react-native-webgpu, @lucide/svelte, motionBind, motionBindText, createCanvasCommands, attachPanGesture, react-native-svg."
---

# Native views, icons, React interop, canvas, and motion in `expo-svelte`

## Library integration decision tree

Walk this tree whenever you add an icon set, chart, or native view library:

```text
What kind of library or surface are you adding?
├── Svelte icon library rendering inline `<svg>` (for example `@lucide/svelte`)
│   └── Add it to `expoSvelte({ lowerPackages: ['@lucide/svelte'] })` in `vite.config.ts`
│       Why: rasterizes static monochrome icons at build time into `<RasterIcon>` with `currentColor` inheritance (or lowers complex SVGs when `react-native-svg` is enabled).
├── Interactive 2D chart, sparkline, or custom vector drawing
│   └── Use `<native-canvas>` + `createCanvasCommands()` (`scrubSeries` + `motionBind(..., { canvasScrubX })`)
│       Why: draws typed path commands on Android `EngineCanvas` and iOS `DirectCanvasView` without React or Skia.
├── Custom native view registered in `DirectViewRegistry`
│   └── Use `<native-plugin>` + `packPluginProps(pluginType, { ints, floats, strings })`
│       Why: passes typed payloads over the Direct Engine binary wire.
├── Optional native view carried by `expo-svelte`
│   (expo-image, expo-blur, expo-linear-gradient, expo-conic-gradient, expo-video,
│    react-native-video, lottie-react-native, rive-react-native,
│    @react-native-community/datetimepicker, react-native-pdf, react-native-webview,
│    react-native-maps, react-native-view-shot, react-native-fast-shadow,
│    react-native-animateable-text)
│   └── Enable under `plugins: [['expo-svelte', { libraries: { '<name>': true } }]]` in `app.config.ts`,
│       run `expo prebuild`, and import from `expo-svelte/foreign`
│       Why: `expo-svelte` vendors patched copies; installing them in `package.json` fails prebuild and doctor.
├── React Native library with hooks, Context, or a custom reconciler (Skia, react-native-webgpu)
│   └── Install the package and mount through `sveltify()` or `<ReactView>` from `expo-svelte/react`
│       Why: shares one Yoga shadow tree via a lightweight React 19 bridge, and stays 0 KB when unused.
└── Plain Expo/Fabric native view with no React hooks or Context
    └── Mount through `<ForeignView component="NativeViewName">` or `expo-svelte/foreign`
        Why: avoids pulling React 19 into the bundle.
```

## Strict rules

1. **Use Direct `MotionGraph` (`createMotionValue`, `motionBind`, `motionBindText`, `createLazyMotionPress`) and native gestures (`attachPanGesture`, `attachPinchGesture`, `attachTapGesture`, `attachLongPressGesture`, `SwipeRow`).** They run on the native UI thread with no worklets or Reanimated/RNGH dependency. Dispose motion values, bindings, and gesture handles on unmount.
2. **Never put `transition:`, `in:`, `out:`, or `animate:` on an inline `<span>` inside `<p>`.** Put the directive on the block element holding the text. React Native draws inline spans inside the parent paragraph with no view of their own, so animations on a span draw nothing.
3. **Never put `onPress` on inner SVG shapes (`<Path>`, `<Circle>`, `<Rect>`).** Put `onPress` on `<Svg>` or a wrapping `<Pressable>` / `<button>`. Android dispatches touches on the `<Svg>` container, not individual child shapes.
4. **Never pass `class` to `<Stack>`, `<Tabs>`, or `<List>`.** Those three take `style`, not `class`. Lowered `<svg>` elements do take `class` for sizing (`size-4`, `w-5 h-5`) and inherit `currentColor` from the enclosing HTML element's text color.
5. **Prefer build-time `<RasterIcon>` (`lowerPackages`) for monochrome icon sets.** Only enable `react-native-svg` when you need multi-colour or complex vector paths that cannot be rasterised at build time.
6. **Never use `expo-svelte/react` for plain views that HTML or `expo-svelte/foreign` already covers.** Importing `expo-svelte/react` brings React 19 and `react-reconciler` into the bundle; keep it strictly for libraries whose API requires React hooks, Context, or a secondary reconciler.
7. **Always run `expo prebuild` after changing `libraries` in `app.config.ts`.** Disabled libraries are excluded from native compilation and stubbed in JS until prebuilt.
8. **Use `BlurView` from `expo-svelte` (or `expo-svelte/foreign`), not Tailwind `backdrop-blur`.** Native views ignore CSS `backdrop-filter`.

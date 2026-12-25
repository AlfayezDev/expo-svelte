---
name: expo-svelte-native-views
description: "Integrate icons, SVGs, Direct Canvas/Plugins, optional third-party Fabric/React views (@expo-svelte/foreign), Direct MotionGraph animations, and native gestures in Expo Svelte apps. Use when adding @lucide/svelte, native-canvas, native-plugin, BlurView, motionBind, motionBindText, attachPanGesture, or optional @expo-svelte/foreign bridges. Triggers on: lowerPackages, rasterizeSvgPackages, @expo-svelte/foreign, sveltify, ReactView, Skia, react-native-webgpu, @lucide/svelte, motionBind, motionBindText, createCanvasCommands, attachPanGesture."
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
├── Third-party Fabric native view or SVG library (`expo-image`, `react-native-maps`, `react-native-video`, `react-native-webview`, `react-native-svg`, etc.)
│   └── Install the native package, enable `@expo-svelte/foreign` (companion workspace package), and register its `FabricForeignSlotAdapter`
│       Why: core `expo-svelte` has zero Fabric/SVG/Reanimated dependencies; third-party Fabric views are isolated to `@expo-svelte/foreign` (`@expo-svelte/foreign`, `@expo-svelte/foreign/svg`).
└── React Native library with hooks, Context, or a custom reconciler (Skia, react-native-webgpu)
    └── Install the package and mount through `sveltify()` or `<ReactView>` from `@expo-svelte/foreign/react`
        Why: shares one Yoga tree via a lightweight React 19 bridge, and stays 0 KB when unused.
```

## Strict rules

1. **Use Direct `MotionGraph` (`createMotionValue`, `motionBind`, `motionBindText`, `createLazyMotionPress`) and native gestures (`attachPanGesture`, `attachPinchGesture`, `attachTapGesture`, `attachLongPressGesture`, `SwipeRow`).** They run on the native UI thread with no worklets or Reanimated/RNGH dependency. Dispose motion values, bindings, and gesture handles on unmount.
2. **Never put `transition:`, `in:`, `out:`, or `animate:` on an inline `<span>` inside `<p>`.** Put the directive on the block element holding the text. Inline spans are drawn inside the parent paragraph with no view of their own, so animations on a span draw nothing.
3. **Never put `onPress` on inner SVG shapes (`<Path>`, `<Circle>`, `<Rect>`).** Put `onPress` on `<Svg>` or a wrapping `<Pressable>` / `<button>`. Android dispatches touches on the `<Svg>` container, not individual child shapes.
4. **Never pass `class` to `<Stack>`, `<Tabs>`, or `<List>`.** Those three take `style`, not `class`. Lowered `<svg>` elements do take `class` for sizing (`size-4`, `w-5 h-5`) and inherit `currentColor` from the enclosing HTML element's text color.
5. **Prefer build-time `<RasterIcon>` (`lowerPackages` + `rasterizeSvgPackages`) for monochrome icon sets.** Only use `@expo-svelte/foreign/svg` + `react-native-svg` when you need multi-color or complex vector paths that cannot be rasterized at build time.
6. **Never use `@expo-svelte/foreign/react` for plain views that HTML, core `expo-svelte`, `<native-canvas>`, or `<native-plugin>` already cover.** Importing `@expo-svelte/foreign/react` brings React 19 and `react-reconciler` into the bundle; keep it strictly for libraries whose API requires React hooks, Context, or a secondary reconciler.
7. **Use `BlurView` from `expo-svelte`, not Tailwind `backdrop-blur`.** Native views ignore CSS `backdrop-filter`.

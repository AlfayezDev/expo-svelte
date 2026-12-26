---
title: SVG
video: svg
---

Expo Svelte handles icons and vector drawing in three ways:

- **Inline HTML `<svg>` and monochrome icon sets (`@lucide/svelte`):** compile directly to build-time tinted `<RasterIcon>` assets via `lowerPackages` + `rasterizeSvgPackages` in `vite.config.ts` — zero extra native dependencies and zero runtime SVG tree overhead.
- **Interactive 2D charts and custom paths:** use `<native-canvas>` + `createCanvasCommands()` directly on the Direct Engine (`EngineCanvas` / `DirectCanvasView`), driven on the UI thread with `motionBind`.
- **Full `react-native-svg` vector trees:** import the library's elements as Svelte components from `@expo-svelte/foreign/svg`.

The last one needs two packages and a new native build:

```sh
pnpm add @expo-svelte/foreign@next
pnpm exec expo install react-native-svg
pnpm android # or: pnpm ios
```

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { Screen } from 'expo-svelte';
	import { Circle, Defs, Rect, Stop, Svg, SvgLinearGradient, SvgText } from '@expo-svelte/foreign/svg';
</script>

<Screen title="SVG">
	<Svg width={96} height={64} viewBox="0 0 96 64">
		<Defs>
			<SvgLinearGradient id="card" x1="0" y1="0" x2="1" y2="1">
				<Stop offset="0" stopColor="#ff7a18" />
				<Stop offset="1" stopColor="#319197" />
			</SvgLinearGradient>
		</Defs>
		<Rect width="96" height="64" rx="12" fill="url(#card)" />
		<Circle cx="24" cy="32" r="6" fill="#fff" />
		<SvgText x="48" y="38" fill="#fff" fontSize="14" fontWeight="bold">SVG</SvgText>
	</Svg>
</Screen>
```

## Inline HTML `<svg>` and icon libraries

In any file where [HTML lowering](html-elements) runs, you can write standard lowercase `<svg>` markup directly without importing `Svg` or `Path`:

```svelte
<button class="flex-row items-center gap-2 text-zinc-900 dark:text-zinc-100">
	<svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2">
		<path d="M20 6 9 17l-5-5" />
	</svg>
	<span>Save</span>
</button>
```

To use an icon package such as `@lucide/svelte` from `node_modules` inside shared web and native components, add it to `lowerPackages` and `rasterizeSvgPackages` in `vite.config.ts`. Static monochrome icons (including `@lucide/svelte` v0 and v1) rasterize at build time into tinted `<RasterIcon>` images that inherit `currentColor` from the enclosing element's text color:

```ts
/// file: vite.config.ts
expoSvelte({
	css: 'src/routes/layout.css',
	lowerPackages: ['@lucide/svelte'],
	rasterizeSvgPackages: ['@lucide/svelte']
});
```

## Elements (`@expo-svelte/foreign/svg`)

When you need multi-color vectors, gradients, clip paths, or SVG documents via `react-native-svg`, import from `@expo-svelte/foreign/svg`:

| Kind | Components |
| --- | --- |
| Root | `Svg` |
| Shapes | `Rect`, `Circle`, `Ellipse`, `Line`, `Polygon`, `Polyline`, `Path` |
| Text | `SvgText`, `TSpan`, `TextPath` |
| Structure | `G`, `Defs`, `Use`, `Symbol`, `SvgImage`, `ForeignObject` |
| Paint | `SvgLinearGradient`, `RadialGradient`, `Stop`, `Pattern`, `Mask`, `ClipPath`, `SvgMarker` |
| Filters | `Filter`, `FeBlend`, `FeColorMatrix`, `FeComposite`, `FeDropShadow`, `FeFlood`, `FeGaussianBlur`, `FeMerge`, `FeMergeNode`, `FeOffset` |
| Documents | `SvgXml`, `SvgUri` |

`react-native-svg` calls its text and image elements `Text` and `Image`, which collide with [`Text`](text) and [`Image`](image); here they are `SvgText` and `SvgImage`, and `SvgLinearGradient` / `SvgMarker` avoid colliding with `LinearGradient` / `Marker` in [`@expo-svelte/foreign`](native-views). Inside a `SvgText` or `TextPath`, a string is a text span of its own and whitespace between elements counts as text, as in HTML.

## Drawing a document

`SvgXml` draws an SVG document from a string, and `SvgUri` from a URL, a file or a data URI:

```svelte
<script lang="ts">
	import { SvgXml } from '@expo-svelte/foreign/svg';

	const check = `<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5" fill="none" stroke="#191b1e" stroke-width="2"/></svg>`;
</script>

<SvgXml xml={check} width={24} height={24} />
```

Both take `onError` and a `fallback` snippet, shown when the document can't be drawn; `SvgUri` also calls `onLoad` once the document has loaded. Style sheets inside the document (`SvgCss`) aren't supported.

## The ref handle

An element's `ref` gets a handle with the library's geometry functions: `getBBox(options)`, `getTotalLength()`, `getPointAtLength(length)`, `isPointInFill({ x, y })`, `isPointInStroke({ x, y })`, `getCTM()` and `getScreenCTM()`. The results are plain objects. The `Svg`'s handle also has `toDataURL(callback, options)`, which renders the drawing to a base64 PNG.

```svelte
<script lang="ts">
	import { Path, Svg, type SvgHandle } from '@expo-svelte/foreign/svg';

	let length = $state(0);
</script>

<Svg width={100} height={40}>
	<Path d="M0 20 Q50 0 100 20" stroke="#000" fill="none" ref={(handle: SvgHandle | null) => { if (handle) length = handle.getTotalLength() ?? 0; }} />
</Svg>
```

## Animation

Wrap an `<Svg>` (or `<RasterIcon>`) in a `<View>` and drive transforms or opacity on the UI thread with [`createMotionValue` and `motionBind`](animation). For animated paths, progress rings, or scrubbed charts without `react-native-svg`, use `<native-canvas>` + `createCanvasCommands()` with `canvasProgress` / `canvasScrubX`.

## Touches

Elements take `onPress`, `onLongPress`, `onPressIn` and `onPressOut`. On Android, a tap on an `Svg` reaches JavaScript: a [`Pressable`](pressable) or a `View` with `onPress` around it presses (an icon-only button), and so does the `Svg`'s own `onPress`. A shape's own `onPress` doesn't run there: put it on the `Svg`, or on a `Pressable` around it. Inside a `Pressable`, a tap on a shape that has an `onPress` of its own presses the `Pressable`, not the shape. `pointerEvents="box-only"` is not needed for any of this.

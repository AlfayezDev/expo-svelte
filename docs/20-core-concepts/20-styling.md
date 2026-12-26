---
title: Styling
video: styling
---

There is no CSS engine on the device. Each component takes a `style` prop: a plain object with React Native's style keys, in camelCase, with numbers for sizes. If you'd rather write classes, Tailwind's included, `class` works too ([Classes](#classes)).

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { Text, View } from 'expo-svelte';
</script>

<View style={{ padding: 20, gap: 8, borderRadius: 16, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e5e5ea' }}>
	<Text style={{ fontSize: 20, fontWeight: '600' }}>A card</Text>
	<Text style={{ color: '#6c6c70' }}>Styled with a plain object.</Text>
</View>
```

## Style values

A style is a value like any other. Keep one in a constant, compute it with `$derived`, or combine several in an array: later entries win, and `false`, `null` and `undefined` are skipped.

```svelte
<script lang="ts">
	import { Pressable, Text } from 'expo-svelte';

	const card = { padding: 16, borderRadius: 12, borderWidth: 1, borderColor: '#e5e5ea' };
	let selected = $state(false);
</script>

<Pressable
	onPress={() => (selected = !selected)}
	accessibilityRole="button"
	accessibilityState={{ selected }}
	style={[card, selected && { borderColor: '#007aff', borderWidth: 3 }]}
>
	<Text>{selected ? 'Selected' : 'Not selected'}</Text>
</Pressable>
```

To share styles across screens, export the objects from a module in `src/lib`.

## Classes

`class` takes Tailwind's utilities and classes of your own. Expo Svelte compiles your CSS file to React Native styles when Vite starts: no CSS runs on the device, and a class becomes the same style object you'd write by hand. Without the setup below, `class` does nothing, and a warning in development says so.

```svelte
<View class="flex-row items-center gap-3 rounded-2xl bg-white p-4 dark:bg-zinc-900">
	<Text class="text-lg font-semibold text-zinc-900 dark:text-zinc-100">A card</Text>
</View>
```

### Set up classes

Install Tailwind, at the version Expo Svelte is made for:

```sh
pnpm add -D tailwindcss@4.3.5
```

Create the CSS file. A SvelteKit app can use the same file for its web pages, with Tailwind's Vite plugin:

```css
/// file: src/global.css
@import 'tailwindcss';
```

Give its path to `expoSvelte()` in `vite.config.ts`, and restart the dev server:

```ts
/// file: vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { expoSvelte } from 'expo-svelte/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit(), expoSvelte({ css: 'src/global.css' })]
});
```

There is nothing to import. Vite compiles the classes to `.expo-svelte/` when it starts, and again when you save a file under `src/` or the CSS file, and the screens that use them update in place. `expo-svelte css src/global.css` runs the same compile by hand.

### Writing classes

- `class` takes what it takes on a DOM element in Svelte: a string, an array or an object (`class={['card', selected && 'border-4']}`). On `View`, `Text`, `ScrollView`, `Image`, `ActivityIndicator` and `Pressable`, which a page compiles to native elements, `class:name={condition}` works too; Svelte allows no directive on other components, so write `class={{ name: condition }}` there.
- `dark:` follows the system's light or dark mode, whether your stylesheet uses `@media (prefers-color-scheme: dark)` or class-based dark selectors (`.dark`, `html.dark`, `:root.dark`, `[data-theme="dark"]`, and `@custom-variant dark (&:where(.dark, .dark *));`). Theme variables that differ between `:root` and `.dark` compile into light and dark rule pairs. Selector specificity follows CSS rules, even when `.dark` appears before `:root`.
- `rtl:` and `ltr:` (and `[dir="rtl"]` selectors) read `direction.current` reactively. Flipping direction at runtime updates only the views that carry a direction-dependent class.
- Breakpoints (`sm:`, `md:`, `max-md:`, ...) follow the window's width and re-evaluate when the device rotates. For a condition in script, `new MediaQuery('(min-width: 600px)')` from `svelte/reactivity` reads the same window and scheme ([Media queries](sveltekit-modules#media-queries)).
- Interactive states (`active:`, `disabled:`, `focus:`, `focus-visible:`) resolve on the native host without creating animated worklets. Inline `style` and `!important` keep their CSS cascade order over state classes, and `null` resets such as `disabled:shadow-none` clear the base property. On `<input>` and `<textarea>`, `readonly` sets `editable={false}` without activating `disabled:` styles, and `active:` on a plain `<div>` without a click handler does not make it steal touches.
- `placeholder:text-*` maps to `placeholderTextColor` on inputs. `truncate`, `line-clamp-*`, and `line-clamp-none` map to `numberOfLines` and `ellipsizeMode` on text, and propagate from a block `<div>` to its direct text and `<span>` children.
- `style` wins over the classes, as an inline style wins over a stylesheet on the web: `<View class="bg-zinc-400" style={{ backgroundColor: '#f97316' }} />` is orange.
- Layout is React Native's: `flex` doesn't make a row, because a view is already a flex column. Add `flex-row` for a row.
- Safe areas: `pt-[env(safe-area-inset-top)]` and the other `env(safe-area-inset-*)` values use the device's insets, the ones `<SafeAreaView>` adds.
- Line height and letter spacing in Tailwind's units (`leading-tight`, `tracking-wide`) are relative to the font size set on the same element, by a class (`text-lg`) or its `style`; with neither, to 14. A parent `Text`'s size isn't seen, so give the element its size.
- Tailwind finds the classes you use by reading your files under `src/`. A name built at run time (`` `bg-${color}-500` ``) isn't found: write each class in full.

Classes of your own go in the CSS file. Put them in Tailwind's `components` layer, so a utility next to one wins (`class="card border-4"`), as on the web. A class outside any layer wins over every utility.

```css
/// file: src/global.css
@layer components {
	.card {
		padding: 16px;
		border-radius: 12px;
		background-color: var(--color-white);

		@variant dark {
			background-color: var(--color-zinc-900);
		}
	}
}
```

Your theme works as on the web: `@theme { --color-brand: oklch(55% 0.2 260); }` gives `bg-brand`, `text-brand` and the rest.

### Filters

Tailwind v4 filter utilities (`blur-*`, `brightness-*`, `contrast-*`, `grayscale`, `hue-rotate-*`, `invert`, `saturate-*`, `sepia`, `drop-shadow-*`, and `filter-none`) and inline `filter:` strings compile to React Native's `filter` style array at build time. Multiple utilities on the same element compose across Tailwind's `--tw-*` filter slots, and `drop-shadow-red-500` overrides the color of `drop-shadow-sm`.

- On Android API 31+, filters build a native `RenderEffect` chain (`blur`, `dropShadow`, and a fused 4x5 `ColorMatrix` for color filters). On Android API 30 and earlier, color filters fall back to a hardware-layer `ColorMatrixColorFilter` while `blur` and `dropShadow` are ignored.
- On iOS, React Native 0.89 gates View filters behind its `enableSwiftUIBasedFilters` feature flag.

### What isn't supported

A class that has no native equivalent is left out, and using one prints why in development:

- States and structure: `hover:`, `group-*`, `peer-*`, `first:`, `space-*`, `divide-*` (hover and child/sibling combinator selectors).
- Layout and effects React Native doesn't have: `fixed` and `sticky` positions, `backdrop-blur` (use [`<BlurView>`](blur-view)), gradients (`bg-linear-*`, `from-*`), and percentage translations (`-translate-x-1/2`).
- `class` on `<Stack>`, `<Tabs>` and `<List>`, which take `style`. (`<svg>` supports `class` for sizing and `currentColor`.)

## Layout

Layout is flexbox, with a few differences from the web:

- `flexDirection` is `'column'` by default. Use `'row'` to lay children out side by side.
- Sizes are numbers in density-independent pixels: `width: 48`, not `'48px'`. Percentages are strings: `width: '50%'`.
- `flex: 1` makes a view take the space left in its parent. A screen's top view usually has it.
- `gap`, `rowGap` and `columnGap` space the children.
- `position: 'absolute'` with `top`, `right`, `bottom`, `left` places a view relative to its parent.

```svelte
<View style={{ flex: 1, padding: 16, gap: 12 }}>
	<View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
		<View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: '#007aff' }} />
		<Text style={{ flex: 1 }}>The text takes the rest of the row.</Text>
	</View>
</View>
```

React Native's [layout props](https://reactnative.dev/docs/layout-props) page lists every layout key.

## Text styles

Font, colour and alignment go on a [`Text`](text): `fontSize`, `fontWeight`, `fontFamily`, `color`, `lineHeight`, `textAlign`, `letterSpacing`. A `View` can't style the text inside it. A `Text` inside another `Text` inherits its style and can override parts of it:

```svelte
<Text style={{ fontSize: 16, color: '#3c3c43' }}>
	Plain words and <Text style={{ fontWeight: '700' }}>bold words</Text>.
</Text>
```

## Shadows, borders and transforms

- **Borders.** `borderWidth`, `borderColor`, `borderRadius`, and per side (`borderTopWidth`, `borderTopColor`, `borderTopLeftRadius`, ...). `borderStyle` is `solid`, `dashed` or `dotted`. A border with no colour is black, as in React Native.
- **Box shadows.** `boxShadow` takes a CSS string (`'0 0 0 1px #66666f, 0 10px 30px -10px rgba(9,9,11,0.18)'`) or an array of objects (`{ offsetX, offsetY, blurRadius, spreadDistance, color, inset }`). A view can have several, outside or `inset`, and they follow its `borderRadius`. A shadow outside the view is drawn even when the view has `overflow: 'hidden'`. Both platforms draw it as React Native does.
- **Platform shadows.** iOS draws a shadow from `shadowColor`, `shadowOffset`, `shadowOpacity` and `shadowRadius`. It follows the shape of the view itself, not of what is inside it, so put it on the view with the background. Android draws one from `elevation`. Set both. For soft shadows on Android that match iOS, use `boxShadow`, or [`ShadowedView`](native-views).
- **Transforms.** `transform: [{ rotate: '15deg' }, { scale: 1.2 }, { translateX: 8 }]` changes how a view is drawn without changing its layout. `transformOrigin` (`'top left'`, `'25% 75%'`, `'10px 20px'`, `['100%', 0, 0]`) is the point they turn about, the centre by default; an animation of the transform turns about it too. `opacity` fades it.

React Native's [View style props](https://reactnative.dev/docs/view-style-props) and [Text style props](https://reactnative.dev/docs/text-style-props) list every key.

## Light and dark mode

What you don't colour follows the app's light or dark mode on its own. A screen without a background takes the one of its stack, or of the screen it is in (a tab's screens look as the screen of the tab bar does), and when there is none, the system's: white or black on iOS (a modal or a sheet that takes the system's is a dark grey in the dark mode, as iOS draws them), Material's surface on Android. A transparent modal, and a screen inside one or inside a `<Modal transparent>`, has none. A `Text` or a `TextInput` without a colour has the system's text colour: black or white on iOS, Material's near-black or near-white on Android.

The mode is the app's, set by `userInterfaceStyle` in `app.json`. Expo's default is `"light"`: the app stays light whatever the system says. `"automatic"` follows the system, and `"dark"` stays dark. `expo-svelte init` writes `"automatic"` in the `app.json` it creates. The library's plugin applies it on Android too, where Expo leaves it to `expo-system-ui` (an app that has that package keeps its way).

Your own colours are yours to switch. `colorScheme.current` is `'light'` or `'dark'`, and anything that reads it (a template, a `$derived`, an `$effect`) updates when the user switches:

```svelte
<script lang="ts">
	import { colorScheme, Text, View } from 'expo-svelte';

	const dark = $derived(colorScheme.current === 'dark');
</script>

<View style={{ flex: 1, backgroundColor: dark ? '#000000' : '#f2f2f7' }}>
	<Text style={{ color: dark ? '#ffffff' : '#000000' }}>Follows the system.</Text>
</View>
```

`expo-svelte init` writes a small theme, `src/lib/theme.ts`, built on the same idea. Its `theme.colors` is the light or the dark palette:

```ts
/// file: src/lib/theme.ts
import { colorScheme } from 'expo-svelte';

const light = { background: '#f2f2f7', surface: '#ffffff', text: '#000000', secondaryText: '#6c6c70', accent: '#007aff', onAccent: '#ffffff' };
const dark: typeof light = { background: '#000000', surface: '#1c1c1e', text: '#ffffff', secondaryText: '#98989f', accent: '#0a84ff', onAccent: '#ffffff' };

export const theme = {
	get colors() {
		return colorScheme.current === 'dark' ? dark : light;
	}
};
```

Give the root stack your background (the screens of the stacks inside it, a tab's included, take it), and let the status bar pick light or dark icons:

```svelte
<!--- file: src/routes/+layout.mobile.svelte --->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Stack } from 'expo-svelte';
	import { theme } from '#lib/theme.ts';

	let { children }: { children: Snippet } = $props();
</script>

<Stack statusBar={{ style: 'auto' }} style={{ backgroundColor: theme.colors.background }}>
	{@render children()}
</Stack>
```

Then use `theme.colors` in your screens: `<Text style={{ color: theme.colors.text }}>`. Headers, tab bars, sheets and system controls ([`Switch`](switch), [`ActivityIndicator`](activity-indicator)) are the platform's and follow the system without help.

## Safe areas

The status bar, the camera cut-out and the home indicator cover the edges of the screen. A screen with a header is padded below it already. For content that reaches an edge, use [`SafeAreaView`](safe-area-view), or read the `insets` store ([Platform APIs](platform-apis)).

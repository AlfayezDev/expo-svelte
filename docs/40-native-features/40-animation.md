---
title: Animation
video: animation
---

Animations in Expo Svelte run on the native UI thread through the built-in C++20 `MotionGraph` engine (no Reanimated runtime, no worklets, and no JS thread hops per frame). You create motion values, drive them with timing, spring, decay, or sequence curves, and bind them directly onto native view properties, formatted text, or 2D canvas charts.

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		Pressable,
		Screen,
		Text,
		View,
		createMotionValue,
		motionBind,
		type MotionTargetLike
	} from 'expo-svelte';

	const x = createMotionValue(0);
	let right = $state(false);
	let boxRef = $state<MotionTargetLike | null>(null);

	function move() {
		right = !right;
		x.spring(right ? 160 : 0, { damping: 14, stiffness: 180 });
	}

	$effect(() => {
		const binding = boxRef ? motionBind(boxRef, { translateX: x }) : null;
		return () => binding?.dispose();
	});

	onDestroy(() => {
		x.dispose();
	});
</script>

<Screen title="Spring">
	<View
		ref={(handle) => {
			boxRef = handle as MotionTargetLike | null;
		}}
		style={{ width: 56, height: 56, borderRadius: 12, backgroundColor: '#0091ff' }}
	/>
	<Pressable onPress={move} accessibilityRole="button">
		<Text>Move</Text>
	</Pressable>
</Screen>
```

There are three parts:

- A **motion value** (`createMotionValue(initial)`) holds a scalar number on the native UI thread. Call `.set()`, `.timing()`, `.spring()`, `.decay()`, `.sequence()`, or `.cancel()` on it, and `.dispose()` when the component unmounts.
- **Derived nodes** (`motionInterp`, `motionAffine`, `motionClamp`, `motionAdd`, `motionSub`, `motionMul`, `motionDiv`, `motionMin`, `motionMax`, `motionAbs`, `motionStep`) build a pure DAG evaluated on the UI thread every frame.
- **Bindings** (`motionBind`, `motionBindText`, `motionBindScroll`, `motionBindKeyboard`) attach motion nodes to native views, scroll offsets, or keyboard frames without triggering JS re-renders or Yoga layout passes.

The native graph demand-allocates up to 2,048 nodes and 4,096 property bindings, and keeps zero allocations per frame once bound.

## Motion values and curves

```ts
const opacity = createMotionValue(1);
opacity.timing(0, { duration: 500, easing: 'cubicInOut' });
```

| Method | What it does |
| --- | --- |
| `value.set(v)` | Writes `v` immediately and cancels any running animation on the value. |
| `value.timing(to, { duration?, easing?, delay?, onFinish? })` | Moves to `to` along `'linear'`, `'cubicOut'`, `'cubicInOut'`, `'quadOut'`, or a cubic bezier `[x1, y1, x2, y2]`. |
| `value.spring(to, { stiffness?, damping?, mass?, velocity?, overshootClamping?, restDisplacementThreshold?, restSpeedThreshold?, onFinish? })` | Moves to `to` with spring physics. Omit `velocity` to inherit the value's current native velocity. |
| `value.decay({ velocity, deceleration?, clamp?, onFinish? })` | Decelerates from `velocity` with optional `[min, max]` clamping. |
| `value.sequence(steps, onFinish?)` | Runs an array of `{ kind: 'timing', ... }` and `{ kind: 'spring', ... }` steps in order on the UI thread. |
| `value.cancel()` | Stops the running animation at its current native value. |
| `value.dispose()` | Releases the native node slot. |

`onFinish(finished, value, finishedAtMs?)` runs back on the JS thread when a curve settles or is interrupted.

## Binding properties (`motionBind`)

`motionBind(target, bindings)` maps motion nodes onto any native view (`View`, `Text`, `Pressable`, `Image`, `native-canvas`, or lowered HTML elements):

- **Transforms and paint:** `opacity`, `translateX`, `translateY`, `scaleX`, `scaleY`, `scale`, `rotate`, `originX`, `originY`, `borderRadius`, `zIndex`, `pointerEvents`.
- **Colors:** `backgroundColor`, `borderColor`, `textColor` with `{ source, input, colors, extrapolate? }`.
- **Canvas scrubbing:** `canvasScrubX` and `canvasProgress` on `<native-canvas>` views built with `createCanvasCommands()`.
- **Layout properties:** `width`, `height`, `top`, `left` (prefer transforms over layout properties to keep frame times flat).

Each scalar binding accepts a node directly, a compact tuple `[node, inputRange, outputRange, extrapolate?]`, or an object `{ source, input?, output?, extrapolate?, extrapolateLeft?, extrapolateRight? }` where extrapolation is `'clamp'`, `'extend'`, or `'identity'`.

Calling `binding.dispose(true)` restores the view's committed base properties; `binding.dispose()` detaches while leaving the last drawn value in place.

## Driving an animation from state

Write targets from Svelte state into a motion value inside `$effect`:

```svelte
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Switch, View, createMotionValue, motionBind, type MotionTargetLike } from 'expo-svelte';

	let big = $state(false);
	const grow = createMotionValue(0);
	let boxRef = $state<MotionTargetLike | null>(null);

	$effect(() => {
		grow.timing(big ? 1 : 0, { duration: 250 });
	});

	$effect(() => {
		const binding = boxRef
			? motionBind(boxRef, {
					opacity: [grow, [0, 1], [0.5, 1]],
					scale: [grow, [0, 1], [1, 1.6]]
				})
			: null;
		return () => binding?.dispose();
	});

	onDestroy(() => {
		grow.dispose();
	});
</script>

<Switch value={big} onValueChange={(next) => (big = next)} accessibilityLabel="Big" />
<View
	ref={(handle) => {
		boxRef = handle as MotionTargetLike | null;
	}}
	style={{ width: 56, height: 56, backgroundColor: '#0091ff' }}
/>
```

## Zero-JS formatted text (`motionBindText`)

For live counters, sliders, and scrubbed chart readouts, `motionBindText(target, source, options)` formats numbers directly into native `Text` on the UI thread with zero JS commits and zero Yoga passes:

```ts
const binding = motionBindText(totalRef, scrubProgress, {
	scale: 3_600_000,
	offset: 50_000,
	step: 1000,
	decimals: 0,
	grouping: true,
	arabicDigits: true,
	suffix: ' ر.س'
});
```

Options include `decimals` (`0..6`), `grouping`, `groupingChar`, `decimalChar`, `arabicDigits` (Eastern Arabic-Indic numerals), `plusSign`, `scale`, `offset`, `min`/`max` clamp, `step` quantization, and UTF-8 `prefix`/`suffix` (up to 24 bytes each). Give the target `Text` an explicit `width`, `height`, and `fontVariant: ['tabular-nums']` so glyph widths stay steady without relayout. Active formatted text survives Dark Mode and Dynamic Type commits while picking up the updated font and color.

## Lazy press feedback (`createLazyMotionPress`)

Attaching eager motion values to every button or card in a large screen wastes node capacity while idle. `createLazyMotionPress(target, options)` allocates zero native nodes until `pressIn()` runs and releases them after `pressOut()` settles:

```ts
const press = createLazyMotionPress(() => cardRef, { pressedScale: 0.96 });
```

Wire `press.pressIn()` / `press.pressOut()` to `Pressable`'s `onPressIn` / `onPressOut`, and call `press.dispose()` on destroy.

## Scroll-driven motion and canvas scrubbing

Use `motionBindScroll(scrollTarget, value, { axis?, clampMax? })` to feed a `ScrollView` or `List` offset into a `MotionValue` on the UI thread, or use the higher-level `bindScrollDrive(scrollTarget, bindings)` with `scrollInterpolate`, `scrollColor`, `scrollSticky`, `scrollHide`, and `scrollThreshold`.

For interactive charts, pair `<native-canvas>` + `createCanvasCommands().scrubSeries(points, options)` with `motionBind(chartRef, { canvasScrubX: normalizedValue })` and `attachPanGesture(chartRef, { driveX: ... })` from [Gestures](gestures). The crosshair, active dot, and any `motionBindText` readouts stay at full display refresh rate with zero JS work during the drag.

## Keyboard motion

`motionBindKeyboard({ height, progress })` writes native IME keyboard height (dp) and open progress (`0..1`) directly into `MotionValue`s on the UI thread:

```ts
const kbProgress = createMotionValue(0);
const stop = motionBindKeyboard({ progress: kbProgress });
```

[`insets`](platform-apis#safe-area-and-keyboard) exposes the same measurements as reactive Svelte state once per keyboard transition.

## Occlusion auto-pause (`VisibilityState`)

Opaque modals and offscreen views mark their covered subtrees occluded in `MotionGraph` so looping animations pause their native frame callbacks until visible again. You can also control tag visibility explicitly with `motionSetTagVisibility(target, VisibilityState.Occluded)` (`Visible`, `Offscreen`, `Occluded`, `Background`).

## Svelte transitions

Svelte's `transition:`, `in:`, `out:`, and `animate:` directives work on HTML elements with `svelte/transition` and `svelte/animate`:

```svelte
<script>
	import { fade, fly } from 'svelte/transition';
	import { flip } from 'svelte/animate';

	let open = $state(false);
	let items = $state([1, 2, 3]);
</script>

{#if open}
	<div in:fly={{ y: 24 }} out:fade>
		<p>Hello</p>
	</div>
{/if}

<ul>
	{#each items as item (item)}
		<li animate:flip={{ duration: 250 }}>{item}</li>
	{/each}
</ul>
```

Svelte computes the frames as on the web and the Direct Engine plays opacity, transforms, border radius, background color, and border color tracks on the UI thread (`armNativeFlip` drives single-commit native FLIP). Write directives on HTML elements (`div`, `p`, `li`, `button`, `img`) rather than components so `svelte-check` accepts them. `filter` and SVG stroke properties are skipped on native, and transitions that only define `tick` run on the JavaScript thread.

## Telemetry and dev tripwires

Use `inspectEngineTelemetry()` and `resetEngineTelemetry()` to read zero-allocation commit and motion counters (visited slots, Yoga microseconds, relayout boundaries hit, paint-only text updates, lazy culled slots, active motion nodes/bindings, occluded paused animations). In development or QA harnesses, `enablePerfTripwires(config)` flags Yoga budget overruns, full-tree sweeps, layout-property animations, high motion-pool utilization, and eager hidden subtrees.

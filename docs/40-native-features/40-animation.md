---
title: Animation
video: animation
---

Animations in Expo Svelte run on the UI thread inside the native engine's `MotionGraph`, so they stay smooth while JavaScript is busy. There is no Reanimated runtime and no `'worklet'` compiler pass. You make a motion value, drive it with a curve, and bind it to a view, a text node, or a canvas.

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
		type HostHandle
	} from 'expo-svelte';

	const x = createMotionValue(0);
	let right = $state(false);
	let box = $state<HostHandle | null>(null);

	function move() {
		right = !right;
		x.spring(right ? 160 : 0, { damping: 14, stiffness: 180 });
	}

	$effect(() => {
		const binding = box ? motionBind(box, { translateX: x }) : null;
		return () => binding?.dispose();
	});

	onDestroy(() => x.dispose());
</script>

<Screen title="Spring">
	<View
		ref={(handle) => (box = handle)}
		style={{ width: 56, height: 56, borderRadius: 12, backgroundColor: '#0091ff' }}
	/>
	<Pressable onPress={move} accessibilityRole="button">
		<Text>Move</Text>
	</Pressable>
</Screen>
```

A motion setup has three pieces:

- A **motion value** (`createMotionValue(initial)`) holds a number on the UI thread. Call `.set()`, `.timing()`, `.spring()`, `.decay()`, `.sequence()`, or `.cancel()` on it, and call `.dispose()` when the component unmounts.
- **Derived nodes** (`motionInterp`, `motionAffine`, `motionClamp`, `motionAdd`, `motionSub`, `motionMul`, `motionDiv`, `motionMin`, `motionMax`, `motionAbs`, `motionStep`) combine motion values into a graph that updates every frame on the UI thread.
- **Bindings** (`motionBind`, `motionBindText`, `motionBindScroll`, `motionBindKeyboard`) connect those nodes to native views, scroll offsets, or the keyboard without triggering Svelte re-renders or Yoga layout passes.

The graph grows on demand up to 2,048 nodes and 4,096 bindings, and does no allocations per frame once bound.

## Curves

```ts
const opacity = createMotionValue(1);
opacity.timing(0, { duration: 500, easing: 'cubicInOut' });
```

| Method | What it does |
| --- | --- |
| `value.set(v)` | Jumps to `v` and cancels any running animation on the value. |
| `value.timing(to, { duration?, easing?, delay?, onFinish? })` | Moves to `to` along `'linear'`, `'cubicOut'`, `'cubicInOut'`, `'quadOut'`, or a cubic bezier `[x1, y1, x2, y2]`. |
| `value.spring(to, { stiffness?, damping?, mass?, velocity?, overshootClamping?, restDisplacementThreshold?, restSpeedThreshold?, onFinish? })` | Moves to `to` with spring physics. Leave `velocity` out to inherit the current velocity from the UI thread. |
| `value.decay({ velocity, deceleration?, clamp?, onFinish? })` | Coasts from `velocity` to a stop, with optional `[min, max]` bounds. |
| `value.sequence(steps, onFinish?)` | Plays an array of `{ kind: 'timing', ... }` and `{ kind: 'spring', ... }` steps one after another. |
| `value.cancel()` | Stops the running animation where it is. |
| `value.dispose()` | Frees the native node slot. |

`onFinish(finished, value, finishedAtMs?)` runs back on the JavaScript thread when a curve settles or is interrupted.

## Binding view properties

`motionBind(target, bindings)` attaches motion nodes to any native view (`View`, `Text`, `Pressable`, `Image`, `native-canvas`, or a lowered HTML element).

It handles transform and paint properties (`opacity`, `translateX`, `translateY`, `scaleX`, `scaleY`, `scale`, `rotate`, `originX`, `originY`, `borderRadius`, `zIndex`, `pointerEvents`), colours (`backgroundColor`, `borderColor`, `textColor`, written as `{ source, input, colors, extrapolate? }`), canvas progress (`canvasScrubX`, `canvasProgress`), and layout box properties (`width`, `height`, `top`, `left`). Stick to transforms and opacity when you can; animating layout boxes forces a layout pass every frame.

Each scalar binding accepts a node on its own, a short tuple `[node, inputRange, outputRange, extrapolate?]`, or `{ source, input?, output?, extrapolate?, extrapolateLeft?, extrapolateRight? }`. Extrapolation is `'clamp'`, `'extend'`, or `'identity'`.

`binding.dispose(true)` puts the view's committed style back. `binding.dispose()` detaches while leaving the last drawn value in place.

## Driving motion from state

Read Svelte state in an `$effect` and write the new target into a motion value:

```svelte
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Switch, View, createMotionValue, motionBind, type HostHandle } from 'expo-svelte';

	let big = $state(false);
	const grow = createMotionValue(0);
	let box = $state<HostHandle | null>(null);

	$effect(() => {
		grow.timing(big ? 1 : 0, { duration: 250 });
	});

	$effect(() => {
		const binding = box
			? motionBind(box, {
					opacity: [grow, [0, 1], [0.5, 1]],
					scale: [grow, [0, 1], [1, 1.6]]
				})
			: null;
		return () => binding?.dispose();
	});

	onDestroy(() => grow.dispose());
</script>

<Switch value={big} onValueChange={(next) => (big = next)} accessibilityLabel="Big" />
<View ref={(handle) => (box = handle)} style={{ width: 56, height: 56, backgroundColor: '#0091ff' }} />
```

## Live numeric text

Updating a `<Text>` node through `$state` on every frame of a slider or chart scrub wakes JavaScript and runs layout on every tick. `motionBindText(target, source, options)` formats the number on the UI thread instead:

```ts
const binding = motionBindText(totalText, scrubProgress, {
	scale: 3_600_000,
	offset: 50_000,
	step: 1000,
	decimals: 0,
	grouping: true,
	arabicDigits: true,
	suffix: ' ر.س'
});
```

It supports `decimals` (`0..6`), `grouping`, `groupingChar`, `decimalChar`, `arabicDigits` (Eastern Arabic-Indic digits), `plusSign`, `scale`, `offset`, `min`/`max` clamp, `step` quantization, and UTF-8 `prefix`/`suffix` up to 24 bytes each. Give the `<Text>` an explicit `width`, `height`, and `fontVariant: ['tabular-nums']` so changing digits never shift the box. If Dark Mode or Dynamic Type commits while a formatted string is active, the view keeps the live text and picks up the new font and ink.

## Lazy press feedback

If a screen has fifty cards or buttons, creating a motion value for each one up front wastes native slots while nothing is pressed. `createLazyMotionPress(target, options)` holds zero native nodes while idle, binds on `pressIn()`, and releases once `pressOut()` settles:

```ts
const press = createLazyMotionPress(() => card, { pressedScale: 0.96 });
```

Hook `press.pressIn()` and `press.pressOut()` to `Pressable`'s `onPressIn` and `onPressOut`, and call `press.dispose()` on unmount.

## Scroll motion and chart scrubbing

`motionBindScroll(scrollTarget, value, { axis?, clampMax? })` writes a `ScrollView` or `List` offset into a `MotionValue` on the UI thread. Combine it with `motionInterp`, `motionClamp`, `motionStep`, and `motionBind` to build collapsing headers, sticky bars, and scroll-linked reveals without waking JavaScript.

Interactive charts can stay on the UI thread too. Draw the series into a `<native-canvas>` with `createCanvasCommands().scrubSeries(points, options)`, bind `{ canvasScrubX: normalizedValue }`, and drive `normalizedValue` from `attachPanGesture` ([Gestures](gestures)). The crosshair, active dot, and any `motionBindText` readouts move at screen refresh rate without waking JavaScript during the drag.

## Keyboard motion

`motionBindKeyboard({ height, progress })` writes the keyboard's height in dp and open progress (`0..1`) into `MotionValue`s as the keyboard moves:

```ts
const kbProgress = createMotionValue(0);
const stop = motionBindKeyboard({ progress: kbProgress });
```

[`insets`](platform-apis#safe-area-and-keyboard) exposes the same numbers as reactive state once per transition.

## Pausing occluded work

Opaque modals and offscreen views mark covered subtrees occluded in `MotionGraph` so looping animations stop ticking until the views are visible again. You can also set a view's state yourself with `motionSetTagVisibility(target, VisibilityState.Occluded)` (`Visible`, `Offscreen`, `Occluded`, `Background`).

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

Svelte works out the frames as on the web, and the native engine plays opacity, transforms, border radius, background colour, and border colour tracks on the UI thread (`armNativeFlip` handles `animate:flip` in a single commit). Put directives on HTML elements (`div`, `p`, `li`, `button`, `img`) rather than components so `svelte-check` accepts them. `filter` and SVG stroke properties are skipped on native, and transitions that only define `tick` run on the JavaScript thread.

## Telemetry and perf tripwires

`inspectEngineTelemetry()` reads the latest commit and motion counters from the native engine without allocating: visited slots, Yoga microseconds, relayout boundaries hit, paint-only text updates, lazy culled slots, active motion nodes and bindings, and paused occluded animations. Call `resetEngineTelemetry()` to clear rolling peaks.

In development or QA runs, `enablePerfTripwires(config)` flags commits that exceed a Yoga budget, sweep too much of a large tree on a small edit, animate layout properties, approach motion pool limits, or leave hidden subtrees mounted eagerly.

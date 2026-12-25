---
title: Gestures
video: gestures
---

Drags, pinches, taps, long presses, and swipeable rows are recognised directly on the native UI thread by the Direct Engine gesture host (`GestureArenaCore` on Android and iOS, with no `react-native-gesture-handler` dependency and no wrapper root view). Gestures can drive [`MotionValue`](animation)s directly on the UI thread and report lifecycle callbacks back to JavaScript.

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		Screen,
		View,
		attachPanGesture,
		createMotionValue,
		motionBind,
		type MotionTargetLike
	} from 'expo-svelte';

	const x = createMotionValue(0);
	const y = createMotionValue(0);
	let boxRef = $state<MotionTargetLike | null>(null);

	$effect(() => {
		if (!boxRef) return;
		const binding = motionBind(boxRef, { translateX: x, translateY: y });
		const pan = attachPanGesture(boxRef, {
			driveX: { value: x },
			driveY: { value: y },
			onEnd() {
				x.spring(0);
				y.spring(0);
			},
			onCancel() {
				x.spring(0);
				y.spring(0);
			}
		});
		return () => {
			pan.dispose();
			binding.dispose();
		};
	});

	onDestroy(() => {
		x.dispose();
		y.dispose();
	});
</script>

<Screen title="Drag">
	<View
		ref={(handle) => {
			boxRef = handle as MotionTargetLike | null;
		}}
		style={{ width: 96, height: 96, borderRadius: 16, backgroundColor: '#0091ff' }}
	/>
</Screen>
```

The box tracks the finger on the UI thread with zero JS work during the drag, then springs back on release. For a plain tap, use [`Pressable`](pressable) instead: it is simpler and accessible by default.

## Recognizers

All four native recognizers attach to a view ref (or raw native tag) and return a `NativeGestureHandle` with `setEnabled(boolean)` and `dispose()`:

| Function | Recognises | Key options |
| --- | --- | --- |
| `attachPanGesture(target, config)` | Single or multi-finger drag. | `activeOffsetX`/`Y`, `failOffsetX`/`Y`, `minDistance`, `maxPointers`, `edge`, `onlyWhenScrollTop`, `driveX`/`driveY`, `arm`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |
| `attachPinchGesture(target, config)` | Two-finger pinch scale and focal point. | `scaleValue`, `focalXValue`, `focalYValue`, `minScale`, `maxScale`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |
| `attachTapGesture(target, config)` | Single or multi-tap. | `numberOfTaps`, `maxDurationMs`, `maxDistanceDp`, `onEnd`. |
| `attachLongPressGesture(target, config)` | Press held past a threshold. | `minDurationMs`, `maxDistanceDp`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |

Calls batch automatically onto the microtask queue; call `flushGestures()` only when you need an immediate synchronous flush.

## Driving motion on the UI thread

`driveX` and `driveY` on `attachPanGesture` (and `scaleValue` / `focalXValue` / `focalYValue` on `attachPinchGesture`) write straight into `MotionValue`s on the UI thread without waking JavaScript on every move event:

- `mode: 'absolute'` (default): writes scaled translation directly.
- `mode: 'addStart'`: adds translation to the value's position at gesture start (ideal for sliders and chart scrubbers).
- `mode: 'rubber'`: applies rubber-band resistance past `rubberLinearEnd` using `rubberFactor`.

Each drive config also accepts `scale`, `min`, and `max`. Use `arm: { value?, threshold, disarmThreshold? }` for pull-to-action hysteresis without JS move events. Leave `emitUpdates` off unless your JS callback actually needs per-frame coordinates.

## Directional arbitration with scroll views

Pass `activeOffsetX` / `failOffsetY` (or vice versa) as `[minNeg, maxPos]` dp tuples (`NaN` leaves one side unbounded) so horizontal pans win cleanly over vertical `ScrollView`s and `List`s:

```ts
attachPanGesture(chartRef, {
	activeOffsetX: [-2, 2],
	driveX: { value: scrubPx, mode: 'addStart', min: 0, max: chartWidth }
});
```

Set `onlyWhenScrollTop: true` for pull-down gestures nested inside a scroll container, or `edge: { side: 'left' | 'right', zoneDp }` for screen-edge drags.

## Swipeable rows (`SwipeRow`)

For list rows with left/right action trays or pull-to-trigger actions, use the built-in `SwipeRow` component backed by C++20 `SwipeRowCore` (`EngineSwipeRow` on Android and `DirectSwipeRowView` on iOS). It arbitrates against vertical scrolling natively and snaps back cleanly on closing flicks.

## Callbacks and Svelte state

Lifecycle callbacks (`onActive`, `onUpdate`, `onEnd`, `onCancel`) run as ordinary JavaScript functions on the JS thread, so they can read and mutate Svelte `$state` directly without worklet wrappers:

```ts
let held = $state(0);

attachLongPressGesture(holdRef, {
	minDurationMs: 600,
	onActive() {
		held += 1;
	}
});
```

Each callback receives a `NativeGestureEvent` with `target`, `gestureId`, `phase` (`GESTURE_PHASE_ACTIVE`, `GESTURE_PHASE_UPDATE`, `GESTURE_PHASE_END`, `GESTURE_PHASE_CANCEL`), `translationX`/`Y`, `velocityX`/`Y`, `x`/`y`, `scale`, and `absoluteY`.

## Accessibility

A screen reader cannot perform a drag, pinch, or swipe. Give every gesture an accessible alternative such as a button or `accessibilityActions` on the view:

```svelte
<View
	ref={(handle) => {
		holdRef = handle as MotionTargetLike | null;
	}}
	accessible
	accessibilityRole="button"
	accessibilityLabel="Hold me"
	accessibilityActions={[{ name: 'activate', label: 'Count a hold' }]}
	onAccessibilityAction={() => {
		held += 1;
	}}
/>
```

A swipeable row needs a delete button or accessibility action; a carousel needs next and previous actions.

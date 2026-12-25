---
title: Gestures
video: gestures
---

Drags, pinches, taps, long presses, and swipeable rows are recognised on the UI thread by the native engine's gesture host (`GestureArenaCore` on Android and iOS). You don't install `react-native-gesture-handler` and you don't wrap the app in a gesture root view. A gesture can drive [`MotionValue`](animation)s on the UI thread and report lifecycle events back to JavaScript.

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
		type HostHandle
	} from 'expo-svelte';

	const x = createMotionValue(0);
	const y = createMotionValue(0);
	let box = $state<HostHandle | null>(null);

	$effect(() => {
		if (!box) return;
		const binding = motionBind(box, { translateX: x, translateY: y });
		const pan = attachPanGesture(box, {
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
		ref={(handle) => (box = handle)}
		style={{ width: 96, height: 96, borderRadius: 16, backgroundColor: '#0091ff' }}
	/>
</Screen>
```

The box follows the finger without waking JavaScript during the drag, then springs back when you let go. For a plain tap, use [`Pressable`](pressable) instead: it is simpler and accessible by default.

## Recognisers

Each function attaches to a view ref (or raw native tag) and returns a `NativeGestureHandle` with `setEnabled(boolean)` and `dispose()`:

| Function | Recognises | Key options |
| --- | --- | --- |
| `attachPanGesture(target, config)` | Single or multi-finger drag. | `activeOffsetX`/`Y`, `failOffsetX`/`Y`, `minDistance`, `maxPointers`, `edge`, `onlyWhenScrollTop`, `driveX`/`driveY`, `arm`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |
| `attachPinchGesture(target, config)` | Two-finger pinch scale and focal point. | `scaleValue`, `focalXValue`, `focalYValue`, `minScale`, `maxScale`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |
| `attachTapGesture(target, config)` | Single or multi-tap. | `numberOfTaps`, `maxDurationMs`, `maxDistanceDp`, `onEnd`. |
| `attachLongPressGesture(target, config)` | Press held past a duration threshold. | `minDurationMs`, `maxDistanceDp`, `emitUpdates`, `onActive`/`onUpdate`/`onEnd`/`onCancel`. |

Gesture commands batch on the microtask queue. Call `flushGestures()` only when you need them flushed synchronously before the next line runs.

## Driving motion on the UI thread

`driveX` and `driveY` on `attachPanGesture` (and `scaleValue`, `focalXValue`, `focalYValue` on `attachPinchGesture`) write into `MotionValue`s on the UI thread so JavaScript stays asleep while the finger moves:

- `mode: 'absolute'` (default) writes the scaled translation.
- `mode: 'addStart'` adds the translation to the value's position when the drag began (sliders and chart scrubbers use this).
- `mode: 'rubber'` adds rubber-band resistance past `rubberLinearEnd` using `rubberFactor`.

Each drive config also takes `scale`, `min`, and `max`. Use `arm: { value?, threshold, disarmThreshold? }` for pull-to-action hysteresis without JS move events. Leave `emitUpdates` off unless your JavaScript callback actually needs every move coordinate.

## Working with scroll views

Pass `activeOffsetX` and `failOffsetY` (or the reverse) as `[minNeg, maxPos]` dp pairs (`NaN` leaves a side unbounded) so horizontal pans take over without fighting a vertical `ScrollView` or `List`:

```ts
attachPanGesture(chart, {
	activeOffsetX: [-2, 2],
	driveX: { value: scrubPx, mode: 'addStart', min: 0, max: chartWidth }
});
```

Set `onlyWhenScrollTop: true` for pull-down gestures inside a scrollable view, or `edge: { side: 'left' | 'right', zoneDp }` for screen-edge drags.

## Swipeable rows

For list rows with left or right action trays, or pull-to-trigger actions, use `SwipeRow`. It runs on `SwipeRowCore` (`EngineSwipeRow` on Android, `DirectSwipeRowView` on iOS), negotiates with vertical scroll views in native code, and snaps closed when a closing flick overshoots zero.

## Callbacks and Svelte state

`onActive`, `onUpdate`, `onEnd`, and `onCancel` are ordinary JavaScript functions, so they can read and write Svelte `$state` with no worklet boundary:

```ts
let held = $state(0);

attachLongPressGesture(holdBox, {
	minDurationMs: 600,
	onActive() {
		held += 1;
	}
});
```

Each callback gets a `NativeGestureEvent` with `target`, `gestureId`, `phase` (`GESTURE_PHASE_ACTIVE`, `GESTURE_PHASE_UPDATE`, `GESTURE_PHASE_END`, `GESTURE_PHASE_CANCEL`), `translationX`/`Y`, `velocityX`/`Y`, `x`/`y`, `scale`, and `absoluteY`.

## Accessibility

A screen reader cannot drag, pinch, or swipe. Give anything a gesture does a second way in: a button, or `accessibilityActions` on the view:

```svelte
<View
	ref={(handle) => (holdBox = handle)}
	accessible
	accessibilityRole="button"
	accessibilityLabel="Hold me"
	accessibilityActions={[{ name: 'activate', label: 'Count a hold' }]}
	onAccessibilityAction={() => {
		held += 1;
	}}
/>
```

A swipeable row needs a delete button or an accessibility action. A carousel needs next and previous.

<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachPanGesture, createMotionValue, motionBind,
    type MotionTargetLike,
  } from "expo-svelte";
  import { text, theme } from "#lib/theme.svelte.ts";

  // A row that is deleted by swiping it left. One native Pan gesture drives the MotionValue directly on the UI thread,
  // and past 100 pt on release asks the screen to remove the row; otherwise it springs back.
  // The row must not be the only way to delete: `accessibilityActions` gives screen readers a "Delete" action.
  let { label, onDelete }: { label: string; onDelete: () => void } = $props();
  const x = createMotionValue(0);
  const remove = () => onDelete();
  let removal: ReturnType<typeof setTimeout> | undefined;
  let card = $state<MotionTargetLike | null>(null);
  /** Swipes the row away by itself, the way a finger would: the demo (`#lib/demo.ts`) of the Gestures screen uses it. */
  export function swipeAway() {
    x.timing(-160, { duration: 350 });
    removal = setTimeout(remove, 400);
  }
  $effect(() => {
    if (!card) return;
    const binding = motionBind(card, { translateX: x });
    const pan = attachPanGesture(card, {
      activeOffsetX: [-10, 10], // a horizontal move starts the swipe ...
      failOffsetY: [-10, 10], // ... a vertical one is the page scrolling
      driveX: { value: x, max: 0 },
      onEnd(event) {
        if (event.translationX < -100) remove();
        else x.spring(0);
      },
      onCancel() {
        x.spring(0);
      },
    });
    return () => {
      pan.dispose();
      binding.dispose();
    };
  });
  onDestroy(() => {
    clearTimeout(removal);
    x.dispose();
  });
</script>

<View style={{ height: 52, borderRadius: 10, overflow: "hidden", backgroundColor: theme.colors.danger, justifyContent: "center", alignItems: "flex-end", paddingRight: 16 }}>
  <Text style={{ color: theme.colors.onAccent, fontWeight: "600" }}>Delete</Text>
  <View
    ref={(handle) => { card = handle as MotionTargetLike | null; }}
    accessible
    accessibilityLabel={label}
    accessibilityActions={[{ name: "delete", label: "Delete" }]}
    onAccessibilityAction={() => onDelete()}
    style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, justifyContent: "center", paddingHorizontal: 16, backgroundColor: theme.colors.surface }}
  >
    <Text style={text.body}>{label}</Text>
  </View>
</View>

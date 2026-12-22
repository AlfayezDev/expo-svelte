<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { View } from "expo-svelte/core";
  import { createMotionValue, motionBind, type MotionTargetLike, type MotionValue } from "expo-svelte";

  let { id, animated = true, variant = "default", completions, mounted, removed }: {
    id: number;
    animated?: boolean;
    /** `square` drops the rounded corners; `translate` animates only translateY; `css` runs the same motion on the native motion graph. */
    variant?: "default" | "square" | "translate" | "css";
    completions: MotionValue;
    mounted: (id: number, value: MotionValue | null) => void;
    removed: (id: number) => void;
  } = $props();
  const translateOnly = untrack(() => variant) === "translate";
  const isAnimated = untrack(() => animated);
  const position = isAnimated ? createMotionValue(0) : null;
  const completed = untrack(() => completions);
  const tileStyle = { width: 32, height: 32, borderRadius: untrack(() => variant) === "square" ? 0 : 7, backgroundColor: "#3685ff" };
  let tileRef = $state<MotionTargetLike | null>(null);
  let alive = true;

  function runCycle() {
    if (!alive || !position) return;
    position.sequence(
      [{ kind: "timing", toValue: 1, duration: 400, easing: "linear" }, { kind: "timing", toValue: 0, duration: 400, easing: "linear" }],
      (finished) => {
        if (!finished || !alive) return;
        completed.set(completed.value + 1);
        runCycle();
      },
    );
  }

  $effect(() => {
    if (!tileRef || !position) return;
    const binding = translateOnly
      ? motionBind(tileRef, { translateY: [position, [0, 1], [0, 10]] })
      : motionBind(tileRef, {
          opacity: [position, [0, 1], [0.3, 1]],
          translateY: [position, [0, 1], [0, 10]],
          scale: [position, [0, 1], [0.7, 1]],
        });
    return () => binding.dispose();
  });

  onMount(() => {
    const key = id;
    mounted(key, position);
    runCycle();
    return () => removed(key);
  });
  onDestroy(() => {
    alive = false;
    position?.dispose();
  });
</script>

{#if position}
  <View ref={(handle) => { tileRef = handle as MotionTargetLike | null; }} accessibilityLabel={`Stress tile ${id}`} style={tileStyle} />
{:else}
  <View accessibilityLabel={`Static tile ${id}`} style={tileStyle} />
{/if}

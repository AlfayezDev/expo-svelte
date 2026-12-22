<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    View, attachLongPressGesture, attachPanGesture, attachTapGesture, createMotionValue, type MotionTargetLike,
  } from "expo-svelte";

  /** The view `gestures-churn` mounts and unmounts: three native Direct Engine gestures attached and disposed together. */
  let { js, mounted, unmounted }: { js: boolean; mounted: () => void; unmounted: () => void } = $props();
  // svelte-ignore state_referenced_locally
  const onJs = js;
  const hits = createMotionValue(0);
  let targetRef = $state<MotionTargetLike | null>(null);

  $effect(() => {
    if (!targetRef) return;
    const pan = attachPanGesture(targetRef, { driveX: onJs ? undefined : { value: hits } });
    const tap = attachTapGesture(targetRef, { onEnd() { hits.set(hits.value + 1); } });
    const lp = attachLongPressGesture(targetRef, { onActive() { hits.set(hits.value + 1); } });
    return () => { pan.dispose(); tap.dispose(); lp.dispose(); };
  });
  onMount(() => { mounted(); });
  onDestroy(() => { hits.dispose(); unmounted(); });
</script>

<View ref={(handle) => { targetRef = handle as MotionTargetLike | null; }} collapsable={false} style={{ width: 60, height: 60, borderRadius: 8, backgroundColor: onJs ? "#d9534f" : "#3685ff" }} />

<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachPinchGesture, createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-pinch-rotate`: Direct Engine Pinch gesture driving a `MotionValue` on the UI thread.
   */
  let { session, probe }: { session: Session; probe: Probe } = $props();

  const scale = createMotionValue(1);
  let savedScale = 1;
  let targetRef = $state<MotionTargetLike | null>(null);

  $effect(() => {
    if (!targetRef) return;
    const binding = motionBind(targetRef, { scale });
    const pinch = attachPinchGesture(targetRef, {
      scaleValue: scale,
      onActive() {
        session.count("pinch", "begin", true);
        session.count("pinch", "start", true);
      },
      onEnd(event) {
        savedScale = savedScale * (event.scale || 1);
        scale.set(savedScale);
        session.mark("scale", savedScale);
        session.mark("rotationDeg", 0);
        session.count("pinch", "end", true);
        session.count("pinch", "finalize", true);
      },
      onCancel() {
        session.count("pinch", "end", false);
        session.count("pinch", "finalize", false);
      },
    });
    return () => { pinch.dispose(); binding.dispose(); };
  });
  onDestroy(() => { scale.dispose(); });
</script>

<View style={{ gap: 12, padding: 16 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Pinch the square</Text>
  <View {...probe("target")} style={{ height: 320, alignItems: "center", justifyContent: "center" }}>
    <View collapsable={false} ref={(handle) => { targetRef = handle as MotionTargetLike | null; }} testID="gesture.target.moving"
      style={{ width: 120, height: 120, borderRadius: 14, backgroundColor: "#3685ff" }} />
  </View>
</View>

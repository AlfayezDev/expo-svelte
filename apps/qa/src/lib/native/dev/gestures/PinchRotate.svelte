<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachPinchGesture, attachRotationGesture, createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-pinch-rotate`: concurrent Direct Engine Pinch + Rotation gestures driving `MotionValue`s on the UI thread.
   */
  let { session, probe }: { session: Session; probe: Probe } = $props();

  const scale = createMotionValue(1);
  const rotate = createMotionValue(0);
  let savedScale = 1;
  let savedRotationDeg = 0;
  let pinchActive = false;
  let rotationActive = false;
  let maxActive = 0;
  let targetRef = $state<MotionTargetLike | null>(null);

  function syncActive() {
    const activeCount = (pinchActive ? 1 : 0) + (rotationActive ? 1 : 0);
    if (activeCount > maxActive) {
      maxActive = activeCount;
      session.mark("maxActive", maxActive);
    }
  }

  $effect(() => {
    if (!targetRef) return;
    const binding = motionBind(targetRef, { scale, rotate });
    const pinch = attachPinchGesture(targetRef, {
      scaleValue: scale,
      onBegin() {
        session.count("pinch", "begin", true);
      },
      onActive() {
        pinchActive = true;
        syncActive();
        session.count("pinch", "start", true);
      },
      onEnd(event) {
        pinchActive = false;
        savedScale = savedScale * (event.scale || 1);
        scale.set(savedScale);
        session.mark("scale", savedScale);
        session.count("pinch", "end", true);
        session.count("pinch", "finalize", true);
      },
      onCancel() {
        pinchActive = false;
        session.count("pinch", "end", false);
        session.count("pinch", "finalize", false);
      },
    });
    const rotation = attachRotationGesture(targetRef, {
      rotationValue: rotate,
      onBegin() {
        session.count("rotation", "begin", true);
      },
      onActive() {
        rotationActive = true;
        syncActive();
        session.count("rotation", "start", true);
      },
      onEnd(event) {
        rotationActive = false;
        savedRotationDeg = savedRotationDeg + (event.rotationDeg || 0);
        rotate.set(savedRotationDeg);
        session.mark("rotationDeg", savedRotationDeg);
        session.count("rotation", "end", true);
        session.count("rotation", "finalize", true);
      },
      onCancel() {
        rotationActive = false;
        session.count("rotation", "end", false);
        session.count("rotation", "finalize", false);
      },
    });
    return () => { pinch.dispose(); rotation.dispose(); binding.dispose(); };
  });
  onDestroy(() => { scale.dispose(); rotate.dispose(); });
</script>

<View style={{ gap: 12, padding: 16 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Pinch and rotate the square</Text>
  <View {...probe("target")} style={{ height: 320, alignItems: "center", justifyContent: "center" }}>
    <View collapsable={false} ref={(handle) => { targetRef = handle as MotionTargetLike | null; }} testID="gesture.target.moving"
      style={{ width: 120, height: 120, borderRadius: 14, backgroundColor: "#3685ff" }} />
  </View>
</View>

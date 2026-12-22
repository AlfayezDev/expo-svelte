<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachPanGesture, createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-box`: one draggable box using Direct Engine native Pan gesture + MotionValue with a spring on release.
   */
  let { session, probe, js }: { session: Session; probe: Probe; js: boolean } = $props();
  // svelte-ignore state_referenced_locally
  const onJs = js;

  const tx = createMotionValue(0);
  const ty = createMotionValue(0);
  let movingRef = $state<MotionTargetLike | null>(null);
  let updates = 0;
  let peakX = 0;
  let peakY = 0;

  $effect(() => {
    if (!movingRef) return;
    const binding = motionBind(movingRef, { translateX: tx, translateY: ty });
    const pan = attachPanGesture(movingRef, {
      emitUpdates: true,
      driveX: onJs ? undefined : { value: tx },
      driveY: onJs ? undefined : { value: ty },
      onActive() {
        updates = 0; peakX = 0; peakY = 0;
        session.count("pan", "begin", true);
        session.count("pan", "start", true);
      },
      onUpdate(event) {
        if (onJs) { tx.set(event.translationX); ty.set(event.translationY); }
        updates += 1;
        peakX = Math.max(peakX, Math.abs(event.translationX));
        peakY = Math.max(peakY, Math.abs(event.translationY));
      },
      onEnd() {
        session.count("pan", "update", true, updates);
        session.peak("peakX", peakX);
        session.peak("peakY", peakY);
        session.count("pan", "end", true);
        session.count("pan", "finalize", true);
        tx.spring(0);
        ty.spring(0);
      },
      onCancel() {
        session.count("pan", "end", false);
        session.count("pan", "finalize", false);
        tx.spring(0);
        ty.spring(0);
      },
    });
    return () => { pan.dispose(); binding.dispose(); };
  });

  // After the spring: the box must have come back to where it started.
  // svelte-ignore state_referenced_locally
  session.onSettle(async () => {
    session.mark("restX", tx.value);
    session.mark("restY", ty.value);
  });
  onDestroy(() => { tx.dispose(); ty.dispose(); });
</script>

<View style={{ gap: 12, padding: 16 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Drag the box ({onJs ? "JavaScript thread" : "UI thread"})</Text>
  <View {...probe("area")} style={{ height: 200 }}>
    <View {...probe("box")} style={{ position: "absolute", left: 24, top: 24, width: 96, height: 96 }}>
      <View collapsable={false} ref={(handle) => { movingRef = handle as MotionTargetLike | null; }} testID="gesture.box.moving"
        style={{ width: 96, height: 96, borderRadius: 12, backgroundColor: "#3685ff" }} />
    </View>
  </View>
</View>

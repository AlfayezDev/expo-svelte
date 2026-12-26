<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachPanGesture, createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import { ROW_THRESHOLD, type Probe, type Session } from "../gestures-lab.ts";

  /** One swipe-to-delete row of `gestures-row`: a Pan that fails on a vertical drag, and past the threshold asks the list to remove the row. */
  let { id, session, probe, aimed, remove }: { id: number; session: Session; probe: Probe; aimed: boolean; remove: (id: number) => void } = $props();
  // svelte-ignore state_referenced_locally
  const rowId = id;
  const name = `row-${rowId}`;
  const threshold = ROW_THRESHOLD;

  const tx = createMotionValue(0);
  let cardRef = $state<MotionTargetLike | null>(null);
  let updates = 0;

  $effect(() => {
    if (!cardRef) return;
    const binding = motionBind(cardRef, { translateX: tx });
    const pan = attachPanGesture(cardRef, {
      activeOffsetX: [-10, 10],
      failOffsetY: [-10, 10],
      emitUpdates: true,
      driveX: { value: tx },
      onBegin() {
        session.count(name, "begin", true);
      },
      onActive() {
        updates = 0;
        session.count(name, "start", true);
      },
      onUpdate() { updates += 1; },
      onEnd(event) {
        session.count(name, "update", true, updates);
        session.count(name, "end", true);
        session.count(name, "finalize", true);
        if (event.translationX < -threshold) remove(rowId);
        else tx.spring(0);
      },
      onCancel() {
        session.count(name, "end", false);
        session.count(name, "finalize", false);
        tx.spring(0);
      },
    });
    return () => { pan.dispose(); binding.dispose(); };
  });
  onDestroy(() => { tx.dispose(); });

  // Only the rows a step aims at are measured: every rectangle is a line of the handshake.
  // svelte-ignore state_referenced_locally
  const measured = aimed ? probe(name) : { collapsable: false as const };
</script>

<View {...measured} style={{ height: 56, marginBottom: 6, borderRadius: 10, overflow: "hidden", backgroundColor: "#d9534f", justifyContent: "center", alignItems: "flex-end", paddingRight: 16 }}>
  <Text style={{ color: "white", fontSize: 13, position: "absolute", right: 16 }}>Delete</Text>
  <View collapsable={false} ref={(handle) => { cardRef = handle as MotionTargetLike | null; }}
    style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, justifyContent: "center", paddingHorizontal: 14 }}>
    <Text style={{ color: theme.foreground, fontSize: 15 }}>Row {rowId}</Text>
  </View>
</View>

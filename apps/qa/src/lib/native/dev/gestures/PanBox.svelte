<script lang="ts">
  import type { Snippet } from "svelte";
  import { Text, View, attachPanGesture, type MotionTargetLike } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * A View with a Direct Engine Pan on it that counts what it reports under `name`; `rect` names its rectangle when that is not `name`.
   */
  let { name, rect, session, probe, activeX, activeY, failX, failY, simultaneousWithNative = false, label, height = 64, children }: {
    name: string; rect?: string; session: Session; probe: Probe;
    activeX?: [number, number]; activeY?: [number, number]; failX?: [number, number]; failY?: [number, number];
    simultaneousWithNative?: boolean; label?: string; height?: number; children?: Snippet;
  } = $props();
  // svelte-ignore state_referenced_locally
  const handler = name;
  // svelte-ignore state_referenced_locally
  const rectName = rect ?? name;
  // svelte-ignore state_referenced_locally
  const p = probe(rectName);
  let targetRef = $state<MotionTargetLike | null>(null);
  let updates = 0;

  $effect(() => {
    if (!targetRef) return;
    const pan = attachPanGesture(targetRef, {
      emitUpdates: true,
      activeOffsetX: activeX,
      activeOffsetY: activeY,
      failOffsetX: failX,
      failOffsetY: failY,
      simultaneousWithNative,
      onBegin() {
        session.count(handler, "begin", true);
      },
      onActive() {
        updates = 0;
        session.count(handler, "start", true);
      },
      onUpdate() { updates += 1; },
      onEnd() {
        session.count(handler, "update", true, updates);
        session.count(handler, "end", true);
        session.count(handler, "finalize", true);
      },
      onCancel() {
        session.count(handler, "end", false);
        session.count(handler, "finalize", false);
      },
    });
    return () => pan.dispose();
  });
</script>

<View {...p} ref={(handle) => { p.ref(handle); targetRef = handle as MotionTargetLike | null; }} style={{ height, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, justifyContent: "center", padding: 10 }}>
  {#if children}{@render children()}{:else}<Text style={{ color: theme.foreground, fontSize: 14 }}>{label ?? name}</Text>{/if}
</View>

<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    ScrollView, Text, View, attachPanGesture, createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-carousel`: a horizontal Pan pager (snap to a page) inside a vertical ScrollView. `activeOffsetX` and `failOffsetY` let the
   * dominant axis win: a horizontal or 30 degree swipe turns the page, a vertical one fails the pan and scrolls.
   */
  let { session, probe }: { session: Session; probe: Probe } = $props();
  const pages = ["#3685ff", "#22a06b", "#d9534f"];
  const x = createMotionValue(0);
  let base = 0;
  let width = 0;
  let pagerRef = $state<MotionTargetLike | null>(null);
  let stripRef = $state<MotionTargetLike | null>(null);
  // svelte-ignore state_referenced_locally
  const pagerProbe = probe("pager");

  $effect(() => {
    if (!stripRef) return;
    const binding = motionBind(stripRef, { translateX: x });
    return () => binding.dispose();
  });
  $effect(() => {
    if (!pagerRef) return;
    const pan = attachPanGesture(pagerRef, {
      activeOffsetX: [-10, 10],
      failOffsetY: [-10, 10],
      driveX: { value: x, mode: "addStart" },
      onBegin() {
        session.count("pager", "begin", true);
      },
      onActive() {
        session.count("pager", "start", true);
      },
      onEnd(event) {
        let next = width > 0 ? Math.round(-base / width) : 0;
        if (event.translationX < -width / 4) next = Math.min(2, next + 1);
        else if (event.translationX > width / 4) next = Math.max(0, next - 1);
        base = -next * width;
        x.spring(base);
        session.count("pager", "end", true);
        session.mark("page", next);
        session.count("pager", "finalize", true);
      },
      onCancel() {
        x.spring(base);
        session.count("pager", "end", false);
        session.count("pager", "finalize", false);
      },
    });
    return () => pan.dispose();
  });
  onDestroy(() => { x.dispose(); });
  // svelte-ignore state_referenced_locally
  session.mark("page", 0);
  // svelte-ignore state_referenced_locally
  session.mark("scrollY", 0);
</script>

<ScrollView {...probe("scroll")} scrollEventThrottle={16} onScroll={(event) => { session.mark("scrollY", event.nativeEvent.contentOffset.y); }}
  style={{ height: 560 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Swipe the pager sideways; drag up to scroll the page</Text>
  <View {...pagerProbe} ref={(handle) => { pagerProbe.ref(handle); pagerRef = handle as MotionTargetLike | null; }} onLayout={(event) => { width = event.nativeEvent.layout.width; }} style={{ height: 160, borderRadius: 12, overflow: "hidden" }}>
    <View collapsable={false} ref={(handle) => { stripRef = handle as MotionTargetLike | null; }} style={{ flexDirection: "row", width: "300%", height: 160 }}>
      {#each pages as color, index (color)}
        <View style={{ width: "33.3333%", height: 160, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: "white", fontSize: 22, fontWeight: "600" }}>Page {index + 1}</Text>
        </View>
      {/each}
    </View>
  </View>
  {#each Array.from({ length: 24 }, (_, index) => index + 1) as row (row)}
    <View style={{ height: 48, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, justifyContent: "center", paddingHorizontal: 14 }}>
      <Text style={{ color: theme.foreground, fontSize: 14 }}>Row {row}</Text>
    </View>
  {/each}
</ScrollView>

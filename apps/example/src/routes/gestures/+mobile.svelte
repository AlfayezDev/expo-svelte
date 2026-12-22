<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    Text, View, attachLongPressGesture, attachPanGesture, attachPinchGesture,
    createMotionValue, motionBind, type MotionTargetLike,
  } from "expo-svelte";
  import Button from "#lib/components/Button.svelte";
  import SwipeRow from "#lib/components/native/SwipeRow.svelte";
  import Page from "#lib/components/Page.svelte";
  import Section from "#lib/components/Section.svelte";
  import { scroller, sleep, useDemo } from "#lib/demo.ts";
  import { text, theme } from "#lib/theme.svelte.ts";

  // Direct Engine gestures are recognised on the native UI thread and drive `MotionValue`s directly without worklets.
  const x = createMotionValue(0);
  const y = createMotionValue(0);
  const scale = createMotionValue(1);
  const angle = createMotionValue(0);
  const press = createMotionValue(1);
  let held = $state(0);
  let rows = $state(["Swipe me left", "Swipe me too", "And me"]);
  let dragRef = $state<MotionTargetLike | null>(null);
  let pinchRef = $state<MotionTargetLike | null>(null);
  let holdRef = $state<MotionTargetLike | null>(null);
  const markHeld = () => { held += 1; };
  const box = $derived({ width: 96, height: 96, borderRadius: 16, backgroundColor: theme.colors.accent });

  $effect(() => {
    if (!dragRef) return;
    const b = motionBind(dragRef, { translateX: x, translateY: y });
    const g = attachPanGesture(dragRef, {
      driveX: { value: x },
      driveY: { value: y },
      onEnd() { x.spring(0); y.spring(0); },
      onCancel() { x.spring(0); y.spring(0); },
    });
    return () => { g.dispose(); b.dispose(); };
  });
  $effect(() => {
    if (!pinchRef) return;
    const b = motionBind(pinchRef, { scale, rotate: angle });
    const g = attachPinchGesture(pinchRef, {
      scaleValue: scale,
      onEnd() { scale.spring(1); angle.spring(0); },
      onCancel() { scale.spring(1); angle.spring(0); },
    });
    return () => { g.dispose(); b.dispose(); };
  });
  $effect(() => {
    if (!holdRef) return;
    const b = motionBind(holdRef, { scale: press });
    const g = attachLongPressGesture(holdRef, {
      minDurationMs: 600,
      onActive() { press.spring(0.9); markHeld(); },
      onEnd() { press.spring(1); },
      onCancel() { press.spring(1); },
    });
    return () => { g.dispose(); b.dispose(); };
  });
  onDestroy(() => { x.dispose(); y.dispose(); scale.dispose(); angle.dispose(); press.dispose(); });

  // `?demo`: drives the same motion values the gestures write. Real touches are listed in features/demos.ts.
  let { url }: { url: URL } = $props();
  const view = scroller();
  const swipers: ({ swipeAway(): void } | undefined)[] = [];
  useDemo(() => url, [
    [() => { x.timing(110, { duration: 700 }); y.timing(24, { duration: 700 }); }, 900],
    [() => { x.spring(0); y.spring(0); }, 800],
    [() => view.glide(250, 700), 200],
    [() => { scale.timing(1.5, { duration: 700 }); angle.timing(40, { duration: 700 }); }, 1000],
    [() => { scale.spring(1); angle.spring(0); }, 800],
    [() => view.glide(520, 800), 200],
    [() => swipers[0]?.swipeAway(), 900],
    [() => view.glide(820, 700), 200],
    [async () => { press.timing(0.9, { duration: 600 }); await sleep(700); markHeld(); press.spring(1); }, 900],
    [() => { rows = ["Swipe me left", "Swipe me too", "And me"]; held = 0; return view.glide(0, 800); }, 0],
  ], { hold: 800 });
</script>

<Page title="Gestures" scrollRef={view.ref} intro="Gestures are recognised by the platform, not by JavaScript. Drag the box, pinch the square with two fingers, swipe a row, or hold the button down.">
  <Section title="Pan: drag" note="Drag the box; it springs back when you let go. A touch anywhere else still scrolls the page.">
    <View ref={(handle) => { dragRef = handle as MotionTargetLike | null; }} style={box} />
  </Section>

  <Section title="Pinch" note="Two fingers on the square.">
    <View ref={(handle) => { pinchRef = handle as MotionTargetLike | null; }} style={{ ...box, alignSelf: "center" }} />
  </Section>

  <Section title="A swipeable row" note="Swipe left past 100 pt to delete. A vertical move still scrolls the page.">
    {#each rows as row, index (row)}
      <SwipeRow bind:this={swipers[index]} label={row} onDelete={() => { rows = rows.filter((other) => other !== row); }} />
    {/each}
    {#if rows.length === 0}<Button label="Bring the rows back" onPress={() => { rows = ["Swipe me left", "Swipe me too", "And me"]; }} />{/if}
  </Section>

  <Section title="Long press" note="Hold for 0.6 seconds.">
    <View
      ref={(handle) => { holdRef = handle as MotionTargetLike | null; }}
      accessible
      accessibilityRole="button"
      accessibilityLabel="Hold me"
      accessibilityActions={[{ name: "activate", label: "Count a hold" }]}
      onAccessibilityAction={markHeld}
      style={{ minHeight: 56, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.accent }}
    >
      <Text style={[text.heading, { color: theme.colors.onAccent }]}>{held === 0 ? "Hold me" : `Held ${held} time${held === 1 ? "" : "s"}`}</Text>
    </View>
  </Section>
</Page>

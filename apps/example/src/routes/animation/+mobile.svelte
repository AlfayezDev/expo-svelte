<script lang="ts">
  import { onDestroy } from "svelte";
  import { Switch, Text, View, createMotionValue, motionBind, type MotionTargetLike } from "expo-svelte";
  import Button from "#lib/components/Button.svelte";
  import Page from "#lib/components/Page.svelte";
  import Section from "#lib/components/Section.svelte";
  import { scroller, useDemo } from "#lib/demo.ts";
  import { text, theme } from "#lib/theme.svelte.ts";

  // Direct Engine motion values run entirely on the native UI thread without worklets. `createMotionValue` holds a number;
  // `.timing()`, `.spring()` and `.sequence()` drive it on the native clock; `motionBind` maps it onto view properties.
  const opacity = createMotionValue(1);
  const x = createMotionValue(0);
  const beat = createMotionValue(0);
  const pulse = createMotionValue(0);
  const grow = createMotionValue(0);
  let right = $state(false);
  let big = $state(false);
  let alive = true;
  let fadeRef = $state<MotionTargetLike | null>(null);
  let moveRef = $state<MotionTargetLike | null>(null);
  let beatRef = $state<MotionTargetLike | null>(null);
  let pulseRef = $state<MotionTargetLike | null>(null);
  let growRef = $state<MotionTargetLike | null>(null);

  const loopBeat = (target: typeof beat) => {
    if (!alive) return;
    target.sequence(
      [{ kind: "timing", toValue: 1, duration: 700, easing: "cubicInOut" }, { kind: "timing", toValue: 0, duration: 700, easing: "cubicInOut" }],
      (finished) => { if (finished && alive) loopBeat(target); },
    );
  };
  loopBeat(beat);
  loopBeat(pulse);

  $effect(() => { grow.timing(big ? 1 : 0, { duration: 250 }); });
  $effect(() => { const h = fadeRef ? motionBind(fadeRef, { opacity }) : null; return () => h?.dispose(); });
  $effect(() => { const h = moveRef ? motionBind(moveRef, { translateX: x }) : null; return () => h?.dispose(); });
  $effect(() => { const h = beatRef ? motionBind(beatRef, { scale: [beat, [0, 1], [0.7, 1.2]] }) : null; return () => h?.dispose(); });
  $effect(() => { const h = pulseRef ? motionBind(pulseRef, { scale: [pulse, [0, 1], [0.7, 1.2]] }) : null; return () => h?.dispose(); });
  $effect(() => { const h = growRef ? motionBind(growRef, { opacity: [grow, [0, 1], [0.5, 1]], scale: [grow, [0, 1], [1, 1.6]] }) : null; return () => h?.dispose(); });
  onDestroy(() => { alive = false; opacity.dispose(); x.dispose(); beat.dispose(); pulse.dispose(); grow.dispose(); });

  const box = $derived({ width: 56, height: 56, borderRadius: 12, backgroundColor: theme.colors.accent });
  const fade = () => { opacity.timing(opacity.value < 0.5 ? 1 : 0, { duration: 500 }); };
  const move = () => { right = !right; x.spring(right ? 160 : 0, { damping: 8, stiffness: 120 }); };

  // `?demo`: press Fade twice and Move twice, scroll to the loops, then switch Big on and off.
  let { url }: { url: URL } = $props();
  const view = scroller();
  useDemo(() => url, [
    [fade, 1000],
    [fade, 800],
    [() => view.glide(330, 700), 200],
    [move, 1500],
    [move, 1300],
    [() => view.glide(900, 1000), 300],
    [() => (big = true), 1200],
    [() => (big = false), 800],
    [() => view.glide(0, 700), 0],
  ], { hold: 800 });
</script>

<Page title="Animation" scrollRef={view.ref} intro="Animations run on the native UI thread, so they stay smooth while JavaScript is busy. Each example below is a motion value, a curve that drives it, and a native binding onto style properties.">
  <Section title="Fade (timing)" note="Opacity goes to 0 or 1 over half a second.">
    <View ref={(handle) => { fadeRef = handle as MotionTargetLike | null; }} style={{ ...box, width: "100%" }} />
    <Button label="Fade" variant="secondary" onPress={fade} />
  </Section>

  <Section title="Spring (spring)" note="The box overshoots and settles.">
    <View ref={(handle) => { moveRef = handle as MotionTargetLike | null; }} style={box} />
    <Button label="Move" variant="secondary" onPress={move} />
  </Section>

  <Section title="Loop (sequence)" note="Both boxes pulse on the native UI thread with chained timing sequences.">
    <View style={{ flexDirection: "row", gap: 24 }}>
      <View ref={(handle) => { beatRef = handle as MotionTargetLike | null; }} style={box} />
      <View ref={(handle) => { pulseRef = handle as MotionTargetLike | null; }} style={box} />
    </View>
  </Section>

  <Section title="Driven by state" note="The switch is $state. An effect writes the target into a motion value, and the native binding follows it.">
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={text.body}>Big</Text>
      <Switch value={big} onValueChange={(next) => { big = next; }} accessibilityLabel="Big" />
    </View>
    <View ref={(handle) => { growRef = handle as MotionTargetLike | null; }} style={box} />
  </Section>
</Page>

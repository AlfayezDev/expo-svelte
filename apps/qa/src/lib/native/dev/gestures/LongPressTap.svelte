<script lang="ts">
  import {
    Pressable, Text, View, attachLongPressGesture, attachTapGesture, type MotionTargetLike,
  } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-longpress-tap`: LongPress(500 ms) + Tap on two boxes, each with a Pressable inside.
   * Every recogniser counts under `<box>.long` and `<box>.tap`, the Pressable's press under `<box>.press`.
   */
  let { session, probe }: { session: Session; probe: Probe } = $props();
  let exclusiveRef = $state<MotionTargetLike | null>(null);
  let raceRef = $state<MotionTargetLike | null>(null);
  // svelte-ignore state_referenced_locally
  const exclusiveProbe = probe("exclusive");
  // svelte-ignore state_referenced_locally
  const raceProbe = probe("race");

  function attachPair(target: MotionTargetLike, box: "exclusive" | "race") {
    const lp = attachLongPressGesture(target, {
      minDurationMs: 500,
      onBegin() { session.count(`${box}.long`, "begin", true); },
      onActive() { session.count(`${box}.long`, "start", true); },
      onEnd() { session.count(`${box}.long`, "end", true); session.count(`${box}.long`, "finalize", true); },
      onCancel() { session.count(`${box}.long`, "end", false); session.count(`${box}.long`, "finalize", false); },
    });
    const tp = attachTapGesture(target, {
      onBegin() { session.count(`${box}.tap`, "begin", true); },
      onEnd() {
        session.count(`${box}.tap`, "start", true);
        session.count(`${box}.tap`, "end", true);
        session.count(`${box}.tap`, "finalize", true);
      },
      onCancel() {
        session.count(`${box}.tap`, "end", false);
        session.count(`${box}.tap`, "finalize", false);
      },
    });
    return () => { lp.dispose(); tp.dispose(); };
  }

  $effect(() => (exclusiveRef ? attachPair(exclusiveRef, "exclusive") : undefined));
  $effect(() => (raceRef ? attachPair(raceRef, "race") : undefined));
</script>

{#snippet box(name: "exclusive" | "race", label: string, p: ReturnType<Probe>, setRef: (h: MotionTargetLike | null) => void)}
  <View {...p} ref={(handle) => { p.ref(handle); setRef(handle as MotionTargetLike | null); }} style={{ height: 120, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, padding: 12, gap: 8 }}>
    <Text style={{ color: theme.foreground, fontSize: 14 }}>{label}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`Press ${name}`} onPress={() => { session.press(`${name}.press`); }} style={{ flex: 1, borderRadius: 8, backgroundColor: "#3685ff", alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: "white", fontSize: 14 }}>Pressable</Text>
    </Pressable>
  </View>
{/snippet}

<View style={{ gap: 16, padding: 16 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Tap, hold 700 ms, hold and drift 16 dp</Text>
  {@render box("exclusive", "LongPress + Tap (exclusive)", exclusiveProbe, (h) => { exclusiveRef = h; })}
  {@render box("race", "LongPress + Tap (race)", raceProbe, (h) => { raceRef = h; })}
</View>

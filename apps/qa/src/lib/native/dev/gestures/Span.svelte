<script lang="ts">
  import { View, attachTapGesture, type MotionTargetLike } from "expo-svelte";
  import type { Probe, Session } from "../gestures-lab.ts";

  /**
   * `gestures-span`: a press inside a paragraph goes to the span under the finger (SPEC.md, "Touches on nested Text"), and a press elsewhere in it to the paragraph. The sentence is HTML, a `<p>` of two lines
   * (a line height of 32 dp, so the first line is the top half of its rectangle and the second the bottom half) with an `<a>` that begins the second line and some plain words after it. The link
   * counts its presses under `link` and the paragraph its own under `paragraph`; a native Tap gesture on the view around them counts every tap under `area.tap`, which is what each step waits for.
   */
  let { session, probe }: { session: Session; probe: Probe } = $props();
  // svelte-ignore state_referenced_locally
  const areaProbe = probe("area");
  let areaRef = $state<MotionTargetLike | null>(null);

  $effect(() => {
    if (!areaRef) return;
    const tap = attachTapGesture(areaRef, {
      onEnd() {
        session.count("area.tap", "begin", true);
        session.count("area.tap", "start", true);
        session.count("area.tap", "end", true);
        session.count("area.tap", "finalize", true);
      },
    });
    return () => tap.dispose();
  });
</script>

<View {...areaProbe} ref={(handle) => { areaProbe.ref(handle); areaRef = handle as MotionTargetLike | null; }} style={{ padding: 16 }}>
  <p {...probe("sentence")} onclick={() => { session.press("paragraph"); }} style="font-size: 18px; line-height: 32px" class="text-zinc-900 dark:text-zinc-100">Tap here: not the link.<br /><a href="#span" onclick={() => { session.press("link"); }} class="text-sky-600 underline">the link</a> then plain words</p>
</View>

<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { Image, ScrollView, Text, View, createMotionValue, motionBind, type MotionTargetLike } from "expo-svelte";
  import { imageUri, scrollContent, type Tile } from "./styles-cases.ts";

  /**
   * One tile of the box styles lab (`styles-cases.ts`): the box on a grey cell. A tile with `to` is animated on the native
   * motion graph to the values it names (a rotation, a scale, a `borderRadius`), about the `transformOrigin` of its style,
   * and stays there: the reference draws that end state as a static style. A tile with `after` is changed with `setNativeProps`
   * 300 ms after it mounts. A tile of another `kind` is an `Image`, a `ScrollView` (a bar and a block taller than the box,
   * not scrolled) or a `Text`.
   */
  let { tile }: { tile: Tile } = $props();
  const turn = untrack(() => tile.to);
  const progress = turn ? createMotionValue(0) : null;
  const degrees = turn?.rotate === undefined ? 0 : parseFloat(turn.rotate);
  const scale = turn?.scale ?? 1;
  const radius = turn?.radius ?? 0;
  let animRef = $state<MotionTargetLike | null>(null);
  let handle: { setNativeProps?: (props: Record<string, unknown>) => void } | null = null;
  $effect(() => {
    if (!animRef || !progress) return;
    const binding = radius > 0
      ? motionBind(animRef, { borderRadius: [progress, [0, 1], [0, radius]] })
      : motionBind(animRef, {
          rotate: [progress, [0, 1], [0, degrees]],
          scale: [progress, [0, 1], [1, scale]],
        });
    return () => binding.dispose();
  });
  onMount(() => {
    if (progress) progress.timing(1, { duration: 300 });
    const after = untrack(() => tile.after);
    if (after === undefined) return;
    const timer = setTimeout(() => handle?.setNativeProps?.(after), 300);
    return () => clearTimeout(timer);
  });
  onDestroy(() => { progress?.dispose(); });
</script>

<View style={{ width: 168, height: 112, alignItems: "center", justifyContent: "center", backgroundColor: "#f4f4f5" }}>
  {#if progress}
    <View ref={(instance: unknown) => { animRef = instance as MotionTargetLike | null; }} style={tile.style}>{#if tile.bar}<View style={tile.bar} />{/if}</View>
  {:else if tile.kind === "image"}
    <Image source={{ uri: imageUri }} style={tile.style} />
  {:else if tile.kind === "scroll"}
    <ScrollView style={tile.style} contentContainerStyle={tile.contentStyle} scrollEnabled={false} showsVerticalScrollIndicator={false}>
      {#each scrollContent as part, i (i)}<View style={part} />{/each}
    </ScrollView>
  {:else if tile.kind === "text"}
    <Text style={tile.style}>{tile.text}</Text>
  {:else}
    <View ref={(instance: unknown) => { handle = instance as typeof handle; }} style={tile.style}>{#if tile.bar}<View style={tile.bar} />{/if}</View>
  {/if}
</View>

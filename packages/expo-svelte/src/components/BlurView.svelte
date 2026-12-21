<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import { getDirectEngineJsi } from "../direct/jsi-transport.ts";
  import { expoViewName } from "../fabric/foreign.ts";
  import type { BlurTint } from "../fabric/foreign-blur.ts";
  import View from "./View.svelte";
  import type { ViewProps } from "react-native";

  /**
   * The library's own blur: it blurs what is drawn behind it and needs no package (`Kind.Blur` on Direct Engine;
   * `SvelteBlur`/`SvelteBlurView` on legacy Fabric). Children render on top of the blur and take touches, and
   * `borderRadius` with `overflow: "hidden"` rounds the blur.
   *
   * `intensity` is 0 to 100 (default 50): the blur radius, up to 25 dp, and how opaque the tint is. `tint` is one of `expo-blur`'s names (default `"default"`):
   * iOS maps them to its blur materials, Android draws a translucent white (`light`, `extraLight`, the `...Light` names), black (`dark`, the `...Dark`
   * names) or, for every other name, white by day and black at night.
   */
  let { tint = "default", intensity = 50, style, children, ref, ...attributes }: Omit<ViewProps, "children"> & {
    tint?: BlurTint;
    intensity?: number;
    children?: Snippet;
    /** Receives the host handle of the container, or null on unmount. */
    ref?: (handle: unknown) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
  const useDirectBlur = getDirectEngineJsi() !== null;
  const component = useDirectBlur ? "" : expoViewName("SvelteBlur", "SvelteBlurView");
  const fill = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 } as const;
</script>
{#if useDirectBlur}
  <native-blur nativeProps={resolveProps({ ...attributes, style, intensity, tint, ref })}>
    {@render children?.()}
  </native-blur>
{:else}
  <View {...attributes} {style} {ref}>
    <native-foreign {component} nativeProps={resolveProps({ intensity, tint, pointerEvents: "none", style: fill })}></native-foreign>
    {@render children?.()}
  </View>
{/if}

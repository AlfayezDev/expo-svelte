<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { BlurTint } from "../runtime/blur.ts";
  import type { ViewProps } from "react-native";

  /**
   * The library's own native blur (`Kind.Blur`): it blurs what is drawn behind it on both iOS (`UIVisualEffectView`)
   * and Android (`RenderEffect` / translucent backdrop) with zero third-party packages. Children render on top of the
   * blur and take touches, and `borderRadius` with `overflow: "hidden"` rounds the blur.
   *
   * `intensity` is 0 to 100 (default 50): the blur radius, up to 25 dp, and how opaque the tint is. `tint` is one of
   * the standard blur tint names (default `"default"`): iOS maps them to its blur materials, Android draws a translucent
   * white (`light`, `extraLight`, the `...Light` names), black (`dark`, the `...Dark` names) or, for every other name,
   * white by day and black at night.
   */
  let { tint = "default", intensity = 50, style, children, ref, ...attributes }: Omit<ViewProps, "children"> & {
    tint?: BlurTint;
    intensity?: number;
    children?: Snippet;
    /** Receives the host handle of the container, or null on unmount. */
    ref?: (handle: unknown) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-blur nativeProps={resolveProps({ ...attributes, style, intensity, tint, ref })}>
  {@render children?.()}
</native-blur>

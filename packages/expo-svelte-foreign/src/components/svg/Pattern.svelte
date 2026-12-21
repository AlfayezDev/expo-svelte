<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { patternNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { PatternProps } from "react-native-svg";

  /** `react-native-svg`'s `Pattern`: a tile (`width` x `height` at `x`, `y`) of its children, named by `fill="url(#id)"`. */
  let { children, ref, animatedProps, ...props }: Omit<PatternProps, "children"> & { children?: Snippet } & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(patternNativeProps(props));
</script>
<native-foreign component="RNSVGPattern" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}>{@render children?.()}</native-foreign>

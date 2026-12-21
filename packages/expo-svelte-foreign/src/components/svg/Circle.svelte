<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { circleNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { CircleProps } from "react-native-svg";

  /** `react-native-svg`'s `Circle`: `cx`, `cy`, `r`. `animatedProps` (`() => { "worklet"; return { r: radius.value }; }`) animates them from a shared value on the UI thread. */
  let { ref, animatedProps, ...props }: CircleProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(circleNativeProps(props));
</script>
<native-foreign component="RNSVGCircle" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

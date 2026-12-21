<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { pathNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { PathProps } from "react-native-svg";

  /** The outline `d` (SVG path data) of `react-native-svg`'s `Path`, drawn with the library's `fill`, `stroke` and transform props. */
  let { ref, animatedProps, ...props }: PathProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(pathNativeProps(props));
</script>
<native-foreign component="RNSVGPath" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

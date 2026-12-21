<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { feColorMatrixNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { FeColorMatrixProps, FilterPrimitiveCommonProps } from "react-native-svg";

  /** `react-native-svg`'s `FeColorMatrix`: `type` (`matrix`, `saturate`, `hueRotate`, `luminanceToAlpha`) and `values`. */
  let { ref, animatedProps, ...props }: FeColorMatrixProps & FilterPrimitiveCommonProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(feColorMatrixNativeProps(props));
</script>
<native-foreign component="RNSVGFeColorMatrix" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

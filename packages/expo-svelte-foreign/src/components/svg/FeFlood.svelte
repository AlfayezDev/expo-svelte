<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { feFloodNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { FeFloodProps, FilterPrimitiveCommonProps } from "react-native-svg";

  /** `react-native-svg`'s `FeFlood`: fills the filter region with `floodColor` at `floodOpacity`. */
  let { ref, animatedProps, ...props }: FeFloodProps & FilterPrimitiveCommonProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(feFloodNativeProps(props));
</script>
<native-foreign component="RNSVGFeFlood" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

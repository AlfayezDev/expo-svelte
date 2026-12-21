<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { feCompositeNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { FeCompositeProps, FilterPrimitiveCommonProps } from "react-native-svg";

  /** `react-native-svg`'s `FeComposite`: combines `in` and `in2` by `operator` (`over`, `in`, `out`, `atop`, `xor`, `arithmetic` with `k1`..`k4`). */
  let { ref, animatedProps, ...props }: FeCompositeProps & FilterPrimitiveCommonProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(feCompositeNativeProps(props));
</script>
<native-foreign component="RNSVGFeComposite" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { ellipseNativeProps } from "../../foreign/foreign-svg.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import type { EllipseProps } from "react-native-svg";

  /** `react-native-svg`'s `Ellipse`: `cx`, `cy`, `rx`, `ry`. */
  let { ref, animatedProps, ...props }: EllipseProps & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  const native = $derived(ellipseNativeProps(props));
</script>
<native-foreign component="RNSVGEllipse" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}></native-foreign>

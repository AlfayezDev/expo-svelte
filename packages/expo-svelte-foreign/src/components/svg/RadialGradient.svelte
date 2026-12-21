<script lang="ts">
  import { setContext, untrack, type Snippet } from "svelte";
  import type {} from "expo-svelte/elements";
  import { createNativeProps } from "expo-svelte/bridge";
  import { radialGradientNativeProps } from "../../foreign/foreign-svg.ts";
  import type { StopProps } from "../../foreign/foreign-svg-extract.ts";
  import { handleRef, type SvgExtras } from "./handle.ts";
  import { createRegistry, stopsKey } from "./registry.ts";
  import type { RadialGradientProps } from "react-native-svg";

  /** `react-native-svg`'s `RadialGradient`: `cx`, `cy`, `r` (or `rx`, `ry`) and the focal point `fx`, `fy`; its `Stop`s are its children. */
  let { children, ref, animatedProps, ...props }: Omit<RadialGradientProps, "children"> & { children?: Snippet } & SvgExtras = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(handleRef(ref));
  let version = $state(0);
  const stops = createRegistry<StopProps>(() => { untrack(() => { version++; }); });
  setContext(stopsKey, stops);
  const native = $derived.by(() => { void version; return radialGradientNativeProps(props, stops.read()); });
</script>
<native-foreign component="RNSVGRadialGradient" nativeProps={resolveProps({ ...native, ...(animatedProps ? { animatedProps } : null), ref: hostRef })}>{@render children?.()}</native-foreign>

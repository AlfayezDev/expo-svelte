<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PressConfig } from "../elements.d.ts";
  import type { HostHandle } from "../fabric/host.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { PressableProps, ViewStyle } from "react-native";
  import type { GestureProps } from "../gestures/types.ts";
  let { children, ref, ...attributes }: Omit<PressableProps, "children"> & PressConfig & GestureProps & {
    children?: Snippet;
    /** Receives the host handle (`HostHandle` in `fabric/host.ts`), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
    /** A Reanimated style worklet (or array of worklets) run directly on this pressable's native view. */
    animatedStyle?: (() => ViewStyle) | ReadonlyArray<() => ViewStyle>;
    animatedProps?: (() => Record<string, unknown>) | ReadonlyArray<() => Record<string, unknown>>;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-pressable nativeProps={resolveProps({ ...attributes, ref })}>{@render children?.()}</native-pressable>

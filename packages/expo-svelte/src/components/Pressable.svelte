<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PressConfig } from "../elements.d.ts";
  import type { HostHandle } from "../runtime/host.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { PressableProps } from "react-native";
  let { children, ref, ...attributes }: Omit<PressableProps, "children"> & PressConfig & {
    children?: Snippet;
    /** Receives the host handle (`HostHandle` in `runtime/host.ts`), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-pressable nativeProps={resolveProps({ ...attributes, ref })}>{@render children?.()}</native-pressable>

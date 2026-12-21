<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PressHandlers } from "../elements.d.ts";
  import type { HostHandle } from "../runtime/host.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ViewProps, ViewStyle } from "react-native";
  import type { UiStyleProp } from "../ui-state-core.ts";
  let { children, ref, ...attributes }: Omit<ViewProps, "children" | "style"> & PressHandlers & {
    children?: Snippet;
    style?: UiStyleProp<ViewStyle, ViewProps["style"]>;
    /** Receives the host handle (`HostHandle` in `runtime/host.ts`: `tag`, `measure`, `measureInWindow`, `dispatchCommand`, ...), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-view nativeProps={resolveProps(attributes, ref)}>{@render children?.()}</native-view>

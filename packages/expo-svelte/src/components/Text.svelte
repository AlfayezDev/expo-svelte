<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PressConfig } from "../elements.d.ts";
  import type { HostHandle } from "../runtime/host.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { TextProps, TextStyle } from "react-native";
  import type { UiStyleProp } from "../ui-state-core.ts";
  let { children, ref, ...attributes }: Omit<TextProps, "children" | "style"> & PressConfig & {
    children?: Snippet;
    style?: UiStyleProp<TextStyle, TextProps["style"]>;
    /** Receives the host handle (`HostHandle` in `runtime/host.ts`: `tag`, `measure`, `onTagReady`, ...), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-text nativeProps={resolveProps(attributes, ref)}>{@render children?.()}</native-text>

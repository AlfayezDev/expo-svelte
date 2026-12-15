<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PressConfig } from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { TextProps, TextStyle } from "react-native";
  import type { GestureProps } from "../gestures/types.ts";
  import type { UiStyleProp } from "../ui-state-core.ts";
  let { children, ...attributes }: Omit<TextProps, "children" | "style"> & PressConfig & GestureProps & { children?: Snippet; style?: UiStyleProp<TextStyle, TextProps["style"]> } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-text nativeProps={resolveProps(attributes)}>{@render children?.()}</native-text>

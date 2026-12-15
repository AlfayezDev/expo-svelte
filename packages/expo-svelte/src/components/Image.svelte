<script lang="ts">
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ImageProps, ImageStyle } from "react-native";
  import type { GestureProps } from "../gestures/types.ts";
  import type { UiStyleProp } from "../ui-state-core.ts";
  let { ...attributes }: Omit<ImageProps, "style"> & { style?: UiStyleProp<ImageStyle, ImageProps["style"]> } & GestureProps & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-image nativeProps={resolveProps(attributes)}></native-image>

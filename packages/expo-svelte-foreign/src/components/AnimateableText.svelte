<script lang="ts">
  import type {} from "expo-svelte/elements";
  import type { ClassProps } from "expo-svelte/bridge";
  import { createNativeProps } from "expo-svelte/bridge";
  import type { TextProps } from "react-native";

  /**
   * The native text view of `react-native-animateable-text` (`JBAnimatedText`) as a Svelte component: a `Text` whose string is the
   * `text` prop. The props are the `Text` ones (`style`, `numberOfLines`, `ellipsizeMode`, `selectable`, `selectionColor`,
   * `allowFontScaling`, `onTextLayout`, ...); there are no children and no nested text. For UI-thread animated numbers/text without
   * a foreign Fabric view, prefer core `motionBindText()` from `expo-svelte`.
   */
  let { text, style, ref, ...attributes }: Omit<TextProps, "children" | "onPress" | "onLongPress"> & {
    text?: string;
    /** Receives the host handle (`tag`, `measure`, ...), or null on unmount. */
    ref?: (handle: unknown) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-foreign component="JBAnimatedText" nativeProps={resolveProps({ ...attributes, text, style, ref })}></native-foreign>

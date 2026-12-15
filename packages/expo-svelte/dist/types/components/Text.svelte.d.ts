import type { Snippet } from "svelte";
import type { PressConfig } from "../elements.js";
import type { ClassProps } from "../classes.js";
import type { TextProps, TextStyle } from "react-native";
import type { GestureProps } from "../gestures/types.js";
import type { UiStyleProp } from "../ui-state-core.js";
type $$ComponentProps = Omit<TextProps, "children" | "style"> & PressConfig & GestureProps & {
    children?: Snippet;
    style?: UiStyleProp<TextStyle, TextProps["style"]>;
} & ClassProps;
declare const Text: import("svelte").Component<$$ComponentProps, {}, "">;
type Text = ReturnType<typeof Text>;
export default Text;

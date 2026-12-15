import type { ClassProps } from "../classes.js";
import type { ImageProps, ImageStyle } from "react-native";
import type { GestureProps } from "../gestures/types.js";
import type { UiStyleProp } from "../ui-state-core.js";
type $$ComponentProps = Omit<ImageProps, "style"> & {
    style?: UiStyleProp<ImageStyle, ImageProps["style"]>;
} & GestureProps & ClassProps;
declare const Image: import("svelte").Component<$$ComponentProps, {}, "">;
type Image = ReturnType<typeof Image>;
export default Image;

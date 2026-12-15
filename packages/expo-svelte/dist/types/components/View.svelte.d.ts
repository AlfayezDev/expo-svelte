import type { Snippet } from "svelte";
import type { PressHandlers } from "../elements.js";
import type { HostHandle } from "../fabric/host.js";
import type { ClassProps } from "../classes.js";
import type { ViewProps, ViewStyle } from "react-native";
import type { GestureProps } from "../gestures/types.js";
import type { UiStyleProp } from "../ui-state-core.js";
type $$ComponentProps = Omit<ViewProps, "children" | "style"> & PressHandlers & GestureProps & {
    children?: Snippet;
    style?: UiStyleProp<ViewStyle, ViewProps["style"]>;
    /** Receives the host handle (`HostHandle` in `fabric/host.ts`: `tag`, `measure`, `measureInWindow`, `dispatchCommand`, ...), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
} & ClassProps;
declare const View: import("svelte").Component<$$ComponentProps, {}, "">;
type View = ReturnType<typeof View>;
export default View;

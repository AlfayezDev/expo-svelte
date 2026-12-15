import type { Snippet } from "svelte";
import type { PressConfig } from "../elements.js";
import type { HostHandle } from "../fabric/host.js";
import type { ClassProps } from "../classes.js";
import type { PressableProps, ViewStyle } from "react-native";
import type { GestureProps } from "../gestures/types.js";
import type { UiStyleProp } from "../ui-state-core.js";
type $$ComponentProps = Omit<PressableProps, "children" | "style"> & PressConfig & GestureProps & {
    children?: Snippet;
    style?: UiStyleProp<ViewStyle, PressableProps["style"]>;
    /** Receives the host handle (`HostHandle` in `fabric/host.ts`), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
    /** A Reanimated style worklet (or array of worklets) run directly on this pressable's native view. */
    animatedStyle?: (() => ViewStyle) | ReadonlyArray<() => ViewStyle>;
    animatedProps?: (() => Record<string, unknown>) | ReadonlyArray<() => Record<string, unknown>>;
} & ClassProps;
declare const Pressable: import("svelte").Component<$$ComponentProps, {}, "">;
type Pressable = ReturnType<typeof Pressable>;
export default Pressable;

import type { Snippet } from "svelte";
import type { PressConfig } from "../elements.js";
import type { HostHandle } from "../runtime/host.js";
import type { ClassProps } from "../classes.js";
import type { TextProps } from "react-native";
type $$ComponentProps = Omit<TextProps, "children"> & PressConfig & {
    children?: Snippet;
    /** Receives the host handle (`HostHandle` in `runtime/host.ts`: `tag`, `measure`, `onTagReady`, ...), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
} & ClassProps;
declare const Text: import("svelte").Component<$$ComponentProps, {}, "">;
type Text = ReturnType<typeof Text>;
export default Text;

import type { Snippet } from "svelte";
import type { PressConfig } from "../elements.js";
import type { HostHandle } from "../runtime/host.js";
import type { ClassProps } from "../classes.js";
import type { PressableProps } from "react-native";
type $$ComponentProps = Omit<PressableProps, "children"> & PressConfig & {
    children?: Snippet;
    /** Receives the host handle (`HostHandle` in `runtime/host.ts`), or null on unmount. */
    ref?: (handle: HostHandle | null) => void;
} & ClassProps;
declare const Pressable: import("svelte").Component<$$ComponentProps, {}, "">;
type Pressable = ReturnType<typeof Pressable>;
export default Pressable;

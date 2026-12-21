export { useHeader, useToolbar } from "../runtime/navigation.js";
import { type Snippet } from "svelte";
import type { ClassProps } from "../classes.js";
import { type ScreenOptions } from "../runtime/navigation.js";
type $$ComponentProps = ScreenOptions & {
    children?: Snippet;
} & ClassProps;
declare const Screen: import("svelte").Component<$$ComponentProps, {}, "">;
type Screen = ReturnType<typeof Screen>;
export default Screen;

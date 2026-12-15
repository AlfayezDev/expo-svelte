import type { Snippet } from "svelte";
import { type ClassProps } from "../../classes.js";
import { type SvgRootHandle } from "../../fabric/foreign-svg.js";
import { type SvgRef } from "./handle.js";
import type { SvgProps } from "react-native-svg";
type $$ComponentProps = Omit<SvgProps, "children"> & ClassProps & {
    children?: Snippet;
    ref?: SvgRef<SvgRootHandle>;
    /** Set by HTML lowering of `<svg>`: normalizes web SVG attributes (`stroke-width`, `class` sizing/color) and inherits `currentColor` from enclosing HTML elements. */
    nativeHtml?: boolean;
    /** A worklet returning native props of the root (`{ bbWidth: 64 }`): Reanimated writes them on the UI thread. */
    animatedProps?: (() => Record<string, unknown>) | ReadonlyArray<() => Record<string, unknown>>;
};
declare const Svg: import("svelte").Component<$$ComponentProps, {}, "">;
type Svg = ReturnType<typeof Svg>;
export default Svg;

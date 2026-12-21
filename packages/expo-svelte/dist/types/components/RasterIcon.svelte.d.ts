import type { Component } from "svelte";
export type RasterIconNode = readonly (readonly [string, Readonly<Record<string, string | number>>])[];
export type RasterIconSvgFallback = {
    Svg: Component<any>;
    SvgElement: Component<any>;
};
/**
 * Optional registration hook allowing companion SVG packages (e.g. `@expo-svelte/foreign`) to supply
 * a vector SVG fallback for rasterized icons that request dynamic strokes/fills or child elements.
 */
export declare function registerRasterIconSvgFallback(fallback: RasterIconSvgFallback | null): void;
import type { ImageProps } from "react-native";
import type { Snippet } from "svelte";
import { type ClassValue } from "../classes.js";
interface Props {
    /** Rasterized `@3x` white-on-transparent PNG asset handle (number from `AssetRegistry` or `{ uri, width, height }`). */
    asset: unknown;
    /** Original static SVG child geometry tuples for automatic `react-native-svg` fallback. */
    iconNode: RasterIconNode;
    name?: string;
    viewBox?: string;
    defaultWidth?: number;
    defaultHeight?: number;
    defaultFill?: string;
    defaultStroke?: string;
    defaultStrokeWidth?: number;
    defaultStrokeLinecap?: string;
    defaultStrokeLinejoin?: string;
    size?: number | string;
    width?: number | string;
    height?: number | string;
    color?: string;
    stroke?: string;
    fill?: string;
    strokeWidth?: number | string;
    "stroke-width"?: number | string;
    strokeLinecap?: string;
    "stroke-linecap"?: string;
    strokeLinejoin?: string;
    "stroke-linejoin"?: string;
    absoluteStrokeWidth?: boolean;
    nonScalingStroke?: boolean;
    class?: ClassValue;
    style?: ImageProps["style"] | string;
    onclick?: (event: unknown) => void;
    onPress?: (event: unknown) => void;
    animatedProps?: unknown;
    ref?: unknown;
    children?: Snippet;
    [key: string]: unknown;
}
declare const RasterIcon: Component<Props, {}, "">;
type RasterIcon = ReturnType<typeof RasterIcon>;
export default RasterIcon;

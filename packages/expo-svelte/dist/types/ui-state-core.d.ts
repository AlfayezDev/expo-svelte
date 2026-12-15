export declare const UI_SIGNAL_BRAND: unique symbol;
export type UiExtrapolate = "clamp" | "extend" | "identity";
export type UiAxis = "y" | "x";
export type UiAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";
export type UiAnimateOptions = {
    duration?: number;
    delay?: number;
    easing?: UiAnimEasing;
};
/** Opaque handle matching `HostHandle | number | null | undefined` without importing `host.ts`. */
export type UiTargetRef = {
    readonly tag: number;
} | number | null | undefined;
export type UiScrollSignal = {
    readonly [UI_SIGNAL_BRAND]: "scroll";
    readonly axis: UiAxis;
    readonly resolve: () => UiTargetRef;
};
export type UiKeyboardSignal = {
    readonly [UI_SIGNAL_BRAND]: "keyboard";
    readonly closedOffset: number;
    readonly openedOffset: number;
    readonly enabled: boolean;
};
export type UiStateListener<T> = {
    onValue(next: T): void;
    onAnimate?(from: T, to: T, options: Required<UiAnimateOptions>): boolean;
};
export type UiStateSignal<T extends number | string = number> = {
    readonly [UI_SIGNAL_BRAND]: "state";
    value: T;
    readonly initial: T;
    animateTo(to: T, options?: UiAnimateOptions): void;
    subscribe(listener: ((value: T) => void) | UiStateListener<T>): () => void;
};
export type UiNumericSource = UiScrollSignal | UiStateSignal<number>;
export type UiInterpolatedNumber = {
    readonly [UI_SIGNAL_BRAND]: "interpolate";
    readonly source: UiNumericSource;
    readonly inputRange: readonly number[];
    readonly outputRange: readonly number[];
    readonly extrapolateLeft: UiExtrapolate;
    readonly extrapolateRight: UiExtrapolate;
    readonly initial: number;
    eval(x: number): number;
};
export type UiInterpolatedColor = {
    readonly [UI_SIGNAL_BRAND]: "interpolateColor";
    readonly source: UiNumericSource;
    readonly inputRange: readonly number[];
    readonly outputRange: readonly (string | number)[];
    readonly colorsArgb: readonly number[];
    readonly initial: number;
    evalArgb(x: number): number;
    eval(x: number): string;
};
export type UiAnySignal = UiScrollSignal | UiKeyboardSignal | UiStateSignal<number> | UiStateSignal<string> | UiInterpolatedNumber | UiInterpolatedColor;
export type UiNumericSignalValue = UiStateSignal<number> | UiInterpolatedNumber | UiScrollSignal | UiKeyboardSignal;
export type UiColorSignalValue = UiStateSignal<string> | UiInterpolatedColor;
export type UiTransformOp = {
    translateX: number | UiNumericSignalValue;
} | {
    translateY: number | UiNumericSignalValue;
} | {
    scale: number | UiNumericSignalValue;
} | {
    scaleX: number | UiNumericSignalValue;
} | {
    scaleY: number | UiNumericSignalValue;
} | {
    rotate: string | UiNumericSignalValue;
};
export type UiEnhancedStyle<Base> = Base | (Omit<Base, "opacity" | "borderRadius" | "backgroundColor" | "borderColor" | "transform"> & {
    opacity?: number | UiNumericSignalValue;
    borderRadius?: number | UiNumericSignalValue;
    backgroundColor?: string | number | UiColorSignalValue;
    borderColor?: string | number | UiColorSignalValue;
    transform?: ReadonlyArray<UiTransformOp | Record<string, unknown>> | string;
});
export type UiStyleProp<Base, NativeProp = never> = NativeProp | UiEnhancedStyle<Base> | false | null | undefined | void | "" | ReadonlyArray<UiStyleProp<Base, NativeProp>>;
export type UiDriveScalarKey = "opacity" | "borderRadius" | "translateX" | "translateY" | "scale" | "scaleX" | "scaleY" | "rotate";
export type UiDriveColorKey = "backgroundColor" | "borderColor";
export type UiDriveKey = UiDriveScalarKey | UiDriveColorKey;
export type UiStyleSpec = Partial<Record<UiDriveKey, UiAnySignal>> & {
    transform?: ReadonlyArray<Record<string, unknown>>;
};
export type UiStyleEntry = {
    readonly property: UiDriveKey;
    readonly signal: UiAnySignal;
};
export type ExtractedUiStyle = {
    readonly staticStyle: unknown;
    readonly entries: readonly UiStyleEntry[];
};
export declare function isUiSignal(value: unknown): value is UiAnySignal;
/** Pure JS piecewise-linear interpolation matching `ScrollRules.kt` and `SvelteScrollDriveRules.swift` bit-for-bit. */
export declare function evalUiInterpolate(x: number, inputs: readonly number[], outputs: readonly number[], extrapLeft?: UiExtrapolate, extrapRight?: UiExtrapolate): number;
/** Premultiplied-alpha ARGB blend matching `ScrollRules.blendArgb` and `SvelteScrollDriveRules.blendArgb`. */
export declare function blendArgb(from: number, to: number, tRaw: number): number;
/** Piecewise premultiplied-alpha ARGB interpolation matching `ScrollRules.interpolateColor`. */
export declare function evalUiInterpolateColor(x: number, inputs: readonly number[], colorsArgb: readonly number[]): number;
export declare function argbToCssRgba(argb: number): string;
/** Vertical scroll offset signal bound directly to a `ScrollView` / `List` handle or lazy getter. */
export declare function scrollY(target: UiTargetRef | (() => UiTargetRef)): UiScrollSignal;
/** Horizontal scroll offset signal bound directly to a `ScrollView` / `List` handle or lazy getter. */
export declare function scrollX(target: UiTargetRef | (() => UiTargetRef)): UiScrollSignal;
/** Frame-synchronized native keyboard height signal (`KeyboardDrive` on Android, `SvelteKeyboardDrive` on iOS). */
export declare function keyboardHeight(options?: {
    closedOffset?: number;
    openedOffset?: number;
    enabled?: boolean;
}): UiKeyboardSignal;
/** Imperative UI-thread mutable value driving `flushVisualBatch` and `EngineAnimator` with zero Fabric clones. */
export declare function uiState(initial: number): UiStateSignal<number>;
export declare function uiState(initial: string): UiStateSignal<string>;
export declare function uiState<T extends number | string>(initial: T): UiStateSignal<T>;
/** Piecewise-linear UI-thread scalar interpolation backed by `ScrollDrive` or `uiState` visual batches. */
export declare function interpolate(source: UiNumericSource, inputRange: readonly number[], outputRange: readonly number[], options?: {
    extrapolate?: UiExtrapolate;
    extrapolateLeft?: UiExtrapolate;
    extrapolateRight?: UiExtrapolate;
}): UiInterpolatedNumber;
/** Premultiplied-alpha UI-thread color interpolation backed by `ScrollDrive` or `uiState` visual batches. */
export declare function interpolateColor(source: UiNumericSource, inputRange: readonly number[], outputRange: readonly (string | number)[]): UiInterpolatedColor;
/** Fast O(N) probe: true iff `style` (nested style object/array/transform) contains at least one UI-thread signal. */
export declare function hasUiSignal(style: unknown): boolean;
/**
 * Splits a React Native style (object or nested array) containing UI-thread signals into:
 * 1. `staticStyle`: a plain React Native style where each signal is replaced by its Frame-0 initial value, and
 * 2. `entries`: the ordered list of `(property, signal)` bindings for native UI-thread attachment.
 */
export declare function extractUiStyle(style: unknown): ExtractedUiStyle;

import type { HostHandle } from "./fabric/host.js";
export type ScrollExtrapolate = "clamp" | "extend" | "identity";
export type ScrollAxis = "y" | "x";
export type ScrollDriveProperty = "opacity" | "translateX" | "translateY" | "scaleX" | "scaleY" | "rotate" | "borderRadius";
export type ScrollDriveColorProperty = "backgroundColor" | "borderColor";
export type ScrollTargetRef = HostHandle | number | null | undefined;
export type ScrollInterpolateBinding = {
    readonly kind: "interpolate";
    readonly target: ScrollTargetRef;
    readonly property: ScrollDriveProperty;
    readonly inputRange: readonly number[];
    readonly outputRange: readonly number[];
    readonly axis?: ScrollAxis;
    readonly extrapolate?: ScrollExtrapolate;
    readonly extrapolateLeft?: ScrollExtrapolate;
    readonly extrapolateRight?: ScrollExtrapolate;
};
export type ScrollColorBinding = {
    readonly kind: "color";
    readonly target: ScrollTargetRef;
    readonly property: ScrollDriveColorProperty;
    readonly inputRange: readonly number[];
    readonly outputRange: readonly (string | number)[];
    readonly axis?: ScrollAxis;
};
export type ScrollStickyBinding = {
    readonly kind: "sticky";
    readonly target: ScrollTargetRef;
    readonly start: number;
    readonly end?: number;
    readonly axis?: ScrollAxis;
};
export type ScrollHideBinding = {
    readonly kind: "hide";
    readonly target: ScrollTargetRef;
    readonly height: number;
    readonly threshold?: number;
    /** `true` (default) slides a top header upward (`-offset`); `false` slides a bottom bar downward (`+offset`). */
    readonly hideUp?: boolean;
    readonly axis?: ScrollAxis;
};
export type ScrollThresholdBinding = {
    readonly kind: "threshold";
    readonly threshold: number;
    readonly hysteresis?: number;
    readonly axis?: ScrollAxis;
    readonly target?: ScrollTargetRef;
    readonly onChange: (above: boolean) => void;
};
export type ScrollDriveBinding = ScrollInterpolateBinding | ScrollColorBinding | ScrollStickyBinding | ScrollHideBinding | ScrollThresholdBinding;
export type ScrollDriveHandle = {
    readonly native: boolean;
    dispose(): void;
};
/** Wire ids matching `ScrollRules.kt` and `SvelteScrollDriveRules.swift`. */
export declare const SCROLL_PROP_IDS: Readonly<Record<ScrollDriveProperty | ScrollDriveColorProperty, number>>;
export declare const SCROLL_EXTRAP_IDS: Readonly<Record<ScrollExtrapolate, number>>;
/** Pure JS reference evaluator matching `ScrollRules.interpolate` for fallback and compiler equivalence tests. */
export declare function evalScrollInterpolate(x: number, inputs: readonly number[], outputs: readonly number[], extrapLeft?: ScrollExtrapolate, extrapRight?: ScrollExtrapolate): number;
/** Pure JS reference evaluator matching `ScrollRules.stickyOffset`. */
export declare function evalScrollSticky(scrollDp: number, startDp: number, endDp?: number): number;
/** Convenience builder for scalar/transform scroll interpolation bindings. */
export declare function scrollInterpolate(target: ScrollTargetRef, property: ScrollDriveProperty, inputRange: readonly number[], outputRange: readonly number[], options?: {
    axis?: ScrollAxis;
    extrapolate?: ScrollExtrapolate;
    extrapolateLeft?: ScrollExtrapolate;
    extrapolateRight?: ScrollExtrapolate;
}): ScrollInterpolateBinding;
/** Convenience builder for premultiplied-alpha ARGB color scroll bindings. */
export declare function scrollColor(target: ScrollTargetRef, property: ScrollDriveColorProperty, inputRange: readonly number[], outputRange: readonly (string | number)[], options?: {
    axis?: ScrollAxis;
}): ScrollColorBinding;
/** Convenience builder for sticky scroll pinning. */
export declare function scrollSticky(target: ScrollTargetRef, start: number, end?: number, axis?: ScrollAxis): ScrollStickyBinding;
/** Convenience builder for hide-on-scroll top headers (`hideUp: true`) or bottom bars (`hideUp: false`). */
export declare function scrollHide(target: ScrollTargetRef, height: number, options?: {
    threshold?: number;
    hideUp?: boolean;
    axis?: ScrollAxis;
}): ScrollHideBinding;
/** Convenience builder for hysteresis-debounced threshold notifications back to JS. */
export declare function scrollThreshold(threshold: number, onChange: (above: boolean) => void, options?: {
    hysteresis?: number;
    axis?: ScrollAxis;
    target?: ScrollTargetRef;
}): ScrollThresholdBinding;
/**
 * Attaches one or more declarative UI-thread scroll bindings to `scrollRef`.
 * Safe to call during mount before the native views finish committing: the native driver
 * queues early registrations and replays them as soon as both views mount.
 */
export declare function bindScrollDrive(scrollRef: ScrollTargetRef, bindings: readonly ScrollDriveBinding[]): ScrollDriveHandle;

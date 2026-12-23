/** Native UI-thread motion graph batched via `DirectMotionBackend`. */
import type { DirectRect } from "./host-context.js";
export declare const MOTION_MAX_NODES = 2048;
export declare const MOTION_MAX_BINDINGS = 4096;
export declare const MOTION_MAX_STOPS = 8;
export declare const MOTION_CMD_CREATE_VALUE = 1;
export declare const MOTION_CMD_SET_VALUE = 2;
export declare const MOTION_CMD_TIMING = 3;
export declare const MOTION_CMD_SPRING = 4;
export declare const MOTION_CMD_CANCEL = 5;
export declare const MOTION_CMD_RELEASE_NODE = 6;
export declare const MOTION_CMD_DERIVE = 7;
export declare const MOTION_CMD_BIND_PROP = 8;
export declare const MOTION_CMD_UNBIND_PROP = 9;
export declare const MOTION_CMD_UNBIND_TAG = 10;
export declare const MOTION_CMD_BIND_SCROLL = 11;
export declare const MOTION_CMD_BIND_KEYBOARD = 12;
export declare const MOTION_CMD_SEQUENCE_STEP = 13;
export declare const MOTION_CMD_DECAY = 14;
export declare const MOTION_CMD_SET_NODE_OWNER = 15;
export declare const MOTION_CMD_KEYFRAME_TRACK = 16;
export declare const MOTION_CMD_CANCEL_TRACK = 17;
export declare const MOTION_CMD_ARM_FLIP = 18;
export declare const MOTION_CMD_UNBIND_KEYBOARD = 19;
export declare const MOTION_CMD_UNBIND_PROP_RESTORE = 20;
export declare const MOTION_CMD_BIND_TEXT_FORMAT = 21;
export declare const MOTION_CMD_UNBIND_TEXT_FORMAT = 22;
export declare const MOTION_CMD_SET_TAG_VISIBILITY = 23;
export declare const MOTION_TEXT_FMT_GROUPING: number;
export declare const MOTION_TEXT_FMT_ARABIC_DIGITS: number;
export declare const MOTION_TEXT_FMT_PLUS_SIGN: number;
export declare const MOTION_TEXT_FMT_CLAMP: number;
export declare const MOTION_TEXT_FMT_STEP: number;
export declare const MOTION_ANIM_TIMING = 1;
export declare const MOTION_ANIM_SPRING = 2;
export declare const MOTION_EASE_LINEAR = 0;
export declare const MOTION_EASE_CUBIC_OUT = 1;
export declare const MOTION_EASE_CUBIC_IN_OUT = 2;
export declare const MOTION_EASE_QUAD_OUT = 3;
export declare const MOTION_EASE_BEZIER = 4;
export declare const MOTION_EXTRAP_CLAMP = 0;
export declare const MOTION_EXTRAP_EXTEND = 1;
export declare const MOTION_EXTRAP_IDENTITY = 2;
export declare const MOTION_EXTRAP_DUAL_FLAG = 256;
export declare const MOTION_OP_INTERP = 1;
export declare const MOTION_OP_ADD = 2;
export declare const MOTION_OP_SUB = 3;
export declare const MOTION_OP_MUL = 4;
export declare const MOTION_OP_DIV = 5;
export declare const MOTION_OP_MIN = 6;
export declare const MOTION_OP_MAX = 7;
export declare const MOTION_OP_CLAMP = 8;
export declare const MOTION_OP_AFFINE = 9;
export declare const MOTION_OP_STEP = 10;
export declare const MOTION_OP_ABS = 11;
export declare const MOTION_OP_SCROLL_STICKY = 12;
export declare const MOTION_OP_SCROLL_HIDE = 13;
export declare const MOTION_OP_SCROLL_THRESHOLD = 14;
export declare const MOTION_TRACK_OPACITY: number;
export declare const MOTION_TRACK_TRANSFORM: number;
export declare const MOTION_TRACK_BG: number;
export declare const MOTION_TRACK_RADIUS: number;
export declare const MOTION_TRACK_BORDER_COLOR: number;
export declare const MOTION_FILL_NONE = 0;
export declare const MOTION_FILL_FORWARDS = 1;
export declare const MOTION_FILL_BACKWARDS = 2;
export declare const MOTION_FILL_BOTH = 3;
export declare const MOTION_THRESHOLD_FINISH_SEQ = 1073741823;
export declare const MOTION_PROP_CODES: {
    readonly opacity: 1;
    readonly translateX: 2;
    readonly translateY: 3;
    readonly scaleX: 4;
    readonly scaleY: 5;
    readonly scale: 6;
    readonly rotate: 7;
    readonly backgroundColor: 8;
    readonly borderColor: 9;
    readonly borderRadius: 10;
    readonly zIndex: 11;
    readonly width: 12;
    readonly height: 13;
    readonly top: 14;
    readonly originX: 15;
    readonly originY: 16;
    readonly left: 17;
    readonly pointerEvents: 18;
    readonly textColor: 19;
    readonly canvasScrubX: 20;
    readonly canvasProgress: 21;
};
export type MotionPropName = keyof typeof MOTION_PROP_CODES;
export type MotionColorPropName = "backgroundColor" | "borderColor" | "textColor";
export type MotionScalarPropName = Exclude<MotionPropName, MotionColorPropName>;
export type MotionExtrapolate = "clamp" | "extend" | "identity";
export type MotionEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut" | readonly [number, number, number, number];
export interface MotionTargetLike {
    readonly tag?: number;
    readonly getNativeTag?: () => number | null | undefined;
    readonly getScrollHandle?: () => {
        readonly tag?: number;
        readonly onTagReady?: (fn: (tag: number) => void) => () => void;
    } | null | undefined;
    readonly onTagReady?: (fn: (tag: number) => void) => () => void;
    readonly getBoundingClientRect?: () => DirectRect | null;
}
export type MotionTargetRef = MotionTargetLike | number | null | undefined;
export interface MotionTimingOptions {
    readonly duration?: number;
    readonly easing?: MotionEasing;
    readonly delay?: number;
    readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}
export interface MotionSpringOptions {
    readonly stiffness?: number;
    readonly damping?: number;
    readonly mass?: number;
    readonly velocity?: number;
    readonly overshootClamping?: boolean;
    readonly restDisplacementThreshold?: number;
    readonly restSpeedThreshold?: number;
    readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}
export interface MotionDecayOptions {
    readonly velocity: number;
    readonly deceleration?: number;
    readonly clamp?: readonly [number, number];
    readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}
export type MotionSequenceStep = {
    readonly kind: "timing";
    readonly toValue: number;
    readonly duration?: number;
    readonly easing?: MotionEasing;
    readonly delay?: number;
} | {
    readonly kind: "spring";
    readonly toValue: number;
    readonly stiffness?: number;
    readonly damping?: number;
    readonly mass?: number;
    readonly overshootClamping?: boolean;
    readonly restDisplacementThreshold?: number;
    readonly restSpeedThreshold?: number;
};
export interface MotionNode {
    readonly id: number;
    dispose(): void;
}
export interface MotionValue extends MotionNode {
    value: number;
    set(v: number): void;
    timing(toValue: number, options?: MotionTimingOptions): void;
    spring(toValue: number, options?: MotionSpringOptions): void;
    decay(options: MotionDecayOptions): void;
    sequence(steps: readonly MotionSequenceStep[], onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void): void;
    cancel(): void;
}
export type MotionDerived = MotionNode;
export type MotionScalarBindingSpec = MotionNode | readonly [MotionNode, readonly number[], readonly number[], MotionExtrapolate?] | {
    readonly source: MotionNode;
    readonly input?: readonly number[];
    readonly output?: readonly number[];
    readonly extrapolate?: MotionExtrapolate;
    readonly extrapolateLeft?: MotionExtrapolate;
    readonly extrapolateRight?: MotionExtrapolate;
};
export interface MotionColorBindingSpec {
    readonly source: MotionNode;
    readonly input: readonly number[];
    readonly colors: readonly (string | number)[];
    readonly extrapolate?: MotionExtrapolate;
}
export type MotionBindingsMap = Partial<Record<MotionScalarPropName, MotionScalarBindingSpec>> & Partial<Record<MotionColorPropName, MotionColorBindingSpec>>;
export interface MotionBindHandle {
    readonly tag: number;
    readonly native: boolean;
    dispose(restoreBase?: boolean): void;
}
export declare function registerMotionTrackFinishHandler(handler: ((id: number, finished: boolean) => void) | null): void;
export declare function flushMotion(): boolean;
export declare function resetMotionJsStateForTest(): void;
/** Internal helper for gesture host to mirror native-driven values back to JS without echoing `SET_VALUE`. */
export declare function syncMotionValueMirror(id: number, value: number): void;
/** Routes a `motionFinish` event from `DirectEventRing` (value anims, keyframe tracks, and scroll thresholds). */
export declare function dispatchMotionFinishEvent(id: number, seq: number, finished: boolean, value: number, finishedAtMs?: number): boolean;
/** Resolves a Svelte ref (`bind:this`), `<List>`, or raw numeric tag to a native view tag (`-1` if unmounted). */
export declare function resolveMotionTag(ref: MotionTargetRef): number;
/**
 * Runs `fn(tag)` immediately if `ref` already has a committed native tag (`> 0`), or defers via
 * `DirectHostHandle.onTagReady` until right after the node's `OP_CREATE` commits on C++ Core.
 * Returns a cancellation function that suppresses deferred execution if disposed before commit.
 */
export declare function whenMotionTagReady(ref: MotionTargetRef, fn: (tag: number) => void): () => void;
/** Synchronous, zero-callback native layout/bounds readback backed by `DirectEngineCore::getBoundingClientRect` or iOS Fabric. */
export declare function measureNodeRect(ref: MotionTargetRef, includeTransform?: boolean): DirectRect | null;
export declare function createMotionValue(initial: number): MotionValue;
export declare function motionInterp(source: MotionNode, input: readonly number[], output: readonly number[], extrapolate?: MotionExtrapolate, extrapolateLeft?: MotionExtrapolate, extrapolateRight?: MotionExtrapolate): MotionDerived;
export declare function motionAffine(source: MotionNode, mul: number, add?: number): MotionDerived;
export declare function motionAdd(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionSub(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionMul(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionDiv(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionMin(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionMax(a: MotionNode, b: MotionNode): MotionDerived;
export declare function motionClamp(source: MotionNode, minVal: number, maxVal: number): MotionDerived;
export declare function motionStep(source: MotionNode, threshold: number, highValue?: number): MotionDerived;
export declare function motionAbs(source: MotionNode): MotionDerived;
/** Derived sticky-pin scroll offset matching `ScrollRules.stickyOffset`. */
export declare function motionScrollSticky(source: MotionNode, startDp: number, endDp?: number): MotionDerived;
/** Derived hide-on-scroll header/bar offset matching `ScrollRules.stepHide`. */
export declare function motionScrollHide(source: MotionNode, heightDp: number, thresholdDp?: number, hideUp?: boolean): MotionDerived;
/** Hysteresis-debounced scroll threshold observer emitting zero-JSON `MotionFinish` crossings. */
export declare function motionScrollThreshold(source: MotionNode, thresholdDp: number, hysteresisDp: number, onChange: (above: boolean) => void): MotionDerived;
/** Associates a motion node with an owning view tag for automatic teardown on slot reclaim. */
export declare function motionSetNodeOwner(node: MotionNode, ownerTag: number): void;
export interface MotionKeyframeTracks {
    readonly opacities?: readonly number[] | null;
    readonly transforms?: readonly number[] | null;
    readonly radii?: readonly number[] | null;
    readonly bgs?: readonly number[] | null;
    readonly borderColors?: readonly number[] | null;
}
/** Starts a native UI-thread keyframe track animation directly inside `MotionGraphCore` (Android + iOS). */
export declare function motionStartKeyframeTrack(trackId: number, targetTag: number, delayMs: number, durationMs: number, fill: number, easingCode: number, trackMask: number, frames: number, tracks: MotionKeyframeTracks): boolean;
/** Cancels an active keyframe track and restores base props cleanly on Android + iOS. */
export declare function motionCancelKeyframeTrack(trackId: number, targetTag: number): boolean;
/** Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on Android + iOS. */
export declare function motionArmFlip(targetTag: number, durationMs: number, easingCode: number): boolean;
export declare function motionBind(target: MotionTargetRef, bindings: MotionBindingsMap): MotionBindHandle;
/** Formatting options for UI-thread numeric text bindings (`motionBindText`). */
export interface MotionTextFormatOptions {
    /** Number of fraction digits `0..6` (default `0`). */
    readonly decimals?: number;
    /** Insert thousands separator (`groupingChar`, default `','`) when `true` (default `true`). */
    readonly grouping?: boolean;
    /** Grouping character (single ASCII byte, default `','`). */
    readonly groupingChar?: string;
    /** Decimal separator character (single ASCII byte, default `'.'`). */
    readonly decimalChar?: string;
    /** Render Eastern Arabic-Indic digits `٠١٢٣٤٥٦٧٨٩` (default `false`). */
    readonly arabicDigits?: boolean;
    /** Prepend `'+'` for strictly positive values (default `false`). */
    readonly plusSign?: boolean;
    /** Linear multiplier applied before formatting (`value * scale + offset`, default `1`). */
    readonly scale?: number;
    /** Additive offset applied after `scale` (default `0`). */
    readonly offset?: number;
    /** Optional inclusive clamp `[min, max]` applied before rounding. */
    readonly min?: number;
    readonly max?: number;
    /** Optional quantization step (e.g. `100` rounds to nearest 100). */
    readonly step?: number;
    /** Optional UTF-8 prefix (`<= 24` bytes, e.g. `"$"` or `"SAR "`). */
    readonly prefix?: string;
    /** Optional UTF-8 suffix (`<= 24` bytes, e.g. `" SAR"`, `"%"`, `" ر.س"`). */
    readonly suffix?: string;
}
/**
 * Binds a `MotionNode` directly to a native `EngineText` / `DirectTextView` on the UI thread,
 * formatting currency, percentages, counts, or Arabic-Indic numerals with zero JS commits and zero Yoga passes.
 */
export declare function motionBindText(target: MotionTargetRef, source: MotionNode, options?: MotionTextFormatOptions): MotionBindHandle;
/** Binds a scrollable view's offset (dp) directly into a `MotionValue` on the UI thread. */
export declare function motionBindScroll(scrollTarget: MotionTargetRef, value: MotionValue, options?: {
    readonly axis?: "y" | "x";
    readonly clampMax?: number;
}): () => void;
/** Binds native IME keyboard height (dp) and progress (`0..1`) directly into `MotionValue`s on UI thread. */
export declare function motionBindKeyboard(options: {
    readonly height?: MotionValue;
    readonly progress?: MotionValue;
}): () => void;
/** Updates a target view tag's 2-bit visibility state in `MotionGraphCore` (`0=Visible, 1=Offscreen, 2=Occluded, 3=Background`). */
export declare function motionSetTagVisibility(target: MotionTargetRef, visibility: number): boolean;
export interface LazyMotionPressOptions {
    /** Scale while pressed (`default: 0.96`). */
    readonly pressedScale?: number;
    /** Optional opacity while pressed (omitted = scale-only). */
    readonly pressedOpacity?: number;
    /** Spring config for press/release. */
    readonly stiffness?: number;
    readonly damping?: number;
    readonly mass?: number;
}
export interface LazyMotionPressHandle {
    /** True while a native `MotionValue` + binding is currently active (false while idle). */
    readonly active: boolean;
    pressIn(): void;
    pressOut(): void;
    dispose(): void;
}
/**
 * Demand-allocated press-scale feedback helper: allocates **0** `MotionValue` nodes and **0** native
 * bindings while idle, lazily attaching on `pressIn()` and releasing cleanly after `pressOut()` settles.
 * Prevents 100s of idle buttons on large screens from saturating MotionGraph node/binding pools.
 */
export declare function createLazyMotionPress(target: MotionTargetRef, options?: LazyMotionPressOptions): LazyMotionPressHandle;

/** Native UI-thread motion graph batched via `DirectMotionBackend`. */
import type { DirectRect } from "./host-context.js";
export declare const MOTION_MAX_NODES = 512;
export declare const MOTION_MAX_BINDINGS = 1024;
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
export declare const MOTION_ANIM_TIMING = 1;
export declare const MOTION_ANIM_SPRING = 2;
export declare const MOTION_EASE_LINEAR = 0;
export declare const MOTION_EASE_CUBIC_OUT = 1;
export declare const MOTION_EASE_CUBIC_IN_OUT = 2;
export declare const MOTION_EASE_QUAD_OUT = 3;
export declare const MOTION_EASE_BEZIER = 4;
export declare const MOTION_EXTRAP_CLAMP = 0;
export declare const MOTION_EXTRAP_EXTEND = 1;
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
};
export type MotionPropName = keyof typeof MOTION_PROP_CODES;
export type MotionColorPropName = "backgroundColor" | "borderColor" | "textColor";
export type MotionScalarPropName = Exclude<MotionPropName, MotionColorPropName>;
export type MotionExtrapolate = "clamp" | "extend";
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
    readonly onFinish?: (finished: boolean, value: number) => void;
}
export interface MotionSpringOptions {
    readonly stiffness?: number;
    readonly damping?: number;
    readonly mass?: number;
    readonly velocity?: number;
    readonly overshootClamping?: boolean;
    readonly restDisplacementThreshold?: number;
    readonly restSpeedThreshold?: number;
    readonly onFinish?: (finished: boolean, value: number) => void;
}
export interface MotionDecayOptions {
    readonly velocity: number;
    readonly deceleration?: number;
    readonly clamp?: readonly [number, number];
    readonly onFinish?: (finished: boolean, value: number) => void;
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
    sequence(steps: readonly MotionSequenceStep[], onFinish?: (finished: boolean, value: number) => void): void;
    cancel(): void;
}
export type MotionDerived = MotionNode;
export type MotionScalarBindingSpec = MotionNode | readonly [MotionNode, readonly number[], readonly number[], MotionExtrapolate?] | {
    readonly source: MotionNode;
    readonly input?: readonly number[];
    readonly output?: readonly number[];
    readonly extrapolate?: MotionExtrapolate;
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
export declare function flushMotion(): boolean;
export declare function resetMotionJsStateForTest(): void;
/** Internal helper for gesture host to mirror native-driven values back to JS without echoing `SET_VALUE`. */
export declare function syncMotionValueMirror(id: number, value: number): void;
/** Routes a `motionFinish` event from `DirectEventRing` or iOS `SvelteMotionModule`. */
export declare function dispatchMotionFinishEvent(id: number, seq: number, finished: boolean, value: number): boolean;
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
export declare function motionInterp(source: MotionNode, input: readonly number[], output: readonly number[], extrapolate?: MotionExtrapolate): MotionDerived;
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
export declare function motionBind(target: MotionTargetRef, bindings: MotionBindingsMap): MotionBindHandle;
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

/** Native UI-thread gestures batched via `DirectGestureBackend`. */
import { type MotionTargetRef, type MotionValue } from "./motion.js";
export declare const GESTURE_PHASE_ACTIVE = 1;
export declare const GESTURE_PHASE_UPDATE = 2;
export declare const GESTURE_PHASE_END = 3;
export declare const GESTURE_PHASE_CANCEL = 4;
export declare const GESTURE_PHASE_BEGIN = 5;
export type PanDriveMode = "absolute" | "addStart" | "rubber";
export interface NativeGestureEvent {
    readonly target: number;
    readonly gestureId: number;
    readonly phase: number;
    readonly state: number;
    readonly translationX: number;
    readonly translationY: number;
    readonly velocityX: number;
    readonly velocityY: number;
    readonly x: number;
    readonly y: number;
    readonly scale: number;
    readonly rotation: number;
    readonly rotationDeg: number;
    readonly absoluteY: number;
}
export interface PanDriveConfig {
    readonly value: MotionValue;
    readonly mode?: PanDriveMode;
    readonly scale?: number;
    readonly min?: number;
    readonly max?: number;
    readonly rubberLinearEnd?: number;
    readonly rubberFactor?: number;
}
export interface PanGestureConfig {
    readonly enabled?: boolean;
    readonly maxPointers?: number;
    readonly minDistance?: number;
    /** `[minNeg, maxPos]` dp (use `NaN` for an unbounded side). */
    readonly activeOffsetX?: readonly [number, number];
    readonly activeOffsetY?: readonly [number, number];
    readonly failOffsetX?: readonly [number, number];
    readonly failOffsetY?: readonly [number, number];
    readonly edge?: {
        readonly side: "left" | "right";
        readonly zoneDp: number;
    };
    readonly onlyWhenScrollTop?: boolean;
    /** Allow this Pan to recognize concurrently with native scrollable children (e.g. ScrollView/List) without cancelling their touch stream. */
    readonly simultaneousWithNative?: boolean;
    readonly emitUpdates?: boolean;
    readonly driveX?: PanDriveConfig;
    readonly driveY?: PanDriveConfig;
    readonly arm?: {
        readonly value?: MotionValue;
        readonly threshold: number;
        readonly disarmThreshold?: number;
    };
    readonly onBegin?: (ev: NativeGestureEvent) => void;
    readonly onActive?: (ev: NativeGestureEvent) => void;
    readonly onUpdate?: (ev: NativeGestureEvent) => void;
    readonly onEnd?: (ev: NativeGestureEvent) => void;
    readonly onCancel?: (ev: NativeGestureEvent) => void;
}
export interface TapGestureConfig {
    readonly enabled?: boolean;
    readonly numberOfTaps?: number;
    readonly maxDurationMs?: number;
    readonly maxDistanceDp?: number;
    readonly onBegin?: (ev: NativeGestureEvent) => void;
    readonly onEnd?: (ev: NativeGestureEvent) => void;
    readonly onCancel?: (ev: NativeGestureEvent) => void;
}
export interface LongPressGestureConfig {
    readonly enabled?: boolean;
    readonly minDurationMs?: number;
    readonly maxDistanceDp?: number;
    readonly emitUpdates?: boolean;
    readonly onBegin?: (ev: NativeGestureEvent) => void;
    readonly onActive?: (ev: NativeGestureEvent) => void;
    readonly onUpdate?: (ev: NativeGestureEvent) => void;
    readonly onEnd?: (ev: NativeGestureEvent) => void;
    readonly onCancel?: (ev: NativeGestureEvent) => void;
}
export interface PinchGestureConfig {
    readonly enabled?: boolean;
    readonly scaleValue?: MotionValue;
    readonly focalXValue?: MotionValue;
    readonly focalYValue?: MotionValue;
    readonly minScale?: number;
    readonly maxScale?: number;
    readonly emitUpdates?: boolean;
    readonly onBegin?: (ev: NativeGestureEvent) => void;
    readonly onActive?: (ev: NativeGestureEvent) => void;
    readonly onUpdate?: (ev: NativeGestureEvent) => void;
    readonly onEnd?: (ev: NativeGestureEvent) => void;
    readonly onCancel?: (ev: NativeGestureEvent) => void;
}
export interface RotationGestureConfig {
    readonly enabled?: boolean;
    /** MotionValue driven in degrees (matches `motionBind(target, { rotate })`). */
    readonly rotationValue?: MotionValue;
    readonly focalXValue?: MotionValue;
    readonly focalYValue?: MotionValue;
    readonly emitUpdates?: boolean;
    readonly onBegin?: (ev: NativeGestureEvent) => void;
    readonly onActive?: (ev: NativeGestureEvent) => void;
    readonly onUpdate?: (ev: NativeGestureEvent) => void;
    readonly onEnd?: (ev: NativeGestureEvent) => void;
    readonly onCancel?: (ev: NativeGestureEvent) => void;
}
export interface NativeGestureHandle {
    readonly gestureId: number;
    readonly tag: number;
    setEnabled(enabled: boolean): void;
    dispose(): void;
}
export declare function flushGestures(): boolean;
export declare function resetGestureJsStateForTest(): void;
/** Active native gesture registration counts for QA churn diagnostics. */
export declare function gestureHostStats(): {
    readonly records: number;
    readonly handlers: number;
    readonly eventHandlers: number;
};
/** Routes native gesture events from `DirectEventRing` or iOS `SvelteGestureModule`. */
export declare function dispatchNativeGestureEvent(payload: Record<string, unknown>): boolean;
export declare function attachPanGesture(target: MotionTargetRef, config: PanGestureConfig): NativeGestureHandle;
export declare function attachTapGesture(target: MotionTargetRef, config: TapGestureConfig): NativeGestureHandle;
/** Attaches a native UI-thread LongPress recognizer. */
export declare function attachLongPressGesture(target: MotionTargetRef, config: LongPressGestureConfig): NativeGestureHandle;
export declare function attachPinchGesture(target: MotionTargetRef, config: PinchGestureConfig): NativeGestureHandle;
/** Attaches a native UI-thread two-finger Rotation recognizer (simultaneous-compatible with Pinch). */
export declare function attachRotationGesture(target: MotionTargetRef, config: RotationGestureConfig): NativeGestureHandle;

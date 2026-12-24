import { type AnimationOptions, type Keyframe, type NativeAnimation, type NativeNode } from "../renderer.js";
import { type TransformOp } from "./dom-style.js";
import type { HostHandle } from "./host.js";
import { type Spec } from "./keyframes.js";
export type EngineAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";
export type PackedTracks = {
    trackMask: number;
    frames: number;
    opacities: number[] | null;
    transforms: number[] | null;
    bgs: number[] | null;
    radii: number[] | null;
    borderColors: number[] | null;
};
/**
 * Checks whether `spec` can run natively on `MotionGraphCore` (`KeyframeTrack`) and packs its
 * keyframe tracks into flat numeric arrays. Rejects layout keys, unsupported ops, `%` translates,
 * or custom `transformOrigin`.
 */
export declare const packEngineSpec: (spec: Spec) => PackedTracks | null;
/**
 * Runs `element.animate(keyframes, options)` natively on C++20 `MotionGraphCore` (`KeyframeTrack`)
 * across both Android (`Choreographer`) and iOS (`CADisplayLink`).
 */
export declare function tryEngineAnimate(node: NativeNode, tag: number, keyframes: readonly Keyframe[], options?: AnimationOptions): NativeAnimation | null;
/** Active native engine animations on `node`, for `element.getAnimations()`. */
export declare function engineGetAnimations(node: NativeNode): NativeAnimation[];
/** Current transform drawn by `MotionGraphCore` tracks on `node` for synchronous `getBoundingClientRect()`. */
export declare function engineDrawnTransform(node: NativeNode): {
    ops: TransformOp[] | null;
    origin: unknown;
} | null;
/**
 * Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on Android + iOS
 * inside `MotionGraphCore`. Subsequent layout moves/resizes animate purely on the native UI thread.
 */
export declare function armNativeFlip(target: HostHandle | number | null | undefined, durationMs?: number, easing?: EngineAnimEasing): boolean;
/** Test-only hook to clear active playback state between isolated suites. */
export declare function resetEngineAnimatorForTest(): void;

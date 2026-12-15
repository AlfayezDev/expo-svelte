/**
 * Native UI-thread engine animator bridge (`EngineAnimator.kt`).
 *
 * Plays standard paint-only Svelte transitions (`fade`, `fly`, `scale`, color/radius keyframes)
 * and `animate:flip` directly on Android's Choreographer without loading Reanimated's second
 * Hermes VM or performing Fabric shadow-tree clones.
 *
 * Intentionally imports ZERO modules from `#vendor/react-native-reanimated` or `#vendor/react-native-worklets`.
 */
import { type AnimationOptions, type Keyframe, type NativeAnimation, type NativeNode } from "../renderer.js";
import { type TransformOp } from "./dom-style.js";
import { type Spec } from "./keyframes.js";
import type { HostHandle } from "./host.js";
export type EngineAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";
export type EngineAnimatorHost = {
    /**
     * Starts a native UI-thread animation packed into 5 positional arguments (Expo Modules DSL max arity is 8):
     * `timing = [delayMs, durationMs]`, `meta = [fill, easing, trackMask, frames]`,
     * `tracks = [opacities, transforms, bgs, radii, borderColors]`.
     */
    engineAnimate?: (id: number, tag: number, timing: [number, number], meta: [number, number, number, number], tracks: [number[] | null, number[] | null, number[] | null, number[] | null, number[] | null]) => boolean;
    engineCancelAnim?: (id: number, tag: number) => boolean;
    engineArmFlip?: (tag: number, durationMs: number, easing: number) => boolean;
    addListener?: (event: string, listener: (payload: {
        id: number;
        finished: boolean;
    }) => void) => {
        remove(): void;
    };
};
type PackedTracks = {
    trackMask: number;
    frames: number;
    opacities: number[] | null;
    transforms: number[] | null;
    bgs: number[] | null;
    radii: number[] | null;
    borderColors: number[] | null;
};
/**
 * Checks whether `spec` can run natively on `EngineAnimator` without Reanimated, and packs its
 * keyframe tracks into flat numeric arrays. Returns `null` for layout animations, unsupported keys,
 * non-uniform transform op lists, percentage translates, or custom `transformOrigin`.
 */
export declare function packEngineSpec(spec: Spec): PackedTracks | null;
/**
 * Attempts to run `element.animate(keyframes, options)` natively on `EngineAnimator`.
 * Returns a `NativeAnimation` if handled natively (including empty/timer-only transitions),
 * or `null` if the spec requires Reanimated fallback (e.g. layout-animating `slide` or custom 3D).
 */
export declare function tryEngineAnimate(engine: EngineAnimatorHost, node: NativeNode, tag: number, keyframes: readonly Keyframe[], options?: AnimationOptions): NativeAnimation | null;
/** Active native engine animations on `node`, for `element.getAnimations()`. */
export declare function engineGetAnimations(node: NativeNode): NativeAnimation[];
/**
 * Current transform drawn by `EngineAnimator` on `node` (sampled deterministically at `performance.now()`),
 * so `layoutOf(node)` / `getBoundingClientRect()` sees exact mid-flight coordinates without loading Reanimated.
 */
export declare function engineDrawnTransform(node: NativeNode): {
    ops: TransformOp[] | null;
    origin: unknown;
} | null;
/** Registers the installed `SvelteEngine` native module so `armNativeFlip` avoids redundant lookups. */
export declare function setEngineAnimatorHost(host: EngineAnimatorHost | null): void;
/**
 * Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on a host view handle.
 * When armed, any subsequent layout move/resize animates purely on the native UI thread with zero JS reads.
 */
export declare function armNativeFlip(target: HostHandle | number | null | undefined, durationMs?: number, easing?: EngineAnimEasing): boolean;
/** Test-only hook to clear cached listener state between isolated suites. */
export declare function resetEngineAnimatorForTest(): void;
export {};

/**
 * Runtime JSI Transport Adapter for `DirectHost` (`src/direct/jsi-transport.ts`).
 *
 * Bridges `DirectHost`'s injectable `DirectEngineTransport` to the Android JSI host object
 * installed on Hermes (`globalThis.__svelteDirectEngine` from `DirectEngineJsi.cpp`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
import { type DirectCommitResult, type DirectHostContext, type DirectHostHooks, type DirectRect, type DirectResolvedAsset } from "./host-context.js";
import type { ForeignSlotAdapter } from "./slot-adapter.js";
import type { DirectEngineTelemetry } from "./telemetry.js";
import type { CoreStatusValue } from "./wire-constants.js";
export interface DirectDrainedEvent {
    readonly tag: number;
    readonly name: string;
    readonly payload: Record<string, unknown>;
}
/** Native JSI host object installed by `DirectEngineJsi.cpp` on `globalThis.__svelteDirectEngine`. */
export interface GlobalDirectEngineJsi {
    loadStyleAtomPool(ops: Int32Array, offsets: Uint32Array, lengths: Uint32Array, metaFlags: Uint32Array, strings: readonly string[]): CoreStatusValue;
    submitBatch(cmds: Int32Array, strings: readonly string[]): DirectCommitResult;
    getBoundingClientRect(tag: number, includeTransform?: boolean): DirectRect | null;
    getLayoutFrame?(tag: number): DirectRect | null;
    drainEvents?(): readonly DirectDrainedEvent[];
    motionBatch?(ints: Int32Array, floats: Float32Array): boolean;
    gestureBatch?(ints: Int32Array, floats: Float32Array): boolean;
    getTelemetry?(): DirectEngineTelemetry | null;
    resetTelemetry?(): void;
}
/** Air-gapped motion backend interface (Android JSI or iOS `SvelteMotion` Expo module). */
export interface DirectMotionBackend {
    motionBatch(ints: Int32Array, floats: Float32Array): boolean;
    getBoundingClientRect?(tag: number, includeTransform?: boolean): DirectRect | null;
}
/** Air-gapped gesture backend interface (Android JSI or iOS `SvelteGesture` Expo module). */
export interface DirectGestureBackend {
    gestureBatch(ints: Int32Array, floats: Float32Array): boolean;
}
/** Registers a platform-native Motion Graph backend (e.g. iOS `SvelteMotionModule`) without coupling `src/direct/` to Fabric/Expo. */
export declare function registerMotionBackend(backend: DirectMotionBackend | null): void;
/** Registers a platform-native Gesture Arena backend (e.g. iOS `SvelteGestureModule`) without coupling `src/direct/` to Fabric/Expo. */
export declare function registerGestureBackend(backend: DirectGestureBackend | null): void;
/** Returns the active native Motion Graph backend (Android Direct JSI or registered iOS backend), else `null`. */
export declare function getMotionBackend(): DirectMotionBackend | null;
/** Returns the active native Gesture Arena backend (Android Direct JSI or registered iOS backend), else `null`. */
export declare function getGestureBackend(): DirectGestureBackend | null;
export interface JsiDirectTransportHooks {
    readonly holdMounts?: () => void;
    readonly releaseMounts?: () => void;
    readonly dispatchCommand?: (tag: number, name: string, args: readonly unknown[]) => void;
    readonly setNativeProps?: (tag: number, props: Record<string, unknown>) => void;
    readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
    readonly onFirstCommit?: (surfaceId: number) => void;
    readonly onError?: (error: unknown) => void;
    readonly hooks?: DirectHostHooks;
}
/** Returns the native Direct Engine JSI binding if installed by `SvelteEngineModule`, else `null`. */
export declare function getDirectEngineJsi(): GlobalDirectEngineJsi | null;
/** Constructs a live production `DirectHostContext` backed by Hermes's `GlobalDirectEngineJsi`. */
export declare function createDefaultDirectHostContext(jsi: GlobalDirectEngineJsi, foreignAdapter: ForeignSlotAdapter | null, hooks?: JsiDirectTransportHooks): DirectHostContext;

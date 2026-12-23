/**
 * Runtime JSI Transport Adapter for `DirectHost` (`src/direct/jsi-transport.ts`).
 *
 * Bridges `DirectHost`'s injectable `DirectEngineTransport` to the Android JSI host object
 * installed on Hermes (`globalThis.__svelteDirectEngine` from `DirectEngineJsi.cpp`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import type { CommandBatchSlice } from "./command-wire.ts";
import {
  createHostContext,
  type DirectAtomPoolPayload,
  type DirectCommitResult,
  type DirectEngineTransport,
  type DirectHostContext,
  type DirectHostHooks,
  type DirectRect,
  type DirectResolvedAsset,
} from "./host-context.ts";
import type { ForeignSlotAdapter } from "./slot-adapter.ts";
import type { DirectEngineTelemetry } from "./telemetry.ts";
import type { CoreStatusValue } from "./wire-constants.ts";

export interface DirectDrainedEvent {
  readonly tag: number;
  readonly name: string;
  readonly payload: Record<string, unknown>;
}

/** Native JSI host object installed by `DirectEngineJsi.cpp` on `globalThis.__svelteDirectEngine`. */
export interface GlobalDirectEngineJsi {
  loadStyleAtomPool(
    ops: Int32Array,
    offsets: Uint32Array,
    lengths: Uint32Array,
    metaFlags: Uint32Array,
    strings: readonly string[],
  ): CoreStatusValue;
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

let motionBackendOverride: DirectMotionBackend | null = null;
let gestureBackendOverride: DirectGestureBackend | null = null;

/** Registers a platform-native Motion Graph backend (e.g. iOS `SvelteMotionModule`) without coupling `src/direct/` to Fabric/Expo. */
export function registerMotionBackend(backend: DirectMotionBackend | null): void {
  motionBackendOverride = backend;
}

/** Registers a platform-native Gesture Arena backend (e.g. iOS `SvelteGestureModule`) without coupling `src/direct/` to Fabric/Expo. */
export function registerGestureBackend(backend: DirectGestureBackend | null): void {
  gestureBackendOverride = backend;
}

/** Returns the active native Motion Graph backend (Android Direct JSI or registered iOS backend), else `null`. */
export function getMotionBackend(): DirectMotionBackend | null {
  const jsi = getDirectEngineJsi();
  if (jsi && typeof jsi.motionBatch === "function") return jsi as DirectMotionBackend;
  return motionBackendOverride;
}

/** Returns the active native Gesture Arena backend (Android Direct JSI or registered iOS backend), else `null`. */
export function getGestureBackend(): DirectGestureBackend | null {
  const jsi = getDirectEngineJsi();
  if (jsi && typeof jsi.gestureBatch === "function") return jsi as DirectGestureBackend;
  return gestureBackendOverride;
}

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
export function getDirectEngineJsi(): GlobalDirectEngineJsi | null {
  const binding = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
  return binding && typeof binding.submitBatch === "function" ? binding : null;
}

function createJsiDirectTransport(
  jsi: GlobalDirectEngineJsi,
  hooks: JsiDirectTransportHooks = {},
): DirectEngineTransport {
  // Cache JSI HostFunctions once at startup so hot commits never re-invoke `HostObject::get(...)`.
  const loadAtomPoolFn = jsi.loadStyleAtomPool.bind(jsi);
  const submitBatchFn = jsi.submitBatch.bind(jsi);
  const getRectFn = jsi.getBoundingClientRect.bind(jsi);
  const getLayoutFrameFn = jsi.getLayoutFrame ? jsi.getLayoutFrame.bind(jsi) : undefined;
  return {
    loadStyleAtomPool(pool: DirectAtomPoolPayload): CoreStatusValue {
      return loadAtomPoolFn(pool.ops, pool.offsets, pool.lengths, pool.metaFlags, pool.strings);
    },
    submitBatch(batch: CommandBatchSlice): DirectCommitResult {
      return submitBatchFn(batch.cmds, batch.strings);
    },
    getBoundingClientRect(tag: number, includeTransform: boolean): DirectRect | null {
      return getRectFn(tag, includeTransform);
    },
    getLayoutFrame: getLayoutFrameFn,
    holdMounts: hooks.holdMounts,
    releaseMounts: hooks.releaseMounts,
    dispatchCommand: hooks.dispatchCommand,
    setNativeProps: hooks.setNativeProps,
    onFirstCommit: hooks.onFirstCommit,
  };
}

/** Constructs a live production `DirectHostContext` backed by Hermes's `GlobalDirectEngineJsi`. */
export function createDefaultDirectHostContext(
  jsi: GlobalDirectEngineJsi,
  foreignAdapter: ForeignSlotAdapter | null,
  hooks: JsiDirectTransportHooks = {},
): DirectHostContext {
  return createHostContext({
    clock: { nowMs: () => Date.now() },
    transport: createJsiDirectTransport(jsi, hooks),
    foreignAdapter,
    resolveAssetSource: hooks.resolveAssetSource,
    onError: hooks.onError,
    hooks: hooks.hooks,
  });
}

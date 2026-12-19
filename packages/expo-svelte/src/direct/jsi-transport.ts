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
  SlotAllocator,
  type DirectAtomPoolPayload,
  type DirectCommitResult,
  type DirectEngineTransport,
  type DirectHostContext,
  type DirectHostHooks,
  type DirectRect,
  type DirectResolvedAsset,
} from "./host-context.ts";
import type { ForeignSlotAdapter } from "./slot-adapter.ts";
import type { CoreStatusValue } from "./wire-constants.ts";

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
  takePendingScroll?(tag: number): Record<string, unknown> | null;
  reclaimSlots(slots: readonly number[]): CoreStatusValue;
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

/** Wraps `globalThis.__svelteDirectEngine` as a `DirectEngineTransport` for `DirectHost`. */
export function createJsiDirectTransport(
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
  return {
    clock: { nowMs: () => Date.now() },
    scheduler: {
      scheduleMicrotask: (fn) => queueMicrotask(fn),
      setTimeout: (fn, delayMs) => setTimeout(fn, delayMs) as unknown as number,
      clearTimeout: (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    },
    transport: createJsiDirectTransport(jsi, hooks),
    foreignAdapter,
    resolveAssetSource: hooks.resolveAssetSource,
    onError: hooks.onError,
    hooks: hooks.hooks,
    allocator: new SlotAllocator(),
  };
}

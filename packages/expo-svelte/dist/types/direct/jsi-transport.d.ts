/**
 * Runtime JSI Transport Adapter for `DirectHost` (`src/direct/jsi-transport.ts`).
 *
 * Bridges `DirectHost`'s injectable `DirectEngineTransport` to the Android JSI host object
 * installed on Hermes (`globalThis.__svelteDirectEngine` from `DirectEngineJsi.cpp`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
import { type DirectCommitResult, type DirectEngineTransport, type DirectHostContext, type DirectHostHooks, type DirectRect, type DirectResolvedAsset } from "./host-context.js";
import type { ForeignSlotAdapter } from "./slot-adapter.js";
import type { CoreStatusValue } from "./wire-constants.js";
/** Native JSI host object installed by `DirectEngineJsi.cpp` on `globalThis.__svelteDirectEngine`. */
export interface GlobalDirectEngineJsi {
    loadStyleAtomPool(ops: Int32Array, offsets: Uint32Array, lengths: Uint32Array, metaFlags: Uint32Array, strings: readonly string[]): CoreStatusValue;
    submitBatch(cmds: Int32Array, strings: readonly string[]): DirectCommitResult;
    getBoundingClientRect(tag: number, includeTransform?: boolean): DirectRect | null;
    getLayoutFrame?(tag: number): DirectRect | null;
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
export declare function getDirectEngineJsi(): GlobalDirectEngineJsi | null;
/** Wraps `globalThis.__svelteDirectEngine` as a `DirectEngineTransport` for `DirectHost`. */
export declare function createJsiDirectTransport(jsi: GlobalDirectEngineJsi, hooks?: JsiDirectTransportHooks): DirectEngineTransport;
/** Constructs a live production `DirectHostContext` backed by Hermes's `GlobalDirectEngineJsi`. */
export declare function createDefaultDirectHostContext(jsi: GlobalDirectEngineJsi, foreignAdapter: ForeignSlotAdapter | null, hooks?: JsiDirectTransportHooks): DirectHostContext;

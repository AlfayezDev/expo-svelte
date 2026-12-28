/**
 * Injectable `HostContext` and Lockstep Generational SoA `SlotAllocator` (`src/direct/host-context.ts`).
 *
 * Zero module-level mutable singletons, zero ambient `Date.now`/`performance.now`/`setTimeout`/`rAF`.
 * Mirrors `NodeArena.h`'s 5-state slot lifecycle (`FREE -> ALLOCATED -> LIVE -> PENDING_RECLAIM -> FREE`),
 * FIFO free-ring, and bit-packed `[0x40020000..0x5FFFFFFE]` tags 1:1.
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
import type { CommandBatchSlice } from "./command-wire.js";
import type { ForeignSlotAdapter } from "./slot-adapter.js";
import { type CoreStatusValue, type KindValue } from "./wire-constants.js";
export interface DirectClock {
    nowMs(): number;
}
export interface DirectScheduler {
    scheduleMicrotask(fn: () => void): void;
    setTimeout(fn: () => void, delayMs: number): number;
    clearTimeout(id: number): void;
}
export interface DirectRect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
export interface DirectCommitResult {
    readonly status: CoreStatusValue;
    readonly reclaimedSlots?: readonly number[];
    readonly foreignFrames?: readonly {
        readonly slotTag: number;
        readonly widthPx: number;
        readonly heightPx: number;
        readonly widthDp: number;
        readonly heightDp: number;
    }[];
}
export interface DirectAtomPoolPayload {
    readonly ops: Int32Array;
    readonly offsets: Uint32Array;
    readonly lengths: Uint32Array;
    readonly metaFlags: Uint32Array;
    readonly strings: readonly string[];
}
/**
 * Transport boundary from TS `DirectHost` to native `DirectEngineCore` (Android JSI in production,
 * ASan+UBSan+LSan C++ worker or in-memory transport in single-seed E2E DST).
 */
export interface DirectEngineTransport {
    loadStyleAtomPool?(pool: DirectAtomPoolPayload): CoreStatusValue;
    submitBatch(batch: CommandBatchSlice): DirectCommitResult;
    getBoundingClientRect(tag: number, includeTransform: boolean): DirectRect | null;
    getLayoutFrame?(tag: number): DirectRect | null;
    holdMounts?(): void;
    releaseMounts?(): void;
    dispatchCommand?(tag: number, name: string, args: readonly unknown[]): void;
    setNativeProps?(tag: number, props: Record<string, unknown>): void;
    onFirstCommit?(surfaceId: number): void;
}
export interface DirectResolvedAsset {
    readonly uri?: string;
    readonly width?: number;
    readonly height?: number;
    readonly scale?: number;
}
export interface DirectHostHooks {
    /**
     * Optional transform invoked on an element's merged props before Direct style/prop encoding.
     * Used by `src/runtime/direct-runtime.ts` for interactive pseudo-state styles and `uiStyle`/`uiDrive`.
     */
    prepareProps?(node: unknown, tag: number, kind: KindValue, attrs: Readonly<Record<string, unknown>>, isNew: boolean): Readonly<Record<string, unknown>>;
    /** Last step before an element's flattened style is encoded: what a platform writes differently from the engine. */
    platformStyle?<S extends Readonly<Record<string, unknown>>>(style: S): S;
    /** Called immediately before a scheduled microtask/yield flush executes (`drainPendingEvents`). */
    onBeforeFlush?(): void;
    /** Called right after `DirectHost.flushSurface` commits a batch to native `DirectEngineCore`. */
    onPostFlush?(surfaceId: number, hadRemovals: boolean): void;
    /** Called when a Direct node is torn down from a surface (teardownSubtree / stopSurface). */
    onNodeUnmounted?(node: unknown, tag: number): void;
    /**
     * Optional reactive-tracking boundary (Svelte 5 `untrack`) used around every user `ref` attach/detach
     * callback so `$state` writes inside `ref={(h) => { el = h; }}` never throw `state_unsafe_mutation`
     * during `BLOCK_EFFECT` teardown, error-boundary recovery, or synchronous `flushAll()`.
     */
    untrack?<T>(fn: () => T): T;
}
export interface DirectHostContext {
    readonly clock: DirectClock;
    readonly scheduler: DirectScheduler;
    readonly transport: DirectEngineTransport;
    foreignAdapter: ForeignSlotAdapter | null;
    readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
    readonly onError?: (error: unknown) => void;
    readonly hooks?: DirectHostHooks;
    readonly allocator: SlotAllocator;
}
export interface AllocatedHandle {
    readonly slot: number;
    readonly gen: number;
    readonly tag: number;
}
/**
 * Lockstep Generational SoA `SlotAllocator` mirroring `native/svelte-core/core/NodeArena.h`.
 * Uses a FIFO ring buffer so deleted slots wait for Kotlin `reclaimSlots` confirmation and sit at the
 * tail of the free queue, maximizing reuse distance and preventing stale-handle ABA collisions.
 */
export declare class SlotAllocator {
    private cap;
    private gens;
    private states;
    private kinds;
    private surfaceIds;
    private freeRing;
    private freeHead;
    private freeTail;
    private freeCount;
    private activeCount;
    private pendingReclaimCount;
    constructor(initialCapacity?: number);
    get activeSlots(): number;
    get pendingReclaimSlots(): number;
    private grow;
    allocate(surfaceId: number, kind: KindValue): AllocatedHandle;
    markLive(slot: number): void;
    /** Transitions a slot to `PendingReclaim` (awaiting native Kotlin ack) OR immediately reclaims if never committed. */
    release(slot: number, immediateReclaim: boolean): void;
    reclaimSlot(slot: number): void;
    reclaimSlots(slots: readonly number[]): void;
    assertInvariants(): void;
}
export declare function createHostContext(deps: {
    clock?: DirectClock;
    scheduler?: DirectScheduler;
    transport: DirectEngineTransport;
    foreignAdapter?: ForeignSlotAdapter | null;
    resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
    onError?: (error: unknown) => void;
    hooks?: DirectHostHooks;
    initialSlotCapacity?: number;
}): DirectHostContext;

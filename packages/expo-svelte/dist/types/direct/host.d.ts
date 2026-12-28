/**
 * Direct Svelte Engine Host: Svelte 5 -> C++20 DirectEngineCore -> Kotlin/UIKit MountingManager.
 *
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 * Implements native view kinds and the `ForeignSlotAdapter` hook with no global singletons.
 */
import { type Invalidation, type NativeNode } from "../renderer.js";
import type { DirectHostContext, DirectRect } from "./host-context.js";
import { resolveFontFamilyForText, type DirectHostHandle, type DirectResizeListener, type DirectSurfaceConfig } from "./host-types.js";
import { DirectStyleAtomPool } from "./style-atoms.js";
export { resolveFontFamilyForText };
export type { DirectHostHandle, DirectResizeListener, DirectSurfaceConfig };
/**
 * Pure-Svelte Direct Engine Host (`DirectHost`).
 * Owns surface trees, maps `NativeNode` mutations to packed `CommandWriter` batches,
 * syncs Tier-1/Tier-2 CSS atoms, and routes ONLY explicit `<native-foreign>` slots to `ctx.foreignAdapter`.
 */
export declare class DirectHost {
    private readonly ctx;
    private readonly writer;
    readonly atomPool: DirectStyleAtomPool;
    private readonly surfaces;
    private readonly surfaceByRoot;
    private singleSurface;
    private readonly nodeMap;
    private readonly earlyHandles;
    private readonly earlyRefRaw;
    private readonly earlyRefFn;
    private readonly pendingRefOps;
    private readonly pendingRefOpCounts;
    private slotRecords;
    private slotTags;
    private slotImplicit;
    private liveSlotRecords;
    private liveImplicitSlots;
    private dstMutant;
    private readonly virtualSpanNodeByTag;
    private readonly virtualSpanTagByNode;
    private readonly virtualSpanOwner;
    private readonly virtualSpanHostMeta;
    private readonly committedVirtualSpans;
    private readonly spanActiveRefs;
    private nextVirtualSpanTag;
    private readonly resizeListeners;
    private readonly resizeNodes;
    private readonly layoutNodes;
    private readonly seenStyleOwner;
    private readonly autoAtomByStyleRef;
    private readonly layoutWarned;
    private droppedTextWarned;
    private clampNodeCount;
    get waitingRefOpCount(): number;
    /** Fault-injection hook for DST anti-theatre mutants (0 = normal, 27 = skip slot-record clear on release). */
    setDstMutant(mutantId: number): void;
    /** Audits the slot-indexed `slotRecords` arena for leak detection (Mutant M27). */
    auditSlotArena(): {
        liveRecords: number;
        liveImplicit: number;
        nonNullSlots: number;
    };
    private ensureSlotCapacity;
    private putSlotRecord;
    private getPrimaryRecord;
    private getAnyRecord;
    private clearSlotRecord;
    /** Invokes a user `ref` attach/detach callback outside any active Svelte reaction (`state_unsafe_mutation`). */
    private invokeRef;
    /** Unified teardown path for a `NodeRecord` across unmount, stopSurface, and flush-failure recovery. */
    private releaseSlotRecord;
    private static readonly MAX_CONSECUTIVE_MICROTASK_FLUSHES;
    private txSeq;
    private flushScheduled;
    private consecutiveMicrotaskFlushes;
    private inMicrotaskFlush;
    private flushYieldTimerId;
    private colorScheme;
    private atomPoolUploaded;
    private atomPoolDirty;
    constructor(ctx: DirectHostContext);
    /** Lazily constructs the QA/inspection `hostState` snapshot only when explicitly read (0 allocs on hot paths). */
    readHostState(node: NativeNode): unknown;
    /** Uploads baked Tier-1 CSS atoms once to `DirectEngineCore::atomPool()`. */
    syncAtomPool(): void;
    /** Updates runtime RTL direction across all active surfaces (triggered by `setDirection` / Arabic toggle). */
    setDirection(rtl: boolean): void;
    /** Reactive dark-mode ink refresh (`F_INK_RUNS`): marks all default-ink nodes dirty across all surfaces. */
    setColorScheme(scheme: "light" | "dark"): void;
    /** Starts a new Direct Engine surface rooted at `rootNode` (`0` Fabric calls, single batched commit). */
    startSurface(surfaceId: number, rootNode: NativeNode, config: DirectSurfaceConfig): void;
    /** Updates runtime surface geometry/DPR/fontScale/RTL (`configChanges`) and marks surface dirty. */
    setSurfaceConfig(surfaceId: number, patch: Partial<DirectSurfaceConfig>): void;
    /** Tears down a surface: unmounts foreign slots, nulls refs, releases slots, and destroys native surface. */
    stopSurface(surfaceId: number): void;
    /** Receives Svelte renderer invalidations (`setInvalidationSink`). */
    onInvalidate(node: NativeNode, reason: Invalidation): void;
    /** Queues a pre-commit handle op for `node` with O(1) presence tracking for `purgePendingRefOps`. */
    private enqueuePendingRefOp;
    /** Removes any queued pre-commit handle operations for `node`. */
    private purgePendingRefOps;
    /** Drops pre-commit refs and queued handle ops for a subtree unlinked before ever mounting on core. */
    private purgeUnmountedSubtree;
    /** Handles node unlink (`setUnlinkSink`), receiving the former `prevParent` captured before `node.parent` was cleared. */
    onUnlink(node: NativeNode, prevParent?: NativeNode | null): void;
    /** Marks `rec`'s surface dirty and schedules a flush after propagating `subtreeDirty` to its ancestors. */
    private markDirty;
    /** Bubbles `subtreeDirty` up to the surface root, stopping at the first ancestor already marked dirty (O(depth)). */
    private markAncestorsSubtreeDirty;
    /** Subscribes to layout box changes on `node`. */
    observeResize(node: NativeNode, listener: DirectResizeListener): () => void;
    /** Causal mount-hold pass-through (zero microtask hop hacks). */
    holdMounts(): void;
    /**
     * Flushes any pending mutations on the surface owning `tag` BEFORE running `fn`, bracketing both
     * in `holdMounts()`/`releaseMounts()` when a flush occurs so `Transaction.Mount` and a following
     * scroll command or motion batch execute atomically in ONE UI-thread Looper message.
     */
    commitAtomicWithTag(tag: number, fn: () => void): void;
    /** Feeds Kotlin-confirmed `reclaimedSlots` back into the lockstep `SlotAllocator` + C++ `NodeArena`. */
    reclaimSlots(slots: readonly number[]): void;
    /** Dispatches a native event by Direct tag onto its `NativeNode` (`currentTarget: NativeNode`). */
    dispatchNativeEvent(tag: number, eventName: string, payload?: Record<string, unknown>): boolean;
    private invokeHandler;
    private maybeUpdateGridWidth;
    /** Synchronous JS-thread layout readback (flushes dirty mutations first, zero `onMainBlocking`). */
    getBoundingClientRect(node: NativeNode): DirectRect;
    /** Press region measurement walking past nested text spans and zero-view `native-slot` wrappers. */
    measurePressRegion(node: NativeNode, cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
    /** Registers (or replaces) the foreign-slot adapter lazily after boot and mounts any pending foreign slots. */
    setForeignAdapter(adapter: DirectHostContext["foreignAdapter"]): void;
    /** Returns the active Direct tag for `node`, or `null` if transparent/unmounted. */
    tagOf(node: NativeNode): number | null;
    /** Returns the O(1) Direct slot index for `node`, or `-1` if unmounted. */
    slotOfNode(node: NativeNode): number;
    /** Resolves a live Direct tag (including implicit bare-text runs, scroll content wrappers, & nested text spans) back to its Svelte `NativeNode`. */
    nodeForTag(tag: number): NativeNode | null;
    /** Returns true while `node` is attached under an active Direct surface root. */
    isLiveNode(node: NativeNode): boolean;
    /** Returns a `DirectHostHandle` for a `NativeNode` (creating a deferred handle if not yet flushed). */
    handleForNode(node: NativeNode): DirectHostHandle;
    /** Delivers a deferred `DirectHostHandle` immediately when `ref` is assigned before the first flush (`onMount`). */
    deliverEarlyRef(node: NativeNode): void;
    private syncForeignAndReclaim;
    /** Updates a Modal's detached Yoga root size in dp and commits immediately in one single batch. */
    setModalSize(tag: number, widthDp: number, heightDp: number): void;
    /** Number of committed batches submitted to `DirectEngineCore`. */
    get flushes(): number;
    /** Flushes all dirty surfaces synchronously. */
    flushAll(): void;
    /** Flushes a single surface's dirty `NativeNode` tree into `DirectEngineCore` as one atomic command batch (O(dirty)). */
    flushSurface(surfaceId: number): void;
    private releaseVirtualSpan;
    private clearInlineSpans;
    private releaseRemovedSpans;
    private syncSpanRef;
    private teardownSubtree;
    private runScheduledFlush;
    private scheduleFlush;
    private findSurfaceForNode;
    private nearestNativeRecord;
    /** Marks descendant text records dirty when an ancestor's `truncate` / `line-clamp-*` changes live. */
    private markClampDescendantsDirty;
    /** Climbs past zero-view `native-slot` wrappers to inherit `clampLines` / `clampMode`. */
    private inheritedClampAbove;
    private hasNonTextElementChild;
    /** Flushes an intermediate non-committing command chunk when the batch approaches wire limits. */
    private flushChunkIfNearLimit;
    /** Resets JS surface bookkeeping & destroys core surface on failed/thrown flush so next flush remounts cleanly. */
    private recoverSurfaceAfterFlushFailure;
    private reconcileElement;
    /** Classifies a child inside a container: `0` normal block/element, `1` inline run item, `2` hidden inline (`display: none`). */
    private classifyInlineItem;
    private reconcileContainerChildren;
    private flattenChildren;
    private deriveTextStyle;
    private emitTextFragments;
    private buildParagraphSpec;
    private collectInlineSpan;
    private collectTextFragments;
    private getOrCreateEarlyHandle;
    private handleFor;
    private notifyLayoutHandlers;
    private notifyResizeObservers;
}

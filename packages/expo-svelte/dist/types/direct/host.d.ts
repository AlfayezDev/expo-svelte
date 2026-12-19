/**
 * Direct Svelte Engine Host (`src/direct/host.ts`) — Pure Svelte 5 -> C++20 DirectEngineCore -> Kotlin MountingManagerCore.
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 * Implements all 18 native view kinds + air-gapped `ForeignSlotAdapter` hook + all 13 preserved
 * `host.ts` invariants with zero `F_VISUAL_AHEAD`, zero `nativeID` string encoding, and zero global singletons.
 */
import type { Invalidation, NativeNode } from "../renderer.js";
import type { DirectHostContext, DirectRect } from "./host-context.js";
import { DirectStyleAtomPool } from "./style-atoms.js";
import { ValueUnit } from "./wire-constants.js";
export interface DirectHostHandle {
    readonly tag: number;
    readonly _nativeTag: number;
    readonly __nativeTag: number;
    readonly node: NativeNode;
    measure(cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
    measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void;
    measureLayout(relativeTo: unknown, onSuccess: (x: number, y: number, w: number, h: number) => void, onFail?: () => void): void;
    getBoundingClientRect(): DirectRect;
    unstable_getBoundingClientRect(): DirectRect;
    dispatchCommand(name: string, args?: readonly unknown[]): void;
    position(): number[];
    scrollTo(options?: {
        x?: number;
        y?: number;
        animated?: boolean;
    } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
    scrollToEnd(options?: {
        animated?: boolean;
    }): void;
    focus(): void;
    blur(): void;
    isFocused(): boolean;
    setSelection(start: number, end: number): void;
    setNativeProps(props: Record<string, unknown>): void;
}
export type DirectResizeListener = (rect: DirectRect) => void;
export interface DirectSurfaceConfig {
    widthDp: number;
    heightDp: number;
    density: number;
    fontScale: number;
    rtl: boolean;
}
/** Resolves CSS multi-font fallback stack (`"Inter, ReadexPro, sans-serif"`) for a fragment's text script. */
export declare function resolveFontFamilyForText(fontFamily: string | undefined, text: string): string | undefined;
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
    private readonly recordByTag;
    private readonly implicitParentByTag;
    private readonly resizeListeners;
    private readonly resizeNodes;
    private readonly layoutNodes;
    private readonly seenStyleRefs;
    private readonly autoAtomByStyleRef;
    private clampNodeCount;
    private txSeq;
    private flushScheduled;
    private colorScheme;
    private atomPoolUploaded;
    private atomPoolDirty;
    constructor(ctx: DirectHostContext);
    get currentColorScheme(): "light" | "dark";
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
    /** Tears down a surface cleanly: unmounts all foreign slots, nulls refs, releases slots, and destroys native surface. */
    stopSurface(surfaceId: number): void;
    /** Receives Svelte renderer invalidations (`setInvalidationSink`). */
    onInvalidate(node: NativeNode, reason: Invalidation): void;
    /** Handles node unlink (`setUnlinkSink`). */
    onUnlink(node: NativeNode): void;
    /** Bubbles `subtreeDirty` up to the surface root, stopping at the first ancestor already marked dirty (O(depth)). */
    private markAncestorsSubtreeDirty;
    /** Subscribes to layout box changes on `node` (fixes `host.ts:2446` post-mount ResizeObserver bug!). */
    observeResize(node: NativeNode, listener: DirectResizeListener): () => void;
    /** Causal `ViewportHold` pass-through (zero microtask hop hacks). */
    holdMounts(): void;
    releaseMounts(): void;
    /** Feeds Kotlin-confirmed `reclaimedSlots` back into the lockstep `SlotAllocator` + C++ `NodeArena`. */
    reclaimSlots(slots: readonly number[]): void;
    /** Dispatches a native event by Direct tag onto its `NativeNode` (`currentTarget: NativeNode`). */
    dispatchNativeEvent(tag: number, eventName: string, payload?: Record<string, unknown>): boolean;
    /** Synchronous JS-thread layout readback (flushes dirty mutations first, zero `onMainBlocking`). */
    getBoundingClientRect(node: NativeNode): DirectRect;
    /**
     * Press region measurement walking cleanly past BOTH nested text spans AND zero-view `native-slot`
     * wrappers (fixes `host.ts:2588`).
     */
    measurePressRegion(node: NativeNode, cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
    /** Returns the active Direct tag for `node`, or `null` if transparent/unmounted. */
    tagOf(node: NativeNode): number | null;
    /** Resolves a live Direct tag (including implicit bare-text runs & scroll content wrappers) back to its Svelte `NativeNode`. */
    nodeForTag(tag: number): NativeNode | null;
    /** Returns true while `node` is attached under an active Direct surface root. */
    isLiveNode(node: NativeNode): boolean;
    /** Returns a `DirectHostHandle` for a `NativeNode` (creating a deferred handle if not yet flushed). */
    handleForNode(node: NativeNode): DirectHostHandle;
    /** Delivers a deferred `DirectHostHandle` immediately when `ref` is assigned before the first flush (`onMount`). */
    deliverEarlyRef(node: NativeNode): void;
    /** Updates a Modal's detached Yoga root size in dp and commits immediately in one single batch. */
    setModalSize(tag: number, widthDp: number, heightDp: number): void;
    /** Flushes all dirty surfaces synchronously. */
    flushAll(): void;
    /** Flushes a single surface's dirty `NativeNode` tree into `DirectEngineCore` as one atomic command batch (O(dirty)). */
    flushSurface(surfaceId: number): void;
    private teardownSubtree;
    private scheduleFlush;
    private findSurfaceForNode;
    private nearestNativeRecord;
    /** Climbs past `native-slot` and nested text spans to find the enclosing native view with a Yoga frame. */
    private resolvePressableOrNativeRecord;
    /** Climbs past zero-view `native-slot` wrappers to inherit `clampLines` / `clampMode` (fixes `host.ts:1057`). */
    private inheritedClampAbove;
    private reconcileElement;
    private reconcileContainerChildren;
    private flattenChildren;
    private deriveTextStyle;
    private emitTextFragments;
    private buildParagraphSpec;
    private collectTextFragments;
    private encodeCommonAndKindProps;
    private getOrCreateEarlyHandle;
    private handleFor;
    private notifyLayoutHandlers;
    private notifyResizeObservers;
}
export { ValueUnit };

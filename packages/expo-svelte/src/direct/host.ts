/**
 * Direct Svelte Engine Host: Svelte 5 -> C++20 DirectEngineCore -> Kotlin/UIKit MountingManager.
 *
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 * Implements native view kinds and the `ForeignSlotAdapter` hook with no global singletons.
 */

import { navLayoutStyle, normalizeNavSpec } from "../nav-spec.ts";
import { mergeHostProps, peekMergedHostProps } from "../native-props.ts";
import { setHostStateReader, type Invalidation, type NativeNode } from "../renderer.ts";
import {
  detectFirstStrongDir,
  normalizeHtmlDir,
  paragraphBidiPrefix,
  wrapInlineBidi,
  type HtmlDir,
} from "../runtime/bidi.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import { flexKeysOf, isFlexContainer, isHidden, isInlineLevel } from "../runtime/html-flow.ts";
import { CommandWriter, type EncodedParagraphSpec, type EncodedTextFragment } from "./command-wire.ts";
import type { DirectHostContext, DirectRect } from "./host-context.ts";
import {
  argbToCssHex,
  collectPlainText,
  deriveTextExtras,
  ELLIPSIZE_CODE,
  EMPTY_ATTRS,
  EMPTY_CLAMP,
  EMPTY_STYLE,
  FRAGMENT_ROOT_STYLE,
  gridItemStyleFor,
  HANDLE_PROTOTYPE,
  isTransparentNode,
  kindToHostViewName,
  NAV_TAG_NAMES,
  parseDomInlineStyle,
  parseFontWeight,
  PROGRESS_DEFAULT_LG_STYLE,
  PROGRESS_DEFAULT_SM_STYLE,
  resolveFontFamilyForText,
  resolveHorizontalPadding,
  resolveKindForElement,
  resolveNativeBaseStyle,
  sameIntArray,
  sameShallowExceptKey,
  sameStyleShallow,
  sameTextInherited,
  SCROLL_DEFAULT_HORIZ_STYLE,
  SCROLL_DEFAULT_VERT_STYLE,
  TEXT_ALIGN_CODE,
  TEXT_HAS_BACKGROUND,
  TEXT_TRANSFORM_CODE,
  type DirectHostHandle,
  type DirectResizeListener,
  type DirectSurfaceConfig,
  type GridContext,
  type NodeRecord,
  type SurfaceRecord,
  type TextInheritedStyle,
} from "./host-types.ts";
import { encodeCommonAndKindProps } from "./prop-encoder.ts";
import {
  DirectStyleAtomPool,
  encodeStyleDiff,
  flattenStyle,
  normalizeTransformOriginForNative,
  parseBoxShadows,
  styleUsesCurrentColor,
  type StyleObject,
} from "./style-atoms.ts";
import {
  CoreStatus,
  INITIAL_SLOT_CAPACITY,
  isDirectTag,
  Kind,
  MAX_ATOMS_IN_POOL,
  MAX_COMMAND_INTS_PER_BATCH,
  MAX_STRINGS_PER_BATCH,
  slotOf,
} from "./wire-constants.ts";

export { resolveFontFamilyForText };
export type { DirectHostHandle, DirectResizeListener, DirectSurfaceConfig };

// Headroom below C++ StyleAtomPool's 1,048,576-int op cap so syncAtomPool never overflows.
const MAX_AUTO_ATOM_OPS = 900_000;

function toRefCallback(rawRef: unknown): ((h: DirectHostHandle | null) => void) | null {
  if (typeof rawRef === "function") return rawRef as (h: DirectHostHandle | null) => void;
  if (rawRef !== null && typeof rawRef === "object" && "current" in rawRef) {
    return (h: DirectHostHandle | null) => {
      (rawRef as { current: DirectHostHandle | null }).current = h;
    };
  }
  return null;
}

function resolveNodeAttrs(ownProps: Readonly<Record<string, unknown>>, density: number): Readonly<Record<string, unknown>> {
  return typeof ownProps.nativeBase === "string"
    ? mergeHostProps({ ...ownProps, nativeBase: resolveNativeBaseStyle(ownProps.nativeBase, density) })
    : peekMergedHostProps(ownProps);
}

function resolveTextBidiPrefix(
  attrs: Readonly<Record<string, unknown>>,
  style: StyleObject,
  inherited: TextInheritedStyle,
  fullText: string,
): string | undefined {
  const styleWD: HtmlDir | undefined =
    style.writingDirection === "ltr" || style.writingDirection === "rtl" ? style.writingDirection : undefined;
  const declaredDir = normalizeHtmlDir(attrs.dir) ?? styleWD ?? inherited.dir;
  const resolvedDir: "ltr" | "rtl" | undefined =
    declaredDir === "auto" ? (detectFirstStrongDir(fullText) ?? "ltr") : declaredDir;
  return resolvedDir !== undefined ? paragraphBidiPrefix(fullText, resolvedDir) : undefined;
}

function resolveParagraphMaxLines(
  attrs: Readonly<Record<string, unknown>>,
  rec: NodeRecord,
  aboveClamp: { clampLines?: number; clampMode?: string },
): number {
  return typeof attrs.numberOfLines === "number" && attrs.numberOfLines > 0
    ? attrs.numberOfLines | 0
    : (rec.clampLines ?? aboveClamp.clampLines ?? 0);
}

function resolveParagraphEllipsize(
  attrs: Readonly<Record<string, unknown>>,
  rec: NodeRecord,
  aboveClamp: { clampLines?: number; clampMode?: string },
  maxLines: number,
): number {
  const raw =
    typeof attrs.ellipsizeMode === "string"
      ? attrs.ellipsizeMode
      : (rec.clampMode ?? aboveClamp.clampMode ?? (maxLines > 0 ? "tail" : undefined));
  return raw ? (ELLIPSIZE_CODE[raw] ?? 0) : 0;
}

function makeTextFragment(text: string, inherited: TextInheritedStyle, targetTag: number): EncodedTextFragment {
  return {
    text,
    fontSizeDp: inherited.fontSizeDp,
    color: inherited.color,
    fontWeight: inherited.fontWeight,
    italic: inherited.italic,
    fontFamily: resolveFontFamilyForText(inherited.fontFamily, text),
    letterSpacingDp: inherited.letterSpacingDp,
    lineHeightDp: inherited.lineHeightDp,
    allowFontScaling: inherited.allowFontScaling,
    maxFontSizeMultiplier: inherited.maxFontSizeMultiplier,
    flags: inherited.textFlags | (inherited.extras?.backgroundColor ? TEXT_HAS_BACKGROUND : 0),
    transform: inherited.textTransform,
    targetTag,
    isLink: false,
    ...inherited.extras,
  };
}

/**
 * Pure-Svelte Direct Engine Host (`DirectHost`).
 * Owns surface trees, maps `NativeNode` mutations to packed `CommandWriter` batches,
 * syncs Tier-1/Tier-2 CSS atoms, and routes ONLY explicit `<native-foreign>` slots to `ctx.foreignAdapter`.
 */
export class DirectHost {
  private readonly ctx: DirectHostContext;
  private readonly writer = new CommandWriter(2048);
  readonly atomPool = new DirectStyleAtomPool();

  private readonly surfaces = new Map<number, SurfaceRecord>();
  private readonly surfaceByRoot = new Map<NativeNode, SurfaceRecord>();
  private singleSurface: SurfaceRecord | null = null;
  private readonly nodeMap = new WeakMap<NativeNode, NodeRecord>();
  private readonly earlyHandles = new WeakMap<NativeNode, DirectHostHandle>();
  private readonly earlyRefRaw = new WeakMap<NativeNode, unknown>();
  private readonly earlyRefFn = new WeakMap<NativeNode, (h: DirectHostHandle | null) => void>();
  private readonly pendingRefOps: Array<{ node: NativeNode; fn: () => void }> = [];
  private readonly pendingRefOpCounts = new WeakMap<NativeNode, number>();
  // Unified O(1) slot-indexed arena mirroring C++20 `NodeArena` (0 Map hash lookups on events/teardown).
  private slotRecords: Array<NodeRecord | undefined> = new Array(INITIAL_SLOT_CAPACITY);
  private slotTags = new Int32Array(INITIAL_SLOT_CAPACITY);
  private slotImplicit = new Uint8Array(INITIAL_SLOT_CAPACITY);
  private liveSlotRecords = 0;
  private liveImplicitSlots = 0;
  private dstMutant = 0;
  private readonly virtualSpanNodeByTag = new Map<number, NativeNode>();
  private readonly virtualSpanTagByNode = new WeakMap<NativeNode, number>();
  private readonly virtualSpanOwner = new WeakMap<NativeNode, NodeRecord>();
  private readonly virtualSpanHostMeta = new WeakMap<
    NativeNode,
    { tag: number; attrs: Record<string, unknown>; style: StyleObject; color: number; fontSizeDp: number; fontWeight: number }
  >();
  private readonly committedVirtualSpans = new WeakSet<NativeNode>();
  private readonly spanActiveRefs = new Map<NativeNode, { raw: unknown; fn: ((h: DirectHostHandle | null) => void) | null }>();
  private nextVirtualSpanTag = 0x60000002;
  private readonly resizeListeners = new WeakMap<NativeNode, Set<DirectResizeListener>>();
  private readonly resizeNodes = new Set<NodeRecord>();
  private readonly layoutNodes = new Set<NodeRecord>();
  private readonly seenStyleOwner = new WeakMap<StyleObject, NativeNode>();
  private readonly autoAtomByStyleRef = new WeakMap<StyleObject, number>();
  private readonly layoutWarned = new WeakSet<NativeNode>();
  private droppedTextWarned = false;
  private clampNodeCount = 0;

  get waitingRefOpCount(): number {
    return this.pendingRefOps.length;
  }

  /** Fault-injection hook for DST anti-theatre mutants (0 = normal, 27 = skip slot-record clear on release). */
  setDstMutant(mutantId: number): void {
    this.dstMutant = mutantId | 0;
  }

  /** Audits the slot-indexed `slotRecords` arena for leak detection (Mutant M27). */
  auditSlotArena(): { liveRecords: number; liveImplicit: number; nonNullSlots: number } {
    let nonNullSlots = 0;
    for (let i = 0; i < this.slotRecords.length; i++) {
      if (this.slotRecords[i] !== undefined) nonNullSlots++;
    }
    return {
      liveRecords: this.liveSlotRecords,
      liveImplicit: this.liveImplicitSlots,
      nonNullSlots,
    };
  }

  private ensureSlotCapacity(slot: number): void {
    if (slot < this.slotTags.length) return;
    let nextCap = this.slotTags.length;
    while (nextCap <= slot) nextCap <<= 1;
    const nextTags = new Int32Array(nextCap);
    nextTags.set(this.slotTags);
    this.slotTags = nextTags;
    const nextImp = new Uint8Array(nextCap);
    nextImp.set(this.slotImplicit);
    this.slotImplicit = nextImp;
    this.slotRecords.length = nextCap;
  }

  private putSlotRecord(tag: number, rec: NodeRecord, implicit: boolean): void {
    if (!isDirectTag(tag)) return;
    const s = slotOf(tag);
    this.ensureSlotCapacity(s);
    const had = this.slotTags[s] !== 0;
    const wasImp = this.slotImplicit[s] !== 0;
    if (had) {
      if (wasImp) this.liveImplicitSlots--;
      else this.liveSlotRecords--;
    }
    this.slotTags[s] = tag;
    this.slotRecords[s] = rec;
    this.slotImplicit[s] = implicit ? 1 : 0;
    if (implicit) this.liveImplicitSlots++;
    else this.liveSlotRecords++;
  }

  private getPrimaryRecord(tag: number): NodeRecord | undefined {
    if (!isDirectTag(tag)) return undefined;
    const s = slotOf(tag);
    return s < this.slotTags.length && this.slotTags[s] === tag && this.slotImplicit[s] === 0
      ? this.slotRecords[s]
      : undefined;
  }

  private getAnyRecord(tag: number): NodeRecord | undefined {
    if (!isDirectTag(tag)) return undefined;
    const s = slotOf(tag);
    return s < this.slotTags.length && this.slotTags[s] === tag ? this.slotRecords[s] : undefined;
  }

  private clearSlotRecord(tag: number): void {
    if (!isDirectTag(tag)) return;
    const s = slotOf(tag);
    if (s >= this.slotTags.length || this.slotTags[s] !== tag) return;
    const wasImp = this.slotImplicit[s] !== 0;
    if (this.dstMutant === 27) {
      // Mutant M27: simulate forgetting to clear `slotRecords[s]`, retaining detached `NodeRecord` closures.
      this.slotTags[s] = 0;
      return;
    }
    this.slotTags[s] = 0;
    this.slotRecords[s] = undefined;
    this.slotImplicit[s] = 0;
    if (wasImp) this.liveImplicitSlots = Math.max(0, this.liveImplicitSlots - 1);
    else this.liveSlotRecords = Math.max(0, this.liveSlotRecords - 1);
  }

  /** Invokes a user `ref` attach/detach callback outside any active Svelte reaction (`state_unsafe_mutation`). */
  private invokeRef(fn: (handle: DirectHostHandle | null) => void, handle: DirectHostHandle | null): void {
    const u = this.ctx.hooks?.untrack;
    if (u) u(() => fn(handle));
    else fn(handle);
  }

  /** Unified teardown path for a `NodeRecord` across unmount, stopSurface, and flush-failure recovery. */
  private releaseSlotRecord(rec: NodeRecord, emitDelete: boolean): void {
    if (rec.activeRef) {
      const fn = rec.activeRef;
      rec.activeRef = null;
      rec.activeRefRaw = null;
      this.invokeRef(fn, null);
    }
    if (rec.foreignMounted) {
      this.ctx.foreignAdapter?.unmountSlot(rec.tag);
      rec.foreignMounted = false;
    }
    this.ctx.hooks?.onNodeUnmounted?.(rec.node, rec.tag);
    for (const run of rec.implicitRunTags) {
      this.clearSlotRecord(run.tag);
      if (emitDelete) this.writer.deleteNode(run.tag, run.gen);
      this.ctx.allocator.release(run.slot, !run.committed);
    }
    rec.implicitRunTags.length = 0;
    if (rec.scrollContent) {
      this.clearSlotRecord(rec.scrollContent.tag);
      if (emitDelete) this.writer.deleteNode(rec.scrollContent.tag, rec.scrollContent.gen);
      this.ctx.allocator.release(rec.scrollContent.slot, !rec.scrollContent.committed);
      rec.scrollContent = null;
    }
    if (rec.clampLines !== undefined || rec.clampMode !== undefined) {
      if (this.clampNodeCount > 0) this.clampNodeCount--;
      rec.clampLines = undefined;
      rec.clampMode = undefined;
    }
    if (emitDelete) this.writer.deleteNode(rec.tag, rec.gen);
    if (!emitDelete || !this.virtualSpanTagByNode.has(rec.node)) {
      this.purgePendingRefOps(rec.node);
    }
    this.earlyRefRaw.delete(rec.node);
    this.earlyRefFn.delete(rec.node);
    this.layoutNodes.delete(rec);
    this.resizeNodes.delete(rec);
    this.clearInlineSpans(rec);
    this.clearSlotRecord(rec.tag);
    this.nodeMap.delete(rec.node);
    this.ctx.allocator.release(rec.slot, !rec.committedOnCore);
  }

  private static readonly MAX_CONSECUTIVE_MICROTASK_FLUSHES = 8;
  private txSeq = 1;
  private flushScheduled = false;
  private consecutiveMicrotaskFlushes = 0;
  private inMicrotaskFlush = false;
  private flushYieldTimerId: number | null = null;
  private colorScheme: "light" | "dark" = "light";
  private atomPoolUploaded = false;
  private atomPoolDirty = false;

  constructor(ctx: DirectHostContext) {
    this.ctx = ctx;
    setHostStateReader((node) => this.readHostState(node));
  }

  /** Lazily constructs the QA/inspection `hostState` snapshot only when explicitly read (0 allocs on hot paths). */
  readHostState(node: NativeNode): unknown {
    const rec = this.nodeMap.get(node);
    if (rec && rec.lastAttrs !== null) {
      const style = rec.prevStyle ?? EMPTY_STYLE;
      const inh = rec.lastDerivedInherited;
      const builtStyle =
        rec.kind === Kind.Text && inh !== null
          ? {
              ...style,
              color: argbToCssHex(inh.color),
              fontSize: inh.fontSizeDp,
              fontWeight: String(inh.fontWeight),
            }
          : style;
      return {
        tag: rec.tag,
        viewName: kindToHostViewName(rec.kind),
        flex: rec.isHtmlFlex,
        props: { ...rec.lastAttrs, style: builtStyle },
      };
    }
    const spanMeta = this.virtualSpanHostMeta.get(node);
    if (!spanMeta) return null;
    return {
      tag: spanMeta.tag,
      viewName: "RCTVirtualText",
      props: {
        ...spanMeta.attrs,
        style: {
          ...spanMeta.style,
          color: argbToCssHex(spanMeta.color),
          fontSize: spanMeta.fontSizeDp,
          fontWeight: String(spanMeta.fontWeight),
        },
      },
    };
  }

  /** Uploads baked Tier-1 CSS atoms once to `DirectEngineCore::atomPool()`. */
  syncAtomPool(): void {
    if (this.ctx.transport.loadStyleAtomPool) {
      this.atomPoolDirty = false;
      const st = this.ctx.transport.loadStyleAtomPool(this.atomPool.toUploadPayload());
      if (st !== CoreStatus.Ok) {
        throw new Error(`DirectHost.syncAtomPool failed with CoreStatus=${st}`);
      }
      this.atomPoolUploaded = true;
    }
  }

  /** Updates runtime RTL direction across all active surfaces (triggered by `setDirection` / Arabic toggle). */
  setDirection(rtl: boolean): void {
    for (const surf of this.surfaces.values()) {
      if (surf.config.rtl === rtl && !surf.configDirty) continue;
      this.setSurfaceConfig(surf.surfaceId, { rtl });
    }
  }

  /** Reactive dark-mode ink refresh (`F_INK_RUNS`): marks all default-ink nodes dirty across all surfaces. */
  setColorScheme(scheme: "light" | "dark"): void {
    if (this.colorScheme === scheme) return;
    this.colorScheme = scheme;
    for (const surf of this.surfaces.values()) {
      for (const rec of surf.nodes) {
        if (rec.usesDefaultInk || rec.usesCurrentColorStyle) {
          rec.propsDirty = true;
          if (rec.kind === Kind.Text) rec.textDirty = true;
          this.markAncestorsSubtreeDirty(rec.node);
          surf.dirty = true;
        }
      }
    }
    this.scheduleFlush();
  }

  /** Starts a new Direct Engine surface rooted at `rootNode` (`0` Fabric calls, single batched commit). */
  startSurface(surfaceId: number, rootNode: NativeNode, config: DirectSurfaceConfig): void {
    if (this.surfaces.has(surfaceId)) {
      throw new Error(`DirectHost: surface ${surfaceId} already started`);
    }
    if (!this.atomPoolUploaded && this.atomPool.size > 0 && this.ctx.transport.loadStyleAtomPool) {
      this.syncAtomPool();
    }
    rootNode.surfaceRoot = true;
    const surf: SurfaceRecord = {
      surfaceId,
      rootNode,
      config: { ...config },
      dirty: true,
      configDirty: false,
      createdOnCore: false,
      firstCommitSent: false,
      nodes: new Set(),
    };
    this.surfaces.set(surfaceId, surf);
    this.surfaceByRoot.set(rootNode, surf);
    this.singleSurface = this.surfaces.size === 1 ? surf : null;
    this.flushSurface(surfaceId);
  }

  /** Updates runtime surface geometry/DPR/fontScale/RTL (`configChanges`) and marks surface dirty. */
  setSurfaceConfig(surfaceId: number, patch: Partial<DirectSurfaceConfig>): void {
    const surf = this.surfaces.get(surfaceId);
    if (!surf) return;
    const prev = surf.config;
    const next: DirectSurfaceConfig = { ...prev, ...patch };
    const rtlChanged = next.rtl !== prev.rtl;
    const sameGeom =
      Math.fround(next.widthDp) === Math.fround(prev.widthDp) &&
      Math.fround(next.heightDp) === Math.fround(prev.heightDp) &&
      Math.fround(next.density) === Math.fround(prev.density) &&
      Math.fround(next.fontScale) === Math.fround(prev.fontScale);
    if (!rtlChanged && sameGeom) {
      if (surf.configDirty) this.scheduleFlush();
      return;
    }
    surf.config = next;
    surf.dirty = true;
    surf.configDirty = true;
    if (rtlChanged) {
      for (const rec of surf.nodes) {
        rec.propsDirty = true;
        if (rec.kind === Kind.Text) rec.textDirty = true;
        this.markAncestorsSubtreeDirty(rec.node);
      }
    }
    this.scheduleFlush();
  }

  /** Tears down a surface: unmounts foreign slots, nulls refs, releases slots, and destroys native surface. */
  stopSurface(surfaceId: number): void {
    const surf = this.surfaces.get(surfaceId);
    if (!surf) return;

    for (const rec of surf.nodes) {
      this.releaseSlotRecord(rec, false);
    }
    surf.nodes.clear();
    this.surfaces.delete(surfaceId);
    this.surfaceByRoot.delete(surf.rootNode);
    this.singleSurface = this.surfaces.size === 1 ? (this.surfaces.values().next().value ?? null) : null;
    if (this.surfaces.size === 0) {
      this.flushScheduled = false;
      this.consecutiveMicrotaskFlushes = 0;
      if (this.flushYieldTimerId !== null) {
        this.ctx.scheduler.clearTimeout(this.flushYieldTimerId);
        this.flushYieldTimerId = null;
      }
    }

    this.writer.reset();
    this.writer.destroySurface(surfaceId);
    const res = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (res.reclaimedSlots && res.reclaimedSlots.length > 0) {
      this.ctx.allocator.reclaimSlots(res.reclaimedSlots);
    }
  }

  /** Receives Svelte renderer invalidations (`setInvalidationSink`). */
  onInvalidate(node: NativeNode, reason: Invalidation): void {
    const rec = this.nodeMap.get(node);
    if (rec) {
      const surf = this.surfaces.get(rec.surfaceId);
      if (!surf) return;
      if (reason === "props") {
        rec.propsDirty = true;
        // An inline HTML text element changing `display` (e.g. `hidden` <-> `inline`) can enter or leave its parent's coalesced text run.
        if (rec.kind === Kind.Text && node.peekProps().nativeHtml === "inline") {
          const parentRec = this.nearestNativeRecord(node.parent);
          if (parentRec && parentRec.surfaceId === rec.surfaceId) parentRec.childrenDirty = true;
        }
      }
      if (reason === "children") rec.childrenDirty = true;
      if (reason === "text") rec.textDirty = true;
      this.markAncestorsSubtreeDirty(node);
      surf.dirty = true;
      this.scheduleFlush();
      return;
    }
    // Unmounted/text/transparent node: resolve nearest mounted ancestor first (O(depth) with 0 Map iterators).
    const anc = this.nearestNativeRecord(node.parent);
    if (anc) {
      const surf = this.surfaces.get(anc.surfaceId);
      if (!surf) return;
      if (anc.kind === Kind.Text) anc.textDirty = true;
      else anc.childrenDirty = true;
      this.markAncestorsSubtreeDirty(anc.node);
      surf.dirty = true;
      this.scheduleFlush();
      return;
    }
    const surf = this.findSurfaceForNode(node);
    if (!surf) return;
    const rootRec = this.nodeMap.get(surf.rootNode);
    if (rootRec) rootRec.childrenDirty = true;
    surf.dirty = true;
    this.scheduleFlush();
  }

  /** Queues a pre-commit handle op for `node` with O(1) presence tracking for `purgePendingRefOps`. */
  private enqueuePendingRefOp(node: NativeNode, fn: () => void): void {
    this.pendingRefOps.push({ node, fn });
    this.pendingRefOpCounts.set(node, (this.pendingRefOpCounts.get(node) ?? 0) + 1);
  }

  /** Removes any queued pre-commit handle operations for `node`. */
  private purgePendingRefOps(node: NativeNode): void {
    if (this.pendingRefOps.length === 0) return;
    const count = this.pendingRefOpCounts.get(node);
    if (!count) return;
    this.pendingRefOpCounts.delete(node);
    let w = 0;
    for (let i = 0; i < this.pendingRefOps.length; i++) {
      const entry = this.pendingRefOps[i]!;
      if (entry.node !== node) this.pendingRefOps[w++] = entry;
    }
    this.pendingRefOps.length = w;
  }

  /** Drops pre-commit refs and queued handle ops for a subtree unlinked before ever mounting on core. */
  private purgeUnmountedSubtree(node: NativeNode): void {
    // Already-mounted nodes (and their mounted descendants) are torn down by `teardownSubtree` during flush.
    if (this.nodeMap.has(node)) return;
    if (!this.virtualSpanTagByNode.has(node)) {
      this.purgePendingRefOps(node);
      const earlyFn = this.earlyRefFn.get(node);
      if (earlyFn) {
        this.earlyRefFn.delete(node);
        this.earlyRefRaw.delete(node);
        this.invokeRef(earlyFn, null);
      }
    }
    for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
      this.purgeUnmountedSubtree(ch);
    }
  }

  /** Handles node unlink (`setUnlinkSink`), receiving the former `prevParent` captured before `node.parent` was cleared. */
  onUnlink(node: NativeNode, prevParent: NativeNode | null = node.parent): void {
    this.purgeUnmountedSubtree(node);
    const anc = this.nearestNativeRecord(prevParent);
    if (anc) {
      if (anc.kind === Kind.Text) anc.textDirty = true;
      else anc.childrenDirty = true;
      this.markAncestorsSubtreeDirty(anc.node);
      const surf = this.surfaces.get(anc.surfaceId);
      if (surf) surf.dirty = true;
      this.scheduleFlush();
      return;
    }
    const rec = this.nodeMap.get(node);
    if (!rec) return;
    const surf = this.surfaces.get(rec.surfaceId);
    if (surf) {
      const rootRec = this.nodeMap.get(surf.rootNode);
      if (rootRec) rootRec.childrenDirty = true;
      surf.dirty = true;
    }
    this.scheduleFlush();
  }

  /** Marks `rec`'s surface dirty and schedules a flush after propagating `subtreeDirty` to its ancestors. */
  private markDirty(rec: NodeRecord): void {
    this.markAncestorsSubtreeDirty(rec.node);
    const surf = this.surfaces.get(rec.surfaceId);
    if (surf) surf.dirty = true;
    this.scheduleFlush();
  }

  /** Bubbles `subtreeDirty` up to the surface root, stopping at the first ancestor already marked dirty (O(depth)). */
  private markAncestorsSubtreeDirty(node: NativeNode): void {
    let cur = node.parent;
    while (cur) {
      const rec = this.nodeMap.get(cur);
      if (rec) {
        if (rec.subtreeDirty) return;
        rec.subtreeDirty = true;
      }
      cur = cur.parent;
    }
  }

  /** Subscribes to layout box changes on `node`. */
  observeResize(node: NativeNode, listener: DirectResizeListener): () => void {
    let set = this.resizeListeners.get(node);
    if (!set) {
      set = new Set();
      this.resizeListeners.set(node, set);
    }
    set.add(listener);
    const existingRec = this.nodeMap.get(node);
    if (existingRec) this.resizeNodes.add(existingRec);
    const rect = this.getBoundingClientRect(node);
    if (rect.width > 0 || rect.height > 0) {
      listener(rect);
    }
    return () => {
      const s = this.resizeListeners.get(node);
      if (!s) return;
      s.delete(listener);
      if (s.size === 0) {
        this.resizeListeners.delete(node);
        const r = this.nodeMap.get(node);
        if (r) this.resizeNodes.delete(r);
      }
    };
  }

  /** Causal mount-hold pass-through (zero microtask hop hacks). */
  holdMounts(): void {
    this.ctx.transport.holdMounts?.();
  }

  /**
   * Flushes any pending mutations on the surface owning `tag` BEFORE running `fn`, bracketing both
   * in `holdMounts()`/`releaseMounts()` when a flush occurs so `Transaction.Mount` and a following
   * scroll command or motion batch execute atomically in ONE UI-thread Looper message.
   */
  commitAtomicWithTag(tag: number, fn: () => void): void {
    const rec = this.getAnyRecord(tag);
    const surf = rec ? this.surfaces.get(rec.surfaceId) : null;
    if (surf && surf.dirty) {
      this.ctx.transport.holdMounts?.();
      try {
        this.flushSurface(surf.surfaceId);
        fn();
      } finally {
        this.ctx.transport.releaseMounts?.();
      }
      return;
    }
    fn();
  }

  /** Feeds Kotlin-confirmed `reclaimedSlots` back into the lockstep `SlotAllocator` + C++ `NodeArena`. */
  reclaimSlots(slots: readonly number[]): void {
    if (slots.length === 0) return;
    this.ctx.allocator.reclaimSlots(slots);
    this.writer.reset();
    this.writer.reclaimSlots(slots);
    this.ctx.transport.submitBatch(this.writer.snapshot());
  }

  /** Dispatches a native event by Direct tag onto its `NativeNode` (`currentTarget: NativeNode`). */
  dispatchNativeEvent(tag: number, eventName: string, payload: Record<string, unknown> = {}): boolean {
    const rec = this.getAnyRecord(tag);
    const node = rec?.node ?? this.virtualSpanNodeByTag.get(tag);
    if (!node) return false;
    const stripped = eventName.startsWith("on") && eventName.length > 2 ? eventName.slice(2) : eventName;
    const lower = stripped.charAt(0).toLowerCase() + stripped.slice(1);
    const cap = stripped.charAt(0).toUpperCase() + stripped.slice(1);
    const onPropName = `on${cap}`;
    const isChange = lower === "change";
    if (rec) {
      if (lower === "focus") rec.focused = true;
      else if (lower === "blur") rec.focused = false;
      if (rec.kind === Kind.Input && isChange) {
        if (typeof payload.eventCount === "number") rec.inputEventCount = payload.eventCount | 0;
        if (typeof payload.text === "string") rec.inputLastText = payload.text;
      }
    }
    const eventObj = { nativeEvent: payload, target: node, currentTarget: node };
    const attrs = mergeHostProps(node.peekProps());
    let handled = this.invokeHandler(
      node,
      attrs[eventName] ?? attrs[onPropName] ?? node.getProp(eventName) ?? node.getProp(onPropName),
      lower,
      cap,
      stripped,
      eventObj,
    );
    if (lower === "layout" && rec) {
      const lay = payload.layout && typeof payload.layout === "object"
        ? (payload.layout as { x?: unknown; y?: unknown; width?: unknown; height?: unknown })
        : null;
      if (lay && typeof lay.width === "number" && typeof lay.height === "number") {
        const rect: DirectRect = {
          x: typeof lay.x === "number" ? lay.x : 0,
          y: typeof lay.y === "number" ? lay.y : 0,
          width: lay.width,
          height: lay.height,
        };
        this.maybeUpdateGridWidth(rec, rect.width);
        const listeners = this.resizeListeners.get(node);
        if (listeners && listeners.size > 0) {
          const prev = rec.lastRect;
          if (!prev || prev.x !== rect.x || prev.y !== rect.y || prev.width !== rect.width || prev.height !== rect.height) {
            rec.lastRect = rect;
            for (const fn of [...listeners]) fn(rect);
            handled = true;
          }
        }
      }
    }
    if (isChange) {
      if (typeof payload.text === "string" &&
          this.invokeHandler(node, attrs.onChangeText ?? node.getProp("onChangeText"), "ChangeText", "changeText", null, payload.text)) {
        handled = true;
      }
      if (typeof payload.value === "boolean" &&
          this.invokeHandler(node, attrs.onValueChange ?? node.getProp("onValueChange"), "ValueChange", "valueChange", null, payload.value)) {
        handled = true;
      }
    }
    return handled;
  }

  private invokeHandler(
    node: NativeNode,
    directFn: unknown,
    l1: string,
    l2: string,
    l3: string | null,
    arg: unknown,
  ): boolean {
    if (typeof directFn === "function") {
      (directFn as (x: unknown) => void)(arg);
      return true;
    }
    if (node.listeners.has(l1)) {
      node.dispatcher(l1)(arg);
      return true;
    }
    if (node.listeners.has(l2)) {
      node.dispatcher(l2)(arg);
      return true;
    }
    if (l3 !== null && node.listeners.has(l3)) {
      node.dispatcher(l3)(arg);
      return true;
    }
    return false;
  }

  private maybeUpdateGridWidth(rec: NodeRecord, width: number): void {
    if (rec.gridCtx && rec.gridCtx.colGap > 0 && width > 0 && Math.abs(width - rec.gridWidth) >= 0.5) {
      rec.gridWidth = width;
      rec.propsDirty = true;
      this.markDirty(rec);
    }
  }

  /** Synchronous JS-thread layout readback (flushes dirty mutations first, zero `onMainBlocking`). */
  getBoundingClientRect(node: NativeNode): DirectRect {
    const surf = this.findSurfaceForNode(node);
    if (surf && surf.dirty) this.flushSurface(surf.surfaceId);
    const spanTag = this.virtualSpanTagByNode.get(node);
    if (spanTag !== undefined) {
      const spanRect = this.ctx.transport.getBoundingClientRect(spanTag, true);
      if (spanRect && (spanRect.width > 0 || spanRect.height > 0 || spanRect.x !== 0 || spanRect.y !== 0)) {
        return spanRect;
      }
    }
    const rec = this.nearestNativeRecord(node);
    if (!rec) return { x: 0, y: 0, width: 0, height: 0 };
    return this.ctx.transport.getBoundingClientRect(rec.tag, true) ?? { x: 0, y: 0, width: 0, height: 0 };
  }

  /** Press region measurement walking past nested text spans and zero-view `native-slot` wrappers. */
  measurePressRegion(
    node: NativeNode,
    cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void,
  ): void {
    const rec = this.nearestNativeRecord(node);
    if (!rec) {
      cb(0, 0, 0, 0, 0, 0);
      return;
    }
    const r = this.getBoundingClientRect(rec.node);
    cb(r.x, r.y, r.width, r.height, r.x, r.y);
  }

  /** Registers (or replaces) the foreign-slot adapter lazily after boot and mounts any pending foreign slots. */
  setForeignAdapter(adapter: DirectHostContext["foreignAdapter"]): void {
    if (this.ctx.foreignAdapter === adapter) return;
    this.ctx.foreignAdapter = adapter;
    if (!adapter) return;
    let dirty = false;
    for (const surf of this.surfaces.values()) {
      for (const rec of surf.nodes) {
        if (rec.kind === Kind.Foreign && !rec.foreignMounted) {
          this.onInvalidate(rec.node, "props");
          dirty = true;
        }
      }
    }
    if (dirty) this.flushAll();
  }

  /** Returns the active Direct tag for `node`, or `null` if transparent/unmounted. */
  tagOf(node: NativeNode): number | null {
    return this.nodeMap.get(node)?.tag ?? null;
  }

  /** Returns the O(1) Direct slot index for `node`, or `-1` if unmounted. */
  slotOfNode(node: NativeNode): number {
    return this.nodeMap.get(node)?.slot ?? -1;
  }

  /** Resolves a live Direct tag (including implicit bare-text runs, scroll content wrappers, & nested text spans) back to its Svelte `NativeNode`. */
  nodeForTag(tag: number): NativeNode | null {
    return this.getAnyRecord(tag)?.node ?? this.virtualSpanNodeByTag.get(tag) ?? null;
  }

  /** Returns true while `node` is attached under an active Direct surface root. */
  isLiveNode(node: NativeNode): boolean {
    return this.findSurfaceForNode(node) !== null;
  }

  /** Returns a `DirectHostHandle` for a `NativeNode` (creating a deferred handle if not yet flushed). */
  handleForNode(node: NativeNode): DirectHostHandle {
    const rec = this.nodeMap.get(node);
    if (rec) return this.handleFor(rec);
    return this.getOrCreateEarlyHandle(node);
  }

  /** Delivers a deferred `DirectHostHandle` immediately when `ref` is assigned before the first flush (`onMount`). */
  deliverEarlyRef(node: NativeNode): void {
    if (this.nodeMap.has(node) || this.spanActiveRefs.has(node)) return;
    const attrs = peekMergedHostProps(node.peekProps());
    const rawRef = attrs.ref ?? null;
    const prevRaw = this.earlyRefRaw.get(node) ?? null;
    if (rawRef === prevRaw) return;
    const prevFn = this.earlyRefFn.get(node);
    if (prevFn) this.invokeRef(prevFn, null);
    this.earlyRefRaw.set(node, rawRef);
    const nextRef = toRefCallback(rawRef);
    if (nextRef) {
      this.earlyRefFn.set(node, nextRef);
      this.invokeRef(nextRef, this.handleForNode(node));
    } else {
      this.earlyRefFn.delete(node);
    }
  }

  private syncForeignAndReclaim(
    surfaceId: number,
    res: ReturnType<DirectHostContext["transport"]["submitBatch"]>,
    alwaysFlushForeign: boolean,
  ): void {
    const foreign = this.ctx.foreignAdapter;
    if (foreign && (alwaysFlushForeign || res.foreignFrames)) {
      if (res.foreignFrames) {
        for (const f of res.foreignFrames) {
          foreign.resizeSlot(f.slotTag, {
            widthPx: f.widthPx,
            heightPx: f.heightPx,
            widthDp: f.widthDp,
            heightDp: f.heightDp,
          });
        }
      }
      foreign.flushForeign?.(surfaceId);
    }
    if (res.reclaimedSlots && res.reclaimedSlots.length > 0) {
      this.ctx.allocator.reclaimSlots(res.reclaimedSlots);
    }
  }

  /** Updates a Modal's detached Yoga root size in dp and commits immediately in one single batch. */
  setModalSize(tag: number, widthDp: number, heightDp: number): void {
    const rec = this.getPrimaryRecord(tag);
    if (!rec || rec.kind !== Kind.Modal) return;
    const surf = this.surfaces.get(rec.surfaceId);
    if (!surf) return;
    this.writer.reset();
    this.writer.setModalSize(tag, widthDp, heightDp);

    const seq = this.txSeq++;
    this.writer.commit(surf.surfaceId, seq);
    const res = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (res.status === CoreStatus.Ok) {
      this.syncForeignAndReclaim(surf.surfaceId, res, false);
      this.notifyLayoutHandlers(surf.surfaceId);
      this.notifyResizeObservers();
    }
  }

  /** Number of committed batches submitted to `DirectEngineCore`. */
  get flushes(): number {
    return this.txSeq - 1;
  }

  /** Flushes all dirty surfaces synchronously. */
  flushAll(): void {
    this.flushScheduled = false;
    if (!this.inMicrotaskFlush) {
      this.consecutiveMicrotaskFlushes = 0;
      if (this.flushYieldTimerId !== null) {
        this.ctx.scheduler.clearTimeout(this.flushYieldTimerId);
        this.flushYieldTimerId = null;
      }
    }
    for (const surf of this.surfaces.values()) {
      if (surf.dirty) this.flushSurface(surf.surfaceId);
    }
  }

  /** Flushes a single surface's dirty `NativeNode` tree into `DirectEngineCore` as one atomic command batch (O(dirty)). */
  flushSurface(surfaceId: number): void {
    const surf = this.surfaces.get(surfaceId);
    if (!surf) return;
    surf.dirty = false;

    const newlyCreated: NodeRecord[] = [];
    const newlyCommittedSpans: NativeNode[] = [];
    const pendingRemoval: NodeRecord[] = [];
    let res: ReturnType<DirectHostContext["transport"]["submitBatch"]>;

    try {
      this.writer.reset();
      if (!surf.createdOnCore) {
        this.writer.createSurface(
          surfaceId,
          surf.config.widthDp,
          surf.config.heightDp,
          surf.config.density,
          surf.config.fontScale,
          surf.config.rtl,
        );
      } else if (surf.configDirty) {
        this.writer.setSurfaceConfig(
          surfaceId,
          surf.config.widthDp,
          surf.config.heightDp,
          surf.config.density,
          surf.config.fontScale,
          surf.config.rtl,
        );
      }
      surf.configDirty = false;

      // Matches Android Material surface text ink (`system-colors.ts:textColor(scheme, "android")`).
      const defaultInk = this.colorScheme === "dark" ? (0xffe6e1e5 | 0) : (0xff1c1b1f | 0);
      const baseInherited: TextInheritedStyle = {
        color: defaultInk,
        hasExplicitColor: false,
        fontSizeDp: 14,
        // 0 = "not set" (matches PropsEncoder.cpp:485 & Props.kt:59 so unstyled default text keeps hinted paint).
        fontWeight: 0,
        italic: false,
        fontFamily: undefined,
        letterSpacingDp: 0,
        lineHeightDp: 0,
        lineHeightFactor: undefined,
        letterSpacingEm: undefined,
        allowFontScaling: true,
        maxFontSizeMultiplier: 0,
        textAlign: 0,
        textTransform: 0,
        textFlags: 0,
        extras: undefined,
        dir: undefined,
      };

      const rootRec = this.reconcileElement(
        surf,
        surf.rootNode,
        baseInherited,
        baseInherited,
        newlyCreated,
        newlyCommittedSpans,
        pendingRemoval,
      );
      if (!surf.createdOnCore) {
        if (rootRec) this.writer.setChildren(surfaceId, [rootRec.tag]);
        else this.writer.setChildren(surfaceId, []);
      }

      // Upload any newly auto-baked Tier-1 CSS atoms before submitting the command batch referencing them.
      if (this.atomPoolDirty && this.ctx.transport.loadStyleAtomPool) {
        this.syncAtomPool();
      }

      // Recursively tear down subtrees that were unlinked OR absorbed from standalone `Kind.Text` into an inline run.
      for (let i = 0; i < pendingRemoval.length; i++) {
        const cand = pendingRemoval[i]!;
        if (this.nodeMap.get(cand.node) !== cand) continue;
        if (this.virtualSpanTagByNode.has(cand.node)) {
          cand.activeRef = null;
          cand.activeRefRaw = null;
          this.teardownSubtree(surf, cand);
          continue;
        }
        if (this.findSurfaceForNode(cand.node) === surf) continue;
        this.teardownSubtree(surf, cand);
      }

      if (this.writer.length === 0 && surf.createdOnCore && pendingRemoval.length === 0 && !surf.configDirty) {
        return;
      }

      const seq = this.txSeq++;
      this.writer.commit(surfaceId, seq);
      res = this.ctx.transport.submitBatch(this.writer.snapshot());
      if (res.status !== CoreStatus.Ok) {
        throw new Error(`DirectHost.flushSurface(${surfaceId}) commit failed: CoreStatus=${res.status}`);
      }
    } catch (caught) {
      this.recoverSurfaceAfterFlushFailure(surf);
      const err = caught instanceof Error ? caught : new Error(String(caught));
      if (this.ctx.onError) this.ctx.onError(err);
      else throw err;
      return;
    }
    surf.createdOnCore = true;
    surf.configDirty = false;

    // Mark newly created nodes & implicit sub-nodes live.
    for (let i = 0; i < newlyCreated.length; i++) {
      const rec = newlyCreated[i]!;
      rec.committedOnCore = true;
      this.ctx.allocator.markLive(rec.slot);
      for (const run of rec.implicitRunTags) {
        if (!run.committed) {
          run.committed = true;
          this.ctx.allocator.markLive(run.slot);
        }
      }
      if (rec.scrollContent && !rec.scrollContent.committed) {
        rec.scrollContent.committed = true;
        this.ctx.allocator.markLive(rec.scrollContent.slot);
      }
    }

    this.syncForeignAndReclaim(surfaceId, res, true);

    // Mark newly committed virtual spans live.
    for (let i = 0; i < newlyCommittedSpans.length; i++) {
      this.committedVirtualSpans.add(newlyCommittedSpans[i]!);
    }

    // Drain queued `onMount` / transition handle operations in exact cross-handle FIFO order now that views exist on core.
    if (this.pendingRefOps.length > 0) {
      const remaining: Array<{ node: NativeNode; fn: () => void }> = [];
      const ready: Array<() => void> = [];
      for (let i = 0; i < this.pendingRefOps.length; i++) {
        const entry = this.pendingRefOps[i]!;
        const rec = this.nodeMap.get(entry.node);
        const isReadyNode = rec !== undefined && rec.committedOnCore;
        const isReadySpan = this.virtualSpanTagByNode.has(entry.node) && this.committedVirtualSpans.has(entry.node);
        if (isReadyNode || isReadySpan) {
          ready.push(entry.fn);
          const c = (this.pendingRefOpCounts.get(entry.node) ?? 1) - 1;
          if (c <= 0) this.pendingRefOpCounts.delete(entry.node);
          else this.pendingRefOpCounts.set(entry.node, c);
        } else if (this.isLiveNode(entry.node)) {
          remaining.push(entry);
        } else {
          this.pendingRefOpCounts.delete(entry.node);
        }
      }
      this.pendingRefOps.length = 0;
      for (let i = 0; i < remaining.length; i++) this.pendingRefOps.push(remaining[i]!);
      for (let i = 0; i < ready.length; i++) ready[i]!();
    }

    // Run post-flush hooks (deferred `uiStyle`/`uiDrive` attachment, interactive state updates).
    this.ctx.hooks?.onPostFlush?.(surfaceId, pendingRemoval.length > 0);

    // Fire `StartupChrome` / `onFirstCommit` once per surface.
    if (!surf.firstCommitSent && surf.nodes.size > 0) {
      surf.firstCommitSent = true;
      this.ctx.transport.onFirstCommit?.(surfaceId);
    }

    // Notify only subscribed `onLayout` and `ResizeObserver` nodes (O(subscribed), not O(total_tree)).
    this.notifyLayoutHandlers(surfaceId);
    this.notifyResizeObservers();
  }

  private releaseVirtualSpan(spanNode: NativeNode, owner: NodeRecord): void {
    if (this.nodeMap.has(spanNode) || this.virtualSpanOwner.get(spanNode) !== owner) return;
    this.virtualSpanOwner.delete(spanNode);
    const refRec = this.spanActiveRefs.get(spanNode);
    if (refRec) {
      this.spanActiveRefs.delete(spanNode);
      if (refRec.fn) this.invokeRef(refRec.fn, null);
    }
    const stag = this.virtualSpanTagByNode.get(spanNode);
    if (stag !== undefined) {
      this.virtualSpanNodeByTag.delete(stag);
      this.virtualSpanTagByNode.delete(spanNode);
      this.ctx.hooks?.onNodeUnmounted?.(spanNode, stag);
    }
    this.committedVirtualSpans.delete(spanNode);
    this.purgePendingRefOps(spanNode);
  }

  private clearInlineSpans(rec: NodeRecord): void {
    if (rec.inlineSpanNodes) {
      for (let k = 0; k < rec.inlineSpanNodes.length; k++) {
        this.releaseVirtualSpan(rec.inlineSpanNodes[k]!, rec);
      }
      rec.inlineSpanNodes = null;
    }
    if (rec.inlineSpanTags) {
      for (let k = 0; k < rec.inlineSpanTags.length; k++) {
        const stag = rec.inlineSpanTags[k]!;
        const ownerNode = this.virtualSpanNodeByTag.get(stag);
        if (!ownerNode || this.virtualSpanOwner.get(ownerNode) === rec) {
          this.virtualSpanNodeByTag.delete(stag);
        }
      }
      rec.inlineSpanTags = null;
    }
  }

  private releaseRemovedSpans(owner: NodeRecord, prevNodes: NativeNode[] | null, nextNodes: NativeNode[] | null): void {
    if (!prevNodes || prevNodes.length === 0) return;
    const nextSet = nextNodes && nextNodes.length > 0 ? new Set(nextNodes) : null;
    for (let k = 0; k < prevNodes.length; k++) {
      const oldSpan = prevNodes[k]!;
      if (nextSet && nextSet.has(oldSpan)) continue;
      this.releaseVirtualSpan(oldSpan, owner);
    }
  }

  private syncSpanRef(spanNode: NativeNode, rawRef: unknown): void {
    let existing = this.spanActiveRefs.get(spanNode);
    const standalone = this.nodeMap.get(spanNode);
    if (!existing && standalone) {
      // Transitioning standalone `Kind.Text` -> virtual span changes the underlying tag:
      // detach the old standalone ref (`ref(null)`) and bind the new span ref (deferred until commit).
      if (standalone.activeRef) {
        const oldFn = standalone.activeRef;
        standalone.activeRef = null;
        standalone.activeRefRaw = null;
        this.invokeRef(oldFn, null);
      }
    } else if (!existing && rawRef !== null && this.earlyRefRaw.get(spanNode) === rawRef) {
      existing = { raw: rawRef, fn: this.earlyRefFn.get(spanNode) ?? null };
      this.spanActiveRefs.set(spanNode, existing);
      this.earlyRefRaw.delete(spanNode);
      this.earlyRefFn.delete(spanNode);
      return;
    }
    const prevRaw = existing?.raw ?? null;
    if (rawRef === prevRaw) return;
    if (existing?.fn) this.invokeRef(existing.fn, null);
    const nextFn = toRefCallback(rawRef);
    if (nextFn) {
      this.spanActiveRefs.set(spanNode, { raw: rawRef, fn: nextFn });
      this.invokeRef(nextFn, this.handleForNode(spanNode));
    } else {
      this.spanActiveRefs.delete(spanNode);
    }
  }

  private teardownSubtree(surf: SurfaceRecord, rec: NodeRecord): void {
    // Detach parent ref BEFORE child refs (React detach order).
    if (rec.activeRef) {
      const fn = rec.activeRef;
      rec.activeRef = null;
      rec.activeRefRaw = null;
      this.invokeRef(fn, null);
    }
    this.clearInlineSpans(rec);
    for (let i = 0; i < rec.prevChildRecords.length; i++) {
      const ch = rec.prevChildRecords[i]!;
      if (this.nodeMap.get(ch.node) === ch && this.findSurfaceForNode(ch.node) !== surf) {
        this.teardownSubtree(surf, ch);
      }
    }
    rec.prevChildRecords = [];
    surf.nodes.delete(rec);
    this.releaseSlotRecord(rec, true);
  }

  private runScheduledFlush(): void {
    this.inMicrotaskFlush = true;
    this.consecutiveMicrotaskFlushes++;
    try {
      this.ctx.hooks?.onBeforeFlush?.();
      this.flushAll();
    } finally {
      this.inMicrotaskFlush = false;
      if (!this.flushScheduled && this.flushYieldTimerId === null) {
        this.consecutiveMicrotaskFlushes = 0;
      }
    }
  }

  private scheduleFlush(): void {
    if (this.flushScheduled || this.flushYieldTimerId !== null) return;
    if (this.inMicrotaskFlush && this.consecutiveMicrotaskFlushes >= DirectHost.MAX_CONSECUTIVE_MICROTASK_FLUSHES) {
      this.flushScheduled = true;
      this.flushYieldTimerId = this.ctx.scheduler.setTimeout(() => {
        this.flushYieldTimerId = null;
        this.consecutiveMicrotaskFlushes = 0;
        if (this.flushScheduled) this.runScheduledFlush();
      }, 0);
      return;
    }
    this.flushScheduled = true;
    this.ctx.scheduler.scheduleMicrotask(() => {
      if (this.flushScheduled) this.runScheduledFlush();
    });
  }

  private findSurfaceForNode(node: NativeNode): SurfaceRecord | null {
    if (this.surfaces.size === 0) return null;
    // Walk `parent` links (never shortcut via `nodeMap`) so unlinked nodes return `null` and trigger `teardownSubtree`.
    let top: NativeNode = node;
    while (top.parent) top = top.parent;
    const single = this.singleSurface;
    if (single !== null) return single.rootNode === top ? single : null;
    return this.surfaceByRoot.get(top) ?? null;
  }

  private nearestNativeRecord(node: NativeNode | null): NodeRecord | null {
    let cur = node;
    while (cur) {
      const rec = this.nodeMap.get(cur);
      if (rec) return rec;
      cur = cur.parent;
    }
    return null;
  }

  /** Marks descendant text records dirty when an ancestor's `truncate` / `line-clamp-*` changes live. */
  private markClampDescendantsDirty(rec: NodeRecord): void {
    for (let i = 0; i < rec.prevChildRecords.length; i++) {
      const ch = rec.prevChildRecords[i]!;
      if (ch.kind === Kind.Text) {
        ch.textDirty = true;
      } else {
        ch.childrenDirty = true;
        this.markClampDescendantsDirty(ch);
      }
    }
  }

  /** Climbs past zero-view `native-slot` wrappers to inherit `clampLines` / `clampMode`. */
  private inheritedClampAbove(node: NativeNode): { clampLines?: number; clampMode?: string } {
    if (this.clampNodeCount === 0) return EMPTY_CLAMP;
    let cur = node.parent;
    while (cur) {
      if (isTransparentNode(cur)) {
        cur = cur.parent;
        continue;
      }
      const rec = this.nodeMap.get(cur);
      if (rec && (rec.clampLines !== undefined || rec.clampMode !== undefined)) {
        return { clampLines: rec.clampLines, clampMode: rec.clampMode };
      }
      break;
    }
    return EMPTY_CLAMP;
  }

  private hasNonTextElementChild(node: NativeNode): boolean {
    for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (isTransparentNode(ch)) {
        if (this.hasNonTextElementChild(ch)) return true;
      } else if (ch.kind === "element") {
        if (ch.name !== "native-text") return true;
        if (this.hasNonTextElementChild(ch)) return true;
      }
    }
    return false;
  }

  /** Flushes an intermediate non-committing command chunk when the batch approaches wire limits. */
  private flushChunkIfNearLimit(surf: SurfaceRecord): void {
    const intLimit = (MAX_COMMAND_INTS_PER_BATCH * 3) >> 2;
    const strLimit = (MAX_STRINGS_PER_BATCH * 3) >> 2;
    if (this.writer.length < intLimit && this.writer.stringCount < strLimit) return;
    if (this.atomPoolDirty && this.ctx.transport.loadStyleAtomPool) {
      this.syncAtomPool();
    }
    const chunkRes = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (chunkRes.status !== CoreStatus.Ok) {
      throw new Error(`DirectHost.flushSurface(${surf.surfaceId}) chunk failed: CoreStatus=${chunkRes.status}`);
    }
    if (chunkRes.reclaimedSlots && chunkRes.reclaimedSlots.length > 0) {
      this.ctx.allocator.reclaimSlots(chunkRes.reclaimedSlots);
    }
    this.writer.reset();
  }

  /** Resets JS surface bookkeeping & destroys core surface on failed/thrown flush so next flush remounts cleanly. */
  private recoverSurfaceAfterFlushFailure(surf: SurfaceRecord): void {
    const surfaceId = surf.surfaceId;
    for (const rec of Array.from(surf.nodes)) {
      if (rec.surfaceId !== surfaceId) continue;
      this.releaseSlotRecord(rec, false);
    }
    surf.nodes.clear();
    try {
      this.writer.reset();
      this.writer.destroySurface(surfaceId);
      const destroyRes = this.ctx.transport.submitBatch(this.writer.snapshot());
      if (destroyRes.reclaimedSlots && destroyRes.reclaimedSlots.length > 0) {
        this.ctx.allocator.reclaimSlots(destroyRes.reclaimedSlots);
      }
    } catch {
      // Best-effort cleanup; core may not have created the surface yet.
    } finally {
      this.writer.reset();
    }
    surf.createdOnCore = false;
    surf.dirty = true;
  }

  private reconcileElement(
    surf: SurfaceRecord,
    node: NativeNode,
    inherited: TextInheritedStyle,
    baseInherited: TextInheritedStyle,
    newlyCreated: NodeRecord[],
    newlyCommittedSpans: NativeNode[],
    pendingRemoval: NodeRecord[],
    parentGrid?: GridContext,
  ): NodeRecord | null {
    this.flushChunkIfNearLimit(surf);
    const isFragmentSurfaceRoot = node === surf.rootNode && node.kind === "fragment";
    if (node.kind !== "element" && !isFragmentSurfaceRoot) return null;
    let rec = this.nodeMap.get(node);
    let kind = isFragmentSurfaceRoot ? Kind.View : resolveKindForElement(node);
    if (kind === Kind.Text && this.hasNonTextElementChild(node)) {
      // DirectEngineCore `kText` is a measured Yoga leaf; promote `<p>`/`<span>` containing `<button>`/`<div>` to a container view.
      kind = Kind.View;
    }
    if (rec && rec.kind !== kind) {
      this.teardownSubtree(surf, rec);
      rec = undefined;
    }

    // O(dirty) skip: clean committed subtree with unchanged inherited text style does no work.
    if (
      rec &&
      rec.committedOnCore &&
      !rec.propsDirty &&
      !rec.childrenDirty &&
      !rec.textDirty &&
      !rec.subtreeDirty &&
      sameTextInherited(rec.lastBaseInherited, inherited)
    ) {
      return rec;
    }

    if (!rec) {
      const h = this.ctx.allocator.allocate(surf.surfaceId, kind);
      rec = {
        node,
        surfaceId: surf.surfaceId,
        kind,
        slot: h.slot,
        gen: h.gen,
        tag: h.tag,
        committedOnCore: false,
        propsDirty: true,
        childrenDirty: true,
        textDirty: kind === Kind.Text,
        subtreeDirty: false,
        usesDefaultInk: !inherited.hasExplicitColor && (kind === Kind.Text || kind === Kind.Input),
        hasLayoutHandler: false,
        atomId: null,
        prevStyle: null,
        prevViewFlags: 0,
        prevA11yState: 0,
        prevA11yMode: 0,
        prevClearMask: 0,
        prevCurrentColor: 0,
        usesCurrentColorStyle: false,
        prevChildTags: [],
        prevChildRecords: [],
        lastBaseInherited: null,
        lastDerivedInherited: null,
        clampLines: undefined,
        clampMode: undefined,
        gridCtx: null,
        gridWidth: 0,
        implicitRunTags: [],
        inlineSpanTags: null,
        inlineSpanNodes: null,
        scrollContent: null,
        foreignViewName: null,
        foreignMounted: false,
        inputEventCount: 0,
        inputLastText: undefined,
        prevInputAttrs: null,
        focused: false,
        activeRefRaw: null,
        activeRef: null,
        handle: null,
        lastRect: null,
        lastLayoutRect: null,
        lastAttrs: null,
        isHtmlFlex: undefined,
      };
      this.nodeMap.set(node, rec);
      this.putSlotRecord(rec.tag, rec, false);
      surf.nodes.add(rec);
      if (this.resizeListeners.has(node)) this.resizeNodes.add(rec);
      newlyCreated.push(rec);
      this.writer.createNode(surf.surfaceId, rec.tag, rec.gen, rec.kind);
    } else if (rec.committedOnCore && !rec.propsDirty && !rec.childrenDirty && !rec.textDirty && sameTextInherited(rec.lastBaseInherited, inherited)) {
      // Pass-through ancestor on the path to a dirty descendant: skip prop/style merging.
      rec.subtreeDirty = false;
      const childInh = rec.lastDerivedInherited ?? inherited;
      const passGrid = rec.gridCtx ?? undefined;
      let childReplaced = false;
      for (let i = 0; i < rec.prevChildRecords.length; i++) {
        const ch = rec.prevChildRecords[i]!;
        if (ch.propsDirty || ch.childrenDirty || ch.textDirty || ch.subtreeDirty || !ch.committedOnCore) {
          const nextCh = this.reconcileElement(
            surf,
            ch.node,
            childInh,
            baseInherited,
            newlyCreated,
            newlyCommittedSpans,
            pendingRemoval,
            passGrid,
          );
          if (nextCh !== ch) {
            childReplaced = true;
          }
        }
      }
      if (!childReplaced) return rec;
      // A child changed Kind (deleted old tag, created new tag); fall through so SetChildren emits the new tag.
      rec.childrenDirty = true;
    }

    const inheritedChanged = !sameTextInherited(rec.lastBaseInherited, inherited);
    rec.lastBaseInherited = inherited;
    rec.subtreeDirty = false;

    const ownProps = isFragmentSurfaceRoot ? EMPTY_ATTRS : node.peekProps();
    const rawAttrs = isFragmentSurfaceRoot ? EMPTY_ATTRS : resolveNodeAttrs(ownProps, surf.config.density);
    const attrs =
      !isFragmentSurfaceRoot && this.ctx.hooks?.prepareProps
        ? this.ctx.hooks.prepareProps(node, rec.tag, rec.kind, rawAttrs, !rec.committedOnCore)
        : rawAttrs;
    const navSpec = !isFragmentSurfaceRoot && NAV_TAG_NAMES.has(node.name) ? normalizeNavSpec(node.name, attrs) : null;
    const navBox = navSpec ? navLayoutStyle(node.name, attrs) : null;
    const topPointerEvents =
      typeof attrs.pointerEvents === "string"
        ? attrs.pointerEvents
        : node.name === "native-toolbar-item" && attrs.spacer !== true
          ? "box-only"
          : undefined;
    const htmlContainerDir =
      rec.kind === Kind.View || rec.kind === Kind.Scroll
        ? attrs.dir === "ltr" || attrs.dir === "rtl"
          ? attrs.dir
          : attrs.dir === "auto"
            ? detectFirstStrongDir(collectPlainText(node))
            : undefined
        : undefined;
    let atomId = typeof attrs.styleAtomId === "number" ? attrs.styleAtomId : null;
    let autoPromotedOnly = false;
    // Repeat-gated automatic Tier-1 CSS atom promotion: only bake style objects whose JS reference is
    // reused across >= 2 DISTINCT elements (hoisted Tailwind/shared styles), never per-instance
    // `retainStyle` clones re-rendered on the same element.
    if (
      atomId === null &&
      parentGrid === undefined &&
      this.ctx.transport.loadStyleAtomPool !== undefined &&
      !isFragmentSurfaceRoot &&
      navBox === null &&
      !node.dom?.inline &&
      topPointerEvents === undefined &&
      htmlContainerDir === undefined &&
      attrs.style !== null &&
      typeof attrs.style === "object" &&
      !Array.isArray(attrs.style)
    ) {
      const staticObj = attrs.style as StyleObject;
      const cachedId = this.autoAtomByStyleRef.get(staticObj);
      if (cachedId !== undefined) {
        atomId = cachedId;
        autoPromotedOnly = true;
      } else {
        const firstOwner = this.seenStyleOwner.get(staticObj);
        if (firstOwner !== undefined) {
          if (firstOwner !== node && this.atomPool.size < MAX_ATOMS_IN_POOL && this.atomPool.opCount < MAX_AUTO_ATOM_OPS) {
            let keyCount = 0;
            for (const k in staticObj) {
              if (Object.hasOwn(staticObj, k) && ++keyCount > 32) break;
            }
            if (keyCount >= 2 && keyCount <= 32) {
              const baked = this.atomPool.bake(staticObj);
              this.autoAtomByStyleRef.set(staticObj, baked.atomId);
              this.atomPoolDirty = true;
              atomId = baked.atomId;
              autoPromotedOnly = true;
            }
          }
        } else {
          this.seenStyleOwner.set(staticObj, node);
        }
      }
    }
    // When `atomId` was auto-promoted directly from `attrs.style`, the baked atom is identical to
    // `attrs.style`: skip `decodeAtom()` + `flattenStyle()` so the zero-alloc path stays active.
    const atomStyle = atomId !== null && !autoPromotedOnly ? this.atomPool.decodeAtom(atomId) : undefined;
    const noExtraStyleSources =
      parentGrid === undefined &&
      navBox === null &&
      atomStyle === undefined &&
      !node.dom?.inline &&
      topPointerEvents === undefined &&
      htmlContainerDir === undefined;
    let style: StyleObject;
    if (isFragmentSurfaceRoot) {
      style = FRAGMENT_ROOT_STYLE;
    } else if (
      noExtraStyleSources &&
      (attrs.style === null || attrs.style === undefined) &&
      !(rec.kind === Kind.Image && (attrs.width !== undefined || attrs.height !== undefined))
    ) {
      // Zero-allocation fast path for unstyled elements using module-level frozen default styles.
      if (rec.kind === Kind.Scroll) {
        style = attrs.horizontal === true ? SCROLL_DEFAULT_HORIZ_STYLE : SCROLL_DEFAULT_VERT_STYLE;
      } else if (rec.kind === Kind.List) {
        style = SCROLL_DEFAULT_VERT_STYLE;
      } else if (rec.kind === Kind.Progress) {
        style = attrs.size === "large" ? PROGRESS_DEFAULT_LG_STYLE : PROGRESS_DEFAULT_SM_STYLE;
      } else {
        style = EMPTY_STYLE;
      }
    } else if (
      noExtraStyleSources &&
      attrs.style !== null &&
      attrs.style !== undefined &&
      typeof attrs.style === "object" &&
      !Array.isArray(attrs.style) &&
      !(rec.kind === Kind.Progress && ((attrs.style as StyleObject).width === undefined || (attrs.style as StyleObject).height === undefined)) &&
      !(rec.kind === Kind.Input && attrs.multiline !== true && (attrs.style as StyleObject).lineHeight !== undefined) &&
      !(
        (rec.kind === Kind.Scroll || rec.kind === Kind.List) &&
        (((attrs.style as StyleObject).flex === undefined &&
          ((attrs.style as StyleObject).flexGrow === undefined || (attrs.style as StyleObject).flexShrink === undefined)) ||
          (rec.kind === Kind.Scroll && attrs.horizontal === true && (attrs.style as StyleObject).flexDirection === undefined))
      ) &&
      !(rec.kind === Kind.Image && (attrs.width !== undefined || attrs.height !== undefined))
    ) {
      // Zero-allocation fast path for plain single style objects (including Scroll/List/Input/Progress when defaults are satisfied).
      style = attrs.style as StyleObject;
    } else {
      const domInline = node.dom?.inline ? parseDomInlineStyle(node.dom.inline) : null;
      const baseStyle = flattenStyle([navBox, atomStyle, attrs.style, domInline]);
      const mutableStyle =
        parentGrid !== undefined
          ? flattenStyle([gridItemStyleFor(parentGrid, baseStyle), baseStyle])
          : baseStyle;
      // Top-level RN `<View pointerEvents="box-none">` folds into style so `encodeStyleDiff` sets AND unsets it cleanly.
      if (topPointerEvents !== undefined && mutableStyle.pointerEvents === undefined) {
        mutableStyle.pointerEvents = topPointerEvents;
      }
      // HTML container `<div dir="ltr|rtl">` sets Yoga layout direction (mirrors `src/fabric/host.ts:VIEW_DIR_STYLES`).
      if (htmlContainerDir !== undefined && mutableStyle.direction === undefined) {
        mutableStyle.direction = htmlContainerDir;
      }
      // AndroidProgressBar intrinsic default dimensions (Invariant 13).
      if (rec.kind === Kind.Progress) {
        const dim = attrs.size === "large" ? 36 : 20;
        if (mutableStyle.width === undefined) mutableStyle.width = dim;
        if (mutableStyle.height === undefined) mutableStyle.height = dim;
      }
      // `<img width={40} height={30} />` / RN `<Image width height />` top-level numeric dimensions.
      if (rec.kind === Kind.Image) {
        const wNum = typeof attrs.width === "number" ? attrs.width : typeof attrs.width === "string" && attrs.width.trim() !== "" ? Number(attrs.width) : Number.NaN;
        const hNum = typeof attrs.height === "number" ? attrs.height : typeof attrs.height === "string" && attrs.height.trim() !== "" ? Number(attrs.height) : Number.NaN;
        if (mutableStyle.width === undefined && Number.isFinite(wNum)) mutableStyle.width = wNum;
        if (mutableStyle.height === undefined && Number.isFinite(hNum)) mutableStyle.height = hNum;
      }
      // Single-line input strips `lineHeight` to match Android single-line centering (Invariant 6).
      if (rec.kind === Kind.Input && attrs.multiline !== true) {
        delete mutableStyle.lineHeight;
      }
      // React Native ScrollView / List default base style (`flexGrow: 1, flexShrink: 1`, matching
      // `src/fabric/host.ts:scrollBaseVertical/Horizontal`) so unstyled `<ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}>`
      // fills its parent viewport instead of collapsing to intrinsic content height.
      if (rec.kind === Kind.Scroll || rec.kind === Kind.List) {
        if (mutableStyle.flex === undefined) {
          if (mutableStyle.flexGrow === undefined) mutableStyle.flexGrow = 1;
          if (mutableStyle.flexShrink === undefined) mutableStyle.flexShrink = 1;
        }
        if (rec.kind === Kind.Scroll && attrs.horizontal === true && mutableStyle.flexDirection === undefined) {
          mutableStyle.flexDirection = "row";
        }
      }
      style = mutableStyle;
    }
    if (this.ctx.hooks?.platformStyle !== undefined) style = this.ctx.hooks.platformStyle(style);

    const prevClampLines = rec.clampLines;
    const prevClampMode = rec.clampMode;
    const hadClamp = prevClampLines !== undefined || prevClampMode !== undefined;
    const styleLines = typeof style.numberOfLines === "number" && style.numberOfLines > 0 ? style.numberOfLines : undefined;
    const styleEllipsize = typeof style.ellipsizeMode === "string" ? style.ellipsizeMode : undefined;
    rec.clampLines = styleLines ?? (typeof attrs.numberOfLines === "number" && attrs.numberOfLines > 0 ? attrs.numberOfLines : undefined);
    rec.clampMode = styleEllipsize ?? (typeof attrs.ellipsizeMode === "string" ? attrs.ellipsizeMode : undefined);
    const hasClampNow = rec.clampLines !== undefined || rec.clampMode !== undefined;
    if (hasClampNow !== hadClamp) {
      this.clampNodeCount += hasClampNow ? 1 : -1;
    }
    if (rec.committedOnCore && (rec.clampLines !== prevClampLines || rec.clampMode !== prevClampMode)) {
      this.markClampDescendantsDirty(rec);
    }

    // Pragmatic CSS Grid container (`grid-cols-2..24`): compute track context and propagate changes to direct children.
    let childGrid: GridContext | undefined;
    if (rec.kind === Kind.View && !navSpec) {
      const rawGridCols = style.gridCols;
      if (typeof rawGridCols === "number" && rawGridCols >= 2) {
        const rawGap = style.columnGap ?? style.gap;
        const colGap = typeof rawGap === "number" && rawGap > 0 ? rawGap : 0;
        const innerWidth = colGap > 0 && rec.gridWidth > 0 ? Math.max(0, rec.gridWidth - resolveHorizontalPadding(style)) : 0;
        childGrid = { cols: Math.floor(rawGridCols), colGap, innerWidth };
      }
    }
    const prevGrid = rec.gridCtx;
    const gridChanged =
      (prevGrid === null) !== (childGrid === undefined) ||
      (prevGrid !== null &&
        childGrid !== undefined &&
        (prevGrid.cols !== childGrid.cols || prevGrid.colGap !== childGrid.colGap || prevGrid.innerWidth !== childGrid.innerWidth));
    rec.gridCtx = childGrid ?? null;
    if (gridChanged) {
      rec.childrenDirty = true;
      for (let i = 0; i < rec.prevChildRecords.length; i++) {
        rec.prevChildRecords[i]!.propsDirty = true;
      }
    }

    // Track `onLayout` subscription in O(1) — Svelte 5 registers `<View onLayout={fn}>` under `"Layout"` (capital L)!
    const hasLayout =
      typeof attrs.onLayout === "function" ||
      node.listeners.has("Layout") ||
      node.listeners.has("layout") ||
      (childGrid !== undefined && childGrid.colGap > 0);
    if (hasLayout !== rec.hasLayoutHandler) {
      rec.hasLayoutHandler = hasLayout;
      if (hasLayout) this.layoutNodes.add(rec);
      else this.layoutNodes.delete(rec);
    }

    // Compute inherited text style for children:
    // HTML elements (`nativeHtml === true | "inline"`) inherit & propagate text styles;
    // RN `<Text>`/`<TextInput>` ignore enclosing HTML text styles, and RN `<View>` neither contributes nor blocks them.
    const isHtmlElement = ownProps.nativeHtml === true || ownProps.nativeHtml === "inline";
    if (rec.kind === Kind.Text && typeof __DEV__ !== "undefined" && __DEV__ && !this.layoutWarned.has(node)) {
      const flexKeys = flexKeysOf(style);
      if (flexKeys.length > 0) {
        this.layoutWarned.add(node);
        console.warn(
          `[Expo Svelte] ${flexKeys.join(", ")} on a text (a p, h1 to h6, span, or a link among text) does nothing: a text does not lay its children out as flex items. Use a div for flex layout.`,
        );
      }
    }
    const nextInherited = isHtmlElement
      ? this.deriveTextStyle(inherited, style, attrs)
      : rec.kind === Kind.Text || rec.kind === Kind.Input
        ? this.deriveTextStyle(baseInherited, style, attrs)
        : inherited;
    rec.lastDerivedInherited = nextInherited;
    const isRasterIcon = rec.kind === Kind.Image && node.getProp("nativeRasterIcon") === true;
    const isHtmlForeign = rec.kind === Kind.Foreign && ownProps.nativeHtml === true;
    const inheritsInk = rec.kind === Kind.Text || rec.kind === Kind.Input || isRasterIcon || isHtmlForeign;
    rec.usesDefaultInk = !nextInherited.hasExplicitColor && inheritsInk;

    // Emit style & view-kind props when dirty or newly created.
    const propsWereDirty = rec.propsDirty;
    const currentColorChanged = rec.committedOnCore && rec.usesCurrentColorStyle && rec.prevCurrentColor !== nextInherited.color;
    if (propsWereDirty || !rec.committedOnCore || currentColorChanged || (inheritedChanged && inheritsInk)) {
      const skipSingleLineEcho =
        rec.kind === Kind.Input &&
        rec.committedOnCore &&
        !inheritedChanged &&
        !currentColorChanged &&
        attrs.multiline !== true &&
        rec.inputLastText !== undefined &&
        attrs.value === rec.inputLastText &&
        rec.prevStyle !== null &&
        sameStyleShallow(rec.prevStyle, style) &&
        sameShallowExceptKey(rec.prevInputAttrs, attrs, "value");
      if (!skipSingleLineEcho) {
        encodeStyleDiff(
          this.writer,
          rec.tag,
          rec.prevStyle,
          style,
          rec.atomId,
          atomId,
          this.atomPool,
          nextInherited.color,
          currentColorChanged,
        );
        rec.atomId = atomId;
        rec.prevStyle = style;
        rec.prevCurrentColor = nextInherited.color;
        rec.usesCurrentColorStyle = styleUsesCurrentColor(style);
        encodeCommonAndKindProps(this.writer, this.ctx, rec, attrs, style, nextInherited, navSpec);
        if (rec.kind === Kind.Input) {
          rec.prevInputAttrs = { ...attrs };
          if (typeof attrs.value === "string") rec.inputLastText = attrs.value;
        }
      }
      rec.propsDirty = false;
    }
    const allowBareText = isHtmlElement || isFragmentSurfaceRoot || node.name === "native-text";
    const isHtmlBlock = rec.kind === Kind.View && allowBareText && !isFragmentSurfaceRoot && !isFlexContainer(style);
    if (!isFragmentSurfaceRoot) {
      if (!rec.committedOnCore) node.hostState = null;
      rec.lastAttrs = attrs;
      rec.isHtmlFlex = isHtmlElement && rec.kind === Kind.View ? !isHtmlBlock : undefined;
    }

    // Handle ref callback or `{ current }` ref object (`earlyRef` invariant — reuse early handle without duplicate calls).
    const rawRef = attrs.ref ?? null;
    if (rec.activeRefRaw === null && rawRef !== null && this.earlyRefRaw.get(node) === rawRef) {
      rec.activeRefRaw = rawRef;
      rec.activeRef = this.earlyRefFn.get(node) ?? null;
      this.earlyRefRaw.delete(node);
      this.earlyRefFn.delete(node);
    } else {
      const fromVirtualSpan = rec.activeRefRaw === null && this.spanActiveRefs.has(node);
      if (fromVirtualSpan) {
        // Transitioning virtual span -> standalone `Kind.Text` changes the underlying tag:
        // detach old span ref (`ref(null)`), clear virtual span tag, and attach the new standalone handle.
        const prevSpan = this.spanActiveRefs.get(node)!;
        this.spanActiveRefs.delete(node);
        this.virtualSpanOwner.delete(node);
        const oldSpanTag = this.virtualSpanTagByNode.get(node);
        if (oldSpanTag !== undefined) {
          this.virtualSpanNodeByTag.delete(oldSpanTag);
          this.virtualSpanTagByNode.delete(node);
        }
        this.committedVirtualSpans.delete(node);
        if (prevSpan.fn) this.invokeRef(prevSpan.fn, null);
      }
      if (fromVirtualSpan || rawRef !== rec.activeRefRaw) {
        if (!fromVirtualSpan && rec.activeRef) this.invokeRef(rec.activeRef, null);
        rec.activeRefRaw = rawRef;
        const nextRef = toRefCallback(rawRef);
        rec.activeRef = nextRef;
        if (nextRef) this.invokeRef(nextRef, this.handleFor(rec));
      }
    }

    // Text nodes flatten nested spans & inline text into `CMD_SET_TEXT_FRAGMENTS` (zero child Yoga nodes!).
    // Own style updates (e.g. live Light -> Dark `style.color` change) or `{#if}`/`{#each}` child changes (`childrenDirty`)
    // MUST re-emit `CMD_SET_TEXT_FRAGMENTS` so added/removed nested spans never leave stale fragments on screen!
    if (rec.kind === Kind.Text) {
      if (rec.textDirty || rec.childrenDirty || propsWereDirty || inheritedChanged || !rec.committedOnCore) {
        this.emitTextFragments(rec, node, attrs, style, nextInherited, surf.config.density, newlyCommittedSpans);
        rec.textDirty = false;
        rec.childrenDirty = false;
      }
      return rec;
    }

    // Foreign slots delegate subtree ownership to the air-gapped `ForeignSlotAdapter`.
    if (rec.kind === Kind.Foreign) {
      const viewName =
        typeof attrs.component === "string" && attrs.component.length > 0
          ? attrs.component
          : typeof attrs.foreignViewName === "string"
            ? attrs.foreignViewName
            : typeof attrs.viewName === "string"
              ? attrs.viewName
              : node.name;
      rec.foreignViewName = viewName;
      if (this.ctx.foreignAdapter) {
        // Flow inherited HTML text color into `<native-foreign nativeHtml>` (e.g. `<svg>` `currentColor`).
        const foreignAttrs =
          ownProps.nativeHtml === true && attrs.color === undefined
            ? { ...attrs, color: nextInherited.color }
            : attrs;
        if (!rec.foreignMounted) {
          this.ctx.foreignAdapter.mountSlot(rec.tag, viewName, foreignAttrs, surf.surfaceId, node);
          rec.foreignMounted = true;
        } else {
          this.ctx.foreignAdapter.updateSlot(rec.tag, viewName, foreignAttrs, node);
        }
      }
      rec.childrenDirty = false;
      return rec;
    }

    // Leaf native kinds do not own native children.
    if (rec.kind === Kind.Input || rec.kind === Kind.Switch || rec.kind === Kind.Progress || rec.kind === Kind.Image) {
      return rec;
    }

    // Container reconciliation: flatten transparent wrappers (`native-slot`, `fragment`, `comment`)
    // AND wrap contiguous bare text nodes into implicit `Kind.Text` runs (`buildRun` invariant!).
    const oldChildren = rec.prevChildRecords;
    const nextChildRecords: NodeRecord[] = [];
    const childTags = this.reconcileContainerChildren(
      surf,
      rec,
      node,
      nextInherited,
      baseInherited,
      newlyCreated,
      newlyCommittedSpans,
      pendingRemoval,
      nextChildRecords,
      childGrid,
      isHtmlBlock,
      allowBareText,
    );
    if (rec.implicitRunTags.length > 0 && !nextInherited.hasExplicitColor) {
      rec.usesDefaultInk = true;
    }
    if (oldChildren.length > 0) {
      const nextSet = new Set(nextChildRecords);
      for (let i = 0; i < oldChildren.length; i++) {
        const oldRec = oldChildren[i]!;
        if (!nextSet.has(oldRec)) pendingRemoval.push(oldRec);
      }
    }
    rec.prevChildRecords = nextChildRecords;

    if (rec.kind === Kind.Scroll) {
      // Android `ScrollView` / `HorizontalScrollView` can host strictly ONE direct child (`RCTScrollContentView`).
      let sc = rec.scrollContent;
      const scCreated = sc === null;
      if (!sc) {
        const h = this.ctx.allocator.allocate(surf.surfaceId, Kind.View);
        sc = { slot: h.slot, gen: h.gen, tag: h.tag, committed: false, prevStyle: null, prevChildTags: [] };
        rec.scrollContent = sc;
        this.putSlotRecord(sc.tag, rec, true);
        newlyCreated.push(rec);
        this.writer.createNode(surf.surfaceId, sc.tag, sc.gen, Kind.View);
      }
      const contentStyle = flattenStyle([
        attrs.horizontal === true ? { flexDirection: "row" } : null,
        attrs.contentContainerStyle,
      ]);
      if (scCreated || !sc.committed || !sameStyleShallow(sc.prevStyle, contentStyle)) {
        encodeStyleDiff(this.writer, sc.tag, sc.prevStyle, contentStyle, null, null);
        sc.prevStyle = contentStyle;
      }
      if (scCreated || rec.childrenDirty || !sc.committed || !sameIntArray(sc.prevChildTags, childTags)) {
        this.writer.setChildren(sc.tag, childTags);
        sc.prevChildTags = childTags;
      }
      if (scCreated || !rec.committedOnCore || rec.prevChildTags.length !== 1 || rec.prevChildTags[0] !== sc.tag) {
        this.writer.setChildren(rec.tag, [sc.tag]);
        rec.prevChildTags = [sc.tag];
      }
      rec.childrenDirty = false;
      return rec;
    }
    if (rec.childrenDirty || !rec.committedOnCore || !sameIntArray(rec.prevChildTags, childTags)) {
      this.writer.setChildren(rec.tag, childTags);
      rec.prevChildTags = childTags;
      rec.childrenDirty = false;
    }
    return rec;
  }

  /** Classifies a child inside a container: `0` normal block/element, `1` inline run item, `2` hidden inline (`display: none`). */
  private classifyInlineItem(node: NativeNode, isHtmlBlock: boolean, density: number): 0 | 1 | 2 {
    if (node.kind === "text") return 1;
    if (!isHtmlBlock || node.kind !== "element" || node.name !== "native-text") return 0;
    if (this.hasNonTextElementChild(node)) return 0;
    const own = node.peekProps();
    if (own.nativeHtml !== "inline") return 0;
    const attrs = resolveNodeAttrs(own, density);
    const st = flattenStyle([attrs.style, node.dom?.inline]);
    if (isHidden(st)) return 2;
    return isInlineLevel(st) ? 1 : 0;
  }

  private reconcileContainerChildren(
    surf: SurfaceRecord,
    parentRec: NodeRecord,
    containerNode: NativeNode,
    inherited: TextInheritedStyle,
    baseInherited: TextInheritedStyle,
    newlyCreated: NodeRecord[],
    newlyCommittedSpans: NativeNode[],
    pendingRemoval: NodeRecord[],
    outChildRecords: NodeRecord[],
    parentGrid?: GridContext,
    isHtmlBlock = false,
    allowBareText = true,
  ): number[] {
    const flatItems: NativeNode[] = [];
    this.flattenChildren(containerNode, flatItems);

    const prevRunSpans = parentRec.inlineSpanNodes;
    parentRec.inlineSpanTags = null;
    parentRec.inlineSpanNodes = null;

    const density = surf.config.density;
    const outTags: number[] = [];
    const pushReconciled = (el: NativeNode): void => {
      const childRec = this.reconcileElement(
        surf,
        el,
        inherited,
        baseInherited,
        newlyCreated,
        newlyCommittedSpans,
        pendingRemoval,
        parentGrid,
      );
      if (childRec) {
        outChildRecords.push(childRec);
        outTags.push(childRec.tag);
      }
    };
    let runCursor = 0;
    let i = 0;
    while (i < flatItems.length) {
      const child = flatItems[i]!;
      if (child.kind === "text" && !allowBareText) {
        if (
          !this.droppedTextWarned &&
          typeof __DEV__ !== "undefined" &&
          __DEV__ &&
          child.textValue.trim().length > 0
        ) {
          this.droppedTextWarned = true;
          const sample = child.textValue.length > 40 ? `${child.textValue.slice(0, 40)}...` : child.textValue;
          console.warn(
            `[Expo Svelte] text that is not inside a Text is not drawn: ${JSON.stringify(sample)}. Put it in a Text (an HTML element does it for you: a div, a p, a button).`,
          );
        }
        i++;
        continue;
      }
      let itemKind = this.classifyInlineItem(child, isHtmlBlock, density);
      if (itemKind !== 0) {
        // Gather contiguous bare text and inline `<native-text>` items into one implicit `Kind.Text` run (`buildRun`).
        // Hidden inline elements (`display: none`) do not split the surrounding line: they mount beside the run.
        const runItems: NativeNode[] = [];
        const hiddenInline: NativeNode[] = [];
        while (true) {
          const cur = flatItems[i]!;
          if (itemKind === 2) hiddenInline.push(cur);
          else runItems.push(cur);
          i++;
          if (i >= flatItems.length) break;
          const next = flatItems[i]!;
          if (next.kind === "text" && !allowBareText) break;
          itemKind = this.classifyInlineItem(next, isHtmlBlock, density);
          if (itemKind === 0) break;
        }
        let from = 0;
        let to = runItems.length;
        while (from < to && runItems[from]!.kind === "text" && runItems[from]!.textValue.trim().length === 0) from++;
        while (to > from && runItems[to - 1]!.kind === "text" && runItems[to - 1]!.textValue.trim().length === 0) to--;

        if (from < to) {
          if (to - from === 1 && runItems[from]!.kind === "element") {
            pushReconciled(runItems[from]!);
          } else {
            let run = parentRec.implicitRunTags[runCursor];
            if (!run) {
              const h = this.ctx.allocator.allocate(surf.surfaceId, Kind.Text);
              run = { slot: h.slot, gen: h.gen, tag: h.tag, committed: false };
              parentRec.implicitRunTags.push(run);
              this.putSlotRecord(run.tag, parentRec, true);
              newlyCreated.push(parentRec);
              this.writer.createNode(surf.surfaceId, run.tag, run.gen, Kind.Text);
            }
            runCursor++;

            const fragments: EncodedTextFragment[] = [];
            for (let k = from; k < to; k++) {
              const item = runItems[k]!;
              if (item.kind === "text") {
                let txt = item.textValue;
                if (k === from) txt = txt.trimStart();
                if (k === to - 1) txt = txt.trimEnd();
                if (txt.length === 0) continue;
                fragments.push(makeTextFragment(txt, inherited, run.tag));
              } else {
                this.collectInlineSpan(item, parentRec, inherited, density, newlyCommittedSpans, fragments);
              }
            }
            if (fragments.length > 0) {
              const fullText = fragments.length === 1 ? fragments[0]!.text : fragments.map((f) => f.text).join("");
              const prefix = resolveTextBidiPrefix(EMPTY_ATTRS, EMPTY_STYLE, inherited, fullText);
              if (prefix) {
                const first = fragments[0]!;
                fragments[0] = { ...first, text: `${prefix}${first.text}` };
              }
              const maxLines = parentRec.clampLines ?? 0;
              const ellipsize = maxLines > 0 ? (ELLIPSIZE_CODE[parentRec.clampMode ?? "tail"] ?? 0) : 0;

              this.writer.setTextFragments(run.tag, {
                alignment: inherited.textAlign,
                maxLines,
                ellipsize,
                breakStrategy: 1,
                includeFontPadding: true,
                hyphenation: 0,
                adjustsFontSizeToFit: false,
                minimumFontSizePx: Number.NaN,
                textAlignVertical: 0,
                baseWritingDirection: -1,
                fragments,
              });
              outTags.push(run.tag);
            }
          }
        }
        for (let hIdx = 0; hIdx < hiddenInline.length; hIdx++) {
          pushReconciled(hiddenInline[hIdx]!);
        }
      } else {
        i++;
        pushReconciled(child);
      }
    }

    this.releaseRemovedSpans(parentRec, prevRunSpans, parentRec.inlineSpanNodes);

    // Delete any excess implicit text runs that are no longer needed.
    while (parentRec.implicitRunTags.length > runCursor) {
      const extra = parentRec.implicitRunTags.pop()!;
      this.clearSlotRecord(extra.tag);
      this.writer.deleteNode(extra.tag, extra.gen);
      this.ctx.allocator.release(extra.slot, !extra.committed);
    }

    return outTags;
  }

  private flattenChildren(parent: NativeNode, out: NativeNode[]): void {
    for (let ch = parent.firstChild; ch; ch = ch.nextSibling) {
      if (isTransparentNode(ch)) {
        this.flattenChildren(ch, out);
      } else {
        out.push(ch);
      }
    }
  }

  private deriveTextStyle(base: TextInheritedStyle, style: StyleObject, attrs: Readonly<Record<string, unknown>>): TextInheritedStyle {
    const extras = deriveTextExtras(base.extras, style);
    // Zero-allocation fast path for plain layout containers (`<native-view>`) that carry no inheritable text props.
    if (
      style.color === undefined &&
      style.fontSize === undefined &&
      style.fontScale === undefined &&
      style.fontRelative === undefined &&
      style.fontWeight === undefined &&
      style.fontStyle === undefined &&
      style.fontFamily === undefined &&
      style.letterSpacing === undefined &&
      style.lineHeight === undefined &&
      style.textAlign === undefined &&
      style.textTransform === undefined &&
      style.textDecorationLine === undefined &&
      style.writingDirection === undefined &&
      attrs.allowFontScaling === undefined &&
      attrs.maxFontSizeMultiplier === undefined &&
      attrs.dir === undefined &&
      extras === base.extras
    ) {
      return base;
    }
    const hasColor = typeof style.color === "string" || typeof style.color === "number";
    const color = hasColor ? parseColorArgb(style.color as string | number) : base.color;
    let fontSizeDp = base.fontSizeDp;
    if (typeof style.fontScale === "number" && style.fontScale > 0) {
      fontSizeDp = Math.round(fontSizeDp * style.fontScale * 100) / 100;
    }
    if (typeof style.fontSize === "number" && style.fontSize > 0) {
      fontSizeDp = style.fontSize;
    }
    const fontWeight = style.fontWeight !== undefined ? parseFontWeight(style.fontWeight) : base.fontWeight;
    const italic = style.fontStyle !== undefined ? style.fontStyle === "italic" : base.italic;
    const fontFamily = typeof style.fontFamily === "string" ? style.fontFamily : base.fontFamily;
    const fontRel = style.fontRelative && typeof style.fontRelative === "object" ? (style.fontRelative as Record<string, unknown>) : null;
    let lineHeightFactor = base.lineHeightFactor;
    let letterSpacingEm = base.letterSpacingEm;
    if (fontRel) {
      if (typeof fontRel.lineHeight === "number") lineHeightFactor = fontRel.lineHeight;
      if (typeof fontRel.letterSpacing === "number") letterSpacingEm = fontRel.letterSpacing;
    }
    let lineHeightDp = base.lineHeightDp;
    if (style.lineHeight === null) {
      // CSS `line-height: normal` resets inherited line-height to the font's natural metrics.
      lineHeightDp = Number.NaN;
      lineHeightFactor = undefined;
    } else if (typeof style.lineHeight === "number") {
      lineHeightDp = style.lineHeight;
      lineHeightFactor = undefined;
    } else if (lineHeightFactor !== undefined) {
      lineHeightDp = Math.round(fontSizeDp * lineHeightFactor * 100) / 100;
    }
    let letterSpacingDp = base.letterSpacingDp;
    if (typeof style.letterSpacing === "number") {
      letterSpacingDp = style.letterSpacing;
      letterSpacingEm = undefined;
    } else if (letterSpacingEm !== undefined) {
      letterSpacingDp = Math.round(fontSizeDp * letterSpacingEm * 100) / 100;
    }
    const allowFontScaling = typeof attrs.allowFontScaling === "boolean" ? attrs.allowFontScaling : base.allowFontScaling;
    const maxFontSizeMultiplier =
      typeof attrs.maxFontSizeMultiplier === "number" ? attrs.maxFontSizeMultiplier : base.maxFontSizeMultiplier;
    const textAlign = typeof style.textAlign === "string" ? (TEXT_ALIGN_CODE[style.textAlign] ?? 0) : base.textAlign;
    const textTransform =
      typeof style.textTransform === "string" && Object.hasOwn(TEXT_TRANSFORM_CODE, style.textTransform)
        ? TEXT_TRANSFORM_CODE[style.textTransform]!
        : base.textTransform;
    let textFlags = base.textFlags;
    if (typeof style.textDecorationLine === "string") {
      if (style.textDecorationLine === "none") {
        textFlags = 0;
      } else {
        if (style.textDecorationLine.includes("underline")) textFlags |= 1;
        if (style.textDecorationLine.includes("line-through")) textFlags |= 2;
      }
    }
    const styleWD: HtmlDir | undefined =
      style.writingDirection === "ltr" || style.writingDirection === "rtl" ? style.writingDirection : undefined;
    const dir = normalizeHtmlDir(attrs.dir) ?? styleWD ?? base.dir;
    return {
      color,
      hasExplicitColor: hasColor || base.hasExplicitColor,
      fontSizeDp,
      fontWeight,
      italic,
      fontFamily,
      letterSpacingDp,
      lineHeightDp,
      lineHeightFactor,
      letterSpacingEm,
      allowFontScaling,
      maxFontSizeMultiplier,
      textAlign,
      textTransform,
      textFlags,
      extras,
      dir,
    };
  }

  private emitTextFragments(
    rec: NodeRecord,
    node: NativeNode,
    attrs: Readonly<Record<string, unknown>>,
    style: StyleObject,
    inherited: TextInheritedStyle,
    density: number,
    newlyCommittedSpans: NativeNode[],
  ): void {
    // Zero-allocation path for single direct non-empty text children.
    const prevSpanNodes = rec.inlineSpanNodes;
    rec.inlineSpanTags = null;
    rec.inlineSpanNodes = null;
    const first = node.firstChild;
    if (first && first.kind === "text" && first.nextSibling === null && inherited.extras === undefined) {
      this.releaseRemovedSpans(rec, prevSpanNodes, null);
      const rawText = first.textValue;
      if (rawText.length > 0) {
        const aboveClamp = this.inheritedClampAbove(node);
        const maxLines = resolveParagraphMaxLines(attrs, rec, aboveClamp);
        const ellipsize = resolveParagraphEllipsize(attrs, rec, aboveClamp, maxLines);
        const prefix = resolveTextBidiPrefix(attrs, style, inherited, rawText);
        const textOut = prefix ? `${prefix}${rawText}` : rawText;
        const fam = inherited.fontFamily ? resolveFontFamilyForText(inherited.fontFamily, textOut) : undefined;
        this.writer.setTextSingleFragment(
          rec.tag,
          inherited.textAlign,
          maxLines,
          ellipsize,
          style.includeFontPadding !== false,
          attrs.adjustsFontSizeToFit === true,
          typeof attrs.minimumFontScale === "number" ? attrs.minimumFontScale * inherited.fontSizeDp : Number.NaN,
          // Keep -1 (inherit Yoga layoutDirection) for Android `TextLayoutManager.isRTL` alignment parity;
          // `resolveTextBidiPrefix` above supplies the leading RLM/LRM mark for ICU UBiDi & FIRSTSTRONG_LTR.
          -1,
          textOut,
          inherited.fontSizeDp,
          inherited.color,
          inherited.fontWeight,
          inherited.italic,
          fam,
          inherited.letterSpacingDp,
          inherited.lineHeightDp,
          inherited.allowFontScaling,
          inherited.maxFontSizeMultiplier,
          inherited.textFlags,
          inherited.textTransform,
          rec.tag,
        );
        return;
      }
    }
    const spec = this.buildParagraphSpec(rec, node, attrs, style, inherited, density, newlyCommittedSpans);
    this.releaseRemovedSpans(rec, prevSpanNodes, rec.inlineSpanNodes);
    this.writer.setTextFragments(rec.tag, spec);
  }

  private buildParagraphSpec(
    rec: NodeRecord,
    node: NativeNode,
    attrs: Readonly<Record<string, unknown>>,
    style: StyleObject,
    inherited: TextInheritedStyle,
    density: number,
    newlyCommittedSpans: NativeNode[],
  ): EncodedParagraphSpec {
    const fragments: EncodedTextFragment[] = [];
    this.collectTextFragments(node, rec, rec.tag, inherited, false, density, newlyCommittedSpans, fragments);

    // Clamp inheritance walks past zero-view `native-slot` wrappers.
    const aboveClamp = this.inheritedClampAbove(node);
    const maxLines = resolveParagraphMaxLines(attrs, rec, aboveClamp);
    const ellipsize = resolveParagraphEllipsize(attrs, rec, aboveClamp, maxLines);

    // Resolve paragraph BiDi direction + Android prefix mark when needed (zero array alloc for 1-fragment text).
    if (fragments.length > 0) {
      const fullText = fragments.length === 1 ? fragments[0]!.text : fragments.map((f) => f.text).join("");
      const prefix = resolveTextBidiPrefix(attrs, style, inherited, fullText);
      if (prefix) {
        const first = fragments[0]!;
        fragments[0] = { ...first, text: `${prefix}${first.text}` };
      }
    }

    return {
      alignment: inherited.textAlign,
      maxLines,
      ellipsize,
      breakStrategy: 1,
      includeFontPadding: style.includeFontPadding !== false,
      hyphenation: 0,
      adjustsFontSizeToFit: attrs.adjustsFontSizeToFit === true,
      minimumFontSizePx: typeof attrs.minimumFontScale === "number" ? attrs.minimumFontScale * inherited.fontSizeDp : Number.NaN,
      textAlignVertical: 0,
      // Keep -1 (inherit Yoga layoutDirection) for Android `TextLayoutManager.isRTL` alignment parity;
      // `resolveTextBidiPrefix` above supplies the leading RLM/LRM mark for ICU UBiDi & FIRSTSTRONG_LTR.
      baseWritingDirection: -1,
      fragments,
    };
  }

  private collectInlineSpan(
    ch: NativeNode,
    owner: NodeRecord,
    inherited: TextInheritedStyle,
    density: number,
    newlyCommittedSpans: NativeNode[],
    out: EncodedTextFragment[],
  ): void {
    const attrs = resolveNodeAttrs(ch.peekProps(), density);
    const spanStyle = flattenStyle([attrs.style, ch.dom?.inline]);
    let spanInherited = this.deriveTextStyle(inherited, spanStyle, attrs);
    const hasBackground = typeof spanStyle.backgroundColor === "string" || typeof spanStyle.backgroundColor === "number";
    const hasOpacity = typeof spanStyle.opacity === "number";
    if (hasBackground || hasOpacity) {
      const above = spanInherited.extras;
      const backgroundColor = hasBackground ? parseColorArgb(spanStyle.backgroundColor as string | number) : above?.backgroundColor;
      const opacity = hasOpacity ? (above?.opacity ?? 1) * Math.min(1, Math.max(0, spanStyle.opacity as number)) : above?.opacity;
      spanInherited = { ...spanInherited, extras: { ...above, backgroundColor, opacity } };
    }
    const isLink = typeof attrs.href === "string" || typeof attrs.onPress === "function" || ch.listeners.has("press") || ch.listeners.has("Press");
    let spanTag = this.virtualSpanTagByNode.get(ch);
    const isNewSpan = spanTag === undefined;
    if (spanTag === undefined) {
      spanTag = this.nextVirtualSpanTag;
      this.nextVirtualSpanTag = this.nextVirtualSpanTag >= 0x7ffffffc ? 0x60000002 : this.nextVirtualSpanTag + 2;
      this.virtualSpanTagByNode.set(ch, spanTag);
    }
    if (isNewSpan || !this.committedVirtualSpans.has(ch)) {
      this.committedVirtualSpans.delete(ch);
      newlyCommittedSpans.push(ch);
    }
    this.virtualSpanNodeByTag.set(spanTag, ch);
    this.virtualSpanOwner.set(ch, owner);
    // Record lightweight metadata for lazy `readHostState()` instead of eagerly cloning props/style on every flush.
    const existingMeta = this.virtualSpanHostMeta.get(ch);
    if (existingMeta) {
      existingMeta.tag = spanTag;
      existingMeta.attrs = attrs;
      existingMeta.style = spanStyle;
      existingMeta.color = spanInherited.color;
      existingMeta.fontSizeDp = spanInherited.fontSizeDp;
      existingMeta.fontWeight = spanInherited.fontWeight;
    } else {
      this.virtualSpanHostMeta.set(ch, {
        tag: spanTag,
        attrs,
        style: spanStyle,
        color: spanInherited.color,
        fontSizeDp: spanInherited.fontSizeDp,
        fontWeight: spanInherited.fontWeight,
      });
    }
    if (!owner.inlineSpanTags) owner.inlineSpanTags = [spanTag];
    else owner.inlineSpanTags.push(spanTag);
    if (!owner.inlineSpanNodes) owner.inlineSpanNodes = [ch];
    else owner.inlineSpanNodes.push(ch);
    this.syncSpanRef(ch, attrs.ref ?? null);
    const startLen = out.length;
    this.collectTextFragments(ch, owner, spanTag, spanInherited, true, density, newlyCommittedSpans, out);
    if (isLink) {
      for (let k = startLen; k < out.length; k++) {
        out[k] = { ...out[k]!, isLink: true };
      }
    }
  }

  private collectTextFragments(
    node: NativeNode,
    owner: NodeRecord,
    paragraphTag: number,
    inherited: TextInheritedStyle,
    nestedSpan: boolean,
    density: number,
    newlyCommittedSpans: NativeNode[],
    out: EncodedTextFragment[],
  ): void {
    for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (ch.kind === "text") {
        if (ch.textValue.length === 0) continue;
        const txt = nestedSpan && inherited.dir ? wrapInlineBidi(ch.textValue, inherited.dir) : ch.textValue;
        out.push(makeTextFragment(txt, inherited, paragraphTag));
      } else if (isTransparentNode(ch)) {
        this.collectTextFragments(ch, owner, paragraphTag, inherited, nestedSpan, density, newlyCommittedSpans, out);
      } else if (ch.kind === "element" && ch.name === "native-text") {
        this.collectInlineSpan(ch, owner, inherited, density, newlyCommittedSpans, out);
      }
    }
  }

  private getOrCreateEarlyHandle(node: NativeNode): DirectHostHandle {
    const existing = this.earlyHandles.get(node);
    if (existing) return existing;
    const getRect = () => this.getBoundingClientRect(node);
    const getRelRect = (target: NativeNode) => this.getBoundingClientRect(target);
    const getLayoutFrameFor = (tag: number) => this.ctx.transport.getLayoutFrame?.(tag) ?? null;
    const isFocusedNow = () => this.nodeMap.get(node)?.focused ?? false;
    const deferOrRun = (fn: (tag: number, rec: NodeRecord | null) => void): void => {
      const rec = this.nodeMap.get(node);
      if (rec && rec.committedOnCore && !this.virtualSpanTagByNode.has(node)) {
        fn(rec.tag, rec);
        return;
      }
      const spanTag = this.virtualSpanTagByNode.get(node);
      if (spanTag !== undefined && this.committedVirtualSpans.has(node)) {
        fn(spanTag, null);
        return;
      }
      this.enqueuePendingRefOp(node, () => {
        const liveRec = this.nodeMap.get(node);
        if (liveRec && liveRec.committedOnCore) {
          fn(liveRec.tag, liveRec);
          return;
        }
        const liveSpan = this.virtualSpanTagByNode.get(node);
        if (liveSpan !== undefined && this.committedVirtualSpans.has(node)) {
          fn(liveSpan, null);
        }
      });
    };
    const getTag = () => {
      const spanTag = this.virtualSpanTagByNode.get(node);
      if (spanTag !== undefined) return spanTag;
      const rec = this.nodeMap.get(node);
      if (rec) return rec.kind === Kind.Foreign ? (this.ctx.foreignAdapter?.getForeignTag(rec.tag) ?? rec.tag) : rec.tag;
      return -1;
    };
    const onTagReady = (fn: (tag: number) => void): (() => void) => {
      const rec = this.nodeMap.get(node);
      const liveTag = getTag();
      if (rec && rec.committedOnCore && liveTag > 0) {
        fn(liveTag);
        return () => {};
      }
      let cancelled = false;
      this.enqueuePendingRefOp(node, () => {
        if (cancelled) return;
        const nextTag = getTag();
        if (nextTag > 0) fn(nextTag);
      });
      return () => {
        cancelled = true;
      };
    };
    const dispatch = (name: string, args: readonly unknown[]) => {
      deferOrRun((targetTag, rec) => {
        if (rec && rec.kind === Kind.Foreign) {
          this.ctx.foreignAdapter?.dispatchCommand?.(rec.tag, name, args);
          return;
        }
        const send = () => this.ctx.transport.dispatchCommand?.(targetTag, name, args);
        if (rec && (name === "adjustScrollOffset" || name === "scrollTo" || name === "scrollToEnd" || name === "scrollToIndex")) {
          this.commitAtomicWithTag(rec.tag, send);
          return;
        }
        if (rec) {
          const surf = this.surfaces.get(rec.surfaceId);
          if (surf && surf.dirty) this.flushSurface(surf.surfaceId);
        }
        send();
      });
    };
    const normalizeNativeProps = (raw: Record<string, unknown>): Record<string, unknown> => {
      let out: Record<string, unknown> | null = null;
      for (const k in raw) {
        if (!Object.hasOwn(raw, k)) continue;
        const v = raw[k];
        if (k === "boxShadow" && typeof v === "string") {
          out ??= { ...raw };
          out.boxShadow = parseBoxShadows(v);
        } else if (k === "transformOrigin" && typeof v === "string") {
          out ??= { ...raw };
          out.transformOrigin = normalizeTransformOriginForNative(v);
        } else if (k === "style" && v && typeof v === "object") {
          if (Array.isArray(v)) {
            let changed = false;
            const mapped = v.map((item) => {
              if (!item || typeof item !== "object") return item;
              const n = normalizeNativeProps(item as Record<string, unknown>);
              if (n !== item) changed = true;
              return n;
            });
            if (changed) {
              out ??= { ...raw };
              out.style = mapped;
            }
          } else {
            const n = normalizeNativeProps(v as Record<string, unknown>);
            if (n !== v) {
              out ??= { ...raw };
              out.style = n;
            }
          }
        }
      }
      return out ?? raw;
    };
    const setNative = (props: Record<string, unknown>) => {
      const normalized = normalizeNativeProps(props);
      deferOrRun((targetTag, rec) => {
        if (!rec || rec.kind !== Kind.Foreign) this.ctx.transport.setNativeProps?.(targetTag, normalized);
      });
    };
    const handle: DirectHostHandle = {
      get tag() {
        return getTag();
      },
      get _nativeTag() {
        return getTag();
      },
      get __nativeTag() {
        return getTag();
      },
      node,
      measure(cb) {
        deferOrRun((_tag, rec) => {
          const w = getRect();
          const f = (rec ? getLayoutFrameFor(rec.tag) : null) ?? w;
          cb(f.x, f.y, w.width, w.height, w.x, w.y);
        });
      },
      measureInWindow(cb) {
        deferOrRun(() => {
          const r = getRect();
          cb(r.x, r.y, r.width, r.height);
        });
      },
      measureLayout(relativeTo, onSuccess, onFail) {
        deferOrRun(() => {
          const relNode =
            relativeTo && typeof relativeTo === "object" && "node" in relativeTo
              ? (relativeTo as { node?: unknown }).node
              : relativeTo;
          if (!relNode || typeof relNode !== "object") {
            onFail?.();
            return;
          }
          const a = getRect();
          const b = getRelRect(relNode as NativeNode);
          onSuccess(a.x - b.x, a.y - b.y, a.width, a.height);
        });
      },
      getBoundingClientRect() {
        return getRect();
      },
      unstable_getBoundingClientRect() {
        return getRect();
      },
      dispatchCommand(name, args = []) {
        dispatch(name, args);
      },
      position() {
        const indices: number[] = [];
        let cur: NativeNode | null = node;
        while (cur && cur.parent) {
          let idx = 0;
          for (let s: NativeNode | null = cur.parent.firstChild; s && s !== cur; s = s.nextSibling) idx++;
          indices.push(idx);
          cur = cur.parent;
        }
        indices.reverse();
        return indices;
      },
      scrollTo(options, deprecatedY, deprecatedAnimated) {
        const spec = typeof options === "number" ? { x: options, y: deprecatedY, animated: deprecatedAnimated } : (options ?? {});
        dispatch("scrollTo", [spec.x ?? 0, spec.y ?? 0, spec.animated !== false]);
      },
      scrollToEnd(options) {
        dispatch("scrollToEnd", [options?.animated !== false]);
      },
      focus() {
        dispatch("focus", []);
      },
      blur() {
        dispatch("blur", []);
      },
      isFocused() {
        return isFocusedNow();
      },
      setSelection(start, end) {
        deferOrRun((_tag, rec) => {
          if (rec) dispatch("setTextAndSelection", [rec.inputEventCount, null, start, end]);
        });
      },
      setNativeProps(props) {
        setNative(props);
      },
      onTagReady(fn) {
        return onTagReady(fn);
      },
    };
    Object.setPrototypeOf(handle, HANDLE_PROTOTYPE);
    this.earlyHandles.set(node, handle);
    return handle;
  }

  private handleFor(rec: NodeRecord): DirectHostHandle {
    if (rec.handle) return rec.handle;
    const handle = this.getOrCreateEarlyHandle(rec.node);
    rec.handle = handle;
    return handle;
  }

  private notifyLayoutHandlers(surfaceId: number): void {
    const count = this.layoutNodes.size;
    if (count === 0) return;
    const getFrame = this.ctx.transport.getLayoutFrame;
    const dispatchOne = (rec: NodeRecord): void => {
      if (rec.surfaceId !== surfaceId) return;
      const rect = getFrame ? getFrame(rec.tag) : this.ctx.transport.getBoundingClientRect(rec.tag, false);
      if (!rect) return;
      const prev = rec.lastLayoutRect;
      if (prev && prev.x === rect.x && prev.y === rect.y && prev.width === rect.width && prev.height === rect.height) {
        return;
      }
      rec.lastLayoutRect = rect;
      this.maybeUpdateGridWidth(rec, rect.width);
      const node = rec.node;
      const eventObj = { nativeEvent: { layout: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }, target: node, currentTarget: node };
      const attrs = peekMergedHostProps(node.peekProps());
      this.invokeHandler(node, attrs.onLayout, "Layout", "layout", null, eventObj);
    };
    if (count === 1) {
      for (const rec of this.layoutNodes) dispatchOne(rec);
      return;
    }
    const list: NodeRecord[] = [];
    for (const rec of this.layoutNodes) {
      if (rec.surfaceId === surfaceId) list.push(rec);
    }
    for (let i = 0; i < list.length; i++) {
      dispatchOne(list[i]!);
    }
  }

  private notifyResizeObservers(): void {
    if (this.resizeNodes.size === 0) return;
    for (const rec of [...this.resizeNodes]) {
      const listeners = this.resizeListeners.get(rec.node);
      if (!listeners || listeners.size === 0) {
        this.resizeNodes.delete(rec);
        continue;
      }
      const rect = this.ctx.transport.getBoundingClientRect(rec.tag, false);
      if (!rect) continue;
      const prev = rec.lastRect;
      if (prev && prev.x === rect.x && prev.y === rect.y && prev.width === rect.width && prev.height === rect.height) {
        continue;
      }
      rec.lastRect = rect;
      for (const fn of [...listeners]) fn(rect);
    }
  }
}


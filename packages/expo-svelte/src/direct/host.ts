/**
 * Direct Svelte Engine Host: Svelte 5 -> C++20 DirectEngineCore -> Kotlin MountingManagerCore.
 *
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 * Implements native view kinds and the `ForeignSlotAdapter` hook with no global singletons.
 */

import { navLayoutStyle, normalizeNavSpec } from "../nav-spec.ts";
import { mergeHostProps, peekMergedHostProps } from "../native-props.ts";
import { resolveSourceObject, type Invalidation, type NativeNode } from "../renderer.ts";
import {
  detectFirstStrongDir,
  normalizeHtmlDir,
  paragraphBidiPrefix,
  wrapInlineBidi,
  type HtmlDir,
} from "../runtime/bidi.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import { resolveFontForText } from "../runtime/font-stack.ts";
import { CommandWriter, type EncodedParagraphSpec, type EncodedTextFragment } from "./command-wire.ts";
import type { DirectHostContext, DirectRect } from "./host-context.ts";
import { writeNavRecordCommand } from "./nav-binary.ts";
import {
  DirectStyleAtomPool,
  encodeStyleDiff,
  flattenStyle,
  type StyleObject,
} from "./style-atoms.ts";
import {
  CoreStatus,
  Kind,
  MAX_ATOMS_IN_POOL,
  StylePropId,
  ValueUnit,
  type KindValue,
} from "./wire-constants.ts";

export interface DirectHostHandle {
  readonly tag: number;
  readonly _nativeTag: number;
  readonly __nativeTag: number;
  readonly node: NativeNode;
  measure(cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
  measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void;
  measureLayout(
    relativeTo: unknown,
    onSuccess: (x: number, y: number, w: number, h: number) => void,
    onFail?: () => void,
  ): void;
  getBoundingClientRect(): DirectRect;
  unstable_getBoundingClientRect(): DirectRect;
  dispatchCommand(name: string, args?: readonly unknown[]): void;
  position(): number[];
  scrollTo(options?: { x?: number; y?: number; animated?: boolean } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
  scrollToEnd(options?: { animated?: boolean }): void;
  focus(): void;
  blur(): void;
  isFocused(): boolean;
  setSelection(start: number, end: number): void;
  setNativeProps(props: Record<string, unknown>): void;
  /** Runs `fn(tag)` immediately if committed on C++ Core, or right after the next surface commit. */
  onTagReady(fn: (tag: number) => void): () => void;
}

export type DirectResizeListener = (rect: DirectRect) => void;

export interface DirectSurfaceConfig {
  widthDp: number;
  heightDp: number;
  density: number;
  fontScale: number;
  rtl: boolean;
}

interface TextInheritedStyle {
  color: number;
  hasExplicitColor: boolean;
  fontSizeDp: number;
  fontWeight: number;
  italic: boolean;
  fontFamily: string | undefined;
  letterSpacingDp: number;
  lineHeightDp: number;
  lineHeightFactor: number | undefined;
  letterSpacingEm: number | undefined;
  allowFontScaling: boolean;
  maxFontSizeMultiplier: number;
  textTransform: number;
  textFlags: number;
  dir: HtmlDir | undefined;
}

interface NodeRecord {
  readonly node: NativeNode;
  readonly surfaceId: number;
  readonly kind: KindValue;
  readonly slot: number;
  readonly gen: number;
  readonly tag: number;
  committedOnCore: boolean;
  propsDirty: boolean;
  childrenDirty: boolean;
  textDirty: boolean;
  subtreeDirty: boolean;
  usesDefaultInk: boolean;
  hasLayoutHandler: boolean;
  atomId: number | null;
  prevStyle: StyleObject | null;
  prevViewFlags: number;
  prevAuxMask: number;
  prevChildTags: number[];
  prevChildRecords: NodeRecord[];
  lastBaseInherited: TextInheritedStyle | null;
  lastDerivedInherited: TextInheritedStyle | null;
  clampLines: number | undefined;
  clampMode: string | undefined;
  // Implicit text runs owned by this container when bare text children appear inside a view.
  implicitRunTags: Array<{ slot: number; gen: number; tag: number; committed: boolean }>;
  // Implicit single `Kind.View` content container owned by `Kind.Scroll` (`ScrollView` can host only 1 direct child on Android).
  scrollContent: {
    slot: number;
    gen: number;
    tag: number;
    committed: boolean;
    prevStyle: StyleObject | null;
    prevChildTags: number[];
  } | null;
  // Foreign view metadata (only set when `kind === Kind.Foreign`).
  foreignViewName: string | null;
  foreignMounted: boolean;
  // Input echo & focus tracking (`nativeInputEcho`, `isFocused`).
  inputEventCount: number;
  inputLastText: string | undefined;
  focused: boolean;
  // Last ref prop observed (`fn` or `{ current }`) so unchanged object refs do not churn on re-render.
  activeRefRaw: unknown;
  activeRef: ((handle: DirectHostHandle | null) => void) | null;
  handle: DirectHostHandle | null;
  // Last observed layout rects for `ResizeObserver` and `onLayout`.
  lastRect: DirectRect | null;
  lastLayoutRect: DirectRect | null;
}

interface SurfaceRecord {
  readonly surfaceId: number;
  readonly rootNode: NativeNode;
  config: DirectSurfaceConfig;
  dirty: boolean;
  createdOnCore: boolean;
  firstCommitSent: boolean;
  nodes: Set<NodeRecord>;
}

const NAV_TAG_NAMES = new Set([
  "native-stack",
  "native-screen",
  "native-header",
  "native-header-left",
  "native-header-center",
  "native-header-right",
  "native-header-search",
  "native-tabs",
  "native-tab",
  "native-tab-icon",
  "native-toolbar",
  "native-toolbar-item",
  "native-toolbar-center",
]);

const TRANSPARENT_TAGS = new Set(["native-slot", "native-anchor"]);

const KIND_BY_TAG: Readonly<Record<string, KindValue>> = {
  "native-view": Kind.View,
  "native-pressable": Kind.View,
  "native-safe-area": Kind.View,
  "native-keyboard": Kind.View,
  "native-text": Kind.Text,
  "native-scroll": Kind.Scroll,
  "native-input": Kind.Input,
  "native-switch": Kind.Switch,
  "native-spinner": Kind.Progress,
  "native-activity-indicator": Kind.Progress,
  "native-progress": Kind.Progress,
  "native-image": Kind.Image,
  "native-modal": Kind.Modal,
  "native-stack": Kind.Stack,
  "native-screen": Kind.Screen,
  "native-header": Kind.Header,
  "native-header-left": Kind.HeaderSlot,
  "native-header-center": Kind.HeaderSlot,
  "native-header-right": Kind.HeaderSlot,
  "native-header-search": Kind.HeaderSlot,
  "native-toolbar-center": Kind.HeaderSlot,
  "native-tabs": Kind.Tabs,
  "native-tab": Kind.Tab,
  "native-tab-icon": Kind.TabIcon,
  "native-toolbar": Kind.Toolbar,
  "native-toolbar-item": Kind.ToolbarItem,
  "native-foreign": Kind.Foreign,
  "native-expo-view": Kind.Foreign,
  "native-list": Kind.List,
  "native-swipe-row": Kind.SwipeRow,
  "native-blur": Kind.Blur,
};

const EMPTY_ATTRS: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_CLAMP: { clampLines?: number; clampMode?: string } = Object.freeze({});

// Wire enum codes matching `TextLayouts.kt`, `PropsEncoderViews.cpp`, and `EngineImage.kt` bit-for-bit.
const TEXT_ALIGN_CODE: Readonly<Record<string, number>> = { auto: 0, left: 0, center: 1, right: 2, justify: 3 };
const INPUT_TEXT_ALIGN_CODE: Readonly<Record<string, number>> = { auto: 0, center: 1, right: 2, justify: 3, left: 4 };
const ELLIPSIZE_CODE: Readonly<Record<string, number>> = { tail: 0, head: 1, middle: 2, clip: 3 };
const RESIZE_MODE_CODE: Readonly<Record<string, number>> = {
  cover: 0, contain: 1, stretch: 2, fill: 2, center: 3, "scale-down": 3, none: 3, repeat: 4,
};
const IMAGE_CACHE_POLICY_CODE: Readonly<Record<string, number>> = {
  "memory-disk": 0, memory: 1, disk: 2, none: 3,
};
const TEXT_TRANSFORM_CODE: Readonly<Record<string, number>> = { none: 0, uppercase: 1, lowercase: 2, capitalize: 3 };
const KEYBOARD_TYPE_CODE: Readonly<Record<string, number>> = {
  default: 0,
  numeric: 1,
  "number-pad": 2,
  "decimal-pad": 3,
  "email-address": 4,
  "phone-pad": 5,
  "visible-password": 6,
  url: 7,
};
const AUTO_CAPITALIZE_CODE: Readonly<Record<string, number>> = { none: 0, characters: 1, words: 2, sentences: 3 };
const RETURN_KEY_CODE: Readonly<Record<string, number>> = { done: 0, go: 1, next: 2, none: 3, previous: 4, search: 5, send: 6 };
const SUBMIT_BEHAVIOR_CODE: Readonly<Record<string, number>> = { submit: 1, blurAndSubmit: 2, newline: 3 };
const IMPORTANT_FOR_AUTOFILL_CODE: Readonly<Record<string, number>> = {
  auto: 0,
  no: 1,
  noExcludeDescendants: 2,
  yes: 3,
  yesExcludeDescendants: 4,
};
const TEXT_ALIGN_VERTICAL_CODE: Readonly<Record<string, number>> = { auto: 0, top: 1, center: 2, bottom: 3 };
const WRITING_DIR_CODE: Readonly<Record<string, number>> = { auto: 0, ltr: 1, rtl: 2 };
const SNAP_ALIGN_CODE: Readonly<Record<string, number>> = { start: 1, center: 2, end: 3 };
const KEYBOARD_DISMISS_CODE: Readonly<Record<string, number>> = { none: 0, "on-drag": 1, interactive: 2 };
const OVERSCROLL_CODE: Readonly<Record<string, number>> = { auto: 0, always: 1, never: 2 };
const LIVE_REGION_CODE: Readonly<Record<string, number>> = { none: 0, polite: 1, assertive: 2 };
const IMPORTANT_A11Y_CODE: Readonly<Record<string, number>> = { auto: 0, yes: 1, no: 2, "no-hide-descendants": 3 };
const ARIA_ROLES_MAP: Readonly<Record<string, number>> = Object.fromEntries(
  [
    "alert", "alertdialog", "application", "article", "banner", "button", "cell", "checkbox", "columnheader", "combobox", "complementary",
    "contentinfo", "definition", "dialog", "directory", "document", "feed", "figure", "form", "grid", "group", "heading", "img", "link",
    "list", "listitem", "log", "main", "marquee", "math", "menu", "menubar", "menuitem", "meter", "navigation", "none", "note", "option",
    "presentation", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "searchbox", "separator",
    "slider", "spinbutton", "status", "summary", "switch", "tab", "table", "tablist", "tabpanel", "term", "timer", "toolbar", "tooltip",
    "tree", "treegrid", "treeitem",
  ].map((name, idx) => [name, idx]),
);

function parseFontWeight(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw | 0;
  if (typeof raw === "string") {
    if (raw === "bold") return 700;
    if (raw === "normal") return 400;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) return n;
  }
  // 0 = "not set" (matches PropsEncoder.cpp & Props.kt:59 `frag.styled`).
  return 0;
}

/** Resolves CSS multi-font fallback stack (`"Inter, ReadexPro, sans-serif"`) for a fragment's text script. */
export function resolveFontFamilyForText(fontFamily: string | undefined, text: string): string | undefined {
  if (!fontFamily) return undefined;
  const trimmed = fontFamily.trim();
  if (trimmed.length === 0) return undefined;
  return resolveFontForText(trimmed, text);
}

function isTransparentNode(node: NativeNode): boolean {
  return node.kind === "comment" || node.kind === "fragment" || (node.kind === "element" && TRANSPARENT_TAGS.has(node.name));
}

function resolveKindForElement(node: NativeNode): KindValue {
  if (Object.hasOwn(KIND_BY_TAG, node.name)) return KIND_BY_TAG[node.name]!;
  // Any non-`native-*` custom foreign element defaults to Foreign if foreignViewName present, else View.
  if (typeof node.getProp("foreignViewName") === "string" || typeof node.getProp("viewName") === "string") {
    return Kind.Foreign;
  }
  return Kind.View;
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
  private readonly pendingRefOps = new Map<NativeNode, Array<() => void>>();
  private readonly recordByTag = new Map<number, NodeRecord>();
  private readonly implicitParentByTag = new Map<number, NodeRecord>();
  private readonly resizeListeners = new WeakMap<NativeNode, Set<DirectResizeListener>>();
  private readonly resizeNodes = new Set<NodeRecord>();
  private readonly layoutNodes = new Set<NodeRecord>();
  private readonly seenStyleRefs = new WeakSet<StyleObject>();
  private readonly autoAtomByStyleRef = new WeakMap<StyleObject, number>();
  private clampNodeCount = 0;

  private txSeq = 1;
  private flushScheduled = false;
  private colorScheme: "light" | "dark" = "light";
  private atomPoolUploaded = false;
  private atomPoolDirty = false;

  constructor(ctx: DirectHostContext) {
    this.ctx = ctx;
  }

  /** Uploads baked Tier-1 CSS atoms once to `DirectEngineCore::atomPool()`. */
  syncAtomPool(): void {
    if (this.ctx.transport.loadStyleAtomPool) {
      const st = this.ctx.transport.loadStyleAtomPool(this.atomPool.toUploadPayload());
      if (st !== CoreStatus.Ok) {
        throw new Error(`DirectHost.syncAtomPool failed with CoreStatus=${st}`);
      }
      this.atomPoolUploaded = true;
      this.atomPoolDirty = false;
    }
  }

  /** Updates runtime RTL direction across all active surfaces (triggered by `setDirection` / Arabic toggle). */
  setDirection(rtl: boolean): void {
    for (const surf of this.surfaces.values()) {
      if (surf.config.rtl === rtl) continue;
      this.setSurfaceConfig(surf.surfaceId, { rtl });
      for (const rec of surf.nodes) {
        rec.propsDirty = true;
        if (rec.kind === Kind.Text) rec.textDirty = true;
        this.markAncestorsSubtreeDirty(rec.node);
      }
      surf.dirty = true;
    }
    this.scheduleFlush();
  }

  /** Reactive dark-mode ink refresh (`F_INK_RUNS`): marks all default-ink nodes dirty across all surfaces. */
  setColorScheme(scheme: "light" | "dark"): void {
    if (this.colorScheme === scheme) return;
    this.colorScheme = scheme;
    for (const surf of this.surfaces.values()) {
      for (const rec of surf.nodes) {
        if (rec.usesDefaultInk) {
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
    surf.config = { ...surf.config, ...patch };
    surf.dirty = true;
    this.writer.reset();
    this.writer.setSurfaceConfig(
      surfaceId,
      surf.config.widthDp,
      surf.config.heightDp,
      surf.config.density,
      surf.config.fontScale,
      surf.config.rtl,
    );
    const res = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (res.status !== CoreStatus.Ok) {
      throw new Error(`DirectHost.setSurfaceConfig(${surfaceId}) failed: CoreStatus=${res.status}`);
    }
    this.scheduleFlush();
  }

  /** Tears down a surface: unmounts foreign slots, nulls refs, releases slots, and destroys native surface. */
  stopSurface(surfaceId: number): void {
    const surf = this.surfaces.get(surfaceId);
    if (!surf) return;

    for (const rec of surf.nodes) {
      if (rec.activeRef) {
        const fn = rec.activeRef;
        rec.activeRef = null;
        rec.activeRefRaw = null;
        fn(null);
      }
      if (rec.foreignMounted) {
        this.ctx.foreignAdapter?.unmountSlot(rec.tag);
        rec.foreignMounted = false;
      }
      this.ctx.hooks?.onNodeUnmounted?.(rec.node, rec.tag);
      for (const run of rec.implicitRunTags) {
        this.implicitParentByTag.delete(run.tag);
        this.ctx.allocator.release(run.slot, !run.committed);
      }
      rec.implicitRunTags.length = 0;
      if (rec.scrollContent) {
        this.implicitParentByTag.delete(rec.scrollContent.tag);
        this.ctx.allocator.release(rec.scrollContent.slot, !rec.scrollContent.committed);
        rec.scrollContent = null;
      }
      if (rec.clampLines !== undefined || rec.clampMode !== undefined) {
        if (this.clampNodeCount > 0) this.clampNodeCount--;
      }
      this.pendingRefOps.delete(rec.node);
      this.earlyRefRaw.delete(rec.node);
      this.earlyRefFn.delete(rec.node);
      this.layoutNodes.delete(rec);
      this.resizeNodes.delete(rec);
      this.recordByTag.delete(rec.tag);
      this.nodeMap.delete(rec.node);
      this.ctx.allocator.release(rec.slot, !rec.committedOnCore);
    }
    surf.nodes.clear();
    this.surfaces.delete(surfaceId);
    this.surfaceByRoot.delete(surf.rootNode);
    this.singleSurface = this.surfaces.size === 1 ? (this.surfaces.values().next().value ?? null) : null;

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
      if (reason === "props" || reason === "animation") rec.propsDirty = true;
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

  /** Handles node unlink (`setUnlinkSink`). */
  onUnlink(node: NativeNode): void {
    const anc = this.nearestNativeRecord(node.parent);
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

  /** Causal `ViewportHold` pass-through (zero microtask hop hacks). */
  holdMounts(): void {
    this.ctx.transport.holdMounts?.();
  }

  /**
   * Flushes any pending mutations on the surface owning `tag` BEFORE running `fn`, bracketing both
   * in `holdMounts()`/`releaseMounts()` when a flush occurs so `Transaction.Mount` and a following
   * scroll command or `ViewportHold` update execute atomically in ONE UI-thread Looper message.
   */
  commitAtomicWithTag(tag: number, fn: () => void): void {
    const rec = this.recordByTag.get(tag) ?? this.implicitParentByTag.get(tag);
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
    const rec = this.recordByTag.get(tag) ?? this.implicitParentByTag.get(tag);
    if (!rec) return false;
    const node = rec.node;
    const stripped = eventName.startsWith("on") && eventName.length > 2 ? eventName.slice(2) : eventName;
    const lower = stripped.charAt(0).toLowerCase() + stripped.slice(1);
    const onPropName = `on${stripped.charAt(0).toUpperCase()}${stripped.slice(1)}`;
    const isChange = lower === "change";
    if (lower === "focus") rec.focused = true;
    else if (lower === "blur") rec.focused = false;
    if (rec.kind === Kind.Input && isChange) {
      if (typeof payload.eventCount === "number") rec.inputEventCount = payload.eventCount | 0;
      if (typeof payload.text === "string") rec.inputLastText = payload.text;
    }
    const eventObj = { nativeEvent: payload, target: node, currentTarget: node };
    const attrs = mergeHostProps(node.peekProps());
    let handled = false;
    const directProp = attrs[eventName] ?? attrs[onPropName] ?? node.getProp(eventName) ?? node.getProp(onPropName);
    if (typeof directProp === "function") {
      (directProp as (e: unknown) => void)(eventObj);
      handled = true;
    } else if (node.listeners.has(lower)) {
      node.dispatcher(lower)(eventObj);
      handled = true;
    } else if (node.listeners.has(stripped)) {
      node.dispatcher(stripped)(eventObj);
      handled = true;
    }
    if (isChange) {
      const changeText = attrs.onChangeText ?? node.getProp("onChangeText");
      if (typeof changeText === "function" && typeof payload.text === "string") {
        (changeText as (t: string) => void)(payload.text);
        handled = true;
      }
      const valueChange = attrs.onValueChange ?? node.getProp("onValueChange");
      if (typeof valueChange === "function" && typeof payload.value === "boolean") {
        (valueChange as (v: boolean) => void)(payload.value);
        handled = true;
      }
    }
    return handled;
  }

  /** Synchronous JS-thread layout readback (flushes dirty mutations first, zero `onMainBlocking`). */
  getBoundingClientRect(node: NativeNode): DirectRect {
    const surf = this.findSurfaceForNode(node);
    if (surf && surf.dirty) this.flushSurface(surf.surfaceId);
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

  /** Returns the active Direct tag for `node`, or `null` if transparent/unmounted. */
  tagOf(node: NativeNode): number | null {
    return this.nodeMap.get(node)?.tag ?? null;
  }

  /** Resolves a live Direct tag (including implicit bare-text runs & scroll content wrappers) back to its Svelte `NativeNode`. */
  nodeForTag(tag: number): NativeNode | null {
    return (this.recordByTag.get(tag) ?? this.implicitParentByTag.get(tag))?.node ?? null;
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
    const attrs = peekMergedHostProps(node.peekProps());
    const rawRef = attrs.ref ?? null;
    const prevRaw = this.earlyRefRaw.get(node) ?? null;
    if (rawRef === prevRaw) return;
    const prevFn = this.earlyRefFn.get(node);
    if (prevFn) prevFn(null);
    this.earlyRefRaw.set(node, rawRef);
    const nextRef: ((h: DirectHostHandle | null) => void) | null =
      typeof rawRef === "function"
        ? (rawRef as (h: DirectHostHandle | null) => void)
        : rawRef !== null && typeof rawRef === "object" && "current" in rawRef
          ? (h: DirectHostHandle | null) => {
              (rawRef as { current: DirectHostHandle | null }).current = h;
            }
          : null;
    if (nextRef) {
      this.earlyRefFn.set(node, nextRef);
      nextRef(this.handleForNode(node));
    } else {
      this.earlyRefFn.delete(node);
    }
  }

  /** Updates a Modal's detached Yoga root size in dp and commits immediately in one single batch. */
  setModalSize(tag: number, widthDp: number, heightDp: number): void {
    const rec = this.recordByTag.get(tag);
    if (!rec || rec.kind !== Kind.Modal) return;
    const surf = this.surfaces.get(rec.surfaceId);
    if (!surf) return;
    this.writer.reset();
    this.writer.setModalSize(tag, widthDp, heightDp);
    const seq = this.txSeq++;
    this.writer.commit(surf.surfaceId, seq);
    const res = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (res.status === CoreStatus.Ok) {
      if (res.foreignFrames && this.ctx.foreignAdapter) {
        for (const f of res.foreignFrames) {
          this.ctx.foreignAdapter.resizeSlot(f.slotTag, {
            widthPx: f.widthPx,
            heightPx: f.heightPx,
            widthDp: f.widthDp,
            heightDp: f.heightDp,
          });
        }
        this.ctx.foreignAdapter.flushForeign?.(surf.surfaceId);
      }
      if (res.reclaimedSlots && res.reclaimedSlots.length > 0) {
        this.ctx.allocator.reclaimSlots(res.reclaimedSlots);
      }
      this.notifyLayoutHandlers(surf.surfaceId);
      this.notifyResizeObservers();
    }
  }

  /** Flushes all dirty surfaces synchronously. */
  flushAll(): void {
    this.flushScheduled = false;
    for (const surf of this.surfaces.values()) {
      if (surf.dirty) this.flushSurface(surf.surfaceId);
    }
  }

  /** Flushes a single surface's dirty `NativeNode` tree into `DirectEngineCore` as one atomic command batch (O(dirty)). */
  flushSurface(surfaceId: number): void {
    const surf = this.surfaces.get(surfaceId);
    if (!surf) return;
    surf.dirty = false;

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
    }

    const newlyCreated: NodeRecord[] = [];
    const pendingRemoval: NodeRecord[] = [];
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
      textTransform: 0,
      textFlags: 0,
      dir: undefined,
    };

    const rootRec = this.reconcileElement(surf, surf.rootNode, baseInherited, newlyCreated, pendingRemoval);
    if (!surf.createdOnCore) {
      if (rootRec) this.writer.setChildren(surfaceId, [rootRec.tag]);
      else this.writer.setChildren(surfaceId, []);
    }

    // Upload any newly auto-baked Tier-1 CSS atoms before submitting the command batch referencing them.
    if (this.atomPoolDirty && this.ctx.transport.loadStyleAtomPool) {
      this.syncAtomPool();
    }

    // Recursively tear down only subtrees that were actually unlinked (not moved to another live parent).
    for (let i = 0; i < pendingRemoval.length; i++) {
      const cand = pendingRemoval[i]!;
      if (this.nodeMap.get(cand.node) !== cand) continue;
      if (this.findSurfaceForNode(cand.node) === surf) continue;
      this.teardownSubtree(surf, cand);
    }

    const seq = this.txSeq++;
    this.writer.commit(surfaceId, seq);
    const res = this.ctx.transport.submitBatch(this.writer.snapshot());
    if (res.status !== CoreStatus.Ok) {
      const err = new Error(`DirectHost.flushSurface(${surfaceId}) commit failed: CoreStatus=${res.status}`);
      if (this.ctx.onError) this.ctx.onError(err);
      else throw err;
      return;
    }
    surf.createdOnCore = true;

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

    // Sync any foreign slot frames computed by Yoga into the optional `ForeignSlotAdapter`, then commit once.
    if (this.ctx.foreignAdapter) {
      if (res.foreignFrames) {
        for (const f of res.foreignFrames) {
          this.ctx.foreignAdapter.resizeSlot(f.slotTag, {
            widthPx: f.widthPx,
            heightPx: f.heightPx,
            widthDp: f.widthDp,
            heightDp: f.heightDp,
          });
        }
      }
      this.ctx.foreignAdapter.flushForeign?.(surfaceId);
    }

    // Reclaim any synchronously acked slots.
    if (res.reclaimedSlots && res.reclaimedSlots.length > 0) {
      this.ctx.allocator.reclaimSlots(res.reclaimedSlots);
    }

    // Drain queued `onMount` handle operations (e.g. `focus()`, `measure()`, `scrollTo()`) now that views exist on core.
    if (this.pendingRefOps.size > 0) {
      for (const [node, ops] of [...this.pendingRefOps]) {
        const rec = this.nodeMap.get(node);
        if (rec && rec.committedOnCore) {
          this.pendingRefOps.delete(node);
          for (let i = 0; i < ops.length; i++) ops[i]!();
        }
      }
    }

    // Run post-flush bridge hooks (Reanimated mapper attachment, RNGH commit/sweep, etc.).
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

  private teardownSubtree(surf: SurfaceRecord, rec: NodeRecord): void {
    for (let i = 0; i < rec.prevChildRecords.length; i++) {
      const ch = rec.prevChildRecords[i]!;
      if (this.nodeMap.get(ch.node) === ch && this.findSurfaceForNode(ch.node) !== surf) {
        this.teardownSubtree(surf, ch);
      }
    }
    rec.prevChildRecords = [];
    if (rec.activeRef) {
      const fn = rec.activeRef;
      rec.activeRef = null;
      rec.activeRefRaw = null;
      fn(null);
    }
    if (rec.foreignMounted) {
      this.ctx.foreignAdapter?.unmountSlot(rec.tag);
      rec.foreignMounted = false;
    }
    this.ctx.hooks?.onNodeUnmounted?.(rec.node, rec.tag);
    for (const run of rec.implicitRunTags) {
      this.implicitParentByTag.delete(run.tag);
      this.writer.deleteNode(run.tag, run.gen);
      this.ctx.allocator.release(run.slot, !run.committed);
    }
    rec.implicitRunTags.length = 0;
    if (rec.scrollContent) {
      this.implicitParentByTag.delete(rec.scrollContent.tag);
      this.writer.deleteNode(rec.scrollContent.tag, rec.scrollContent.gen);
      this.ctx.allocator.release(rec.scrollContent.slot, !rec.scrollContent.committed);
      rec.scrollContent = null;
    }
    if (rec.clampLines !== undefined || rec.clampMode !== undefined) {
      if (this.clampNodeCount > 0) this.clampNodeCount--;
      rec.clampLines = undefined;
      rec.clampMode = undefined;
    }
    this.writer.deleteNode(rec.tag, rec.gen);
    this.pendingRefOps.delete(rec.node);
    this.earlyRefRaw.delete(rec.node);
    this.earlyRefFn.delete(rec.node);
    this.layoutNodes.delete(rec);
    this.resizeNodes.delete(rec);
    this.recordByTag.delete(rec.tag);
    this.nodeMap.delete(rec.node);
    surf.nodes.delete(rec);
    this.ctx.allocator.release(rec.slot, !rec.committedOnCore);
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.ctx.scheduler.scheduleMicrotask(() => {
      if (this.flushScheduled) this.flushAll();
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

  /** Climbs past zero-view `native-slot` wrappers to inherit `clampLines` / `clampMode`. */
  private inheritedClampAbove(node: NativeNode): { clampLines?: number; clampMode?: string } {
    if (this.clampNodeCount === 0) return {};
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
    return {};
  }

  private reconcileElement(
    surf: SurfaceRecord,
    node: NativeNode,
    inherited: TextInheritedStyle,
    newlyCreated: NodeRecord[],
    pendingRemoval: NodeRecord[],
  ): NodeRecord | null {
    const isFragmentSurfaceRoot = node === surf.rootNode && node.kind === "fragment";
    if (node.kind !== "element" && !isFragmentSurfaceRoot) return null;
    let rec = this.nodeMap.get(node);
    const kind = isFragmentSurfaceRoot ? Kind.View : resolveKindForElement(node);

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
        prevAuxMask: 0,
        prevChildTags: [],
        prevChildRecords: [],
        lastBaseInherited: null,
        lastDerivedInherited: null,
        clampLines: undefined,
        clampMode: undefined,
        implicitRunTags: [],
        scrollContent: null,
        foreignViewName: null,
        foreignMounted: false,
        inputEventCount: 0,
        inputLastText: undefined,
        focused: false,
        activeRefRaw: null,
        activeRef: null,
        handle: null,
        lastRect: null,
        lastLayoutRect: null,
      };
      this.nodeMap.set(node, rec);
      this.recordByTag.set(rec.tag, rec);
      surf.nodes.add(rec);
      if (this.resizeListeners.has(node)) this.resizeNodes.add(rec);
      newlyCreated.push(rec);
      this.writer.createNode(surf.surfaceId, rec.tag, rec.gen, rec.kind);
    } else if (rec.committedOnCore && !rec.propsDirty && !rec.childrenDirty && !rec.textDirty && sameTextInherited(rec.lastBaseInherited, inherited)) {
      // Pass-through ancestor on the path to a dirty descendant: skip prop/style merging.
      rec.subtreeDirty = false;
      const childInh = rec.lastDerivedInherited ?? inherited;
      for (let i = 0; i < rec.prevChildRecords.length; i++) {
        const ch = rec.prevChildRecords[i]!;
        if (ch.propsDirty || ch.childrenDirty || ch.textDirty || ch.subtreeDirty || !ch.committedOnCore) {
          this.reconcileElement(surf, ch.node, childInh, newlyCreated, pendingRemoval);
        }
      }
      return rec;
    }

    const inheritedChanged = !sameTextInherited(rec.lastBaseInherited, inherited);
    rec.lastBaseInherited = inherited;
    rec.subtreeDirty = false;

    // Resolve merged attributes + optional bridge hooks (interactive state styles, Reanimated, RNGH).
    const ownProps = isFragmentSurfaceRoot ? EMPTY_ATTRS : node.peekProps();
    const rawAttrs = isFragmentSurfaceRoot
      ? EMPTY_ATTRS
      : typeof ownProps.nativeBase === "string"
        ? mergeHostProps({ ...ownProps, nativeBase: resolveNativeBaseStyle(ownProps.nativeBase, surf.config.density) })
        : peekMergedHostProps(ownProps);
    const attrs =
      !isFragmentSurfaceRoot && this.ctx.hooks?.prepareProps
        ? this.ctx.hooks.prepareProps(node, rec.tag, rec.kind, rawAttrs, !rec.committedOnCore)
        : rawAttrs;
    const navSpec = !isFragmentSurfaceRoot && NAV_TAG_NAMES.has(node.name) ? normalizeNavSpec(node.name, attrs) : null;
    const navBox = navSpec ? navLayoutStyle(node.name, attrs) : null;
    const topPointerEvents = typeof attrs.pointerEvents === "string" ? attrs.pointerEvents : undefined;
    const htmlContainerDir =
      (rec.kind === Kind.View || rec.kind === Kind.Scroll) && (attrs.dir === "ltr" || attrs.dir === "rtl")
        ? attrs.dir
        : undefined;
    let atomId = typeof attrs.styleAtomId === "number" ? attrs.styleAtomId : null;
    // Repeat-gated automatic Tier-1 CSS atom promotion: only bake style objects whose JS reference is
    // reused across >= 2 elements (hoisted Tailwind styles), not ephemeral inline object literals.
    if (
      atomId === null &&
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
      } else if (this.seenStyleRefs.has(staticObj)) {
        if (this.atomPool.size < MAX_ATOMS_IN_POOL) {
          const keyCount = Object.keys(staticObj).length;
          if (keyCount >= 2 && keyCount <= 32) {
            const baked = this.atomPool.bake(staticObj);
            this.autoAtomByStyleRef.set(staticObj, baked.atomId);
            this.atomPoolDirty = true;
            atomId = baked.atomId;
          }
        }
      } else {
        this.seenStyleRefs.add(staticObj);
      }
    }
    const atomStyle = atomId !== null ? this.atomPool.decodeAtom(atomId) : undefined;
    let style: StyleObject;
    if (isFragmentSurfaceRoot) {
      style = { flex: 1, width: "100%", height: "100%" };
    } else if (
      navBox === null &&
      atomStyle === undefined &&
      !node.dom?.inline &&
      topPointerEvents === undefined &&
      htmlContainerDir === undefined &&
      attrs.style !== null &&
      attrs.style !== undefined &&
      typeof attrs.style === "object" &&
      !Array.isArray(attrs.style) &&
      rec.kind !== Kind.Progress &&
      rec.kind !== Kind.Input &&
      rec.kind !== Kind.Scroll &&
      rec.kind !== Kind.List
    ) {
      // Zero-allocation fast path for plain single style objects (avoids 4-tuple array + shallow clone on every row!).
      style = attrs.style as StyleObject;
    } else {
      const domInline = node.dom?.inline ? parseDomInlineStyle(node.dom.inline) : null;
      const mutableStyle = flattenStyle([navBox, atomStyle, attrs.style, domInline]);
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

    const hadClamp = rec.clampLines !== undefined || rec.clampMode !== undefined;
    const styleLines = typeof style.numberOfLines === "number" && style.numberOfLines > 0 ? style.numberOfLines : undefined;
    const styleEllipsize = typeof style.ellipsizeMode === "string" ? style.ellipsizeMode : undefined;
    rec.clampLines = styleLines ?? (typeof attrs.numberOfLines === "number" && attrs.numberOfLines > 0 ? attrs.numberOfLines : undefined);
    rec.clampMode = styleEllipsize ?? (typeof attrs.ellipsizeMode === "string" ? attrs.ellipsizeMode : undefined);
    const hasClampNow = rec.clampLines !== undefined || rec.clampMode !== undefined;
    if (hasClampNow !== hadClamp) {
      this.clampNodeCount += hasClampNow ? 1 : -1;
    }

    // Track `onLayout` subscription in O(1) — Svelte 5 registers `<View onLayout={fn}>` under `"Layout"` (capital L)!
    const hasLayout =
      typeof attrs.onLayout === "function" || node.listeners.has("Layout") || node.listeners.has("layout");
    if (hasLayout !== rec.hasLayoutHandler) {
      rec.hasLayoutHandler = hasLayout;
      if (hasLayout) this.layoutNodes.add(rec);
      else this.layoutNodes.delete(rec);
    }

    // Compute inherited text style for children.
    const nextInherited = this.deriveTextStyle(inherited, style, attrs);
    rec.lastDerivedInherited = nextInherited;
    const isRasterIcon = rec.kind === Kind.Image && node.getProp("nativeRasterIcon") === true;
    rec.usesDefaultInk =
      !nextInherited.hasExplicitColor && (rec.kind === Kind.Text || rec.kind === Kind.Input || isRasterIcon);

    // Emit style & view-kind props when dirty or newly created.
    const propsWereDirty = rec.propsDirty;
    if (
      propsWereDirty ||
      !rec.committedOnCore ||
      (inheritedChanged && (rec.kind === Kind.Text || rec.kind === Kind.Input || isRasterIcon))
    ) {
      encodeStyleDiff(this.writer, rec.tag, rec.prevStyle, style, rec.atomId, atomId, this.atomPool, nextInherited.color);
      rec.atomId = atomId;
      rec.prevStyle = style;
      this.encodeCommonAndKindProps(rec, attrs, style, nextInherited, navSpec);
      rec.propsDirty = false;
    }

    // Handle ref callback or `{ current }` ref object (`earlyRef` invariant — reuse early handle without duplicate calls).
    const rawRef = attrs.ref ?? null;
    if (rec.activeRefRaw === null && rawRef !== null && this.earlyRefRaw.get(node) === rawRef) {
      rec.activeRefRaw = rawRef;
      rec.activeRef = this.earlyRefFn.get(node) ?? null;
      this.earlyRefRaw.delete(node);
      this.earlyRefFn.delete(node);
    } else if (rawRef !== rec.activeRefRaw) {
      if (rec.activeRef) rec.activeRef(null);
      rec.activeRefRaw = rawRef;
      const nextRef: ((h: DirectHostHandle | null) => void) | null =
        typeof rawRef === "function"
          ? (rawRef as (h: DirectHostHandle | null) => void)
          : rawRef !== null && typeof rawRef === "object" && "current" in rawRef
            ? (h: DirectHostHandle | null) => {
                (rawRef as { current: DirectHostHandle | null }).current = h;
              }
            : null;
      rec.activeRef = nextRef;
      if (nextRef) nextRef(this.handleFor(rec));
    }

    // Text nodes flatten nested spans & inline text into `CMD_SET_TEXT_FRAGMENTS` (zero child Yoga nodes!).
    // Own style updates (e.g. live Light -> Dark `style.color` change) set `propsDirty` without `textDirty` or `inheritedChanged`.
    if (rec.kind === Kind.Text) {
      if (rec.textDirty || propsWereDirty || inheritedChanged || !rec.committedOnCore) {
        this.emitTextFragments(rec, node, attrs, style, nextInherited);
        rec.textDirty = false;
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
          attrs.nativeHtml === true && attrs.color === undefined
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
      newlyCreated,
      pendingRemoval,
      nextChildRecords,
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
        this.implicitParentByTag.set(sc.tag, rec);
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

  private reconcileContainerChildren(
    surf: SurfaceRecord,
    parentRec: NodeRecord,
    containerNode: NativeNode,
    inherited: TextInheritedStyle,
    newlyCreated: NodeRecord[],
    pendingRemoval: NodeRecord[],
    outChildRecords: NodeRecord[],
  ): number[] {
    const flatItems: NativeNode[] = [];
    this.flattenChildren(containerNode, flatItems);

    const outTags: number[] = [];
    let runCursor = 0;
    let i = 0;
    while (i < flatItems.length) {
      const child = flatItems[i]!;
      if (child.kind === "text") {
        // Gather contiguous bare text nodes into one implicit `Kind.Text` run (`buildRun`).
        let combined = "";
        while (i < flatItems.length && flatItems[i]!.kind === "text") {
          combined += flatItems[i]!.textValue;
          i++;
        }
        const trimmed = combined.trim();
        if (trimmed.length === 0) continue;

        let run = parentRec.implicitRunTags[runCursor];
        if (!run) {
          const h = this.ctx.allocator.allocate(surf.surfaceId, Kind.Text);
          run = { slot: h.slot, gen: h.gen, tag: h.tag, committed: false };
          parentRec.implicitRunTags.push(run);
          this.implicitParentByTag.set(run.tag, parentRec);
          newlyCreated.push(parentRec);
          this.writer.createNode(surf.surfaceId, run.tag, run.gen, Kind.Text);
        }
        runCursor++;

        const clamp = { clampLines: parentRec.clampLines, clampMode: parentRec.clampMode };
        const dir: "ltr" | "rtl" | undefined =
          inherited.dir === "auto" ? (detectFirstStrongDir(trimmed) ?? "ltr") : inherited.dir;
        const prefix = dir !== undefined ? paragraphBidiPrefix(trimmed, dir) : undefined;
        const textOut = prefix ? `${prefix}${trimmed}` : trimmed;
        const maxLines = clamp.clampLines ?? 0;
        const ellipsize = maxLines > 0 ? (ELLIPSIZE_CODE[clamp.clampMode ?? "tail"] ?? 0) : 0;

        this.writer.setTextFragments(run.tag, {
          alignment: 0,
          maxLines,
          ellipsize,
          breakStrategy: 1,
          includeFontPadding: true,
          hyphenation: 0,
          adjustsFontSizeToFit: false,
          minimumFontSizePx: Number.NaN,
          textAlignVertical: 0,
          // Keep -1 (inherit Yoga layoutDirection) for Android `TextLayoutManager.isRTL` alignment parity;
          // `paragraphBidiPrefix` above supplies the leading RLM/LRM mark for ICU UBiDi & FIRSTSTRONG_LTR.
          baseWritingDirection: -1,
          fragments: [
            {
              text: textOut,
              fontSizeDp: inherited.fontSizeDp,
              color: inherited.color,
              fontWeight: inherited.fontWeight,
              italic: inherited.italic,
              fontFamily: resolveFontFamilyForText(inherited.fontFamily, textOut),
              letterSpacingDp: inherited.letterSpacingDp,
              lineHeightDp: inherited.lineHeightDp,
              allowFontScaling: inherited.allowFontScaling,
              maxFontSizeMultiplier: inherited.maxFontSizeMultiplier,
              flags: inherited.textFlags,
              transform: inherited.textTransform,
              targetTag: run.tag,
              isLink: false,
            },
          ],
        });
        outTags.push(run.tag);
      } else {
        i++;
        const childRec = this.reconcileElement(surf, child, inherited, newlyCreated, pendingRemoval);
        if (childRec) {
          outChildRecords.push(childRec);
          outTags.push(childRec.tag);
        }
      }
    }

    // Delete any excess implicit text runs that are no longer needed.
    while (parentRec.implicitRunTags.length > runCursor) {
      const extra = parentRec.implicitRunTags.pop()!;
      this.implicitParentByTag.delete(extra.tag);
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
      style.textTransform === undefined &&
      style.textDecorationLine === undefined &&
      style.writingDirection === undefined &&
      attrs.allowFontScaling === undefined &&
      attrs.maxFontSizeMultiplier === undefined &&
      attrs.dir === undefined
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
    const textTransform =
      typeof style.textTransform === "string" && Object.hasOwn(TEXT_TRANSFORM_CODE, style.textTransform)
        ? TEXT_TRANSFORM_CODE[style.textTransform]!
        : base.textTransform;
    let textFlags = base.textFlags;
    if (typeof style.textDecorationLine === "string") {
      textFlags = 0;
      if (style.textDecorationLine.includes("underline")) textFlags |= 1;
      if (style.textDecorationLine.includes("line-through")) textFlags |= 2;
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
      textTransform,
      textFlags,
      dir,
    };
  }

  private emitTextFragments(
    rec: NodeRecord,
    node: NativeNode,
    attrs: Readonly<Record<string, unknown>>,
    style: StyleObject,
    inherited: TextInheritedStyle,
  ): void {
    // Zero-allocation path for single direct non-empty text children.
    const first = node.firstChild;
    if (first && first.kind === "text" && first.nextSibling === null) {
      const rawText = first.textValue;
      if (rawText.length > 0) {
        const aboveClamp = this.clampNodeCount > 0 ? this.inheritedClampAbove(node) : EMPTY_CLAMP;
        const maxLines =
          typeof attrs.numberOfLines === "number" && attrs.numberOfLines > 0
            ? attrs.numberOfLines | 0
            : (rec.clampLines ?? aboveClamp.clampLines ?? 0);
        const ellipsizeRaw =
          typeof attrs.ellipsizeMode === "string"
            ? attrs.ellipsizeMode
            : (rec.clampMode ?? aboveClamp.clampMode ?? (maxLines > 0 ? "tail" : undefined));
        const ellipsize = ellipsizeRaw ? (ELLIPSIZE_CODE[ellipsizeRaw] ?? 0) : 0;
        const styleWD: HtmlDir | undefined =
          style.writingDirection === "ltr" || style.writingDirection === "rtl" ? style.writingDirection : undefined;
        const declaredDir = normalizeHtmlDir(attrs.dir) ?? styleWD ?? inherited.dir;
        const resolvedDir: "ltr" | "rtl" | undefined =
          declaredDir === "auto" ? (detectFirstStrongDir(rawText) ?? "ltr") : declaredDir;
        let textOut = rawText;
        if (resolvedDir !== undefined) {
          const prefix = paragraphBidiPrefix(rawText, resolvedDir);
          if (prefix) textOut = `${prefix}${rawText}`;
        }
        const align = typeof style.textAlign === "string" ? (TEXT_ALIGN_CODE[style.textAlign] ?? 0) : 0;
        const fam = inherited.fontFamily ? resolveFontFamilyForText(inherited.fontFamily, textOut) : undefined;
        this.writer.setTextSingleFragment(
          rec.tag,
          align,
          maxLines,
          ellipsize,
          style.includeFontPadding !== false,
          attrs.adjustsFontSizeToFit === true,
          typeof attrs.minimumFontScale === "number" ? attrs.minimumFontScale * inherited.fontSizeDp : Number.NaN,
          // Keep -1 (inherit Yoga layoutDirection) for Android `TextLayoutManager.isRTL` alignment parity;
          // `paragraphBidiPrefix` above supplies the leading RLM/LRM mark for ICU UBiDi & FIRSTSTRONG_LTR.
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
    const spec = this.buildParagraphSpec(rec, node, attrs, style, inherited);
    this.writer.setTextFragments(rec.tag, spec);
  }

  private buildParagraphSpec(
    rec: NodeRecord,
    node: NativeNode,
    attrs: Readonly<Record<string, unknown>>,
    style: StyleObject,
    inherited: TextInheritedStyle,
  ): EncodedParagraphSpec {
    const fragments: EncodedTextFragment[] = [];
    this.collectTextFragments(node, rec.tag, inherited, false, fragments);

    // Clamp inheritance walks past zero-view `native-slot` wrappers.
    const aboveClamp = this.inheritedClampAbove(node);
    const maxLines =
      typeof attrs.numberOfLines === "number" && attrs.numberOfLines > 0
        ? attrs.numberOfLines | 0
        : (rec.clampLines ?? aboveClamp.clampLines ?? 0);
    const ellipsizeRaw =
      typeof attrs.ellipsizeMode === "string"
        ? attrs.ellipsizeMode
        : (rec.clampMode ?? aboveClamp.clampMode ?? (maxLines > 0 ? "tail" : undefined));
    const ellipsize = ellipsizeRaw ? (ELLIPSIZE_CODE[ellipsizeRaw] ?? 0) : 0;

    // Resolve paragraph BiDi direction + Android prefix mark when needed (zero array alloc for 1-fragment text).
    const fullText =
      fragments.length === 0
        ? ""
        : fragments.length === 1
          ? fragments[0]!.text
          : fragments.map((f) => f.text).join("");
    const styleWD: HtmlDir | undefined =
      style.writingDirection === "ltr" || style.writingDirection === "rtl" ? style.writingDirection : undefined;
    const declaredDir = normalizeHtmlDir(attrs.dir) ?? styleWD ?? inherited.dir;
    const resolvedDir: "ltr" | "rtl" | undefined =
      declaredDir === "auto" ? (detectFirstStrongDir(fullText) ?? "ltr") : declaredDir;
    if (fragments.length > 0 && resolvedDir !== undefined) {
      const prefix = paragraphBidiPrefix(fullText, resolvedDir);
      if (prefix) {
        const first = fragments[0]!;
        fragments[0] = { ...first, text: `${prefix}${first.text}` };
      }
    }

    const align = typeof style.textAlign === "string" ? (TEXT_ALIGN_CODE[style.textAlign] ?? 0) : 0;
    return {
      alignment: align,
      maxLines,
      ellipsize,
      breakStrategy: 1,
      includeFontPadding: style.includeFontPadding !== false,
      hyphenation: 0,
      adjustsFontSizeToFit: attrs.adjustsFontSizeToFit === true,
      minimumFontSizePx: typeof attrs.minimumFontScale === "number" ? attrs.minimumFontScale * inherited.fontSizeDp : Number.NaN,
      textAlignVertical: 0,
      // Keep -1 (inherit Yoga layoutDirection) for Android `TextLayoutManager.isRTL` alignment parity;
      // `paragraphBidiPrefix` above supplies the leading RLM/LRM mark for ICU UBiDi & FIRSTSTRONG_LTR.
      baseWritingDirection: -1,
      fragments,
    };
  }

  private collectTextFragments(
    node: NativeNode,
    paragraphTag: number,
    inherited: TextInheritedStyle,
    nestedSpan: boolean,
    out: EncodedTextFragment[],
  ): void {
    for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
      if (ch.kind === "text") {
        if (ch.textValue.length === 0) continue;
        const txt = nestedSpan && inherited.dir ? wrapInlineBidi(ch.textValue, inherited.dir) : ch.textValue;
        out.push({
          text: txt,
          fontSizeDp: inherited.fontSizeDp,
          color: inherited.color,
          fontWeight: inherited.fontWeight,
          italic: inherited.italic,
          fontFamily: resolveFontFamilyForText(inherited.fontFamily, txt),
          letterSpacingDp: inherited.letterSpacingDp,
          lineHeightDp: inherited.lineHeightDp,
          allowFontScaling: inherited.allowFontScaling,
          maxFontSizeMultiplier: inherited.maxFontSizeMultiplier,
          flags: inherited.textFlags,
          transform: inherited.textTransform,
          targetTag: paragraphTag,
          isLink: false,
        });
      } else if (isTransparentNode(ch)) {
        this.collectTextFragments(ch, paragraphTag, inherited, nestedSpan, out);
      } else if (ch.kind === "element" && ch.name === "native-text") {
        const attrs = peekMergedHostProps(ch.peekProps());
        const spanStyle = flattenStyle([attrs.style, ch.dom?.inline]);
        const spanInherited = this.deriveTextStyle(inherited, spanStyle, attrs);
        const isLink = typeof attrs.href === "string" || typeof attrs.onPress === "function" || ch.listeners.has("press");
        const startLen = out.length;
        this.collectTextFragments(ch, paragraphTag, spanInherited, true, out);
        if (isLink) {
          for (let k = startLen; k < out.length; k++) {
            out[k] = { ...out[k]!, isLink: true };
          }
        }
      }
    }
  }

  private encodeCommonAndKindProps(
    rec: NodeRecord,
    attrs: Readonly<Record<string, unknown>>,
    style: StyleObject,
    inherited: TextInheritedStyle,
    navSpec: ReturnType<typeof normalizeNavSpec>,
  ): void {
    const w = this.writer;
    const tag = rec.tag;

    // Common accessibility & testID props (`data-testid` forwarded via `mergeHostProps`).
    if (typeof attrs.testID === "string") {
      w.beginSetProp(tag, StylePropId.TestId);
      w.putInt(w.addString(attrs.testID));
    }
    const a11yLabel = typeof attrs["aria-label"] === "string" ? attrs["aria-label"] : typeof attrs.accessibilityLabel === "string" ? attrs.accessibilityLabel : undefined;
    if (a11yLabel !== undefined) {
      w.beginSetProp(tag, StylePropId.AccessibilityLabel);
      w.putInt(w.addString(a11yLabel));
    }
    if (typeof attrs.accessible === "boolean") {
      w.beginSetProp(tag, StylePropId.Accessible);
      w.putInt(attrs.accessible ? 1 : 0);
    }
    if (typeof attrs.accessibilityRole === "string") {
      w.beginSetProp(tag, StylePropId.AccessibilityRole);
      w.putInt(w.addString(attrs.accessibilityRole));
    }
    if (typeof attrs.role === "string" && Object.hasOwn(ARIA_ROLES_MAP, attrs.role)) {
      w.beginSetProp(tag, StylePropId.A11yRole);
      w.putInt(ARIA_ROLES_MAP[attrs.role]!);
    }
    if (typeof attrs.accessibilityHint === "string") {
      w.beginSetProp(tag, StylePropId.A11yHint);
      w.putInt(w.addString(attrs.accessibilityHint));
    }
    const rawVal = attrs.accessibilityValue && typeof attrs.accessibilityValue === "object"
      ? (attrs.accessibilityValue as { min?: unknown; max?: unknown; now?: unknown; text?: unknown })
      : null;
    const ariaMin = typeof attrs["aria-valuemin"] === "number" ? attrs["aria-valuemin"] : typeof rawVal?.min === "number" ? rawVal.min : undefined;
    const ariaMax = typeof attrs["aria-valuemax"] === "number" ? attrs["aria-valuemax"] : typeof rawVal?.max === "number" ? rawVal.max : undefined;
    const ariaNow = typeof attrs["aria-valuenow"] === "number" ? attrs["aria-valuenow"] : typeof rawVal?.now === "number" ? rawVal.now : undefined;
    const ariaValText = typeof attrs["aria-valuetext"] === "string" ? attrs["aria-valuetext"] : typeof rawVal?.text === "string" ? rawVal.text : undefined;
    const valMask =
      (ariaMin !== undefined && Number.isFinite(ariaMin) ? 1 : 0) |
      (ariaMax !== undefined && Number.isFinite(ariaMax) ? 2 : 0) |
      (ariaNow !== undefined && Number.isFinite(ariaNow) ? 4 : 0) |
      (ariaValText !== undefined ? 8 : 0);
    if (valMask !== 0) {
      w.beginSetProp(tag, StylePropId.A11yValue);
      w.putInt(valMask);
      if (valMask & 1) w.putInt(Math.round(ariaMin!));
      if (valMask & 2) w.putInt(Math.round(ariaMax!));
      if (valMask & 4) w.putInt(Math.round(ariaNow!));
      if (valMask & 8) w.putInt(w.addString(ariaValText!));
    }
    if (Array.isArray(attrs.accessibilityActions) && attrs.accessibilityActions.length > 0) {
      const actions: Array<{ name: string; label?: string }> = [];
      for (const item of attrs.accessibilityActions) {
        if (actions.length >= 32) break;
        if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
          const a = item as { name: string; label?: unknown };
          actions.push({ name: a.name, label: typeof a.label === "string" ? a.label : undefined });
        }
      }
      if (actions.length > 0) {
        w.beginSetProp(tag, StylePropId.A11yActions);
        w.putInt(actions.length);
        for (const a of actions) {
          w.putInt(w.addString(a.name));
          w.putInt(a.label !== undefined ? w.addString(a.label) : -1);
        }
      }
    }
    const rawState = attrs.accessibilityState && typeof attrs.accessibilityState === "object"
      ? (attrs.accessibilityState as Record<string, unknown>)
      : null;
    const ariaDisabled = attrs["aria-disabled"] ?? rawState?.disabled ?? (attrs.disabled === true ? true : undefined);
    const ariaSelected = attrs["aria-selected"] ?? rawState?.selected;
    const ariaBusy = attrs["aria-busy"] ?? rawState?.busy;
    const ariaChecked = attrs["aria-checked"] ?? rawState?.checked;
    const ariaExpanded = attrs["aria-expanded"] ?? rawState?.expanded;
    if (
      ariaDisabled !== undefined ||
      ariaSelected !== undefined ||
      ariaBusy !== undefined ||
      ariaChecked !== undefined ||
      ariaExpanded !== undefined
    ) {
      let stateBits = 0;
      if (ariaDisabled === true) stateBits |= 1;
      if (ariaSelected === true) stateBits |= 2;
      if (ariaBusy === true) stateBits |= 4;
      if (ariaChecked === false) stateBits |= 1 << 3;
      else if (ariaChecked === true) stateBits |= 2 << 3;
      else if (ariaChecked === "mixed") stateBits |= 3 << 3;
      if (ariaExpanded === false) stateBits |= 1 << 5;
      else if (ariaExpanded === true) stateBits |= 2 << 5;
      w.beginSetProp(tag, StylePropId.A11yState);
      w.putInt(stateBits);
    }
    const liveRegion = typeof attrs["aria-live"] === "string"
      ? (LIVE_REGION_CODE[attrs["aria-live"]] ?? 0)
      : typeof attrs.accessibilityLiveRegion === "string"
        ? (LIVE_REGION_CODE[attrs.accessibilityLiveRegion] ?? 0)
        : 0;
    const importantA11y = attrs["aria-hidden"] === true
      ? 3
      : typeof attrs.importantForAccessibility === "string"
        ? (IMPORTANT_A11Y_CODE[attrs.importantForAccessibility] ?? 0)
        : 0;
    if (liveRegion !== 0 || importantA11y !== 0) {
      w.beginSetProp(tag, StylePropId.A11yMode);
      w.putInt((liveRegion & 3) | ((importantA11y & 3) << 2));
    }
    let hl = 0; let ht = 0; let hr = 0; let hb = 0;
    if (attrs.hitSlop !== undefined && attrs.hitSlop !== null) {
      if (typeof attrs.hitSlop === "number" && Number.isFinite(attrs.hitSlop)) {
        hl = ht = hr = hb = attrs.hitSlop;
      } else if (typeof attrs.hitSlop === "object") {
        const hs = attrs.hitSlop as Record<string, unknown>;
        hl = typeof hs.left === "number" ? hs.left : 0;
        ht = typeof hs.top === "number" ? hs.top : 0;
        hr = typeof hs.right === "number" ? hs.right : 0;
        hb = typeof hs.bottom === "number" ? hs.bottom : 0;
      }
    }
    const hasHitSlop = hl !== 0 || ht !== 0 || hr !== 0 || hb !== 0;
    if (hasHitSlop || (rec.prevAuxMask & 1) !== 0) {
      rec.prevAuxMask = hasHitSlop ? (rec.prevAuxMask | 1) : (rec.prevAuxMask & ~1);
      w.beginSetProp(tag, StylePropId.HitSlop);
      w.putFloat(hl); w.putFloat(ht); w.putFloat(hr); w.putFloat(hb);
    }

    // Navigation binary record (replaces URI string `nativeID` encoding).
    if (navSpec) {
      writeNavRecordCommand(w, tag, navSpec);
      return;
    }

    // View flags: bit 1 offscreenAlpha, bit 2 renderToHardwareTextureAndroid, bit 4 clickable (excluding nav tags).
    const hasPress =
      !NAV_TAG_NAMES.has(rec.node.name) &&
      (typeof attrs.onPress === "function" ||
        typeof attrs.onLongPress === "function" ||
        rec.node.listeners.has("press") ||
        rec.node.listeners.has("click"));
    const viewFlags =
      (attrs.needsOffscreenAlphaCompositing === true ? 1 : 0) |
      (attrs.renderToHardwareTextureAndroid === true ? 2 : 0) |
      (hasPress ? 4 : 0);
    if (viewFlags !== rec.prevViewFlags || (!rec.committedOnCore && viewFlags !== 0)) {
      rec.prevViewFlags = viewFlags;
      w.beginSetProp(tag, StylePropId.ViewFlags);
      w.putInt(viewFlags);
    }

    // Optional child metadata for `Kind.List` (record 88) and `Kind.SwipeRow` (record 90).
    const listItem = attrs.listItem;
    if (listItem && typeof listItem === "object") {
      const li = listItem as { role?: unknown; index?: unknown; key?: unknown };
      const role = typeof li.role === "number" ? li.role | 0 : 0;
      const idx = typeof li.index === "number" ? li.index | 0 : -1;
      const keyStr = typeof li.key === "string" ? li.key : typeof li.key === "number" ? String(li.key) : "";
      rec.prevAuxMask |= 2;
      w.beginSetProp(tag, StylePropId.ListItem);
      w.putInt(role);
      w.putInt(idx);
      w.putInt(keyStr.length > 0 ? w.addString(keyStr) : -1);
    } else if ((rec.prevAuxMask & 2) !== 0) {
      rec.prevAuxMask &= ~2;
      w.unsetProp(tag, StylePropId.ListItem);
    }
    if (typeof attrs.swipeRole === "number" && attrs.swipeRole !== 0) {
      rec.prevAuxMask |= 4;
      w.beginSetProp(tag, StylePropId.SwipeRole);
      w.putInt(attrs.swipeRole | 0);
    } else if ((rec.prevAuxMask & 4) !== 0) {
      rec.prevAuxMask &= ~4;
      w.unsetProp(tag, StylePropId.SwipeRole);
    }

    switch (rec.kind) {
      case Kind.Scroll: {
        const horiz = attrs.horizontal === true;
        w.beginSetProp(tag, StylePropId.ScrollHorizontal);
        w.putInt(horiz ? 1 : 0);
        const showInd = horiz
          ? attrs.showsHorizontalScrollIndicator !== false
          : attrs.showsVerticalScrollIndicator !== false;
        w.beginSetProp(tag, StylePropId.ScrollIndicator);
        w.putInt(showInd ? 1 : 0);
        w.beginSetProp(tag, StylePropId.ScrollEnabled);
        w.putInt(attrs.scrollEnabled === false ? 0 : 1);
        if (typeof attrs.scrollEventThrottle === "number" && Number.isFinite(attrs.scrollEventThrottle)) {
          w.beginSetProp(tag, StylePropId.ScrollThrottle);
          w.putFloat(attrs.scrollEventThrottle);
        }
        if (attrs.contentOffset && typeof attrs.contentOffset === "object") {
          const co = attrs.contentOffset as { x?: number; y?: number };
          w.beginSetProp(tag, StylePropId.ScrollContentOffset);
          w.putFloat(typeof co.x === "number" ? co.x : 0);
          w.putFloat(typeof co.y === "number" ? co.y : 0);
        }
        if (
          attrs.pagingEnabled === true ||
          (typeof attrs.snapToInterval === "number" && attrs.snapToInterval > 0) ||
          typeof attrs.snapToAlignment === "string" ||
          attrs.disableIntervalMomentum === true ||
          attrs.snapToStart === false ||
          attrs.snapToEnd === false
        ) {
          w.beginSetProp(tag, StylePropId.ScrollSnap);
          w.putInt(attrs.pagingEnabled === true ? 1 : 0);
          w.putFloat(typeof attrs.snapToInterval === "number" ? attrs.snapToInterval : 0);
          w.putInt(typeof attrs.snapToAlignment === "string" ? (SNAP_ALIGN_CODE[attrs.snapToAlignment] ?? 0) : 0);
          w.putInt(attrs.disableIntervalMomentum === true ? 1 : 0);
          w.putInt(attrs.snapToStart === false ? 0 : 1);
          w.putInt(attrs.snapToEnd === false ? 0 : 1);
        }
        if (Array.isArray(attrs.snapToOffsets) && attrs.snapToOffsets.length > 0) {
          const offs: number[] = [];
          for (const v of attrs.snapToOffsets) {
            if (offs.length >= 256) break;
            if (typeof v === "number" && Number.isFinite(v)) offs.push(v);
          }
          if (offs.length > 0) {
            w.beginSetProp(tag, StylePropId.ScrollSnapOffsets);
            w.putInt(offs.length);
            for (const v of offs) w.putFloat(v);
          }
        }
        if (attrs.decelerationRate !== undefined) {
          const decel =
            attrs.decelerationRate === "fast"
              ? 0.9
              : attrs.decelerationRate === "normal"
                ? 0.998
                : typeof attrs.decelerationRate === "number"
                  ? attrs.decelerationRate
                  : 0.998;
          w.beginSetProp(tag, StylePropId.ScrollDeceleration);
          w.putFloat(decel);
        }
        if (typeof attrs.keyboardDismissMode === "string" && Object.hasOwn(KEYBOARD_DISMISS_CODE, attrs.keyboardDismissMode)) {
          w.beginSetProp(tag, StylePropId.ScrollKeyboardDismiss);
          w.putInt(KEYBOARD_DISMISS_CODE[attrs.keyboardDismissMode]!);
        }
        if (typeof attrs.overScrollMode === "string" && Object.hasOwn(OVERSCROLL_CODE, attrs.overScrollMode)) {
          w.beginSetProp(tag, StylePropId.ScrollOverScroll);
          w.putInt(OVERSCROLL_CODE[attrs.overScrollMode]!);
        }
        break;
      }
      case Kind.Input: {
        const textStr = typeof attrs.value === "string" ? attrs.value : typeof attrs.defaultValue === "string" ? attrs.defaultValue : "";
        w.beginSetProp(tag, StylePropId.InputTextProp);
        w.putInt(w.addString(textStr));
        w.putInt(rec.inputEventCount);

        const inputFam = inherited.fontFamily ? resolveFontFamilyForText(inherited.fontFamily, textStr || (typeof attrs.placeholder === "string" ? attrs.placeholder : "")) : undefined;
        w.beginSetProp(tag, StylePropId.InputTextStyle);
        w.putFloat(inherited.fontSizeDp);
        w.putInt(1);
        w.putInt(inherited.color);
        w.putInt(inherited.fontWeight);
        w.putInt(inherited.italic ? 1 : 0);
        w.putInt(inputFam ? w.addString(inputFam) : -1);
        w.putFloat(inherited.letterSpacingDp);
        w.putFloat(inherited.lineHeightDp);
        w.putInt(typeof style.textAlign === "string" ? (INPUT_TEXT_ALIGN_CODE[style.textAlign] ?? 0) : 0);
        w.putInt(inherited.allowFontScaling ? 1 : 0);
        w.putFloat(inherited.maxFontSizeMultiplier > 0 ? inherited.maxFontSizeMultiplier : Number.NaN);

        if (typeof attrs.placeholder === "string" || typeof attrs.placeholderTextColor === "string" || typeof attrs.placeholderTextColor === "number") {
          const hasPhColor = typeof attrs.placeholderTextColor === "string" || typeof attrs.placeholderTextColor === "number";
          w.beginSetProp(tag, StylePropId.InputPlaceholder);
          w.putInt(typeof attrs.placeholder === "string" ? w.addString(attrs.placeholder) : -1);
          w.putInt(hasPhColor ? 1 : 0);
          w.putInt(hasPhColor ? parseColorArgb(attrs.placeholderTextColor as string | number) : 0);
        }
        w.beginSetProp(tag, StylePropId.InputBehavior);
        w.putInt(attrs.secureTextEntry === true ? 1 : 0);
        w.putInt(attrs.multiline === true ? 1 : 0);
        w.putInt(attrs.editable === false || attrs.readOnly === true ? 0 : 1);
        w.putInt(typeof attrs.maxLength === "number" ? attrs.maxLength | 0 : -1);
        w.putInt(style.includeFontPadding !== false ? 1 : 0);

        w.beginSetProp(tag, StylePropId.InputKeyboard);
        w.putInt(typeof attrs.keyboardType === "string" ? (KEYBOARD_TYPE_CODE[attrs.keyboardType] ?? 0) : 0);
        w.putInt(typeof attrs.autoCapitalize === "string" ? (AUTO_CAPITALIZE_CODE[attrs.autoCapitalize] ?? 3) : 3);
        w.putInt(attrs.autoCorrect === true ? 1 : attrs.autoCorrect === false ? 2 : -1);

        w.beginSetProp(tag, StylePropId.InputReturnKey);
        w.putInt(typeof attrs.returnKeyType === "string" ? (RETURN_KEY_CODE[attrs.returnKeyType] ?? 0) : 0);
        w.putInt(typeof attrs.submitBehavior === "string" ? (SUBMIT_BEHAVIOR_CODE[attrs.submitBehavior] ?? 0) : 0);

        const hasSelC = typeof attrs.selectionColor === "string" || typeof attrs.selectionColor === "number";
        const hasCurC = typeof attrs.cursorColor === "string" || typeof attrs.cursorColor === "number";
        if (hasSelC || hasCurC) {
          w.beginSetProp(tag, StylePropId.InputColors);
          w.putInt(hasSelC ? 1 : 0);
          w.putInt(hasSelC ? parseColorArgb(attrs.selectionColor as string | number) : 0);
          w.putInt(hasCurC ? 1 : 0);
          w.putInt(hasCurC ? parseColorArgb(attrs.cursorColor as string | number) : 0);
        }
        w.beginSetProp(tag, StylePropId.InputFocusFlags);
        w.putInt(attrs.autoFocus === true ? 1 : 0);
        w.putInt(attrs.selectTextOnFocus === true ? 1 : 0);
        w.putInt(attrs.caretHidden === true ? 1 : 0);

        if (attrs.selection && typeof attrs.selection === "object") {
          const sel = attrs.selection as { start?: number; end?: number };
          if (typeof sel.start === "number") {
            w.beginSetProp(tag, StylePropId.InputSelection);
            w.putInt(1);
            w.putInt(sel.start | 0);
            w.putInt(typeof sel.end === "number" ? sel.end | 0 : sel.start | 0);
          }
        }
        const autoComplete = typeof attrs.autoComplete === "string" ? attrs.autoComplete : "";
        const importantAf = typeof attrs.importantForAutofill === "string" ? (IMPORTANT_FOR_AUTOFILL_CODE[attrs.importantForAutofill] ?? 0) : 0;
        const softInput = attrs.showSoftInputOnFocus === true ? 1 : attrs.showSoftInputOnFocus === false ? 2 : -1;
        if (autoComplete.length > 0 || importantAf !== 0 || softInput !== -1) {
          w.beginSetProp(tag, StylePropId.InputAutofill);
          w.putInt(autoComplete.length > 0 ? w.addString(autoComplete) : -1);
          w.putInt(importantAf);
          w.putInt(softInput);
        }
        const hasContentSize = typeof attrs.onContentSizeChange === "function" || rec.node.listeners.has("contentSizeChange");
        const hasInputScroll = typeof attrs.onScroll === "function" || rec.node.listeners.has("scroll");
        if (hasContentSize || hasInputScroll) {
          w.beginSetProp(tag, StylePropId.InputEvents);
          w.putInt(hasContentSize ? 1 : 0);
          w.putInt(hasInputScroll ? 1 : 0);
        }
        const alignV = typeof style.textAlignVertical === "string"
          ? (TEXT_ALIGN_VERTICAL_CODE[style.textAlignVertical] ?? 0)
          : typeof attrs.textAlignVertical === "string"
            ? (TEXT_ALIGN_VERTICAL_CODE[attrs.textAlignVertical] ?? 0)
            : 0;
        const writingDir = typeof style.writingDirection === "string"
          ? (WRITING_DIR_CODE[style.writingDirection] ?? 0)
          : attrs.dir === "ltr"
            ? 1
            : attrs.dir === "rtl"
              ? 2
              : 0;
        if (alignV !== 0 || writingDir !== 0) {
          w.beginSetProp(tag, StylePropId.InputAlignment);
          w.putInt(alignV);
          w.putInt(writingDir);
        }
        break;
      }
      case Kind.Switch: {
        w.beginSetProp(tag, StylePropId.SwitchValue);
        w.putInt(attrs.value === true ? 1 : 0);
        w.beginSetProp(tag, StylePropId.SwitchEnabled);
        w.putInt(attrs.disabled === true ? 0 : 1);
        const thumb = attrs.thumbColor ?? attrs.thumbTintColor;
        if (typeof thumb === "string" || typeof thumb === "number") {
          w.beginSetProp(tag, StylePropId.SwitchThumb);
          w.putInt(1);
          w.putInt(parseColorArgb(thumb));
        }
        const track = attrs.trackColor && typeof attrs.trackColor === "object" ? (attrs.trackColor as { false?: unknown; true?: unknown }) : null;
        if (track && (typeof track.false === "string" || typeof track.false === "number")) {
          w.beginSetProp(tag, StylePropId.SwitchTrackFalse);
          w.putInt(1);
          w.putInt(parseColorArgb(track.false));
        }
        if (track && (typeof track.true === "string" || typeof track.true === "number")) {
          w.beginSetProp(tag, StylePropId.SwitchTrackTrue);
          w.putInt(1);
          w.putInt(parseColorArgb(track.true));
        }
        if (typeof attrs.trackTintColor === "string" || typeof attrs.trackTintColor === "number") {
          w.beginSetProp(tag, StylePropId.SwitchTrackTint);
          w.putInt(1);
          w.putInt(parseColorArgb(attrs.trackTintColor));
        }
        break;
      }
      case Kind.Progress: {
        w.beginSetProp(tag, StylePropId.SpinnerStyle);
        w.putInt(attrs.size === "large" ? 2 : attrs.size === "small" ? 1 : 0);
        w.beginSetProp(tag, StylePropId.SpinnerAnimating);
        w.putInt(attrs.animating === false ? 0 : 1);
        if (typeof attrs.color === "string" || typeof attrs.color === "number") {
          w.beginSetProp(tag, StylePropId.SpinnerColor);
          w.putInt(1);
          w.putInt(parseColorArgb(attrs.color));
        }
        break;
      }
      case Kind.Image: {
        const rawSrc = attrs.source;
        const resolved =
          typeof rawSrc === "number" && this.ctx.resolveAssetSource
            ? this.ctx.resolveAssetSource(rawSrc)
            : (resolveSourceObject(rawSrc) as {
                uri?: string; width?: number; height?: number; scale?: number;
                headers?: Record<string, string>; cacheKey?: string;
              } | string | undefined);
        const uri = typeof resolved === "string" ? resolved : typeof resolved?.uri === "string" ? resolved.uri : "";
        const wDp = typeof resolved === "object" && typeof resolved?.width === "number" ? resolved.width : 0;
        const hDp = typeof resolved === "object" && typeof resolved?.height === "number" ? resolved.height : 0;
        const scale = typeof resolved === "object" && typeof resolved?.scale === "number" ? resolved.scale : 1;
        w.beginSetProp(tag, StylePropId.ImageSource);
        w.putInt(uri.length > 0 ? w.addString(uri) : -1);
        w.putFloat(wDp);
        w.putFloat(hDp);
        w.putFloat(scale);
        const rm =
          typeof attrs.contentFit === "string" ? attrs.contentFit :
          typeof attrs.resizeMode === "string" ? attrs.resizeMode :
          typeof style.resizeMode === "string" ? style.resizeMode : undefined;
        if (rm !== undefined && Object.hasOwn(RESIZE_MODE_CODE, rm)) {
          w.beginSetProp(tag, StylePropId.ImageResizeMode);
          w.putInt(RESIZE_MODE_CODE[rm]!);
        }
        const isRasterIcon = rec.node.getProp("nativeRasterIcon") === true;
        const rawTint =
          attrs.tintColor ?? style.tintColor ?? (isRasterIcon ? (attrs.color ?? style.color) : undefined);
        if (isRasterIcon && (rawTint == null || rawTint === "currentColor")) {
          // Rasterized monochrome SVG icon (`<RasterIcon>`) inherits enclosing HTML text color / reactive system ink.
          rec.prevAuxMask |= 8;
          w.beginSetProp(tag, StylePropId.ImageTint);
          w.putInt(1);
          w.putInt(inherited.color);
        } else if (typeof rawTint === "string" || typeof rawTint === "number") {
          rec.prevAuxMask |= 8;
          w.beginSetProp(tag, StylePropId.ImageTint);
          w.putInt(1);
          w.putInt(rawTint === "currentColor" ? inherited.color : parseColorArgb(rawTint));
        } else if ((rec.prevAuxMask & 8) !== 0) {
          rec.prevAuxMask &= ~8;
          w.beginSetProp(tag, StylePropId.ImageTint);
          w.putInt(0);
          w.putInt(0);
        }
        const rawHeaders =
          typeof resolved === "object" && resolved !== null && "headers" in resolved
            ? resolved.headers
            : typeof rawSrc === "object" && rawSrc !== null && "headers" in rawSrc
              ? (rawSrc as { headers?: Record<string, string> }).headers
              : undefined;
        const headerEntries =
          rawHeaders && typeof rawHeaders === "object"
            ? Object.entries(rawHeaders).filter(([, v]) => typeof v === "string")
            : [];
        if (headerEntries.length > 0) {
          rec.prevAuxMask |= 16;
          w.beginSetProp(tag, StylePropId.ImageHeaders);
          w.putInt(headerEntries.length);
          for (const [hk, hv] of headerEntries) {
            w.putInt(w.addString(hk));
            w.putInt(w.addString(hv));
          }
        } else if ((rec.prevAuxMask & 16) !== 0) {
          rec.prevAuxMask &= ~16;
          w.beginSetProp(tag, StylePropId.ImageHeaders);
          w.putInt(0);
        }
        const resolvedCacheKey =
          typeof resolved === "object" && resolved !== null && "cacheKey" in resolved && typeof resolved.cacheKey === "string"
            ? resolved.cacheKey
            : "";
        const cacheKey =
          typeof attrs.cacheKey === "string" && attrs.cacheKey.length > 0
            ? attrs.cacheKey
            : resolvedCacheKey;
        const recyclingKey =
          typeof attrs.recyclingKey === "string" && attrs.recyclingKey.length > 0
            ? attrs.recyclingKey
            : "";
        const cachePolicy =
          typeof attrs.cachePolicy === "string" && Object.hasOwn(IMAGE_CACHE_POLICY_CODE, attrs.cachePolicy)
            ? IMAGE_CACHE_POLICY_CODE[attrs.cachePolicy]!
            : 0;
        const rawDecode = typeof attrs.decodeFormat === "string" ? attrs.decodeFormat.toLowerCase() : "";
        const decodeFormat = rawDecode === "rgb" || rawDecode === "rgb565" ? 1 : 0;
        const rawTransition = attrs.transition;
        const transitionMs =
          typeof rawTransition === "number" && Number.isFinite(rawTransition)
            ? Math.max(0, Math.round(rawTransition))
            : rawTransition && typeof rawTransition === "object" && typeof (rawTransition as { duration?: unknown }).duration === "number"
              ? Math.max(0, Math.round((rawTransition as { duration: number }).duration))
              : 0;
        const hasImgOpts = cacheKey.length > 0 || recyclingKey.length > 0 || cachePolicy !== 0 || decodeFormat !== 0 || transitionMs !== 0;
        if (hasImgOpts || (rec.prevAuxMask & 32) !== 0) {
          rec.prevAuxMask = hasImgOpts ? (rec.prevAuxMask | 32) : (rec.prevAuxMask & ~32);
          w.beginSetProp(tag, StylePropId.ImageOptions);
          w.putInt(cacheKey.length > 0 ? w.addString(cacheKey) : -1);
          w.putInt(recyclingKey.length > 0 ? w.addString(recyclingKey) : -1);
          w.putInt(cachePolicy);
          w.putInt(decodeFormat);
          w.putInt(transitionMs);
        }
        break;
      }
      case Kind.Modal: {
        const anim = attrs.animationType === "slide" ? 1 : attrs.animationType === "fade" ? 2 : 0;
        w.beginSetProp(tag, StylePropId.ModalProps);
        w.putInt(anim);
        w.putInt(attrs.transparent === true ? 1 : 0);
        w.putInt(attrs.statusBarTranslucent === true ? 1 : 0);
        w.putInt(attrs.navigationBarTranslucent === true ? 1 : 0);
        w.putInt(attrs.hardwareAccelerated === true ? 1 : 0);
        w.putInt(attrs.visible === false ? 0 : 1);
        break;
      }
      case Kind.List: {
        const cfg = attrs.listConfig && typeof attrs.listConfig === "object"
          ? (attrs.listConfig as Record<string, unknown>)
          : attrs;
        const totalCount = typeof cfg.totalCount === "number" && Number.isFinite(cfg.totalCount) ? Math.max(0, cfg.totalCount | 0) : 0;
        const estDp = typeof cfg.estimatedItemDp === "number" && Number.isFinite(cfg.estimatedItemDp) && cfg.estimatedItemDp >= 1 ? cfg.estimatedItemDp : 96;
        const horiz = cfg.horizontal === true;
        const showInd = horiz
          ? cfg.showsHorizontalScrollIndicator !== false && attrs.showsHorizontalScrollIndicator !== false
          : cfg.showsVerticalScrollIndicator !== false && attrs.showsVerticalScrollIndicator !== false;
        const flags =
          (horiz ? 1 << 0 : 0) |
          (cfg.alignToEnd === true ? 1 << 1 : 0) |
          (cfg.maintainVisible === true ? 1 << 2 : 0) |
          (showInd ? 1 << 3 : 0) |
          (cfg.scrollEnabled === false || attrs.scrollEnabled === false ? 0 : 1 << 4) |
          (attrs.keyboardDismissMode === "on-drag" || attrs.keyboardDismissMode === "interactive" ? 1 << 5 : 0) |
          (attrs.overScrollMode === "never" ? 1 << 6 : 0);
        const padStartDp = typeof cfg.padStartDp === "number" && Number.isFinite(cfg.padStartDp) ? cfg.padStartDp : 0;
        const padEndDp = typeof cfg.padEndDp === "number" && Number.isFinite(cfg.padEndDp) ? cfg.padEndDp : 0;
        const overscan = typeof cfg.overscan === "number" && Number.isFinite(cfg.overscan) ? Math.max(2, Math.min(64, cfg.overscan | 0)) : 6;
        const initialIndex = typeof cfg.initialIndex === "number" && Number.isFinite(cfg.initialIndex) ? cfg.initialIndex | 0 : -1;
        w.beginSetProp(tag, StylePropId.ListConfig);
        w.putInt(totalCount);
        w.putFloat(estDp);
        w.putInt(flags);
        w.putFloat(padStartDp);
        w.putFloat(padEndDp);
        w.putInt(overscan);
        w.putInt(initialIndex);
        break;
      }
      case Kind.SwipeRow: {
        const cfg = attrs.swipeConfig && typeof attrs.swipeConfig === "object"
          ? (attrs.swipeConfig as Record<string, unknown>)
          : attrs;
        const mode = cfg.mode === "pull" || cfg.mode === 1 ? 1 : 0;
        const enabled = cfg.enabled === false ? 0 : 1;
        const leftW = typeof cfg.leftWidth === "number" && Number.isFinite(cfg.leftWidth) ? Math.max(0, cfg.leftWidth) : 0;
        const rightW = typeof cfg.rightWidth === "number" && Number.isFinite(cfg.rightWidth) ? Math.max(0, cfg.rightWidth) : 0;
        const arm = typeof cfg.armThreshold === "number" && Number.isFinite(cfg.armThreshold) ? Math.max(0, cfg.armThreshold) : 0;
        const hyst = typeof cfg.hysteresis === "number" && Number.isFinite(cfg.hysteresis) ? Math.max(0, cfg.hysteresis) : 12;
        const pullDir = typeof cfg.pullDirection === "number" && cfg.pullDirection >= 0 ? 1 : -1;
        const linEnd = typeof cfg.linearEnd === "number" && Number.isFinite(cfg.linearEnd) ? Math.max(1, cfg.linearEnd) : 56;
        const maxPull = typeof cfg.maxPull === "number" && Number.isFinite(cfg.maxPull) ? Math.max(linEnd, cfg.maxPull) : 76;
        const pullArm = typeof cfg.pullArm === "number" && Number.isFinite(cfg.pullArm) ? Math.max(1, cfg.pullArm) : 50;
        const pullDisarm = typeof cfg.pullDisarm === "number" && Number.isFinite(cfg.pullDisarm) ? Math.max(0, cfg.pullDisarm) : 42;
        const reduceMotion = cfg.reduceMotion === true ? 1 : 0;
        const resetKey = typeof cfg.resetKey === "string" ? cfg.resetKey : "";
        w.beginSetProp(tag, StylePropId.SwipeConfig);
        w.putInt(mode);
        w.putInt(enabled);
        w.putFloat(leftW);
        w.putFloat(rightW);
        w.putFloat(arm);
        w.putFloat(hyst);
        w.putInt(pullDir);
        w.putFloat(linEnd);
        w.putFloat(maxPull);
        w.putFloat(pullArm);
        w.putFloat(pullDisarm);
        w.putInt(reduceMotion);
        w.putInt(resetKey.length > 0 ? w.addString(resetKey) : -1);
        break;
      }
      case Kind.Blur: {
        const rawInt = attrs.intensity;
        const intensity = typeof rawInt === "number" && Number.isFinite(rawInt)
          ? Math.max(0, Math.min(100, rawInt))
          : 50;
        const tint = typeof attrs.tint === "string" && attrs.tint.length > 0 ? attrs.tint : "default";
        w.beginSetProp(tag, StylePropId.BlurConfig);
        w.putFloat(intensity);
        w.putInt(w.addString(tint));
        break;
      }
      default:
        break;
    }
  }

  private getOrCreateEarlyHandle(node: NativeNode): DirectHostHandle {
    const existing = this.earlyHandles.get(node);
    if (existing) return existing;
    const getRect = () => this.getBoundingClientRect(node);
    const getRelRect = (target: NativeNode) => this.getBoundingClientRect(target);
    const getFrame = () => {
      const surf = this.findSurfaceForNode(node);
      if (surf && surf.dirty) this.flushSurface(surf.surfaceId);
      const rec = this.nodeMap.get(node);
      return (rec ? this.ctx.transport.getLayoutFrame?.(rec.tag) : null) ?? getRect();
    };
    const isFocusedNow = () => this.nodeMap.get(node)?.focused ?? false;
    const deferOrRun = (fn: (rec: NodeRecord) => void): void => {
      const rec = this.nodeMap.get(node);
      if (rec && rec.committedOnCore) {
        fn(rec);
        return;
      }
      let q = this.pendingRefOps.get(node);
      if (!q) {
        q = [];
        this.pendingRefOps.set(node, q);
      }
      q.push(() => {
        const live = this.nodeMap.get(node);
        if (live) fn(live);
      });
    };
    const getTag = () => {
      const rec = this.nodeMap.get(node);
      if (!rec) return -1;
      return rec.kind === Kind.Foreign ? (this.ctx.foreignAdapter?.getForeignTag(rec.tag) ?? rec.tag) : rec.tag;
    };
    const onTagReady = (fn: (tag: number) => void): (() => void) => {
      const rec = this.nodeMap.get(node);
      const liveTag = getTag();
      if (rec && rec.committedOnCore && liveTag > 0) {
        fn(liveTag);
        return () => {};
      }
      let cancelled = false;
      let q = this.pendingRefOps.get(node);
      if (!q) {
        q = [];
        this.pendingRefOps.set(node, q);
      }
      q.push(() => {
        if (cancelled) return;
        const nextTag = getTag();
        if (nextTag > 0) fn(nextTag);
      });
      return () => {
        cancelled = true;
      };
    };
    const dispatch = (name: string, args: readonly unknown[]) => {
      deferOrRun((rec) => {
        if (rec.kind === Kind.Foreign) {
          this.ctx.foreignAdapter?.dispatchCommand?.(rec.tag, name, args);
          return;
        }
        const send = () => this.ctx.transport.dispatchCommand?.(rec.tag, name, args);
        if (name === "adjustScrollOffset" || name === "scrollTo" || name === "scrollToEnd" || name === "scrollToIndex") {
          this.commitAtomicWithTag(rec.tag, send);
          return;
        }
        const surf = this.surfaces.get(rec.surfaceId);
        if (surf && surf.dirty) this.flushSurface(surf.surfaceId);
        send();
      });
    };
    const setNative = (props: Record<string, unknown>) => {
      deferOrRun((rec) => {
        if (rec.kind !== Kind.Foreign) this.ctx.transport.setNativeProps?.(rec.tag, props);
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
        deferOrRun(() => {
          const f = getFrame();
          const w = getRect();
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
        deferOrRun((rec) => {
          dispatch("setTextAndSelection", [rec.inputEventCount, null, start, end]);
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
      const node = rec.node;
      const eventObj = { nativeEvent: { layout: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }, target: node, currentTarget: node };
      const attrs = peekMergedHostProps(node.peekProps());
      if (typeof attrs.onLayout === "function") {
        (attrs.onLayout as (e: unknown) => void)(eventObj);
      } else if (node.listeners.has("Layout")) {
        node.dispatcher("Layout")(eventObj);
      } else if (node.listeners.has("layout")) {
        node.dispatcher("layout")(eventObj);
      }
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

function sameTextInherited(a: TextInheritedStyle | null, b: TextInheritedStyle): boolean {
  if (a === null) return false;
  if (a === b) return true;
  return (
    a.color === b.color &&
    a.hasExplicitColor === b.hasExplicitColor &&
    a.fontSizeDp === b.fontSizeDp &&
    a.fontWeight === b.fontWeight &&
    a.italic === b.italic &&
    a.fontFamily === b.fontFamily &&
    a.letterSpacingDp === b.letterSpacingDp &&
    a.lineHeightDp === b.lineHeightDp &&
    a.lineHeightFactor === b.lineHeightFactor &&
    a.letterSpacingEm === b.letterSpacingEm &&
    a.allowFontScaling === b.allowFontScaling &&
    a.maxFontSizeMultiplier === b.maxFontSizeMultiplier &&
    a.textTransform === b.textTransform &&
    a.textFlags === b.textFlags &&
    a.dir === b.dir
  );
}

function sameIntArray(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameStyleShallow(a: StyleObject | null, b: StyleObject): boolean {
  if (a === null) return false;
  let countA = 0;
  for (const k in a) {
    if (!Object.hasOwn(a, k)) continue;
    countA++;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  let countB = 0;
  for (const k in b) {
    if (Object.hasOwn(b, k)) countB++;
  }
  return countA === countB;
}

const HEADING_FONT_SCALE: Readonly<Record<string, number>> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67 };

/** Mirrors `src/fabric/host.ts:baseStyle` for HTML elements lowered with `nativeBase="..."` (zero `react-native` import). */
function resolveNativeBaseStyle(token: string, density: number): StyleObject | null {
  switch (token) {
    case "hairline": {
      const d = density > 0 ? density : 1;
      const rounded = Math.round(0.4 * d) / d;
      return { height: Math.max(rounded, 1 / d), backgroundColor: "#c7c7cc", marginVertical: 8 };
    }
    case "b":
    case "strong":
      return { fontWeight: "700" };
    case "em":
    case "i":
    case "cite":
    case "dfn":
    case "var":
      return { fontStyle: "italic" };
    case "u":
    case "ins":
      return { textDecorationLine: "underline" };
    case "s":
    case "del":
      return { textDecorationLine: "line-through" };
    case "code":
    case "kbd":
    case "samp":
    case "pre":
      return { fontFamily: "monospace" };
    case "small":
      return { fontScale: 0.8 };
    case "sub":
    case "sup":
      return { fontScale: 0.75 };
    case "mark":
      return { backgroundColor: "#ffff00", color: "#000000" };
    default:
      return Object.hasOwn(HEADING_FONT_SCALE, token)
        ? { fontWeight: "700", fontScale: HEADING_FONT_SCALE[token]! }
        : null;
  }
}

/** Converts CSS-string `node.dom.inline` writes (Svelte transitions / `animate:` / `element.inert`) to RN style values. */
function parseDomInlineStyle(inline: Readonly<Record<string, string>>): StyleObject | null {
  let out: Record<string, unknown> | null = null;
  for (const key in inline) {
    if (!Object.hasOwn(inline, key)) continue;
    const raw = inline[key];
    if (typeof raw !== "string" || raw.length === 0) continue;
    if (key === "width" || key === "height") {
      const trimmed = raw.trim();
      if (trimmed.endsWith("%")) {
        out ??= {};
        out[key] = trimmed;
      } else {
        const n = Number.parseFloat(trimmed);
        if (Number.isFinite(n)) {
          out ??= {};
          out[key] = n;
        }
      }
    } else if (key === "overflow" || key === "position" || key === "pointerEvents") {
      out ??= {};
      out[key] = raw;
    }
  }
  return out;
}

const HANDLE_PROTOTYPE = Object.create(Object.prototype) as object;

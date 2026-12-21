<script lang="ts" generics="T">
  import { untrack, onDestroy, type Snippet } from "svelte";
  import type { NativeListConfig, NativeListItemMeta, NativeListRangeEvent } from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ScrollViewInstance as NativeScrollView, ScrollViewProps, ViewStyle, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
  import ScrollView from "./ScrollView.svelte";
  import { Platform } from "../fabric/deps-rn.ts";
  import { getDirectEngineJsi } from "../direct/jsi-transport.ts";
  import type { GestureProps } from "../gestures/types.ts";
  import {
    armPrependShiftGuard,
    assignRecycleSlots,
    computeAnimatedJumpApproach,
    computeOverscanSplit,
    computeViewportHoldBounds,
    reconcilePrependScrollEvent,
    shiftRecycleSlotsForPrepend,
    type PendingShiftGuard,
    type RecycleSlot,
  } from "../list-window.ts";
  import { clearNativeViewportHold, setNativeViewportHold } from "../viewport-hold.ts";

  type Scroller = { readonly tag?: number; dispatchCommand(name: string, args: unknown[]): void };
  type ViewToken<Item> = { item: Item; key: string | number; index: number; isViewable: boolean };

  let {
    items,
    rowHeight,
    estimatedRowHeight = 48,
    rowHeights,
    keyOf,
    keyExtractor,
    row,
    header,
    footer,
    empty,
    overscan = 4,
    initialNumToRender,
    initialScrollIndex,
    alignToEnd = false,
    maintainVisibleContentPosition,
    recycle = false,
    preventBlankFrames,
    itemType,
    onEndReached,
    onEndReachedThreshold = 0.5,
    onViewableItemsChanged,
    viewabilityConfig,
    horizontal = false,
    scrollEventThrottle = 16,
    contentContainerStyle,
    onContentSizeChange,
    onScroll,
    onScrollBeginDrag,
    onLayout,
    ref,
    ...rest
  }: Omit<ScrollViewProps, "children" | "horizontal" | "onContentSizeChange" | "onScroll" | "onScrollBeginDrag" | "onLayout" | "ref" | "maintainVisibleContentPosition"> & GestureProps & ClassProps & {
    items: readonly T[];
    /** Fixed size of every row along the scroll axis, in dp (height, or width when `horizontal`). Omit to measure rows. */
    rowHeight?: number;
    /** Size assumed for a row until it has been measured (default 48), or a per-item estimator. */
    estimatedRowHeight?: number | ((item: T, index: number) => number);
    /** Precomputed row sizes; rows are not measured when given. */
    rowHeights?: (item: T, index: number) => number;
    /** Stable identity of a row; defaults to its index. */
    keyOf?: (item: T, index: number) => string | number;
    /** Alias of `keyOf`. */
    keyExtractor?: (item: T, index: number) => string | number;
    row: Snippet<[item: T, index: number]>;
    header?: Snippet;
    footer?: Snippet;
    /** Rendered instead of rows while `items` is empty. */
    empty?: Snippet;
    /** Rows mounted before and after the viewport. */
    overscan?: number;
    /** Rows mounted before the first layout reports the viewport size (default 10). */
    initialNumToRender?: number;
    /** Row scrolled to when the first layout arrives, below the header; a list with no rows yet scrolls to it when they arrive. */
    initialScrollIndex?: number;
    /** Bottom-anchored chat layout: starts pinned to the latest item, clamps short lists to top, and keeps bottom pinned on new items or keyboard rise. */
    alignToEnd?: boolean;
    /** Keep the currently visible row anchored when older rows are prepended at index 0. */
    maintainVisibleContentPosition?: boolean | ScrollViewProps["maintainVisibleContentPosition"];
    /** Keep a fixed pool of wrapper nodes and re-target them by index instead of mounting rows. Row component state does not survive index changes. */
    recycle?: boolean;
    /** Engage native ScrollView viewport-hold to prevent blank frames on fast flings. Defaults to `true` when `recycle` is enabled. */
    preventBlankFrames?: boolean;
    /** Optional row type classifier for heterogeneous recycled lists: slots only recycle within the same type, avoiding cross-type subtree teardown. */
    itemType?: (item: T, index: number) => string | number;
    onEndReached?: () => void;
    /** Distance from the end that triggers `onEndReached`, as a fraction of the viewport. */
    onEndReachedThreshold?: number;
    /** Debounced; fires with the rows that crossed the visibility threshold. */
    onViewableItemsChanged?: (info: { viewableItems: ViewToken<T>[]; changed: ViewToken<T>[] }) => void;
    viewabilityConfig?: { itemVisiblePercentThreshold?: number; minimumViewTime?: number };
    horizontal?: boolean;
    onContentSizeChange?: (width: number, height: number) => void;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onScrollBeginDrag?: ScrollViewProps["onScrollBeginDrag"];
    onLayout?: (event: LayoutChangeEvent) => void;
    ref?: (instance: NativeScrollView | null) => void;
  } = $props();

  /** Frames between the rows that show and the overscan rows around them. */
  const OVERSCAN_FRAMES = 4;
  const useNativeList = Platform.OS === "android" && getDirectEngineJsi() !== null;
  const resolveNativeListProps = createNativeProps();

  const HEADER_META: NativeListItemMeta = { role: 1, index: -1, key: "__header" };
  const FOOTER_META: NativeListItemMeta = { role: 2, index: -1, key: "__footer" };
  const EMPTY_META: NativeListItemMeta = { role: 3, index: -1, key: "__empty" };
  const HIDDEN_META: NativeListItemMeta = { role: 0, index: -1, key: "" };
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive metadata identity cache
  const listItemMetaCache = new Map<string, NativeListItemMeta>();
  function listItemMeta(index: number, key: string): NativeListItemMeta {
    const prev = listItemMetaCache.get(key);
    if (prev && prev.index === index) return prev;
    const next: NativeListItemMeta = { role: 0, index, key };
    if (listItemMetaCache.size > 512) listItemMetaCache.clear();
    listItemMetaCache.set(key, next);
    return next;
  }

  let nativeRange = $state<{ start: number; end: number } | null>(null);
  let nativeAtEnd = untrack(() => alignToEnd);

  const fixed = $derived(rowHeight !== undefined);
  const measured = $derived(rowHeight === undefined && !rowHeights);
  const keyFn = $derived(keyOf ?? keyExtractor);
  const keyAt = (index: number) => {
    const key = keyFn;
    return key ? key(items[index], index) : index;
  };

  let scroller: Scroller | null = null;
  let scrollerTag = $state(0);
  let scroll = $state(0);
  let viewport = $state(0);
  let viewportCross = $state(0);
  let headerSize = $state(0);
  let laidOut = false;
  let headerSeen = false;
  /** The footer's size along the axis (reactive so `onContentSizeChange` reflects footer measurement). */
  let footerSize = $state(0);
  /** The size along the axis the spacer (the content the rows are in) was last laid out at, -1 before its first layout. */
  let spacerSize = -1;
  /** `initialScrollIndex` is done with: its jump was sent, or the list had rows at its first layout with none to scroll to, or the app scrolled it itself. Reactive: the window follows the jump until then. */
  let initialSent = $state(false);
  let firedFor = -1;
  let firedForItems: readonly T[] | undefined;

  // Height table: measured sizes by row key, plus a cached prefix-sum array that is rebuilt from the first changed index.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read inside a derived that is invalidated through `version`
  const sizes = new Map<string | number, number>();
  let version = $state(0);
  let offsets: number[] = [0];
  let valid = 1;
  let lastItems: readonly T[] | undefined;
  let lastCount = -1;
  let frame: ReturnType<typeof setTimeout> | undefined;

  function estimatedAt(index: number) {
    return typeof estimatedRowHeight === "function" ? estimatedRowHeight(items[index], index) : estimatedRowHeight;
  }

  function sizeAt(index: number) {
    if (rowHeight !== undefined) return rowHeight;
    if (rowHeights) return rowHeights(items[index], index);
    return sizes.get(keyAt(index)) ?? estimatedAt(index);
  }

  const layout = $derived.by(() => {
    const n = items.length;
    if (useNativeList) {
      return { total: 0, offsetOf: () => 0, indexAt: () => 0, endIndex: () => -1 };
    }
    if (rowHeight !== undefined) {
      const size = rowHeight;
      return {
        total: n * size,
        offsetOf: (index: number) => index * size,
        indexAt: (position: number) => Math.floor(position / size),
        endIndex: (position: number) => Math.ceil(position / size) - 1,
      };
    }
    void version;
    // A `rowHeights` function may read state of its own (a row that expands), and a new one may be passed: the table is built again whenever this runs with one,
    // so each run reads every row's size and runs again when what they read changes. Only measured sizes keep the prefix up to the first one that changed.
    if (rowHeights || items !== lastItems || n !== lastCount) { valid = 1; lastItems = items; lastCount = n; }
    offsets.length = Math.min(offsets.length, valid);
    for (let index = valid - 1; index < n; index++) offsets[index + 1] = offsets[index] + sizeAt(index);
    valid = n + 1;
    const table = offsets;
    // Largest i with table[i] <= position.
    const indexAt = (position: number) => {
      let low = 0, high = n;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (table[mid] <= position) low = mid; else high = mid - 1;
      }
      return Math.min(low, n - 1);
    };
    return {
      total: table[n],
      offsetOf: (index: number) => table[index],
      indexAt,
      // Last row that starts before `position`.
      endIndex: (position: number) => {
        let low = 0, high = n;
        while (low < high) {
          const mid = (low + high) >> 1;
          if (table[mid] < position) low = mid + 1; else high = mid;
        }
        return low - 1;
      },
    };
  });

  function measure(index: number, key: string | number, size: number) {
    if (!(size >= 0)) return;
    const known = sizes.get(key);
    const est = known === undefined ? estimatedAt(index) : known;
    if (Math.abs(size - est) < 0.5) {
      if (known === undefined) sizes.set(key, size);
      return;
    }
    sizes.set(key, size);
    valid = Math.min(valid, index + 1);
    frame ??= setTimeout(() => { frame = undefined; version++; }, 16);
  }

  const count = $derived(items.length);
  // The overscan rows are not what the user sees first. A list that fills (or fills again after it was empty) mounts the rows that
  // show, and the overscan follows a few frames later: the screen's rows reach the layout before the rows around them do. One frame
  // was not enough on a phone whose cores have clocked down: the overscan's flush (3 ms, 16 nodes) started as soon as the first one
  // ended, ahead of the layout event of the rows that show in the JavaScript thread's queue, and the user's rows waited for it.
  // The wait depends on whether the list has rows, not on how many: a list that keeps growing (a feed that loads more every few frames) must not
  // start the wait again each time, or it would never get its overscan.
  let overscanFrom = $state(false);
  const filled = $derived(count > 0);
  const reach = $derived(overscanFrom ? overscan : 0);
  /** Velocity-derived travel direction (`1` forward, `-1` backward, `0` idle) and speed (dp/ms) for directional fling prefetch. */
  let travelDir = $state<-1 | 0 | 1>(0);
  let travelVelocity = $state(0);
  let lastScrollSample = 0;
  let lastScrollAt = 0;
  let dirResetTimer: ReturnType<typeof setTimeout> | undefined;
  const overscanSplit = $derived(computeOverscanSplit(reach, travelDir, travelVelocity));
  const holdEnabled = $derived(preventBlankFrames ?? recycle);
  let holdGeneration = 0;
  let lastHoldKey = "";
  let pendingPrependDelta = 0;
  let prependTick = $state(0);
  let pendingShiftGuard: PendingShiftGuard | null = null;
  let jumpBand = $state<{ min: number; max: number } | null>(null);
  let jumpBandTimer: ReturnType<typeof setTimeout> | undefined;
  let jumpRequest: { approach: number; target: number } | null = null;
  let jumpTick = $state(0);
  let pinToEnd = false;
  let pinToEndTimer: ReturnType<typeof setTimeout> | undefined;
  let lastPinnedTotal = -1;
  $effect(() => {
    if (useNativeList) return;
    if (!filled) { overscanFrom = false; return; }
    if (overscanFrom) return;
    const scope = globalThis as { requestAnimationFrame?: (callback: () => void) => number; cancelAnimationFrame?: (handle: number) => void };
    const frameRequest = scope.requestAnimationFrame;
    if (!frameRequest) { overscanFrom = true; return; }
    let remaining = OVERSCAN_FRAMES;
    let handle = 0;
    const step = () => {
      if (--remaining > 0) handle = frameRequest(step);
      else overscanFrom = true;
    };
    handle = frameRequest(step);
    return () => scope.cancelAnimationFrame?.(handle);
  });
  const start = $derived(initialScrollIndex ?? 0);
  // Where the window is. Until the jump to `initialScrollIndex` is sent the list is at the top, but the rows that are mounted are the ones around the row it will jump to (with the header's
  // size as it is known by now): the first rows would be mounted at the top and replaced by the ones around the target when it is sent, and a frame at the target would show none.
  const waiting = $derived(initialScrollIndex !== undefined && !initialSent && count > 0);
  const windowAt = $derived.by(() => {
    if (!waiting) return scroll;
    const target = headerSize + layout.offsetOf(Math.max(0, Math.min(count - 1, initialScrollIndex as number)));
    return viewport > 0 ? Math.min(target, reachable()) : target;
  });
  const first = $derived.by(() => {
    if (!viewport) return Math.max(0, Math.min(count - 1, start));
    const anchor = jumpBand ? Math.min(windowAt, jumpBand.min) : windowAt;
    const top = Math.max(0, anchor - headerSize);
    return Math.max(0, Math.min(count - 1, layout.indexAt(top) - overscanSplit.before));
  });
  // Before the first layout the viewport is unknown. A list that says its size in its style gets the rows that fill it (the
  // rows below the fold arrive with the overscan once the layout is known); any other list gets `initialNumToRender` or 10.
  const styleSize = $derived.by(() => {
    const key = horizontal ? "width" : "height";
    let size: number | null = null;
    const visit = (style: unknown) => {
      if (Array.isArray(style)) for (const item of style) visit(item);
      else if (style && typeof style === "object" && typeof (style as Record<string, unknown>)[key] === "number") size = (style as Record<string, number>)[key];
    };
    visit(rest.style);
    return size;
  });
  const firstWindow = $derived(initialNumToRender ?? (styleSize ? Math.max(1, Math.ceil(styleSize / (fixed ? (rowHeight as number) : typeof estimatedRowHeight === "number" ? estimatedRowHeight : 48))) : 10));

  const nativeInitRange = $derived.by(() => {
    if (!useNativeList || count === 0) return { start: 0, end: -1 };
    const win = Math.max(firstWindow, 16);
    if (alignToEnd && initialScrollIndex === undefined) {
      return { start: Math.max(0, count - win), end: count - 1 };
    }
    if (initialScrollIndex !== undefined) {
      const idx = Math.max(0, Math.min(count - 1, initialScrollIndex));
      const s = Math.max(0, idx - Math.floor(win / 2));
      return { start: s, end: Math.min(count - 1, s + win - 1) };
    }
    return { start: 0, end: Math.min(count - 1, win - 1) };
  });
  const nativeFirst = $derived.by(() => {
    if (!useNativeList || count === 0) return 0;
    const r = nativeRange ?? nativeInitRange;
    return Math.max(0, Math.min(count - 1, r.start));
  });
  const nativeLast = $derived.by(() => {
    if (!useNativeList || count === 0) return -1;
    const r = nativeRange ?? nativeInitRange;
    return Math.max(nativeFirst, Math.min(count - 1, r.end));
  });
  const nativeIndices = $derived.by(() => {
    if (!useNativeList || count === 0) return [] as number[];
    const out: number[] = [];
    for (let index = nativeFirst; index <= nativeLast; index++) out.push(index);
    return out;
  });
  function contentAxisPadding(style: unknown, isHoriz: boolean): { start: number; end: number; crossStart: number; crossEnd: number } {
    const flat: Record<string, unknown> = {};
    const walk = (one: unknown) => {
      if (Array.isArray(one)) for (const inner of one) walk(inner);
      else if (one && typeof one === "object") Object.assign(flat, one);
    };
    walk(style);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const padAll = num(flat.padding) ?? 0;
    const padV = num(flat.paddingVertical) ?? padAll;
    const padH = num(flat.paddingHorizontal) ?? padAll;
    const padTop = num(flat.paddingTop) ?? padV;
    const padBottom = num(flat.paddingBottom) ?? padV;
    const padLeft = num(flat.paddingLeft) ?? num(flat.paddingStart) ?? padH;
    const padRight = num(flat.paddingRight) ?? num(flat.paddingEnd) ?? padH;
    return isHoriz
      ? { start: padLeft, end: padRight, crossStart: padTop, crossEnd: padBottom }
      : { start: padTop, end: padBottom, crossStart: padLeft, crossEnd: padRight };
  }

  const nativePadding = $derived(contentAxisPadding(contentContainerStyle, horizontal));
  const nativeEstimatedDp = $derived.by(() => {
    if (rowHeight !== undefined) return rowHeight;
    if (typeof estimatedRowHeight === "number") return estimatedRowHeight;
    return count > 0 ? estimatedRowHeight(items[0], 0) : 72;
  });
  const nativeListConfig = $derived<NativeListConfig>({
    totalCount: count,
    estimatedItemDp: nativeEstimatedDp,
    horizontal,
    alignToEnd,
    maintainVisible: Boolean(maintainVisibleContentPosition),
    showsVerticalScrollIndicator: rest.showsVerticalScrollIndicator,
    showsHorizontalScrollIndicator: rest.showsHorizontalScrollIndicator,
    scrollEnabled: rest.scrollEnabled,
    padStartDp: nativePadding.start,
    padEndDp: nativePadding.end,
    overscan: Math.max(4, overscan),
    initialIndex: initialScrollIndex ?? (alignToEnd && count > 0 ? count - 1 : -1),
  });
  const nativeSlotStyle = $derived<ViewStyle>(
    horizontal
      ? { position: "absolute", left: 0, top: nativePadding.crossStart, bottom: nativePadding.crossEnd }
      : { position: "absolute", top: 0, left: nativePadding.crossStart, right: nativePadding.crossEnd },
  );
  const nativeRowStyle = $derived<ViewStyle>(
    horizontal
      ? { position: "absolute", left: 0, top: nativePadding.crossStart, bottom: nativePadding.crossEnd, ...(rowHeight !== undefined ? { width: rowHeight } : {}) }
      : { position: "absolute", top: 0, left: nativePadding.crossStart, right: nativePadding.crossEnd, ...(rowHeight !== undefined ? { height: rowHeight } : {}) },
  );

  const last = $derived.by(() => {
    if (!viewport) return Math.min(count - 1, first + firstWindow - 1);
    const anchor = jumpBand ? Math.max(windowAt, jumpBand.max) : windowAt;
    const bottom = Math.max(0, anchor - headerSize) + viewport;
    return Math.min(count - 1, layout.endIndex(bottom) + overscanSplit.after);
  });
  const indices = $derived.by(() => {
    const out: number[] = [];
    for (let index = first; index <= last; index++) out.push(index);
    return out;
  });

  // The rows of a list whose rows all have one size, each with its key and the style of its wrapper made once and kept while the key and the
  // placement hold: the block that renders them reads a member of its item where it called `keyAt` and `wrapperStyle` for every row (a derived
  // and its bookkeeping per row), and a row whose index did not move keeps the style object its effect already set. Plain bookkeeping, never rendered.
  type Described = { index: number; key: string | number; style: ViewStyle; place: unknown };
  let described = new Map<number, Described>();
  const fixedRows = $derived.by(() => {
    const place = placeFixed;
    if (!place) return [];
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping of this derived, read and written only here, never rendered
    const next = new Map<number, Described>();
    const out: Described[] = [];
    for (const index of indices) {
      const key = keyAt(index);
      let row = described.get(index);
      if (!row || row.key !== key || row.place !== place) row = { index, key, style: place(index), place };
      next.set(index, row);
      out.push(row);
    }
    described = next;
    return out;
  });

  // Recycle pool: pin slots whose index stays in [first, last], recycle newly-freed slots directly
  // within matching `itemType` pools (zero unmount/mount churn even when windowSize < poolSize).
  let prevSlots: RecycleSlot[] = [];
  const slotMap = $derived.by(() => {
    if (!recycle) {
      prevSlots = [];
      return [] as RecycleSlot[];
    }
    const winFirst = useNativeList ? nativeFirst : first;
    const winLast = useNativeList ? nativeLast : last;
    const minPool = fixed && viewport ? Math.min(count, Math.ceil(viewport / (rowHeight as number)) + 1 + 2 * overscan) : 0;
    const typeAt = itemType ? (idx: number) => itemType(items[idx], idx) : undefined;
    const next = assignRecycleSlots(prevSlots, winFirst, winLast, count, minPool, typeAt);
    prevSlots = next;
    return next;
  });
  const poolSize = $derived(slotMap.length);
  const slots = $derived(recycle ? Array.from({ length: poolSize }, (_, slot) => slot) : []);
  function indexOfSlot(slot: number) {
    return slotMap[slot]?.index ?? -1;
  }

  // Rows that all have one size are placed by index times that size, which needs nothing of the item table: one derived for the list that
  // every row asks once (a row used to read six signals for the same answer), and a list that grows leaves the rows it has alone.
  const placeFixed = $derived.by(() => {
    if (rowHeight === undefined) return null;
    const size = rowHeight;
    return horizontal
      ? (index: number): ViewStyle => ({ position: "absolute", left: index * size, top: 0, bottom: 0, width: size })
      : (index: number): ViewStyle => ({ position: "absolute", top: index * size, left: 0, right: 0, height: size });
  });
  function wrapperStyle(index: number): ViewStyle {
    const place = placeFixed;
    if (place) return place(index);
    const size = fixed || !measured ? sizeAt(index) : undefined;
    return horizontal
      ? { position: "absolute", left: layout.offsetOf(index), top: 0, bottom: 0, width: size }
      : { position: "absolute", top: layout.offsetOf(index), left: 0, right: 0, height: size };
  }
  const hiddenStyle: ViewStyle = { display: "none" };
  const spacerStyle = $derived(horizontal ? { width: layout.total } : { height: layout.total });
  const contentStyle = $derived(horizontal ? [{ flexDirection: "row" } as ViewStyle, contentContainerStyle] : contentContainerStyle);

  // Cache per-row and per-slot onLayout prop objects so window/layout ticks don't emit redundant updates.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive prop identity cache
  const rowPropsCache = new Map<string | number, { index: number; props: { onLayout: (event: LayoutChangeEvent) => void } }>();
  function rowProps(index: number, key: string | number) {
    let entry = rowPropsCache.get(key);
    if (!entry) {
      const box = {
        index,
        props: {
          onLayout: (event: LayoutChangeEvent) => {
            const { width, height } = event.nativeEvent.layout;
            measure(box.index, key, horizontal ? width : height);
          },
        },
      };
      rowPropsCache.set(key, box);
      entry = box;
    } else {
      entry.index = index;
    }
    return entry.props;
  }
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive prop identity cache
  const slotPropsCache = new Map<number, { onLayout: (event: LayoutChangeEvent) => void }>();
  function slotProps(slot: number) {
    let cached = slotPropsCache.get(slot);
    if (!cached) {
      cached = {
        onLayout: (event: LayoutChangeEvent) => {
          const index = indexOfSlot(slot);
          if (index < 0) return;
          const { width, height } = event.nativeEvent.layout;
          measure(index, keyAt(index), horizontal ? width : height);
        },
      };
      slotPropsCache.set(slot, cached);
    }
    return cached;
  }

  function checkEnd() {
    // Not while the jump waits: the list is at 0 until it is sent, and what is at the end of a list that is about to be somewhere else is not what the app asked about.
    if (!onEndReached || !viewport || !count || (firedFor === count && firedForItems === items) || waiting) return;
    const remaining = headerSize + layout.total - (scroll + viewport);
    if (remaining <= onEndReachedThreshold * viewport) {
      firedFor = count;
      firedForItems = items;
      onEndReached();
    }
  }

  // Viewability: debounced, relative to the current window.
  let viewable = new Map<string | number, ViewToken<T>>();
  let viewableTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleViewable() {
    if (!onViewableItemsChanged || viewableTimer) return;
    viewableTimer = setTimeout(() => {
      viewableTimer = undefined;
      const handler = onViewableItemsChanged;
      // Not while the jump waits either: the rows at the top are not the ones the list is about to show, and reporting them would be an impression the user never had. The scroll the jump makes reports, and the jump asks for both itself when it goes (`sendInitial`), for the day it moves nothing.
      if (!handler || !viewport || waiting) return;
      const percent = (viewabilityConfig?.itemVisiblePercentThreshold ?? 50) / 100;
      const top = Math.max(0, scroll - headerSize);
      const bottom = top + viewport;
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain bookkeeping, never rendered
      const now = new Map<string | number, ViewToken<T>>();
      if (count) {
        for (let index = Math.max(0, layout.indexAt(top)); index < count; index++) {
          const begin = layout.offsetOf(index);
          if (begin >= bottom) break;
          const size = sizeAt(index);
          const shown = Math.min(bottom, begin + size) - Math.max(top, begin);
          if (shown > 0 && shown >= Math.min(size, viewport) * percent) {
            const key = keyAt(index);
            now.set(key, { item: items[index], key, index, isViewable: true });
          }
        }
      }
      const changed: ViewToken<T>[] = [];
      for (const [key, token] of now) if (!viewable.has(key)) changed.push(token);
      for (const [key, token] of viewable) if (!now.has(key)) changed.push({ ...token, isViewable: false });
      viewable = now;
      if (changed.length) handler({ viewableItems: [...now.values()], changed });
    }, 50);
  }
  onDestroy(() => {
    clearTimeout(viewableTimer); clearTimeout(frame); clearTimeout(fallback); clearTimeout(dirResetTimer);
    clearTimeout(jumpBandTimer); clearTimeout(pinToEndTimer);
    if (!useNativeList && scroller?.tag) clearNativeViewportHold(scroller.tag);
  });
  // Re-evaluate once heights or items change under a stationary viewport.
  $effect(() => { if (useNativeList) return; void layout; void count; untrack(scheduleViewable); });

  // Apply prepend / header-shift offset AFTER template effects resize the spacer & shift row wrappers,
  // and BEFORE `setNativeViewportHold` submits updated bounds, so `DirectHost` flushes `Transaction.Mount`
  // + `adjustScrollOffset` atomically in ONE UI-thread Looper message while preserving fling velocity.
  $effect(() => {
    if (useNativeList) return;
    void prependTick;
    const delta = pendingPrependDelta;
    if (delta === 0) return;
    pendingPrependDelta = 0;
    untrack(() => whenReady(() => adjustScrollOffset(delta)));
  });

  // Execute long animated jump AFTER template effects mount the destination + approach band rows,
  // snapping atomically to `approach` alongside `Transaction.Mount` before gliding smoothly to `target`.
  $effect(() => {
    if (useNativeList) return;
    void jumpTick;
    const req = jumpRequest;
    if (!req) return;
    jumpRequest = null;
    untrack(() => {
      whenReady(() => {
        dispatchScrollTo(req.approach, false);
        dispatchScrollTo(req.target, true);
      });
    });
  });

  // Keep `scrollToEnd` pinned to the exact measured bottom when destination rows measure taller than estimates.
  $effect(() => {
    if (useNativeList) return;
    const currentEndExtent = layout.total + footerSize;
    if (!pinToEnd || jumpRequest !== null) return;
    if (currentEndExtent <= lastPinnedTotal + 0.5) return;
    lastPinnedTotal = currentEndExtent;
    clearTimeout(pinToEndTimer);
    pinToEndTimer = setTimeout(() => { pinToEnd = false; pinToEndTimer = undefined; }, 450);
    untrack(() => {
      const endOffset = reachable();
      scroll = endOffset;
      lastScrollSample = endOffset;
      const stillGliding = jumpBand !== null;
      whenReady(() => dispatchScrollTo(endOffset, stillGliding));
    });
  });

  // Push committed window bounds to native ScrollView viewport-hold after each window/layout commit.
  $effect(() => {
    if (useNativeList) return;
    const enabled = holdEnabled;
    const tag = scrollerTag;
    const isHoriz = horizontal;
    const contentStart = headerSize + Math.max(0, contentAxisPadding(contentContainerStyle, isHoriz).start);
    const bounds = computeViewportHoldBounds({
      enabled,
      waiting,
      count,
      viewport,
      reach,
      headerSize: contentStart,
      first,
      last,
      firstOffset: count > 0 ? layout.offsetOf(first) : 0,
      lastEndOffset: count > 0 && last >= first ? layout.offsetOf(last) + sizeAt(last) : 0,
    });
    if (tag <= 0) return;
    if (!bounds.active) {
      if (lastHoldKey !== "") {
        lastHoldKey = "";
        clearNativeViewportHold(tag);
      }
      return;
    }
    const key = `${tag}:${Math.round(bounds.minOffsetDp)}:${Math.round(bounds.maxOffsetDp)}:${isHoriz ? 1 : 0}`;
    if (key === lastHoldKey) return;
    lastHoldKey = key;
    holdGeneration++;
    setNativeViewportHold(tag, bounds.minOffsetDp, bounds.maxOffsetDp, holdGeneration, isHoriz);
  });

  function handleScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize } = event.nativeEvent;
    const nowMs = performance.now();
    if (pendingShiftGuard) {
      const eventExtent = contentSize ? (horizontal ? contentSize.width : contentSize.height) : 0;
      const decision = reconcilePrependScrollEvent(pendingShiftGuard, eventExtent, nowMs);
      if (decision.clearGuard) pendingShiftGuard = null;
      if (!decision.accept) return;
    }
    const nextPos = horizontal ? contentOffset.x : contentOffset.y;
    if (lastScrollAt > 0) {
      const dt = nowMs - lastScrollAt;
      const delta = nextPos - lastScrollSample;
      // Bias overscan ahead of travel only during sustained fast flings (>= 0.6 dp/ms) so stationary/step scrolling stays symmetric.
      const speed = dt > 0 ? Math.abs(delta) / dt : 0;
      if (dt > 0 && dt < 120 && speed >= 0.6) {
        const nextDir: -1 | 1 = delta > 0 ? 1 : -1;
        if (travelDir !== nextDir) travelDir = nextDir;
        travelVelocity = speed;
        clearTimeout(dirResetTimer);
        dirResetTimer = setTimeout(() => { travelDir = 0; travelVelocity = 0; }, 180);
      } else if (dt >= 120 && travelDir !== 0) {
        travelDir = 0;
        travelVelocity = 0;
      }
    }
    lastScrollSample = nextPos;
    lastScrollAt = nowMs;
    scroll = nextPos;
    checkEnd();
    scheduleViewable();
    onScroll?.(event);
  }

  // `initialScrollIndex` is the header's size plus the row's offset, scrolled to once the content it is in has been laid out, as React Native's list does (`_maybeScrollToInitialScrollIndex`, on
  // the first size of the content): the list's first layout, the header's first layout (it can come after the list's: Yoga's results put an ancestor ahead of a descendant), and the spacer's
  // layout at the size the rows ask for. That last is what has the rows in the platform's content: a list that loads gets its rows in a commit that comes after the effect that sees them, a scroll sent
  // from the effect goes out ahead of that commit, and Android's scroll view moves no further than the content it has (0 for an empty one). Once: rows that arrive in chunks are scrolled to at the
  // first, as far as they go (React Native's does one scroll too, to the end when the index is past the rows).
  let appAsked = false;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  /** The number of rows the fallback's wait was started for: rows that come or go while it waits are new content to wait for, and the wait starts again. */
  let fallbackFor = 0;
  /** How long the jump waits for the spacer's layout once the list, the header and the rows are there, before it goes anyway: the platform clamps a scroll to the content it has, so this is no worse than a jump with no wait. */
  const SPACER_WAIT_MS = 1000;
  /** The sum of the numeric padding of a content container style at the two ends of the axis: the content the platform scrolls holds it too. A value that is not a number (a percentage) counts for none. */
  function axisPadding(style: unknown): number {
    const pad = contentAxisPadding(style, horizontal);
    return pad.start + pad.end;
  }
  /** The inset after the content that the platform scrolls into: `contentInset` is iOS's; Android's scroll view has none, so it is not counted there. */
  function insetAfter(): number {
    if (Platform.OS !== "ios") return 0;
    const inset = (rest as { contentInset?: { right?: number; bottom?: number } }).contentInset;
    return (horizontal ? inset?.right : inset?.bottom) ?? 0;
  }
  /**
   * The largest offset the platform scrolls to along the list's axis, from what the list has measured: the content (the container's padding, the header, the rows, the footer) and the inset after it, less the
   * viewport. A scroll past it lands there, and when that is where the scroll view already is, nothing moved and no scroll event comes to say so. Never more than the platform's (the footer is 0 until it is
   * laid out, a padding that is not a number counts for none, an inset the platform adds by itself is not known), so the list is never taken for further than it is: a lower value is put right by the event of the scroll.
   */
  function reachable(): number {
    return Math.max(0, axisPadding(contentContainerStyle) + headerSize + layout.total + footerSize + insetAfter() - viewport);
  }
  function sendInitial(force = false) {
    if (initialSent) return;
    // No rows: nothing to wait for (the platform clamps a scroll to 0 in an empty content), and a wait that was started for rows that are gone must not end into the rows that come next, before their layout.
    if (!count) { clearTimeout(fallback); fallback = undefined; return; }
    if (!laidOut) return;
    // The app scrolled the list itself before this one went: that is the last word (`scrollToOffset`, `scrollToIndex`), and the window follows what the list does from here.
    // No index at the first layout with rows: a later one (a prop that changes) is not a jump to make when the list grows.
    if (appAsked || initialScrollIndex === undefined) { clearTimeout(fallback); fallback = undefined; initialSent = true; checkEnd(); scheduleViewable(); return; }
    if (header && !headerSeen) return;
    if (!force && spacerSize + 0.5 < layout.total) {
      // The spacer's layout at the size the rows ask for has not come. It does with the commit that has the rows; this is for the day it does not (no event for a size the platform thinks it had).
      if (fallback && fallbackFor !== count) { clearTimeout(fallback); fallback = undefined; }
      fallbackFor = count;
      fallback ??= setTimeout(() => { fallback = undefined; untrack(() => sendInitial(true)); }, SPACER_WAIT_MS);
      return;
    }
    clearTimeout(fallback);
    fallback = undefined;
    initialSent = true;
    const target = headerSize + layout.offsetOf(Math.max(0, Math.min(count - 1, initialScrollIndex)));
    // The window is where the scroll view will be, not where it was asked to go: a jump that the content does not let move (it fits, or the row is in the last page) is followed by no scroll event to say so.
    scroll = Math.min(target, reachable());
    whenReady(() => scrollTo(target, false));
    // The list was not asked about its end or its rows while it waited, and a jump that moves nothing (a first page that fits, an index that is clamped to 0) is followed by no scroll event to ask on: the answer is due now.
    checkEnd();
    scheduleViewable();
  }
  $effect(() => { if (useNativeList) return; void count; untrack(() => sendInitial()); });
  // The header goes (or comes): the jump and a request for a row stop waiting for a first layout of it that will not come, and the size it had is gone with it.
  $effect(() => {
    if (useNativeList || header) return;
    untrack(() => {
      headerSize = 0;
      headerSeen = false;
      sendInitial();
      sendPendingScroll();
    });
  });

  $effect(() => {
    if (useNativeList || footer) return;
    untrack(() => { footerSize = 0; });
  });
  // `ScrollView` wraps `native-scroll`, which does not synthesize React Native's `onContentSizeChange`;
  // emit it directly from the list's known header + items + footer + padding content extent.
  let lastContentW = -1;
  let lastContentH = -1;
  $effect(() => {
    if (useNativeList) return;
    const cb = onContentSizeChange;
    if (!cb) return;
    const main = axisPadding(contentContainerStyle) + headerSize + layout.total + footerSize;
    const w = horizontal ? main : viewportCross;
    const h = horizontal ? viewportCross : main;
    if (w === lastContentW && h === lastContentH) return;
    lastContentW = w;
    lastContentH = h;
    untrack(() => cb(w, h));
  });

  function handleSpacerLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    spacerSize = horizontal ? width : height;
    sendInitial();
  }
  // Only while the jump waits for it: a list that is not scrolled to a row asks for no layout events of its spacer.
  const spacerProps = { onLayout: handleSpacerLayout };

  function handleNativeLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    viewport = horizontal ? width : height;
    viewportCross = horizontal ? height : width;
    laidOut = true;
    sendPendingScroll();
    onLayout?.(event);
  }

  function handleListRange(event: NativeListRangeEvent) {
    const ev = event.nativeEvent;
    // Drop stale pre-prepend / pre-filter events that were already queued before a dataset length change committed.
    if (typeof ev.totalCount === "number" && ev.totalCount !== count) return;
    nativeAtEnd = ev.isAtEnd;
    if (ev.viewport > 0) viewport = ev.viewport;
    if (count === 0 || ev.reqEnd < ev.reqStart) {
      if (nativeRange !== null) nativeRange = null;
    } else {
      const s = Math.max(0, Math.min(count - 1, ev.reqStart));
      const e = Math.max(s, Math.min(count - 1, ev.reqEnd));
      if (!nativeRange || nativeRange.start !== s || nativeRange.end !== e) {
        nativeRange = { start: s, end: e };
      }
    }
    if (onContentSizeChange && ev.contentExtent > 0) {
      const w = horizontal ? ev.contentExtent : viewportCross;
      const h = horizontal ? viewportCross : ev.contentExtent;
      if (Math.abs(w - lastContentW) >= 0.5 || Math.abs(h - lastContentH) >= 0.5) {
        lastContentW = w;
        lastContentH = h;
        onContentSizeChange(w, h);
      }
    }
    if (onEndReached && count > 0 && ev.lastVisible >= 0 && !(firedFor === count && firedForItems === items)) {
      const remaining = ev.contentExtent - (ev.scrollOffset + ev.viewport);
      if (remaining <= onEndReachedThreshold * Math.max(1, ev.viewport) || ev.lastVisible >= count - 1) {
        firedFor = count;
        firedForItems = items;
        onEndReached();
      }
    }
    if (onViewableItemsChanged && count > 0 && ev.firstVisible >= 0 && ev.lastVisible >= ev.firstVisible) {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- transient viewability diff set, never rendered
      const now = new Map<string | number, ViewToken<T>>();
      const lo = Math.max(0, Math.min(count - 1, ev.firstVisible));
      const hi = Math.max(lo, Math.min(count - 1, ev.lastVisible));
      for (let i = lo; i <= hi; i++) {
        const key = keyAt(i);
        now.set(key, { item: items[i], key, index: i, isViewable: true });
      }
      const changed: ViewToken<T>[] = [];
      for (const [key, token] of now) if (!viewable.has(key)) changed.push(token);
      for (const [key, token] of viewable) if (!now.has(key)) changed.push({ ...token, isViewable: false });
      viewable = now;
      if (changed.length) onViewableItemsChanged({ viewableItems: [...now.values()], changed });
    }
  }

  function handleLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    viewport = horizontal ? width : height;
    viewportCross = horizontal ? height : width;
    laidOut = true;
    // Every layout, not the first alone: a wake-up that was not enough then (the header was not seen, the rows were not there) may be now.
    sendInitial();
    sendPendingScroll();
    checkEnd();
    scheduleViewable();
    onLayout?.(event);
  }

  function handleHeaderLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    const nextHeader = horizontal ? width : height;
    const prevHeader = headerSize;
    const wasSeen = headerSeen;
    headerSize = nextHeader;
    headerSeen = true;
    if (maintainVisibleContentPosition && wasSeen && !waiting) {
      const headerDelta = nextHeader - prevHeader;
      if (Math.abs(headerDelta) >= 1 && scroll > Math.max(prevHeader, 1)) {
        const nextScroll = Math.max(0, scroll + headerDelta);
        scroll = nextScroll;
        lastScrollSample += headerDelta;
        if (headerDelta > 0) {
          const postExtent = axisPadding(contentContainerStyle) + nextHeader + layout.total + footerSize;
          pendingShiftGuard = armPrependShiftGuard(pendingShiftGuard, headerDelta, postExtent, performance.now());
        }
        pendingPrependDelta += headerDelta;
        prependTick++;
      }
    }
    sendInitial();
    sendPendingScroll();
  }

  const headerProps = { onLayout: handleHeaderLayout };
  // The footer's size is wanted for the clamp of the jump only: it is asked for while the jump waits, and the jump does not wait for it.
  const footerProps = { onLayout: (event: LayoutChangeEvent) => { const { width, height } = event.nativeEvent.layout; footerSize = horizontal ? width : height; } };

  function handleRef(instance: NativeScrollView | null) {
    scroller = instance as unknown as Scroller | null;
    scrollerTag = scroller?.tag ?? 0;
    sendPendingScroll();
    ref?.(instance);
  }

  // A scroll asked for before the scroll view is bound and has its first layout (a page that scrolls its list in the effect that runs as the list
  // mounts) reaches nothing: the command goes to no view, or to one with no content to scroll. The last such request is kept and sent when both are there; a request for a row also waits for the header,
  // whose size is part of the row's place (`needsHeader`).
  let pendingScroll: { send: () => void; needsHeader: boolean } | null = null;
  const ready = (needsHeader: boolean) => scroller !== null && laidOut && (!needsHeader || !header || headerSeen);
  function whenReady(send: () => void, needsHeader = false) {
    if (ready(needsHeader)) send();
    else pendingScroll = { send, needsHeader };
  }
  function sendPendingScroll() {
    if (!pendingScroll || !ready(pendingScroll.needsHeader)) return;
    const { send } = pendingScroll;
    pendingScroll = null;
    send();
  }
  function clearJumpState() {
    pinToEnd = false;
    clearTimeout(pinToEndTimer);
    pinToEndTimer = undefined;
    jumpRequest = null;
    if (jumpBand !== null) jumpBand = null;
    clearTimeout(jumpBandTimer);
    jumpBandTimer = undefined;
  }
  function handleScrollBeginDrag(event: NativeSyntheticEvent<NativeScrollEvent>) {
    clearJumpState();
    onScrollBeginDrag?.(event);
  }
  function dispatchScrollTo(position: number, animated: boolean) {
    if (scroller?.tag) {
      lastHoldKey = "";
      clearNativeViewportHold(scroller.tag);
    }
    const x = horizontal ? position : 0;
    const y = horizontal ? 0 : position;
    scroller?.dispatchCommand("scrollTo", [x, y, animated]);
  }
  function adjustScrollOffset(delta: number) {
    if (delta === 0) return;
    if (Platform.OS === "android") {
      const dx = horizontal ? delta : 0;
      const dy = horizontal ? 0 : delta;
      scroller?.dispatchCommand("adjustScrollOffset", [dx, dy]);
      return;
    }
    dispatchScrollTo(Math.max(0, scroll), false);
  }
  function scrollTo(position: number, animated: boolean) {
    const clampedTarget = viewport > 0 ? Math.min(position, reachable()) : position;
    const approach = animated ? computeAnimatedJumpApproach(scroll, clampedTarget, viewport) : null;
    if (approach !== null) {
      jumpRequest = { approach, target: position };
      queueMicrotask(() => {
        const req = jumpRequest;
        if (!req) return;
        scroll = clampedTarget;
        lastScrollSample = clampedTarget;
        jumpBand = { min: Math.min(req.approach, clampedTarget), max: Math.max(req.approach, clampedTarget) };
        clearTimeout(jumpBandTimer);
        jumpBandTimer = setTimeout(() => { jumpBand = null; jumpBandTimer = undefined; }, 400);
        jumpTick++;
      });
      return;
    }
    dispatchScrollTo(position, animated);
  }

  // Commands, not reads: called from an effect they must not subscribe it to the list's own state (the window, the row sizes, the header), and from anywhere, a derived included, so they write no state: the
  // request is kept in plain fields, and what the window follows (`initialSent`, state) is let go of by a microtask, which is where a write is allowed.
  // A request of the app is the last word, also over `initialScrollIndex` when that one still waits for the header or the rows.
  function takeOver() {
    appAsked = true;
    if (!initialSent) queueMicrotask(() => { if (!initialSent) initialSent = true; });
  }
  export function scrollToOffset(offset: number, animated = true) {
    if (useNativeList) {
      untrack(() => {
        const clamped = Math.max(0, offset);
        if (clamped <= 0 && count > 0) {
          nativeRange = { start: 0, end: Math.min(count - 1, Math.max(firstWindow, 16) + overscan) };
          nativeAtEnd = false;
        }
        const send = () => scroller?.dispatchCommand("scrollTo", [horizontal ? clamped : 0, horizontal ? 0 : clamped, animated]);
        if (scroller) send(); else pendingScroll = { send, needsHeader: false };
      });
      return;
    }
    untrack(() => { clearJumpState(); takeOver(); whenReady(() => scrollTo(Math.max(0, offset), animated)); });
  }
  export function scrollToEnd(animated = true) {
    if (useNativeList) {
      untrack(() => {
        if (count > 0) {
          nativeRange = { start: Math.max(0, count - Math.max(firstWindow, 16) - overscan), end: count - 1 };
          nativeAtEnd = true;
        }
        const send = () => scroller?.dispatchCommand("scrollToEnd", [animated]);
        if (scroller) send(); else pendingScroll = { send, needsHeader: false };
      });
      return;
    }
    untrack(() => {
      takeOver();
      pinToEnd = true;
      lastPinnedTotal = layout.total + footerSize;
      clearTimeout(pinToEndTimer);
      pinToEndTimer = setTimeout(() => { pinToEnd = false; pinToEndTimer = undefined; }, 750);
      whenReady(() => scrollTo(reachable(), animated), true);
    });
  }

  let prevFirstKey: string | number | undefined;
  let prevLength = 0;
  $effect.pre(() => {
    const n = items.length;
    const firstKey = n > 0 ? keyAt(0) : undefined;
    if (useNativeList) {
      if (prevLength === 0 && n > 0) {
        nativeRange = null;
        nativeAtEnd = alignToEnd;
      } else if (maintainVisibleContentPosition && prevFirstKey !== undefined && n > prevLength && firstKey !== prevFirstKey) {
        const shiftLimit = Math.min(n, n - prevLength + 2);
        for (let i = 1; i < shiftLimit; i++) {
          if (keyAt(i) === prevFirstKey) {
            if (recycle && prevSlots.length > 0) {
              prevSlots = shiftRecycleSlotsForPrepend(prevSlots, i, n);
            }
            const curRange = untrack(() => nativeRange);
            if (curRange !== null) {
              nativeRange = {
                start: Math.min(n - 1, curRange.start + i),
                end: Math.min(n - 1, curRange.end + i),
              };
            }
            break;
          }
        }
      } else if (alignToEnd && nativeAtEnd && n > prevLength && firstKey === prevFirstKey) {
        const curRange = untrack(() => nativeRange);
        if (curRange !== null) {
          const win = Math.max(firstWindow, 16);
          nativeRange = {
            start: Math.max(0, Math.min(curRange.start, n - win)),
            end: n - 1,
          };
        }
      } else if (n > 0) {
        const curRange = untrack(() => nativeRange);
        if (curRange !== null && curRange.start >= n) {
          nativeRange = null;
        }
      }
      prevFirstKey = firstKey;
      prevLength = n;
      return;
    }
    if (maintainVisibleContentPosition && prevFirstKey !== undefined && n > prevLength && firstKey !== prevFirstKey) {
      const shiftLimit = Math.min(n, n - prevLength + 2);
      for (let i = 1; i < shiftLimit; i++) {
        if (keyAt(i) === prevFirstKey) {
          if (recycle && prevSlots.length > 0) {
            prevSlots = shiftRecycleSlotsForPrepend(prevSlots, i, n);
          }
          const delta = untrack(() => layout.offsetOf(i));
          if (delta > 0) {
            const nextScroll = untrack(() => scroll) + delta;
            scroll = nextScroll;
            lastScrollSample += delta;
            const postExtent = untrack(() => axisPadding(contentContainerStyle) + headerSize + layout.total + footerSize);
            pendingShiftGuard = armPrependShiftGuard(pendingShiftGuard, delta, postExtent, performance.now());
            pendingPrependDelta += delta;
            prependTick++;
          }
          break;
        }
      }
    }
    prevFirstKey = firstKey;
    prevLength = n;
  });

  export function scrollToIndex(index: number, animated = true, viewPosition = 0) {
    if (useNativeList) {
      untrack(() => {
        if (count === 0) return;
        const clamped = Math.max(0, Math.min(count - 1, index));
        const win = Math.max(firstWindow, 16);
        nativeRange = {
          start: Math.max(0, clamped - Math.floor(win / 2) - overscan),
          end: Math.min(count - 1, clamped + Math.ceil(win / 2) + overscan),
        };
        nativeAtEnd = alignToEnd && clamped === count - 1 && viewPosition >= 0.9;
        const send = () => scroller?.dispatchCommand("scrollToIndex", [clamped, viewPosition, animated]);
        if (scroller) send(); else pendingScroll = { send, needsHeader: false };
      });
      return;
    }
    untrack(() => {
      clearJumpState();
      takeOver();
      whenReady(() => {
        if (count === 0) return;
        const clamped = Math.max(0, Math.min(count - 1, index));
        const itemOffset = headerSize + layout.offsetOf(clamped);
        const itemSize = sizeAt(clamped);
        const alignOffset = viewPosition > 0 && viewport > 0 ? Math.max(0, viewport - itemSize) * viewPosition : 0;
        scrollTo(Math.max(0, itemOffset - alignOffset), animated);
      }, true);
    });
  }
</script>

{#if useNativeList}
  <native-list
    nativeProps={resolveNativeListProps({
      ...rest,
      listConfig: nativeListConfig,
      onListRange: handleListRange,
      onScroll,
      onScrollBeginDrag,
      onLayout: handleNativeLayout,
      ref: handleRef,
    })}
  >
    {#if header}
      <native-view nativeStyle={nativeSlotStyle} listItem={HEADER_META}>
        {@render header()}
      </native-view>
    {/if}
    {#if recycle}
      {#each slots as slot (slot)}
        {@const index = indexOfSlot(slot)}
        <native-view
          nativeStyle={index < 0 ? hiddenStyle : nativeRowStyle}
          listItem={index >= 0 ? listItemMeta(index, String(keyAt(index))) : HIDDEN_META}
        >
          {#if index >= 0}{@render row(items[index], index)}{/if}
        </native-view>
      {/each}
    {:else}
      {#each nativeIndices as index (keyAt(index))}
        <native-view
          nativeStyle={nativeRowStyle}
          listItem={listItemMeta(index, String(keyAt(index)))}
        >
          {@render row(items[index], index)}
        </native-view>
      {/each}
    {/if}
    {#if count === 0 && empty}
      <native-view nativeStyle={nativeSlotStyle} listItem={EMPTY_META}>
        {@render empty()}
      </native-view>
    {/if}
    {#if footer}
      <native-view nativeStyle={nativeSlotStyle} listItem={FOOTER_META}>
        {@render footer()}
      </native-view>
    {/if}
  </native-list>
{:else}
<ScrollView {...rest} {horizontal} {scrollEventThrottle} maintainVisibleContentPosition={typeof maintainVisibleContentPosition === "object" ? maintainVisibleContentPosition : undefined} contentContainerStyle={contentStyle} onScroll={handleScroll} onScrollBeginDrag={handleScrollBeginDrag} onLayout={handleLayout} ref={handleRef}>
  {#if header}<native-view nativeProps={headerProps}>{@render header()}</native-view>{/if}
  <native-view nativeStyle={spacerStyle} nativeProps={initialScrollIndex !== undefined && !initialSent ? spacerProps : undefined}>
    {#if recycle}
      {#each slots as slot (slot)}
        {@const index = indexOfSlot(slot)}
        <native-view nativeStyle={index < 0 ? hiddenStyle : wrapperStyle(index)} nativeProps={measured ? slotProps(slot) : undefined}>
          {#if index >= 0}{@render row(items[index], index)}{/if}
        </native-view>
      {/each}
    {:else}
      {#if measured}
        {#each indices as index (keyAt(index))}
          <native-view nativeStyle={wrapperStyle(index)} nativeProps={rowProps(index, keyAt(index))}>
            {@render row(items[index], index)}
          </native-view>
        {/each}
      {:else if fixed}
        <!-- Rows of one size are described once (key and wrapper style), so the block reads a member of its item where it used to call. -->
        {#each fixedRows as described (described.key)}
          <native-view nativeStyle={described.style}>
            {@render row(items[described.index], described.index)}
          </native-view>
        {/each}
      {:else}
        <!-- Rows of known size need no layout report, and a wrapper without `nativeProps` is one attribute effect cheaper. -->
        {#each indices as index (keyAt(index))}
          <native-view nativeStyle={wrapperStyle(index)}>
            {@render row(items[index], index)}
          </native-view>
        {/each}
      {/if}
    {/if}
  </native-view>
  {#if count === 0 && empty}<native-view>{@render empty()}</native-view>{/if}
  {#if footer}<native-view nativeProps={onContentSizeChange || (initialScrollIndex !== undefined && !initialSent) ? footerProps : undefined}>{@render footer()}</native-view>{/if}
</ScrollView>
{/if}

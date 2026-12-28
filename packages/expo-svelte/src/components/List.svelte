<script lang="ts" generics="T">
  import { untrack, type Snippet } from "svelte";
  import type { NativeListConfig, NativeListItemMeta, NativeListRangeEvent } from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ScrollViewInstance as NativeScrollView, ScrollViewProps, ViewStyle, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
  import { assignRecycleSlots, shiftRecycleSlotsForPrepend, type RecycleSlot } from "../list-recycle.ts";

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
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- API compat: native `<native-list>` always clamps edges
    preventBlankFrames: _preventBlankFrames,
    itemType,
    onEndReached,
    onEndReachedThreshold = 0.5,
    onViewableItemsChanged,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- API compat
    viewabilityConfig: _viewabilityConfig,
    horizontal = false,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- API compat: native list emits throttled range events
    scrollEventThrottle: _scrollEventThrottle = 16,
    contentContainerStyle,
    onContentSizeChange,
    onScroll,
    onScrollBeginDrag,
    onLayout,
    ref,
    ...rest
  }: Omit<ScrollViewProps, "children" | "horizontal" | "onContentSizeChange" | "onScroll" | "onScrollBeginDrag" | "onLayout" | "ref" | "maintainVisibleContentPosition"> & ClassProps & {
    items: readonly T[];
    /** Fixed size of every row along the scroll axis, in dp (height, or width when `horizontal`). Omit to measure rows. */
    rowHeight?: number;
    /** Size assumed for a row until it has been measured (default 48), or a per-item estimator. */
    estimatedRowHeight?: number | ((item: T, index: number) => number);
    /** Precomputed row sizes applied directly to each row wrapper's axis dimension. */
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
    /** Row scrolled to when the first layout arrives; a list with no rows yet jumps to it when they arrive. */
    initialScrollIndex?: number;
    /** Bottom-anchored chat layout: starts pinned to the latest item, clamps short lists to top, and keeps bottom pinned on new items or keyboard rise. */
    alignToEnd?: boolean;
    /** Keep the currently visible row anchored when older rows are prepended at index 0. */
    maintainVisibleContentPosition?: boolean | ScrollViewProps["maintainVisibleContentPosition"];
    /** Keep a fixed pool of wrapper nodes and re-target them by index instead of mounting rows. */
    recycle?: boolean;
    /** Deprecated compatibility flag: native `<native-list>` (`ListAnchorCore.h`) always prevents blank frames via edge clamping. */
    preventBlankFrames?: boolean;
    /** Optional row type classifier for heterogeneous recycled lists: slots only recycle within the same type. */
    itemType?: (item: T, index: number) => string | number;
    onEndReached?: () => void;
    /** Distance from the end that triggers `onEndReached`, as a fraction of the viewport. */
    onEndReachedThreshold?: number;
    /** Fires with the rows that entered or left the visible viewport. */
    onViewableItemsChanged?: (info: { viewableItems: ViewToken<T>[]; changed: ViewToken<T>[] }) => void;
    viewabilityConfig?: { itemVisiblePercentThreshold?: number; minimumViewTime?: number };
    horizontal?: boolean;
    onContentSizeChange?: (width: number, height: number) => void;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onScrollBeginDrag?: ScrollViewProps["onScrollBeginDrag"];
    onLayout?: (event: LayoutChangeEvent) => void;
    ref?: (instance: NativeScrollView | null) => void;
  } = $props();

  const resolveNativeListProps = createNativeProps();

  const HEADER_META: NativeListItemMeta = { role: 1, index: -1, key: "__header" };
  const FOOTER_META: NativeListItemMeta = { role: 2, index: -1, key: "__footer" };
  const EMPTY_META: NativeListItemMeta = { role: 3, index: -1, key: "__empty" };
  const HIDDEN_META: NativeListItemMeta = { role: 0, index: -1, key: "" };
  const HIDDEN_STYLE: ViewStyle = { display: "none" };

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
  let viewport = $state(0);
  let viewportCross = 0;
  let lastContentW = -1;
  let lastContentH = -1;
  let firedFor = -1;
  let firedForItems: readonly T[] | undefined;
  let viewable = new Map<string | number, ViewToken<T>>();

  let scroller: Scroller | null = null;
  let pendingScroll: (() => void) | null = null;

  const count = $derived(items.length);
  const fixed = $derived(rowHeight !== undefined);
  const keyFn = $derived(keyOf ?? keyExtractor);
  const keyAt = (index: number) => {
    const fn = keyFn;
    return fn ? fn(items[index], index) : index;
  };

  const styleSize = $derived.by(() => {
    const key = horizontal ? "width" : "height";
    let size: number | null = null;
    const visit = (style: unknown) => {
      if (Array.isArray(style)) for (const item of style) visit(item);
      else if (style && typeof style === "object" && typeof (style as Record<string, unknown>)[key] === "number") {
        size = (style as Record<string, number>)[key];
      }
    };
    visit(rest.style);
    return size;
  });

  const firstWindow = $derived(
    initialNumToRender ??
      (styleSize
        ? Math.max(1, Math.ceil(styleSize / (fixed ? (rowHeight as number) : typeof estimatedRowHeight === "number" ? estimatedRowHeight : 48)))
        : 10),
  );

  const nativeInitRange = $derived.by(() => {
    if (count === 0) return { start: 0, end: -1 };
    const est = Math.max(1, nativeEstimatedDp);
    const effOverscan = Math.max(4, overscan);
    const win =
      initialNumToRender !== undefined
        ? Math.max(1, initialNumToRender)
        : styleSize
          ? Math.max(1, Math.ceil(styleSize / est) + 1 + effOverscan)
          : Math.min(16, Math.max(6, Math.ceil((horizontal ? 420 : 760) / est) + 1 + effOverscan));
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
    if (count === 0) return 0;
    const r = nativeRange ?? nativeInitRange;
    return Math.max(0, Math.min(count - 1, r.start));
  });

  const nativeLast = $derived.by(() => {
    if (count === 0) return -1;
    const r = nativeRange ?? nativeInitRange;
    return Math.max(nativeFirst, Math.min(count - 1, r.end));
  });

  const nativeIndices = $derived.by(() => {
    if (count === 0) return [] as number[];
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
    if (rowHeights && count > 0) return rowHeights(items[0], 0);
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

  function rowStyleFor(index: number): ViewStyle {
    if (!rowHeights) return nativeRowStyle;
    const dim = rowHeights(items[index], index);
    return horizontal
      ? { position: "absolute", left: 0, top: nativePadding.crossStart, bottom: nativePadding.crossEnd, width: dim }
      : { position: "absolute", top: 0, left: nativePadding.crossStart, right: nativePadding.crossEnd, height: dim };
  }

  // Optional recycle pool: pins slots staying in [nativeFirst, nativeLast], recycles freed slots by `itemType`.
  let prevSlots: RecycleSlot[] = [];
  const slotMap = $derived.by(() => {
    if (!recycle) {
      prevSlots = [];
      return [] as RecycleSlot[];
    }
    const effViewport = viewport || styleSize || 0;
    const minPool = fixed && effViewport ? Math.min(count, Math.ceil(effViewport / (rowHeight as number)) + 1 + 2 * overscan) : 0;
    const typeAt = itemType ? (idx: number) => itemType(items[idx], idx) : undefined;
    const next = assignRecycleSlots(prevSlots, nativeFirst, nativeLast, count, minPool, typeAt);
    prevSlots = next;
    return next;
  });
  const slots = $derived(recycle ? Array.from({ length: slotMap.length }, (_, slot) => slot) : []);
  function indexOfSlot(slot: number) {
    return slotMap[slot]?.index ?? -1;
  }

  function handleNativeLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    viewport = horizontal ? width : height;
    viewportCross = horizontal ? height : width;
    if (pendingScroll && scroller) {
      const send = pendingScroll;
      pendingScroll = null;
      send();
    }
    onLayout?.(event);
  }

  function isScroller(instance: unknown): instance is Scroller {
    return typeof instance === "object" && instance !== null && typeof (instance as { dispatchCommand?: unknown }).dispatchCommand === "function";
  }

  function handleRef(instance: NativeScrollView | null) {
    scroller = isScroller(instance) ? instance : null;
    if (scroller && pendingScroll) {
      const send = pendingScroll;
      pendingScroll = null;
      send();
    }
    ref?.(instance);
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
      const cur = nativeRange ?? nativeInitRange;
      if (cur.start !== s || cur.end !== e) {
        // Hysteresis against tight shrink-bounce thrashing right after initial mount, `scrollToIndex`, or
        // heterogeneous height re-measures: when `[s, e]` is already strictly covered by the active mounted
        // range with <= 8 extra rows of slack and in-bounds, keep mounted slots stable instead of churning them.
        const coveredWithinSlack =
          cur.end >= cur.start &&
          cur.end < count &&
          s >= cur.start &&
          e <= cur.end &&
          (cur.end - cur.start) <= (e - s) + 8;
        if (!coveredWithinSlack) {
          nativeRange = { start: s, end: e };
        }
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

  let prevFirstKey: string | number | undefined;
  let prevLength = 0;
  $effect.pre(() => {
    const n = items.length;
    const firstKey = n > 0 ? keyAt(0) : undefined;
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
        const win = visibleWindowCount() + Math.max(4, overscan);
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
  });

  function visibleWindowCount(): number {
    const est = Math.max(1, nativeEstimatedDp);
    const effViewport = viewport || styleSize || 0;
    return effViewport > 0 ? Math.max(1, Math.ceil(effViewport / est) + 1) : firstWindow;
  }

  export function scrollToOffset(offset: number, animated = true) {
    untrack(() => {
      const clamped = Math.max(0, offset);
      if (clamped <= 0 && count > 0) {
        const effOverscan = Math.max(4, overscan);
        nativeRange = { start: 0, end: Math.min(count - 1, visibleWindowCount() + effOverscan - 1) };
        nativeAtEnd = false;
      }
      const send = () => scroller?.dispatchCommand("scrollTo", [horizontal ? clamped : 0, horizontal ? 0 : clamped, animated]);
      if (scroller) send(); else pendingScroll = send;
    });
  }

  export function scrollToEnd(animated = true) {
    untrack(() => {
      if (count > 0) {
        const effOverscan = Math.max(4, overscan);
        nativeRange = { start: Math.max(0, count - (visibleWindowCount() + effOverscan)), end: count - 1 };
        nativeAtEnd = true;
      }
      const send = () => scroller?.dispatchCommand("scrollToEnd", [animated]);
      if (scroller) send(); else pendingScroll = send;
    });
  }

  export function scrollToIndex(index: number, animated = true, viewPosition = 0) {
    untrack(() => {
      if (count === 0) return;
      const clamped = Math.max(0, Math.min(count - 1, index));
      const align = Math.max(0, Math.min(1, viewPosition));
      const vis = visibleWindowCount();
      const effOverscan = Math.max(4, overscan);
      const above = Math.ceil((vis - 1) * align) + effOverscan;
      const below = Math.ceil((vis - 1) * (1 - align)) + effOverscan;
      nativeRange = {
        start: Math.max(0, clamped - above),
        end: Math.min(count - 1, clamped + below),
      };
      nativeAtEnd = alignToEnd && clamped === count - 1 && viewPosition >= 0.9;
      const send = () => scroller?.dispatchCommand("scrollToIndex", [clamped, viewPosition, animated]);
      if (scroller) send(); else pendingScroll = send;
    });
  }
</script>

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
        nativeStyle={index < 0 ? HIDDEN_STYLE : rowStyleFor(index)}
        listItem={index >= 0 ? listItemMeta(index, String(keyAt(index))) : HIDDEN_META}
      >
        {#if index >= 0}{@render row(items[index], index)}{/if}
      </native-view>
    {/each}
  {:else}
    {#each nativeIndices as index (keyAt(index))}
      <native-view
        nativeStyle={rowStyleFor(index)}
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

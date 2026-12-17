<script lang="ts" module>
  const UNITLESS = new Set([
    "opacity", "zIndex", "fontWeight", "lineHeight", "flex", "flexGrow", "flexShrink", "aspectRatio", "order",
  ]);

  function toCssName(prop: string): string {
    return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  }

  function formatCssValue(prop: string, value: unknown): string | null {
    if (value === null || value === undefined || value === false) return null;
    if (typeof value === "number") return Number.isFinite(value) ? (UNITLESS.has(prop) || value === 0 ? String(value) : `${value}px`) : null;
    if (typeof value === "string") return value;
    return null;
  }

  function styleToString(input: unknown): string {
    if (!input) return "";
    if (typeof input === "string") return input;
    if (Array.isArray(input)) {
      return input.map((item) => styleToString(item)).filter(Boolean).join(";");
    }
    if (typeof input === "object") {
      const parts: string[] = [];
      const obj = input as Record<string, unknown>;
      for (const key in obj) {
        const val = obj[key];
        if (key === "paddingHorizontal") {
          const css = formatCssValue("paddingLeft", val);
          if (css) parts.push(`padding-left:${css};padding-right:${css}`);
          continue;
        }
        if (key === "paddingVertical") {
          const css = formatCssValue("paddingTop", val);
          if (css) parts.push(`padding-top:${css};padding-bottom:${css}`);
          continue;
        }
        if (key === "marginHorizontal") {
          const css = formatCssValue("marginLeft", val);
          if (css) parts.push(`margin-left:${css};margin-right:${css}`);
          continue;
        }
        if (key === "marginVertical") {
          const css = formatCssValue("marginTop", val);
          if (css) parts.push(`margin-top:${css};margin-bottom:${css}`);
          continue;
        }
        const css = formatCssValue(key, val);
        if (css !== null) parts.push(`${toCssName(key)}:${css}`);
      }
      return parts.join(";");
    }
    return "";
  }
</script>
<script lang="ts" generics="T">
  import type { Snippet } from "svelte";

  interface Props {
    items: readonly T[];
    row: Snippet<[item: T, index: number]>;
    keyOf?: (item: T, index: number) => string | number;
    keyExtractor?: (item: T, index: number) => string | number;
    header?: Snippet;
    footer?: Snippet;
    empty?: Snippet;
    rowHeight?: number;
    estimatedRowHeight?: number | ((item: T, index: number) => number);
    rowHeights?: (item: T, index: number) => number;
    overscan?: number;
    initialNumToRender?: number;
    initialScrollIndex?: number;
    horizontal?: boolean;
    onEndReached?: () => void;
    onEndReachedThreshold?: number;
    class?: string | readonly unknown[] | Record<string, boolean> | null;
    style?: unknown;
    contentContainerStyle?: unknown;
    onScroll?: (event: Event) => void;
    ref?: (instance: HTMLDivElement | null) => void;
    testID?: string;
    [key: string]: unknown;
  }

  let {
    items,
    row,
    keyOf,
    keyExtractor,
    header,
    footer,
    empty,
    rowHeight,
    overscan = 4,
    initialNumToRender,
    horizontal = false,
    onEndReached,
    onEndReachedThreshold = 0.5,
    class: cls,
    style,
    contentContainerStyle,
    onScroll,
    ref,
    testID,
  }: Props = $props();

  let scrollerEl = $state<HTMLDivElement | null>(null);
  let scrollPos = $state(0);
  let viewportSize = $state(0);
  let firedForCount = -1;

  const keyFn = $derived(keyOf ?? keyExtractor);
  const keyAt = (index: number): string | number => {
    const fn = keyFn;
    return fn ? fn(items[index] as T, index) : index;
  };

  $effect(() => {
    ref?.(scrollerEl);
    return () => { ref?.(null); };
  });

  $effect(() => {
    const el = scrollerEl;
    if (!el || typeof window === "undefined") return;
    const measure = () => {
      viewportSize = horizontal ? el.clientWidth : el.clientHeight;
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure, { passive: true });
    return () => window.removeEventListener("resize", measure);
  });

  // Reset end-reached gate whenever list grows or shrinks.
  $effect(() => {
    if (items.length < firedForCount) firedForCount = -1;
  });

  // Fixed-height client virtualization when `rowHeight` is given and viewport is measured;
  // SSR and variable-height lists render directly for hydration & DOM layout accuracy.
  const virtualWindow = $derived.by(() => {
    const total = items.length;
    if (total === 0) return { start: 0, end: -1, lead: 0, trail: 0 };
    if (rowHeight === undefined || rowHeight <= 0 || viewportSize <= 0) {
      const limit = initialNumToRender !== undefined && viewportSize === 0 && typeof window !== "undefined"
        ? Math.min(total, Math.max(0, initialNumToRender))
        : total;
      return { start: 0, end: limit - 1, lead: 0, trail: 0 };
    }
    const start = Math.max(0, Math.floor(scrollPos / rowHeight) - overscan);
    const end = Math.min(total - 1, Math.ceil((scrollPos + viewportSize) / rowHeight) + overscan);
    return {
      start,
      end,
      lead: start * rowHeight,
      trail: Math.max(0, (total - 1 - end) * rowHeight),
    };
  });

  const visibleIndices = $derived.by(() => {
    const out: number[] = [];
    for (let i = virtualWindow.start; i <= virtualWindow.end; i++) out.push(i);
    return out;
  });

  function handleScroll(event: Event): void {
    const el = event.currentTarget as HTMLDivElement | null;
    if (el) {
      const pos = horizontal ? el.scrollLeft : el.scrollTop;
      const view = horizontal ? el.clientWidth : el.clientHeight;
      const total = horizontal ? el.scrollWidth : el.scrollHeight;
      scrollPos = pos;
      if (view !== viewportSize) viewportSize = view;
      if (onEndReached && items.length > 0 && firedForCount !== items.length) {
        const remaining = total - (pos + view);
        if (remaining <= view * onEndReachedThreshold) {
          firedForCount = items.length;
          onEndReached();
        }
      }
    }
    onScroll?.(event);
  }

  const baseContainerCss = $derived(
    horizontal
      ? "overflow-x:auto;overflow-y:hidden;display:flex;flex-direction:row"
      : "overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column",
  );
  const mergedStyle = $derived.by(() => {
    const extra = styleToString(style);
    return extra ? `${baseContainerCss};${extra}` : baseContainerCss;
  });
  const mergedContentStyle = $derived(styleToString(contentContainerStyle));
</script>

<div
  bind:this={scrollerEl}
  class={cls as string | undefined}
  style={mergedStyle}
  data-testid={testID}
  onscroll={handleScroll}
>
  <div style={mergedContentStyle || (horizontal ? "display:flex;flex-direction:row" : "display:flex;flex-direction:column")}>
    {@render header?.()}
    {#if items.length === 0}
      {@render empty?.()}
    {:else}
      {#if virtualWindow.lead > 0}
        <div aria-hidden="true" style={horizontal ? `width:${virtualWindow.lead}px;flex-shrink:0` : `height:${virtualWindow.lead}px;flex-shrink:0`}></div>
      {/if}
      {#each visibleIndices as index (keyAt(index))}
        {@render row(items[index] as T, index)}
      {/each}
      {#if virtualWindow.trail > 0}
        <div aria-hidden="true" style={horizontal ? `width:${virtualWindow.trail}px;flex-shrink:0` : `height:${virtualWindow.trail}px;flex-shrink:0`}></div>
      {/if}
    {/if}
    {@render footer?.()}
  </div>
</div>

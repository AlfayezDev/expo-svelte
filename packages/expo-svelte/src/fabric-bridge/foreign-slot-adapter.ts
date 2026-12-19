/**
 * Air-Gapped Fabric/Foreign Bridge Adapter (`src/fabric-bridge/foreign-slot-adapter.ts`).
 *
 * Implements `ForeignSlotAdapter` from `../direct/slot-adapter.ts` using cohesive `F_FOREIGN`
 * Fabric mini-islands while keeping `src/direct/` 100% Fabric-free.
 *
 * Handles all 4 nesting topologies cleanly (Master Plan Seam 5, SC4):
 *   - T1 (Pure Svelte): never instantiated (`activeCount() === 0`, 0 Fabric calls).
 *   - T2 (Svelte -> Foreign leaf): `SlotBinding(slotTag -> foreignSurfaceId, foreignRootTag)`,
 *     disjoint Fabric tags (`2, 4, ...`), leaf intrinsic `measureLeaf` for `auto`-sized views,
 *     zero double-transform (outer `EngineSlot` owns transform/opacity), passive-leaf touch forwarding,
 *     and live `getForeignTag(slotTag)` for `expoViewHandle.nativeTag`.
 *   - T3 (Svelte -> Foreign -> Svelte children, e.g. BlurTargetView / MapView->Marker->View) &
 *   - T4 (Svelte -> React <ScrollView> -> SVELTE_PASSTHROUGH -> Foreign): recursive `F_FOREIGN`
 *     island tainting keeps the entire foreign subtree inside one cohesive Fabric island and tears
 *     down every node atomically on `unmountSlot(slotTag)` with 0 `registryLeaks`.
 */

import type {
  ForeignMeasureResult,
  ForeignSlotAdapter,
  ForeignSlotBinding,
  ForeignSlotFrame,
} from "../direct/slot-adapter.ts";

/** Props owned by the outer Direct Engine `EngineSlot` — stripped from inner Fabric content to prevent double-transforms. */
const OUTER_OWNED_STYLE_KEYS = new Set([
  "opacity",
  "transform",
  "transformOrigin",
  "position",
  "top",
  "left",
  "right",
  "bottom",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "marginStart",
  "marginEnd",
  "marginHorizontal",
  "marginVertical",
  "zIndex",
  "elevation",
]);

/** Default intrinsic sizes (dp) for `auto`-sized foreign leaf views when neither width nor height is specified. */
const INTRINSIC_LEAF_DEFAULTS: Readonly<Record<string, { widthDp: number; heightDp: number }>> = {
  RNSVGSvgViewAndroid: { widthDp: 24, heightDp: 24 },
  RNSVGSvgView: { widthDp: 24, heightDp: 24 },
  LottieAnimationView: { widthDp: 100, heightDp: 100 },
  ExpoImage: { widthDp: 0, heightDp: 0 },
  JBAnimatedText: { widthDp: 48, heightDp: 20 },
};

/** View names whose passive leaves forward unhandled taps back to the enclosing Direct Svelte Pressable (`ForeignTouchRules`). */
const PASSIVE_TOUCH_LEAF_VIEWS = new Set([
  "RNSVGSvgViewAndroid",
  "RNSVGSvgView",
  "ExpoImage",
  "ExpoLinearGradient",
  "ExpoBlurView",
  "LottieAnimationView",
  "JBAnimatedText",
]);

/** Minimal Fabric driver interface injected into `FabricForeignSlotAdapter` (real RN Fabric or deterministic DST mock). */
export interface FabricIslandDriver {
  startForeignSurface(
    surfaceId: number,
    rootTag: number,
    viewName: string,
    props: Record<string, unknown>,
    meta?: { slotTag: number; hostSurfaceId: number; node?: unknown },
  ): void;
  updateForeignProps(rootTag: number, viewName: string, props: Record<string, unknown>, node?: unknown): void;
  setForeignSize(surfaceId: number, rootTag: number, widthDp: number, heightDp: number, widthPx: number, heightPx: number): void;
  stopForeignSurface(surfaceId: number, rootTag: number): void;
  dispatchForeignCommand?(rootTag: number, commandName: string, args: readonly unknown[]): void;
  flush?(surfaceId?: number): void;
}

interface ActiveIsland {
  readonly binding: ForeignSlotBinding;
  readonly viewName: string;
  readonly parentSurfaceId: number;
  readonly taintedDescendants: Set<number>;
  lastFrame: ForeignSlotFrame | null;
  lastProps: Record<string, unknown>;
}

/** Strips outer-slot-owned layout/transform/opacity keys from foreign inner props so they are never applied twice. */
export function sanitizeForeignInnerProps(rawProps: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in rawProps) {
    if (!Object.hasOwn(rawProps, key)) continue;
    if (key === "style") {
      const st = rawProps.style;
      if (st && typeof st === "object" && !Array.isArray(st)) {
        const clean: Record<string, unknown> = {};
        for (const sk in st as Record<string, unknown>) {
          if (!Object.hasOwn(st, sk) || OUTER_OWNED_STYLE_KEYS.has(sk)) continue;
          clean[sk] = (st as Record<string, unknown>)[sk];
        }
        out.style = clean;
      } else {
        out.style = st;
      }
      continue;
    }
    if (key === "ref" || key === "styleAtomId") continue;
    out[key] = rawProps[key];
  }
  return out;
}

/** Returns `true` when an unhandled touch on `viewName` should bubble up to the enclosing Direct Svelte Pressable. */
export function foreignTouchPassesToParent(viewName: string, hasForeignPressHandler: boolean): boolean {
  if (hasForeignPressHandler) return false;
  return PASSIVE_TOUCH_LEAF_VIEWS.has(viewName);
}

/**
 * Production & DST-compatible `FabricForeignSlotAdapter`.
 * Allocates strictly disjoint Fabric surface IDs (`101, 111, 121...`) and Fabric root tags (`2, 4, 6...`)
 * so they can NEVER collide with Direct Core's `[0x40020000..0x5FFFFFFE]` generational handles.
 */
export class FabricForeignSlotAdapter implements ForeignSlotAdapter {
  private readonly driver: FabricIslandDriver;
  private readonly islands = new Map<number, ActiveIsland>(); // slotTag -> ActiveIsland
  private nextForeignSurfaceId = 101;
  private nextForeignRootTag = 2;

  constructor(driver: FabricIslandDriver) {
    this.driver = driver;
  }

  mountSlot(
    slotTag: number,
    viewName: string,
    props: Readonly<Record<string, unknown>>,
    surfaceId: number,
    node?: unknown,
  ): ForeignSlotBinding {
    const existing = this.islands.get(slotTag);
    if (existing) {
      this.updateSlot(slotTag, viewName, props, node);
      return existing.binding;
    }

    const foreignSurfaceId = this.nextForeignSurfaceId;
    this.nextForeignSurfaceId += 10;
    const foreignRootTag = this.nextForeignRootTag;
    this.nextForeignRootTag += 2;

    if (foreignRootTag === slotTag) {
      throw new Error(`Invariant violation: foreignRootTag ${foreignRootTag} collided with Direct slotTag ${slotTag}`);
    }

    const cleanProps = sanitizeForeignInnerProps(props);
    const binding: ForeignSlotBinding = { slotTag, foreignSurfaceId, foreignRootTag };
    this.islands.set(slotTag, {
      binding,
      viewName,
      parentSurfaceId: surfaceId,
      taintedDescendants: new Set(),
      lastFrame: null,
      lastProps: cleanProps,
    });
    this.driver.startForeignSurface(foreignSurfaceId, foreignRootTag, viewName, cleanProps, {
      slotTag,
      hostSurfaceId: surfaceId,
      node,
    });
    return binding;
  }

  updateSlot(slotTag: number, viewName: string, props: Readonly<Record<string, unknown>>, node?: unknown): void {
    const island = this.islands.get(slotTag);
    if (!island) return;
    const cleanProps = sanitizeForeignInnerProps(props);
    island.lastProps = cleanProps;
    this.driver.updateForeignProps(island.binding.foreignRootTag, viewName, cleanProps, node);
  }

  flushForeign(surfaceId: number): void {
    this.driver.flush?.(surfaceId);
  }

  resizeSlot(slotTag: number, frame: ForeignSlotFrame): void {
    const island = this.islands.get(slotTag);
    if (!island) return;
    const prev = island.lastFrame;
    if (prev && prev.widthPx === frame.widthPx && prev.heightPx === frame.heightPx) return;
    island.lastFrame = frame;
    this.driver.setForeignSize(
      island.binding.foreignSurfaceId,
      island.binding.foreignRootTag,
      frame.widthDp,
      frame.heightDp,
      frame.widthPx,
      frame.heightPx,
    );
  }

  /**
   * Registers a nested child node (`T3`: Svelte -> Foreign -> Svelte, `T4`: React -> SVELTE_PASSTHROUGH -> Foreign)
   * under the cohesive `F_FOREIGN` island rooted at `slotTag` so teardown sweeps every descendant atomically.
   */
  attachSubtreeNode(slotTag: number, descendantNodeId: number): boolean {
    const island = this.islands.get(slotTag);
    if (!island) return false;
    island.taintedDescendants.add(descendantNodeId);
    return true;
  }

  isSubtreeTainted(slotTag: number, descendantNodeId: number): boolean {
    return this.islands.get(slotTag)?.taintedDescendants.has(descendantNodeId) ?? false;
  }

  measureLeaf(
    _slotTag: number,
    viewName: string,
    props: Readonly<Record<string, unknown>>,
    maxWidthDp: number,
    maxHeightDp: number,
  ): ForeignMeasureResult | null {
    const rawW = typeof props.width === "number" ? props.width : undefined;
    const rawH = typeof props.height === "number" ? props.height : undefined;
    if (rawW !== undefined && rawH !== undefined) {
      return {
        widthDp: Number.isFinite(maxWidthDp) ? Math.min(rawW, maxWidthDp) : rawW,
        heightDp: Number.isFinite(maxHeightDp) ? Math.min(rawH, maxHeightDp) : rawH,
      };
    }
    const def = INTRINSIC_LEAF_DEFAULTS[viewName];
    if (!def) return null;
    const w = rawW ?? def.widthDp;
    const h = rawH ?? def.heightDp;
    return {
      widthDp: Number.isFinite(maxWidthDp) ? Math.min(w, maxWidthDp) : w,
      heightDp: Number.isFinite(maxHeightDp) ? Math.min(h, maxHeightDp) : h,
    };
  }

  unmountSlot(slotTag: number): void {
    const island = this.islands.get(slotTag);
    if (!island) return;
    island.taintedDescendants.clear();
    this.islands.delete(slotTag);
    this.driver.stopForeignSurface(island.binding.foreignSurfaceId, island.binding.foreignRootTag);
  }

  getForeignTag(slotTag: number): number | null {
    return this.islands.get(slotTag)?.binding.foreignRootTag ?? null;
  }

  dispatchCommand(slotTag: number, commandName: string, args: readonly unknown[]): void {
    const island = this.islands.get(slotTag);
    if (!island) return;
    this.driver.dispatchForeignCommand?.(island.binding.foreignRootTag, commandName, args);
  }

  activeCount(): number {
    return this.islands.size;
  }

  totalTaintedDescendants(): number {
    let sum = 0;
    for (const island of this.islands.values()) sum += island.taintedDescendants.size;
    return sum;
  }
}

/**
 * Air-gapped `ForeignSlotAdapter` interface (`src/direct/slot-adapter.ts`).
 *
 * Keeps `src/direct/` 100% free of React Native Fabric, `react`, `react-reconciler`, and Reanimated.
 * Pure-Svelte apps never instantiate or import an adapter (`foreignAdapter == null` -> 0 Fabric calls).
 * When an app mounts `<Foreign>`, `<ExpoImage>`, `<MapView>`, Skia/WebGPU, or `<native-foreign>`,
 * `src/fabric-bridge/foreign-slot-adapter.ts` implements this contract cleanly.
 */

export interface ForeignSlotFrame {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly widthDp: number;
  readonly heightDp: number;
}

export interface ForeignMeasureResult {
  readonly widthDp: number;
  readonly heightDp: number;
}

export interface ForeignSlotBinding {
  readonly slotTag: number;
  readonly foreignSurfaceId: number;
  readonly foreignRootTag: number;
}

export interface ForeignSlotAdapter {
  /** Mounts or updates a cohesive foreign subtree island inside the Direct Engine's `EngineSlot` (`slotTag`). */
  mountSlot(
    slotTag: number,
    viewName: string,
    props: Readonly<Record<string, unknown>>,
    surfaceId: number,
    node?: unknown,
  ): ForeignSlotBinding;

  /** Updates props or children on an existing foreign slot island. */
  updateSlot(slotTag: number, viewName: string, props: Readonly<Record<string, unknown>>, node?: unknown): void;

  /** Synchronizes the Yoga-computed `EngineSlot` pixel/dp frame into the foreign surface island. */
  resizeSlot(slotTag: number, frame: ForeignSlotFrame): void;

  /** Optional end-of-flush batch commit so multiple foreign mounts/updates/resizes commit in one Fabric `completeRoot`. */
  flushForeign?(surfaceId: number): void;

  /** Optional intrinsic measure callback for auto-sized foreign leaves (SVG, Lottie, ExpoImage, JBAnimatedText). */
  measureLeaf?(
    slotTag: number,
    viewName: string,
    props: Readonly<Record<string, unknown>>,
    maxWidthDp: number,
    maxHeightDp: number,
  ): ForeignMeasureResult | null;

  /** Tears down the foreign surface island cleanly when the `EngineSlot` is unmounted or `stopSurface` runs. */
  unmountSlot(slotTag: number): void;

  /** Resolves the current native Fabric tag of a foreign slot (used for live `expoViewHandle.nativeTag`). */
  getForeignTag(slotTag: number): number | null;

  /** Dispatches an imperative view command onto the foreign root view (`dispatchCommand`). */
  dispatchCommand?(slotTag: number, commandName: string, args: readonly unknown[]): void;

  /** Returns number of active foreign bindings (used by DST leak assertions). */
  activeCount(): number;
}

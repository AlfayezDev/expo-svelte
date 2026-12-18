/**
 * Layer 1 Domain 3 — Real `List.svelte` + `src/list-window.ts` + `src/vsync-batch.ts` DST.
 *
 * ZERO hand-written production mirrors:
 * - Mounts REAL `src/components/List.svelte` on REAL `src/renderer.ts` (`NativeNode`) via
 *   `tests/support/bundle.ts` (`load`) with deterministic `SimClock` rAF.
 * - Drives REAL `src/list-window.ts` (`assignRecycleSlots`, `computeOverscanSplit`, `computeViewportHoldBounds`)
 *   and REAL `src/vsync-batch.ts` (`createVsyncBatch`).
 */

import { resolve } from "node:path";
import {
  assignRecycleSlots,
  computeOverscanSplit,
  computeViewportHoldBounds,
  type RecycleSlot,
} from "../../../src/list-window.ts";
import type { NativeNode } from "../../../src/renderer.ts";
import { createVsyncBatch } from "../../../src/vsync-batch.ts";
import { bundle, evaluate, src } from "../../support/bundle.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

const LIST_FIXTURE = resolve(import.meta.dirname, "../fixtures/list-dst.svelte");

type ListBundleExports = {
  root: NativeNode;
  start(props: { items: { id: string; label: string }[]; onEnd: () => void }): {
    setItems(next: { id: string; label: string }[]): void;
  };
  tick(): Promise<void>;
};

let cachedListBundle: Promise<string> | null = null;
function getListBundleCode(): Promise<string> {
  cachedListBundle ??= bundle({
    entry: `import Fixture from ${JSON.stringify(LIST_FIXTURE)};
      import renderer, { NativeNode } from ${JSON.stringify(src("renderer.ts"))};
      import { mount, tick } from 'svelte';
      export const root = new NativeNode('fragment');
      export const start = (props) => mount(Fixture, { target: root, renderer, props });
      export { tick };`,
    converters: false,
    cacheKey: "dst-real-list-v1",
  }).then((b) => b.code);
  return cachedListBundle;
}

const collectNodes = (node: NativeNode): NativeNode[] => [node, ...node.getSnapshot().children.flatMap(collectNodes)];

type ListVsyncOp =
  | { kind: "scroll-list"; y: number }
  | { kind: "refresh-same-length-list"; gen: number }
  | { kind: "heterogeneous-recycle-scroll"; types: number; count: number }
  | { kind: "vsync-keyed-coalesce"; updates: Array<{ key: number; val: number }> }
  | { kind: "vsync-reentrant-dispose" };

export const listVsyncDomain: DstDomain<ListVsyncOp> = {
  name: "list-vsync",
  description: "REAL src/components/List.svelte + src/list-window.ts + src/vsync-batch.ts under virtual rAF and adversarial re-entrancy",
  requiredCoverage: [
    "list-window-scroll",
    "list-end-reached",
    "recycle-slot-coverage",
    "hold-bounds-computed",
    "vsync-coalesced",
  ],
  knownBugs: [
    "BUG-TS-10:list-end-reached-stuck-on-same-length-refresh",
    "BUG-TS-11:vsync-batch-reentrant-dispose-crash",
    "BUG-TS-12:list-window-heterogeneous-slot-leak",
  ],

  async createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");

    const code = await getListBundleCode();
    const mod = await evaluate<ListBundleExports>(code);

    let endReachedCount = 0;
    const makeRows = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, label: `Row ${i}` }));

    const app = mod.start({
      items: makeRows("init", 120),
      onEnd: () => {
        endReachedCount++;
      },
    });
    await mod.tick();

    const getScrollProps = () => {
      const scroll = collectNodes(mod.root).find((n) => n.name === "native-scroll");
      assertInvariant(scroll !== undefined, "List did not mount native-scroll");
      return scroll.getSnapshot().props.nativeProps as Record<string, (e: unknown) => void>;
    };

    getScrollProps().onLayout?.({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } });
    await mod.tick();
    await clock.advanceByAsync(32);

    let recycleSlots: RecycleSlot[] = [];
    let lastWindowSize = 0;
    let vsyncBatchesApplied = 0;

    return {
      nextOp(): ListVsyncOp {
        const kind = opRng.weighted<ListVsyncOp["kind"]>([
          ["scroll-list", 30],
          ["refresh-same-length-list", hunt ? 15 : 5],
          ["heterogeneous-recycle-scroll", hunt ? 15 : 15],
          ["vsync-keyed-coalesce", 22],
          ["vsync-reentrant-dispose", hunt ? 15 : 5],
        ]);
        switch (kind) {
          case "scroll-list":
            return { kind: "scroll-list", y: opRng.pick([0, 200, 1200, 2800, 4400]) };
          case "refresh-same-length-list":
            return { kind: "refresh-same-length-list", gen: opRng.int(1, 1000) };
          case "heterogeneous-recycle-scroll":
            return { kind: "heterogeneous-recycle-scroll", types: hunt ? opRng.int(22, 36) : 2, count: 80 };
          case "vsync-keyed-coalesce": {
            const n = opRng.int(3, 10);
            return {
              kind: "vsync-keyed-coalesce",
              updates: Array.from({ length: n }, () => ({ key: opRng.int(1, 4), val: opRng.int(1, 500) })),
            };
          }
          case "vsync-reentrant-dispose":
            return { kind: "vsync-reentrant-dispose" };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "scroll-list": {
            getScrollProps().onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: op.y } } });
            await clock.advanceByAsync(32);
            await mod.tick();
            const mountedIds = collectNodes(mod.root)
              .map((n) => n.getSnapshot().props["data-id"])
              .filter((id): id is string => typeof id === "string");
            lastWindowSize = mountedIds.length;
            assertInvariant(mountedIds.length > 0 && mountedIds.length <= 24, "List window size out of expected bounds", {
              mounted: mountedIds.length,
              y: op.y,
            });
            ledger.hit("list-window-scroll");
            if (endReachedCount > 0) ledger.hit("list-end-reached");
            break;
          }

          case "refresh-same-length-list": {
            // Scroll to bottom -> triggers onEndReached once.
            getScrollProps().onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 4400 } } });
            await clock.advanceByAsync(32);
            await mod.tick();
            const afterFirstBottom = endReachedCount;
            assertInvariant(afterFirstBottom >= 1, "Initial scroll to bottom failed to fire onEndReached");
            ledger.hit("list-end-reached");
            if (!hunt) break;

            // Replace list with a brand-new dataset of the EXACT SAME LENGTH (120 items) and scroll to bottom again!
            app.setItems(makeRows(`gen${op.gen}`, 120));
            await mod.tick();
            getScrollProps().onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
            await clock.advanceByAsync(32);
            await mod.tick();
            getScrollProps().onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 4400 } } });
            await clock.advanceByAsync(32);
            await mod.tick();
            assertInvariant(
              endReachedCount > afterFirstBottom,
              "[BUG-TS-10] List.svelte firedFor permanently disabled onEndReached after refreshing with a new same-length items array",
              { before: afterFirstBottom, after: endReachedCount },
            );
            break;
          }

          case "heterogeneous-recycle-scroll": {
            const typeCount = hunt ? op.types : 2;
            const split = computeOverscanSplit(4, 1, 2.5);
            assertInvariant(split.before + split.after <= 8, "Overscan split exceeded 2*overscan");

            let slots: RecycleSlot[] = [];
            for (let first = 0; first <= op.count - 10; first += 6) {
              const last = first + 9;
              slots = assignRecycleSlots(slots, first, last, op.count, 0, (idx) => `type-${idx % typeCount}`);
              // Exact non-duplicate coverage invariant on `[first, last]`!
              const seen = new Set<number>();
              for (const s of slots) {
                if (s.index < 0) continue;
                assertInvariant(!seen.has(s.index), `Duplicate recycle slot for row ${s.index}`);
                seen.add(s.index);
              }
              for (let idx = first; idx <= last; idx++) {
                assertInvariant(seen.has(idx), `assignRecycleSlots missed visible index ${idx} in [${first}, ${last}]`);
              }
            }
            recycleSlots = slots;
            const bounds = computeViewportHoldBounds({
              enabled: true,
              waiting: false,
              count: op.count,
              viewport: 400,
              reach: 4,
              headerSize: 0,
              first: 20,
              last: 35,
              firstOffset: 800,
              lastEndOffset: 1440,
            });
            assertEq(bounds.active, true, "computeViewportHoldBounds should be active mid-list");
            ledger.hit("recycle-slot-coverage");
            ledger.hit("hold-bounds-computed");

            if (hunt && typeCount >= 6) {
              // HUNT BUG-TS-12: scrolling across many distinct types grows pool unboundedly instead of capping / reclaiming idle slots!
              const windowWidth = 10;
              assertInvariant(
                slots.length <= windowWidth * 2,
                `[BUG-TS-12] assignRecycleSlots leaked ${slots.length} mounted slots for window size ${windowWidth} across ${typeCount} itemTypes`,
                { slotsLen: slots.length, typeCount },
              );
            }
            break;
          }

          case "vsync-keyed-coalesce": {
            const expected = new Map<number, number>();
            const applied = new Map<number, number>();
            const batcher = createVsyncBatch<{ key: number; val: number }>(
              (batch) => {
                vsyncBatchesApplied++;
                for (const item of batch) applied.set(item.key, item.val);
              },
              { keyOf: (item) => item.key, overflow: "flush-now" },
            );
            for (const u of op.updates) {
              expected.set(u.key, u.val);
              batcher.push(u);
            }
            await clock.advanceByAsync(32);
            for (const [k, v] of expected) {
              assertEq(applied.get(k), v, `VsyncBatch coalesced value mismatch for key=${k}`);
            }
            batcher.dispose();
            ledger.hit("vsync-coalesced");
            break;
          }

          case "vsync-reentrant-dispose": {
            if (!hunt) break;
            // HUNT BUG-TS-11: overflow:"flush-now" calls `apply()` synchronously when queue hits maxQueue;
            // if `apply()` calls `batcher.dispose()`, `vsync-batch.ts:124` crashes with TypeError on null `keyedIndex`!
            const batcher = createVsyncBatch<{ key: number; val: number }>(
              () => {
                batcher.dispose();
              },
              { keyOf: (item) => item.key, maxQueue: 2, overflow: "flush-now" },
            );
            batcher.push({ key: 1, val: 10 });
            batcher.push({ key: 2, val: 20 });
            try {
              batcher.push({ key: 3, val: 30 });
            } catch (err) {
              throw new Error(
                `[BUG-TS-11] createVsyncBatch crashed on re-entrant dispose() during overflow flush-now: ${err instanceof Error ? err.message : String(err)}`,
                { cause: err },
              );
            }
            break;
          }
        }
      },

      checkInvariants(): void {
        assertInvariant(lastWindowSize >= 0 && vsyncBatchesApplied >= 0, "Counter invariant");
      },

      snapshot() {
        return {
          endReachedCount,
          lastWindowSize,
          recycleSlotsLen: recycleSlots.length,
          vsyncBatchesApplied,
        };
      },

      dispose() {
        guard.restore();
      },
    };
  },
};

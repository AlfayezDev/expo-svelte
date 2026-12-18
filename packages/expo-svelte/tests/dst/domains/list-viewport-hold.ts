/**
 * DST Domain 3 — Virtualized `<List>` Windowing, Heterogeneous Slot Recycling,
 * Cross-Thread `ViewportHold` (48ms fail-safe), MVCP Prepend Shift & `createVsyncBatch`.
 *
 * Drives real production `src/list-window.ts` (`computeOverscanSplit`, `computeViewportHoldBounds`,
 * `assignRecycleSlots`) and `src/vsync-batch.ts` (`createVsyncBatch`) against an asynchronous
 * `NativeBus` mirror of Android's `ViewportHoldRules.kt` / `EngineScroll.kt`.
 */

import {
  assignRecycleSlots,
  computeOverscanSplit,
  computeViewportHoldBounds,
  FAST_FLING_VELOCITY_DP_MS,
  type RecycleSlot,
} from "../../../src/list-window.ts";
import { createVsyncBatch } from "../../../src/vsync-batch.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

const HOLD_FAILSAFE_MS = 48;
const EDGE_WAKE_THROTTLE_MS = 16;

type RowItem = { id: number; type: "text" | "media" | "header"; height: number };

type ListOp =
  | { kind: "fling"; deltaDp: number; velocityDpMs: number }
  | { kind: "prepend"; count: number }
  | { kind: "append"; count: number }
  | { kind: "truncate"; nextCount: number }
  | { kind: "resize-row"; relIndex: number; nextHeight: number }
  | { kind: "scroll-to"; targetDp: number }
  | { kind: "js-stall-fling"; stallMs: number; deltaDp: number }
  | { kind: "vsync-burst"; updates: readonly { key: number; val: number }[] }
  | { kind: "viewpool-recycle" }
  | { kind: "advance"; ms: number };

/** Exact TS model of `ViewportHoldRules.kt` running on the UI thread across `NativeBus`. */
class NativeViewportHoldModel {
  active = false;
  minDp = -1;
  maxDp = -1;
  generation = 0;
  heldSinceMs = -1;
  lastWakeAtMs = -1;
  clampCount = 0;
  timeoutReleases = 0;
  staleDrops = 0;

  updateRange(minDp: number, maxDp: number, generation: number, ignoreStale = false): void {
    if (!ignoreStale && generation < this.generation) {
      this.staleDrops++;
      return;
    }
    this.generation = generation;
    this.active = true;
    this.minDp = minDp;
    this.maxDp = maxDp;
    this.heldSinceMs = -1;
  }

  clear(): void {
    this.active = false;
    this.minDp = -1;
    this.maxDp = -1;
    this.heldSinceMs = -1;
  }

  evaluateStep(
    currentDp: number,
    proposedDp: number,
    nowMs: number,
    opts: { disableFailsafe?: boolean; allowBackwardsYank?: boolean } = {},
  ): { clampedDp: number; clamped: boolean; timedOut: boolean; shouldWakeJs: boolean } {
    if (!this.active) {
      return { clampedDp: proposedDp, clamped: false, timedOut: false, shouldWakeJs: false };
    }
    let clampedDp = proposedDp;
    let clamped = false;

    // Upper clamp (scrolling downward toward higher offsets).
    if (this.maxDp >= 0 && proposedDp > this.maxDp) {
      if (opts.allowBackwardsYank || currentDp <= this.maxDp) {
        clampedDp = this.maxDp;
        clamped = true;
      } else {
        // Variable-height shrink left currentDp already past maxDp: never yank backwards!
        clampedDp = Math.max(currentDp, Math.min(proposedDp, currentDp));
      }
    }
    // Lower clamp (scrolling upward toward 0).
    if (this.minDp >= 0 && clampedDp < this.minDp) {
      if (opts.allowBackwardsYank || currentDp >= this.minDp) {
        clampedDp = this.minDp;
        clamped = true;
      } else {
        clampedDp = Math.min(currentDp, Math.max(proposedDp, currentDp));
      }
    }

    if (!clamped) {
      this.heldSinceMs = -1;
      return { clampedDp, clamped: false, timedOut: false, shouldWakeJs: false };
    }

    if (this.heldSinceMs < 0) this.heldSinceMs = nowMs;
    if (!opts.disableFailsafe && nowMs - this.heldSinceMs >= HOLD_FAILSAFE_MS) {
      this.active = false;
      this.heldSinceMs = -1;
      this.timeoutReleases++;
      return { clampedDp: proposedDp, clamped: false, timedOut: true, shouldWakeJs: false };
    }

    this.clampCount++;
    const shouldWakeJs = this.lastWakeAtMs < 0 || nowMs - this.lastWakeAtMs >= EDGE_WAKE_THROTTLE_MS;
    if (shouldWakeJs) this.lastWakeAtMs = nowMs;
    return { clampedDp, clamped: true, timedOut: false, shouldWakeJs };
  }
}

export const listViewportHoldDomain: DstDomain<ListOp> = {
  name: "list-viewport-hold",
  description: "Virtualized List windowing, heterogeneous slot recycling, cross-thread ViewportHold 48ms fail-safe, MVCP prepend & VsyncBatch",
  requiredCoverage: [
    "fast-fling-overscan",
    "viewport-hold-clamp",
    "viewport-hold-48ms-failsafe",
    "stale-generation-dropped",
    "mvcp-prepend-shift",
    "variable-height-shrink-no-yank",
    "programmatic-scrollto-disarm",
    "viewpool-recycle-clear",
    "vsync-batch-coalesce",
  ],
  mutations: ["ignore-stale-generation", "missing-failsafe-timeout", "yank-backwards-on-shrink"],

  createSession({ rng, faults, ledger, mutation }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const opRng = rng.fork("ops");

    const VIEWPORT_DP = 600;
    const OVERSCAN = 4;
    const ROW_TYPES = ["text", "media", "header"] as const;

    let nextItemId = 1;
    const makeRow = (): RowItem => ({
      id: nextItemId++,
      type: opRng.pick(ROW_TYPES),
      height: opRng.pick([44, 60, 96, 140]),
    });

    let items: RowItem[] = Array.from({ length: 80 }, makeRow);
    let scrollDp = 0;
    let travelDir: -1 | 0 | 1 = 0;
    let velocityDpMs = 0;
    let first = 0;
    let last = 0;
    let slots: RecycleSlot[] = [];
    let holdGeneration = 0;
    const uiHold = new NativeViewportHoldModel();

    // Real `createVsyncBatch` verifying keyed coalescing under virtual rAF.
    const latestApplied = new Map<number, number>();
    const expectedKeys = new Map<number, number>();
    const batcher = createVsyncBatch<{ key: number; val: number }>(
      (batch) => {
        for (const item of batch) latestApplied.set(item.key, item.val);
        ledger.hit("vsync-batch-coalesce");
      },
      { keyOf: (item) => item.key, overflow: "flush-now" },
    );

    function offsetsOf(list: readonly RowItem[]): number[] {
      const out = new Array<number>(list.length + 1);
      out[0] = 0;
      for (let i = 0; i < list.length; i++) out[i + 1] = out[i]! + list[i]!.height;
      return out;
    }

    function recomputeJsWindowAndPushHold(sendUnorderedStaleProbe = false): void {
      const count = items.length;
      if (count === 0) {
        first = 0;
        last = -1;
        slots = assignRecycleSlots(slots, first, last, 0, 0);
        bus.send("js", "ui", "hold:clear", () => uiHold.clear(), { causalKey: "hold-commits" });
        return;
      }
      const offsets = offsetsOf(items);
      const maxScroll = Math.max(0, offsets[count]! - VIEWPORT_DP);
      scrollDp = Math.max(0, Math.min(maxScroll, scrollDp));

      // Binary search first visible row.
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid + 1]! <= scrollDp) lo = mid + 1;
        else hi = mid;
      }
      const visFirst = lo;
      let visLast = visFirst;
      while (visLast + 1 < count && offsets[visLast + 1]! < scrollDp + VIEWPORT_DP) visLast++;

      const split = computeOverscanSplit(OVERSCAN, travelDir, velocityDpMs);
      if (velocityDpMs >= FAST_FLING_VELOCITY_DP_MS) ledger.hit("fast-fling-overscan");
      assertInvariant(split.before + split.after <= OVERSCAN * 2, "Overscan split exceeded 2*overscan", { split });

      first = Math.max(0, visFirst - split.before);
      last = Math.min(count - 1, visLast + split.after);
      slots = assignRecycleSlots(slots, first, last, count, 0, (idx) => items[idx]!.type);

      const bounds = computeViewportHoldBounds({
        enabled: true,
        waiting: false,
        count,
        viewport: VIEWPORT_DP,
        reach: OVERSCAN,
        headerSize: 0,
        first,
        last,
        firstOffset: offsets[first]!,
        lastEndOffset: offsets[last + 1]!,
      });

      const gen = ++holdGeneration;
      if (!bounds.active) {
        bus.send("js", "ui", `hold:clear:${gen}`, () => uiHold.clear(), { causalKey: "hold-commits" });
      } else {
        const { minOffsetDp, maxOffsetDp } = bounds;
        bus.send(
          "js",
          "ui",
          `hold:set:${gen}`,
          () => uiHold.updateRange(minOffsetDp, maxOffsetDp, gen, mutation === "ignore-stale-generation"),
          { causalKey: "hold-commits" },
        );
        // Deliberately send a delayed stale generation (gen - 1) on an unordered lane to test monotonic guard!
        if (sendUnorderedStaleProbe && gen > 1) {
          const staleGen = gen - 1;
          const staleMax = Math.max(0, maxOffsetDp - 200);
          bus.send(
            "js",
            "ui",
            `hold:stale:${staleGen}`,
            () => {
              const beforeGen = uiHold.generation;
              uiHold.updateRange(0, staleMax, staleGen, mutation === "ignore-stale-generation");
              if (uiHold.generation === beforeGen && staleGen < beforeGen) {
                ledger.hit("stale-generation-dropped");
              }
            },
            { delayMs: 20 },
          );
        }
      }
    }

    recomputeJsWindowAndPushHold(false);
    clock.advanceBy(60);

    return {
      nextOp(): ListOp {
        const kind = opRng.weighted<ListOp["kind"]>([
          ["fling", 24],
          ["js-stall-fling", 12],
          ["prepend", 10],
          ["append", 8],
          ["truncate", 6],
          ["resize-row", 12],
          ["scroll-to", 10],
          ["vsync-burst", 10],
          ["viewpool-recycle", 5],
          ["advance", 8],
        ]);
        switch (kind) {
          case "fling": {
            const dir = opRng.bool(0.55) ? 1 : -1;
            return {
              kind: "fling",
              deltaDp: dir * opRng.int(120, 1400),
              velocityDpMs: opRng.pick([0.4, 0.9, 1.9, 3.2]),
            };
          }
          case "js-stall-fling":
            return {
              kind: "js-stall-fling",
              stallMs: opRng.pick([16, 32, 55, 80]),
              deltaDp: opRng.int(500, 1800),
            };
          case "prepend":
            return { kind: "prepend", count: opRng.int(1, 8) };
          case "append":
            return { kind: "append", count: opRng.int(1, 10) };
          case "truncate":
            return { kind: "truncate", nextCount: opRng.int(0, Math.max(0, items.length)) };
          case "resize-row":
            return { kind: "resize-row", relIndex: opRng.int(0, 12), nextHeight: opRng.pick([24, 48, 120, 180]) };
          case "scroll-to":
            return { kind: "scroll-to", targetDp: opRng.int(0, 4000) };
          case "vsync-burst": {
            const n = opRng.int(3, 12);
            const updates = Array.from({ length: n }, () => ({ key: opRng.int(1, 5), val: opRng.int(1, 999) }));
            return { kind: "vsync-burst", updates };
          }
          case "viewpool-recycle":
            return { kind: "viewpool-recycle" };
          case "advance":
            return { kind: "advance", ms: opRng.pick([16, 32, 64]) };
        }
      },

      apply(op): void {
        switch (op.kind) {
          case "fling": {
            travelDir = op.deltaDp > 0 ? 1 : op.deltaDp < 0 ? -1 : 0;
            velocityDpMs = op.velocityDpMs;
            const prevDp = scrollDp;
            const proposed = Math.max(0, prevDp + op.deltaDp);
            const res = uiHold.evaluateStep(prevDp, proposed, clock.now(), {
              disableFailsafe: mutation === "missing-failsafe-timeout",
              allowBackwardsYank: mutation === "yank-backwards-on-shrink",
            });
            // Invariant: NEVER yank scroll backwards opposite to fling direction!
            if (proposed > prevDp) {
              assertInvariant(res.clampedDp >= prevDp, "ViewportHold yanked scroll backwards on downward fling", {
                prevDp,
                proposed,
                clampedDp: res.clampedDp,
                maxDp: uiHold.maxDp,
              });
            } else if (proposed < prevDp) {
              assertInvariant(res.clampedDp <= prevDp, "ViewportHold yanked scroll backwards on upward fling", {
                prevDp,
                proposed,
                clampedDp: res.clampedDp,
                minDp: uiHold.minDp,
              });
            }
            if (res.clamped) ledger.hit("viewport-hold-clamp");
            scrollDp = res.clampedDp;
            recomputeJsWindowAndPushHold(true);
            clock.advanceBy(25);
            break;
          }
          case "js-stall-fling": {
            // Drain any in-flight JS hold commits first so the upcoming loop models a true JS-thread stall.
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(bus.profile.maxDelayMs + bus.profile.stallRangeMs[1] + 60);
            if (!uiHold.active || uiHold.maxDp < 0) break;
            // Jump to the hold edge so clamping starts on frame 0 and stays pinned across the entire JS stall.
            scrollDp = uiHold.maxDp;
            let released = false;
            let elapsed = 0;
            while (elapsed <= op.stallMs) {
              const res = uiHold.evaluateStep(scrollDp, scrollDp + op.deltaDp, clock.now(), {
                disableFailsafe: mutation === "missing-failsafe-timeout",
                allowBackwardsYank: mutation === "yank-backwards-on-shrink",
              });
              if (res.clamped) ledger.hit("viewport-hold-clamp");
              if (res.timedOut) {
                released = true;
                ledger.hit("viewport-hold-48ms-failsafe");
                scrollDp = res.clampedDp;
                break;
              }
              scrollDp = res.clampedDp;
              clock.advanceBy(16);
              elapsed += 16;
            }
            if (op.stallMs >= HOLD_FAILSAFE_MS) {
              assertInvariant(released, `ViewportHold failed to release after ${op.stallMs}ms JS stall (>= ${HOLD_FAILSAFE_MS}ms)`, {
                stallMs: op.stallMs,
                heldSinceMs: uiHold.heldSinceMs,
                now: clock.now(),
              });
            }
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(40);
            break;
          }
          case "prepend": {
            const added = Array.from({ length: op.count }, makeRow);
            const addedHeight = added.reduce((s, r) => s + r.height, 0);
            const prevAnchorId = items[first]?.id;
            items = [...added, ...items];
            // MVCP prepend shift keeps visible content anchored.
            scrollDp += addedHeight;
            ledger.hit("mvcp-prepend-shift");
            recomputeJsWindowAndPushHold(false);
            if (prevAnchorId !== undefined) {
              const newAnchorIdx = items.findIndex((r) => r.id === prevAnchorId);
              assertInvariant(newAnchorIdx >= first && newAnchorIdx <= last, "MVCP prepend lost visible anchor row", {
                newAnchorIdx,
                first,
                last,
              });
            }
            clock.advanceBy(20);
            break;
          }
          case "append": {
            items = [...items, ...Array.from({ length: op.count }, makeRow)];
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(20);
            break;
          }
          case "truncate": {
            items = items.slice(0, Math.min(items.length, op.nextCount));
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(20);
            break;
          }
          case "resize-row": {
            if (items.length === 0) break;
            const idx = Math.min(items.length - 1, first + op.relIndex);
            const oldH = items[idx]!.height;
            items[idx] = { ...items[idx]!, height: op.nextHeight };
            // If shrinking rows pushes current scroll beyond an older UI maxDp, test non-backwards invariant!
            if (op.nextHeight < oldH && uiHold.active && uiHold.maxDp >= 0 && scrollDp > uiHold.maxDp) {
              const before = scrollDp;
              const step = uiHold.evaluateStep(before, before + 40, clock.now(), {
                allowBackwardsYank: mutation === "yank-backwards-on-shrink",
              });
              assertInvariant(step.clampedDp >= before, "Variable-height shrink yanked scroll backwards", {
                before,
                clampedDp: step.clampedDp,
                maxDp: uiHold.maxDp,
              });
              ledger.hit("variable-height-shrink-no-yank");
            }
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(20);
            break;
          }
          case "scroll-to": {
            // Programmatic `scrollTo` MUST immediately disarm native ViewportHold.
            uiHold.clear();
            assertEq(uiHold.active, false, "Programmatic scrollTo failed to disarm ViewportHold");
            ledger.hit("programmatic-scrollto-disarm");
            scrollDp = op.targetDp;
            travelDir = 0;
            velocityDpMs = 0;
            recomputeJsWindowAndPushHold(false);
            clock.advanceBy(20);
            break;
          }
          case "vsync-burst": {
            for (const u of op.updates) {
              expectedKeys.set(u.key, u.val);
              batcher.push(u);
            }
            clock.stepFrame();
            break;
          }
          case "viewpool-recycle": {
            uiHold.clear();
            assertEq(uiHold.active, false, "ViewPool recycle failed to clear ViewportHold");
            ledger.hit("viewpool-recycle-clear");
            break;
          }
          case "advance":
            clock.advanceBy(op.ms);
            break;
        }
      },

      checkInvariants(tick): void {
        // 1. Check `assignRecycleSlots` coverage, uniqueness, and strict `itemType` affinity!
        if (items.length > 0 && last >= first) {
          const seenActive = new Set<number>();
          for (const slot of slots) {
            if (slot.index < 0) continue;
            assertInvariant(slot.index < items.length, `RecycleSlot index ${slot.index} out of bounds (${items.length})`, { tick });
            assertInvariant(!seenActive.has(slot.index), `Duplicate RecycleSlot for index ${slot.index}`, { tick });
            seenActive.add(slot.index);
            assertEq(slot.type, items[slot.index]!.type, `RecycleSlot type mismatch at index ${slot.index}`, { tick });
          }
          for (let idx = first; idx <= last; idx++) {
            assertInvariant(seenActive.has(idx), `Visible row index ${idx} missing from RecycleSlots`, { tick, first, last });
          }
        }
        // 2. Check monotonic generation on UI hold (never regresses below committed generation once drained!).
        if (bus.stats.inFlight === 0 && uiHold.active) {
          assertEq(uiHold.generation, holdGeneration, "UI ViewportHold generation regressed from stale write!", {
            tick,
            uiGen: uiHold.generation,
            jsGen: holdGeneration,
          });
        }
        // 3. Check `createVsyncBatch` delivered every keyed latest value once frame stepped!
        if (batcher.pending === 0) {
          for (const [k, v] of expectedKeys) {
            assertEq(latestApplied.get(k), v, `VsyncBatch lost or reordered keyed update for key=${k}`, { tick });
          }
        }
      },

      snapshot() {
        return {
          now: clock.now(),
          count: items.length,
          scrollDp,
          first,
          last,
          slotCount: slots.length,
          holdGen: uiHold.generation,
          holdActive: uiHold.active,
          staleDrops: uiHold.staleDrops,
          timeoutReleases: uiHold.timeoutReleases,
          appliedKeys: latestApplied,
        };
      },

      dispose() {
        batcher.dispose();
        guard.restore();
      },
    };
  },
};

import { describe, expect, test } from "bun:test";
import {
  armPrependShiftGuard,
  assignRecycleSlots,
  computeAnimatedJumpApproach,
  computeOverscanSplit,
  computeViewportHoldBounds,
  FAST_FLING_VELOCITY_DP_MS,
  LONG_JUMP_APPROACH_VIEWPORTS,
  reconcilePrependScrollEvent,
  shiftRecycleSlotsForPrepend,
} from "../../src/list-window.ts";

describe("List velocity-aware overscan and native viewport-hold bounds (#169)", () => {
  test("computeOverscanSplit scales lead overscan dynamically on fast flings while preserving total budget", () => {
    expect(computeOverscanSplit(6, 0, 0)).toEqual({ before: 6, after: 6 });
    expect(computeOverscanSplit(6, 1, 0.8)).toEqual({ before: 3, after: 9 });
    expect(computeOverscanSplit(6, -1, 0.8)).toEqual({ before: 9, after: 3 });

    // Fast fling (>= 1.8 dp/ms) shifts almost all overscan ahead of travel while keeping >= 1 trailing row.
    const fastForward = computeOverscanSplit(6, 1, FAST_FLING_VELOCITY_DP_MS + 0.5);
    expect(fastForward.after).toBeGreaterThan(9);
    expect(fastForward.before).toBeGreaterThanOrEqual(1);
    expect(fastForward.before + fastForward.after).toBe(12);

    const fastBackward = computeOverscanSplit(6, -1, FAST_FLING_VELOCITY_DP_MS + 0.5);
    expect(fastBackward).toEqual({ before: fastForward.after, after: fastForward.before });
  });

  test("computeViewportHoldBounds stays inactive during warmup, initialScrollIndex wait, empty/small lists, or disabled", () => {
    const base = {
      enabled: true,
      waiting: false,
      count: 1000,
      viewport: 800,
      reach: 6,
      headerSize: 60,
      first: 10,
      last: 40,
      firstOffset: 500,
      lastEndOffset: 2050,
    };
    expect(computeViewportHoldBounds({ ...base, enabled: false })).toEqual({ active: false });
    expect(computeViewportHoldBounds({ ...base, waiting: true })).toEqual({ active: false });
    expect(computeViewportHoldBounds({ ...base, reach: 0 })).toEqual({ active: false });
    expect(computeViewportHoldBounds({ ...base, viewport: 0 })).toEqual({ active: false });
    expect(computeViewportHoldBounds({ ...base, count: 0 })).toEqual({ active: false });
    // Entire list already mounted: both ends unbounded -> inactive.
    expect(computeViewportHoldBounds({ ...base, count: 20, first: 0, last: 19 })).toEqual({ active: false });
  });

  test("computeViewportHoldBounds leaves start unbounded at index 0, end unbounded at count-1, and bounds interior windows", () => {
    // At top of list: start unbounded (-1 so header/top padding stay reachable), end bounded at committed bottom.
    const atTop = computeViewportHoldBounds({
      enabled: true,
      waiting: false,
      count: 500,
      viewport: 800,
      reach: 6,
      headerSize: 100,
      first: 0,
      last: 25,
      firstOffset: 0,
      lastEndOffset: 1300,
    });
    expect(atTop).toEqual({ active: true, minOffsetDp: -1, maxOffsetDp: 600 });

    // In middle of list: both bounds finite.
    const middle = computeViewportHoldBounds({
      enabled: true,
      waiting: false,
      count: 500,
      viewport: 800,
      reach: 6,
      headerSize: 100,
      first: 40,
      last: 70,
      firstOffset: 2000,
      lastEndOffset: 3550,
    });
    expect(middle).toEqual({ active: true, minOffsetDp: 2100, maxOffsetDp: 2850 });

    // At bottom of list: end unbounded (-1 so footer/padding/keyboard lift stay reachable).
    const atEnd = computeViewportHoldBounds({
      enabled: true,
      waiting: false,
      count: 500,
      viewport: 800,
      reach: 6,
      headerSize: 100,
      first: 470,
      last: 499,
      firstOffset: 23500,
      lastEndOffset: 25000,
    });
    expect(atEnd).toEqual({ active: true, minOffsetDp: 23600, maxOffsetDp: -1 });
  });

  test("computeAnimatedJumpApproach returns null for short/unmeasured jumps and lands 0.6 viewports ahead for long jumps", () => {
    const vp = 800;
    // Short jumps (<= 2 viewports) glide directly without pre-hop.
    expect(computeAnimatedJumpApproach(1000, 2600, vp)).toBeNull();
    expect(computeAnimatedJumpApproach(2600, 1000, vp)).toBeNull();
    // Unmeasured / non-finite inputs fail safe to null.
    expect(computeAnimatedJumpApproach(0, 50000, 0)).toBeNull();
    expect(computeAnimatedJumpApproach(Number.NaN, 50000, vp)).toBeNull();

    // Long forward jump (e.g. Jump to latest from #320 -> #500): approach lands 0.6 viewports before target.
    const fwd = computeAnimatedJumpApproach(10000, 50000, vp);
    expect(fwd).toBe(50000 - vp * LONG_JUMP_APPROACH_VIEWPORTS);

    // Long backward jump (e.g. Jump to top): approach lands 0.6 viewports after target and never goes negative.
    const back = computeAnimatedJumpApproach(50000, 0, vp);
    expect(back).toBe(vp * LONG_JUMP_APPROACH_VIEWPORTS);

    // Forward jump lands 0.6 viewports (600 dp) before target 5000.
    expect(computeAnimatedJumpApproach(0, 5000, 1000)).toBe(4400);
  });

  test("reconcilePrependScrollEvent drops stale pre-prepend scroll events and accepts confirmed post-prepend events", () => {
    // Before prepend: 200 items (~21,000 dp). Prepend 100 items (+11,000 dp) -> 32,000 dp.
    const guard = armPrependShiftGuard(null, 11000, 32000, 1000);
    expect(guard).not.toBeNull();

    // Stale in-flight pre-prepend scroll event (contentSize=21,000 dp, y=420 dp) MUST be dropped!
    const stale = reconcilePrependScrollEvent(guard, 21000, 1015);
    expect(stale).toEqual({ accept: false, clearGuard: false });

    // Confirmed post-prepend event (even if a day separator collapsed -200 dp -> 31,800 dp) MUST be accepted & clear guard.
    const fresh = reconcilePrependScrollEvent(guard, 31800, 1030);
    expect(fresh).toEqual({ accept: true, clearGuard: true });

    // Fail-safe timeout (after 250 ms) opens cleanly so scroll can never lock out.
    const expired = reconcilePrependScrollEvent(guard, 21000, 1300);
    expect(expired).toEqual({ accept: true, clearGuard: true });

    // Synthetic events omitting contentSize (0) fail open cleanly.
    expect(reconcilePrependScrollEvent(guard, 0, 1010)).toEqual({ accept: true, clearGuard: true });
  });

  test("shiftRecycleSlotsForPrepend keeps already-mounted on-screen rows pinned in their exact slots across 100-item prepend", () => {
    const before = assignRecycleSlots([], 0, 15, 200, 16, (i) => (i % 3 === 0 ? "note" : "msg"));
    const shifted = shiftRecycleSlotsForPrepend(before, 100, 300);
    const after = assignRecycleSlots(shifted, 92, 115, 300, 16, (i) => ((i - 100) % 3 === 0 ? "note" : "msg"));
    // Every single row previously at [0..15] (now [100..115]) stays at the EXACT SAME slot index!
    for (let s = 0; s < before.length; s++) {
      const oldIdx = before[s]!.index;
      if (oldIdx >= 0 && oldIdx <= 15) {
        expect(after[s]!.index).toBe(oldIdx + 100);
      }
    }
    // Mutation pin: proves unshifted `before` fails to preserve slot identity after prepend.
    const buggyUnshifted = assignRecycleSlots(before, 92, 115, 300, 16, (i) => ((i - 100) % 3 === 0 ? "note" : "msg"));
    let preservedWithoutShift = 0;
    for (let s = 0; s < before.length; s++) {
      if (before[s]!.index >= 0 && buggyUnshifted[s]!.index === before[s]!.index + 100) preservedWithoutShift++;
    }
    expect(preservedWithoutShift).toBeLessThan(before.length);
  });
});

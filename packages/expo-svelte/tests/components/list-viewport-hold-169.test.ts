import { describe, expect, test } from "bun:test";
import { computeOverscanSplit, computeViewportHoldBounds, FAST_FLING_VELOCITY_DP_MS } from "../../src/list-window.ts";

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
});

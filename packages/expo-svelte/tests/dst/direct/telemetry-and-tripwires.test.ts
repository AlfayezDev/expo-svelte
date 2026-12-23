import { describe, expect, test } from "bun:test";
import {
  checkActivePerfTripwires,
  enablePerfTripwires,
  evaluatePerfTripwires,
  inspectEngineTelemetry,
  resetEngineTelemetry,
  type DirectEngineTelemetry,
  type GlobalDirectEngineJsi,
  type PerfTripwireViolation,
} from "../../../src/direct/index.ts";

function makeCleanTelemetry(overrides: Partial<DirectEngineTelemetry> = {}): DirectEngineTelemetry {
  return {
    commit: {
      commitSeq: 12,
      totalCommits: 12,
      liveSlots: 1000,
      visitedSlots: 2,
      dirtySlots: 1,
      layoutRootsRun: 0,
      layoutBoundariesHit: 1,
      textMeasures: 0,
      paintOnlyTextUpdates: 1,
      lazyCulledSlots: 500,
      emittedOps: 14,
      decodeUs: 12,
      yogaUs: 0,
      diffUs: 18,
      totalCommitUs: 30,
      maxCommitUs: 240,
      maxYogaUs: 150,
      totalVisitedSlots: 1020,
      totalLayoutRootsRun: 1,
      totalTextMeasures: 20,
      totalPaintOnlyTextUpdates: 11,
      ...overrides.commit,
    },
    motion: overrides.motion ?? {
      nodesUsed: 12,
      nodesCapacity: 511,
      nodesPeak: 16,
      bindingsUsed: 20,
      bindingsCapacity: 1024,
      bindingsPeak: 24,
      textBindingsUsed: 4,
      activeAnims: 2,
      activeTracks: 0,
      occludedPausedAnims: 0,
      layoutPropWrites: 0,
      overflowDrops: 0,
      stepUs: 45,
      maxStepUs: 90,
    },
    occludedActiveViews: overrides.occludedActiveViews ?? 0,
    hiddenEagerSlots: overrides.hiddenEagerSlots ?? 0,
  };
}

describe("Direct Engine v3 Telemetry & Perf Tripwires", () => {
  test("clean O(dirty) snapshot produces zero violations", () => {
    const violations = evaluatePerfTripwires(makeCleanTelemetry());
    expect(violations).toEqual([]);
  });

  test("catches all 7 large-scale perf anti-patterns deterministically", () => {
    const bad = makeCleanTelemetry({
      commit: {
        ...makeCleanTelemetry().commit,
        liveSlots: 1000,
        visitedSlots: 1000,
        dirtySlots: 1,
        yogaUs: 4500,
      },
      motion: {
        nodesUsed: 420,
        nodesCapacity: 511,
        nodesPeak: 420,
        bindingsUsed: 900,
        bindingsCapacity: 1024,
        bindingsPeak: 900,
        textBindingsUsed: 0,
        activeAnims: 10,
        activeTracks: 2,
        occludedPausedAnims: 0,
        layoutPropWrites: 3,
        overflowDrops: 2,
        stepUs: 500,
        maxStepUs: 900,
      },
      occludedActiveViews: 2,
      hiddenEagerSlots: 320,
    });

    const codes = evaluatePerfTripwires(bad).map((v) => v.code);
    expect(codes).toContain("YOGA_BUDGET_EXCEEDED");
    expect(codes).toContain("FULL_TREE_SWEEP");
    expect(codes).toContain("LAYOUT_PROP_ANIMATION");
    expect(codes).toContain("MOTION_CAPACITY_HIGH");
    expect(codes).toContain("MOTION_OVERFLOW");
    expect(codes).toContain("OCCLUDED_ACTIVE_WORK");
    expect(codes).toContain("EAGER_HIDDEN_SUBTREE");
  });

  test("inspectEngineTelemetry, resetEngineTelemetry, and enablePerfTripwires bridge to __svelteDirectEngine", () => {
    const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
    let resets = 0;
    const snap = makeCleanTelemetry({
      commit: { ...makeCleanTelemetry().commit, yogaUs: 3200 },
    });
    try {
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
        loadStyleAtomPool: () => 0,
        submitBatch: () => ({ status: 0 }),
        getBoundingClientRect: () => null,
        getTelemetry: () => snap,
        resetTelemetry: () => {
          resets++;
        },
      };

      expect(inspectEngineTelemetry()).toEqual(snap);
      resetEngineTelemetry();
      expect(resets).toBe(1);

      // Zero overhead / empty when disabled.
      expect(checkActivePerfTripwires()).toEqual([]);

      const seen: PerfTripwireViolation[] = [];
      const dispose = enablePerfTripwires({
        maxYogaUs: 2000,
        onViolation: (v) => seen.push(v),
      });
      const found = checkActivePerfTripwires();
      expect(found.length).toBe(1);
      expect(found[0]!.code).toBe("YOGA_BUDGET_EXCEEDED");
      expect(seen.length).toBe(1);

      dispose();
      expect(checkActivePerfTripwires()).toEqual([]);
    } finally {
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
    }
  });
});

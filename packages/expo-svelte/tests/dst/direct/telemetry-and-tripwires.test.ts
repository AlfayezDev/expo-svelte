import { describe, expect, test } from "bun:test";
import {
  CANVAS_OP_BEGIN_PATH,
  CANVAS_OP_FILL_LINEAR_GRADIENT,
  CANVAS_OP_SCRUB_SERIES,
  CANVAS_OP_STROKE,
  checkActivePerfTripwires,
  createCanvasCommands,
  createLazyMotionPress,
  createMotionValue,
  dispatchMotionFinishEvent,
  enablePerfTripwires,
  evaluatePerfTripwires,
  flushMotion,
  inspectEngineTelemetry,
  MOTION_CMD_BIND_TEXT_FORMAT,
  MOTION_CMD_RELEASE_NODE,
  MOTION_CMD_SET_TAG_VISIBILITY,
  MOTION_CMD_UNBIND_TEXT_FORMAT,
  MOTION_MAX_BINDINGS,
  MOTION_MAX_NODES,
  MOTION_PROP_CODES,
  MOTION_TEXT_FMT_ARABIC_DIGITS,
  MOTION_TEXT_FMT_CLAMP,
  MOTION_TEXT_FMT_GROUPING,
  MOTION_TEXT_FMT_STEP,
  motionBind,
  motionBindText,
  motionSetTagVisibility,
  packPluginProps,
  resetEngineTelemetry,
  resetMotionJsStateForTest,
  VisibilityState,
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

describe("Direct Engine v3 Telemetry Tripwire Evaluator & Binary Wire Encoders", () => {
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

  test("motionBindText packs UTF-8 prefix/suffix and 5 format floats into motionBatch and unbinds cleanly", () => {
    const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
    const batches: Array<{ ints: number[]; floats: number[] }> = [];
    resetMotionJsStateForTest();
    try {
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
        loadStyleAtomPool: () => 0,
        submitBatch: () => ({ status: 0 }),
        getBoundingClientRect: () => null,
        motionBatch: (ints, floats) => {
          batches.push({ ints: Array.from(ints), floats: Array.from(floats) });
          return true;
        },
      };
      const amount = createMotionValue(125000);
      const handle = motionBindText(0x40020002, amount, {
        decimals: 2,
        grouping: true,
        arabicDigits: true,
        prefix: "$",
        suffix: " ر.س",
        scale: 1,
        offset: 0,
        min: 0,
        max: 500000,
        step: 500,
      });
      flushMotion();
      expect(handle.native).toBe(true);
      expect(batches.length).toBeGreaterThan(0);
      const last = batches[batches.length - 1]!;
      const cmdIdx = last.ints.indexOf(MOTION_CMD_BIND_TEXT_FORMAT);
      expect(cmdIdx).toBeGreaterThanOrEqual(0);
      // Layout: [cmd, bid, tag, sourceId, decimals, flags, groupChar, decChar, prefixLen, ...prefixWords, suffixLen, ...suffixWords]
      expect(last.ints[cmdIdx + 2]).toBe(0x40020002);
      expect(last.ints[cmdIdx + 3]).toBe(amount.id);
      expect(last.ints[cmdIdx + 4]).toBe(2); // decimals
      expect(last.ints[cmdIdx + 5]).toBe(
        MOTION_TEXT_FMT_GROUPING | MOTION_TEXT_FMT_ARABIC_DIGITS | MOTION_TEXT_FMT_CLAMP | MOTION_TEXT_FMT_STEP,
      );
      expect(last.ints[cmdIdx + 6]).toBe(44); // ','
      expect(last.ints[cmdIdx + 7]).toBe(46); // '.'

      const unpackUtf8 = (ints: number[], start: number): { text: string; next: number } => {
        const len = ints[start]!;
        const words = (len + 3) >> 2;
        const bytes = new Uint8Array(len);
        for (let w = 0; w < words; w++) {
          const word = ints[start + 1 + w]!;
          for (let b = 0; b < 4; b++) {
            const idx = w * 4 + b;
            if (idx < len) bytes[idx] = (word >>> (b * 8)) & 0xff;
          }
        }
        return { text: new TextDecoder().decode(bytes), next: start + 1 + words };
      };
      const prefix = unpackUtf8(last.ints, cmdIdx + 8);
      const suffix = unpackUtf8(last.ints, prefix.next);
      expect(prefix.text).toBe("$");
      expect(suffix.text).toBe(" ر.س");
      expect(last.floats.slice(-5)).toEqual([1, 0, 0, 500000, 500]);

      handle.dispose();
      flushMotion();
      const unbindBatch = batches[batches.length - 1]!;
      expect(unbindBatch.ints).toContain(MOTION_CMD_UNBIND_TEXT_FORMAT);
      amount.dispose();
    } finally {
      resetMotionJsStateForTest();
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
    }
  });

  test("Phase C: createLazyMotionPress allocates 0 idle nodes, attaches on pressIn, releases on settle, and motionSetTagVisibility encodes visibility", () => {
    const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
    const batches: Array<{ ints: number[]; floats: number[] }> = [];
    resetMotionJsStateForTest();
    try {
      expect(MOTION_MAX_NODES).toBe(2048);
      expect(MOTION_MAX_BINDINGS).toBe(4096);
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
        loadStyleAtomPool: () => 0,
        submitBatch: () => ({ status: 0 }),
        getBoundingClientRect: () => null,
        motionBatch: (ints, floats) => {
          batches.push({ ints: Array.from(ints), floats: Array.from(floats) });
          return true;
        },
      };

      const press = createLazyMotionPress(0x40020004, { pressedScale: 0.94, pressedOpacity: 0.85 });
      flushMotion();
      expect(press.active).toBe(false);
      expect(batches.length).toBe(0); // Zero native motionBatch traffic while idle!

      press.pressIn();
      flushMotion();
      expect(press.active).toBe(true);
      expect(batches.length).toBe(1);

      press.pressOut();
      flushMotion();
      // Simulate spring finish event on node id 1, seq 2 (pressIn=seq 1, pressOut=seq 2).
      expect(dispatchMotionFinishEvent(1, 2, true, 0)).toBe(true);
      flushMotion();
      expect(press.active).toBe(false);
      expect(batches[batches.length - 1]!.ints).toContain(MOTION_CMD_RELEASE_NODE);

      expect(motionSetTagVisibility(0x40020004, VisibilityState.Occluded)).toBe(true);
      flushMotion();
      expect(batches[batches.length - 1]!.ints).toEqual([MOTION_CMD_SET_TAG_VISIBILITY, 0x40020004, VisibilityState.Occluded]);
    } finally {
      resetMotionJsStateForTest();
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
    }
  });

  test("Phase D: createCanvasCommands, packPluginProps, and UI-thread canvasScrubX/canvasProgress bindings pack cleanly", () => {
    const prev = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;
    const batches: Array<{ ints: number[]; floats: number[] }> = [];
    resetMotionJsStateForTest();
    try {
      const cmds = createCanvasCommands()
        .beginPath()
        .moveTo(0, 140)
        .lineTo(180, 70)
        .lineTo(360, 20)
        .lineTo(360, 160)
        .lineTo(0, 160)
        .closePath()
        .fillLinearGradient("#10b98166", "#10b98100", 0, 20, 0, 160)
        .beginPath()
        .moveTo(0, 140)
        .lineTo(180, 70)
        .lineTo(360, 20)
        .stroke("#10b981", 2.5, true)
        .scrubSeries(
          [
            [0, 140],
            [180, 70],
            [360, 20],
          ],
          { lineColor: "#94a3b8", dotColor: "#10b981", dotRadius: 5 },
        )
        .build();
      expect(cmds.ops).toContain(CANVAS_OP_BEGIN_PATH);
      expect(cmds.ops).toContain(CANVAS_OP_FILL_LINEAR_GRADIENT);
      expect(cmds.ops).toContain(CANVAS_OP_STROKE);
      expect(cmds.ops).toContain(CANVAS_OP_SCRUB_SERIES);
      expect(cmds.floats.length).toBeGreaterThan(20);

      const plugin = packPluginProps("chart-metal", { ints: [1, 2], floats: [3.5], strings: ["SAR"] });
      expect(plugin).toEqual({ pluginType: "chart-metal", ints: [1, 2], floats: [3.5], strings: ["SAR"] });

      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
        loadStyleAtomPool: () => 0,
        submitBatch: () => ({ status: 0 }),
        getBoundingClientRect: () => null,
        motionBatch: (ints, floats) => {
          batches.push({ ints: Array.from(ints), floats: Array.from(floats) });
          return true;
        },
      };
      const scrub = createMotionValue(0.5);
      const reveal = createMotionValue(1);
      const h = motionBind(0x40020010, { canvasScrubX: scrub, canvasProgress: reveal });
      flushMotion();
      expect(h.native).toBe(true);
      const lastInts = batches[batches.length - 1]!.ints;
      expect(lastInts).toContain(MOTION_PROP_CODES.canvasScrubX);
      expect(lastInts).toContain(MOTION_PROP_CODES.canvasProgress);
      h.dispose();
      scrub.dispose();
      reveal.dispose();
    } finally {
      resetMotionJsStateForTest();
      (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prev;
    }
  });
});

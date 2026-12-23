/**
 * Direct Svelte Engine Self-Observability & Dev Perf Tripwires (`src/direct/telemetry.ts`).
 *
 * Reads zero-allocation C++20 `CommitTelemetry` + `MotionTelemetry` snapshots from
 * `globalThis.__svelteDirectEngine.getTelemetry()` and evaluates structured perf tripwires
 * that catch large-scale regressions (`O(N)` commit sweeps, Yoga budget overruns, layout-prop
 * motion animations, MotionGraph pool pressure, occluded active GPU work, eager hidden subtrees).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import { getDirectEngineJsi } from "./jsi-transport.ts";

export interface DirectCommitTelemetry {
  readonly commitSeq: number;
  readonly totalCommits: number;
  readonly liveSlots: number;
  readonly visitedSlots: number;
  readonly dirtySlots: number;
  readonly layoutRootsRun: number;
  readonly layoutBoundariesHit: number;
  readonly textMeasures: number;
  readonly paintOnlyTextUpdates: number;
  readonly lazyCulledSlots: number;
  readonly emittedOps: number;
  readonly decodeUs: number;
  readonly yogaUs: number;
  readonly diffUs: number;
  readonly totalCommitUs: number;
  readonly maxCommitUs: number;
  readonly maxYogaUs: number;
  readonly totalVisitedSlots: number;
  readonly totalLayoutRootsRun: number;
  readonly totalTextMeasures: number;
  readonly totalPaintOnlyTextUpdates: number;
}

export interface DirectMotionTelemetry {
  readonly nodesUsed: number;
  readonly nodesCapacity: number;
  readonly nodesPeak: number;
  readonly bindingsUsed: number;
  readonly bindingsCapacity: number;
  readonly bindingsPeak: number;
  readonly textBindingsUsed: number;
  readonly activeAnims: number;
  readonly activeTracks: number;
  readonly occludedPausedAnims: number;
  readonly layoutPropWrites: number;
  readonly overflowDrops: number;
  readonly stepUs: number;
  readonly maxStepUs: number;
}

export interface DirectEngineTelemetry {
  readonly commit: DirectCommitTelemetry;
  readonly motion?: DirectMotionTelemetry;
  readonly occludedActiveViews?: number;
  readonly hiddenEagerSlots?: number;
}

export type PerfTripwireCode =
  | "YOGA_BUDGET_EXCEEDED"
  | "FULL_TREE_SWEEP"
  | "LAYOUT_PROP_ANIMATION"
  | "MOTION_CAPACITY_HIGH"
  | "MOTION_OVERFLOW"
  | "OCCLUDED_ACTIVE_WORK"
  | "EAGER_HIDDEN_SUBTREE";

export interface PerfTripwireViolation {
  readonly code: PerfTripwireCode;
  readonly severity: "warn" | "error";
  readonly message: string;
  readonly value: number;
  readonly threshold: number;
}

export interface PerfTripwireConfig {
  /** Max single-commit Yoga layout budget in microseconds (default `2000` = 2.0 ms). */
  readonly maxYogaUs?: number;
  /** Max ratio `visitedSlots / liveSlots` allowed on small (`dirtySlots <= 4`) mutations when `liveSlots >= 100` (default `0.25`). */
  readonly maxSweepRatio?: number;
  /** Warn when MotionGraph node or binding utilization hits or exceeds this ratio (default `0.75`). */
  readonly maxMotionUtilization?: number;
  /** Warn when more than this many hidden/collapsed slots are eagerly materialized natively (default `200`). */
  readonly maxEagerHiddenSlots?: number;
  /** Optional sink invoked for each violation when live tripwire auditing is active. */
  readonly onViolation?: (violation: PerfTripwireViolation) => void;
}

const DEFAULT_MAX_YOGA_US = 2000;
const DEFAULT_MAX_SWEEP_RATIO = 0.25;
const DEFAULT_MAX_MOTION_UTIL = 0.75;
const DEFAULT_MAX_EAGER_HIDDEN = 200;

let activeTripwireConfig: PerfTripwireConfig | null = null;

/** Pure, deterministic evaluator for engine telemetry snapshots (safe for DST and unit tests). */
export function evaluatePerfTripwires(
  snapshot: DirectEngineTelemetry,
  config: PerfTripwireConfig = {},
): PerfTripwireViolation[] {
  const maxYogaUs = config.maxYogaUs ?? DEFAULT_MAX_YOGA_US;
  const maxSweepRatio = config.maxSweepRatio ?? DEFAULT_MAX_SWEEP_RATIO;
  const maxMotionUtil = config.maxMotionUtilization ?? DEFAULT_MAX_MOTION_UTIL;
  const maxEagerHidden = config.maxEagerHiddenSlots ?? DEFAULT_MAX_EAGER_HIDDEN;

  const violations: PerfTripwireViolation[] = [];
  const c = snapshot.commit;

  if (c.yogaUs > maxYogaUs) {
    violations.push({
      code: "YOGA_BUDGET_EXCEEDED",
      severity: "warn",
      message: `Commit #${c.commitSeq} spent ${c.yogaUs}us in Yoga (budget <= ${maxYogaUs}us, roots=${c.layoutRootsRun}, textMeasures=${c.textMeasures})`,
      value: c.yogaUs,
      threshold: maxYogaUs,
    });
  }

  if (c.liveSlots >= 100 && c.dirtySlots > 0 && c.dirtySlots <= 4) {
    const ratio = c.visitedSlots / c.liveSlots;
    if (ratio > maxSweepRatio) {
      violations.push({
        code: "FULL_TREE_SWEEP",
        severity: "warn",
        message: `Small commit (dirtySlots=${c.dirtySlots}) swept ${c.visitedSlots}/${c.liveSlots} slots (${Math.round(ratio * 100)}% > ${Math.round(maxSweepRatio * 100)}%)`,
        value: ratio,
        threshold: maxSweepRatio,
      });
    }
  }

  const m = snapshot.motion;
  if (m) {
    if (m.layoutPropWrites > 0) {
      violations.push({
        code: "LAYOUT_PROP_ANIMATION",
        severity: "warn",
        message: `MotionGraph recorded ${m.layoutPropWrites} layout-mutating prop binding(s) (width/height/left/top); prefer paint-only transform/opacity or fixed-box text`,
        value: m.layoutPropWrites,
        threshold: 0,
      });
    }
    if (m.nodesCapacity > 0) {
      const nodeUtil = m.nodesUsed / m.nodesCapacity;
      if (nodeUtil >= maxMotionUtil) {
        violations.push({
          code: "MOTION_CAPACITY_HIGH",
          severity: "warn",
          message: `MotionGraph node utilization at ${m.nodesUsed}/${m.nodesCapacity} (${Math.round(nodeUtil * 100)}%)`,
          value: nodeUtil,
          threshold: maxMotionUtil,
        });
      }
    }
    if (m.bindingsCapacity > 0) {
      const bindUtil = m.bindingsUsed / m.bindingsCapacity;
      if (bindUtil >= maxMotionUtil) {
        violations.push({
          code: "MOTION_CAPACITY_HIGH",
          severity: "warn",
          message: `MotionGraph binding utilization at ${m.bindingsUsed}/${m.bindingsCapacity} (${Math.round(bindUtil * 100)}%)`,
          value: bindUtil,
          threshold: maxMotionUtil,
        });
      }
    }
    if (m.overflowDrops > 0) {
      violations.push({
        code: "MOTION_OVERFLOW",
        severity: "error",
        message: `MotionGraph dropped ${m.overflowDrops} node/binding/track allocation(s) due to pool saturation`,
        value: m.overflowDrops,
        threshold: 0,
      });
    }
  }

  if ((snapshot.occludedActiveViews ?? 0) > 0) {
    violations.push({
      code: "OCCLUDED_ACTIVE_WORK",
      severity: "warn",
      message: `${snapshot.occludedActiveViews} occluded view(s)/surface(s) remain actively ticking while covered`,
      value: snapshot.occludedActiveViews!,
      threshold: 0,
    });
  }

  if ((snapshot.hiddenEagerSlots ?? 0) > maxEagerHidden) {
    violations.push({
      code: "EAGER_HIDDEN_SUBTREE",
      severity: "warn",
      message: `${snapshot.hiddenEagerSlots} hidden/collapsed slot(s) materialized eagerly (> ${maxEagerHidden}); prefer display:none lazy culling or conditional mount`,
      value: snapshot.hiddenEagerSlots!,
      threshold: maxEagerHidden,
    });
  }

  return violations;
}

/** Reads the latest zero-alloc engine telemetry snapshot from the native JSI bridge, or `null` when unavailable. */
export function inspectEngineTelemetry(): DirectEngineTelemetry | null {
  const jsi = getDirectEngineJsi();
  if (!jsi || typeof jsi.getTelemetry !== "function") return null;
  return jsi.getTelemetry() ?? null;
}

/** Resets rolling peak/cumulative telemetry counters on the native Direct Engine core. */
export function resetEngineTelemetry(): void {
  const jsi = getDirectEngineJsi();
  if (jsi && typeof jsi.resetTelemetry === "function") {
    jsi.resetTelemetry();
  }
}

/** Enables (or disables with `null`) dev perf tripwire evaluation and returns a cleanup disposer. */
export function enablePerfTripwires(config: PerfTripwireConfig | null): () => void {
  activeTripwireConfig = config;
  return () => {
    if (activeTripwireConfig === config) activeTripwireConfig = null;
  };
}

/** Evaluates active perf tripwires against the live JSI telemetry snapshot when enabled (0 overhead when disabled). */
export function checkActivePerfTripwires(extra?: {
  readonly occludedActiveViews?: number;
  readonly hiddenEagerSlots?: number;
}): PerfTripwireViolation[] {
  if (!activeTripwireConfig) return [];
  const snap = inspectEngineTelemetry();
  if (!snap) return [];
  const merged: DirectEngineTelemetry = extra ? { ...snap, ...extra } : snap;
  const violations = evaluatePerfTripwires(merged, activeTripwireConfig);
  if (violations.length > 0) {
    const sink = activeTripwireConfig.onViolation;
    for (let i = 0; i < violations.length; i++) {
      const v = violations[i]!;
      if (sink) sink(v);
      else console.warn(`[expo-svelte perf:${v.code}] ${v.message}`);
    }
  }
  return violations;
}

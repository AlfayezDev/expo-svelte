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
export type PerfTripwireCode = "YOGA_BUDGET_EXCEEDED" | "FULL_TREE_SWEEP" | "LAYOUT_PROP_ANIMATION" | "MOTION_CAPACITY_HIGH" | "MOTION_OVERFLOW" | "OCCLUDED_ACTIVE_WORK" | "EAGER_HIDDEN_SUBTREE";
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
/** Pure, deterministic evaluator for engine telemetry snapshots (safe for DST and unit tests). */
export declare function evaluatePerfTripwires(snapshot: DirectEngineTelemetry, config?: PerfTripwireConfig): PerfTripwireViolation[];
/** Reads the latest zero-alloc engine telemetry snapshot from the native JSI bridge, or `null` when unavailable. */
export declare function inspectEngineTelemetry(): DirectEngineTelemetry | null;
/** Resets rolling peak/cumulative telemetry counters on the native Direct Engine core. */
export declare function resetEngineTelemetry(): void;
/** Enables (or disables with `null`) dev perf tripwire evaluation and returns a cleanup disposer. */
export declare function enablePerfTripwires(config: PerfTripwireConfig | null): () => void;
/** Evaluates active perf tripwires against the live JSI telemetry snapshot when enabled (0 overhead when disabled). */
export declare function checkActivePerfTripwires(extra?: {
    readonly occludedActiveViews?: number;
    readonly hiddenEagerSlots?: number;
}): PerfTripwireViolation[];

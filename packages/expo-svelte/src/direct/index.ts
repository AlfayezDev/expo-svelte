/**
 * Public entrypoint for the Air-Gapped Direct Svelte Engine Core (`src/direct/index.ts`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

export * from "./wire-constants.ts";
export * from "./slot-adapter.ts";
export * from "./command-wire.ts";
export * from "./host-context.ts";
export * from "./style-atoms.ts";
export * from "./nav-binary.ts";
export * from "./host.ts";
export * from "./jsi-transport.ts";
export * from "./motion.ts";
export * from "./gestures.ts";
export * from "./telemetry.ts";
export * from "./canvas.ts";

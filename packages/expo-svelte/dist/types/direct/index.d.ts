/**
 * Public entrypoint for the Air-Gapped Direct Svelte Engine Core (`src/direct/index.ts`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
export * from "./wire-constants.js";
export * from "./slot-adapter.js";
export * from "./command-wire.js";
export * from "./host-context.js";
export * from "./style-atoms.js";
export * from "./nav-binary.js";
export * from "./host.js";
export * from "./jsi-transport.js";
export * from "./motion.js";
export * from "./gestures.js";
export * from "./telemetry.js";
export * from "./canvas.js";

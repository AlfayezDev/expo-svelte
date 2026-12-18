/**
 * Zero Null-`ShadowNodeWrapper` Reanimated Bridge Contract (`src/fabric-bridge/reanimated-direct.ts`).
 *
 * Prevents Reanimated C++ crashes on Direct Engine nodes (`shadowNodeWrapper == null`):
 *   - Paint-only `animatedStyle` (`opacity`, `backgroundColor`, `transform`) routes directly via
 *     UI-worklet `updateProps(tag, patch)` into `AnimatedBridge` (0 `ShadowNodeWrapper` needed!).
 *   - Fabric-only Reanimated features (`CSSManager`, `entering`/`exiting`/`layout` layout animations,
 *     layout-affecting `animatedStyle`, `useAnimatedRef`) explicitly auto-promote to a `ForeignSlot`
 *     Fabric island when the Fabric bridge is enabled, OR throw a crisp diagnostic error in slim
 *     Direct-only (`fabric: false`) mode.
 */

export type ReanimatedFeatureKind =
  | "paint-style"
  | "layout-style"
  | "layout-animation"
  | "css-manager"
  | "animated-ref";

export type ReanimatedRouteDecision =
  | { readonly mode: "direct-bridge"; readonly tag: number; readonly keys: readonly string[] }
  | { readonly mode: "promote-foreign-slot"; readonly reason: string };

const DIRECT_PAINT_KEYS = new Set(["opacity", "backgroundColor", "transform"]);

export interface DirectVisualSink {
  updateDirectVisualProps(tag: number, patch: Readonly<Record<string, unknown>>): void;
}

/** Classifies an `animatedStyle` keys map as paint-only (Direct `AnimatedBridge`) vs layout-affecting (Fabric island). */
export function classifyAnimatedStyleKeys(keys: readonly string[]): "paint-style" | "layout-style" {
  for (let i = 0; i < keys.length; i++) {
    if (!DIRECT_PAINT_KEYS.has(keys[i]!)) return "layout-style";
  }
  return "paint-style";
}

/**
 * Decides whether a Reanimated attachment can drive a Direct node directly via `AnimatedBridge`
 * or requires explicit promotion to a `ForeignSlot` Fabric island. Never allows `shadowNodeWrapper = null`
 * to enter Reanimated's C++ Fabric path.
 */
export function resolveReanimatedRoute(
  tag: number,
  feature: ReanimatedFeatureKind,
  opts: { fabricEnabled: boolean; styleKeys?: readonly string[] },
): ReanimatedRouteDecision {
  if (feature === "paint-style") {
    const keys = opts.styleKeys ?? [];
    if (classifyAnimatedStyleKeys(keys) === "paint-style") {
      return { mode: "direct-bridge", tag, keys };
    }
    feature = "layout-style";
  }

  if (!opts.fabricEnabled) {
    throw new Error(
      `expo-svelte: Reanimated feature "${feature}" requires a Fabric ShadowNodeWrapper, which is disabled under \`fabric: false\`. ` +
        `Either switch to Core EngineAnimator / Svelte transitions / animate:flip (paint-only animatedStyle is supported directly), ` +
        `or re-enable \`fabric: true\` in your expo-svelte plugin options.`,
    );
  }

  return {
    mode: "promote-foreign-slot",
    reason: `Reanimated ${feature} auto-promoted to cohesive ForeignSlot Fabric island (zero null ShadowNodeWrapper).`,
  };
}

/** Dispatches a validated paint-only worklet patch straight into `AnimatedBridge` without touching Fabric. */
export function dispatchDirectAnimatedStyle(
  sink: DirectVisualSink,
  tag: number,
  patch: Readonly<Record<string, unknown>>,
): void {
  const keys = Object.keys(patch);
  if (classifyAnimatedStyleKeys(keys) !== "paint-style") {
    throw new Error(
      `dispatchDirectAnimatedStyle received non-paint key(s) [${keys.join(", ")}]; promote node via resolveReanimatedRoute() first.`,
    );
  }
  sink.updateDirectVisualProps(tag, patch);
}

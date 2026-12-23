/**
 * Declarative UI-thread scroll-driven visual motion (`ScrollDrive`) backed by C++20 `MotionGraphCore`.
 *
 * Compiles piecewise-linear interpolations, premultiplied ARGB color blends, sticky pins,
 * hide-on-scroll bars, and hysteresis thresholds directly onto `MotionGraphCore` (`motionBatch`),
 * running synchronously at 60/120Hz on both Android and iOS with zero JS wakeups.
 */
import {
  createMotionValue,
  getMotionBackend,
  motionBind,
  motionBindScroll,
  motionScrollHide,
  motionScrollSticky,
  motionScrollThreshold,
  resolveMotionTag,
  type MotionBindHandle,
  type MotionNode,
} from "./direct/index.ts";
import type { HostHandle } from "./runtime/host.ts";
import { evalUiInterpolate } from "./ui-state-core.ts";

export type ScrollExtrapolate = "clamp" | "extend" | "identity";
export type ScrollAxis = "y" | "x";
export type ScrollDriveProperty =
  | "opacity"
  | "translateX"
  | "translateY"
  | "scaleX"
  | "scaleY"
  | "rotate"
  | "borderRadius";
export type ScrollDriveColorProperty = "backgroundColor" | "borderColor";

export type ScrollTargetRef = HostHandle | number | null | undefined;

export type ScrollInterpolateBinding = {
  readonly kind: "interpolate";
  readonly target: ScrollTargetRef;
  readonly property: ScrollDriveProperty;
  readonly inputRange: readonly number[];
  readonly outputRange: readonly number[];
  readonly axis?: ScrollAxis;
  readonly extrapolate?: ScrollExtrapolate;
  readonly extrapolateLeft?: ScrollExtrapolate;
  readonly extrapolateRight?: ScrollExtrapolate;
};

export type ScrollColorBinding = {
  readonly kind: "color";
  readonly target: ScrollTargetRef;
  readonly property: ScrollDriveColorProperty;
  readonly inputRange: readonly number[];
  readonly outputRange: readonly (string | number)[];
  readonly axis?: ScrollAxis;
};

export type ScrollStickyBinding = {
  readonly kind: "sticky";
  readonly target: ScrollTargetRef;
  readonly start: number;
  readonly end?: number;
  readonly axis?: ScrollAxis;
};

export type ScrollHideBinding = {
  readonly kind: "hide";
  readonly target: ScrollTargetRef;
  readonly height: number;
  readonly threshold?: number;
  /** `true` (default) slides a top header upward (`-offset`); `false` slides a bottom bar downward (`+offset`). */
  readonly hideUp?: boolean;
  readonly axis?: ScrollAxis;
};

export type ScrollThresholdBinding = {
  readonly kind: "threshold";
  readonly threshold: number;
  readonly hysteresis?: number;
  readonly axis?: ScrollAxis;
  readonly target?: ScrollTargetRef;
  readonly onChange: (above: boolean) => void;
};

export type ScrollDriveBinding =
  | ScrollInterpolateBinding
  | ScrollColorBinding
  | ScrollStickyBinding
  | ScrollHideBinding
  | ScrollThresholdBinding;

export type ScrollDriveHandle = {
  readonly native: boolean;
  dispose(): void;
};

/** Legacy wire id constants preserved for external type/tooling compatibility. */
export const SCROLL_PROP_IDS: Readonly<Record<ScrollDriveProperty | ScrollDriveColorProperty, number>> = {
  opacity: 0,
  translateX: 1,
  translateY: 2,
  scaleX: 3,
  scaleY: 4,
  rotate: 5,
  backgroundColor: 6,
  borderRadius: 7,
  borderColor: 8,
};

export const SCROLL_EXTRAP_IDS: Readonly<Record<ScrollExtrapolate, number>> = {
  clamp: 0,
  extend: 1,
  identity: 2,
};

/** Reference evaluator matching `MotionGraphCore::interpolateFloat`. */
export { evalUiInterpolate as evalScrollInterpolate };

/** Pure JS reference evaluator matching `MotionGraphCore::evalScrollSticky`. */
export function evalScrollSticky(scrollDp: number, startDp: number, endDp?: number): number {
  if (Number.isNaN(scrollDp) || Number.isNaN(startDp) || scrollDp <= startDp) return 0;
  if (endDp === undefined || Number.isNaN(endDp) || endDp <= startDp) return scrollDp - startDp;
  return Math.min(scrollDp - startDp, endDp - startDp);
}

/** Convenience builder for scalar/transform scroll interpolation bindings. */
export function scrollInterpolate(
  target: ScrollTargetRef,
  property: ScrollDriveProperty,
  inputRange: readonly number[],
  outputRange: readonly number[],
  options?: { axis?: ScrollAxis; extrapolate?: ScrollExtrapolate; extrapolateLeft?: ScrollExtrapolate; extrapolateRight?: ScrollExtrapolate },
): ScrollInterpolateBinding {
  return { kind: "interpolate", target, property, inputRange, outputRange, ...options };
}

/** Convenience builder for premultiplied-alpha ARGB color scroll bindings. */
export function scrollColor(
  target: ScrollTargetRef,
  property: ScrollDriveColorProperty,
  inputRange: readonly number[],
  outputRange: readonly (string | number)[],
  options?: { axis?: ScrollAxis },
): ScrollColorBinding {
  return { kind: "color", target, property, inputRange, outputRange, ...options };
}

/** Convenience builder for sticky scroll pinning. */
export function scrollSticky(target: ScrollTargetRef, start: number, end?: number, axis: ScrollAxis = "y"): ScrollStickyBinding {
  return { kind: "sticky", target, start, end, axis };
}

/** Convenience builder for hide-on-scroll top headers (`hideUp: true`) or bottom bars (`hideUp: false`). */
export function scrollHide(target: ScrollTargetRef, height: number, options?: { threshold?: number; hideUp?: boolean; axis?: ScrollAxis }): ScrollHideBinding {
  return { kind: "hide", target, height, ...options };
}

/** Convenience builder for hysteresis-debounced threshold notifications back to JS. */
export function scrollThreshold(
  threshold: number,
  onChange: (above: boolean) => void,
  options?: { hysteresis?: number; axis?: ScrollAxis; target?: ScrollTargetRef },
): ScrollThresholdBinding {
  return { kind: "threshold", threshold, onChange, ...options };
}

function canResolveOrDeferTag(ref: ScrollTargetRef): boolean {
  if (resolveMotionTag(ref) > 0) return true;
  if (!ref || typeof ref !== "object") return false;
  const obj = ref as { onTagReady?: unknown; getScrollHandle?: () => { onTagReady?: unknown } | null | undefined };
  if (typeof obj.onTagReady === "function") return true;
  if (typeof obj.getScrollHandle === "function") {
    return typeof obj.getScrollHandle()?.onTagReady === "function";
  }
  return false;
}

/**
 * Attaches one or more declarative UI-thread scroll bindings to `scrollRef` via `MotionGraphCore`.
 * Works identically on both Android and iOS with zero JS scroll wakeups.
 * Safe to call during mount before native views finish committing (`onTagReady` defers cleanly).
 */
export function bindScrollDrive(scrollRef: ScrollTargetRef, bindings: readonly ScrollDriveBinding[]): ScrollDriveHandle {
  if (!canResolveOrDeferTag(scrollRef) || getMotionBackend() === null || bindings.length === 0) {
    return { native: false, dispose() {} };
  }

  const ownedNodes: MotionNode[] = [];
  const bindHandles: MotionBindHandle[] = [];
  const scrollCancels: Array<() => void> = [];
  let sourceY: MotionNode | null = null;
  let sourceX: MotionNode | null = null;

  const axisSource = (axis: ScrollAxis | undefined): MotionNode => {
    if (axis === "x") {
      if (!sourceX) {
        const mv = createMotionValue(0);
        ownedNodes.push(mv);
        scrollCancels.push(motionBindScroll(scrollRef, mv, { axis: "x" }));
        sourceX = mv;
      }
      return sourceX;
    }
    if (!sourceY) {
      const mv = createMotionValue(0);
      ownedNodes.push(mv);
      scrollCancels.push(motionBindScroll(scrollRef, mv, { axis: "y" }));
      sourceY = mv;
    }
    return sourceY;
  };

  let attachedCount = 0;
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i]!;
    if (b.kind === "threshold") {
      const src = axisSource(b.axis);
      const node = motionScrollThreshold(src, b.threshold, b.hysteresis ?? 4, b.onChange);
      if (node.id > 0) {
        ownedNodes.push(node);
        attachedCount++;
      }
      continue;
    }
    if (!canResolveOrDeferTag(b.target)) continue;
    const src = axisSource(b.axis);

    if (b.kind === "interpolate") {
      const handle = motionBind(b.target, {
        [b.property]: {
          source: src,
          input: b.inputRange,
          output: b.outputRange,
          extrapolate: b.extrapolate,
          extrapolateLeft: b.extrapolateLeft,
          extrapolateRight: b.extrapolateRight,
        },
      });
      bindHandles.push(handle);
      attachedCount++;
    } else if (b.kind === "color") {
      const handle = motionBind(b.target, {
        [b.property]: { source: src, input: b.inputRange, colors: b.outputRange },
      });
      bindHandles.push(handle);
      attachedCount++;
    } else if (b.kind === "sticky") {
      const sticky = motionScrollSticky(src, b.start, b.end);
      ownedNodes.push(sticky);
      const prop = b.axis === "x" ? "translateX" : "translateY";
      const handle = motionBind(b.target, { [prop]: sticky });
      bindHandles.push(handle);
      attachedCount++;
    } else if (b.kind === "hide") {
      const hidden = motionScrollHide(src, b.height, b.threshold ?? 8, b.hideUp !== false);
      ownedNodes.push(hidden);
      const prop = b.axis === "x" ? "translateX" : "translateY";
      const handle = motionBind(b.target, { [prop]: hidden });
      bindHandles.push(handle);
      attachedCount++;
    }
  }

  let disposed = false;
  return {
    native: attachedCount > 0,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < bindHandles.length; i++) bindHandles[i]!.dispose(true);
      for (let i = 0; i < scrollCancels.length; i++) scrollCancels[i]!();
      for (let i = ownedNodes.length - 1; i >= 0; i--) ownedNodes[i]!.dispose();
    },
  };
}

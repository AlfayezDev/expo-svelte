/**
 * Declarative UI-thread scroll-driven visual motion (`ScrollDrive`).
 *
 * Registers piecewise-linear interpolations, color blends, sticky pins, hide-on-scroll bars,
 * and hysteresis thresholds once against a scroll view tag (`SvelteEngine.scrollDrive` on Android,
 * `SvelteScrollDrive` on iOS). Every scroll frame updates target views synchronously on the
 * platform UI thread with zero JS wakeups, zero Fabric commits, and zero Reanimated load.
 */
import { requireOptionalNativeModule } from "./fabric/deps-expo.ts";
import { parseColorArgb } from "./fabric/view-configs.ts";
import type { HostHandle } from "./fabric/host.ts";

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

/** Wire ids matching `ScrollRules.kt` and `SvelteScrollDriveRules.swift`. */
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

const MAX_STOPS = 32;

type NativeScrollDriveModule = {
  scrollDrive?: (scrollTag: number, targetTag: number, op: string, args: unknown[]) => boolean;
  addListener?: (event: string, listener: (payload: { scrollTag: number; targetTag: number; id: number; above: boolean }) => void) => { remove(): void };
};

let nextBindingId = 1;
let thresholdListenerSub: { remove(): void } | null = null;
const thresholdCallbacks = new Map<number, (above: boolean) => void>();

function resolveDriveModule(): NativeScrollDriveModule | null {
  return (
    requireOptionalNativeModule<NativeScrollDriveModule>("SvelteEngine") ??
    requireOptionalNativeModule<NativeScrollDriveModule>("SvelteScrollDrive")
  );
}

function tagOf(ref: ScrollTargetRef): number {
  if (typeof ref === "number") return ref > 0 ? ref : -1;
  if (ref && typeof ref.tag === "number") return ref.tag > 0 ? ref.tag : -1;
  return -1;
}

function ensureThresholdListener(mod: NativeScrollDriveModule): void {
  if (thresholdListenerSub !== null || !mod.addListener) return;
  thresholdListenerSub = mod.addListener("scrollThreshold", (event) => {
    if (!event || typeof event.id !== "number") return;
    thresholdCallbacks.get(event.id)?.(event.above === true);
  });
}

function argbInt(color: string | number): number {
  return parseColorArgb(color);
}

/** Pure JS reference evaluator matching `ScrollRules.interpolate` for fallback and compiler equivalence tests. */
export function evalScrollInterpolate(
  x: number,
  inputs: readonly number[],
  outputs: readonly number[],
  extrapLeft: ScrollExtrapolate = "clamp",
  extrapRight: ScrollExtrapolate = "clamp",
): number {
  const count = Math.min(inputs.length, outputs.length, MAX_STOPS);
  if (count <= 0 || Number.isNaN(x)) return 0;
  if (count === 1) {
    if (x < inputs[0]! && extrapLeft === "identity") return x;
    if (x > inputs[0]! && extrapRight === "identity") return x;
    return outputs[0]!;
  }
  const firstIn = inputs[0]!;
  if (x <= firstIn) {
    if (x === firstIn || extrapLeft === "clamp") return outputs[0]!;
    if (extrapLeft === "identity") return x;
    const span = inputs[1]! - firstIn;
    return span <= 0 ? outputs[0]! : outputs[0]! + ((x - firstIn) / span) * (outputs[1]! - outputs[0]!);
  }
  const last = count - 1;
  const lastIn = inputs[last]!;
  if (x >= lastIn) {
    if (x === lastIn || extrapRight === "clamp") return outputs[last]!;
    if (extrapRight === "identity") return x;
    const span = lastIn - inputs[last - 1]!;
    return span <= 0 ? outputs[last]! : outputs[last]! + ((x - lastIn) / span) * (outputs[last]! - outputs[last - 1]!);
  }
  let i = 0;
  while (i < last - 1 && x > inputs[i + 1]!) i++;
  const span = inputs[i + 1]! - inputs[i]!;
  if (span <= 0) return outputs[i + 1]!;
  const t = Math.min(1, Math.max(0, (x - inputs[i]!) / span));
  return outputs[i]! + (outputs[i + 1]! - outputs[i]!) * t;
}

/** Pure JS reference evaluator matching `ScrollRules.stickyOffset`. */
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

/**
 * Attaches one or more declarative UI-thread scroll bindings to `scrollRef`.
 * Safe to call during mount before the native views finish committing: the native driver
 * queues early registrations and replays them as soon as both views mount.
 */
export function bindScrollDrive(scrollRef: ScrollTargetRef, bindings: readonly ScrollDriveBinding[]): ScrollDriveHandle {
  const scrollTag = tagOf(scrollRef);
  const mod = resolveDriveModule();
  if (scrollTag <= 0 || !mod?.scrollDrive || bindings.length === 0) {
    return { native: false, dispose() {} };
  }
  const registered: Array<{ targetTag: number; id: number; threshold: boolean }> = [];
  for (let i = 0; i < bindings.length; i++) {
    const b = bindings[i]!;
    const id = nextBindingId++;
    const axis = b.axis === "x" ? 1 : 0;
    if (b.kind === "threshold") {
      const targetTag = tagOf(b.target);
      ensureThresholdListener(mod);
      thresholdCallbacks.set(id, b.onChange);
      const ok = mod.scrollDrive(scrollTag, targetTag > 0 ? targetTag : 0, "threshold", [id, axis, b.threshold, b.hysteresis ?? 4]);
      if (ok) registered.push({ targetTag: targetTag > 0 ? targetTag : 0, id, threshold: true });
      else thresholdCallbacks.delete(id);
      continue;
    }
    const targetTag = tagOf(b.target);
    if (targetTag <= 0) continue;
    let ok = false;
    if (b.kind === "interpolate") {
      const n = Math.min(b.inputRange.length, b.outputRange.length, MAX_STOPS);
      const left = SCROLL_EXTRAP_IDS[b.extrapolateLeft ?? b.extrapolate ?? "clamp"];
      const right = SCROLL_EXTRAP_IDS[b.extrapolateRight ?? b.extrapolate ?? "clamp"];
      ok = mod.scrollDrive(scrollTag, targetTag, "interpolate", [
        id, axis, SCROLL_PROP_IDS[b.property],
        b.inputRange.slice(0, n), b.outputRange.slice(0, n),
        left, right,
      ]);
    } else if (b.kind === "color") {
      const n = Math.min(b.inputRange.length, b.outputRange.length, MAX_STOPS);
      const cols: number[] = [];
      for (let k = 0; k < n; k++) cols.push(argbInt(b.outputRange[k]!));
      ok = mod.scrollDrive(scrollTag, targetTag, "color", [id, axis, SCROLL_PROP_IDS[b.property], b.inputRange.slice(0, n), cols]);
    } else if (b.kind === "sticky") {
      ok = mod.scrollDrive(scrollTag, targetTag, "sticky", [id, axis, b.start, b.end ?? Number.NaN]);
    } else if (b.kind === "hide") {
      ok = mod.scrollDrive(scrollTag, targetTag, "hide", [id, axis, b.height, b.threshold ?? 8, b.hideUp !== false]);
    }
    if (ok) registered.push({ targetTag, id, threshold: false });
  }
  let disposed = false;
  return {
    native: registered.length > 0,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < registered.length; i++) {
        const r = registered[i]!;
        if (r.threshold) thresholdCallbacks.delete(r.id);
        mod.scrollDrive?.(scrollTag, r.targetTag, "unbind", [r.id]);
      }
      if (thresholdCallbacks.size === 0 && thresholdListenerSub !== null) {
        thresholdListenerSub.remove();
        thresholdListenerSub = null;
      }
    },
  };
}

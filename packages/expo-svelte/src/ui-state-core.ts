/**
 * Pure, zero-native-dependency UI-thread signal descriptors & math (`uiState`, `scrollY`, `scrollX`,
 * `keyboardHeight`, `interpolate`, `interpolateColor`) for Phase 5 compiler lowering and runtime binding.
 *
 * Intentionally imports ZERO modules from `react-native`, `expo-modules-core`, or Reanimated so it
 * can be imported by `native-props.ts`, `renderer.ts`, compiler passes, and deterministic offline tests.
 */
import { parseColorArgb } from "./fabric/color-parse.ts";

export const UI_SIGNAL_BRAND: unique symbol = Symbol.for("expo-svelte.ui-signal") as never;

export type UiExtrapolate = "clamp" | "extend" | "identity";
export type UiAxis = "y" | "x";
export type UiAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";

export type UiAnimateOptions = {
  duration?: number;
  delay?: number;
  easing?: UiAnimEasing;
};

/** Opaque handle matching `HostHandle | number | null | undefined` without importing `host.ts`. */
export type UiTargetRef = { readonly tag: number } | number | null | undefined;

export type UiScrollSignal = {
  readonly [UI_SIGNAL_BRAND]: "scroll";
  readonly axis: UiAxis;
  readonly resolve: () => UiTargetRef;
};

export type UiKeyboardSignal = {
  readonly [UI_SIGNAL_BRAND]: "keyboard";
  readonly closedOffset: number;
  readonly openedOffset: number;
  readonly enabled: boolean;
};

export type UiStateListener<T> = {
  onValue(next: T): void;
  onAnimate?(from: T, to: T, options: Required<UiAnimateOptions>): boolean;
};

export type UiStateSignal<T extends number | string = number> = {
  readonly [UI_SIGNAL_BRAND]: "state";
  value: T;
  readonly initial: T;
  animateTo(to: T, options?: UiAnimateOptions): void;
  subscribe(listener: ((value: T) => void) | UiStateListener<T>): () => void;
};

export type UiNumericSource = UiScrollSignal | UiStateSignal<number>;

export type UiInterpolatedNumber = {
  readonly [UI_SIGNAL_BRAND]: "interpolate";
  readonly source: UiNumericSource;
  readonly inputRange: readonly number[];
  readonly outputRange: readonly number[];
  readonly extrapolateLeft: UiExtrapolate;
  readonly extrapolateRight: UiExtrapolate;
  readonly initial: number;
  eval(x: number): number;
};

export type UiInterpolatedColor = {
  readonly [UI_SIGNAL_BRAND]: "interpolateColor";
  readonly source: UiNumericSource;
  readonly inputRange: readonly number[];
  readonly outputRange: readonly (string | number)[];
  readonly colorsArgb: readonly number[];
  readonly initial: number;
  evalArgb(x: number): number;
  eval(x: number): string;
};

export type UiAnySignal =
  | UiScrollSignal
  | UiKeyboardSignal
  | UiStateSignal<number>
  | UiStateSignal<string>
  | UiInterpolatedNumber
  | UiInterpolatedColor;

export type UiNumericSignalValue = UiStateSignal<number> | UiInterpolatedNumber | UiScrollSignal | UiKeyboardSignal;
export type UiColorSignalValue = UiStateSignal<string> | UiInterpolatedColor;
export type UiTransformOp =
  | { translateX: number | UiNumericSignalValue }
  | { translateY: number | UiNumericSignalValue }
  | { scale: number | UiNumericSignalValue }
  | { scaleX: number | UiNumericSignalValue }
  | { scaleY: number | UiNumericSignalValue }
  | { rotate: string | UiNumericSignalValue };
export type UiEnhancedStyle<Base> =
  | Base
  | (Omit<Base, "opacity" | "borderRadius" | "backgroundColor" | "borderColor" | "transform"> & {
      opacity?: number | UiNumericSignalValue;
      borderRadius?: number | UiNumericSignalValue;
      backgroundColor?: string | number | UiColorSignalValue;
      borderColor?: string | number | UiColorSignalValue;
      transform?: ReadonlyArray<UiTransformOp | Record<string, unknown>> | string;
    });
export type UiStyleProp<Base, NativeProp = never> =
  | NativeProp
  | UiEnhancedStyle<Base>
  | false
  | null
  | undefined
  | void
  | ""
  | ReadonlyArray<UiStyleProp<Base, NativeProp>>;

export type UiDriveScalarKey =
  | "opacity"
  | "borderRadius"
  | "translateX"
  | "translateY"
  | "scale"
  | "scaleX"
  | "scaleY"
  | "rotate";

export type UiDriveColorKey = "backgroundColor" | "borderColor";
export type UiDriveKey = UiDriveScalarKey | UiDriveColorKey;

export type UiStyleSpec = Partial<Record<UiDriveKey, UiAnySignal>> & {
  transform?: ReadonlyArray<Record<string, unknown>>;
};

export type UiStyleEntry = {
  readonly property: UiDriveKey;
  readonly signal: UiAnySignal;
};

export type ExtractedUiStyle = {
  readonly staticStyle: unknown;
  readonly entries: readonly UiStyleEntry[];
};

const MAX_STOPS = 32;

const SCALAR_KEYS = new Set<string>([
  "opacity",
  "borderRadius",
  "translateX",
  "translateY",
  "scale",
  "scaleX",
  "scaleY",
  "rotate",
]);

const COLOR_KEYS = new Set<string>(["backgroundColor", "borderColor"]);

export function isUiSignal(value: unknown): value is UiAnySignal {
  return value !== null && typeof value === "object" && UI_SIGNAL_BRAND in value;
}

/** Pure JS piecewise-linear interpolation matching `ScrollRules.kt` and `SvelteScrollDriveRules.swift` bit-for-bit. */
export function evalUiInterpolate(
  x: number,
  inputs: readonly number[],
  outputs: readonly number[],
  extrapLeft: UiExtrapolate = "clamp",
  extrapRight: UiExtrapolate = "clamp",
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

/** Premultiplied-alpha ARGB blend matching `ScrollRules.blendArgb` and `SvelteScrollDriveRules.blendArgb`. */
export function blendArgb(from: number, to: number, tRaw: number): number {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t <= 0) return from | 0;
  if (t >= 1) return to | 0;
  const u0 = from >>> 0;
  const u1 = to >>> 0;
  const a0 = ((u0 >>> 24) & 0xff) / 255;
  const a1 = ((u1 >>> 24) & 0xff) / 255;
  const a = a0 + (a1 - a0) * t;
  if (a <= 1e-6) return 0;
  const r0 = ((u0 >>> 16) & 0xff) * a0;
  const g0 = ((u0 >>> 8) & 0xff) * a0;
  const b0 = (u0 & 0xff) * a0;
  const r1 = ((u1 >>> 16) & 0xff) * a1;
  const g1 = ((u1 >>> 8) & 0xff) * a1;
  const b1 = (u1 & 0xff) * a1;
  const ai = Math.max(0, Math.min(255, Math.round(a * 255)));
  const ri = Math.max(0, Math.min(255, Math.round((r0 + (r1 - r0) * t) / a)));
  const gi = Math.max(0, Math.min(255, Math.round((g0 + (g1 - g0) * t) / a)));
  const bi = Math.max(0, Math.min(255, Math.round((b0 + (b1 - b0) * t) / a)));
  return ((ai << 24) | (ri << 16) | (gi << 8) | bi) | 0;
}

/** Piecewise premultiplied-alpha ARGB interpolation matching `ScrollRules.interpolateColor`. */
export function evalUiInterpolateColor(x: number, inputs: readonly number[], colorsArgb: readonly number[]): number {
  const count = Math.min(inputs.length, colorsArgb.length, MAX_STOPS);
  if (count <= 0) return 0;
  if (count === 1 || Number.isNaN(x) || x <= inputs[0]!) return colorsArgb[0]! | 0;
  const last = count - 1;
  if (x >= inputs[last]!) return colorsArgb[last]! | 0;
  let i = 0;
  while (i < last - 1 && x > inputs[i + 1]!) i++;
  const span = inputs[i + 1]! - inputs[i]!;
  if (span <= 0) return colorsArgb[i + 1]! | 0;
  return blendArgb(colorsArgb[i]!, colorsArgb[i + 1]!, (x - inputs[i]!) / span);
}

export function argbToCssRgba(argb: number): string {
  const u = argb >>> 0;
  const a = ((u >>> 24) & 0xff) / 255;
  const r = (u >>> 16) & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = u & 0xff;
  if (a >= 0.999) {
    const hex = ((r << 16) | (g << 8) | b).toString(16).padStart(6, "0");
    return `#${hex}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(4))})`;
}

/** Vertical scroll offset signal bound directly to a `ScrollView` / `List` handle or lazy getter. */
export function scrollY(target: UiTargetRef | (() => UiTargetRef)): UiScrollSignal {
  const resolve = typeof target === "function" ? target : () => target;
  return { [UI_SIGNAL_BRAND]: "scroll", axis: "y", resolve };
}

/** Horizontal scroll offset signal bound directly to a `ScrollView` / `List` handle or lazy getter. */
export function scrollX(target: UiTargetRef | (() => UiTargetRef)): UiScrollSignal {
  const resolve = typeof target === "function" ? target : () => target;
  return { [UI_SIGNAL_BRAND]: "scroll", axis: "x", resolve };
}

/** Frame-synchronized native keyboard height signal (`KeyboardDrive` on Android, `SvelteKeyboardDrive` on iOS). */
export function keyboardHeight(options?: { closedOffset?: number; openedOffset?: number; enabled?: boolean }): UiKeyboardSignal {
  return {
    [UI_SIGNAL_BRAND]: "keyboard",
    closedOffset: options?.closedOffset ?? 0,
    openedOffset: options?.openedOffset ?? 0,
    enabled: options?.enabled !== false,
  };
}

/** Imperative UI-thread mutable value driving `flushVisualBatch` and `EngineAnimator` with zero Fabric clones. */
export function uiState(initial: number): UiStateSignal<number>;
export function uiState(initial: string): UiStateSignal<string>;
export function uiState<T extends number | string>(initial: T): UiStateSignal<T>;
export function uiState<T extends number | string>(initial: T): UiStateSignal<T> {
  let current = initial;
  const listeners = new Set<UiStateListener<T>>();
  return {
    [UI_SIGNAL_BRAND]: "state",
    initial,
    get value() {
      return current;
    },
    set value(next: T) {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of listeners) listener.onValue(next);
    },
    animateTo(to: T, options?: UiAnimateOptions) {
      const from = current;
      const opts: Required<UiAnimateOptions> = {
        duration: Math.max(0, Math.round(options?.duration ?? 220)),
        delay: Math.max(0, Math.round(options?.delay ?? 0)),
        easing: options?.easing ?? "cubicOut",
      };
      current = to;
      for (const listener of listeners) {
        const handled = opts.duration > 0 && listener.onAnimate ? listener.onAnimate(from, to, opts) : false;
        if (!handled) listener.onValue(to);
      }
    },
    subscribe(listener: ((value: T) => void) | UiStateListener<T>) {
      const wrapped: UiStateListener<T> = typeof listener === "function" ? { onValue: listener } : listener;
      listeners.add(wrapped);
      return () => {
        listeners.delete(wrapped);
      };
    },
  };
}

/** Piecewise-linear UI-thread scalar interpolation backed by `ScrollDrive` or `uiState` visual batches. */
export function interpolate(
  source: UiNumericSource,
  inputRange: readonly number[],
  outputRange: readonly number[],
  options?: { extrapolate?: UiExtrapolate; extrapolateLeft?: UiExtrapolate; extrapolateRight?: UiExtrapolate },
): UiInterpolatedNumber {
  const n = Math.min(inputRange.length, outputRange.length, MAX_STOPS);
  const ins = inputRange.slice(0, n);
  const outs = outputRange.slice(0, n);
  const extrapLeft = options?.extrapolateLeft ?? options?.extrapolate ?? "clamp";
  const extrapRight = options?.extrapolateRight ?? options?.extrapolate ?? "clamp";
  const evalAt = (x: number) => evalUiInterpolate(x, ins, outs, extrapLeft, extrapRight);
  const initialInput = source[UI_SIGNAL_BRAND] === "state" ? source.value : 0;
  return {
    [UI_SIGNAL_BRAND]: "interpolate",
    source,
    inputRange: ins,
    outputRange: outs,
    extrapolateLeft: extrapLeft,
    extrapolateRight: extrapRight,
    initial: evalAt(initialInput),
    eval: evalAt,
  };
}

/** Premultiplied-alpha UI-thread color interpolation backed by `ScrollDrive` or `uiState` visual batches. */
export function interpolateColor(
  source: UiNumericSource,
  inputRange: readonly number[],
  outputRange: readonly (string | number)[],
): UiInterpolatedColor {
  const n = Math.min(inputRange.length, outputRange.length, MAX_STOPS);
  const ins = inputRange.slice(0, n);
  const outs = outputRange.slice(0, n);
  const colorsArgb = outs.map((c) => parseColorArgb(c));
  const evalArgb = (x: number) => evalUiInterpolateColor(x, ins, colorsArgb);
  const initialInput = source[UI_SIGNAL_BRAND] === "state" ? source.value : 0;
  return {
    [UI_SIGNAL_BRAND]: "interpolateColor",
    source,
    inputRange: ins,
    outputRange: outs,
    colorsArgb,
    initial: evalArgb(initialInput),
    evalArgb,
    eval: (x: number) => argbToCssRgba(evalArgb(x)),
  };
}

function initialStaticValue(property: UiDriveKey, signal: UiAnySignal): number | string | undefined {
  switch (signal[UI_SIGNAL_BRAND]) {
    case "interpolate":
      return property === "rotate" ? `${signal.initial}deg` : signal.initial;
    case "interpolateColor":
      return argbToCssRgba(signal.initial);
    case "state":
      if (property === "rotate" && typeof signal.value === "number") return `${signal.value}deg`;
      return signal.value;
    case "scroll":
      return property === "rotate" ? "0deg" : 0;
    case "keyboard":
      return signal.closedOffset;
  }
}

/** Fast O(N) probe: true iff `style` (nested style object/array/transform) contains at least one UI-thread signal. */
export function hasUiSignal(style: unknown): boolean {
  if (!style || typeof style !== "object") return false;
  if (isUiSignal(style)) return true;
  if (Array.isArray(style)) {
    for (let i = 0; i < style.length; i++) if (hasUiSignal(style[i])) return true;
    return false;
  }
  const obj = style as Record<string, unknown>;
  for (const key in obj) {
    const val = obj[key];
    if (isUiSignal(val)) return true;
    if (key === "transform" && Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        const op = val[i];
        if (op && typeof op === "object") {
          for (const opKey in op as Record<string, unknown>) {
            if (isUiSignal((op as Record<string, unknown>)[opKey])) return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * Splits a React Native style (object or nested array) containing UI-thread signals into:
 * 1. `staticStyle`: a plain React Native style where each signal is replaced by its Frame-0 initial value, and
 * 2. `entries`: the ordered list of `(property, signal)` bindings for native UI-thread attachment.
 */
export function extractUiStyle(style: unknown): ExtractedUiStyle {
  if (!hasUiSignal(style)) return { staticStyle: style, entries: [] };
  const entries: UiStyleEntry[] = [];

  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      const out: unknown[] = new Array(node.length);
      for (let i = 0; i < node.length; i++) out[i] = visit(node[i]);
      return out;
    }
    const obj = node as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const key in obj) {
      const val = obj[key];
      if (isUiSignal(val)) {
        if (SCALAR_KEYS.has(key) || COLOR_KEYS.has(key)) {
          const prop = key as UiDriveKey;
          entries.push({ property: prop, signal: val });
          const init = initialStaticValue(prop, val);
          // Transform shorthand properties (`translateY`, `scale`, etc.) are not standalone RN style keys;
          // keep them out of Fabric's style object unless they live inside `transform: [...]`.
          if (key === "opacity" || key === "borderRadius" || key === "backgroundColor" || key === "borderColor") {
            if (init !== undefined) copy[key] = init;
          }
        }
        continue;
      }
      if (key === "transform" && Array.isArray(val)) {
        const nextTransform: Record<string, unknown>[] = [];
        for (let i = 0; i < val.length; i++) {
          const op = val[i];
          if (!op || typeof op !== "object") continue;
          const opRec = op as Record<string, unknown>;
          const nextOp: Record<string, unknown> = {};
          let hasOp = false;
          for (const opKey in opRec) {
            const opVal = opRec[opKey];
            if (isUiSignal(opVal) && SCALAR_KEYS.has(opKey)) {
              const prop = opKey as UiDriveKey;
              entries.push({ property: prop, signal: opVal });
              const init = initialStaticValue(prop, opVal);
              if (init !== undefined) {
                nextOp[opKey] = init;
                hasOp = true;
              }
            } else {
              nextOp[opKey] = opVal;
              hasOp = true;
            }
          }
          if (hasOp) nextTransform.push(nextOp);
        }
        if (nextTransform.length > 0) copy.transform = nextTransform;
        continue;
      }
      copy[key] = val;
    }
    return copy;
  };

  return { staticStyle: visit(style), entries };
}

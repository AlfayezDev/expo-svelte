/** Native UI-thread motion graph batched via `DirectMotionBackend`. */

import { parseColorArgb } from "../runtime/color-parse.ts";
import type { DirectRect } from "./host-context.ts";
import { getDirectEngineJsi, getMotionBackend } from "./jsi-transport.ts";

// Wire opcodes must match MotionGraphCore.h, MotionGraphCoreJni.kt, and DirectMotionAndGestureHost.swift.
export const MOTION_MAX_NODES = 2048;
export const MOTION_MAX_BINDINGS = 4096;
export const MOTION_MAX_STOPS = 8;

export const MOTION_CMD_CREATE_VALUE = 1;
export const MOTION_CMD_SET_VALUE = 2;
export const MOTION_CMD_TIMING = 3;
export const MOTION_CMD_SPRING = 4;
export const MOTION_CMD_CANCEL = 5;
export const MOTION_CMD_RELEASE_NODE = 6;
export const MOTION_CMD_DERIVE = 7;
export const MOTION_CMD_BIND_PROP = 8;
export const MOTION_CMD_UNBIND_PROP = 9;
export const MOTION_CMD_UNBIND_TAG = 10;
export const MOTION_CMD_BIND_SCROLL = 11;
export const MOTION_CMD_BIND_KEYBOARD = 12;
export const MOTION_CMD_SEQUENCE_STEP = 13;
export const MOTION_CMD_DECAY = 14;
export const MOTION_CMD_SET_NODE_OWNER = 15;
export const MOTION_CMD_KEYFRAME_TRACK = 16;
export const MOTION_CMD_CANCEL_TRACK = 17;
export const MOTION_CMD_ARM_FLIP = 18;
export const MOTION_CMD_UNBIND_KEYBOARD = 19;
export const MOTION_CMD_UNBIND_PROP_RESTORE = 20;
export const MOTION_CMD_BIND_TEXT_FORMAT = 21;
export const MOTION_CMD_UNBIND_TEXT_FORMAT = 22;
export const MOTION_CMD_SET_TAG_VISIBILITY = 23;

export const MOTION_TEXT_FMT_GROUPING = 1 << 0;
export const MOTION_TEXT_FMT_ARABIC_DIGITS = 1 << 1;
export const MOTION_TEXT_FMT_PLUS_SIGN = 1 << 2;
export const MOTION_TEXT_FMT_CLAMP = 1 << 3;
export const MOTION_TEXT_FMT_STEP = 1 << 4;

export const MOTION_ANIM_TIMING = 1;
export const MOTION_ANIM_SPRING = 2;

export const MOTION_EASE_LINEAR = 0;
export const MOTION_EASE_CUBIC_OUT = 1;
export const MOTION_EASE_CUBIC_IN_OUT = 2;
export const MOTION_EASE_QUAD_OUT = 3;
export const MOTION_EASE_BEZIER = 4;

export const MOTION_EXTRAP_CLAMP = 0;
export const MOTION_EXTRAP_EXTEND = 1;
export const MOTION_EXTRAP_IDENTITY = 2;
export const MOTION_EXTRAP_DUAL_FLAG = 0x100;

export const MOTION_OP_INTERP = 1;
export const MOTION_OP_ADD = 2;
export const MOTION_OP_SUB = 3;
export const MOTION_OP_MUL = 4;
export const MOTION_OP_DIV = 5;
export const MOTION_OP_MIN = 6;
export const MOTION_OP_MAX = 7;
export const MOTION_OP_CLAMP = 8;
export const MOTION_OP_AFFINE = 9;
export const MOTION_OP_STEP = 10;
export const MOTION_OP_ABS = 11;
export const MOTION_OP_SCROLL_STICKY = 12;
export const MOTION_OP_SCROLL_HIDE = 13;
export const MOTION_OP_SCROLL_THRESHOLD = 14;

export const MOTION_TRACK_OPACITY = 1 << 0;
export const MOTION_TRACK_TRANSFORM = 1 << 1;
export const MOTION_TRACK_BG = 1 << 2;
export const MOTION_TRACK_RADIUS = 1 << 3;
export const MOTION_TRACK_BORDER_COLOR = 1 << 4;

export const MOTION_FILL_NONE = 0;
export const MOTION_FILL_FORWARDS = 1;
export const MOTION_FILL_BACKWARDS = 2;
export const MOTION_FILL_BOTH = 3;

export const MOTION_THRESHOLD_FINISH_SEQ = 0x3fffffff;

export const MOTION_PROP_CODES = {
  opacity: 1,
  translateX: 2,
  translateY: 3,
  scaleX: 4,
  scaleY: 5,
  scale: 6,
  rotate: 7,
  backgroundColor: 8,
  borderColor: 9,
  borderRadius: 10,
  zIndex: 11,
  width: 12,
  height: 13,
  top: 14,
  originX: 15,
  originY: 16,
  left: 17,
  pointerEvents: 18,
  textColor: 19,
  canvasScrubX: 20,
  canvasProgress: 21,
} as const;

export type MotionPropName = keyof typeof MOTION_PROP_CODES;
export type MotionColorPropName = "backgroundColor" | "borderColor" | "textColor";
export type MotionScalarPropName = Exclude<MotionPropName, MotionColorPropName>;
export type MotionExtrapolate = "clamp" | "extend" | "identity";
export type MotionEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut" | readonly [number, number, number, number];

export interface MotionTargetLike {
  readonly tag?: number;
  readonly getNativeTag?: () => number | null | undefined;
  readonly getScrollHandle?: () => { readonly tag?: number; readonly onTagReady?: (fn: (tag: number) => void) => () => void } | null | undefined;
  readonly onTagReady?: (fn: (tag: number) => void) => () => void;
  readonly getBoundingClientRect?: () => DirectRect | null;
}
export type MotionTargetRef = MotionTargetLike | number | null | undefined;

export interface MotionTimingOptions {
  readonly duration?: number;
  readonly easing?: MotionEasing;
  readonly delay?: number;
  readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}

export interface MotionSpringOptions {
  readonly stiffness?: number;
  readonly damping?: number;
  readonly mass?: number;
  readonly velocity?: number;
  readonly overshootClamping?: boolean;
  readonly restDisplacementThreshold?: number;
  readonly restSpeedThreshold?: number;
  readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}

export interface MotionDecayOptions {
  readonly velocity: number;
  readonly deceleration?: number;
  readonly clamp?: readonly [number, number];
  readonly onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void;
}

export type MotionSequenceStep =
  | { readonly kind: "timing"; readonly toValue: number; readonly duration?: number; readonly easing?: MotionEasing; readonly delay?: number }
  | {
      readonly kind: "spring";
      readonly toValue: number;
      readonly stiffness?: number;
      readonly damping?: number;
      readonly mass?: number;
      readonly overshootClamping?: boolean;
      readonly restDisplacementThreshold?: number;
      readonly restSpeedThreshold?: number;
    };

export interface MotionNode {
  readonly id: number;
  dispose(): void;
}

export interface MotionValue extends MotionNode {
  value: number;
  set(v: number): void;
  timing(toValue: number, options?: MotionTimingOptions): void;
  spring(toValue: number, options?: MotionSpringOptions): void;
  decay(options: MotionDecayOptions): void;
  sequence(steps: readonly MotionSequenceStep[], onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void): void;
  cancel(): void;
}

export type MotionDerived = MotionNode;

export type MotionScalarBindingSpec =
  | MotionNode
  | readonly [MotionNode, readonly number[], readonly number[], MotionExtrapolate?]
  | {
      readonly source: MotionNode;
      readonly input?: readonly number[];
      readonly output?: readonly number[];
      readonly extrapolate?: MotionExtrapolate;
      readonly extrapolateLeft?: MotionExtrapolate;
      readonly extrapolateRight?: MotionExtrapolate;
    };

export interface MotionColorBindingSpec {
  readonly source: MotionNode;
  readonly input: readonly number[];
  readonly colors: readonly (string | number)[];
  readonly extrapolate?: MotionExtrapolate;
}

export type MotionBindingsMap = Partial<Record<MotionScalarPropName, MotionScalarBindingSpec>> &
  Partial<Record<MotionColorPropName, MotionColorBindingSpec>>;

export interface MotionBindHandle {
  readonly tag: number;
  readonly native: boolean;
  dispose(restoreBase?: boolean): void;
}

const freeNodeIds: number[] = [];
let nextNodeId = 1;
const freeBindingIds: number[] = [];
let nextBindingId = 1;
let nextSeq = 1;

const pendingInts: number[] = [];
const pendingFloats: number[] = [];
let flushScheduled = false;

interface FinishEntry {
  readonly seq: number;
  readonly cb: (finished: boolean, value: number, finishedAtMs?: number) => void;
}

const activeValues = new Map<number, { syncValue(v: number): void; syncFromFinish(seq: number, v: number): void }>();
const finishCallbacks = new Map<number, FinishEntry>();
const thresholdCallbacks = new Map<number, (above: boolean) => void>();
let trackFinishHandler: ((id: number, finished: boolean) => void) | null = null;

export function registerMotionTrackFinishHandler(handler: ((id: number, finished: boolean) => void) | null): void {
  trackFinishHandler = handler;
}

function allocNodeId(): number {
  if (freeNodeIds.length > 0) return freeNodeIds.pop()!;
  if (nextNodeId < MOTION_MAX_NODES) return nextNodeId++;
  return 0;
}

function releaseNodeId(id: number): void {
  if (id > 0 && id < MOTION_MAX_NODES) {
    activeValues.delete(id);
    finishCallbacks.delete(id);
    thresholdCallbacks.delete(id);
    freeNodeIds.push(id);
  }
}

function allocBindingId(): number {
  if (freeBindingIds.length > 0) return freeBindingIds.pop()!;
  if (nextBindingId < MOTION_MAX_BINDINGS) return nextBindingId++;
  return 0;
}

function releaseBindingId(id: number): void {
  if (id > 0 && id < MOTION_MAX_BINDINGS) freeBindingIds.push(id);
}

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(flushMotion);
}

export function flushMotion(): boolean {
  flushScheduled = false;
  if (pendingInts.length === 0) return true;
  const ints = new Int32Array(pendingInts);
  const floats = new Float32Array(pendingFloats);
  pendingInts.length = 0;
  pendingFloats.length = 0;
  const backend = getMotionBackend();
  if (!backend) return false;
  return backend.motionBatch(ints, floats);
}

export function resetMotionJsStateForTest(): void {
  pendingInts.length = 0;
  pendingFloats.length = 0;
  flushScheduled = false;
  freeNodeIds.length = 0;
  freeBindingIds.length = 0;
  nextNodeId = 1;
  nextBindingId = 1;
  nextSeq = 1;
  activeValues.clear();
  finishCallbacks.clear();
  thresholdCallbacks.clear();
  trackFinishHandler = null;
}

/** Internal helper for gesture host to mirror native-driven values back to JS without echoing `SET_VALUE`. */
export function syncMotionValueMirror(id: number, value: number): void {
  if (id > 0 && Number.isFinite(value)) {
    activeValues.get(id)?.syncValue(value);
  }
}

/** Routes a `motionFinish` event from `DirectEventRing` (value anims, keyframe tracks, and scroll thresholds). */
export function dispatchMotionFinishEvent(
  id: number,
  seq: number,
  finished: boolean,
  value: number,
  finishedAtMs?: number,
): boolean {
  if (seq === MOTION_THRESHOLD_FINISH_SEQ) {
    const cb = thresholdCallbacks.get(id);
    if (!cb) return false;
    cb(finished);
    return true;
  }
  if (id >= MOTION_MAX_NODES) {
    if (!trackFinishHandler) return false;
    trackFinishHandler(id, finished);
    return true;
  }
  activeValues.get(id)?.syncFromFinish(seq, value);
  const entry = finishCallbacks.get(id);
  if (!entry || entry.seq !== seq) return false;
  finishCallbacks.delete(id);
  entry.cb(finished, value, finishedAtMs);
  return true;
}

/** Resolves a Svelte ref (`bind:this`), `<List>`, or raw numeric tag to a native view tag (`-1` if unmounted). */
export function resolveMotionTag(ref: MotionTargetRef): number {
  if (typeof ref === "number") return ref > 0 ? ref : -1;
  if (!ref || typeof ref !== "object") return -1;
  if (typeof ref.tag === "number" && ref.tag > 0) return ref.tag;
  if (typeof ref.getNativeTag === "function") {
    const t = ref.getNativeTag();
    if (typeof t === "number" && t > 0) return t;
  }
  if (typeof ref.getScrollHandle === "function") {
    const h = ref.getScrollHandle();
    if (h && typeof h.tag === "number" && h.tag > 0) return h.tag;
  }
  return -1;
}

/**
 * Runs `fn(tag)` immediately if `ref` already has a committed native tag (`> 0`), or defers via
 * `DirectHostHandle.onTagReady` until right after the node's `OP_CREATE` commits on C++ Core.
 * Returns a cancellation function that suppresses deferred execution if disposed before commit.
 */
export function whenMotionTagReady(ref: MotionTargetRef, fn: (tag: number) => void): () => void {
  // Prefer `onTagReady` first: it executes synchronously when `committedOnCore` is already true,
  // and defers until right after `submitBatch` (`OP_CREATE`) when called from an early `ref` callback.
  if (ref && typeof ref === "object") {
    if (typeof ref.onTagReady === "function") {
      return ref.onTagReady(fn);
    }
    if (typeof ref.getScrollHandle === "function") {
      const h = ref.getScrollHandle();
      if (h && typeof h.onTagReady === "function") {
        return h.onTagReady(fn);
      }
    }
  }
  const tag = resolveMotionTag(ref);
  if (tag > 0) {
    fn(tag);
  }
  return () => {};
}

/** Synchronous, zero-callback native layout/bounds readback backed by `DirectEngineCore::getBoundingClientRect` or iOS Fabric. */
export function measureNodeRect(ref: MotionTargetRef, includeTransform = true): DirectRect | null {
  const jsi = getDirectEngineJsi();
  if (ref && typeof ref === "object" && typeof ref.getBoundingClientRect === "function") {
    const rect = ref.getBoundingClientRect();
    if (includeTransform || !jsi) return rect;
  }
  const tag = resolveMotionTag(ref);
  if (tag <= 0) return null;
  const backend = jsi ?? getMotionBackend();
  if (!backend?.getBoundingClientRect) return null;
  return backend.getBoundingClientRect(tag, includeTransform);
}

function encodeEasing(easing: MotionEasing | undefined): [number, number, number, number, number] {
  if (!easing || easing === "cubicOut") return [MOTION_EASE_CUBIC_OUT, 0, 0, 0, 0];
  if (easing === "linear") return [MOTION_EASE_LINEAR, 0, 0, 0, 0];
  if (easing === "cubicInOut") return [MOTION_EASE_CUBIC_IN_OUT, 0, 0, 0, 0];
  if (easing === "quadOut") return [MOTION_EASE_QUAD_OUT, 0, 0, 0, 0];
  return [MOTION_EASE_BEZIER, easing[0], easing[1], easing[2], easing[3]];
}

function encodeSingleExtrap(extrap: MotionExtrapolate | undefined): number {
  if (extrap === "extend") return MOTION_EXTRAP_EXTEND;
  if (extrap === "identity") return MOTION_EXTRAP_IDENTITY;
  return MOTION_EXTRAP_CLAMP;
}

function encodeExtrap(
  extrap: MotionExtrapolate | undefined,
  left?: MotionExtrapolate,
  right?: MotionExtrapolate,
): number {
  if (left !== undefined || right !== undefined) {
    const l = encodeSingleExtrap(left ?? extrap);
    const r = encodeSingleExtrap(right ?? extrap);
    return l === r ? l : MOTION_EXTRAP_DUAL_FLAG | (l & 3) | ((r & 3) << 2);
  }
  return encodeSingleExtrap(extrap);
}

function hasNativeMotion(): boolean {
  return getMotionBackend() !== null;
}

export function createMotionValue(initial: number): MotionValue {
  // Avoid allocating process-wide native node IDs or scheduling microtasks on SSR / non-Direct hosts.
  const id = hasNativeMotion() ? allocNodeId() : 0;
  let cur = Number.isFinite(initial) ? initial : 0;
  let activeSeq = 0;
  let cancelledSeq = 0;
  let disposed = false;

  if (id > 0) {
    pendingInts.push(MOTION_CMD_CREATE_VALUE, id);
    pendingFloats.push(cur);
    scheduleFlush();
    activeValues.set(id, {
      syncValue(v: number) {
        if (Number.isFinite(v)) cur = v;
      },
      syncFromFinish(seq: number, v: number) {
        if ((seq === activeSeq || (cancelledSeq !== 0 && seq === cancelledSeq)) && Number.isFinite(v)) {
          cur = v;
          if (seq === cancelledSeq) cancelledSeq = 0;
        }
      },
    });
  }

  const mv: MotionValue = {
    get id() {
      return id;
    },
    get value() {
      return cur;
    },
    set value(next: number) {
      mv.set(next);
    },
    set(next: number) {
      if (disposed || !Number.isFinite(next)) return;
      cur = next;
      cancelledSeq = 0;
      activeSeq = nextSeq++;
      if (id <= 0) return;
      finishCallbacks.delete(id);
      pendingInts.push(MOTION_CMD_SET_VALUE, id);
      pendingFloats.push(next);
      scheduleFlush();
    },
    timing(toValue: number, options?: MotionTimingOptions) {
      if (disposed || !Number.isFinite(toValue)) return;
      const dur = options?.duration ?? 250;
      const delay = Math.max(0, Math.round(options?.delay ?? 0));
      const [easeCode, bx1, by1, bx2, by2] = encodeEasing(options?.easing);
      if (id <= 0 || !hasNativeMotion()) {
        cur = toValue;
        cancelledSeq = 0;
        options?.onFinish?.(true, toValue);
        return;
      }
      const seq = nextSeq++;
      cancelledSeq = 0;
      activeSeq = seq;
      if (options?.onFinish) finishCallbacks.set(id, { seq, cb: options.onFinish });
      else finishCallbacks.delete(id);
      cur = toValue;
      pendingInts.push(MOTION_CMD_TIMING, id, seq, easeCode, delay);
      pendingFloats.push(toValue, dur, bx1, by1, bx2, by2);
      scheduleFlush();
    },
    spring(toValue: number, options?: MotionSpringOptions) {
      if (disposed || !Number.isFinite(toValue)) return;
      const stiffness = options?.stiffness ?? 260;
      const damping = options?.damping ?? 28;
      const mass = options?.mass ?? 1;
      // Pass NaN when caller omits velocity so native MotionGraph inherits live velocity on spring interruption.
      const velocity = options?.velocity ?? Number.NaN;
      const clamp = options?.overshootClamping ? 1 : 0;
      const rDisp = options?.restDisplacementThreshold ?? 0.01;
      const rSpeed = options?.restSpeedThreshold ?? 0.01;
      if (id <= 0 || !hasNativeMotion()) {
        cur = toValue;
        cancelledSeq = 0;
        options?.onFinish?.(true, toValue);
        return;
      }
      const seq = nextSeq++;
      cancelledSeq = 0;
      activeSeq = seq;
      if (options?.onFinish) finishCallbacks.set(id, { seq, cb: options.onFinish });
      else finishCallbacks.delete(id);
      cur = toValue;
      pendingInts.push(MOTION_CMD_SPRING, id, seq, clamp);
      pendingFloats.push(toValue, stiffness, damping, mass, velocity, rDisp, rSpeed);
      scheduleFlush();
    },
    decay(options: MotionDecayOptions) {
      if (disposed) return;
      const vel = options.velocity;
      const decel = options.deceleration ?? 0.998;
      const cMin = options.clamp ? options.clamp[0] : Number.NEGATIVE_INFINITY;
      const cMax = options.clamp ? options.clamp[1] : Number.POSITIVE_INFINITY;
      if (id <= 0 || !hasNativeMotion()) {
        cancelledSeq = 0;
        options.onFinish?.(true, cur);
        return;
      }
      const seq = nextSeq++;
      cancelledSeq = 0;
      activeSeq = seq;
      if (options.onFinish) finishCallbacks.set(id, { seq, cb: options.onFinish });
      else finishCallbacks.delete(id);
      pendingInts.push(MOTION_CMD_DECAY, id, seq);
      pendingFloats.push(vel, decel, cMin, cMax);
      scheduleFlush();
    },
    sequence(steps: readonly MotionSequenceStep[], onFinish?: (finished: boolean, value: number, finishedAtMs?: number) => void) {
      if (disposed || steps.length === 0) return;
      if (id <= 0 || !hasNativeMotion()) {
        const last = steps[steps.length - 1]!;
        cur = last.toValue;
        onFinish?.(true, cur);
        return;
      }
      const count = Math.min(steps.length, 5);
      const first = steps[0]!;
      let lastSeq: number;
      if (first.kind === "timing") {
        const seq = nextSeq++;
        lastSeq = seq;
        const [easeCode, bx1, by1, bx2, by2] = encodeEasing(first.easing);
        pendingInts.push(MOTION_CMD_TIMING, id, seq, easeCode, Math.max(0, Math.round(first.delay ?? 0)));
        pendingFloats.push(first.toValue, first.duration ?? 250, bx1, by1, bx2, by2);
      } else {
        const seq = nextSeq++;
        lastSeq = seq;
        pendingInts.push(MOTION_CMD_SPRING, id, seq, first.overshootClamping ? 1 : 0);
        pendingFloats.push(
          first.toValue,
          first.stiffness ?? 260,
          first.damping ?? 28,
          first.mass ?? 1,
          Number.NaN,
          first.restDisplacementThreshold ?? 0.01,
          first.restSpeedThreshold ?? 0.01,
        );
      }
      for (let i = 1; i < count; i++) {
        const st = steps[i]!;
        const seq = nextSeq++;
        lastSeq = seq;
        if (st.kind === "timing") {
          const [easeCode, bx1, by1, bx2, by2] = encodeEasing(st.easing);
          pendingInts.push(MOTION_CMD_SEQUENCE_STEP, id, seq, MOTION_ANIM_TIMING, easeCode, Math.max(0, Math.round(st.delay ?? 0)));
          pendingFloats.push(st.toValue, st.duration ?? 250, bx1, by1, bx2, by2, 0);
        } else {
          pendingInts.push(MOTION_CMD_SEQUENCE_STEP, id, seq, MOTION_ANIM_SPRING, st.overshootClamping ? 1 : 0, 0);
          pendingFloats.push(
            st.toValue,
            st.stiffness ?? 260,
            st.damping ?? 28,
            st.mass ?? 1,
            st.restDisplacementThreshold ?? 0.01,
            st.restSpeedThreshold ?? 0.01,
            0,
          );
        }
      }
      cur = steps[count - 1]!.toValue;
      cancelledSeq = 0;
      activeSeq = lastSeq;
      if (onFinish) finishCallbacks.set(id, { seq: lastSeq, cb: onFinish });
      else finishCallbacks.delete(id);
      scheduleFlush();
    },
    cancel() {
      if (disposed || id <= 0) return;
      cancelledSeq = activeSeq;
      activeSeq = nextSeq++;
      finishCallbacks.delete(id);
      pendingInts.push(MOTION_CMD_CANCEL, id);
      scheduleFlush();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (id > 0) {
        pendingInts.push(MOTION_CMD_RELEASE_NODE, id);
        scheduleFlush();
        releaseNodeId(id);
      }
    },
  };

  return mv;
}

function createDerivedNode(
  op: number,
  aId: number,
  bId: number,
  p0: number,
  p1: number,
  input?: readonly number[],
  output?: readonly number[],
  extrapCode = MOTION_EXTRAP_CLAMP,
): MotionDerived {
  const id = hasNativeMotion() ? allocNodeId() : 0;
  let disposed = false;
  if (id > 0) {
    const sc = input && output ? Math.min(input.length, output.length, MOTION_MAX_STOPS) : 0;
    pendingInts.push(MOTION_CMD_DERIVE, id, op, aId, bId, sc, extrapCode);
    pendingFloats.push(p0, p1);
    if (input && output) {
      for (let i = 0; i < sc; i++) pendingFloats.push(input[i]!);
      for (let i = 0; i < sc; i++) pendingFloats.push(output[i]!);
    }
    scheduleFlush();
  }
  return {
    get id() {
      return id;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (id > 0) {
        pendingInts.push(MOTION_CMD_RELEASE_NODE, id);
        scheduleFlush();
        releaseNodeId(id);
      }
    },
  };
}

export function motionInterp(
  source: MotionNode,
  input: readonly number[],
  output: readonly number[],
  extrapolate: MotionExtrapolate = "clamp",
  extrapolateLeft?: MotionExtrapolate,
  extrapolateRight?: MotionExtrapolate,
): MotionDerived {
  return createDerivedNode(
    MOTION_OP_INTERP,
    source.id,
    0,
    0,
    0,
    input,
    output,
    encodeExtrap(extrapolate, extrapolateLeft, extrapolateRight),
  );
}

export function motionAffine(source: MotionNode, mul: number, add = 0): MotionDerived {
  return createDerivedNode(MOTION_OP_AFFINE, source.id, 0, mul, add);
}

export function motionAdd(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_ADD, a.id, b.id, 0, 0);
}

export function motionSub(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_SUB, a.id, b.id, 0, 0);
}

export function motionMul(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_MUL, a.id, b.id, 0, 0);
}

export function motionDiv(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_DIV, a.id, b.id, 0, 0);
}

export function motionMin(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_MIN, a.id, b.id, 0, 0);
}

export function motionMax(a: MotionNode, b: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_MAX, a.id, b.id, 0, 0);
}

export function motionClamp(source: MotionNode, minVal: number, maxVal: number): MotionDerived {
  return createDerivedNode(MOTION_OP_CLAMP, source.id, 0, minVal, maxVal);
}

export function motionStep(source: MotionNode, threshold: number, highValue = 1): MotionDerived {
  return createDerivedNode(MOTION_OP_STEP, source.id, 0, threshold, highValue);
}

export function motionAbs(source: MotionNode): MotionDerived {
  return createDerivedNode(MOTION_OP_ABS, source.id, 0, 0, 0);
}

/** Derived sticky-pin scroll offset matching `ScrollRules.stickyOffset`. */
export function motionScrollSticky(source: MotionNode, startDp: number, endDp?: number): MotionDerived {
  return createDerivedNode(MOTION_OP_SCROLL_STICKY, source.id, 0, startDp, endDp ?? Number.NaN);
}

/** Derived hide-on-scroll header/bar offset matching `ScrollRules.stepHide`. */
export function motionScrollHide(
  source: MotionNode,
  heightDp: number,
  thresholdDp = 8,
  hideUp = true,
): MotionDerived {
  return createDerivedNode(MOTION_OP_SCROLL_HIDE, source.id, 0, heightDp, thresholdDp, undefined, undefined, hideUp ? 1 : 0);
}

/** Hysteresis-debounced scroll threshold observer emitting zero-JSON `MotionFinish` crossings. */
export function motionScrollThreshold(
  source: MotionNode,
  thresholdDp: number,
  hysteresisDp: number,
  onChange: (above: boolean) => void,
): MotionDerived {
  const node = createDerivedNode(MOTION_OP_SCROLL_THRESHOLD, source.id, 0, thresholdDp, hysteresisDp);
  if (node.id > 0) thresholdCallbacks.set(node.id, onChange);
  return node;
}

/** Associates a motion node with an owning view tag for automatic teardown on slot reclaim. */
export function motionSetNodeOwner(node: MotionNode, ownerTag: number): void {
  if (node.id <= 0 || ownerTag <= 0) return;
  pendingInts.push(MOTION_CMD_SET_NODE_OWNER, node.id, ownerTag);
  scheduleFlush();
}

export interface MotionKeyframeTracks {
  readonly opacities?: readonly number[] | null;
  readonly transforms?: readonly number[] | null;
  readonly radii?: readonly number[] | null;
  readonly bgs?: readonly number[] | null;
  readonly borderColors?: readonly number[] | null;
}

/** Starts a native UI-thread keyframe track animation directly inside `MotionGraphCore` (Android + iOS). */
export function motionStartKeyframeTrack(
  trackId: number,
  targetTag: number,
  delayMs: number,
  durationMs: number,
  fill: number,
  easingCode: number,
  trackMask: number,
  frames: number,
  tracks: MotionKeyframeTracks,
): boolean {
  if (targetTag <= 0 || frames <= 0 || trackMask === 0 || !hasNativeMotion()) return false;
  pendingInts.push(
    MOTION_CMD_KEYFRAME_TRACK,
    trackId,
    targetTag,
    fill,
    easingCode,
    trackMask,
    frames,
    Math.max(0, Math.round(delayMs)),
  );
  if ((trackMask & MOTION_TRACK_BG) !== 0 && tracks.bgs) {
    for (let i = 0; i < frames; i++) pendingInts.push(tracks.bgs[i]! | 0);
  }
  if ((trackMask & MOTION_TRACK_BORDER_COLOR) !== 0 && tracks.borderColors) {
    for (let i = 0; i < frames; i++) pendingInts.push(tracks.borderColors[i]! | 0);
  }
  pendingFloats.push(Math.max(0, durationMs));
  if ((trackMask & MOTION_TRACK_OPACITY) !== 0 && tracks.opacities) {
    for (let i = 0; i < frames; i++) pendingFloats.push(tracks.opacities[i]!);
  }
  if ((trackMask & MOTION_TRACK_TRANSFORM) !== 0 && tracks.transforms) {
    const n = frames * 5;
    for (let i = 0; i < n; i++) pendingFloats.push(tracks.transforms[i]!);
  }
  if ((trackMask & MOTION_TRACK_RADIUS) !== 0 && tracks.radii) {
    for (let i = 0; i < frames; i++) pendingFloats.push(tracks.radii[i]!);
  }
  return flushMotion();
}

/** Cancels an active keyframe track and restores base props cleanly on Android + iOS. */
export function motionCancelKeyframeTrack(trackId: number, targetTag: number): boolean {
  if (targetTag <= 0 || !hasNativeMotion()) return false;
  pendingInts.push(MOTION_CMD_CANCEL_TRACK, trackId, targetTag);
  return flushMotion();
}

/** Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on Android + iOS. */
export function motionArmFlip(targetTag: number, durationMs: number, easingCode: number): boolean {
  if (targetTag <= 0 || !hasNativeMotion()) return false;
  pendingInts.push(MOTION_CMD_ARM_FLIP, targetTag, easingCode);
  pendingFloats.push(durationMs);
  return flushMotion();
}

export function motionBind(target: MotionTargetRef, bindings: MotionBindingsMap): MotionBindHandle {
  if (!hasNativeMotion()) {
    return {
      tag: -1,
      native: false,
      dispose() {},
    };
  }
  let boundTag = -1;
  const boundIds: number[] = [];
  let disposed = false;

  const emitForTag = (tag: number) => {
    if (disposed || tag <= 0) return;
    boundTag = tag;
    for (const key in bindings) {
      const propName = key as MotionPropName;
      const propCode = MOTION_PROP_CODES[propName];
      if (!propCode) continue;
      const spec = bindings[propName];
      if (!spec) continue;
      const bid = allocBindingId();
      if (bid <= 0) continue;

      if (propName === "backgroundColor" || propName === "borderColor" || propName === "textColor") {
        const cspec = spec as MotionColorBindingSpec;
        const sc = Math.min(cspec.input.length, cspec.colors.length, MOTION_MAX_STOPS);
        if (sc <= 0 || cspec.source.id <= 0) {
          releaseBindingId(bid);
          continue;
        }
        pendingInts.push(MOTION_CMD_BIND_PROP, bid, tag, propCode, cspec.source.id, sc, encodeExtrap(cspec.extrapolate));
        for (let i = 0; i < sc; i++) pendingFloats.push(cspec.input[i]!);
        for (let i = 0; i < sc; i++) {
          const c = cspec.colors[i]!;
          pendingInts.push(typeof c === "number" ? c | 0 : parseColorArgb(c));
        }
        boundIds.push(bid);
        continue;
      }

      let sourceId = 0;
      let input: readonly number[] | undefined;
      let output: readonly number[] | undefined;
      let extrapolate: MotionExtrapolate | undefined;
      let extrapolateLeft: MotionExtrapolate | undefined;
      let extrapolateRight: MotionExtrapolate | undefined;

      const scalarSpec = spec as MotionScalarBindingSpec;
      if (Array.isArray(scalarSpec)) {
        sourceId = scalarSpec[0].id;
        input = scalarSpec[1];
        output = scalarSpec[2];
        extrapolate = scalarSpec[3];
      } else if ("id" in scalarSpec && typeof scalarSpec.id === "number") {
        sourceId = scalarSpec.id;
      } else if ("source" in scalarSpec) {
        sourceId = scalarSpec.source.id;
        input = scalarSpec.input;
        output = scalarSpec.output;
        extrapolate = scalarSpec.extrapolate;
        extrapolateLeft = scalarSpec.extrapolateLeft;
        extrapolateRight = scalarSpec.extrapolateRight;
      }

      if (sourceId <= 0) {
        releaseBindingId(bid);
        continue;
      }
      const sc = input && output ? Math.min(input.length, output.length, MOTION_MAX_STOPS) : 0;
      pendingInts.push(
        MOTION_CMD_BIND_PROP,
        bid,
        tag,
        propCode,
        sourceId,
        sc,
        encodeExtrap(extrapolate, extrapolateLeft, extrapolateRight),
      );
      if (input && output) {
        for (let i = 0; i < sc; i++) pendingFloats.push(input[i]!);
        for (let i = 0; i < sc; i++) pendingFloats.push(output[i]!);
      }
      boundIds.push(bid);
    }
    if (boundIds.length > 0) scheduleFlush();
  };

  const cancelReady = whenMotionTagReady(target, emitForTag);

  return {
    get tag() {
      return boundTag;
    },
    get native() {
      return boundTag > 0 && hasNativeMotion();
    },
    dispose(restoreBase = false) {
      if (disposed) return;
      disposed = true;
      cancelReady();
      const unbindCmd = restoreBase ? MOTION_CMD_UNBIND_PROP_RESTORE : MOTION_CMD_UNBIND_PROP;
      for (let i = 0; i < boundIds.length; i++) {
        const bid = boundIds[i]!;
        pendingInts.push(unbindCmd, bid);
        releaseBindingId(bid);
      }
      if (boundIds.length > 0) scheduleFlush();
    },
  };
}

/** Formatting options for UI-thread numeric text bindings (`motionBindText`). */
export interface MotionTextFormatOptions {
  /** Number of fraction digits `0..6` (default `0`). */
  readonly decimals?: number;
  /** Insert thousands separator (`groupingChar`, default `','`) when `true` (default `true`). */
  readonly grouping?: boolean;
  /** Grouping character (single ASCII byte, default `','`). */
  readonly groupingChar?: string;
  /** Decimal separator character (single ASCII byte, default `'.'`). */
  readonly decimalChar?: string;
  /** Render Eastern Arabic-Indic digits `٠١٢٣٤٥٦٧٨٩` (default `false`). */
  readonly arabicDigits?: boolean;
  /** Prepend `'+'` for strictly positive values (default `false`). */
  readonly plusSign?: boolean;
  /** Linear multiplier applied before formatting (`value * scale + offset`, default `1`). */
  readonly scale?: number;
  /** Additive offset applied after `scale` (default `0`). */
  readonly offset?: number;
  /** Optional inclusive clamp `[min, max]` applied before rounding. */
  readonly min?: number;
  readonly max?: number;
  /** Optional quantization step (e.g. `100` rounds to nearest 100). */
  readonly step?: number;
  /** Optional UTF-8 prefix (`<= 24` bytes, e.g. `"$"` or `"SAR "`). */
  readonly prefix?: string;
  /** Optional UTF-8 suffix (`<= 24` bytes, e.g. `" SAR"`, `"%"`, `" ر.س"`). */
  readonly suffix?: string;
}

function encodeUtf8BytesCapped(str: string, maxBytes = 24): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const cp = str.codePointAt(i)!;
    if (cp > 0xffff) i++;
    if (cp < 0x80) {
      if (bytes.length + 1 > maxBytes) break;
      bytes.push(cp);
    } else if (cp < 0x800) {
      if (bytes.length + 2 > maxBytes) break;
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      if (bytes.length + 3 > maxBytes) break;
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      if (bytes.length + 4 > maxBytes) break;
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return bytes;
}

function pushPackedUtf8Words(outInts: number[], bytes: readonly number[]): void {
  outInts.push(bytes.length);
  for (let i = 0; i < bytes.length; i += 4) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const b3 = bytes[i + 3] ?? 0;
    outInts.push((b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) | 0);
  }
}

/**
 * Binds a `MotionNode` directly to a native `EngineText` / `DirectTextView` on the UI thread,
 * formatting currency, percentages, counts, or Arabic-Indic numerals with zero JS commits and zero Yoga passes.
 */
export function motionBindText(
  target: MotionTargetRef,
  source: MotionNode,
  options: MotionTextFormatOptions = {},
): MotionBindHandle {
  let boundTag = 0;
  let boundId = 0;
  let disposed = false;

  const decimals = Math.max(0, Math.min(6, Math.trunc(options.decimals ?? 0)));
  let flags = 0;
  if (options.grouping !== false) flags |= MOTION_TEXT_FMT_GROUPING;
  if (options.arabicDigits === true) flags |= MOTION_TEXT_FMT_ARABIC_DIGITS;
  if (options.plusSign === true) flags |= MOTION_TEXT_FMT_PLUS_SIGN;
  const hasClamp =
    typeof options.min === "number" &&
    Number.isFinite(options.min) &&
    typeof options.max === "number" &&
    Number.isFinite(options.max);
  if (hasClamp) flags |= MOTION_TEXT_FMT_CLAMP;
  const hasStep = typeof options.step === "number" && Number.isFinite(options.step) && options.step > 0;
  if (hasStep) flags |= MOTION_TEXT_FMT_STEP;

  const groupChar = options.groupingChar && options.groupingChar.length > 0 ? options.groupingChar.charCodeAt(0) & 0x7f : 44; // ','
  const decChar = options.decimalChar && options.decimalChar.length > 0 ? options.decimalChar.charCodeAt(0) & 0x7f : 46; // '.'
  const scale = typeof options.scale === "number" && Number.isFinite(options.scale) ? options.scale : 1;
  const offset = typeof options.offset === "number" && Number.isFinite(options.offset) ? options.offset : 0;
  const minVal = hasClamp ? options.min! : 0;
  const maxVal = hasClamp ? options.max! : 0;
  const stepVal = hasStep ? options.step! : 0;
  const prefixBytes = options.prefix ? encodeUtf8BytesCapped(options.prefix, 24) : [];
  const suffixBytes = options.suffix ? encodeUtf8BytesCapped(options.suffix, 24) : [];

  const emitForTag = (tag: number): void => {
    if (disposed || tag <= 0 || source.id <= 0) return;
    const bid = allocBindingId();
    if (bid <= 0) return;
    boundTag = tag;
    boundId = bid;
    pendingInts.push(MOTION_CMD_BIND_TEXT_FORMAT, bid, tag, source.id, decimals, flags, groupChar, decChar);
    pushPackedUtf8Words(pendingInts, prefixBytes);
    pushPackedUtf8Words(pendingInts, suffixBytes);
    pendingFloats.push(scale, offset, minVal, maxVal, stepVal);
    scheduleFlush();
  };

  const cancelReady = whenMotionTagReady(target, emitForTag);

  return {
    get tag() {
      return boundTag;
    },
    get native() {
      return boundTag > 0 && hasNativeMotion();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelReady();
      if (boundId > 0) {
        pendingInts.push(MOTION_CMD_UNBIND_TEXT_FORMAT, boundId);
        releaseBindingId(boundId);
        boundId = 0;
        scheduleFlush();
      }
    },
  };
}

/** Binds a scrollable view's offset (dp) directly into a `MotionValue` on the UI thread. */
export function motionBindScroll(
  scrollTarget: MotionTargetRef,
  value: MotionValue,
  options?: { readonly axis?: "y" | "x"; readonly clampMax?: number },
): () => void {
  if (value.id <= 0) return () => {};
  const axis = options?.axis === "x" ? 1 : 0;
  const clampMax = options?.clampMax;
  const hasClamp = typeof clampMax === "number" && Number.isFinite(clampMax);
  const maxDp = hasClamp ? clampMax : 0;
  return whenMotionTagReady(scrollTarget, (scrollTag) => {
    if (scrollTag <= 0) return;
    pendingInts.push(MOTION_CMD_BIND_SCROLL, scrollTag, value.id, axis, hasClamp ? 1 : 0);
    pendingFloats.push(maxDp);
    scheduleFlush();
  });
}

/** Binds native IME keyboard height (dp) and progress (`0..1`) directly into `MotionValue`s on UI thread. */
export function motionBindKeyboard(options: { readonly height?: MotionValue; readonly progress?: MotionValue }): () => void {
  const hId = options.height?.id ?? 0;
  const pId = options.progress?.id ?? 0;
  if (hId <= 0 && pId <= 0) return () => {};
  let disposed = false;
  pendingInts.push(MOTION_CMD_BIND_KEYBOARD, hId, pId);
  scheduleFlush();
  return () => {
    if (disposed) return;
    disposed = true;
    pendingInts.push(MOTION_CMD_UNBIND_KEYBOARD, hId, pId);
    scheduleFlush();
  };
}

/** Updates a target view tag's 2-bit visibility state in `MotionGraphCore` (`0=Visible, 1=Offscreen, 2=Occluded, 3=Background`). */
export function motionSetTagVisibility(target: MotionTargetRef, visibility: number): boolean {
  const tag = resolveMotionTag(target);
  if (tag <= 0 || !hasNativeMotion()) return false;
  const clamped = Math.max(0, Math.min(3, Math.trunc(visibility)));
  pendingInts.push(MOTION_CMD_SET_TAG_VISIBILITY, tag, clamped);
  scheduleFlush();
  return true;
}

export interface LazyMotionPressOptions {
  /** Scale while pressed (`default: 0.96`). */
  readonly pressedScale?: number;
  /** Optional opacity while pressed (omitted = scale-only). */
  readonly pressedOpacity?: number;
  /** Spring config for press/release. */
  readonly stiffness?: number;
  readonly damping?: number;
  readonly mass?: number;
}

export interface LazyMotionPressHandle {
  /** True while a native `MotionValue` + binding is currently active (false while idle). */
  readonly active: boolean;
  pressIn(): void;
  pressOut(): void;
  dispose(): void;
}

/**
 * Demand-allocated press-scale feedback helper: allocates **0** `MotionValue` nodes and **0** native
 * bindings while idle, lazily attaching on `pressIn()` and releasing cleanly after `pressOut()` settles.
 * Prevents 100s of idle buttons on large screens from saturating MotionGraph node/binding pools.
 */
export function createLazyMotionPress(
  target: MotionTargetRef,
  options: LazyMotionPressOptions = {},
): LazyMotionPressHandle {
  const pressedScale = options.pressedScale ?? 0.96;
  const pressedOpacity = options.pressedOpacity;
  const stiffness = options.stiffness ?? 420;
  const damping = options.damping ?? 32;
  const mass = options.mass ?? 0.8;

  let mv: MotionValue | null = null;
  let bind: MotionBindHandle | null = null;
  let disposed = false;
  let pressed = false;

  const releaseActive = (): void => {
    if (bind) {
      bind.dispose(true);
      bind = null;
    }
    if (mv) {
      mv.dispose();
      mv = null;
    }
  };

  const ensureAttached = (): MotionValue | null => {
    if (disposed) return null;
    if (mv) return mv;
    mv = createMotionValue(0);
    const spec: MotionBindingsMap = {
      scale: { source: mv, input: [0, 1], output: [1, pressedScale], extrapolate: "clamp" },
    };
    if (typeof pressedOpacity === "number" && Number.isFinite(pressedOpacity)) {
      spec.opacity = { source: mv, input: [0, 1], output: [1, pressedOpacity], extrapolate: "clamp" };
    }
    bind = motionBind(target, spec);
    return mv;
  };

  return {
    get active() {
      return mv !== null;
    },
    pressIn() {
      if (disposed) return;
      pressed = true;
      const v = ensureAttached();
      if (!v) return;
      v.spring(1, { stiffness, damping, mass });
    },
    pressOut() {
      if (disposed || !mv) {
        pressed = false;
        return;
      }
      pressed = false;
      mv.spring(0, {
        stiffness,
        damping,
        mass,
        onFinish(finished) {
          if (finished && !pressed) releaseActive();
        },
      });
    },
    dispose() {
      disposed = true;
      pressed = false;
      releaseActive();
    },
  };
}

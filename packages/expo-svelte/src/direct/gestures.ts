/** Native UI-thread gestures batched via `DirectGestureBackend`. */

import { getGestureBackend } from "./jsi-transport.ts";
import {
  flushMotion,
  syncMotionValueMirror,
  whenMotionTagReady,
  type MotionTargetRef,
  type MotionValue,
} from "./motion.ts";

// Wire opcodes and flags must match C++20 `core/rules/GestureArenaCore.h` (shared by Android & iOS).
export const GESTURE_PHASE_ACTIVE = 1;
export const GESTURE_PHASE_UPDATE = 2;
export const GESTURE_PHASE_END = 3;
export const GESTURE_PHASE_CANCEL = 4;
export const GESTURE_PHASE_BEGIN = 5;

const FLAG_ENABLED = 1 << 0;
const FLAG_ONLY_WHEN_SCROLL_TOP = 1 << 1;
const FLAG_EMIT_UPDATES = 1 << 2;
const FLAG_EDGE_LEFT = 1 << 3;
const FLAG_EDGE_RIGHT = 1 << 4;
const FLAG_SIMULTANEOUS_WITH_NATIVE = 1 << 5;

const DRIVE_ABSOLUTE = 0;
const DRIVE_ADD_START = 1;
const DRIVE_RUBBER = 2;

const GCMD_UPSERT_PAN = 1;
const GCMD_UPSERT_TAP = 2;
const GCMD_UPSERT_LONG_PRESS = 3;
const GCMD_UPSERT_PINCH = 4;
const GCMD_SET_ENABLED = 5;
const GCMD_DETACH = 6;
const GCMD_UPSERT_ROTATION = 7;

export type PanDriveMode = "absolute" | "addStart" | "rubber";

export interface NativeGestureEvent {
  readonly target: number;
  readonly gestureId: number;
  readonly phase: number;
  readonly state: number;
  readonly translationX: number;
  readonly translationY: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rotation: number;
  readonly rotationDeg: number;
  readonly absoluteY: number;
}

export interface PanDriveConfig {
  readonly value: MotionValue;
  readonly mode?: PanDriveMode;
  readonly scale?: number;
  readonly min?: number;
  readonly max?: number;
  readonly rubberLinearEnd?: number;
  readonly rubberFactor?: number;
}

export interface PanGestureConfig {
  readonly enabled?: boolean;
  readonly maxPointers?: number;
  readonly minDistance?: number;
  /** `[minNeg, maxPos]` dp (use `NaN` for an unbounded side). */
  readonly activeOffsetX?: readonly [number, number];
  readonly activeOffsetY?: readonly [number, number];
  readonly failOffsetX?: readonly [number, number];
  readonly failOffsetY?: readonly [number, number];
  readonly edge?: { readonly side: "left" | "right"; readonly zoneDp: number };
  readonly onlyWhenScrollTop?: boolean;
  /** Allow this Pan to recognize concurrently with native scrollable children (e.g. ScrollView/List) without cancelling their touch stream. */
  readonly simultaneousWithNative?: boolean;
  readonly emitUpdates?: boolean;
  readonly driveX?: PanDriveConfig;
  readonly driveY?: PanDriveConfig;
  readonly arm?: {
    readonly value?: MotionValue;
    readonly threshold: number;
    readonly disarmThreshold?: number;
  };
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onActive?: (ev: NativeGestureEvent) => void;
  readonly onUpdate?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
}

export interface TapGestureConfig {
  readonly enabled?: boolean;
  readonly numberOfTaps?: number;
  readonly maxDurationMs?: number;
  readonly maxDistanceDp?: number;
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
}

export interface LongPressGestureConfig {
  readonly enabled?: boolean;
  readonly minDurationMs?: number;
  readonly maxDistanceDp?: number;
  readonly emitUpdates?: boolean;
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onActive?: (ev: NativeGestureEvent) => void;
  readonly onUpdate?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
}

export interface PinchGestureConfig {
  readonly enabled?: boolean;
  readonly scaleValue?: MotionValue;
  readonly focalXValue?: MotionValue;
  readonly focalYValue?: MotionValue;
  readonly minScale?: number;
  readonly maxScale?: number;
  readonly emitUpdates?: boolean;
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onActive?: (ev: NativeGestureEvent) => void;
  readonly onUpdate?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
}

export interface RotationGestureConfig {
  readonly enabled?: boolean;
  /** MotionValue driven in degrees (matches `motionBind(target, { rotate })`). */
  readonly rotationValue?: MotionValue;
  readonly focalXValue?: MotionValue;
  readonly focalYValue?: MotionValue;
  readonly emitUpdates?: boolean;
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onActive?: (ev: NativeGestureEvent) => void;
  readonly onUpdate?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
}

export interface NativeGestureHandle {
  readonly gestureId: number;
  readonly tag: number;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

interface PanDriveMirror {
  readonly drive: PanDriveConfig;
  readonly rubberLinearEnd: number;
  readonly rubberFactor: number;
  startVal: number;
}

interface GestureCallbacks {
  readonly onBegin?: (ev: NativeGestureEvent) => void;
  readonly onActive?: (ev: NativeGestureEvent) => void;
  readonly onUpdate?: (ev: NativeGestureEvent) => void;
  readonly onEnd?: (ev: NativeGestureEvent) => void;
  readonly onCancel?: (ev: NativeGestureEvent) => void;
  readonly driveX?: PanDriveMirror;
  readonly driveY?: PanDriveMirror;
  readonly driveScale?: MotionValue;
  readonly driveRotation?: MotionValue;
  readonly driveFocalX?: MotionValue;
  readonly driveFocalY?: MotionValue;
  readonly isRotation?: boolean;
}

function mapPanDriveMirror(m: PanDriveMirror, delta: number): number {
  const scale = m.drive.scale ?? 1;
  const scaled = delta * scale;
  let val: number;
  if (m.drive.mode === "addStart") {
    val = m.startVal + scaled;
  } else if (m.drive.mode === "rubber") {
    // Exact mirror of C++ `GestureArenaCore.h::mapPanDrive` (`kDriveRubber`).
    const lin = m.rubberLinearEnd > 1 ? m.rubberLinearEnd : 1;
    const fac = m.rubberFactor < 0.05 ? 0.05 : m.rubberFactor > 1 ? 1 : m.rubberFactor;
    if (scaled <= 0) {
      val = m.startVal;
    } else if (scaled <= lin) {
      val = m.startVal + scaled * 0.72;
    } else {
      val = m.startVal + lin * 0.72 + (scaled - lin) * fac;
    }
  } else {
    val = scaled;
  }
  if (typeof m.drive.min === "number" && Number.isFinite(m.drive.min) && val < m.drive.min) val = m.drive.min;
  if (typeof m.drive.max === "number" && Number.isFinite(m.drive.max) && val > m.drive.max) val = m.drive.max;
  return val;
}

let nextGestureId = 1;
const callbacksById = new Map<number, GestureCallbacks>();
const gInts: number[] = [];
const gFloats: number[] = [];
let gFlushScheduled = false;

function scheduleGestureFlush(): void {
  if (gFlushScheduled) return;
  gFlushScheduled = true;
  queueMicrotask(flushGestures);
}

export function flushGestures(): boolean {
  gFlushScheduled = false;
  if (gInts.length === 0) return true;
  // Flush queued MotionValue creations before gestures reference their IDs.
  flushMotion();
  const ints = new Int32Array(gInts);
  const floats = new Float32Array(gFloats);
  gInts.length = 0;
  gFloats.length = 0;
  const backend = getGestureBackend();
  if (!backend) return false;
  return backend.gestureBatch(ints, floats);
}

export function resetGestureJsStateForTest(): void {
  gInts.length = 0;
  gFloats.length = 0;
  gFlushScheduled = false;
  nextGestureId = 1;
  callbacksById.clear();
}

/** Active native gesture registration counts for QA churn diagnostics. */
export function gestureHostStats(): { readonly records: number; readonly handlers: number; readonly eventHandlers: number } {
  const count = callbacksById.size;
  return { records: count, handlers: count, eventHandlers: count };
}

/** Routes native gesture events from `DirectEventRing` or iOS `SvelteGestureModule`. */
export function dispatchNativeGestureEvent(payload: Record<string, unknown>): boolean {
  const gestureId = typeof payload.gestureId === "number" ? payload.gestureId : 0;
  if (gestureId <= 0) return false;
  const cbs = callbacksById.get(gestureId);
  if (!cbs) return false;
  const rawTx = typeof payload.translationX === "number" ? payload.translationX : 0;
  const rotationDeg =
    typeof payload.rotationDeg === "number"
      ? payload.rotationDeg
      : cbs.isRotation
        ? rawTx
        : 0;
  const rotation =
    typeof payload.rotation === "number" ? payload.rotation : (rotationDeg * Math.PI) / 180;
  const ev: NativeGestureEvent = {
    target: typeof payload.target === "number" ? payload.target : 0,
    gestureId,
    phase: typeof payload.phase === "number" ? payload.phase : 0,
    state: typeof payload.state === "number" ? payload.state : 0,
    translationX: cbs.isRotation ? 0 : rawTx,
    translationY: typeof payload.translationY === "number" ? payload.translationY : 0,
    velocityX: typeof payload.velocityX === "number" ? payload.velocityX : 0,
    velocityY: typeof payload.velocityY === "number" ? payload.velocityY : 0,
    x: typeof payload.x === "number" ? payload.x : 0,
    y: typeof payload.y === "number" ? payload.y : 0,
    scale: typeof payload.scale === "number" ? payload.scale : 1,
    rotation,
    rotationDeg,
    absoluteY: typeof payload.absoluteY === "number" ? payload.absoluteY : 0,
  };
  switch (ev.phase) {
    case GESTURE_PHASE_BEGIN:
      cbs.onBegin?.(ev);
      return true;
    case GESTURE_PHASE_ACTIVE:
      if (cbs.driveX) cbs.driveX.startVal = cbs.driveX.drive.value.value;
      if (cbs.driveY) cbs.driveY.startVal = cbs.driveY.drive.value.value;
      cbs.onActive?.(ev);
      return true;
    case GESTURE_PHASE_UPDATE:
      if (cbs.driveX) syncMotionValueMirror(cbs.driveX.drive.value.id, mapPanDriveMirror(cbs.driveX, ev.translationX));
      if (cbs.driveY) syncMotionValueMirror(cbs.driveY.drive.value.id, mapPanDriveMirror(cbs.driveY, ev.translationY));
      if (cbs.driveScale) syncMotionValueMirror(cbs.driveScale.id, ev.scale);
      if (cbs.driveRotation) syncMotionValueMirror(cbs.driveRotation.id, ev.rotationDeg);
      if (cbs.driveFocalX) syncMotionValueMirror(cbs.driveFocalX.id, ev.x);
      if (cbs.driveFocalY) syncMotionValueMirror(cbs.driveFocalY.id, ev.y);
      cbs.onUpdate?.(ev);
      return true;
    case GESTURE_PHASE_END:
      if (cbs.driveX) syncMotionValueMirror(cbs.driveX.drive.value.id, mapPanDriveMirror(cbs.driveX, ev.translationX));
      if (cbs.driveY) syncMotionValueMirror(cbs.driveY.drive.value.id, mapPanDriveMirror(cbs.driveY, ev.translationY));
      if (cbs.driveScale) syncMotionValueMirror(cbs.driveScale.id, ev.scale);
      if (cbs.driveRotation) syncMotionValueMirror(cbs.driveRotation.id, ev.rotationDeg);
      if (cbs.driveFocalX) syncMotionValueMirror(cbs.driveFocalX.id, ev.x);
      if (cbs.driveFocalY) syncMotionValueMirror(cbs.driveFocalY.id, ev.y);
      cbs.onEnd?.(ev);
      return true;
    case GESTURE_PHASE_CANCEL:
      if (cbs.driveX) syncMotionValueMirror(cbs.driveX.drive.value.id, mapPanDriveMirror(cbs.driveX, ev.translationX));
      if (cbs.driveY) syncMotionValueMirror(cbs.driveY.drive.value.id, mapPanDriveMirror(cbs.driveY, ev.translationY));
      if (cbs.driveScale) syncMotionValueMirror(cbs.driveScale.id, ev.scale);
      if (cbs.driveRotation) syncMotionValueMirror(cbs.driveRotation.id, ev.rotationDeg);
      if (cbs.driveFocalX) syncMotionValueMirror(cbs.driveFocalX.id, ev.x);
      if (cbs.driveFocalY) syncMotionValueMirror(cbs.driveFocalY.id, ev.y);
      cbs.onCancel?.(ev);
      return true;
    default:
      return false;
  }
}

function encodeDriveMode(mode: PanDriveMode | undefined): number {
  if (mode === "addStart") return DRIVE_ADD_START;
  if (mode === "rubber") return DRIVE_RUBBER;
  return DRIVE_ABSOLUTE;
}

function rangeBound(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : Number.NaN;
}

function attachDeferredGesture(
  target: MotionTargetRef,
  initialEnabled: boolean,
  callbacks: GestureCallbacks,
  emitUpsert: (gid: number, tag: number, enabled: boolean) => void,
): NativeGestureHandle {
  if (getGestureBackend() === null) {
    return {
      gestureId: 0,
      tag: -1,
      setEnabled() {},
      dispose() {},
    };
  }
  const gid = nextGestureId++;
  let boundTag = -1;
  let emitted = false;
  let disposed = false;
  let currentEnabled = initialEnabled;

  callbacksById.set(gid, callbacks);
  const cancelReady = whenMotionTagReady(target, (tag) => {
    if (disposed || tag <= 0) return;
    boundTag = tag;
    emitted = true;
    emitUpsert(gid, tag, currentEnabled);
    scheduleGestureFlush();
  });

  return {
    gestureId: gid,
    get tag() {
      return boundTag;
    },
    setEnabled(enabled: boolean) {
      if (disposed) return;
      currentEnabled = enabled;
      if (emitted) {
        gInts.push(GCMD_SET_ENABLED, gid, enabled ? 1 : 0);
        scheduleGestureFlush();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelReady();
      callbacksById.delete(gid);
      if (emitted) {
        gInts.push(GCMD_DETACH, gid);
        scheduleGestureFlush();
      }
    },
  };
}

export function attachPanGesture(target: MotionTargetRef, config: PanGestureConfig): NativeGestureHandle {
  const dx = config.driveX;
  const dy = config.driveY;
  const rubberLinearEnd = dx?.rubberLinearEnd ?? dy?.rubberLinearEnd ?? 44;
  const rubberFactor = dx?.rubberFactor ?? dy?.rubberFactor ?? 0.28;
  const armThreshold = config.arm?.threshold ?? 0;
  const disarmThreshold = config.arm?.disarmThreshold ?? (armThreshold > 0 ? armThreshold * 0.85 : 0);

  return attachDeferredGesture(
    target,
    config.enabled !== false,
    {
      onBegin: config.onBegin,
      onActive: config.onActive,
      onUpdate: config.onUpdate,
      onEnd: config.onEnd,
      onCancel: config.onCancel,
      driveX: dx ? { drive: dx, rubberLinearEnd, rubberFactor, startVal: dx.value.value } : undefined,
      driveY: dy ? { drive: dy, rubberLinearEnd, rubberFactor, startVal: dy.value.value } : undefined,
    },
    (gid, tag, enabled) => {
      let flags = 0;
      if (enabled) flags |= FLAG_ENABLED;
      if (config.onlyWhenScrollTop) flags |= FLAG_ONLY_WHEN_SCROLL_TOP;
      if (config.emitUpdates ?? Boolean(config.onUpdate)) flags |= FLAG_EMIT_UPDATES;
      if (config.edge?.side === "left") flags |= FLAG_EDGE_LEFT;
      if (config.edge?.side === "right") flags |= FLAG_EDGE_RIGHT;
      if (config.simultaneousWithNative) flags |= FLAG_SIMULTANEOUS_WITH_NATIVE;
      gInts.push(
        GCMD_UPSERT_PAN,
        gid,
        tag,
        flags,
        config.maxPointers ?? 1,
        dx?.value.id ?? 0,
        encodeDriveMode(dx?.mode),
        dy?.value.id ?? 0,
        encodeDriveMode(dy?.mode),
        config.arm?.value?.id ?? 0,
      );
      gFloats.push(
        config.minDistance ?? 10,
        rangeBound(config.activeOffsetX?.[0]),
        rangeBound(config.activeOffsetX?.[1]),
        rangeBound(config.activeOffsetY?.[0]),
        rangeBound(config.activeOffsetY?.[1]),
        rangeBound(config.failOffsetX?.[0]),
        rangeBound(config.failOffsetX?.[1]),
        rangeBound(config.failOffsetY?.[0]),
        rangeBound(config.failOffsetY?.[1]),
        config.edge?.zoneDp ?? 0,
        dx?.scale ?? 1,
        dx?.min ?? Number.NEGATIVE_INFINITY,
        dx?.max ?? Number.POSITIVE_INFINITY,
        dy?.scale ?? 1,
        dy?.min ?? Number.NEGATIVE_INFINITY,
        dy?.max ?? Number.POSITIVE_INFINITY,
        rubberLinearEnd,
        rubberFactor,
        armThreshold,
        disarmThreshold,
      );
    },
  );
}

export function attachTapGesture(target: MotionTargetRef, config: TapGestureConfig): NativeGestureHandle {
  return attachDeferredGesture(
    target,
    config.enabled !== false,
    { onBegin: config.onBegin, onEnd: config.onEnd, onCancel: config.onCancel },
    (gid, tag, enabled) => {
      const flags = enabled ? FLAG_ENABLED : 0;
      gInts.push(GCMD_UPSERT_TAP, gid, tag, flags, config.numberOfTaps ?? 1, config.maxDurationMs ?? 260);
      gFloats.push(config.maxDistanceDp ?? 12);
    },
  );
}

/** Attaches a native UI-thread LongPress recognizer. */
export function attachLongPressGesture(target: MotionTargetRef, config: LongPressGestureConfig): NativeGestureHandle {
  return attachDeferredGesture(
    target,
    config.enabled !== false,
    {
      onBegin: config.onBegin,
      onActive: config.onActive,
      onUpdate: config.onUpdate,
      onEnd: config.onEnd,
      onCancel: config.onCancel,
    },
    (gid, tag, enabled) => {
      let flags = enabled ? FLAG_ENABLED : 0;
      if (config.emitUpdates ?? Boolean(config.onUpdate)) flags |= FLAG_EMIT_UPDATES;
      gInts.push(GCMD_UPSERT_LONG_PRESS, gid, tag, flags, config.minDurationMs ?? 380);
      gFloats.push(config.maxDistanceDp ?? 10);
    },
  );
}

export function attachPinchGesture(target: MotionTargetRef, config: PinchGestureConfig): NativeGestureHandle {
  return attachDeferredGesture(
    target,
    config.enabled !== false,
    {
      onBegin: config.onBegin,
      onActive: config.onActive,
      onUpdate: config.onUpdate,
      onEnd: config.onEnd,
      onCancel: config.onCancel,
      driveScale: config.scaleValue,
      driveFocalX: config.focalXValue,
      driveFocalY: config.focalYValue,
    },
    (gid, tag, enabled) => {
      let flags = enabled ? FLAG_ENABLED : 0;
      if (config.emitUpdates ?? Boolean(config.onUpdate)) flags |= FLAG_EMIT_UPDATES;
      gInts.push(
        GCMD_UPSERT_PINCH,
        gid,
        tag,
        flags,
        config.scaleValue?.id ?? 0,
        config.focalXValue?.id ?? 0,
        config.focalYValue?.id ?? 0,
      );
      gFloats.push(config.minScale ?? 1, config.maxScale ?? 4);
    },
  );
}

/** Attaches a native UI-thread two-finger Rotation recognizer (simultaneous-compatible with Pinch). */
export function attachRotationGesture(target: MotionTargetRef, config: RotationGestureConfig): NativeGestureHandle {
  return attachDeferredGesture(
    target,
    config.enabled !== false,
    {
      onBegin: config.onBegin,
      onActive: config.onActive,
      onUpdate: config.onUpdate,
      onEnd: config.onEnd,
      onCancel: config.onCancel,
      driveRotation: config.rotationValue,
      driveFocalX: config.focalXValue,
      driveFocalY: config.focalYValue,
      isRotation: true,
    },
    (gid, tag, enabled) => {
      let flags = enabled ? FLAG_ENABLED : 0;
      if (config.emitUpdates ?? Boolean(config.onUpdate)) flags |= FLAG_EMIT_UPDATES;
      gInts.push(
        GCMD_UPSERT_ROTATION,
        gid,
        tag,
        flags,
        config.rotationValue?.id ?? 0,
        config.focalXValue?.id ?? 0,
        config.focalYValue?.id ?? 0,
      );
    },
  );
}

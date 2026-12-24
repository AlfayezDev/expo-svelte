import { afterEach, describe, expect, test } from "bun:test";
import {
  attachLongPressGesture,
  attachPanGesture,
  attachPinchGesture,
  attachTapGesture,
  createMotionValue,
  dispatchMotionFinishEvent,
  dispatchNativeGestureEvent,
  flushGestures,
  flushMotion,
  getDirectEngineJsi,
  getGestureBackend,
  getMotionBackend,
  GESTURE_PHASE_ACTIVE,
  GESTURE_PHASE_END,
  measureNodeRect,
  motionBind,
  motionBindKeyboard,
  motionBindScroll,
  registerGestureBackend,
  registerMotionBackend,
  resetGestureJsStateForTest,
  resetMotionJsStateForTest,
} from "../../src/direct/index.ts";

describe("iOS Motion & Gesture air-gapped bridge parity", () => {
  afterEach(() => {
    registerMotionBackend(null);
    registerGestureBackend(null);
    resetMotionJsStateForTest();
    resetGestureJsStateForTest();
  });

  test("registered motion & gesture backends operate without globalThis.__svelteDirectEngine (iOS Fabric path)", () => {
    expect(getDirectEngineJsi()).toBeNull();
    expect(getMotionBackend()).toBeNull();
    expect(getGestureBackend()).toBeNull();

    const motionBatches: Array<{ ints: number[]; floats: number[] }> = [];
    const gestureBatches: Array<{ ints: number[]; floats: number[] }> = [];

    registerMotionBackend({
      motionBatch(ints, floats) {
        motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
    });
    registerGestureBackend({
      gestureBatch(ints, floats) {
        gestureBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
    });

    expect(getDirectEngineJsi()).toBeNull();
    expect(getMotionBackend()).not.toBeNull();
    expect(getGestureBackend()).not.toBeNull();

    const mv = createMotionValue(0);
    expect(mv.id).toBeGreaterThan(0);

    let finishedVal = -1;
    mv.spring(100, {
      stiffness: 420,
      damping: 32,
      onFinish(finished, value) {
        if (finished) finishedVal = value;
      },
    });

    const mockRef = {
      tag: 77,
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 120, height: 44 }),
    };
    const bind = motionBind(mockRef, { translateX: mv, opacity: [mv, [0, 100], [0, 1]] });
    const unbindScroll = motionBindScroll(mockRef, mv, { axis: "y", clampMax: 96 });
    const unbindKb = motionBindKeyboard({ height: mv });

    expect(measureNodeRect(mockRef, false)).toEqual({ x: 10, y: 20, width: 120, height: 44 });

    let panActive = false;
    let tapEnded = false;
    const pan = attachPanGesture(mockRef, {
      activeOffsetX: [-12, 12],
      failOffsetY: [-10, 10],
      onlyWhenScrollTop: true,
      driveX: { value: mv, mode: "rubber", min: 0, max: 64 },
      onActive: () => {
        panActive = true;
      },
    });
    const tap = attachTapGesture(mockRef, {
      numberOfTaps: 2,
      onEnd: () => {
        tapEnded = true;
      },
    });
    const lp = attachLongPressGesture(mockRef, { minDurationMs: 360 });
    const pinch = attachPinchGesture(mockRef, { scaleValue: mv, minScale: 1, maxScale: 4 });

    expect(flushMotion()).toBe(true);
    expect(flushGestures()).toBe(true);
    expect(motionBatches.length).toBeGreaterThan(0);
    expect(gestureBatches.length).toBeGreaterThan(0);

    expect(dispatchMotionFinishEvent(mv.id, 1, true, 100)).toBe(true);
    expect(finishedVal).toBe(100);

    expect(dispatchNativeGestureEvent({ gestureId: pan.gestureId, phase: GESTURE_PHASE_ACTIVE, target: 77 })).toBe(true);
    expect(panActive).toBe(true);
    expect(dispatchNativeGestureEvent({ gestureId: tap.gestureId, phase: GESTURE_PHASE_END, target: 77 })).toBe(true);
    expect(tapEnded).toBe(true);

    pan.dispose();
    tap.dispose();
    lp.dispose();
    pinch.dispose();
    unbindScroll();
    unbindKb();
    bind.dispose(true);
    mv.dispose();
    expect(flushMotion()).toBe(true);
    expect(flushGestures()).toBe(true);
  });

  test("dispatchMotionFinishEvent forwards UI-thread finishedAtMs and ignores stale sequence numbers", () => {
    const seen: Array<{ finished: boolean; value: number; finishedAtMs?: number }> = [];
    registerMotionBackend({
      motionBatch: () => true,
      getBoundingClientRect: () => null,
    });
    const mv = createMotionValue(0);
    mv.timing(1, {
      duration: 400,
      onFinish(finished, value, finishedAtMs) {
        seen.push({ finished, value, finishedAtMs });
      },
    });
    mv.timing(2, {
      duration: 200,
      onFinish(finished, value, finishedAtMs) {
        seen.push({ finished, value, finishedAtMs });
      },
    });
    expect(flushMotion()).toBe(true);
    // Sequence 1 was superseded by sequence 2 -> must not invoke the latest callback.
    expect(dispatchMotionFinishEvent(mv.id, 1, false, 0.5, 1734876543000)).toBe(false);
    expect(seen).toEqual([]);
    // Sequence 2 matches active animation -> invokes callback with exact UI-thread finishedAtMs.
    expect(dispatchMotionFinishEvent(mv.id, 2, true, 2, 1734876543210)).toBe(true);
    expect(seen).toEqual([{ finished: true, value: 2, finishedAtMs: 1734876543210 }]);
    mv.dispose();
  });
});

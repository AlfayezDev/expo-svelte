import { afterEach, describe, expect, test } from "bun:test";
import {
  attachLongPressGesture,
  attachPanGesture,
  attachPinchGesture,
  attachRotationGesture,
  attachTapGesture,
  dispatchNativeGestureEvent,
  flushGestures,
  GESTURE_PHASE_ACTIVE,
  GESTURE_PHASE_BEGIN,
  GESTURE_PHASE_CANCEL,
  GESTURE_PHASE_END,
  GESTURE_PHASE_UPDATE,
  resetGestureJsStateForTest,
} from "../../src/direct/gestures.ts";
import { createMotionValue, dispatchMotionFinishEvent, flushMotion, resetMotionJsStateForTest } from "../../src/direct/motion.ts";
import type { GlobalDirectEngineJsi } from "../../src/direct/jsi-transport.ts";

describe("Direct Engine gestures (#176 parity)", () => {
  const prevEngine = (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine;

  afterEach(() => {
    (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = prevEngine;
    resetGestureJsStateForTest();
    resetMotionJsStateForTest();
  });

  function installMockEngine() {
    const gestureBatches: { ints: number[]; floats: number[] }[] = [];
    const motionBatches: { ints: number[]; floats: number[] }[] = [];
    (globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi }).__svelteDirectEngine = {
      submitBatch() {
        return { status: 0, ops: 0 };
      },
      motionBatch(ints: Int32Array, floats: Float32Array) {
        motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
      gestureBatch(ints: Int32Array, floats: Float32Array) {
        gestureBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
    } as unknown as GlobalDirectEngineJsi;
    return { gestureBatches, motionBatches };
  }

  test("Pan simultaneousWithNative sets bit 5 and routes onBegin + onCancel on pan fail", () => {
    const { gestureBatches } = installMockEngine();
    const events: string[] = [];
    const pan = attachPanGesture({ tag: 0x40020100 }, {
      activeOffsetY: [-10, 10],
      simultaneousWithNative: true,
      onBegin: () => events.push("begin"),
      onActive: () => events.push("active"),
      onCancel: () => events.push("cancel"),
    });
    expect(flushGestures()).toBe(true);
    expect(gestureBatches.length).toBe(1);
    const batch = gestureBatches[0];
    if (!batch) throw new Error("expected gesture batch");
    expect(batch.ints[0]).toBe(1); // GCMD_UPSERT_PAN
    expect(((batch.ints[3] ?? 0) & (1 << 5)) !== 0).toBe(true); // FLAG_SIMULTANEOUS_WITH_NATIVE

    expect(dispatchNativeGestureEvent({ target: 0x40020100, gestureId: pan.gestureId, phase: GESTURE_PHASE_BEGIN })).toBe(true);
    expect(dispatchNativeGestureEvent({ target: 0x40020100, gestureId: pan.gestureId, phase: GESTURE_PHASE_CANCEL })).toBe(true);
    expect(events).toEqual(["begin", "cancel"]);
    pan.dispose();
  });

  test("a cancel before activation leaves the driven values alone, one after it brings them up to date", () => {
    installMockEngine();
    const x = createMotionValue(120);
    const scale = createMotionValue(2.5);
    const rotate = createMotionValue(30);
    const target = { tag: 0x40020100 };
    const pan = attachPanGesture(target, { driveX: { value: x, mode: "addStart" } });
    const pinch = attachPinchGesture(target, { scaleValue: scale });
    const rotation = attachRotationGesture(target, { rotationValue: rotate });
    const send = (gesture: { gestureId: number }, phase: number, payload = {}) => dispatchNativeGestureEvent({ gestureId: gesture.gestureId, phase, ...payload });
    const values = () => [x.value, scale.value, rotate.value];

    for (const gesture of [pan, pinch, rotation]) {
      send(gesture, GESTURE_PHASE_BEGIN);
      send(gesture, GESTURE_PHASE_CANCEL, { translationX: 0, scale: 1 });
    }
    expect(values()).toEqual([120, 2.5, 30]);

    for (const gesture of [pan, pinch, rotation]) send(gesture, GESTURE_PHASE_BEGIN);
    send(pan, GESTURE_PHASE_ACTIVE, { translationX: 10 });
    send(pinch, GESTURE_PHASE_ACTIVE, { scale: 2.5 });
    send(rotation, GESTURE_PHASE_ACTIVE, { translationX: 30 });
    send(pan, GESTURE_PHASE_CANCEL, { translationX: 60 });
    send(pinch, GESTURE_PHASE_CANCEL, { scale: 3 });
    send(rotation, GESTURE_PHASE_CANCEL, { translationX: 45 });
    expect(values()).toEqual([170, 3, 45]);
  });

  test("a drag that catches a running animation goes on from the value its finish reports", () => {
    installMockEngine();
    const x = createMotionValue(0);
    const pan = attachPanGesture({ tag: 0x40020100 }, { driveX: { value: x, mode: "addStart" } });
    x.spring(300);
    dispatchMotionFinishEvent(x.id, 1, false, 140);
    dispatchNativeGestureEvent({ gestureId: pan.gestureId, phase: GESTURE_PHASE_ACTIVE, translationX: 10 });
    dispatchNativeGestureEvent({ gestureId: pan.gestureId, phase: GESTURE_PHASE_END, translationX: 60 });
    expect(x.value).toBe(190);
  });

  test("Tap onCancel + LongPress onCancel fire cleanly on drift or early lift", () => {
    installMockEngine();
    const log: string[] = [];
    const tap = attachTapGesture({ tag: 0x40020200 }, {
      onBegin: () => log.push("tap:begin"),
      onEnd: () => log.push("tap:end"),
      onCancel: () => log.push("tap:cancel"),
    });
    const lp = attachLongPressGesture({ tag: 0x40020200 }, {
      minDurationMs: 500,
      onBegin: () => log.push("lp:begin"),
      onActive: () => log.push("lp:active"),
      onCancel: () => log.push("lp:cancel"),
    });
    expect(flushGestures()).toBe(true);

    dispatchNativeGestureEvent({ target: 0x40020200, gestureId: lp.gestureId, phase: GESTURE_PHASE_BEGIN });
    dispatchNativeGestureEvent({ target: 0x40020200, gestureId: tap.gestureId, phase: GESTURE_PHASE_BEGIN });
    dispatchNativeGestureEvent({ target: 0x40020200, gestureId: lp.gestureId, phase: GESTURE_PHASE_CANCEL });
    dispatchNativeGestureEvent({ target: 0x40020200, gestureId: tap.gestureId, phase: GESTURE_PHASE_CANCEL });
    expect(log).toEqual(["lp:begin", "tap:begin", "lp:cancel", "tap:cancel"]);
    tap.dispose();
    lp.dispose();
  });

  test("attachRotationGesture encodes GCMD_UPSERT_ROTATION=7, syncs MotionValue degrees, and exposes radians + degrees", () => {
    const { gestureBatches } = installMockEngine();
    const rotVal = createMotionValue(0);
    const scaleVal = createMotionValue(1);
    const log: { kind: string; deg?: number; rad?: number; scale?: number }[] = [];

    const pinch = attachPinchGesture({ tag: 0x40020300 }, {
      scaleValue: scaleVal,
      minScale: 0.5,
      maxScale: 4,
      onBegin: () => log.push({ kind: "pinch:begin" }),
      onActive: () => log.push({ kind: "pinch:active" }),
      onEnd: (ev) => log.push({ kind: "pinch:end", scale: ev.scale }),
    });
    const rot = attachRotationGesture({ tag: 0x40020300 }, {
      rotationValue: rotVal,
      emitUpdates: true,
      onBegin: () => log.push({ kind: "rot:begin" }),
      onActive: () => log.push({ kind: "rot:active" }),
      onUpdate: (ev) => log.push({ kind: "rot:update", deg: ev.rotationDeg, rad: ev.rotation }),
      onEnd: (ev) => log.push({ kind: "rot:end", deg: ev.rotationDeg, rad: ev.rotation }),
    });

    expect(flushMotion()).toBe(true);
    expect(flushGestures()).toBe(true);
    expect(gestureBatches.length).toBe(1);
    const batch = gestureBatches[0];
    if (!batch) throw new Error("expected gesture batch");
    const ints = batch.ints;
    // Pinch (7 ints) followed by Rotation (7 ints, opcode 7)
    expect(ints[0]).toBe(4); // GCMD_UPSERT_PINCH
    expect(ints[7]).toBe(7); // GCMD_UPSERT_ROTATION
    expect(ints[8]).toBe(rot.gestureId);
    expect(ints[9]).toBe(0x40020300);
    expect(ints[11]).toBe(rotVal.id);
    expect(batch.floats.length).toBe(2); // 2 pinch floats + 0 rotation floats

    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: pinch.gestureId, phase: GESTURE_PHASE_BEGIN, scale: 1 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: rot.gestureId, phase: GESTURE_PHASE_BEGIN, translationX: 0 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: pinch.gestureId, phase: GESTURE_PHASE_ACTIVE, scale: 1 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: rot.gestureId, phase: GESTURE_PHASE_ACTIVE, translationX: 0 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: rot.gestureId, phase: GESTURE_PHASE_UPDATE, translationX: 22.5 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: pinch.gestureId, phase: GESTURE_PHASE_END, scale: 2.21 });
    dispatchNativeGestureEvent({ target: 0x40020300, gestureId: rot.gestureId, phase: GESTURE_PHASE_END, translationX: 34.5 });

    expect(rotVal.value).toBeCloseTo(34.5, 4);
    expect(scaleVal.value).toBeCloseTo(2.21, 4);
    const endRot = log.find((e) => e.kind === "rot:end");
    expect(endRot?.deg).toBeCloseTo(34.5, 4);
    expect(endRot?.rad).toBeCloseTo((34.5 * Math.PI) / 180, 5);

    pinch.dispose();
    rot.dispose();
    rotVal.dispose();
    scaleVal.dispose();
  });
});

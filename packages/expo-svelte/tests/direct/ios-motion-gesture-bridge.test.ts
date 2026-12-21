import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  MOTION_CMD_BIND_KEYBOARD,
  MOTION_CMD_BIND_PROP,
  MOTION_CMD_BIND_SCROLL,
  MOTION_CMD_CANCEL,
  MOTION_CMD_CREATE_VALUE,
  MOTION_CMD_DECAY,
  MOTION_CMD_DERIVE,
  MOTION_CMD_RELEASE_NODE,
  MOTION_CMD_SEQUENCE_STEP,
  MOTION_CMD_SET_VALUE,
  MOTION_CMD_SPRING,
  MOTION_CMD_TIMING,
  MOTION_CMD_UNBIND_PROP,
  MOTION_CMD_UNBIND_TAG,
  MOTION_PROP_CODES,
  motionBind,
  motionBindKeyboard,
  motionBindScroll,
  registerGestureBackend,
  registerMotionBackend,
  resetGestureJsStateForTest,
  resetMotionJsStateForTest,
} from "../../src/direct/index.ts";

const pkgRoot = resolve(import.meta.dirname, "../..");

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
      onActive: () => { panActive = true; },
    });
    const tap = attachTapGesture(mockRef, { numberOfTaps: 2, onEnd: () => { tapEnded = true; } });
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

  test("Unified C++20 MotionGraphCore.h & GestureArenaCore.h opcodes and prop codes match TypeScript motion.ts & gestures.ts 1:1", () => {
    const motionCore = readFileSync(resolve(pkgRoot, "native/svelte-core/core/rules/MotionGraphCore.h"), "utf8");
    const gestureCore = readFileSync(resolve(pkgRoot, "native/svelte-core/core/rules/GestureArenaCore.h"), "utf8");
    const directModSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/SvelteDirectModule.swift"), "utf8");

    const expectedMotionCmds: Record<string, number> = {
      kCmdCreateValue: MOTION_CMD_CREATE_VALUE,
      kCmdSetValue: MOTION_CMD_SET_VALUE,
      kCmdTiming: MOTION_CMD_TIMING,
      kCmdSpring: MOTION_CMD_SPRING,
      kCmdCancel: MOTION_CMD_CANCEL,
      kCmdReleaseNode: MOTION_CMD_RELEASE_NODE,
      kCmdDerive: MOTION_CMD_DERIVE,
      kCmdBindProp: MOTION_CMD_BIND_PROP,
      kCmdUnbindProp: MOTION_CMD_UNBIND_PROP,
      kCmdUnbindTag: MOTION_CMD_UNBIND_TAG,
      kCmdBindScroll: MOTION_CMD_BIND_SCROLL,
      kCmdBindKeyboard: MOTION_CMD_BIND_KEYBOARD,
      kCmdSequenceStep: MOTION_CMD_SEQUENCE_STEP,
      kCmdDecay: MOTION_CMD_DECAY,
    };
    for (const [cppName, code] of Object.entries(expectedMotionCmds)) {
      expect(motionCore).toContain(`constexpr int32_t ${cppName} = ${code};`);
    }

    const expectedProps: Record<string, number> = {
      kPropOpacity: MOTION_PROP_CODES.opacity,
      kPropTx: MOTION_PROP_CODES.translateX,
      kPropTy: MOTION_PROP_CODES.translateY,
      kPropSx: MOTION_PROP_CODES.scaleX,
      kPropSy: MOTION_PROP_CODES.scaleY,
      kPropScale: MOTION_PROP_CODES.scale,
      kPropRot: MOTION_PROP_CODES.rotate,
      kPropBgColor: MOTION_PROP_CODES.backgroundColor,
      kPropBorderColor: MOTION_PROP_CODES.borderColor,
      kPropBorderRadius: MOTION_PROP_CODES.borderRadius,
      kPropZIndex: MOTION_PROP_CODES.zIndex,
      kPropWidth: MOTION_PROP_CODES.width,
      kPropHeight: MOTION_PROP_CODES.height,
      kPropTop: MOTION_PROP_CODES.top,
      kPropOriginX: MOTION_PROP_CODES.originX,
      kPropOriginY: MOTION_PROP_CODES.originY,
      kPropLeft: MOTION_PROP_CODES.left,
      kPropPointerEvents: MOTION_PROP_CODES.pointerEvents,
      kPropTextColor: MOTION_PROP_CODES.textColor,
    };
    for (const [cppName, code] of Object.entries(expectedProps)) {
      expect(motionCore).toContain(`constexpr int32_t ${cppName} = ${code};`);
    }

    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertPan = 1;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertTap = 2;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertLongPress = 3;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertPinch = 4;");
    expect(gestureCore).toContain("constexpr int32_t kCmdSetEnabled = 5;");
    expect(gestureCore).toContain("constexpr int32_t kCmdDetach = 6;");

    expect(directModSwift).toContain('Name("SvelteDirect")');
    expect(directModSwift).toContain('AsyncFunction("prefetchImage")');
    expect(directModSwift).toContain('AsyncFunction("clearImageMemoryCache")');
    expect(directModSwift).toContain('AsyncFunction("clearImageDiskCache")');
  });
});

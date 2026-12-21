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

  test("Swift wire opcodes and prop codes match TypeScript motion.ts & gestures.ts 1:1", () => {
    const motionSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/motion/SvelteMotionRules.swift"), "utf8");
    const gestureSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/gestures/SvelteGestureRules.swift"), "utf8");
    const motionModSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/motion/SvelteMotionModule.swift"), "utf8");
    const gestureModSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/gestures/SvelteGestureModule.swift"), "utf8");
    const visualModSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/visual/SvelteVisualModule.swift"), "utf8");

    const expectedMotionCmds: Record<string, number> = {
      cmdCreateValue: MOTION_CMD_CREATE_VALUE,
      cmdSetValue: MOTION_CMD_SET_VALUE,
      cmdTiming: MOTION_CMD_TIMING,
      cmdSpring: MOTION_CMD_SPRING,
      cmdCancel: MOTION_CMD_CANCEL,
      cmdReleaseNode: MOTION_CMD_RELEASE_NODE,
      cmdDerive: MOTION_CMD_DERIVE,
      cmdBindProp: MOTION_CMD_BIND_PROP,
      cmdUnbindProp: MOTION_CMD_UNBIND_PROP,
      cmdUnbindTag: MOTION_CMD_UNBIND_TAG,
      cmdBindScroll: MOTION_CMD_BIND_SCROLL,
      cmdBindKeyboard: MOTION_CMD_BIND_KEYBOARD,
      cmdSequenceStep: MOTION_CMD_SEQUENCE_STEP,
      cmdDecay: MOTION_CMD_DECAY,
    };
    for (const [swiftName, code] of Object.entries(expectedMotionCmds)) {
      expect(motionSwift).toContain(`public static let ${swiftName}: Int32 = ${code}`);
    }

    const expectedProps: Record<string, number> = {
      propOpacity: MOTION_PROP_CODES.opacity,
      propTx: MOTION_PROP_CODES.translateX,
      propTy: MOTION_PROP_CODES.translateY,
      propSx: MOTION_PROP_CODES.scaleX,
      propSy: MOTION_PROP_CODES.scaleY,
      propScale: MOTION_PROP_CODES.scale,
      propRot: MOTION_PROP_CODES.rotate,
      propBgColor: MOTION_PROP_CODES.backgroundColor,
      propBorderColor: MOTION_PROP_CODES.borderColor,
      propBorderRadius: MOTION_PROP_CODES.borderRadius,
      propZIndex: MOTION_PROP_CODES.zIndex,
      propWidth: MOTION_PROP_CODES.width,
      propHeight: MOTION_PROP_CODES.height,
      propTop: MOTION_PROP_CODES.top,
      propOriginX: MOTION_PROP_CODES.originX,
      propOriginY: MOTION_PROP_CODES.originY,
      propLeft: MOTION_PROP_CODES.left,
      propPointerEvents: MOTION_PROP_CODES.pointerEvents,
      propTextColor: MOTION_PROP_CODES.textColor,
    };
    for (const [swiftName, code] of Object.entries(expectedProps)) {
      expect(motionSwift).toContain(`public static let ${swiftName}: Int32 = ${code}`);
    }

    expect(gestureSwift).toContain("public static let gcmdUpsertPan: Int32 = 1");
    expect(gestureSwift).toContain("public static let gcmdUpsertTap: Int32 = 2");
    expect(gestureSwift).toContain("public static let gcmdUpsertLongPress: Int32 = 3");
    expect(gestureSwift).toContain("public static let gcmdUpsertPinch: Int32 = 4");
    expect(gestureSwift).toContain("public static let gcmdSetEnabled: Int32 = 5");
    expect(gestureSwift).toContain("public static let gcmdDetach: Int32 = 6");

    expect(motionModSwift).toContain("public final class SvelteMotionModule: Module");
    expect(motionModSwift).toContain('Name("SvelteMotion")');
    expect(motionModSwift).toContain('Events("motionFinish")');
    expect(gestureModSwift).toContain("public final class SvelteGestureModule: Module");
    expect(gestureModSwift).toContain('Name("SvelteGesture")');
    expect(gestureModSwift).toContain('Events("gestureEvent")');
    expect(visualModSwift).toContain('AsyncFunction("prefetchImage")');
    expect(visualModSwift).toContain('AsyncFunction("clearImageMemoryCache")');
    expect(visualModSwift).toContain('AsyncFunction("clearImageDiskCache")');
    // Fabric RCTViewComponentView recycle guard prevents stale transform/opacity bleed across recycled views.
    expect(visualModSwift).toContain("SvelteFabricRecycleGuard");
    expect(visualModSwift).toContain("setPropKeysManagedByAnimated_DO_NOT_USE_THIS_IS_BROKEN:");
    expect(motionModSwift).toContain("SvelteFabricRecycleGuard.markManagedProp");
    expect(motionModSwift).toContain("TouchedViewRecord");
    // Lowered <Image contentFit="contain"> must normalize contentFit -> resizeMode in Fabric host imageProps().
    const fabricHost = readFileSync(resolve(pkgRoot, "src/fabric/host.ts"), "utf8");
    expect(fabricHost).toContain("function normalizeContentFit(");
    expect(fabricHost).toContain('if (next.resizeMode === undefined && contentFit !== undefined)');
  });
});

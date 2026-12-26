import { afterAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  attachPanGesture, dispatchNativeGestureEvent, flushGestures, resetGestureJsStateForTest,
  GESTURE_PHASE_ACTIVE, GESTURE_PHASE_BEGIN, GESTURE_PHASE_CANCEL, GESTURE_PHASE_END, GESTURE_PHASE_UPDATE,
  type PanDriveConfig,
} from "../../src/direct/gestures.ts";
import type { GlobalDirectEngineJsi } from "../../src/direct/jsi-transport.ts";
import { createMotionValue, resetMotionJsStateForTest } from "../../src/direct/motion.ts";
import { cppHost, hostTools } from "../support/native-host.ts";
import { packageRoot } from "../support/paths.ts";

/** What JavaScript reads from a dragged `MotionValue` is what the shipped C++ rules write to it (`RulesJniPack.h`, `GestureArenaCore.h`), over several drags in a row. Skipped without `g++`. */
const core = resolve(packageRoot, "native/svelte-core/core");
const { run } = cppHost({
  name: "pan-drive", sources: [resolve(import.meta.dirname, "fixtures/PanDriveHost.cpp")], flags: ["-std=c++20", `-I${core}`],
  dependencies: ["RulesJniPack.h", "GestureArenaCore.h"].map((name) => resolve(core, "rules", name)),
});

const scope = globalThis as { __svelteDirectEngine?: GlobalDirectEngineJsi };
const engine = scope.__svelteDirectEngine;
afterAll(() => {
  scope.__svelteDirectEngine = engine;
  resetGestureJsStateForTest();
  resetMotionJsStateForTest();
});

const drives: Omit<PanDriveConfig, "value">[] = (["absolute", "addStart", "rubber"] as const).flatMap((mode) =>
  [1, 0.5, -2].flatMap((scale) => [{ mode, scale }, { mode, scale, min: -100, max: 60 }]));
/** `[translation at activation, translation at lift]` */
const drags = [[10, 120], [-10.5, -300], [12, 30], [-11, 4]] as const;

test.skipIf(!hostTools("g++"))("the JavaScript value of a pan's drive is the native one after every drag, and a touch that is not a drag leaves it alone", () => {
  let batch = "";
  scope.__svelteDirectEngine = {
    submitBatch: () => ({ status: 0, ops: 0 }),
    motionBatch: () => true,
    gestureBatch: (ints: Int32Array, floats: Float32Array) => { batch = `attach ${ints.join(" ")} | ${floats.join(" ")}`; return true; },
  } as unknown as GlobalDirectEngineJsi;

  const commands: string[] = [];
  const read: number[] = [];
  for (const drive of drives) {
    const x = createMotionValue(0);
    const pan = attachPanGesture({ tag: 0x40020100 }, { driveX: { ...drive, value: x } });
    flushGestures();
    commands.push(batch);
    const send = (phase: number, translationX = 0) => dispatchNativeGestureEvent({ gestureId: pan.gestureId, phase, translationX });
    for (const [start, end] of drags) {
      send(GESTURE_PHASE_BEGIN);
      send(GESTURE_PHASE_ACTIVE, start);
      send(GESTURE_PHASE_UPDATE, (start + end) / 2);
      send(GESTURE_PHASE_END, end);
      send(GESTURE_PHASE_BEGIN);
      send(GESTURE_PHASE_CANCEL);
      commands.push(`drag ${start} ${end}`);
      read.push(x.value);
    }
    pan.dispose();
    x.dispose();
  }

  const native = run(`${commands.join("\n")}\n`).trim().split("\n").map(Number);
  expect(native).toHaveLength(drives.length * drags.length);
  native.forEach((value, i) => { expect(read[i], JSON.stringify([drives[Math.floor(i / drags.length)], drags[i % drags.length]])).toBeCloseTo(value, 2); });
});

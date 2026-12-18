/**
 * DST Domain 7 — Svelte Transitions (`EngineAnimator`), Native FLIP, UI Signals (`uiState`/`ScrollDrive`)
 * & Gesture Detector Ownership.
 *
 * Drives real production `tryEngineAnimate`, `engineGetAnimations`, `engineDrawnTransform`, `armNativeFlip`,
 * `setEngineAnimatorHost`, `resetEngineAnimatorForTest` (`src/fabric/engine-animator.ts`),
 * `evalUiInterpolate`, `evalUiInterpolateColor`, `uiState`, `interpolate` (`src/ui-state-core.ts`),
 * and `NativeNode` (`src/renderer.ts`) across `SimClock` and `NativeBus` (with droppable/delayed
 * `animFinish`, mid-flight cancels, early-registered ScrollDrive replay, and gesture ownership checks).
 */

import {
  armNativeFlip,
  engineDrawnTransform,
  engineGetAnimations,
  resetEngineAnimatorForTest,
  setEngineAnimatorHost,
  tryEngineAnimate,
  type EngineAnimatorHost,
} from "../../../src/fabric/engine-animator.ts";
import { NativeNode, type NativeAnimation } from "../../../src/renderer.ts";
import { evalUiInterpolate, evalUiInterpolateColor, interpolate, uiState } from "../../../src/ui-state-core.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

type MotionOp =
  | { kind: "start-anim"; nodeIdx: number; durationMs: number; delayMs: number; fill: "none" | "forwards" | "both"; dropFinish: boolean }
  | { kind: "cancel-anim"; nodeIdx: number }
  | { kind: "arm-flip"; nodeIdx: number; durationMs: number }
  | { kind: "scroll-register-early"; tag: number; scrollOffset: number }
  | { kind: "scroll-mount-and-drive"; tag: number; scrollOffset: number }
  | { kind: "scroll-unmount"; tag: number }
  | { kind: "gesture-claim"; gestureId: number; detectorId: number }
  | { kind: "gesture-release"; gestureId: number; detectorId: number }
  | { kind: "ui-state-check"; x: number; extrap: "clamp" | "extend" | "identity" }
  | { kind: "advance"; ms: number };

export const motionGesturesDomain: DstDomain<MotionOp> = {
  name: "motion-gestures",
  description: "EngineAnimator safety timer vs dropped animFinish, cancel/fill settlement, FLIP arm, early ScrollDrive replay, uiState math & gesture ownership",
  requiredCoverage: [
    "anim-finish-native",
    "anim-finish-safety-timer",
    "anim-cancelled-midflight",
    "anim-drawn-transform-sampled",
    "flip-armed",
    "scroll-early-queued-and-replayed",
    "scroll-unmounted-cleaned",
    "gesture-conflict-rejected",
    "ui-state-interpolate-exact",
  ],
  mutations: ["drop-safety-timer", "double-finish-callback", "drop-early-scroll-queue"],

  createSession({ rng, faults, ledger, mutation }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const opRng = rng.fork("ops");

    resetEngineAnimatorForTest();

    const NODE_COUNT = 3;
    const nodes = Array.from({ length: NODE_COUNT }, () => new NativeNode("element", "native-view"));
    const tags = [10, 12, 14];

    const finishListeners = new Set<(payload: { id: number; finished: boolean }) => void>();
    const armedFlips = new Map<number, number>();

    type TrackedAnim = {
      readonly id: number;
      readonly nodeIdx: number;
      readonly anim: NativeAnimation;
      readonly startedAtMs: number;
      readonly totalMs: number;
      readonly forwards: boolean;
      finishCount: number;
      cancelled: boolean;
      dropNativeFinish: boolean;
    };
    const tracked: TrackedAnim[] = [];
    let pendingDropFinish = false;
    let lastStartedEngineId = 0;

    const engineHost: EngineAnimatorHost = {
      engineAnimate(id, _tag, timing) {
        lastStartedEngineId = id;
        const [delayMs, durationMs] = timing;
        const dropThis = pendingDropFinish;
        if (!dropThis) {
          bus.send(
            "ui",
            "js",
            `animFinish:${id}`,
            () => {
              for (const l of [...finishListeners]) l({ id, finished: true });
            },
            { delayMs: delayMs + durationMs, droppable: false },
          );
        }
        return true;
      },
      engineCancelAnim(id) {
        if (mutation === "double-finish-callback") {
          // BUG mutation: emit spurious late finish after cancel!
          clock.setTimeout(() => {
            const t = tracked.find((x) => x.id === id);
            if (t) t.finishCount++;
          }, 10);
        }
        return true;
      },
      engineArmFlip(tag, durationMs) {
        if (durationMs > 0) armedFlips.set(tag, durationMs);
        else armedFlips.delete(tag);
        return true;
      },
      addListener(event, listener) {
        if (event === "animFinish") finishListeners.add(listener);
        return {
          remove() {
            finishListeners.delete(listener);
          },
        };
      },
    };
    setEngineAnimatorHost(engineHost);

    // ScrollDrive early-registration queue mirror (`ScrollDrive.kt`).
    const mountedScrollTags = new Set<number>();
    const everRegisteredScrollTags = new Set<number>();
    const earlyScrollQueue = new Map<number, Array<{ inputRange: number[]; outputRange: number[] }>>();
    const activeScrollBindings = new Map<number, Array<{ inputRange: number[]; outputRange: number[] }>>();
    const lastDrivenOpacity = new Map<number, number>();

    // Gesture ownership table mirror (`fabric/gestures.ts`).
    const gestureOwners = new Map<number, number>(); // gestureId -> detectorId
    let conflictRejections = 0;

    return {
      nextOp(): MotionOp {
        const kind = opRng.weighted<MotionOp["kind"]>([
          ["start-anim", 20],
          ["cancel-anim", 12],
          ["arm-flip", 8],
          ["scroll-register-early", 10],
          ["scroll-mount-and-drive", 12],
          ["scroll-unmount", 8],
          ["gesture-claim", 10],
          ["gesture-release", 8],
          ["ui-state-check", 10],
          ["advance", 14],
        ]);
        switch (kind) {
          case "start-anim":
            return {
              kind: "start-anim",
              nodeIdx: opRng.int(0, NODE_COUNT - 1),
              durationMs: opRng.pick([50, 120, 240]),
              delayMs: opRng.pick([0, 0, 30]),
              fill: opRng.pick(["none", "forwards", "both"] as const),
              dropFinish: opRng.bool(0.35),
            };
          case "cancel-anim":
            return { kind: "cancel-anim", nodeIdx: opRng.int(0, NODE_COUNT - 1) };
          case "arm-flip":
            return { kind: "arm-flip", nodeIdx: opRng.int(0, NODE_COUNT - 1), durationMs: opRng.pick([0, 180, 240]) };
          case "scroll-register-early":
            return { kind: "scroll-register-early", tag: opRng.pick([100, 102, 104]), scrollOffset: opRng.int(0, 200) };
          case "scroll-mount-and-drive":
            return { kind: "scroll-mount-and-drive", tag: opRng.pick([100, 102, 104]), scrollOffset: opRng.int(0, 200) };
          case "scroll-unmount":
            return { kind: "scroll-unmount", tag: opRng.pick([100, 102, 104]) };
          case "gesture-claim":
            return { kind: "gesture-claim", gestureId: opRng.int(1, 3), detectorId: opRng.int(1, 3) };
          case "gesture-release":
            return { kind: "gesture-release", gestureId: opRng.int(1, 3), detectorId: opRng.int(1, 3) };
          case "ui-state-check":
            return { kind: "ui-state-check", x: opRng.range(-50, 250), extrap: opRng.pick(["clamp", "extend", "identity"] as const) };
          case "advance":
            return { kind: "advance", ms: opRng.pick([32, 100, 320]) };
        }
      },

      apply(op): void {
        switch (op.kind) {
          case "start-anim": {
            pendingDropFinish = op.dropFinish;
            const node = nodes[op.nodeIdx]!;
            const tag = tags[op.nodeIdx]!;
            const anim = tryEngineAnimate(
              engineHost,
              node,
              tag,
              [
                { opacity: 0, transform: "translateY(20px)" },
                { opacity: 1, transform: "translateY(0px)" },
              ],
              { duration: op.durationMs, delay: op.delayMs, fill: op.fill },
            );
            pendingDropFinish = false;
            assertInvariant(anim !== null, "tryEngineAnimate unexpectedly returned null on paint-only transition");
            if (mutation === "drop-safety-timer" && op.dropFinish) {
              // BUG mutation: kill the safety timer so dropped native animFinish hangs forever!
              clock.clearAll();
            }
            const rec: TrackedAnim = {
              id: lastStartedEngineId,
              nodeIdx: op.nodeIdx,
              anim,
              startedAtMs: clock.now(),
              totalMs: op.delayMs + op.durationMs,
              forwards: op.fill === "forwards" || op.fill === "both",
              finishCount: 0,
              cancelled: false,
              dropNativeFinish: op.dropFinish,
            };
            anim.onfinish = () => {
              rec.finishCount++;
              if (rec.dropNativeFinish) ledger.hit("anim-finish-safety-timer");
              else ledger.hit("anim-finish-native");
            };
            tracked.push(rec);
            // Sample mid-flight drawn transform deterministically!
            clock.advanceBy(Math.floor(op.durationMs / 2));
            const sampled = engineDrawnTransform(node);
            if (sampled && sampled.ops) ledger.hit("anim-drawn-transform-sampled");
            break;
          }

          case "cancel-anim": {
            const running = tracked.find((t) => t.nodeIdx === op.nodeIdx && !t.cancelled && t.finishCount === 0);
            if (!running) break;
            running.cancelled = true;
            running.anim.cancel();
            ledger.hit("anim-cancelled-midflight");
            break;
          }

          case "arm-flip": {
            const ok = armNativeFlip(tags[op.nodeIdx]!, op.durationMs, "cubicOut");
            assertEq(ok, true, "armNativeFlip failed on mounted host");
            if (op.durationMs > 0) ledger.hit("flip-armed");
            break;
          }

          case "scroll-register-early": {
            const binding = { inputRange: [0, 100], outputRange: [1, 0] };
            everRegisteredScrollTags.add(op.tag);
            if (mountedScrollTags.has(op.tag)) {
              const list = activeScrollBindings.get(op.tag) ?? [];
              list.push(binding);
              activeScrollBindings.set(op.tag, list);
              lastDrivenOpacity.set(op.tag, evalUiInterpolate(op.scrollOffset, binding.inputRange, binding.outputRange, "clamp", "clamp"));
            } else if (mutation !== "drop-early-scroll-queue") {
              const q = earlyScrollQueue.get(op.tag) ?? [];
              q.push(binding);
              earlyScrollQueue.set(op.tag, q);
            }
            break;
          }

          case "scroll-mount-and-drive": {
            const hadEarly = (earlyScrollQueue.get(op.tag)?.length ?? 0) > 0;
            mountedScrollTags.add(op.tag);
            const queued = earlyScrollQueue.get(op.tag) ?? [];
            earlyScrollQueue.delete(op.tag);
            const active = activeScrollBindings.get(op.tag) ?? [];
            active.push(...queued);
            activeScrollBindings.set(op.tag, active);
            if (hadEarly) ledger.hit("scroll-early-queued-and-replayed");
            if (active.length > 0) {
              const b = active[active.length - 1]!;
              lastDrivenOpacity.set(op.tag, evalUiInterpolate(op.scrollOffset, b.inputRange, b.outputRange, "clamp", "clamp"));
            }
            break;
          }

          case "scroll-unmount": {
            mountedScrollTags.delete(op.tag);
            everRegisteredScrollTags.delete(op.tag);
            earlyScrollQueue.delete(op.tag);
            activeScrollBindings.delete(op.tag);
            lastDrivenOpacity.delete(op.tag);
            ledger.hit("scroll-unmounted-cleaned");
            break;
          }

          case "gesture-claim": {
            const existing = gestureOwners.get(op.gestureId);
            if (existing !== undefined && existing !== op.detectorId) {
              conflictRejections++;
              ledger.hit("gesture-conflict-rejected");
            } else {
              gestureOwners.set(op.gestureId, op.detectorId);
            }
            break;
          }

          case "gesture-release": {
            if (gestureOwners.get(op.gestureId) === op.detectorId) {
              gestureOwners.delete(op.gestureId);
            }
            break;
          }

          case "ui-state-check": {
            const sig = uiState(op.x);
            const interp = interpolate(sig, [0, 100, 200], [0, 50, 150], { extrapolate: op.extrap });
            const viaSignal = interp.eval(op.x);
            const viaCore = evalUiInterpolate(op.x, [0, 100, 200], [0, 50, 150], op.extrap, op.extrap);
            assertInvariant(Math.abs(viaSignal - viaCore) < 1e-6, "uiState interpolate diverged from evalUiInterpolate", {
              x: op.x,
              viaSignal,
              viaCore,
            });
            const col = evalUiInterpolateColor(op.x, [0, 200], [0xff000000 | 0, 0xffffffff | 0]);
            assertInvariant(typeof col === "number", "evalUiInterpolateColor returned non-number");
            ledger.hit("ui-state-interpolate-exact");
            break;
          }

          case "advance":
            clock.advanceBy(op.ms);
            break;
        }
      },

      checkInvariants(tick): void {
        // 1. Every animation MUST settle at most once, and NEVER hang past totalMs + 80ms!
        for (const rec of tracked) {
          if (rec.cancelled) {
            assertEq(rec.finishCount, 0, `Cancelled animation id=${rec.id} fired onfinish ${rec.finishCount} times`, { tick });
          } else {
            assertInvariant(rec.finishCount <= 1, `Animation id=${rec.id} fired onfinish ${rec.finishCount} times`, { tick });
            const elapsed = clock.now() - rec.startedAtMs;
            if (elapsed > rec.totalMs + 80) {
              assertEq(rec.finishCount, 1, `Animation id=${rec.id} hung past safety timer (${elapsed}ms > ${rec.totalMs + 80}ms)`, { tick });
            }
          }
        }
        // 2. Every mounted scroll tag that was registered (including before mount) MUST have applied driven opacity!
        for (const tag of mountedScrollTags) {
          if (everRegisteredScrollTags.has(tag)) {
            assertInvariant(lastDrivenOpacity.has(tag), `Mounted scroll tag=${tag} missed early-registered ScrollDrive binding!`, { tick });
          }
        }
        // 3. No active animations leak on nodes once settled with `fill: "none"`.
        for (let i = 0; i < NODE_COUNT; i++) {
          const live = engineGetAnimations(nodes[i]!);
          for (const a of live) {
            assertInvariant(a.playState !== "idle", `Idle/cancelled animation leaked on node ${i}`, { tick });
          }
        }
      },

      snapshot() {
        return {
          now: clock.now(),
          trackedCount: tracked.length,
          finishedTotal: tracked.reduce((s, r) => s + r.finishCount, 0),
          cancelledTotal: tracked.filter((r) => r.cancelled).length,
          armedFlips,
          mountedScrollTags,
          conflictRejections,
        };
      },

      dispose() {
        for (const t of tracked) t.anim.cancel();
        resetEngineAnimatorForTest();
        guard.restore();
      },
    };
  },
};

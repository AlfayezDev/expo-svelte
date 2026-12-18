/**
 * DST Domain 1 — Fabric Host ↔ Android SvelteEngine (`TransactionOrder`, `VisualBatch`, `InteractiveVisual`, `ViewPool`, `Pressability`).
 *
 * Drives real production `visual-wire.ts`, `view-configs.ts`, `pressability.ts`, and `responder.ts`
 * across an asynchronous `NativeBus` (`js -> ui` causal `TransactionOrder` lane + unordered UI touch/focus
 * & lifecycle faults) and verifies every view against a stateless synchronous visual oracle.
 */

import {
  bitsToFloat,
  encodeInteractiveDelta,
  encodeVisualRecords,
  NOOP_VISUAL_DELTA,
  REC_BACKGROUND,
  REC_BORDER_COLOR,
  REC_ELEVATION,
  REC_OPACITY,
  REC_RADIUS,
  REC_TEXT_COLOR,
  REC_TRANSFORM,
  VisualBatchWriter,
} from "../../../src/fabric/visual-wire.ts";
import { diffPayloadFlat, viewConfigFor } from "../../../src/fabric/view-configs.ts";
import { Pressability, type PressEvent } from "../../../src/fabric/pressability.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

type VisualSnapshot = {
  bg: number;
  opacity: number;
  radii: [number, number, number, number];
  borderColor: number;
  scale: number;
  padding: number;
};

type DeltaFields = Partial<Omit<VisualSnapshot, "padding">>;

type FabricOp =
  | { kind: "paint-update"; viewIdx: number; bg: string; opacity: number; radius: number }
  | { kind: "layout-update"; viewIdx: number; padding: number; keepActiveVisual: boolean }
  | { kind: "flip-active-kind"; viewIdx: number; activeBg: string; activePaddingOffset: number }
  | { kind: "press-down"; viewIdx: number }
  | { kind: "press-move"; viewIdx: number; inside: boolean }
  | { kind: "press-up"; viewIdx: number }
  | { kind: "press-terminate"; viewIdx: number }
  | { kind: "focus-toggle"; viewIdx: number }
  | { kind: "disable-toggle"; viewIdx: number }
  | { kind: "delete-and-recreate"; viewIdx: number }
  | { kind: "trim-memory" }
  | { kind: "advance"; ms: number };

const PALETTE = ["#ffffff", "#f8fafc", "#dbeafe", "#111827", "#2563eb", "#ef4444", "#fef3c7"] as const;
const ARGB: Readonly<Record<string, number>> = {
  "#ffffff": 0xffffffff | 0,
  "#f8fafc": 0xfff8fafc | 0,
  "#dbeafe": 0xffdbeafe | 0,
  "#111827": 0xff111827 | 0,
  "#2563eb": 0xff2563eb | 0,
  "#ef4444": 0xffef4444 | 0,
  "#fef3c7": 0xfffef3c7 | 0,
};

function decodeDelta(ints: Int32Array | null): DeltaFields | null {
  if (ints === null || ints.length === 0) return null;
  const count = ints[0]!;
  let i = 1;
  const out: DeltaFields = {};
  for (let r = 0; r < count; r++) {
    const id = ints[i++]!;
    switch (id) {
      case REC_BACKGROUND:
        out.bg = ints[i++]!;
        break;
      case REC_OPACITY:
        out.opacity = bitsToFloat(ints[i++]!);
        break;
      case REC_RADIUS:
        out.radii = [bitsToFloat(ints[i]!), bitsToFloat(ints[i + 1]!), bitsToFloat(ints[i + 2]!), bitsToFloat(ints[i + 3]!)];
        i += 4;
        break;
      case REC_BORDER_COLOR:
        out.borderColor = ints[i++]!;
        break;
      case REC_TRANSFORM:
        out.scale = bitsToFloat(ints[i + 2]!);
        i += 5;
        break;
      case REC_ELEVATION:
        i += 2;
        break;
      case REC_TEXT_COLOR:
        i += 1;
        break;
      default:
        throw new Error(`Unknown visual wire record ${id}`);
    }
  }
  return out;
}

function makePressEvent(pageX: number, pageY: number, timeStamp: number): PressEvent {
  return {
    nativeEvent: { pageX, pageY, touches: [{ pageX, pageY }], changedTouches: [{ pageX, pageY }], timestamp: timeStamp },
    timeStamp,
    persist() {},
    stopPropagation() {},
    preventDefault() {},
  };
}

export const fabricVisualDomain: DstDomain<FabricOp> = {
  name: "fabric-visual",
  description: "Fabric Host <-> SvelteEngine TransactionOrder, VisualBatch, F_VISUAL_AHEAD, InteractiveVisual, ViewPool & Pressability",
  requiredCoverage: [
    "visual-fast-path",
    "layout-resync-ahead",
    "native-active-offload",
    "layout-active-fallback",
    "mid-press-disable",
    "pressability-press",
    "pressability-longpress",
    "view-delete-late-write",
    "viewpool-sweep",
    "trim-memory",
  ],
  mutations: ["skip-visual-ahead-resync", "drop-causal-order", "keep-press-when-disabled"],

  createSession({ rng, faults, ledger, mutation }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const opRng = rng.fork("ops");
    const viewCfg = viewConfigFor("RCTView", "android");
    const inputCfg = viewConfigFor("AndroidTextInput", "android");
    const writer = new VisualBatchWriter();

    const VIEW_COUNT = 3;
    const CAUSAL_LANE = "transaction-order";
    const SWEEP_MS = 500;
    const DELETED_RING_CAP = 64;

    let nextTag = 2;

    type JsView = {
      tag: number;
      kind: "pressable" | "input";
      bg: string;
      opacity: number;
      radius: number;
      padding: number;
      activeBg: string;
      activeOpacity: number;
      activePadding: number;
      focusBorder: string;
      disabled: boolean;
      pressed: boolean;
      focused: boolean;
      /** Last props committed to Fabric ShadowTree. */
      shadowProps: Record<string, unknown>;
      /** Latest visual props including `F_VISUAL_AHEAD` fast-path paints not yet in Fabric ShadowTree. */
      currentProps: Record<string, unknown>;
      visualAhead: boolean;
      nativeActiveOffloaded: boolean;
      pressability: Pressability | null;
      pressCount: number;
      longPressCount: number;
    };

    type UiView = {
      base: VisualSnapshot;
      drawn: VisualSnapshot;
      active: DeltaFields | null;
      focus: DeltaFields | null;
      pressed: boolean;
      focused: boolean;
      disabled: boolean;
    };

    const jsViews: JsView[] = [];
    const uiViews = new Map<number, UiView>();
    const deletedRing: number[] = [];
    const heldPool = new Map<number, number>(); // tag -> releaseAtMs
    const orderingViolations: string[] = [];

    function isDeleted(tag: number): boolean {
      return deletedRing.includes(tag);
    }

    function recordDeleted(tag: number): void {
      deletedRing.push(tag);
      if (deletedRing.length > DELETED_RING_CAP) deletedRing.shift();
    }

    function recomputeUiDrawn(v: UiView): void {
      const delta = v.disabled ? null : v.focused && v.focus ? v.focus : v.pressed && v.active ? v.active : null;
      v.drawn = {
        bg: delta?.bg ?? v.base.bg,
        opacity: delta?.opacity ?? v.base.opacity,
        radii: delta?.radii ? [...delta.radii] : [...v.base.radii],
        borderColor: delta?.borderColor ?? v.base.borderColor,
        scale: delta?.scale ?? v.base.scale,
        padding: v.base.padding,
      };
    }

    function computeEffectiveStyle(v: JsView, includeStateFallback: boolean): Record<string, unknown> {
      const base: Record<string, unknown> = {
        backgroundColor: v.bg,
        opacity: v.opacity,
        borderRadius: v.radius,
        borderColor: "#111827",
        borderWidth: 1,
        padding: v.padding,
      };
      if (v.disabled) {
        return { ...base, backgroundColor: "#f8fafc", opacity: 0.4 };
      }
      if (includeStateFallback && v.kind === "pressable" && v.pressed && !v.nativeActiveOffloaded) {
        return { ...base, backgroundColor: v.activeBg, opacity: v.activeOpacity, padding: v.activePadding };
      }
      if (includeStateFallback && v.kind === "input" && v.focused) {
        return { ...base, borderColor: v.focusBorder };
      }
      return base;
    }

    function sendInteractiveState(v: JsView): void {
      const tag = v.tag;
      const baseStyle = {
        backgroundColor: v.bg,
        opacity: v.opacity,
        borderRadius: v.radius,
        borderColor: "#111827",
        borderWidth: 1,
        padding: v.padding,
      };
      let activeWire: Int32Array | null = null;
      let focusWire: Int32Array | null = null;

      if (v.kind === "pressable" && !v.disabled) {
        const activeStyle = {
          ...baseStyle,
          backgroundColor: v.activeBg,
          opacity: v.activeOpacity,
          padding: v.activePadding,
        };
        const diff = diffPayloadFlat({ style: baseStyle }, { style: activeStyle }, viewCfg);
        const enc = diff ? encodeInteractiveDelta(diff.payload, diff.before, diff.after, "RCTView") : NOOP_VISUAL_DELTA;
        if (enc === NOOP_VISUAL_DELTA) {
          v.nativeActiveOffloaded = true;
          activeWire = new Int32Array([0]);
          ledger.hit("native-active-offload");
        } else if (enc !== null) {
          v.nativeActiveOffloaded = true;
          activeWire = enc;
          ledger.hit("native-active-offload");
        } else {
          v.nativeActiveOffloaded = false;
          activeWire = null;
          ledger.hit("layout-active-fallback");
        }
      } else {
        v.nativeActiveOffloaded = false;
      }

      if (v.kind === "input" && !v.disabled) {
        const focusStyle = { ...baseStyle, borderColor: v.focusBorder };
        const diff = diffPayloadFlat({ style: baseStyle }, { style: focusStyle }, inputCfg);
        const enc = diff ? encodeInteractiveDelta(diff.payload, diff.before, diff.after, "AndroidTextInput") : null;
        focusWire = enc && enc !== NOOP_VISUAL_DELTA ? enc : null;
      }

      const disabled = v.disabled;
      const sendOpts = mutation === "drop-causal-order" ? { delayMs: 0 } : { causalKey: CAUSAL_LANE };
      bus.send(
        "js",
        "ui",
        `setInteractive:${tag}`,
        () => {
          const entry = uiViews.get(tag);
          if (!entry) {
            if (!isDeleted(tag)) orderingViolations.push(`setInteractiveState before CREATE for tag=${tag}`);
            else ledger.hit("view-delete-late-write");
            return;
          }
          entry.active = decodeDelta(activeWire);
          entry.focus = decodeDelta(focusWire);
          entry.disabled = disabled;
          if (mutation !== "keep-press-when-disabled" && disabled) {
            entry.pressed = false;
          }
          recomputeUiDrawn(entry);
        },
        sendOpts,
      );
    }

    function sendFabricCommit(v: JsView, isCreate: boolean): void {
      const tag = v.tag;
      const effectiveStyle = computeEffectiveStyle(v, true);
      const nextShadowProps =
        !isCreate && v.visualAhead && mutation === "skip-visual-ahead-resync"
          ? { ...v.shadowProps, padding: v.padding } // BUG mutation: drops visual-ahead bg/opacity/radius!
          : { style: effectiveStyle };

      if (!isCreate && v.visualAhead) ledger.hit("layout-resync-ahead");
      v.shadowProps = { style: effectiveStyle };
      v.currentProps = { style: effectiveStyle };
      v.visualAhead = false;

      const committed = (nextShadowProps.style ?? effectiveStyle) as Record<string, unknown>;
      const bg = ARGB[String(committed.backgroundColor)] ?? (0xffffffff | 0);
      const opacity = typeof committed.opacity === "number" ? committed.opacity : 1;
      const radius = typeof committed.borderRadius === "number" ? committed.borderRadius : 0;
      const borderColor = ARGB[String(committed.borderColor)] ?? (0xff111827 | 0);
      const padding = typeof committed.padding === "number" ? committed.padding : 12;

      bus.send(
        "js",
        "ui",
        isCreate ? `create:${tag}` : `fabric-commit:${tag}`,
        () => {
          let entry = uiViews.get(tag);
          if (!entry && !isCreate) {
            if (isDeleted(tag)) {
              ledger.hit("view-delete-late-write");
              return;
            }
            orderingViolations.push(`UPDATE before CREATE for tag=${tag}`);
            return;
          }
          if (!entry || isCreate) {
            const base: VisualSnapshot = { bg, opacity, radii: [radius, radius, radius, radius], borderColor, scale: 1, padding };
            entry = {
              base,
              drawn: { ...base, radii: [...base.radii] },
              active: null,
              focus: null,
              pressed: false,
              focused: false,
              disabled: false,
            };
            uiViews.set(tag, entry);
          } else {
            entry.base = { bg, opacity, radii: [radius, radius, radius, radius], borderColor, scale: 1, padding };
            recomputeUiDrawn(entry);
          }
        },
        { causalKey: CAUSAL_LANE },
      );
    }

    function commitJsView(v: JsView): void {
      sendInteractiveState(v);
      const nextStyle = computeEffectiveStyle(v, true);
      const cfg = v.kind === "input" ? inputCfg : viewCfg;
      const viewName = v.kind === "input" ? "AndroidTextInput" : "RCTView";
      const diff = diffPayloadFlat(v.currentProps, { style: nextStyle }, cfg);
      if (!diff || diff.payload === null) return;

      const probe = new Int32Array(32);
      const canFastPath = encodeVisualRecords(diff.payload, diff.before, diff.after, viewName, probe, 0) !== null;
      if (canFastPath) {
        const tag = v.tag;
        const ok = writer.tryAppend(tag, diff.payload, diff.before, diff.after, viewName, (buf, count) => {
          const copy = buf.slice(0, count);
          sendVisualBatchToUi(copy, count);
        });
        assertInvariant(ok, "VisualBatchWriter rejected valid visual diff", { tag });
        writer.flushTo((buf, count) => {
          const copy = buf.slice(0, count);
          sendVisualBatchToUi(copy, count);
        });
        v.currentProps = { style: nextStyle };
        v.visualAhead = true;
        ledger.hit("visual-fast-path");
      } else {
        sendFabricCommit(v, false);
      }
    }

    function sendVisualBatchToUi(buf: Int32Array, count: number): void {
      bus.send(
        "js",
        "ui",
        `visual-batch:${count}`,
        () => {
          const views = buf[0]!;
          let at = 1;
          for (let i = 0; i < views; i++) {
            const tag = buf[at]!;
            const records = buf[at + 1]!;
            at += 2;
            const entry = uiViews.get(tag);
            if (!entry && !isDeleted(tag)) {
              orderingViolations.push(`flushVisualBatch before CREATE for tag=${tag}`);
            } else if (!entry) {
              ledger.hit("view-delete-late-write");
            }
            for (let r = 0; r < records; r++) {
              const id = buf[at++]!;
              switch (id) {
                case REC_BACKGROUND: {
                  const bg = buf[at++]!;
                  if (entry) entry.base.bg = bg;
                  break;
                }
                case REC_OPACITY: {
                  const op = bitsToFloat(buf[at++]!);
                  if (entry) entry.base.opacity = op;
                  break;
                }
                case REC_RADIUS: {
                  const r0 = bitsToFloat(buf[at]!);
                  const r1 = bitsToFloat(buf[at + 1]!);
                  const r2 = bitsToFloat(buf[at + 2]!);
                  const r3 = bitsToFloat(buf[at + 3]!);
                  at += 4;
                  if (entry) entry.base.radii = [r0, r1, r2, r3];
                  break;
                }
                case REC_BORDER_COLOR: {
                  const bc = buf[at++]!;
                  if (entry) entry.base.borderColor = bc;
                  break;
                }
                case REC_TRANSFORM: {
                  const sx = bitsToFloat(buf[at + 2]!);
                  at += 5;
                  if (entry) entry.base.scale = sx;
                  break;
                }
                case REC_ELEVATION:
                  at += 2;
                  break;
                case REC_TEXT_COLOR:
                  at += 1;
                  break;
                default:
                  throw new Error(`Unknown visual record ${id}`);
              }
            }
            if (entry) recomputeUiDrawn(entry);
          }
          assertEq(at, count, "VisualBatchWriter decoded byte length mismatch");
        },
        { causalKey: CAUSAL_LANE },
      );
    }

    function createJsView(kind: "pressable" | "input"): JsView {
      const tag = nextTag;
      nextTag += 2;
      const v: JsView = {
        tag,
        kind,
        bg: "#ffffff",
        opacity: 1,
        radius: 8,
        padding: 12,
        activeBg: "#dbeafe",
        activeOpacity: 0.75,
        activePadding: 12,
        focusBorder: "#2563eb",
        disabled: false,
        pressed: false,
        focused: false,
        shadowProps: {},
        currentProps: {},
        visualAhead: false,
        nativeActiveOffloaded: false,
        pressability: null,
        pressCount: 0,
        longPressCount: 0,
      };
      if (kind === "pressable") {
        v.pressability = new Pressability(
          {
            delayPressIn: 0,
            delayLongPress: 500,
            minPressDuration: 0,
            delayPressOut: 0,
            onPress: () => {
              v.pressCount++;
              ledger.hit("pressability-press");
            },
            onLongPress: () => {
              v.longPressCount++;
              ledger.hit("pressability-longpress");
            },
          },
          (cb) => cb(0, 0, 100, 48, 0, 0),
        );
      }
      sendFabricCommit(v, true);
      sendInteractiveState(v);
      return v;
    }

    for (let i = 0; i < VIEW_COUNT; i++) {
      jsViews.push(createJsView(i === VIEW_COUNT - 1 ? "input" : "pressable"));
    }
    clock.advanceBy(50);

    function sweepHeldPool(): void {
      const now = clock.now();
      for (const [tag, releaseAt] of [...heldPool.entries()]) {
        if (now >= releaseAt) {
          heldPool.delete(tag);
          ledger.hit("viewpool-sweep");
        }
      }
    }

    return {
      nextOp(): FabricOp {
        const viewIdx = opRng.int(0, VIEW_COUNT - 1);
        const choice = opRng.weighted<FabricOp["kind"]>([
          ["paint-update", 20],
          ["layout-update", 15],
          ["flip-active-kind", 12],
          ["press-down", 12],
          ["press-move", 8],
          ["press-up", 12],
          ["press-terminate", 4],
          ["focus-toggle", 7],
          ["disable-toggle", 8],
          ["delete-and-recreate", 6],
          ["trim-memory", 4],
          ["advance", 12],
        ]);
        switch (choice) {
          case "paint-update":
            return { kind: "paint-update", viewIdx, bg: opRng.pick(PALETTE), opacity: opRng.pick([0.6, 0.85, 1]), radius: opRng.pick([4, 8, 12, 16]) };
          case "layout-update":
            return { kind: "layout-update", viewIdx, padding: opRng.pick([8, 12, 16, 20]), keepActiveVisual: opRng.bool(0.65) };
          case "flip-active-kind":
            return { kind: "flip-active-kind", viewIdx, activeBg: opRng.pick(PALETTE), activePaddingOffset: opRng.bool(0.5) ? 0 : 6 };
          case "press-down":
            return { kind: "press-down", viewIdx };
          case "press-move":
            return { kind: "press-move", viewIdx, inside: opRng.bool(0.5) };
          case "press-up":
            return { kind: "press-up", viewIdx };
          case "press-terminate":
            return { kind: "press-terminate", viewIdx };
          case "focus-toggle":
            return { kind: "focus-toggle", viewIdx };
          case "disable-toggle":
            return { kind: "disable-toggle", viewIdx };
          case "delete-and-recreate":
            return { kind: "delete-and-recreate", viewIdx };
          case "trim-memory":
            return { kind: "trim-memory" };
          case "advance":
            return { kind: "advance", ms: opRng.pick([16, 48, 220, 520]) };
        }
      },

      apply(op): void {
        if (op.kind === "advance") {
          clock.advanceBy(op.ms);
          sweepHeldPool();
          return;
        }
        if (op.kind === "trim-memory") {
          heldPool.clear();
          bus.injectLifecycle("trim-memory");
          ledger.hit("trim-memory");
          return;
        }
        const v = jsViews[op.viewIdx]!;
        switch (op.kind) {
          case "paint-update":
            v.bg = op.bg;
            v.opacity = op.opacity;
            v.radius = op.radius;
            commitJsView(v);
            break;
          case "layout-update":
            v.padding = op.padding;
            if (op.keepActiveVisual) v.activePadding = op.padding;
            commitJsView(v);
            break;
          case "flip-active-kind":
            v.activeBg = op.activeBg;
            v.activePadding = v.padding + op.activePaddingOffset;
            commitJsView(v);
            break;
          case "press-down": {
            if (v.kind !== "pressable" || v.disabled || v.pressed) break;
            v.pressed = true;
            const handlers = v.pressability!.getEventHandlers();
            if (handlers.onStartShouldSetResponder()) handlers.onResponderGrant(makePressEvent(50, 24, clock.now()));
            const tag = v.tag;
            bus.send(
              "js",
              "ui",
              `ui-press-down:${tag}`,
              () => {
                const u = uiViews.get(tag);
                if (u && !u.disabled) {
                  u.pressed = true;
                  recomputeUiDrawn(u);
                }
              },
              { causalKey: CAUSAL_LANE },
            );
            if (!v.nativeActiveOffloaded) commitJsView(v);
            break;
          }
          case "press-move": {
            if (v.kind !== "pressable" || !v.pressed) break;
            const handlers = v.pressability!.getEventHandlers();
            handlers.onResponderMove(makePressEvent(op.inside ? 50 : 250, op.inside ? 24 : 250, clock.now()));
            break;
          }
          case "press-up": {
            if (v.kind !== "pressable" || !v.pressed) break;
            v.pressed = false;
            v.pressability!.getEventHandlers().onResponderRelease(makePressEvent(50, 24, clock.now()));
            const tag = v.tag;
            bus.send(
              "js",
              "ui",
              `ui-press-up:${tag}`,
              () => {
                const u = uiViews.get(tag);
                if (u) {
                  u.pressed = false;
                  recomputeUiDrawn(u);
                }
              },
              { causalKey: CAUSAL_LANE },
            );
            commitJsView(v);
            break;
          }
          case "press-terminate": {
            if (v.kind !== "pressable" || !v.pressed) break;
            v.pressed = false;
            v.pressability!.getEventHandlers().onResponderTerminate(makePressEvent(50, 24, clock.now()));
            const tag = v.tag;
            bus.send(
              "js",
              "ui",
              `ui-press-term:${tag}`,
              () => {
                const u = uiViews.get(tag);
                if (u) {
                  u.pressed = false;
                  recomputeUiDrawn(u);
                }
              },
              { causalKey: CAUSAL_LANE },
            );
            commitJsView(v);
            break;
          }
          case "focus-toggle": {
            if (v.kind !== "input") break;
            v.focused = !v.focused;
            const tag = v.tag;
            const nextFocus = v.focused;
            bus.send(
              "js",
              "ui",
              `ui-focus:${tag}`,
              () => {
                const u = uiViews.get(tag);
                if (u) {
                  u.focused = nextFocus;
                  recomputeUiDrawn(u);
                }
              },
              { causalKey: CAUSAL_LANE },
            );
            commitJsView(v);
            break;
          }
          case "disable-toggle": {
            const wasPressed = v.pressed;
            v.disabled = !v.disabled;
            if (v.disabled) {
              if (wasPressed) ledger.hit("mid-press-disable");
              v.pressed = false;
              v.pressability?.configure({ disabled: true });
            } else {
              v.pressability?.configure({
                disabled: false,
                delayPressIn: 0,
                delayLongPress: 500,
                minPressDuration: 0,
                delayPressOut: 0,
                onPress: () => {
                  v.pressCount++;
                  ledger.hit("pressability-press");
                },
                onLongPress: () => {
                  v.longPressCount++;
                  ledger.hit("pressability-longpress");
                },
              });
            }
            commitJsView(v);
            break;
          }
          case "delete-and-recreate": {
            const oldTag = v.tag;
            v.pressability?.reset();
            bus.send(
              "js",
              "ui",
              `delete:${oldTag}`,
              () => {
                uiViews.delete(oldTag);
                recordDeleted(oldTag);
                heldPool.set(oldTag, clock.now() + SWEEP_MS);
              },
              { causalKey: CAUSAL_LANE },
            );
            // Deliberately send a late visual write after DELETE to prove `deletedRing` ignores it safely.
            bus.send(
              "js",
              "ui",
              `late-write:${oldTag}`,
              () => {
                if (!uiViews.has(oldTag) && isDeleted(oldTag)) ledger.hit("view-delete-late-write");
              },
              { causalKey: CAUSAL_LANE },
            );
            jsViews[op.viewIdx] = createJsView(v.kind);
            break;
          }
        }
        // Drain in-flight bus messages in 16ms frame steps so typical commits settle in 1-3 frames
        // instead of forcing a 400ms jump on every tick (preserves realistic tap vs long-press timing).
        for (let step = 0; step < 40 && bus.stats.inFlight > 0; step++) {
          clock.advanceBy(16);
        }
        sweepHeldPool();
      },

      checkInvariants(tick): void {
        assertEq(orderingViolations.length, 0, `Ordering violations at tick ${tick}: ${orderingViolations.join("; ")}`);
        if (bus.stats.inFlight > 0) return;

        // Every live JS view MUST exist on UI thread and match the stateless visual oracle!
        for (const v of jsViews) {
          const ui = uiViews.get(v.tag);
          assertInvariant(ui !== undefined, `Live JS view tag=${v.tag} missing from UI MountingManager`, { tick });

          const expectedBg = v.disabled
            ? ARGB["#f8fafc"]!
            : v.kind === "pressable" && v.pressed
              ? ARGB[v.activeBg]!
              : ARGB[v.bg]!;
          const expectedOpacity = v.disabled ? 0.4 : v.kind === "pressable" && v.pressed ? v.activeOpacity : v.opacity;
          const expectedPadding = !v.disabled && v.kind === "pressable" && v.pressed ? v.activePadding : v.padding;
          const expectedBorder = !v.disabled && v.kind === "input" && v.focused ? ARGB[v.focusBorder]! : ARGB["#111827"]!;

          assertEq(ui.drawn.bg, expectedBg, `Drawn bg diverged for tag=${v.tag}`, { tick, kind: v.kind, disabled: v.disabled, pressed: v.pressed });
          assertInvariant(Math.abs(ui.drawn.opacity - expectedOpacity) < 1e-4, `Drawn opacity diverged for tag=${v.tag}`, {
            tick,
            actual: ui.drawn.opacity,
            expected: expectedOpacity,
          });
          assertEq(ui.drawn.padding, expectedPadding, `Drawn padding diverged for tag=${v.tag}`, { tick });
          assertEq(ui.drawn.borderColor, expectedBorder, `Drawn borderColor diverged for tag=${v.tag}`, { tick });
          if (v.disabled) {
            assertEq(ui.pressed, false, `Disabled UI view tag=${v.tag} kept pressed=true`, { tick });
          }
        }
        assertEq(uiViews.size, jsViews.length, "UI view map leaked deleted views", { tick });
      },

      snapshot() {
        return {
          now: clock.now(),
          bus: bus.stats,
          views: jsViews.map((v) => ({
            tag: v.tag,
            ui: uiViews.get(v.tag)?.drawn ?? null,
            pressCount: v.pressCount,
            longPressCount: v.longPressCount,
          })),
          heldPoolSize: heldPool.size,
        };
      },

      dispose() {
        for (const v of jsViews) v.pressability?.reset();
        guard.restore();
      },
    };
  },
};

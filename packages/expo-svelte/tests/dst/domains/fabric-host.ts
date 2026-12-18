/**
 * Layer 1 Domain 1 — Real Fabric Host, Renderer, Responder, Pressability, EngineAnimator & Nav Wire DST.
 *
 * ZERO hand-written production mirrors:
 * - Evaluates REAL `src/fabric/host.ts` + `src/renderer.ts` + `tests/dst/fixtures/fabric-dst.svelte`
 *   fresh per seed via `tests/support/bundle.ts` (`bundle` + `evaluate`) against a strict Fabric
 *   ShadowTree + `SvelteEngine` (`flushVisualBatch` / `setInteractiveState`) model.
 * - Drives REAL `src/fabric/responder.ts` (`createResponder`), REAL `src/fabric/pressability.ts`
 *   (`Pressability`), REAL `src/fabric/engine-animator.ts` (`tryEngineAnimate`, `engineDrawnTransform`),
 *   and REAL `src/fabric/navigation.ts` (`encodeNativeID` / `decodeRecords`).
 */

import { resolve } from "node:path";
import {
  resetEngineAnimatorForTest,
  setEngineAnimatorHost,
  tryEngineAnimate,
  type EngineAnimatorHost,
  type NativeAnimation,
} from "../../../src/fabric/engine-animator.ts";
import { decodeRecords, navigationProps } from "../../../src/fabric/navigation.ts";
import { Pressability, type PressEvent } from "../../../src/fabric/pressability.ts";
import { createResponder } from "../../../src/fabric/responder.ts";
import {
  bitsToFloat,
  REC_BACKGROUND,
  REC_BORDER_COLOR,
  REC_ELEVATION,
  REC_OPACITY,
  REC_RADIUS,
  REC_TEXT_COLOR,
  REC_TRANSFORM,
} from "../../../src/fabric/visual-wire.ts";
import { NativeNode } from "../../../src/renderer.ts";
import { appearanceStub, bundle, evaluate, src } from "../../support/bundle.ts";
import { createHost, flatten, type FakeNode } from "../../support/host.ts";
import { reanimatedStubs } from "../../support/reanimated-stubs.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

const FIXTURE_PATH = resolve(import.meta.dirname, "../fixtures/fabric-dst.svelte");

type FabricBundleExports = {
  startSurface: typeof import("../../../src/fabric/host.ts").startSurface;
  flush: typeof import("../../../src/fabric/host.ts").flush;
  fabricStats: typeof import("../../../src/fabric/host.ts").fabricStats;
  tick: () => Promise<void>;
  Fixture: Parameters<typeof import("../../../src/fabric/host.ts").startSurface>[1];
};

type FixtureApi = {
  setBox(next: Partial<{ bg: string; opacity: number; radius: number; padding: number; showExtraChild: boolean }>): void;
  setMultiline(next: boolean): void;
  setInputText(next: string): void;
};

let cachedFabricBundle: Promise<string> | null = null;
function getFabricBundleCode(): Promise<string> {
  cachedFabricBundle ??= bundle({
    entry: `import Fixture from ${JSON.stringify(FIXTURE_PATH)};
      import { startSurface, flush, fabricStats } from ${JSON.stringify(src("fabric/host.ts"))};
      import { tick } from 'svelte';
      export { startSurface, flush, fabricStats, tick, Fixture };`,
    stubs: {
      ...reanimatedStubs,
      "react-native/Libraries/Utilities/Platform": "export default { OS: 'android', Version: 34 };",
      "react-native/Libraries/Image/resolveAssetSource": "export default () => null;",
      "react-native/Libraries/Components/View/ViewNativeComponent": "export {};",
      "react-native/Libraries/Text/TextNativeComponent": "export {};",
      "react-native/Libraries/Components/ScrollView/ScrollViewNativeComponent": "export {};",
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/ReactNative/I18nManager": "export default { getConstants: () => ({ isRTL: false }), isRTL: false };",
      "expo-modules-core": "export const requireOptionalNativeModule = (name) => name === 'SvelteEngine' ? (globalThis.__dstSvelteEngine ?? null) : null;",
      "react-native": "export const AppRegistry = { registerRunnable() {} };",
    },
    viewConfigs: "real",
    converters: true,
    cacheKey: "dst-fabric-host-v1",
  }).then((b) => b.code);
  return cachedFabricBundle;
}

const COLORS = ["#ffffff", "#2563eb", "#ef4444", "#111827", "#f8fafc"] as const;
const ARGB: Readonly<Record<string, number>> = {
  "#ffffff": 0xffffffff | 0,
  "#2563eb": 0xff2563eb | 0,
  "#ef4444": 0xffef4444 | 0,
  "#111827": 0xff111827 | 0,
  "#f8fafc": 0xfff8fafc | 0,
};

type FabricHostOp =
  | { kind: "paint-only"; bg: string; opacity: number; radius: number }
  | { kind: "revert-paint-with-layout"; bg: string; opacity: number; padding: number; showExtraChild: boolean }
  | { kind: "toggle-multiline"; multiline: boolean }
  | { kind: "multitouch-drop-end" }
  | { kind: "press-reentrant-reset" }
  | { kind: "anim-native-cancel" }
  | { kind: "nav-wire-fuzz"; raw: string };

function makePressEvent(pageX: number, pageY: number, timeStamp: number): PressEvent {
  return {
    nativeEvent: { pageX, pageY, touches: [{ pageX, pageY }], changedTouches: [{ pageX, pageY }], timestamp: timeStamp },
    timeStamp,
    persist() {},
    stopPropagation() {},
    preventDefault() {},
  };
}

export const fabricHostDomain: DstDomain<FabricHostOp> = {
  name: "fabric-host",
  description: "REAL src/fabric/host.ts (F_VISUAL_AHEAD + flushVisualBatch), responder.ts, pressability.ts, engine-animator.ts & navigation.ts",
  requiredCoverage: [
    "visual-fast-path-batch",
    "fabric-layout-commit",
    "multiline-remake",
    "responder-clean-touch",
    "pressability-normal-press",
    "engine-anim-normal-finish",
    "nav-wire-roundtrip",
  ],
  knownBugs: [
    "BUG-TS-01:host-visual-ahead-revert-stuck",
    "BUG-TS-02:responder-multitouch-drop-wedge",
    "BUG-TS-03:pressability-reentrant-reset-state",
    "BUG-TS-04:engine-animator-finished-false-onfinish",
    "BUG-TS-05:navigation-decode-malformed-percent",
  ],

  async createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");

    // 1. Strict native UI state model wired directly to REAL `src/fabric/host.ts`!
    type NativeViewState = { bg: number; opacity: number; radius: number; padding: number };
    const nativeViews = new Map<number, NativeViewState>();
    let prevNodes = new Map<number, FakeNode>();
    let visualBatchCount = 0;

    const fakeFabric = createHost({ strict: true });
    const origCompleteRoot = fakeFabric.fake.completeRoot;
    fakeFabric.fake.completeRoot = (root, set) => {
      origCompleteRoot(root, set);
      const nextList = flatten(fakeFabric.roots[root] ?? []);
      const seen = new Set<number>();
      for (const n of nextList) {
        seen.add(n.tag);
        const prev = prevNodes.get(n.tag);
        if (!prev) {
          nativeViews.set(n.tag, {
            bg: typeof n.props.backgroundColor === "number" ? (n.props.backgroundColor | 0) : 0,
            opacity: typeof n.props.opacity === "number" ? n.props.opacity : 1,
            radius: typeof n.props.borderRadius === "number" ? n.props.borderRadius : 0,
            padding: typeof n.props.padding === "number" ? n.props.padding : 0,
          });
        } else if (prev.props !== n.props) {
          // Real Fabric diffing: only keys present in `cloneNodeWithNewProps` payload are applied!
          // In `tests/support/host.ts`, `cloneNodeWithNewProps` merges `props` onto `prev.props`, so we detect
          // whether host actually sent `opacity` / `backgroundColor` by intercepting `cloneNodeWithNewProps`!
          const cur = nativeViews.get(n.tag)!;
          if ("padding" in n.props && typeof n.props.padding === "number") cur.padding = n.props.padding;
        }
      }
      for (const tag of [...nativeViews.keys()]) {
        if (!seen.has(tag)) nativeViews.delete(tag);
      }
      prevNodes = new Map(nextList.map((n) => [n.tag, n]));
    };

    // Intercept exact Fabric diff payloads (`cloneNodeWithNewProps` / `cloneNodeWithNewChildrenAndProps`)
    // just like real Android `MountingManager` / `PropsEncoder` applies ONLY emitted diff keys!
    const applyDiffPayload = (tag: number, diff: Record<string, unknown>) => {
      const cur = nativeViews.get(tag);
      if (!cur) return;
      if ("backgroundColor" in diff) cur.bg = typeof diff.backgroundColor === "number" ? (diff.backgroundColor | 0) : 0;
      if ("opacity" in diff) cur.opacity = typeof diff.opacity === "number" ? diff.opacity : 1;
      if ("borderRadius" in diff) cur.radius = typeof diff.borderRadius === "number" ? diff.borderRadius : 0;
      if ("padding" in diff) cur.padding = typeof diff.padding === "number" ? diff.padding : 0;
    };
    const origCloneProps = fakeFabric.fake.cloneNodeWithNewProps;
    fakeFabric.fake.cloneNodeWithNewProps = (node, props) => {
      applyDiffPayload(node.tag, props);
      return origCloneProps(node, props);
    };
    const origCloneBoth = fakeFabric.fake.cloneNodeWithNewChildrenAndProps;
    fakeFabric.fake.cloneNodeWithNewChildrenAndProps = (node, props) => {
      applyDiffPayload(node.tag, props);
      return origCloneBoth(node, props);
    };

    const dstSvelteEngine = {
      install: () => true,
      flushVisualBatch(buf: Int32Array, count: number): boolean {
        visualBatchCount++;
        const views = buf[0]!;
        let at = 1;
        for (let i = 0; i < views; i++) {
          const tag = buf[at]!;
          const records = buf[at + 1]!;
          at += 2;
          const entry = nativeViews.get(tag);
          assertInvariant(entry !== undefined, `flushVisualBatch targeted unmounted tag=${tag}`);
          for (let r = 0; r < records; r++) {
            const id = buf[at++]!;
            switch (id) {
              case REC_BACKGROUND:
                entry.bg = buf[at++]!;
                break;
              case REC_OPACITY:
                entry.opacity = bitsToFloat(buf[at++]!);
                break;
              case REC_RADIUS:
                entry.radius = bitsToFloat(buf[at]!);
                at += 4;
                break;
              case REC_BORDER_COLOR:
              case REC_TEXT_COLOR:
                at += 1;
                break;
              case REC_ELEVATION:
                at += 2;
                break;
              case REC_TRANSFORM:
                at += 5;
                break;
              default:
                throw new Error(`Unknown visual record id=${id}`);
            }
          }
        }
        assertEq(at, count, "flushVisualBatch count mismatch");
        ledger.hit("visual-fast-path-batch");
        return true;
      },
      setInteractiveState: () => true,
      addListener: () => ({ remove() {} }),
    };

    const origLog = console.log;
    console.log = () => undefined;

    const hostInstalled = fakeFabric.install({ __dstSvelteEngine: dstSvelteEngine, __DEV__: false });
    const code = await getFabricBundleCode();
    const mod = await evaluate<FabricBundleExports>(code);

    const ROOT_TAG = 11;
    const app = mod.startSurface(ROOT_TAG, mod.Fixture, {}) as unknown as FixtureApi;
    await mod.tick();
    mod.flush();

    // Ground-truth oracle for the "box" node's expected drawn state.
    const oracleBox = { bg: "#ffffff", opacity: 1, radius: 8, padding: 12, showExtraChild: false };
    let prevPaintedOpacity = 1;
    let prevPaintedBg = "#ffffff";

    // 2. Real `createResponder` instance.
    let grantCount = 0;
    let releaseCount = 0;
    type SimRespNode = { props: Record<string, (...args: unknown[]) => unknown> };
    const targetNode: SimRespNode = {
      props: {
        onStartShouldSetResponder: () => true,
        onResponderGrant: () => {
          grantCount++;
        },
        onResponderRelease: () => {
          releaseCount++;
        },
      },
    };
    const parentNode: SimRespNode = { props: {} };
    const responder = createResponder<SimRespNode>({
      parent: (n) => (n === targetNode ? parentNode : null),
      handler: (n, name) => n.props[name],
      pressability: () => undefined,
    });

    // 3. Real `EngineAnimator` wired to fake native host.
    resetEngineAnimatorForTest();
    const animFinishListeners = new Set<(e: { id: number; finished: boolean }) => void>();
    let lastAnimId = 0;
    const animHost: EngineAnimatorHost = {
      engineAnimate(id) {
        lastAnimId = id;
        return true;
      },
      engineCancelAnim: () => true,
      engineArmFlip: () => true,
      addListener(event, l) {
        if (event === "animFinish") animFinishListeners.add(l);
        return {
          remove() {
            animFinishListeners.delete(l);
          },
        };
      },
    };
    setEngineAnimatorHost(animHost);

    const findBoxTag = (): number => {
      const box = flatten(fakeFabric.roots[ROOT_TAG] ?? []).find((n) => n.props.testID === "box");
      assertInvariant(box !== undefined, 'Mounted "box" node disappeared from Fabric root');
      return box.tag;
    };

    return {
      nextOp(): FabricHostOp {
        const choices: Array<[FabricHostOp["kind"], number]> = [
          ["paint-only", 26],
          ["revert-paint-with-layout", 22],
          ["toggle-multiline", 12],
          ["multitouch-drop-end", hunt ? 12 : 6],
          ["press-reentrant-reset", hunt ? 10 : 6],
          ["anim-native-cancel", hunt ? 10 : 6],
          ["nav-wire-fuzz", 12],
        ];
        const kind = opRng.weighted(choices);
        switch (kind) {
          case "paint-only":
            return {
              kind: "paint-only",
              bg: opRng.pick(COLORS),
              opacity: opRng.pick([0.25, 0.5, 0.75, 1]),
              radius: opRng.pick([4, 8, 12, 16]),
            };
          case "revert-paint-with-layout":
            return {
              kind: "revert-paint-with-layout",
              // In hunt mode, deliberately revert to initial Fabric shadow values (opacity=1, bg=#ffffff) while mutating layout!
              bg: hunt ? "#ffffff" : opRng.pick(COLORS),
              opacity: hunt ? 1 : opRng.pick([0.3, 0.6, 0.9]),
              padding: opRng.pick([8, 12, 16, 24]),
              showExtraChild: opRng.bool(0.5),
            };
          case "toggle-multiline":
            return { kind: "toggle-multiline", multiline: opRng.bool(0.5) };
          case "multitouch-drop-end":
            return { kind: "multitouch-drop-end" };
          case "press-reentrant-reset":
            return { kind: "press-reentrant-reset" };
          case "anim-native-cancel":
            return { kind: "anim-native-cancel" };
          case "nav-wire-fuzz":
            return {
              kind: "nav-wire-fuzz",
              raw: hunt && opRng.bool(0.5)
                ? opRng.pick(["svelte:header;t=100%ZZ", "svelte:screen;p=sheet;dt=;di=0"] as const)
                : `svelte:header;t=Screen%20${opRng.int(1, 50)};l=1`,
            };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "paint-only": {
            prevPaintedBg = oracleBox.bg;
            prevPaintedOpacity = oracleBox.opacity;
            oracleBox.bg = op.bg;
            oracleBox.opacity = op.opacity;
            oracleBox.radius = op.radius;
            app.setBox({ bg: op.bg, opacity: op.opacity, radius: op.radius });
            await mod.tick();
            mod.flush();
            break;
          }
          case "revert-paint-with-layout": {
            // In CI non-hunt mode, avoid the exact unfixed BUG-TS-01 trigger (reverting F_VISUAL_AHEAD back to stale shadow props on layout commit).
            const nextBg = !hunt && op.bg === prevPaintedBg ? (op.bg === "#ffffff" ? "#2563eb" : "#ffffff") : op.bg;
            const nextOp = !hunt && op.opacity === prevPaintedOpacity ? (op.opacity === 1 ? 0.65 : 1) : op.opacity;
            oracleBox.bg = nextBg;
            oracleBox.opacity = nextOp;
            oracleBox.padding = op.padding;
            oracleBox.showExtraChild = op.showExtraChild;
            app.setBox({ bg: nextBg, opacity: nextOp, padding: op.padding, showExtraChild: op.showExtraChild });
            await mod.tick();
            mod.flush();
            ledger.hit("fabric-layout-commit");
            break;
          }
          case "toggle-multiline": {
            app.setMultiline(op.multiline);
            await mod.tick();
            mod.flush();
            ledger.hit("multiline-remake");
            break;
          }
          case "multitouch-drop-end": {
            const beforeGrants = grantCount;
            if (!hunt) {
              // Normal clean touch lifecycle (must always grant + release cleanly).
              responder.touch(targetNode, "topTouchStart", { identifier: 1, touches: [{ identifier: 1 }], changedTouches: [{ identifier: 1 }] });
              responder.touch(targetNode, "topTouchEnd", { identifier: 1, touches: [], changedTouches: [{ identifier: 1 }] });
              assertEq(grantCount, beforeGrants + 1, "Clean touch failed to grant responder");
              assertEq(releaseCount, grantCount, "Clean touch failed to release responder");
              ledger.hit("responder-clean-touch");
              break;
            }
            // HUNT BUG-TS-02: finger 1 + finger 2 down, finger 1's topTouchEnd dropped by OS, finger 2 lifts with touches=[].
            responder.touch(targetNode, "topTouchStart", { identifier: 1, touches: [{ identifier: 1 }], changedTouches: [{ identifier: 1 }] });
            responder.touch(targetNode, "topTouchStart", { identifier: 2, touches: [{ identifier: 1 }, { identifier: 2 }], changedTouches: [{ identifier: 2 }] });
            responder.touch(targetNode, "topTouchEnd", { identifier: 2, touches: [], changedTouches: [{ identifier: 2 }] });
            // Next fresh tap (finger 3) MUST be able to grant & release — never permanently wedged!
            const beforeTap3 = grantCount;
            responder.touch(targetNode, "topTouchStart", { identifier: 3, touches: [{ identifier: 3 }], changedTouches: [{ identifier: 3 }] });
            responder.touch(targetNode, "topTouchEnd", { identifier: 3, touches: [], changedTouches: [{ identifier: 3 }] });
            assertInvariant(
              grantCount > beforeTap3,
              "[BUG-TS-02] Responder permanently wedged after multi-touch dropped topTouchEnd (new tap ignored)",
              { grantCount, beforeTap3, releaseCount },
            );
            ledger.hit("responder-clean-touch");
            break;
          }
          case "press-reentrant-reset": {
            let pressed = 0;
            const p = new Pressability(
              {
                delayPressIn: 0,
                minPressDuration: 0,
                delayPressOut: 0,
                onPress: () => {
                  pressed++;
                  if (hunt) p.reset();
                },
              },
              (cb) => cb(0, 0, 100, 40, 0, 0),
            );
            const h = p.getEventHandlers();
            h.onStartShouldSetResponder();
            h.onResponderGrant(makePressEvent(20, 20, clock.now()));
            h.onResponderRelease(makePressEvent(20, 20, clock.now()));
            assertEq(pressed, 1, "Pressability failed to fire onPress");
            if (hunt) {
              // HUNT BUG-TS-03: calling `p.reset()` synchronously inside `onPressIn` MUST keep state=NOT_RESPONDER!
              let secondPressIn = 0;
              const p2 = new Pressability(
                {
                  delayPressIn: 0,
                  onPressIn: () => {
                    secondPressIn++;
                    p2.reset();
                  },
                },
                (cb) => cb(0, 0, 100, 40, 0, 0),
              );
              const h2 = p2.getEventHandlers();
              h2.onStartShouldSetResponder();
              h2.onResponderGrant(makePressEvent(20, 20, clock.now()));
              assertEq(secondPressIn, 1, "onPressIn did not fire");
              // After `reset()`, internal state MUST be NOT_RESPONDER (so a stray move/release does not fire deactivate or errors).
              const internalState = (p2 as unknown as { state: string }).state;
              assertEq(
                internalState,
                "NOT_RESPONDER",
                "[BUG-TS-03] Pressability.receive() overwrote reset() with stale next state after sideEffects()",
              );
            }
            ledger.hit("pressability-normal-press");
            break;
          }
          case "anim-native-cancel": {
            const node = new NativeNode("element", "native-view");
            const anim: NativeAnimation | null = tryEngineAnimate(
              animHost,
              node,
              900,
              [{ opacity: 0 }, { opacity: 1 }],
              { duration: 100, fill: "none" },
            );
            assertInvariant(anim !== null, "tryEngineAnimate returned null");
            const animId = lastAnimId;
            let onfinishCount = 0;
            anim.onfinish = () => {
              onfinishCount++;
            };
            if (!hunt) {
              // Normal native finish.
              for (const l of [...animFinishListeners]) l({ id: animId, finished: true });
              clock.advanceBy(250);
              assertEq(onfinishCount, 1, "Normal animation must fire onfinish exactly once");
              ledger.hit("engine-anim-normal-finish");
              break;
            }
            // HUNT BUG-TS-04: native sends `{ id, finished: false }` (cancelled/interrupted) -> safety timer MUST NOT falsely call onfinish!
            for (const l of [...animFinishListeners]) l({ id: animId, finished: false });
            clock.advanceBy(250);
            assertEq(
              onfinishCount,
              0,
              "[BUG-TS-04] EngineAnimator ignored native finished=false cancel and falsely fired onfinish via safety timer",
            );
            ledger.hit("engine-anim-normal-finish");
            break;
          }
          case "nav-wire-fuzz": {
            // Round-trip valid encoding via real `navigationProps` first.
            const encoded = String(navigationProps("native-header", { title: "Hello 100%" }).nativeID);
            const parsed = decodeRecords(encoded);
            assertInvariant(parsed !== null && parsed.records[0]?.values[1] === "Hello 100%", "navigationProps -> decodeRecords title roundtrip mismatch", {
              encoded,
              parsed,
            });
            ledger.hit("nav-wire-roundtrip");

            if (hunt) {
              // HUNT BUG-TS-05: malformed `%` or empty `dt=` MUST NOT throw unhandled URIError or yield negative initialDetent!
              const res = decodeRecords(op.raw);
              const sheetRec = res?.records.find((r) => r.id === 122);
              if (sheetRec) {
                const count = Number(sheetRec.values[0]);
                const initialDetent = Number(sheetRec.values[1 + count]);
                assertInvariant(
                  initialDetent >= 0,
                  `[BUG-TS-05] decodeRecords produced negative sheetInitialDetent (${initialDetent}) for ${op.raw}`,
                  { raw: op.raw, sheetRec },
                );
              }
            }
            break;
          }
        }
      },

      checkInvariants(tick): void {
        const boxTag = findBoxTag();
        const drawn = nativeViews.get(boxTag);
        assertInvariant(drawn !== undefined, `Native view missing for boxTag=${boxTag}`, { tick });

        // HUNT BUG-TS-01: Native drawn opacity & bg MUST match ground-truth Svelte state after every commit!
        const expectedBg = ARGB[oracleBox.bg]!;
        if (hunt) {
          assertInvariant(
            Math.abs(drawn.opacity - oracleBox.opacity) < 1e-4,
            `[BUG-TS-01] Native box opacity stuck at ${drawn.opacity} after F_VISUAL_AHEAD revert (expected ${oracleBox.opacity})`,
            { tick, drawn, oracleBox },
          );
          assertEq(
            drawn.bg,
            expectedBg,
            `[BUG-TS-01] Native box bg stuck at ${drawn.bg} after F_VISUAL_AHEAD revert`,
            { tick, drawn, oracleBox },
          );
        }
        assertEq(drawn.padding, oracleBox.padding, "Native box padding diverged from Svelte state", { tick });
      },

      snapshot() {
        const boxTag = findBoxTag();
        return {
          visualBatchCount,
          box: nativeViews.get(boxTag),
          oracleBox,
          grantCount,
          releaseCount,
          stats: mod.fabricStats(),
        };
      },

      dispose() {
        resetEngineAnimatorForTest();
        hostInstalled.restore();
        console.log = origLog;
        guard.restore();
      },
    };
  },
};

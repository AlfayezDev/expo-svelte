import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseKeyframes } from "../../src/runtime/keyframes.ts";
import { packEngineSpec } from "../../src/runtime/engine-animator.ts";
import { baseStubs, bundle, evaluate, src } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createHost } from "../support/host.ts";

let globals: GlobalSnapshot;
beforeAll(() => {
  globals = snapshotGlobals();
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
afterAll(() => { globals.restore(); });

describe("EngineAnimator spec packing", () => {
  test("packEngineSpec packs paint-only opacity/transform/color/radius tracks and rejects layout/3D/%", () => {
    const paint = parseKeyframes([
      { opacity: "0", transform: "translate(12px, -8px) scale(0.9) rotate(15deg)", backgroundColor: "#ff0000", borderRadius: "4px", borderColor: "#00ff00" },
      { opacity: "1", transform: "translate(0px, 0px) scale(1) rotate(0deg)", backgroundColor: "#0000ff", borderRadius: "12px", borderColor: "#ffffff" },
    ], { duration: 200, fill: "forwards" }, () => {});
    const packed = packEngineSpec(paint);
    expect(packed).not.toBeNull();
    expect(packed!.frames).toBe(2);
    expect(packed!.opacities).toEqual([0, 1]);
    expect(packed!.radii).toEqual([4, 12]);
    expect(packed!.transforms).toEqual([12, -8, 0.9, 0.9, 15, 0, 0, 1, 1, 0]);
    expect(packed!.bgs).toEqual([0xffff0000 | 0, 0xff0000ff | 0]);
    expect(packed!.borderColors).toEqual([0xff00ff00 | 0, 0xffffffff | 0]);

    // Layout-animating slide (height) must fall back (returns null)
    const layoutSpec = parseKeyframes([{ height: "0px" }, { height: "120px" }], { duration: 200 }, () => {});
    expect(packEngineSpec(layoutSpec)).toBeNull();

    // Percentage translate must fall back (returns null)
    const pctSpec = parseKeyframes([{ transform: "translateX(50%)" }, { transform: "translateX(0%)" }], { duration: 200 }, () => {});
    expect(packEngineSpec(pctSpec)).toBeNull();

    // Custom transformOrigin must fall back (returns null)
    const originSpec = parseKeyframes([{ transformOrigin: "0% 0%", transform: "scale(0.5)" }, { transformOrigin: "0% 0%", transform: "scale(1)" }], { duration: 200 }, () => {});
    expect(packEngineSpec(originSpec)).toBeNull();
  });
});

describe("mounted Direct Engine with unified MotionGraphCore (EngineAnimator)", () => {
  async function mountHarness() {
    const animStarts: Array<{ id: number; tag: number; delayMs: number; durationMs: number; fill: number; trackMask: number; transforms: number[] | null; opacities: number[] | null }> = [];
    const animCancels: Array<{ id: number; tag: number }> = [];
    const flipArms: Array<{ tag: number; durationMs: number; easing: number }> = [];
    const scrollLinks: Array<{ scrollTag: number; valueId: number; axis: number }> = [];
    const propBinds: Array<{ bid: number; targetTag: number; propCode: number; valueId: number; isColor: boolean }> = [];
    const propUnbinds: number[] = [];
    const derivedOps: Array<{ id: number; op: number; aId: number; p0: number; p1: number }> = [];
    const releasedNodes: number[] = [];
    let heldCount = 0;
    let releaseCount = 0;

    const fakeEngine = {
      install: () => true,
      holdMounts: () => { heldCount++; },
      releaseMounts: () => { releaseCount++; },
      addListener: (event: string, fn: (payload: unknown) => void) => host.engineModule.addListener(event, fn),
    };

    const host = createHost();
    host.jsi.motionBatch = (ints: Int32Array, floats: Float32Array) => {
      let ii = 0;
      let fi = 0;
      while (ii < ints.length) {
        const cmd = ints[ii++]!;
        switch (cmd) {
          case 1: // CREATE_VALUE
            ii += 1; fi += 1; break;
          case 2: // SET_VALUE
            ii += 1; fi += 1; break;
          case 3: // TIMING
            ii += 4; fi += 6; break;
          case 4: // SPRING
            ii += 3; fi += 7; break;
          case 5: // CANCEL
            ii += 1; break;
          case 6: // RELEASE_NODE
            releasedNodes.push(ints[ii++]!); break;
          case 7: { // DERIVE
            const id = ints[ii++]!;
            const op = ints[ii++]!;
            const aId = ints[ii++]!;
            ii++; // bId
            const sc = ints[ii++]!;
            ii++; // extrap
            const p0 = floats[fi++]!;
            const p1 = floats[fi++]!;
            fi += sc * 2;
            derivedOps.push({ id, op, aId, p0, p1 });
            break;
          }
          case 8: { // BIND_PROP
            const bid = ints[ii++]!;
            const targetTag = ints[ii++]!;
            const propCode = ints[ii++]!;
            const valueId = ints[ii++]!;
            const sc = ints[ii++]!;
            ii++; // extrap
            const isColor = propCode === 8 || propCode === 9 || propCode === 19;
            if (sc > 0) {
              if (isColor) { fi += sc; ii += sc; }
              else { fi += sc * 2; }
            }
            propBinds.push({ bid, targetTag, propCode, valueId, isColor });
            break;
          }
          case 9: // UNBIND_PROP
          case 20: // UNBIND_PROP_RESTORE
            propUnbinds.push(ints[ii++]!); break;
          case 10: // UNBIND_TAG
            ii += 1; break;
          case 11: { // BIND_SCROLL
            const scrollTag = ints[ii++]!;
            const valueId = ints[ii++]!;
            const axis = ints[ii++]!;
            ii++; // clamp
            fi += 1;
            scrollLinks.push({ scrollTag, valueId, axis });
            break;
          }
          case 12: // BIND_KEYBOARD
          case 19: // UNBIND_KEYBOARD
            ii += 2; break;
          case 13: // SEQUENCE_STEP
            ii += 5; fi += 7; break;
          case 14: // DECAY
            ii += 2; fi += 4; break;
          case 15: // SET_NODE_OWNER
            ii += 2; break;
          case 16: { // KEYFRAME_TRACK
            const id = ints[ii++]!;
            const tag = ints[ii++]!;
            const fill = ints[ii++]!;
            ii++; // easing
            const trackMask = ints[ii++]!;
            const frames = ints[ii++]!;
            const delayMs = ints[ii++]!;
            if ((trackMask & (1 << 2)) !== 0) ii += frames;
            if ((trackMask & (1 << 4)) !== 0) ii += frames;
            const durationMs = floats[fi++]!;
            let opacities: number[] | null = null;
            let transforms: number[] | null = null;
            if ((trackMask & (1 << 0)) !== 0) {
              opacities = Array.from(floats.subarray(fi, fi + frames));
              fi += frames;
            }
            if ((trackMask & (1 << 1)) !== 0) {
              transforms = Array.from(floats.subarray(fi, fi + frames * 5));
              fi += frames * 5;
            }
            if ((trackMask & (1 << 3)) !== 0) fi += frames;
            animStarts.push({ id, tag, delayMs, durationMs, fill, trackMask, transforms, opacities });
            break;
          }
          case 17: { // CANCEL_TRACK
            const id = ints[ii++]!;
            const tag = ints[ii++]!;
            animCancels.push({ id, tag });
            break;
          }
          case 18: { // ARM_FLIP
            const tag = ints[ii++]!;
            const easing = ints[ii++]!;
            const durationMs = floats[fi++]!;
            flipArms.push({ tag, durationMs, easing });
            break;
          }
          default:
            return true;
        }
      }
      return true;
    };
    const layoutBoxes = {
      set(tag: number, [x, y, width, height]: [number, number, number, number]) {
        host.rects.set(tag, { x, y, width, height });
      },
    };

    const appSource = `
      <script lang="ts">
        import { armNativeFlip } from ${JSON.stringify(src("runtime/engine-animator.ts"))};
        import type { HostHandle } from ${JSON.stringify(src("runtime/host.ts"))};
        let scrollRef: HostHandle | null = $state(null);
        let boxRef: HostHandle | null = $state(null);
        export function refs() { return { scrollRef, boxRef }; }
        export { armNativeFlip };
      </script>
      <native-scroll ref={(h) => { scrollRef = h; }}>
        <native-view ref={(h) => { boxRef = h; }} style={{ width: 100, height: 40 }} />
      </native-scroll>
    `;

    const built = await bundle({
      entry: `
        import App from "./App.svelte";
        import { startSurface, stopSurface, fabricStats } from ${JSON.stringify(src("runtime/host.ts"))};
        export { App, startSurface, stopSurface, fabricStats };
      `,
      stubs: {
        ...baseStubs("android"),
        "expo-modules-core": `
          export const EventEmitter = class {};
          export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? globalThis.__fakeEngine : null;
        `,
      },
      plugins: [{
        name: "virtual-app",
        setup(build) {
          build.onResolve({ filter: /^\.\/App\.svelte$/ }, () => ({ path: "/virtual/App.svelte", namespace: "virtual-app" }));
          build.onLoad({ filter: /.*/, namespace: "virtual-app" }, async () => {
            const { compile } = await import("svelte/compiler");
            const { componentOptions } = await import("../../src/compile-options.ts");
            const compiled = compile(appSource, { ...componentOptions("/virtual/App.svelte"), filename: "/virtual/App.svelte" });
            return { contents: compiled.js.code, loader: "js", resolveDir: src("") };
          });
        },
      }],
      cacheKey: "engine-animator-dst",
    });

    const installed = host.install({ __fakeEngine: fakeEngine });
    const mod = await evaluate<{
      App: unknown;
      startSurface: (rootTag: number, App: unknown, props: Record<string, unknown>) => Record<string, unknown>;
      stopSurface: (rootTag: number) => void;
      fabricStats: () => { directEngine: boolean; engineInstalled: boolean };
    }>(built.code);

    const instance = mod.startSurface(11, mod.App, {}) as {
      refs: () => {
        scrollRef: { tag: number; _nativeTag?: number; node: unknown; getBoundingClientRect: () => DOMRectReadOnly } | null;
        boxRef: { tag: number; _nativeTag?: number; node: unknown; getBoundingClientRect: () => DOMRectReadOnly } | null;
      };
      armNativeFlip: typeof import("../../src/runtime/engine-animator.ts").armNativeFlip;
    };

    const getBoxNode = () => {
      const boxRef = instance.refs().boxRef;
      if (!boxRef) throw new Error("box ref not found");
      return boxRef.node as {
        animate: (kf: unknown[], opts?: unknown) => { cancel(): void; onfinish: (() => void) | null; playState: string; currentTime: number | null };
        getAnimations: () => unknown[];
        getBoundingClientRect: () => { x: number; y: number; width: number; height: number };
      };
    };

    return {
      mod,
      host,
      installed,
      instance,
      fakeEngine,
      layoutBoxes,
      animStarts,
      animCancels,
      flipArms,
      scrollLinks,
      propBinds,
      propUnbinds,
      derivedOps,
      releasedNodes,
      getBoxNode,
      counts: () => ({ heldCount, releaseCount }),
    };
  }

  test("paint-only transitions and FLIP run natively without loading Reanimated or extra Fabric commits", async () => {
    const h = await mountHarness();
    try {
      const { boxRef } = h.instance.refs();
      expect(boxRef).not.toBeNull();
      const boxNode = h.getBoxNode();

      const commitsBefore = h.host.calls.filter((c) => c === "completeRoot").length;
      const clonesBefore = h.host.calls.filter((c) => c.startsWith("cloneProps")).length;

      h.layoutBoxes.set(boxRef!.tag, [10, 20, 100, 40]);
      const r0 = boxNode.getBoundingClientRect();
      expect(r0.x).toBe(10);
      expect(r0.y).toBe(20);
      expect(h.mod.fabricStats().directEngine).toBe(true);

      let finished = false;
      const anim = boxNode.animate(
        [
          { opacity: "0", transform: "translate(0px, -80px) scale(0.9)" },
          { opacity: "1", transform: "translate(0px, 0px) scale(1)" },
        ],
        { duration: 240, fill: "forwards" },
      );
      anim.onfinish = () => { finished = true; };

      expect(h.mod.fabricStats().directEngine).toBe(true);
      expect(h.animStarts.length).toBe(1);
      expect(h.animStarts[0]!.tag).toBe(boxRef!.tag);
      expect(h.animStarts[0]!.opacities).toEqual([0, 1]);
      expect(h.animStarts[0]!.transforms).toEqual([0, -80, Math.fround(0.9), Math.fround(0.9), 0, 0, 0, 1, 1, 0]);
      expect(boxNode.getAnimations().length).toBe(1);

      await new Promise((r) => setTimeout(r, 5));
      expect(h.host.calls.filter((c) => c === "completeRoot").length).toBe(commitsBefore);
      expect(h.host.calls.filter((c) => c.startsWith("cloneProps")).length).toBe(clonesBefore);
      expect(h.counts().releaseCount).toBeGreaterThanOrEqual(1);

      const rMid = boxNode.getBoundingClientRect();
      expect(rMid.y).toBeLessThan(20);

      h.host.emit(h.animStarts[0]!.id, "motionFinish", { id: h.animStarts[0]!.id, seq: 1, finished: true, value: 1 });
      expect(finished).toBe(true);
      expect(anim.playState).toBe("finished");

      anim.cancel();
      expect(h.animCancels).toEqual([{ id: h.animStarts[0]!.id, tag: boxRef!.tag }]);
      expect(boxNode.getAnimations().length).toBe(0);

      expect(h.instance.armNativeFlip(boxRef!, 220, "cubicOut")).toBe(true);
      expect(h.flipArms).toEqual([{ tag: boxRef!.tag, durationMs: 220, easing: 1 }]);

      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });
});

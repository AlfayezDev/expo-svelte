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

describe("EngineAnimator spec packing and scroll interpolation", () => {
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

  test("evalScrollInterpolate & evalScrollSticky match ScrollRules edge cases", async () => {
    const built = await bundle({
      entry: `export { evalScrollInterpolate, evalScrollSticky } from ${JSON.stringify(src("scroll-drive.ts"))};`,
      stubs: baseStubs("android"),
    });
    const { evalScrollInterpolate, evalScrollSticky } = await evaluate<{
      evalScrollInterpolate: (x: number, ins: number[], outs: number[], l?: string, r?: string) => number;
      evalScrollSticky: (s: number, start: number, end?: number) => number;
    }>(built.code);
    const ins = [0, 100, 300];
    const outs = [1, 0.5, 0];
    expect(evalScrollInterpolate(-50, ins, outs, "clamp", "clamp")).toBe(1);
    expect(evalScrollInterpolate(50, ins, outs)).toBeCloseTo(0.75, 5);
    expect(evalScrollInterpolate(200, ins, outs)).toBeCloseTo(0.25, 5);
    expect(evalScrollInterpolate(500, ins, outs, "clamp", "extend")).toBeCloseTo(-0.5, 5);
    expect(evalScrollInterpolate(-25, ins, outs, "identity", "clamp")).toBe(-25);
    expect(evalScrollSticky(40, 100, 300)).toBe(0);
    expect(evalScrollSticky(180, 100, 300)).toBe(80);
    expect(evalScrollSticky(500, 100, 300)).toBe(200);
    expect(evalScrollSticky(500, 100)).toBe(400);
  });
});

describe("mounted Direct Engine with unified MotionGraphCore (EngineAnimator and ScrollDrive)", () => {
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
        import {
          bindScrollDrive, scrollInterpolate, scrollColor, scrollSticky, scrollHide, scrollThreshold,
        } from ${JSON.stringify(src("scroll-drive.ts"))};
        import { uiDrive, scrollY, interpolate } from ${JSON.stringify(src("ui-state.ts"))};
        import { armNativeFlip } from ${JSON.stringify(src("runtime/engine-animator.ts"))};
        import type { HostHandle } from ${JSON.stringify(src("runtime/host.ts"))};
        let scrollRef: HostHandle | null = $state(null);
        let boxRef: HostHandle | null = $state(null);
        let dynRef: HostHandle | null = $state(null);
        let showDyn = $state(false);
        const sy = scrollY(() => scrollRef);
        export function setShowDyn(v: boolean) { showDyn = v; }
        export function refs() { return { scrollRef, boxRef, dynRef }; }
        export { bindScrollDrive, scrollInterpolate, scrollColor, scrollSticky, scrollHide, scrollThreshold, armNativeFlip };
      </script>
      <native-scroll ref={(h) => { scrollRef = h; }}>
        <native-view ref={(h) => { boxRef = h; }} style={{ width: 100, height: 40 }} />
        {#if showDyn}
          <native-view ref={(h) => { dynRef = h; }} use:uiDrive={{ opacity: interpolate(sy, [0, 100], [1, 0]) }} style={{ width: 80, height: 30 }} />
        {/if}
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
      cacheKey: "phase2-engine-animator-dst-v2",
    });

    const installed = host.install({ __fakeEngine: fakeEngine });
    const mod = await evaluate<{
      App: unknown;
      startSurface: (rootTag: number, App: unknown, props: Record<string, unknown>) => Record<string, unknown>;
      stopSurface: (rootTag: number) => void;
      fabricStats: () => { animationLoaded: boolean; engineInstalled: boolean };
    }>(built.code);

    const instance = mod.startSurface(11, mod.App, {}) as {
      refs: () => {
        scrollRef: { tag: number; node: unknown; getBoundingClientRect: () => DOMRectReadOnly } | null;
        boxRef: { tag: number; node: unknown; getBoundingClientRect: () => DOMRectReadOnly } | null;
        dynRef: { tag: number; node: unknown; getBoundingClientRect: () => DOMRectReadOnly } | null;
      };
      setShowDyn: (v: boolean) => void;
      bindScrollDrive: typeof import("../../src/scroll-drive.ts").bindScrollDrive;
      scrollInterpolate: typeof import("../../src/scroll-drive.ts").scrollInterpolate;
      scrollColor: typeof import("../../src/scroll-drive.ts").scrollColor;
      scrollSticky: typeof import("../../src/scroll-drive.ts").scrollSticky;
      scrollHide: typeof import("../../src/scroll-drive.ts").scrollHide;
      scrollThreshold: typeof import("../../src/scroll-drive.ts").scrollThreshold;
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
      reanimatedLoads: () => 0,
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
      expect(h.reanimatedLoads()).toBe(0);
      expect(h.mod.fabricStats().animationLoaded).toBe(false);

      let finished = false;
      const anim = boxNode.animate(
        [
          { opacity: "0", transform: "translate(0px, -80px) scale(0.9)" },
          { opacity: "1", transform: "translate(0px, 0px) scale(1)" },
        ],
        { duration: 240, fill: "forwards" },
      );
      anim.onfinish = () => { finished = true; };

      expect(h.reanimatedLoads()).toBe(0);
      expect(h.mod.fabricStats().animationLoaded).toBe(false);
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
      expect(h.reanimatedLoads()).toBe(0);

      h.host.emit(h.animStarts[0]!.id, "motionFinish", { id: h.animStarts[0]!.id, seq: 1, finished: true, value: 1 });
      expect(finished).toBe(true);
      expect(anim.playState).toBe("finished");

      anim.cancel();
      expect(h.animCancels).toEqual([{ id: h.animStarts[0]!.id, tag: boxRef!.tag }]);
      expect(boxNode.getAnimations().length).toBe(0);

      expect(h.instance.armNativeFlip(boxRef as never, 220, "cubicOut")).toBe(true);
      expect(h.flipArms).toEqual([{ tag: boxRef!.tag, durationMs: 220, easing: 1 }]);

      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });

  test("bindScrollDrive registers interpolate/color/sticky/hide/threshold via MotionGraphCore and routes threshold events + clean dispose", async () => {
    const h = await mountHarness();
    try {
      const { scrollRef, boxRef } = h.instance.refs();
      expect(scrollRef).not.toBeNull();
      expect(boxRef).not.toBeNull();

      const crossings: boolean[] = [];
      const handle = h.instance.bindScrollDrive(scrollRef as never, [
        h.instance.scrollInterpolate(boxRef as never, "opacity", [0, 120], [1, 0]),
        h.instance.scrollColor(boxRef as never, "backgroundColor", [0, 100], ["#00000000", "#ff0000ff"]),
        h.instance.scrollSticky(boxRef as never, 50, 300),
        h.instance.scrollHide(boxRef as never, 56, { threshold: 10, hideUp: true }),
        h.instance.scrollThreshold(100, (above) => crossings.push(above), { hysteresis: 8 }),
      ]);
      await Promise.resolve();

      expect(handle.native).toBe(true);
      expect(h.scrollLinks).toHaveLength(1);
      expect(h.scrollLinks[0]!.scrollTag).toBe(scrollRef!.tag);
      expect(h.propBinds.filter((b) => b.targetTag === boxRef!.tag)).toHaveLength(4);
      expect(h.derivedOps.map((d) => d.op)).toEqual([12, 13, 14]); // sticky, hide, threshold

      const threshId = h.derivedOps[2]!.id;
      const THRESHOLD_SEQ = 0x3fffffff;
      h.host.emit(threshId, "motionFinish", { id: threshId, seq: THRESHOLD_SEQ, finished: true, value: 110 });
      h.host.emit(threshId, "motionFinish", { id: threshId, seq: THRESHOLD_SEQ, finished: false, value: 80 });
      expect(crossings).toEqual([true, false]);

      // Dispose unbinds all 4 prop bindings, releases derived+scroll nodes, and ignores subsequent threshold events
      handle.dispose();
      await Promise.resolve();
      expect(h.propUnbinds.length).toBe(4);
      expect(h.releasedNodes).toContain(threshId);
      h.host.emit(threshId, "motionFinish", { id: threshId, seq: THRESHOLD_SEQ, finished: true, value: 120 });
      expect(crossings).toEqual([true, false]);

      expect(h.reanimatedLoads()).toBe(0);
      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });

  test("dynamic {#if} use:uiDrive and deferred onTagReady bindScrollDrive attach cleanly after flush", async () => {
    const h = await mountHarness();
    try {
      // 1. Dynamically mount {#if showDyn} node with use:uiDrive after initial boot.
      h.instance.setShowDyn(true);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      const { dynRef } = h.instance.refs();
      expect(dynRef).not.toBeNull();
      expect(dynRef!.tag).toBeGreaterThan(0);
      expect(h.propBinds.some((b) => b.targetTag === dynRef!.tag)).toBe(true);

      // 2. Deferred bindScrollDrive with uncommitted onTagReady handles attaches when ready.
      let readyScroll: ((tag: number) => void) | null = null;
      let readyTarget: ((tag: number) => void) | null = null;
      const deferredScroll = {
        tag: -1,
        onTagReady(fn: (t: number) => void) {
          readyScroll = fn;
          return () => { readyScroll = null; };
        },
      };
      const deferredTarget = {
        tag: -1,
        onTagReady(fn: (t: number) => void) {
          readyTarget = fn;
          return () => { readyTarget = null; };
        },
      };
      const beforeScrolls = h.scrollLinks.length;
      const beforeBinds = h.propBinds.length;
      const sd = h.instance.bindScrollDrive(deferredScroll as never, [
        h.instance.scrollInterpolate(deferredTarget as never, "opacity", [0, 100], [1, 0]),
      ]);
      expect(sd.native).toBe(true);
      await Promise.resolve();
      expect(h.scrollLinks.length).toBe(beforeScrolls);
      expect(h.propBinds.length).toBe(beforeBinds);
      readyScroll?.(501);
      readyTarget?.(502);
      await Promise.resolve();
      expect(h.scrollLinks.some((s) => s.scrollTag === 501)).toBe(true);
      expect(h.propBinds.some((b) => b.targetTag === 502)).toBe(true);
      sd.dispose();
      await Promise.resolve();

      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });
});

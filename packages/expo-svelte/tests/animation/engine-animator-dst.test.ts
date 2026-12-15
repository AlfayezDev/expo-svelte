import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseKeyframes } from "../../src/fabric/keyframes.ts";
import { packEngineSpec } from "../../src/fabric/engine-animator.ts";
import { baseStubs, bundle, evaluate, src } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createHost } from "../support/host.ts";

let globals: GlobalSnapshot;
beforeAll(() => {
  globals = snapshotGlobals();
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
afterAll(() => { globals.restore(); });

describe("Phase 2 pure spec packing & scroll reference math", () => {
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

describe("Phase 2 mounted Fabric + EngineAnimator & ScrollDrive DST", () => {
  async function mountHarness() {
    const animStarts: Array<{ id: number; tag: number; delayMs: number; durationMs: number; fill: number; trackMask: number; transforms: number[] | null; opacities: number[] | null }> = [];
    const animCancels: Array<{ id: number; tag: number }> = [];
    const flipArms: Array<{ tag: number; durationMs: number; easing: number }> = [];
    const scrollCmds: Array<{ scrollTag: number; targetTag: number; op: string; args: unknown[] }> = [];
    const listeners = new Map<string, Set<(payload: unknown) => void>>();
    let heldCount = 0;
    let releaseCount = 0;

    const fakeEngine = {
      install: () => true,
      holdMounts: () => { heldCount++; },
      releaseMounts: () => { releaseCount++; },
      flushVisualBatch: () => true,
      setInteractiveState: () => true,
      scrollDrive: (scrollTag: number, targetTag: number, op: string, args: unknown[]) => {
        scrollCmds.push({ scrollTag, targetTag, op, args });
        return true;
      },
      engineAnimate: (
        id: number,
        tag: number,
        timing: [number, number],
        meta: [number, number, number, number],
        tracks: [number[] | null, number[] | null, number[] | null, number[] | null, number[] | null],
      ) => {
        const [delayMs, durationMs] = timing;
        const [fill, , trackMask] = meta;
        const [opacities, transforms] = tracks;
        animStarts.push({ id, tag, delayMs, durationMs, fill, trackMask, transforms, opacities });
        return true;
      },
      engineCancelAnim: (id: number, tag: number) => {
        animCancels.push({ id, tag });
        return true;
      },
      engineArmFlip: (tag: number, durationMs: number, easing: number) => {
        flipArms.push({ tag, durationMs, easing });
        return true;
      },
      addListener: (event: string, fn: (payload: unknown) => void) => {
        let set = listeners.get(event);
        if (!set) { set = new Set(); listeners.set(event, set); }
        set.add(fn);
        return { remove() { set?.delete(fn); } };
      },
      emit(event: string, payload: unknown) {
        for (const fn of listeners.get(event) ?? []) fn(payload);
      },
    };

    const host = createHost();
    const layoutBoxes = new Map<number, [number, number, number, number]>();
    (host.fake as unknown as Record<string, unknown>).getBoundingClientRect = (node: { tag: number }) => layoutBoxes.get(node.tag) ?? [0, 0, 100, 40];

    const appSource = `
      <script lang="ts">
        import {
          bindScrollDrive, scrollInterpolate, scrollColor, scrollSticky, scrollHide, scrollThreshold,
        } from ${JSON.stringify(src("scroll-drive.ts"))};
        import { armNativeFlip } from ${JSON.stringify(src("fabric/engine-animator.ts"))};
        import type { HostHandle } from ${JSON.stringify(src("fabric/host.ts"))};
        let scrollRef: HostHandle | null = $state(null);
        let boxRef: HostHandle | null = $state(null);
        export function refs() { return { scrollRef, boxRef }; }
        export { bindScrollDrive, scrollInterpolate, scrollColor, scrollSticky, scrollHide, scrollThreshold, armNativeFlip };
      </script>
      <native-scroll ref={(h) => { scrollRef = h; }}>
        <native-view ref={(h) => { boxRef = h; }} style={{ width: 100, height: 40 }} />
      </native-scroll>
    `;

    const built = await bundle({
      entry: `
        import App from "./App.svelte";
        import { startSurface, stopSurface, fabricStats } from ${JSON.stringify(src("fabric/host.ts"))};
        export { App, startSurface, stopSurface, fabricStats };
      `,
      stubs: {
        ...baseStubs("android"),
        "expo-modules-core": `
          export const EventEmitter = class {};
          export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? globalThis.__fakeEngine : null;
        `,
      },
      patches: [{
        file: "fabric/reanimated-load\\.ts$",
        find: "export function loadReanimated()",
        replace: "export function loadReanimated() { globalThis.__reanimatedLoadedCount = (globalThis.__reanimatedLoadedCount || 0) + 1; return _origLoadReanimated(); } function _origLoadReanimated()",
      }],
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
      cacheKey: "phase2-engine-animator-dst",
    });

    const installed = host.install({ __fakeEngine: fakeEngine, __reanimatedLoadedCount: 0 });
    const mod = await evaluate<{
      App: unknown;
      startSurface: (rootTag: number, App: unknown, props: Record<string, unknown>) => Record<string, unknown>;
      stopSurface: (rootTag: number) => void;
      fabricStats: () => { animationLoaded: boolean; engineInstalled: boolean };
    }>(built.code);

    const instance = mod.startSurface(11, mod.App, {}) as {
      refs: () => { scrollRef: { tag: number; getBoundingClientRect: () => DOMRectReadOnly } | null; boxRef: { tag: number; getBoundingClientRect: () => DOMRectReadOnly } | null };
      bindScrollDrive: typeof import("../../src/scroll-drive.ts").bindScrollDrive;
      scrollInterpolate: typeof import("../../src/scroll-drive.ts").scrollInterpolate;
      scrollColor: typeof import("../../src/scroll-drive.ts").scrollColor;
      scrollSticky: typeof import("../../src/scroll-drive.ts").scrollSticky;
      scrollHide: typeof import("../../src/scroll-drive.ts").scrollHide;
      scrollThreshold: typeof import("../../src/scroll-drive.ts").scrollThreshold;
      armNativeFlip: typeof import("../../src/fabric/engine-animator.ts").armNativeFlip;
    };

    const getBoxNode = () => {
      const boxTag = instance.refs().boxRef!.tag;
      const found = host.nodes(11).find((n) => n.tag === boxTag);
      if (!found) throw new Error("box node not found");
      return found.target as {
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
      scrollCmds,
      getBoxNode,
      reanimatedLoads: () => (globalThis as Record<string, unknown>).__reanimatedLoadedCount as number,
      counts: () => ({ heldCount, releaseCount }),
    };
  }

  test("paint-only transitions & FLIP run natively with ZERO Reanimated loads and ZERO extra Fabric commits", async () => {
    const h = await mountHarness();
    try {
      const { boxRef } = h.instance.refs();
      expect(boxRef).not.toBeNull();
      const boxNode = h.getBoxNode();

      const commitsBefore = h.host.calls.filter((c) => c === "completeRoot").length;
      const clonesBefore = h.host.calls.filter((c) => c.startsWith("cloneProps")).length;

      // 1. layoutOf / getBoundingClientRect must NOT load Reanimated when EngineAnimator is present
      h.layoutBoxes.set(boxRef!.tag, [10, 20, 100, 40]);
      const r0 = boxNode.getBoundingClientRect();
      expect(r0.x).toBe(10);
      expect(r0.y).toBe(20);
      expect(h.reanimatedLoads()).toBe(0);
      expect(h.mod.fabricStats().animationLoaded).toBe(false);

      // 2. Start a Svelte-style FLIP + fade animation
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
      expect(h.animStarts[0]!.transforms).toEqual([0, -80, 0.9, 0.9, 0, 0, 0, 1, 1, 0]);
      expect(boxNode.getAnimations().length).toBe(1);

      // Wait microtasks so holdMounts releases cleanly with zero extra Fabric commits
      await new Promise((r) => setTimeout(r, 5));
      expect(h.host.calls.filter((c) => c === "completeRoot").length).toBe(commitsBefore);
      expect(h.host.calls.filter((c) => c.startsWith("cloneProps")).length).toBe(clonesBefore);
      expect(h.counts().releaseCount).toBeGreaterThanOrEqual(1);

      // 3. Mid-flight getBoundingClientRect reflects drawnTransform from EngineAnimator without Reanimated
      const rMid = boxNode.getBoundingClientRect();
      expect(rMid.y).toBeLessThan(20);
      expect(h.reanimatedLoads()).toBe(0);

      // 4. Native animFinish delivers onfinish cleanly; forwards hold stays until cancel
      h.fakeEngine.emit("animFinish", { id: h.animStarts[0]!.id, finished: true });
      expect(finished).toBe(true);
      expect(anim.playState).toBe("finished");

      // 5. Cancel sends engineCancelAnim and clears getAnimations
      anim.cancel();
      expect(h.animCancels).toEqual([{ id: h.animStarts[0]!.id, tag: boxRef!.tag }]);
      expect(boxNode.getAnimations().length).toBe(0);

      // 6. Single-commit native FLIP arming
      expect(h.instance.armNativeFlip(boxRef as never, 220, "cubicOut")).toBe(true);
      expect(h.flipArms).toEqual([{ tag: boxRef!.tag, durationMs: 220, easing: 1 }]);

      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });

  test("bindScrollDrive registers interpolate/color/sticky/hide/threshold and routes threshold events + clean dispose", async () => {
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

      expect(handle.native).toBe(true);
      expect(h.scrollCmds.length).toBe(5);
      expect(h.scrollCmds.map((c) => c.op)).toEqual(["interpolate", "color", "sticky", "hide", "threshold"]);

      const threshId = h.scrollCmds[4]!.args[0] as number;
      h.fakeEngine.emit("scrollThreshold", { scrollTag: scrollRef!.tag, targetTag: 0, id: threshId, above: true });
      h.fakeEngine.emit("scrollThreshold", { scrollTag: scrollRef!.tag, targetTag: 0, id: threshId, above: false });
      expect(crossings).toEqual([true, false]);

      // Dispose unbinds all 5 ids and ignores subsequent threshold events
      handle.dispose();
      const unbinds = h.scrollCmds.filter((c) => c.op === "unbind");
      expect(unbinds.length).toBe(5);
      h.fakeEngine.emit("scrollThreshold", { scrollTag: scrollRef!.tag, targetTag: 0, id: threshId, above: true });
      expect(crossings).toEqual([true, false]);

      expect(h.reanimatedLoads()).toBe(0);
      h.mod.stopSurface(11);
    } finally {
      h.installed.restore();
    }
  });
});

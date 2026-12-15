import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lowerPrimitives } from "../../src/lower.ts";
import {
  blendArgb,
  evalUiInterpolate,
  evalUiInterpolateColor,
  extractUiStyle,
  interpolate,
  interpolateColor,
  scrollY,
  uiState,
} from "../../src/ui-state-core.ts";
import { baseStubs, bundle, evaluate, src } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createHost } from "../support/host.ts";

let globals: GlobalSnapshot;
beforeAll(() => {
  globals = snapshotGlobals();
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
afterAll(() => {
  globals.restore();
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Phase 5: uiState / ScrollSignal compiler lowering", () => {
  test("lowers declarative UI-signal styles to nativeUiStyle and allowlists use:uiDrive with zero warnings or line shifts", () => {
    const warnings: string[] = [];
    const source = [
      `<script>`,
      `  import { View, ScrollView, scrollY, interpolate, interpolateColor, uiState, uiDrive } from "expo-svelte";`,
      `  let scroller = $state(null);`,
      `  const sy = scrollY(() => scroller);`,
      `  const headerOpacity = interpolate(sy, [0, 120], [1, 0]);`,
      `  const alpha = uiState(0.5);`,
      `  const plainStyle = { padding: 8 };`,
      `</script>`,
      `<View style={{ padding: 12, opacity: headerOpacity, transform: [{ translateY: interpolate(sy, [0, 120], [0, -40]) }] }} />`,
      `<View style={{ backgroundColor: interpolateColor(sy, [0, 120], ["#00000000", "#112233"]) }} />`,
      `<View style={{ opacity: alpha }} />`,
      `<View use:uiDrive={{ opacity: headerOpacity }} />`,
      `<View style={plainStyle} />`,
      `<ScrollView bind:this={scroller} />`,
    ].join("\n");

    const out = lowerPrimitives(source, { filename: "Header.svelte", warn: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    expect(out.split("\n")).toHaveLength(source.split("\n").length);
    expect(out).toContain(`<native-view nativeUiStyle={{ padding: 12, opacity: headerOpacity, transform: [{ translateY: interpolate(sy, [0, 120], [0, -40]) }] }} ></native-view>`);
    expect(out).toContain(`<native-view nativeUiStyle={{ backgroundColor: interpolateColor(sy, [0, 120], ["#00000000", "#112233"]) }} ></native-view>`);
    expect(out).toContain(`<native-view nativeUiStyle={{ opacity: alpha }} ></native-view>`);
    expect(out).toContain(`<native-view use:uiDrive={{ opacity: headerOpacity }} ></native-view>`);
    expect(out).toContain(`<native-view nativeStyle={plainStyle} ></native-view>`);
    expect(out).not.toContain("worklet");
    expect(out).not.toContain("reanimated");
  });

  test("extractUiStyle splits static Frame-0 styles cleanly from UI-thread signal entries", () => {
    const sy = scrollY(10);
    const alpha = uiState(0.4);
    const style = [
      { padding: 16, height: 64 },
      {
        opacity: interpolate(sy, [0, 100], [1, 0]),
        backgroundColor: interpolateColor(sy, [0, 100], ["#ff0000", "#0000ff"]),
        transform: [{ translateY: interpolate(sy, [0, 100], [0, -24]) }, { scale: alpha }],
      },
    ];
    const extracted = extractUiStyle(style);
    expect(extracted.entries).toHaveLength(4);
    expect(extracted.entries.map((e) => e.property)).toEqual(["opacity", "backgroundColor", "translateY", "scale"]);
    expect(extracted.staticStyle).toEqual([
      { padding: 16, height: 64 },
      {
        opacity: 1,
        backgroundColor: "#ff0000",
        transform: [{ translateY: 0 }, { scale: 0.4 }],
      },
    ]);
  });
});

describe("Phase 5: 1,000-sample interpolation & premultiplied ARGB equivalence DST", () => {
  test("evalUiInterpolate matches ScrollDrive reference math across 1,000 random samples and all extrapolation modes", async () => {
    const built = await bundle({
      entry: `export { evalScrollInterpolate } from ${JSON.stringify(src("scroll-drive.ts"))};`,
      stubs: baseStubs("android"),
    });
    const { evalScrollInterpolate } = await evaluate<{
      evalScrollInterpolate: (x: number, ins: number[], outs: number[], l?: string, r?: string) => number;
    }>(built.code);

    const rng = mulberry32(0x50_2026_05);
    const modes = ["clamp", "extend", "identity"] as const;
    for (let i = 0; i < 1000; i++) {
      const stops = 1 + Math.floor(rng() * 6);
      const ins: number[] = [];
      const outs: number[] = [];
      let cursor = -100 + rng() * 50;
      for (let s = 0; s < stops; s++) {
        // Include occasional flat/degenerate duplicate stops
        cursor += rng() < 0.1 ? 0 : rng() * 120;
        ins.push(cursor);
        outs.push(-200 + rng() * 400);
      }
      const x = -200 + rng() * 900;
      const left = modes[Math.floor(rng() * modes.length)]!;
      const right = modes[Math.floor(rng() * modes.length)]!;
      const a = evalUiInterpolate(x, ins, outs, left, right);
      const b = evalScrollInterpolate(x, ins, outs, left, right);
      expect(Math.abs(a - b)).toBeLessThanOrEqual(1e-9);
    }
  });

  test("premultiplied ARGB interpolation preserves exact endpoints and avoids dark halo from transparent colors", () => {
    const transparentBlack = 0x00000000;
    const opaqueWhite = 0xffffffff | 0;
    const mid = blendArgb(transparentBlack, opaqueWhite, 0.5);
    // Premultiplied blend from transparent black -> opaque white at t=0.5 MUST stay pure white rgb(255,255,255) at ~50% alpha (NOT grey!)
    const u = mid >>> 0;
    expect((u >>> 16) & 0xff).toBe(255);
    expect((u >>> 8) & 0xff).toBe(255);
    expect(u & 0xff).toBe(255);
    expect((u >>> 24) & 0xff).toBe(128);

    const red = 0xffff0000 | 0;
    const blue = 0xff0000ff | 0;
    expect(evalUiInterpolateColor(-50, [0, 100], [red, blue])).toBe(red);
    expect(evalUiInterpolateColor(0, [0, 100], [red, blue])).toBe(red);
    expect(evalUiInterpolateColor(100, [0, 100], [red, blue])).toBe(blue);
    expect(evalUiInterpolateColor(250, [0, 100], [red, blue])).toBe(blue);
  });
});

describe("Phase 5: End-to-end mounted lowered uiState / ScrollDrive / KeyboardDrive DST (0 Reanimated loads)", () => {
  test("lowered component binds ScrollDrive, KeyboardDrive, VisualBatch & EngineAnimator natively and cleans up on unmount", async () => {
    const scrollCmds: Array<{ scrollTag: number; targetTag: number; op: string; args: unknown[] }> = [];
    const kbCmds: Array<{ tag: number; name: string; args: unknown[] }> = [];
    const visualFlushes: Int32Array[] = [];
    const animStarts: Array<{ id: number; tag: number; durationMs: number; trackMask: number; frames: number; opacities: number[] | null; radii: number[] | null }> = [];

    const fakeEngine = {
      install: () => true,
      holdMounts: () => {},
      releaseMounts: () => {},
      setInteractiveState: () => true,
      flushVisualBatch: (buf: Int32Array, count: number) => {
        visualFlushes.push(buf.slice(0, count));
        return true;
      },
      scrollDrive: (scrollTag: number, targetTag: number, op: string, args: unknown[]) => {
        scrollCmds.push({ scrollTag, targetTag, op, args });
        return true;
      },
      keyboardDrive: (tag: number, name: string, args: unknown[]) => {
        kbCmds.push({ tag, name, args });
        return true;
      },
      engineAnimate: (
        id: number,
        tag: number,
        timing: [number, number],
        meta: [number, number, number, number],
        tracks: [number[] | null, number[] | null, number[] | null, number[] | null, number[] | null],
      ) => {
        const [, durationMs] = timing;
        const [, , trackMask, frames] = meta;
        const [opacities, , , radii] = tracks;
        animStarts.push({ id, tag, durationMs, trackMask, frames, opacities, radii });
        return true;
      },
      engineCancelAnim: () => true,
      addListener: () => ({ remove() {} }),
    };

    const rawAppSource = `
      <script lang="ts">
        import {
          View, ScrollView, scrollY, keyboardHeight, interpolate, interpolateColor, uiState, uiDrive,
        } from "expo-svelte";
        let scroller: any = $state(null);
        let show = $state(true);
        const sy = scrollY(() => scroller);
        const badgeAlpha = uiState(0.5);
        const headerOpacity = interpolate(sy, [0, 120], [1, 0]);
        export function setAlpha(v: number) { badgeAlpha.value = v; }
        export function animateAlpha(v: number) { badgeAlpha.animateTo(v, { duration: 240, easing: "cubicOut" }); }
        export function setShow(next: boolean) { show = next; }
      </script>
      <View>
        {#if show}
          <View
            testID="header"
            style={{
              padding: 16,
              opacity: headerOpacity,
              backgroundColor: interpolateColor(sy, [0, 120], ["#00000000", "#112233"]),
              transform: [
                { translateY: interpolate(sy, [0, 120], [0, -48]) },
                { scale: interpolate(sy, [0, 120], [1, 0.92]) },
              ],
            }}
          />
          <View testID="bar" use:uiDrive={{ translateY: keyboardHeight({ closedOffset: 0, openedOffset: 12 }) }} />
          <View testID="badge" style={{ opacity: badgeAlpha, borderRadius: interpolate(badgeAlpha, [0, 1], [4, 16]) }} />
        {/if}
        <ScrollView testID="scroller" bind:this={scroller} />
      </View>
    `;

    // Run real Phase 5 compiler lowering on the Svelte component source!
    const loweredSource = lowerPrimitives(rawAppSource, { filename: "/virtual/Phase5App.svelte", warn: () => {} });
    expect(loweredSource).toContain("nativeUiStyle=");
    expect(loweredSource).toContain("use:uiDrive=");

    const built = await bundle({
      entry: `
        import App from "./Phase5App.svelte";
        import { startSurface, stopSurface, fabricStats } from ${JSON.stringify(src("fabric/host.ts"))};
        import { flushSync, tick } from "svelte";
        export { App, startSurface, stopSurface, fabricStats, flushSync, tick };
      `,
      stubs: {
        ...baseStubs("android"),
        "expo-svelte": `export * from ${JSON.stringify(src("ui-state.ts"))}; export const View = null; export const ScrollView = null;`,
        "expo-modules-core": `
          export const EventEmitter = class { addListener() { return { remove() {} }; } };
          export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? globalThis.__phase5FakeEngine : null;
        `,
      },
      patches: [{
        file: "fabric/reanimated-load\\.ts$",
        find: "export function loadReanimated()",
        replace: "export function loadReanimated() { globalThis.__phase5ReanimatedLoads = (globalThis.__phase5ReanimatedLoads || 0) + 1; return _origLoadReanimated(); } function _origLoadReanimated()",
      }],
      plugins: [{
        name: "virtual-phase5-app",
        setup(build) {
          build.onResolve({ filter: /^expo-svelte\/renderer$/ }, () => ({ path: src("renderer.ts") }));
          build.onResolve({ filter: /^\.\/Phase5App\.svelte$/ }, () => ({ path: "/virtual/Phase5App.svelte", namespace: "virtual-phase5" }));
          build.onLoad({ filter: /.*/, namespace: "virtual-phase5" }, async () => {
            const { compile } = await import("svelte/compiler");
            const { componentOptions } = await import("../../src/compile-options.ts");
            const compiled = compile(loweredSource, { ...componentOptions("/virtual/Phase5App.svelte"), filename: "/virtual/Phase5App.svelte" });
            return { contents: compiled.js.code, loader: "js", resolveDir: src("") };
          });
        },
      }],
      cacheKey: "phase5-ui-state-dst",
    });

    const host = createHost();
    let cloneCount = 0;
    let completeCount = 0;
    const origClone = host.fake.cloneNodeWithNewProps.bind(host.fake);
    const origComplete = host.fake.completeRoot.bind(host.fake);
    host.fake.cloneNodeWithNewProps = (node, payload) => { cloneCount++; return origClone(node, payload); };
    host.fake.completeRoot = (tag, set) => { completeCount++; return origComplete(tag, set); };

    const installed = host.install({ __phase5FakeEngine: fakeEngine, __phase5ReanimatedLoads: 0 });
    try {
      const mod = await evaluate<{
        App: unknown;
        startSurface: (tag: number, app: unknown, props: Record<string, unknown>) => {
          setAlpha: (v: number) => void;
          animateAlpha: (v: number) => void;
          setShow: (next: boolean) => void;
        };
        stopSurface: (tag: number) => void;
        fabricStats: () => { animationLoaded: boolean; engineInstalled: boolean };
        flushSync: () => void;
        tick: () => Promise<void>;
      }>(built.code);

      const app = mod.startSurface(21, mod.App, {});
      await mod.tick();
      await Promise.resolve();

      const findByTestID = (id: string) => {
        const n = host.nodes(21).find((x) => x.props.testID === id);
        if (!n) throw new Error(`missing node ${id}`);
        return n;
      };
      const scroller = findByTestID("scroller");
      const header = findByTestID("header");
      const bar = findByTestID("bar");
      const badge = findByTestID("badge");

      // 1. ZERO Reanimated loads!
      expect((globalThis as { __phase5ReanimatedLoads?: number }).__phase5ReanimatedLoads).toBe(0);
      expect(mod.fabricStats().animationLoaded).toBe(false);

      // 2. Driven nodes force collapsable: false and carry clean Frame-0 static props
      expect(header.props.collapsable).toBe(false);
      expect(header.props.padding).toBe(16);
      expect(header.props.opacity).toBe(1);

      // 3. ScrollDrive bindings attached from scroller.tag -> header.tag (even though header appeared BEFORE scroller!)
      const headerScrollOps = scrollCmds.filter((c) => c.scrollTag === scroller.tag && c.targetTag === header.tag);
      expect(headerScrollOps.filter((c) => c.op === "interpolate")).toHaveLength(4); // opacity, translateY, scaleX, scaleY
      expect(headerScrollOps.filter((c) => c.op === "color")).toHaveLength(1); // backgroundColor

      // 4. KeyboardDrive bound via use:uiDrive
      expect(kbCmds.some((c) => c.tag === bar.tag && c.name === "follow" && c.args[1] === 12)).toBe(true);

      // 5. Imperative uiState.value update bypasses Fabric (0 clones, 0 completeRoot, flushes visualBatch!)
      cloneCount = 0;
      completeCount = 0;
      visualFlushes.length = 0;
      app.setAlpha(0.8);
      expect(cloneCount).toBe(0);
      expect(completeCount).toBe(0);
      expect(visualFlushes.length).toBeGreaterThanOrEqual(2); // opacity + borderRadius

      // 6. Imperative uiState.animateTo drives EngineAnimator natively on Choreographer (0 Fabric, 0 Reanimated!)
      animStarts.length = 0;
      app.animateAlpha(1);
      expect(cloneCount).toBe(0);
      expect(completeCount).toBe(0);
      expect(animStarts.filter((a) => a.tag === badge.tag)).toHaveLength(2); // opacity track + borderRadius track
      expect(animStarts[0]!.durationMs).toBe(240);
      expect(animStarts[0]!.frames).toBe(16);
      expect((globalThis as { __phase5ReanimatedLoads?: number }).__phase5ReanimatedLoads).toBe(0);

      // 7. Unmounting disposes ScrollDrive + KeyboardDrive + uiState subscriptions cleanly (zero leaks!)
      app.setShow(false);
      mod.flushSync();
      await mod.tick();
      expect(scrollCmds.filter((c) => c.op === "unbind" && c.targetTag === header.tag)).toHaveLength(5);
      expect(kbCmds.some((c) => c.tag === bar.tag && c.name === "release")).toBe(true);

      visualFlushes.length = 0;
      app.setAlpha(0.2);
      expect(visualFlushes.length).toBe(0);

      mod.stopSurface(21);
    } finally {
      installed.restore();
    }
  });
});

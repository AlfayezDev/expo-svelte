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

describe("uiState and scroll signal compiler lowering", () => {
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

describe("interpolation and premultiplied ARGB equivalence", () => {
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
    // Premultiplied blend from transparent black to opaque white at t=0.5 stays rgb(255,255,255) at ~50% alpha, not grey.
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

describe("mounted lowered uiState, ScrollDrive, and KeyboardDrive without Reanimated", () => {
  test("lowered component binds MotionGraphCore (scroll, uiState, timing) and KeyboardDrive natively and cleans up on unmount", async () => {
    const kbCmds: Array<{ tag: number; name: string; args: unknown[] }> = [];
    const scrollLinks: Array<{ scrollTag: number; valueId: number }> = [];
    const propBinds: Array<{ bid: number; targetTag: number; propCode: number; isColor: boolean }> = [];
    const propUnbinds: number[] = [];
    const setValues: Array<{ id: number; value: number }> = [];
    const timings: Array<{ id: number; toVal: number; durationMs: number; easing: number }> = [];

    const fakeEngine = {
      install: () => true,
      holdMounts: () => {},
      releaseMounts: () => {},
      keyboardDrive: (tag: number, name: string, args: unknown[]) => {
        kbCmds.push({ tag, name, args });
        return true;
      },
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

    const loweredSource = lowerPrimitives(rawAppSource, { filename: "/virtual/Phase5App.svelte", warn: () => {} });
    expect(loweredSource).toContain("nativeUiStyle=");
    expect(loweredSource).toContain("use:uiDrive=");

    const built = await bundle({
      entry: `
        import App from "./Phase5App.svelte";
        import { startSurface, stopSurface, fabricStats } from ${JSON.stringify(src("runtime/host.ts"))};
        import { flushSync, tick } from "svelte";
        export { App, startSurface, stopSurface, fabricStats, flushSync, tick };
      `,
      stubs: {
        ...baseStubs("android"),
        "expo-svelte": `export * from ${JSON.stringify(src("ui-state.ts"))}; export const View = null; export const ScrollView = null;`,
        "expo-modules-core": `
          export const EventEmitter = class { addListener() { return { remove() {} }; } };
          export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? { ...globalThis.__svelteDirectTestEngine, ...globalThis.__phase5FakeEngine } : null;
        `,
      },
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
    host.jsi.motionBatch = (ints: Int32Array, floats: Float32Array) => {
      let ii = 0;
      let fi = 0;
      while (ii < ints.length) {
        const cmd = ints[ii++]!;
        switch (cmd) {
          case 1: ii += 1; fi += 1; break;
          case 2: setValues.push({ id: ints[ii++]!, value: floats[fi++]! }); break;
          case 3: {
            const id = ints[ii++]!;
            ii++; // seq
            const easing = ints[ii++]!;
            ii++; // delay
            const toVal = floats[fi++]!;
            const durationMs = floats[fi++]!;
            fi += 4;
            timings.push({ id, toVal, durationMs, easing });
            break;
          }
          case 4: ii += 3; fi += 7; break;
          case 5: case 6: case 10: ii += 1; break;
          case 7: { ii += 4; const sc = ints[ii++]!; ii++; fi += 2 + sc * 2; break; }
          case 8: {
            const bid = ints[ii++]!;
            const targetTag = ints[ii++]!;
            const propCode = ints[ii++]!;
            ii++; // valueId
            const sc = ints[ii++]!;
            ii++; // extrap
            const isColor = propCode === 8 || propCode === 9 || propCode === 19;
            if (sc > 0) { if (isColor) { fi += sc; ii += sc; } else { fi += sc * 2; } }
            propBinds.push({ bid, targetTag, propCode, isColor });
            break;
          }
          case 9: case 20: propUnbinds.push(ints[ii++]!); break;
          case 11: {
            const scrollTag = ints[ii++]!;
            const valueId = ints[ii++]!;
            ii += 2; fi += 1;
            scrollLinks.push({ scrollTag, valueId });
            break;
          }
          case 12: case 15: case 19: ii += 2; break;
          case 13: ii += 5; fi += 7; break;
          case 14: ii += 2; fi += 4; break;
          default: return true;
        }
      }
      return true;
    };
    const installed = host.install({ __phase5FakeEngine: fakeEngine });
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

      expect(mod.fabricStats().animationLoaded).toBe(false);

      expect(header.style.padding).toBe(16);
      expect(header.style.opacity).toBe(1);

      // header appears before scroller in markup; retry microtask resolves the binding after mount.
      await Promise.resolve();
      expect(scrollLinks.some((s) => s.scrollTag === scroller.tag)).toBe(true);
      const headerBinds = propBinds.filter((b) => b.targetTag === header.tag);
      expect(headerBinds.filter((b) => !b.isColor)).toHaveLength(4);
      expect(headerBinds.filter((b) => b.isColor)).toHaveLength(1);
      const badgeBinds = propBinds.filter((b) => b.targetTag === badge.tag);
      expect(badgeBinds).toHaveLength(2);

      expect(kbCmds.some((c) => c.tag === bar.tag && c.name === "follow" && c.args[1] === 12)).toBe(true);

      const commitsBeforeAlpha = host.commits.length;
      setValues.length = 0;
      app.setAlpha(0.8);
      await Promise.resolve();
      expect(host.commits.length).toBe(commitsBeforeAlpha);
      expect(setValues.some((s) => Math.abs(s.value - 0.8) < 1e-4)).toBe(true);

      timings.length = 0;
      app.animateAlpha(1);
      await Promise.resolve();
      expect(host.commits.length).toBe(commitsBeforeAlpha);
      expect(timings).toHaveLength(1);
      expect(timings[0]!.toVal).toBeCloseTo(1, 5);
      expect(timings[0]!.durationMs).toBe(240);
      expect(timings[0]!.easing).toBe(1); // cubicOut
      expect(mod.fabricStats().animationLoaded).toBe(false);

      const unbindsBefore = propUnbinds.length;
      app.setShow(false);
      mod.flushSync();
      await mod.tick();
      await Promise.resolve();
      expect(propUnbinds.length - unbindsBefore).toBeGreaterThanOrEqual(7);
      expect(kbCmds.some((c) => c.tag === bar.tag && c.name === "release")).toBe(true);

      setValues.length = 0;
      app.setAlpha(0.2);
      await Promise.resolve();
      expect(setValues.length).toBe(0);

      mod.stopSurface(21);
    } finally {
      installed.restore();
    }
  });
});

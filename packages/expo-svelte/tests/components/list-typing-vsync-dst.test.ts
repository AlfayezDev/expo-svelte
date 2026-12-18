import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assignRecycleSlots, computeOverscanSplit, type RecycleSlot } from "../../src/list-window.ts";
import { createVsyncBatch } from "../../src/vsync-batch.ts";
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

describe("List windowing and multi-type recycling", () => {
  test("computeOverscanSplit is symmetric when idle and 1.5x directionally biased on flings while preserving budget", () => {
    expect(computeOverscanSplit(0, 0)).toEqual({ before: 0, after: 0 });
    expect(computeOverscanSplit(1, 1)).toEqual({ before: 1, after: 1 });
    expect(computeOverscanSplit(4, 0)).toEqual({ before: 4, after: 4 });
    expect(computeOverscanSplit(4, 1)).toEqual({ before: 2, after: 6 });
    expect(computeOverscanSplit(4, -1)).toEqual({ before: 6, after: 2 });
    for (const reach of [2, 3, 4, 5, 8, 12]) {
      for (const dir of [-1, 0, 1] as const) {
        const split = computeOverscanSplit(reach, dir);
        expect(split.before + split.after).toBe(reach * 2);
        expect(split.before).toBeGreaterThanOrEqual(1);
        expect(split.after).toBeGreaterThanOrEqual(1);
        if (dir === 1) expect(split.after).toBeGreaterThan(split.before);
        if (dir === -1) expect(split.before).toBeGreaterThan(split.after);
      }
    }
  });

  test("2,000-step adversarial DST preserves 100% coverage, zero duplicates, strict itemType affinity, and bounded pool", () => {
    const rng = mulberry32(0x4a_2026_01);
    const types = ["header", "text", "media"] as const;
    let count = 200;
    let itemTypes: string[] = Array.from({ length: count }, (_, i) => types[(i * 7 + (i % 3)) % types.length]!);
    let slots: RecycleSlot[] = [];

    for (let step = 0; step < 2000; step++) {
      // Randomly mutate dataset length / prepend / shuffle occasionally
      const roll = rng();
      if (roll < 0.05) {
        count = Math.floor(rng() * 60);
        itemTypes = Array.from({ length: count }, () => types[Math.floor(rng() * types.length)]!);
      } else if (roll < 0.1) {
        const extra = 1 + Math.floor(rng() * 10);
        const prepended = Array.from({ length: extra }, () => types[Math.floor(rng() * types.length)]!);
        itemTypes = [...prepended, ...itemTypes];
        count = itemTypes.length;
      }

      const winSize = count === 0 ? 0 : Math.min(count, 1 + Math.floor(rng() * 18));
      const first = count === 0 ? 0 : Math.floor(rng() * Math.max(1, count - winSize + 1));
      const last = count === 0 ? -1 : Math.min(count - 1, first + winSize - 1);
      const prevTypes = slots.map((s) => s.type);
      const next = assignRecycleSlots(slots, first, last, count, 0, (idx) => itemTypes[idx]!);

      for (let s = 0; s < prevTypes.length; s++) {
        expect(next[s]!.type).toBe(prevTypes[s]);
      }

      const seen = new Set<number>();
      for (const slot of next) {
        if (slot.index >= 0) {
          expect(slot.index).toBeLessThan(count);
          expect(seen.has(slot.index)).toBe(false);
          seen.add(slot.index);
          expect(slot.type).toBe(itemTypes[slot.index]);
        }
      }

      for (let idx = first; idx <= last; idx++) {
        expect(seen.has(idx)).toBe(true);
      }

      expect(next.length).toBeLessThanOrEqual(types.length * 18);
      slots = next;
    }
  });
});

describe("single-line typing echo skip and programmatic clear", () => {
  test("single-line verbatim typing echoes skip Fabric + visualBatch; programmatic clear and transforms commit to Fabric", async () => {
    const visualFlushes: Int32Array[] = [];
    const fakeEngine = {
      install: () => true,
      flushVisualBatch: (buf: Int32Array, count: number) => {
        visualFlushes.push(buf.slice(0, count));
        return true;
      },
      setInteractiveState: () => true,
      holdMounts: () => {},
      releaseMounts: () => {},
    };

    const appSource = `
      <script>
        let value = $state("");
        let multi = $state("");
        let transformUpper = $state(false);
        export function setVal(next) { value = next; }
        export function setUpper(on) { transformUpper = on; }
        export function getVal() { return value; }
      </script>
      <native-view>
        <native-input
          testID="single"
          value={value}
          onChangeText={(t) => { value = transformUpper ? t.toUpperCase() : t; }}
        />
        <native-input
          testID="multi"
          multiline={true}
          value={multi}
          onChangeText={(t) => { multi = t; }}
        />
      </native-view>
    `;

    const built = await bundle({
      entry: `
        import App from './App.svelte';
        import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
        import { flushSync, tick } from 'svelte';
        export { App, startSurface, stopSurface, flushSync, tick };
      `,
      stubs: {
        ...baseStubs("android"),
        "expo-modules-core": `
          export function requireOptionalNativeModule(name) {
            if (name === "SvelteEngine") return globalThis.__phase4FakeEngine;
            return null;
          }
          export function requireNativeModule(name) {
            const m = requireOptionalNativeModule(name);
            if (!m) throw new Error("missing " + name);
            return m;
          }
          export const EventEmitter = class { addListener() { return { remove() {} }; } };
        `,
      },
      plugins: [{
        name: "virtual-phase4-app",
        setup(build) {
          build.onResolve({ filter: /^\.\/App\.svelte$/ }, () => ({ path: "/virtual/Phase4App.svelte", namespace: "virtual-phase4" }));
          build.onLoad({ filter: /.*/, namespace: "virtual-phase4" }, async () => {
            const { compile } = await import("svelte/compiler");
            const { componentOptions } = await import("../../src/compile-options.ts");
            const compiled = compile(appSource, { ...componentOptions("/virtual/Phase4App.svelte"), filename: "/virtual/Phase4App.svelte" });
            return { contents: compiled.js.code, loader: "js", resolveDir: src("") };
          });
        },
      }],
      cacheKey: "phase4-echo-skip-dst",
    });

    const host = createHost();
    let clonePropsCount = 0;
    let completeRootCount = 0;
    const clonedPayloads: Array<{ tag: number; payload: Record<string, unknown> }> = [];
    const origCloneProps = host.fake.cloneNodeWithNewProps.bind(host.fake);
    const origComplete = host.fake.completeRoot.bind(host.fake);
    host.fake.cloneNodeWithNewProps = (node, payload) => {
      clonePropsCount++;
      clonedPayloads.push({ tag: node.tag, payload: { ...payload } });
      return origCloneProps(node, payload);
    };
    host.fake.completeRoot = (rootTag, set) => {
      completeRootCount++;
      return origComplete(rootTag, set);
    };
    const installed = host.install({ __phase4FakeEngine: fakeEngine });
    try {
      const mod = await evaluate<{
        App: unknown;
        startSurface: (tag: number, app: unknown, props: Record<string, unknown>) => { setVal: (s: string) => void; setUpper: (b: boolean) => void; getVal: () => string };
        stopSurface: (tag: number) => void;
        flushSync: () => void;
        tick: () => Promise<void>;
      }>(built.code);

      const instance = mod.startSurface(11, mod.App, {});
      await mod.tick();

      const findInput = (testID: string) => {
        const found = host.nodes(11).find((n) => n.props.testID === testID);
        if (!found) throw new Error(`input ${testID} not found`);
        return found;
      };

      const single = findInput("single");
      const multi = findInput("multi");
      expect(single.name).toBe("AndroidTextInput");

      // Reset counters after initial mount
      clonePropsCount = 0;
      completeRootCount = 0;
      visualFlushes.length = 0;
      clonedPayloads.length = 0;

      const keys = ["h", "he", "hel", "hell", "hello"];
      for (let i = 0; i < keys.length; i++) {
        host.emit(single.target, "topChange", { text: keys[i], eventCount: i + 1 });
        mod.flushSync();
        await mod.tick();
      }
      expect(instance.getVal()).toBe("hello");
      expect(clonePropsCount).toBe(0);
      expect(completeRootCount).toBe(0);
      expect(visualFlushes.length).toBe(0);

      // Programmatic clear back to "" matches initial own.props.text, so F_VISUAL_AHEAD forces Fabric to commit it.
      instance.setVal("");
      mod.flushSync();
      await mod.tick();
      expect(clonePropsCount).toBeGreaterThanOrEqual(1);
      expect(completeRootCount).toBeGreaterThanOrEqual(1);
      const clearCommit = clonedPayloads.find((c) => c.tag === single.tag);
      expect(clearCommit).toBeDefined();
      expect(clearCommit!.payload.text).toBe("");
      expect(clearCommit!.payload.mostRecentEventCount).toBe(5);

      clonePropsCount = 0;
      completeRootCount = 0;
      clonedPayloads.length = 0;
      instance.setUpper(true);
      host.emit(single.target, "topChange", { text: "a", eventCount: 6 });
      mod.flushSync();
      await mod.tick();
      expect(instance.getVal()).toBe("A");
      expect(clonePropsCount).toBeGreaterThanOrEqual(1);
      const upperCommit = clonedPayloads.find((c) => c.tag === single.tag);
      expect(upperCommit).toBeDefined();
      expect(upperCommit!.payload.text).toBe("A");
      expect(upperCommit!.payload.mostRecentEventCount).toBe(6);

      // Multiline inputs stay on Fabric so Yoga remeasures height.
      clonePropsCount = 0;
      completeRootCount = 0;
      clonedPayloads.length = 0;
      host.emit(multi.target, "topChange", { text: "line 1\nline 2", eventCount: 1 });
      mod.flushSync();
      await mod.tick();
      expect(clonePropsCount).toBeGreaterThanOrEqual(1);
      const multiCommit = clonedPayloads.find((c) => c.tag === multi.tag);
      expect(multiCommit?.payload.text).toBe("line 1\nline 2");

      mod.stopSurface(11);
    } finally {
      installed.restore();
    }
  });
});

describe("createVsyncBatch coalescing, deduplication, and overflow bounds", () => {
  const scope = globalThis as {
    requestAnimationFrame?: (cb: () => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };

  function withManualRaf(run: (stepFrame: () => void, scheduledCount: () => number) => void) {
    const prevRaf = scope.requestAnimationFrame;
    const prevCancel = scope.cancelAnimationFrame;
    const queue = new Map<number, () => void>();
    let nextId = 1;
    let totalScheduled = 0;
    scope.requestAnimationFrame = (cb) => {
      totalScheduled++;
      const id = nextId++;
      queue.set(id, cb);
      return id;
    };
    scope.cancelAnimationFrame = (id) => {
      queue.delete(id);
    };
    try {
      run(
        () => {
          const snapshot = [...queue.entries()];
          queue.clear();
          for (const [, cb] of snapshot) cb();
        },
        () => totalScheduled,
      );
    } finally {
      if (prevRaf === undefined) delete scope.requestAnimationFrame;
      else scope.requestAnimationFrame = prevRaf;
      if (prevCancel === undefined) delete scope.cancelAnimationFrame;
      else scope.cancelAnimationFrame = prevCancel;
    }
  }

  test("coalesces 100 pushes into 1 frame commit and deduplicates by keyOf (last-write-wins)", () => {
    withManualRaf((stepFrame, scheduledCount) => {
      const delivered: Array<readonly { id: string; v: number }[]> = [];
      const batch = createVsyncBatch<{ id: string; v: number }>((items) => delivered.push(items), {
        keyOf: (item) => item.id,
      });

      for (let i = 0; i < 100; i++) {
        batch.push({ id: `k${i % 4}`, v: i });
      }
      expect(scheduledCount()).toBe(1);
      expect(batch.pending).toBe(4);
      expect(delivered).toHaveLength(0);

      stepFrame();
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toEqual([
        { id: "k0", v: 96 },
        { id: "k1", v: 97 },
        { id: "k2", v: 98 },
        { id: "k3", v: 99 },
      ]);
      expect(batch.pending).toBe(0);
    });
  });

  test("honors overflow policies (flush-now, drop-oldest, drop-newest) and defers re-entrant pushes to next frame", () => {
    withManualRaf((stepFrame) => {
      // flush-now
      const flushed: number[][] = [];
      const bFlush = createVsyncBatch<number>((xs) => flushed.push([...xs]), { maxQueue: 3, overflow: "flush-now" });
      bFlush.pushMany([1, 2, 3, 4]);
      expect(flushed).toEqual([[1, 2, 3]]);
      expect(bFlush.pending).toBe(1);
      bFlush.flushSync();
      expect(flushed).toEqual([[1, 2, 3], [4]]);

      // drop-oldest
      const oldest: number[][] = [];
      const bOld = createVsyncBatch<number>((xs) => oldest.push([...xs]), { maxQueue: 2, overflow: "drop-oldest" });
      bOld.pushMany([10, 20, 30]);
      stepFrame();
      expect(oldest).toEqual([[20, 30]]);

      // drop-newest
      const newest: number[][] = [];
      const bNew = createVsyncBatch<number>((xs) => newest.push([...xs]), { maxQueue: 2, overflow: "drop-newest" });
      bNew.pushMany([10, 20, 30]);
      stepFrame();
      expect(newest).toEqual([[10, 20]]);

      // re-entrant push defers to next frame
      const rounds: number[][] = [];
      const bReentrant = createVsyncBatch<number>((xs) => {
        rounds.push([...xs]);
        if (xs[0] === 1) bReentrant.push(2);
      });
      bReentrant.push(1);
      stepFrame();
      expect(rounds).toEqual([[1]]);
      expect(bReentrant.pending).toBe(1);
      stepFrame();
      expect(rounds).toEqual([[1], [2]]);

      // cancel + dispose
      bReentrant.push(9);
      bReentrant.cancel();
      expect(bReentrant.pending).toBe(0);
      bReentrant.dispose();
      bReentrant.push(10);
      expect(bReentrant.pending).toBe(0);
    });
  });
});

describe("iOS svelte-core visual, scroll, and keyboard modules", () => {
  const pkgRoot = resolve(import.meta.dirname, "../..");

  test("expo-module.config.json registers iOS visual, scroll-drive, and keyboard-drive modules matching Swift definitions", () => {
    const config = JSON.parse(readFileSync(resolve(pkgRoot, "expo-module.config.json"), "utf8")) as {
      apple: { modules: string[] };
    };
    for (const modName of ["SvelteVisualModule", "SvelteScrollDriveModule", "SvelteKeyboardDriveModule"]) {
      expect(config.apple.modules).toContain(modName);
    }

    const visualSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/visual/SvelteVisualModule.swift"), "utf8");
    const visualRules = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/visual/SvelteVisualRules.swift"), "utf8");
    const scrollSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/visual/SvelteScrollDriveModule.swift"), "utf8");
    const scrollRules = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/visual/SvelteScrollDriveRules.swift"), "utf8");
    const kbSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/insets/SvelteKeyboardDriveModule.swift"), "utf8");
    const navSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/navigation/SvelteNavigationModule.swift"), "utf8");

    expect(visualSwift).toContain('Name("SvelteVisual")');
    expect(visualSwift).toContain('Function("flushVisualBatch")');
    expect(visualRules).toContain("recBackground: Int32 = 1");
    expect(visualRules).toContain("recOpacity: Int32 = 2");
    expect(visualRules).toContain("recRadius: Int32 = 3");
    expect(visualRules).toContain("recBorderColor: Int32 = 5");
    expect(visualRules).toContain("recTransform: Int32 = 6");
    expect(visualRules).toContain("recZIndex: Int32 = 9");
    expect(visualRules).toContain("recTextColor: Int32 = 28");

    expect(scrollSwift).toContain('Name("SvelteScrollDrive")');
    expect(scrollSwift).toContain('Events("scrollThreshold")');
    expect(scrollSwift).toContain('Function("scrollDrive")');
    expect(scrollSwift).toContain("syncAndObserve(scrollTag: scrollTag, forceEvaluate: true, nextAttempt: 0)");
    expect(scrollSwift).toContain("SvelteScrollDriveRules.mountRetryDelaysSec");
    expect(scrollSwift).toContain("observedScrollViews[scrollTag]?.value !== sv");
    expect(scrollSwift).toContain("private func evaluate(scrollTag: Int, offset: CGPoint) -> Bool");
    expect(scrollRules).toContain("propBorderColor = 8");
    expect(scrollRules).toContain("mountRetryDelaysSec: [Double]");
    expect(visualSwift).toContain("windows.reversed() where !window.isKeyWindow");

    expect(kbSwift).toContain('Name("SvelteKeyboardDrive")');
    expect(kbSwift).toContain('Function("keyboardDrive")');
    expect(kbSwift).toContain("keyboardWillChangeFrameNotification");

    expect(navSwift).toContain('Function("saveStartupChrome")');
  });

  test("iOS ScrollDrive retry/queue model handles delayed scrollTag, delayed targetTag, burst coalescing, replaced UIScrollView, and unbind-before-mount (#174)", () => {
    // Exact mirror of `SvelteScrollDriveModule.swift`'s bounded coalesced retry state machine.
    const delaysMs = [0, 16, 32, 64, 128, 256, 500];
    type MockScrollView = { id: number; offsetY: number; observers: Set<() => void> };
    const mountedScrollViews = new Map<number, MockScrollView>();
    const mountedTargets = new Map<number, { alpha: number }>();

    const bindings = new Map<number, Array<{ id: number; targetTag: number; op: string }>>();
    const holds = new Map<number, boolean>();
    const observations = new Map<number, { sv: MockScrollView; dispose: () => void }>();
    const retryTimers = new Map<number, { gen: number; attempt: number; fireAtMs: number; cancelled: boolean }>();
    let nextRetryGen = 0;
    let nowMs = 0;
    let scheduledTimerCount = 0;
    let evaluateCount = 0;

    const hasActiveWork = (scrollTag: number) =>
      (bindings.get(scrollTag)?.length ?? 0) > 0 || holds.get(scrollTag) === true;

    const cancelRetry = (scrollTag: number) => {
      const cur = retryTimers.get(scrollTag);
      if (cur) cur.cancelled = true;
      retryTimers.delete(scrollTag);
    };

    const detachObserver = (scrollTag: number) => {
      cancelRetry(scrollTag);
      const obs = observations.get(scrollTag);
      if (obs) {
        obs.dispose();
        observations.delete(scrollTag);
      }
    };

    const evaluate = (scrollTag: number, offsetY: number): boolean => {
      const list = bindings.get(scrollTag);
      if (!list || list.length === 0) return true;
      evaluateCount++;
      let allFound = true;
      for (const b of list) {
        if (b.op === "threshold") continue;
        const target = mountedTargets.get(b.targetTag);
        if (!target) {
          allFound = false;
          continue;
        }
        target.alpha = Math.min(1, Math.max(0, offsetY / 100));
      }
      return allFound;
    };

    const scheduleRetry = (scrollTag: number, attempt: number) => {
      if (attempt < 0 || attempt >= delaysMs.length || !hasActiveWork(scrollTag)) return;
      const existing = retryTimers.get(scrollTag);
      if (existing && !existing.cancelled && existing.attempt === attempt) return;
      cancelRetry(scrollTag);
      const gen = ++nextRetryGen;
      scheduledTimerCount++;
      retryTimers.set(scrollTag, { gen, attempt, fireAtMs: nowMs + delaysMs[attempt]!, cancelled: false });
    };

    const syncAndObserve = (scrollTag: number, forceEvaluate: boolean, nextAttempt: number) => {
      if (!hasActiveWork(scrollTag)) {
        detachObserver(scrollTag);
        return;
      }
      const sv = mountedScrollViews.get(scrollTag);
      if (!sv) {
        const obs = observations.get(scrollTag);
        if (obs) {
          obs.dispose();
          observations.delete(scrollTag);
        }
        scheduleRetry(scrollTag, nextAttempt);
        return;
      }
      let attachedNow = false;
      const existingObs = observations.get(scrollTag);
      if (!existingObs || existingObs.sv !== sv) {
        existingObs?.dispose();
        const cb = () => {
          evaluate(scrollTag, sv.offsetY);
        };
        sv.observers.add(cb);
        observations.set(scrollTag, { sv, dispose: () => sv.observers.delete(cb) });
        attachedNow = true;
      }
      const hasBindings = (bindings.get(scrollTag)?.length ?? 0) > 0;
      if (hasBindings && (forceEvaluate || attachedNow)) {
        if (evaluate(scrollTag, sv.offsetY)) cancelRetry(scrollTag);
        else scheduleRetry(scrollTag, nextAttempt);
      } else if (!hasBindings) {
        cancelRetry(scrollTag);
      }
    };

    const advanceTo = (targetMs: number) => {
      while (true) {
        let earliestTag = -1;
        let earliestTime = Infinity;
        for (const [tag, t] of retryTimers) {
          if (!t.cancelled && t.fireAtMs <= targetMs && t.fireAtMs < earliestTime) {
            earliestTime = t.fireAtMs;
            earliestTag = tag;
          }
        }
        if (earliestTag < 0) break;
        const timer = retryTimers.get(earliestTag)!;
        nowMs = timer.fireAtMs;
        retryTimers.delete(earliestTag);
        if (timer.cancelled) continue;
        if (!hasActiveWork(earliestTag)) {
          detachObserver(earliestTag);
          continue;
        }
        syncAndObserve(earliestTag, true, timer.attempt + 1);
      }
      nowMs = targetMs;
    };

    // 1. Pushed <Screen> mounts scrollTag 2 frames (25ms) late and header blur targetTag 3 frames (45ms) late.
    //    Register 3 bindings in one burst -> must coalesce into 1 scheduled retry (not 3).
    bindings.set(10, [
      { id: 1, targetTag: 20, op: "interpolate" },
      { id: 2, targetTag: 20, op: "color" },
      { id: 3, targetTag: 21, op: "interpolate" },
    ]);
    syncAndObserve(10, true, 0);
    syncAndObserve(10, true, 0);
    syncAndObserve(10, true, 0);
    expect(scheduledTimerCount).toBe(1);
    expect(observations.has(10)).toBe(false);

    // Mount scrollView at t=25ms (between attempt 1@16ms and attempt 2@48ms), initially scrolled to y=50.
    advanceTo(20);
    expect(observations.has(10)).toBe(false);
    const sv1: MockScrollView = { id: 1, offsetY: 50, observers: new Set() };
    mountedScrollViews.set(10, sv1);
    mountedTargets.set(20, { alpha: -1 });
    // targetTag 21 is NOT mounted yet!
    advanceTo(50);
    expect(observations.get(10)?.sv).toBe(sv1);
    expect(mountedTargets.get(20)?.alpha).toBe(0.5); // initial evaluate ran on late attach!
    expect(retryTimers.has(10)).toBe(true); // still retrying for missing targetTag 21!

    // Activating viewport hold while targetTag 21 retry is pending must NOT cancel targetTag 21's retry.
    holds.set(10, true);
    syncAndObserve(10, false, 0);
    expect(retryTimers.has(10)).toBe(true);

    // Mount targetTag 21 at t=90ms -> retry resolves and cancels cleanly.
    mountedTargets.set(21, { alpha: -1 });
    advanceTo(150);
    expect(mountedTargets.get(21)?.alpha).toBe(0.5);
    expect(retryTimers.has(10)).toBe(false);

    // Scrolling now drives both targets via live KVO observer.
    sv1.offsetY = 80;
    for (const cb of sv1.observers) cb();
    expect(mountedTargets.get(20)?.alpha).toBe(0.8);
    expect(mountedTargets.get(21)?.alpha).toBe(0.8);

    // 2. Unbind BEFORE scrollTag ever mounts cancels pending retry and attaches 0 zombie observers.
    bindings.set(30, [{ id: 9, targetTag: 31, op: "interpolate" }]);
    syncAndObserve(30, true, 0);
    expect(retryTimers.has(30)).toBe(true);
    bindings.delete(30);
    detachObserver(30);
    mountedScrollViews.set(30, { id: 2, offsetY: 10, observers: new Set() });
    advanceTo(1500);
    expect(observations.has(30)).toBe(false);
    expect(mountedScrollViews.get(30)?.observers.size).toBe(0);

    // 3. Replaced UIScrollView instance on the same tag detaches old KVO and observes the new one.
    const sv2: MockScrollView = { id: 3, offsetY: 100, observers: new Set() };
    mountedScrollViews.set(10, sv2);
    syncAndObserve(10, true, 0);
    expect(sv1.observers.size).toBe(0);
    expect(sv2.observers.size).toBe(1);
    expect(mountedTargets.get(20)?.alpha).toBe(1);

    // 4. Bounded retry exhaustion: view that never mounts stops after all 7 delays with 0 leaked timers.
    const evalBefore = evaluateCount;
    bindings.set(40, [{ id: 12, targetTag: 41, op: "interpolate" }]);
    syncAndObserve(40, true, 0);
    advanceTo(5000);
    expect(retryTimers.has(40)).toBe(false);
    expect(observations.has(40)).toBe(false);
    expect(evaluateCount).toBe(evalBefore);
  });
});

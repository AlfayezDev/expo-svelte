import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { baseStubs, load as loadBundle, src } from "../support/bundle.ts";
import type { NativeNode } from "../../src/renderer.ts";

// `direction.current`, `getDirection`, `setDirection`, `addDirectionListener`, and `installDirectionBridge`
// against stand-ins for the autolinked `LiveDirection` Expo module and shimmed `I18nManager`.
type Dir = "ltr" | "rtl";
type State = {
  hasNative: boolean;
  asyncNativeEvents: boolean;
  pendingNativeEvents: Dir[];
  nativeLookups: number;
  dir: Dir;
  i18nIsRtl: boolean;
  refreshes: number;
  setCalls: Dir[];
  nativeListeners: ((event: { direction: Dir }) => void)[];
  nativeAdded: number;
  nativeRemoved: number;
  i18nListeners: (() => void)[];
  flushNativeEvents: () => void;
};

const stateModule = `export const state = {
  hasNative: true,
  asyncNativeEvents: false,
  pendingNativeEvents: [],
  nativeLookups: 0,
  dir: "ltr",
  i18nIsRtl: false,
  refreshes: 0,
  setCalls: [],
  nativeListeners: [],
  nativeAdded: 0,
  nativeRemoved: 0,
  i18nListeners: [],
  flushNativeEvents() {
    const queue = state.pendingNativeEvents.splice(0);
    for (const next of queue) {
      for (const listener of [...state.nativeListeners]) listener({ direction: next });
    }
  },
};`;

const expoCoreStub = `import { state } from "direction-test-state";
export const requireOptionalNativeModule = (name) => {
  if (name !== "LiveDirection") return null;
  state.nativeLookups++;
  if (!state.hasNative) return null;
  return {
    getDirection: () => state.dir,
    setDirection: (next) => {
      state.setCalls.push(next);
      state.dir = next;
      state.i18nIsRtl = next === "rtl";
      if (state.asyncNativeEvents) {
        state.pendingNativeEvents.push(next);
      } else {
        for (const listener of [...state.nativeListeners]) listener({ direction: next });
      }
    },
    addListener: (_name, listener) => {
      state.nativeAdded++;
      state.nativeListeners.push(listener);
      return {
        remove() {
          state.nativeRemoved++;
          state.nativeListeners = state.nativeListeners.filter((entry) => entry !== listener);
        },
      };
    },
  };
};`;

const i18nStub = `import { state } from "direction-test-state";
const manager = {
  get isRTL() { return state.i18nIsRtl; },
  getConstants: () => ({ isRTL: state.i18nIsRtl }),
  __refresh: () => {
    state.refreshes++;
    for (const listener of [...state.i18nListeners]) listener();
  },
  subscribe: (listener) => {
    state.i18nListeners.push(listener);
    return () => { state.i18nListeners = state.i18nListeners.filter((entry) => entry !== listener); };
  },
};
export default manager;`;

const entry = `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures/direction-fixture.svelte"))};
  import renderer, { NativeNode } from ${JSON.stringify(src("renderer.ts"))};
  import { mergeHostProps } from ${JSON.stringify(src("native-props.ts"))};
  import { addDirectionListener, direction, getDirection, getExplicitDirectionRtl, installDirectionBridge, setDirection } from ${JSON.stringify(src("direction.ts"))};
  import { createDirectRuntime } from ${JSON.stringify(src("runtime/direct-runtime.ts"))};
  import { state } from "direction-test-state";
  import { mount, tick, unmount } from "svelte";
  export { Fixture, renderer, NativeNode, mergeHostProps, addDirectionListener, direction, getDirection, getExplicitDirectionRtl, installDirectionBridge, setDirection, createDirectRuntime, state, mount, tick, unmount };`;

type Loaded = {
  Fixture: unknown;
  renderer: unknown;
  NativeNode: new (kind: string) => NativeNode;
  mergeHostProps: (props: Record<string, unknown>) => Record<string, unknown>;
  addDirectionListener: (fn: (event: { direction: Dir }) => void) => { remove(): void };
  direction: { current: Dir };
  getDirection: () => Dir;
  getExplicitDirectionRtl: () => boolean | null;
  installDirectionBridge: (scope?: Record<string, unknown>) => void;
  setDirection: (next: Dir) => void;
  createDirectRuntime: typeof import("../../src/runtime/direct-runtime.ts").createDirectRuntime;
  state: State;
  mount: (...args: unknown[]) => unknown;
  tick: () => Promise<void>;
  unmount: (app: unknown) => void;
};

const load = () =>
  loadBundle<Loaded>({
    entry,
    stubs: {
      ...baseStubs(),
      "direction-test-state": stateModule,
      "expo-modules-core": expoCoreStub,
      "react-native/Libraries/ReactNative/I18nManager": i18nStub,
    },
    converters: false,
  });

function nodes(node: NativeNode): NativeNode[] {
  return [node, ...node.getSnapshot().children.flatMap(nodes)];
}

async function mountFixture(m: Loaded, readers = 1) {
  const root = new m.NativeNode("fragment");
  const app = m.mount(m.Fixture, { target: root, renderer: m.renderer, props: { readers } });
  await m.tick();
  const drawn = () => nodes(root).filter((node) => node.name === "native-view").map((node) => m.mergeHostProps(node.getSnapshot().props).testID);
  return { app, drawn };
}

describe("live layout direction (expo-svelte)", () => {
  test("importing direction.ts and installing the bridge does not touch the native module until first use (zero boot cost)", async () => {
    const m = await load();
    const scope: Record<string, unknown> = {};
    m.installDirectionBridge(scope);
    expect(m.state.nativeLookups).toBe(0);
    expect(typeof scope.__RTL_SET_DIRECTION__).toBe("function");

    // Invoking the bridge lazily loads `LiveDirection` and drives it.
    (scope.__RTL_SET_DIRECTION__ as (dir: Dir) => void)("rtl");
    expect(m.state.nativeLookups).toBe(1);
    expect(m.state.setCalls).toEqual(["rtl"]);
    expect(m.getDirection()).toBe("rtl");
  });

  test("direction.current is reactive across multiple readers, shares one native listener, and cleans up on unmount", async () => {
    const m = await load();
    const { app, drawn } = await mountFixture(m, 3);
    expect(drawn()).toEqual(["0:ltr", "1:ltr", "2:ltr"]);
    expect(m.state.nativeAdded).toBe(1);

    m.direction.current = "rtl";
    await m.tick();
    expect(drawn()).toEqual(["0:rtl", "1:rtl", "2:rtl"]);
    expect(m.state.setCalls).toEqual(["rtl"]);
    expect(m.state.refreshes).toBe(1);

    m.setDirection("ltr");
    await m.tick();
    expect(drawn()).toEqual(["0:ltr", "1:ltr", "2:ltr"]);
    expect(m.state.setCalls).toEqual(["rtl", "ltr"]);
    expect(m.state.refreshes).toBe(2);

    m.unmount(app);
    await m.tick();
    expect(m.state.nativeRemoved).toBe(1);
    expect(m.state.nativeListeners).toEqual([]);
    expect(m.state.i18nListeners).toEqual([]);
  });

  test("setDirection fails loudly on invalid direction values", async () => {
    const m = await load();
    expect(() => m.setDirection("auto" as Dir)).toThrow(/invalid layout direction/);
    expect(m.state.setCalls).toEqual([]);
  });

  test("falls back cleanly to I18nManager + local listeners when LiveDirection native module is absent", async () => {
    const m = await load();
    m.state.hasNative = false;
    m.state.i18nIsRtl = true;
    expect(m.getDirection()).toBe("rtl");

    const seen: Dir[] = [];
    const sub = m.addDirectionListener(({ direction }) => seen.push(direction));
    m.setDirection("ltr");
    expect(m.getDirection()).toBe("ltr");
    expect(seen).toEqual(["ltr"]);
    sub.remove();

    m.setDirection("rtl");
    expect(seen).toEqual(["ltr"]);
  });

  test("delivers synchronously when LiveDirection emits async events, deduplicates delayed echoes, and prevents rapid toggle revert", async () => {
    const m = await load();
    m.state.asyncNativeEvents = true;
    const seen: Dir[] = [];
    const seenGetDir: Dir[] = [];
    const sub = m.addDirectionListener(({ direction }) => {
      seen.push(direction);
      seenGetDir.push(m.getDirection());
    });

    // Rapid rtl -> ltr before native async events flush: both fire synchronously with updated getDirection().
    m.setDirection("rtl");
    m.setDirection("ltr");
    expect(seen).toEqual(["rtl", "ltr"]);
    expect(seenGetDir).toEqual(["rtl", "ltr"]);

    // Delayed native echoes for ["rtl", "ltr"] deduplicate without reverting to "rtl".
    m.state.flushNativeEvents();
    expect(seen).toEqual(["rtl", "ltr"]);

    // External native event (not initiated by setDirection) still delivers normally.
    m.state.dir = "rtl";
    m.state.pendingNativeEvents.push("rtl");
    m.state.flushNativeEvents();
    expect(seen).toEqual(["rtl", "ltr", "rtl"]);
    sub.remove();
  });

  test("#203: pre-startSurface setDirection('ltr') survives stale queued surfaceConfig { rtl: true } and calls engineMod.setDirection", async () => {
    const m = await load();
    expect(m.getExplicitDirectionRtl()).toBeNull();
    // Simulate cold launch where UserDefaults still had RTL=true, and JS explicitly switches to LTR before startSurface().
    m.state.dir = "rtl";
    m.setDirection("ltr");
    expect(m.getExplicitDirectionRtl()).toBe(false);

    const engineDirCalls: boolean[] = [];
    const committedRtl: boolean[] = [];
    const queuedEvents: Array<{ tag: number; name: string; payload: Record<string, unknown> }> = [
      // Pre-JS native didMoveToWindow queued stale rtl: true from UserDefaults RCTI18nUtil.
      { tag: 1, name: "surfaceConfig", payload: { widthDp: 384, heightDp: 832, rtl: true } },
    ];

    const runtime = m.createDirectRuntime({
      jsi: {
        loadStyleAtomPool: () => 0,
        submitBatch: (cmds: Int32Array) => {
          // CmdOp.CreateSurface (1) and CmdOp.SetSurfaceConfig (3) both carry rtl (0 | 1) at index 6.
          if (cmds.length >= 7 && (cmds[0] === 1 || cmds[0] === 3)) {
            committedRtl.push(cmds[6] !== 0);
          }
          return { status: 0 };
        },
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 384, height: 832 }),
        drainEvents: () => queuedEvents.splice(0),
      },
      engineModule: {
        setDirection: (rtl: boolean) => engineDirCalls.push(rtl),
      },
      // Simulate readWindowConfig reading stale rtl: true before UserDefaults flushed.
      readWindowConfig: () => ({ widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: true }),
    });

    runtime.startSurface(1, m.Fixture as never, { readers: 1 });
    await m.tick();
    await Promise.resolve();

    // Must have forced rtl=false at startSurface(), invoked engineMod.setDirection(false), and ignored stale rtl:true while accepting 384x832!
    expect(engineDirCalls).toEqual([false]);
    expect(committedRtl).toEqual([false, false]);

    // Switching to RTL after startSurface() invokes engineMod.setDirection(true) and updates surface.
    m.setDirection("rtl");
    await m.tick();
    await Promise.resolve();
    expect(engineDirCalls).toEqual([false, true]);
    expect(committedRtl.at(-1)).toBe(true);

    // Negative/mutation check: without explicitDirectionRtl guard, a stale surfaceConfig { rtl: true } would flip LTR back to true.
    m.setDirection("ltr");
    await m.tick();
    await Promise.resolve();
    expect(committedRtl.at(-1)).toBe(false);
    runtime.handleDirectEvent(1, "surfaceConfig", { widthDp: 384, heightDp: 832, rtl: true });
    await m.tick();
    await Promise.resolve();
    expect(committedRtl.at(-1)).toBe(false);

    runtime.dispose();
  });
});

/**
 * #196 regression + mutation tests (TS side):
 * 1. `<KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>` across `portrait -> landscape -> portrait`
 *    with IME open (`mInputShown=true`) and `measureInWindow()` reflecting applied `paddingBottom`
 *    converges cleanly in bounded commits (zero runaway `paddingBottom -> measureInWindow -> keyboardOverlap` loop).
 * 2. `DirectHost.scheduleFlush()` bounds consecutive microtask self-requeues and yields via `setTimeout(..., 0)`
 *    while `onBeforeFlush` drains `directWake` / `SurfaceConfig(384x832)` so portrait `SurfaceConfig` can never be starved.
 */
import { describe, expect, test } from "bun:test";
import type { DirectSurfaceConfig } from "../../src/direct/host-types.ts";
import type { NativeNode as NativeNodeType } from "../../src/renderer.ts";
import { baseStubs, load, src } from "../support/bundle.ts";

type Event = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  keyboardHeight: number;
  keyboardVisible: boolean;
  frame: { x: number; y: number; width: number; height: number };
};
const event = (patch: Partial<Event> = {}): Event => ({
  top: 24,
  right: 0,
  bottom: 34,
  left: 0,
  keyboardHeight: 0,
  keyboardVisible: false,
  frame: { x: 0, y: 0, width: 384, height: 832 },
  ...patch,
});

const engineModuleStub = `export const state = { listener: null, current: null };
  export const EventEmitter = class {};
  export const requireOptionalNativeModule = (name) => name !== "SvelteEngine" ? null : ({
    getInsets: () => state.current,
    addListener: (n, listener) => { if (n === "insets") state.listener = listener; return { remove() {} }; },
  });`;

type Loaded = {
  engine: { listener: null | ((e: Event) => void); current: Event | null };
  KeyboardAvoidingView: unknown;
  DirectHost: typeof import("../../src/direct/index.ts").DirectHost;
  createHostContext: typeof import("../../src/direct/index.ts").createHostContext;
  createDirectRuntime: typeof import("../../src/runtime/direct-runtime.ts").createDirectRuntime;
  renderer: unknown;
  NativeNode: typeof NativeNodeType;
  mergeHostProps: (props: unknown) => Record<string, unknown>;
  resetInsets(): void;
  keyboardOverlap: typeof import("../../src/runtime/insets.ts").keyboardOverlap;
  avoidingStyle: typeof import("../../src/runtime/insets.ts").avoidingStyle;
  mount: (component: unknown, options: object) => unknown;
  tick: () => Promise<void>;
  unmount: (app: unknown) => void;
};

const loadKav = () =>
  load<Loaded>({
    platform: "android",
    entry: `
      import KeyboardAvoidingView from ${JSON.stringify(src("components/KeyboardAvoidingView.svelte"))};
      import { DirectHost, createHostContext } from ${JSON.stringify(src("direct/index.ts"))};
      import renderer, { NativeNode } from ${JSON.stringify(src("renderer.ts"))};
      import { createDirectRuntime } from ${JSON.stringify(src("runtime/direct-runtime.ts"))};
      import { mergeHostProps } from ${JSON.stringify(src("native-props.ts"))};
      import { resetInsets } from ${JSON.stringify(src("insets.svelte.ts"))};
      import { keyboardOverlap, avoidingStyle } from ${JSON.stringify(src("runtime/insets.ts"))};
      import { mount, tick, unmount } from "svelte";
      export { state as engine } from "expo-modules-core";
      export { KeyboardAvoidingView, DirectHost, createHostContext, createDirectRuntime, renderer, NativeNode, mergeHostProps, resetInsets, keyboardOverlap, avoidingStyle, mount, tick, unmount };
    `,
    stubs: { ...baseStubs("android"), "expo-modules-core": engineModuleStub },
    converters: false,
  });

function nodes(node: NativeNodeType): NativeNodeType[] {
  return [node, ...node.getSnapshot().children.flatMap(nodes)];
}

describe("#196: KeyboardAvoidingView feedback convergence & DirectHost microtask starvation guard", () => {
  test("padding mode across portrait -> landscape -> portrait with IME open and growing measureInWindow() converges without feedback divergence", async () => {
    const m = await loadKav();
    const portrait = { x: 0, y: 0, width: 384, height: 832 };
    const landscape = { x: 0, y: 0, width: 832, height: 384 };

    m.engine.current = event({ frame: portrait, keyboardHeight: 310, keyboardVisible: true });
    m.resetInsets();

    const root = new m.NativeNode("fragment");
    const app = m.mount(m.KeyboardAvoidingView, {
      target: root,
      renderer: m.renderer,
      props: { behavior: "padding", style: { flex: 1 } },
    });
    await m.tick();

    const view = () => nodes(root).find((n) => n.name === "native-view")!;
    const props = () => m.mergeHostProps(view().getSnapshot().props);
    const appliedPadding = (): number => {
      const s = props().style;
      const flat = Array.isArray(s) ? Object.assign({}, ...s) : (s as Record<string, unknown>);
      return typeof flat?.paddingBottom === "number" ? flat.paddingBottom : 0;
    };

    // Host Yoga measures base window height PLUS any paddingBottom that expands an unbounded container.
    let currentBaseHeight = portrait.height;
    (props().ref as (h: unknown) => void)({
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => {
        cb(0, 0, portrait.width, currentBaseHeight + appliedPadding());
      },
    });

    const runLayoutCycles = async (count: number): Promise<number[]> => {
      const seen: number[] = [];
      for (let i = 0; i < count; i++) {
        (props().onLayout as (e: unknown) => void)({ nativeEvent: {} });
        await m.tick();
        await m.tick();
        seen.push(appliedPadding());
      }
      return seen;
    };

    // Portrait initial convergence: padding converges to 310 and NEVER grows to 620 -> 930 -> 1.56M!
    const portraitPaddings = await runLayoutCycles(6);
    expect(portraitPaddings.at(-1)).toBe(310);
    expect(Math.max(...portraitPaddings)).toBeLessThanOrEqual(310);

    // Rotate to landscape (832x384) with IME (220dp) open: resets stale frame and converges to 220.
    currentBaseHeight = landscape.height;
    m.engine.listener?.(event({ frame: landscape, keyboardHeight: 220, keyboardVisible: true }));
    await m.tick();
    await m.tick();
    const landscapePaddings = await runLayoutCycles(5);
    expect(landscapePaddings.at(-1)).toBe(220);
    expect(Math.max(...landscapePaddings)).toBeLessThanOrEqual(220);

    // Rotate back to portrait (384x832) with IME (310dp) open: resets stale landscape frame and converges cleanly to 310!
    currentBaseHeight = portrait.height;
    m.engine.listener?.(event({ frame: portrait, keyboardHeight: 310, keyboardVisible: true }));
    await m.tick();
    await m.tick();
    const returnPaddings = await runLayoutCycles(8);
    expect(returnPaddings.at(-1)).toBe(310);
    expect(Math.max(...returnPaddings)).toBeLessThanOrEqual(310);

    m.unmount(app);
  });

  test("negative/mutation check: real keyboardOverlap/avoidingStyle diverges under unguarded feedback vs fixed padding clamp", async () => {
    const m = await loadKav();
    const rootHeight = 832;
    const keyboardHeight = 310;
    // Unguarded `behavior: "height"`-style previous accumulation (matching pre-fix unbounded paddingBottom feedback)
    // feeds expanded `viewHeight = rootHeight + previous` back into `m.keyboardOverlap()` each commit and diverges linearly.
    let divergedPad = 0;
    for (let i = 0; i < 10; i++) {
      divergedPad = m.keyboardOverlap({
        viewY: 0,
        viewHeight: rootHeight + divergedPad,
        rootHeight,
        keyboardHeight,
        behavior: "height",
        previous: 0,
      });
    }
    expect(divergedPad).toBe(3100);
    expect(m.avoidingStyle("padding", {}, divergedPad, rootHeight)).toEqual([{}, { paddingBottom: 3100 }]);

    // Fixed `m.keyboardOverlap()` for `resize` (Android `behavior: undefined`) strictly bounds overlap <= keyboardHeight + offset.
    const clamped = m.keyboardOverlap({
      viewY: 0,
      viewHeight: rootHeight + divergedPad,
      rootHeight,
      keyboardHeight,
      behavior: "resize",
    });
    expect(clamped).toBe(310);
    expect(m.avoidingStyle("resize", {}, clamped, rootHeight)).toEqual([{}, { paddingBottom: 310 }]);
  });

  test("DirectHost.scheduleFlush() bounds consecutive microtask self-requeues so directWake & SurfaceConfig(384x832) drain cleanly", async () => {
    const m = await loadKav();
    const submittedConfigs: DirectSurfaceConfig[] = [];
    const scheduledTimeouts: Array<() => void> = [];
    const queuedMicrotasks: Array<() => void> = [];
    const queuedEvents: Array<{ tag: number; name: string; payload: Record<string, unknown> }> = [];

    let flushRequeues = 0;
    let drainedBeforeFlush = 0;
    const hostCtx = m.createHostContext({
      transport: {
        submitBatch: (batch) => {
          // CmdOp.CreateSurface (1) or CmdOp.SetSurfaceConfig (3): [op, id, wBits, hBits, dBits, fBits, rtl]
          const c = batch.cmds;
          if (c.length >= 7 && (c[0] === 1 || c[0] === 3)) {
            const buf = new ArrayBuffer(8);
            const i32 = new Int32Array(buf);
            const f32 = new Float32Array(buf);
            i32[0] = c[2]!;
            i32[1] = c[3]!;
            submittedConfigs.push({ widthDp: f32[0]!, heightDp: f32[1]!, density: 2, fontScale: 1, rtl: c[6] !== 0 });
          }
          return { status: 0 };
        },
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 384, height: 832 }),
      },
      scheduler: {
        scheduleMicrotask: (fn) => queuedMicrotasks.push(fn),
        setTimeout: (fn) => {
          scheduledTimeouts.push(fn);
          return scheduledTimeouts.length;
        },
        clearTimeout: () => {},
      },
      hooks: {
        onBeforeFlush: () => {
          drainedBeforeFlush++;
          for (const ev of queuedEvents.splice(0)) {
            if (ev.name === "surfaceConfig") {
              host.setSurfaceConfig(ev.tag, ev.payload as Partial<DirectSurfaceConfig>);
            }
          }
        },
        onPostFlush: () => {
          if (flushRequeues < 20) {
            flushRequeues++;
            view.setProp("testID", `storm-${flushRequeues}`);
            host.onInvalidate(view, "props");
          }
        },
      },
    });

    const host = new m.DirectHost(hostCtx);
    const rootNode = new m.NativeNode("fragment");
    const view = new m.NativeNode("element", "native-view");
    view.parent = rootNode;
    rootNode.firstChild = rootNode.lastChild = view;

    host.startSurface(1, rootNode, { widthDp: 832, heightDp: 384, density: 2, fontScale: 1, rtl: false });
    // Trigger initial microtask flush loop (if startSurface's onPostFlush did not already queue one).
    view.setProp("testID", "storm-0");
    host.onInvalidate(view, "props");

    // Run up to 30 microtasks — MUST yield to macrotask (`scheduledTimeouts`) at bound (8) instead of spinning 20 microtasks!
    let microRan = 0;
    while (queuedMicrotasks.length > 0 && microRan < 30) {
      microRan++;
      queuedMicrotasks.shift()!();
    }
    expect(microRan).toBe(8);
    expect(scheduledTimeouts.length).toBe(1);

    // Native `directWake` pushes portrait SurfaceConfig(384x832) while macrotask yield fires.
    queuedEvents.push({ tag: 1, name: "surfaceConfig", payload: { widthDp: 384, heightDp: 832 } });
    scheduledTimeouts.shift()!();
    // Drain any remaining microtasks after yield.
    while (queuedMicrotasks.length > 0 && microRan < 40) {
      microRan++;
      queuedMicrotasks.shift()!();
    }

    expect(drainedBeforeFlush).toBeGreaterThanOrEqual(9);
    expect(submittedConfigs.at(-1)).toMatchObject({ widthDp: 384, heightDp: 832 });
    host.stopSurface(1);
  });

  test("createDirectRuntime drains SurfaceConfig(384x832) via onBeforeFlush even during microtask flush", async () => {
    const m = await loadKav();
    let lastSurfaceCfg: { widthDp: number; heightDp: number } | null = null;
    const queuedEvents: Array<{ tag: number; name: string; payload: Record<string, unknown> }> = [];
    const runtime = m.createDirectRuntime({
      jsi: {
        loadStyleAtomPool: () => 0,
        submitBatch: (cmds: Int32Array) => {
          // CmdOp.CreateSurface (1) or CmdOp.SetSurfaceConfig (3): [op, surfaceId, wBits, hBits, ...]
          if (cmds.length >= 7 && (cmds[0] === 1 || cmds[0] === 3)) {
            const buf = new ArrayBuffer(8);
            const i32 = new Int32Array(buf);
            const f32 = new Float32Array(buf);
            i32[0] = cmds[2]!;
            i32[1] = cmds[3]!;
            lastSurfaceCfg = { widthDp: f32[0]!, heightDp: f32[1]! };
          }
          return { status: 0 };
        },
        getBoundingClientRect: () => ({ x: 0, y: 0, width: 384, height: 832 }),
        drainEvents: () => queuedEvents.splice(0),
      },
      readWindowConfig: () => ({ widthDp: 832, heightDp: 384, density: 2, fontScale: 1, rtl: false }),
    });

    runtime.startSurface(1, m.KeyboardAvoidingView as never, { behavior: "padding" });
    expect(lastSurfaceCfg).toEqual({ widthDp: 832, heightDp: 384 });

    // Queue portrait SurfaceConfig(384x832) in EventRing and trigger a flush without directWake firing yet.
    queuedEvents.push({ tag: 1, name: "surfaceConfig", payload: { widthDp: 384, heightDp: 832 } });
    runtime.host.setSurfaceConfig(1, { fontScale: 1.01 });
    await m.tick();
    await Promise.resolve();
    expect(lastSurfaceCfg).toEqual({ widthDp: 384, heightDp: 832 });

    runtime.dispose();
  });
});

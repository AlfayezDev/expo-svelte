/**
 * Closed-loop adversarial DST & regression tests for previously untested blind spots:
 *  1. Native `dismissed(key)` + queued `hardwareBackPress` burst (must absorb, never exit Activity)
 *  2. Screen-scoped `router.back(expectedKey)` (double-tap on leaving/covered screen never double-pops)
 *  3. Same-route query-param drill-down (`{ push: true }`) vs default `inPlace()`
 *  4. Nested stack `dismissed(key)` at `index === 0` delegating up to `above`
 *  5. `autoPrepared` fork cleanup when `navigate()` chooses a different href
 *  6. `DirectRuntime` queued touch reachability (`leaving`/`covered` `<native-screen>`, `<native-modal visible={false}>`, `touchEnd` -> cancel)
 *  7. `DirectRuntime.drainPendingEvents` per-event error isolation (one throw never drops subsequent events)
 *  8. Targeted `renderer.remove` (`unlink`) -> `DirectHost.onUnlink(node, prevParent)` (no full-root `childrenDirty`) & lazy inline-span `hostState`
 *  9. 300-seed closed-loop slow-JS back/push/dismiss chaos swarm
 */
import { describe, expect, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import type { Plugin } from "esbuild";
import { compile } from "svelte/compiler";
import { createDirectRuntime } from "../../src/runtime/direct-runtime.ts";
import {
  CoreStatus,
  DirectHost,
  createHostContext,
  type DirectCommitResult,
  type DirectEngineTransport,
  type GlobalDirectEngineJsi,
} from "../../src/direct/index.ts";
import renderer, { NativeNode, setInvalidationSink, setUnlinkSink } from "../../src/renderer.ts";
import { plan, resolve, type StackNode } from "../../src/route-tree.ts";
import { baseStubs, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";

function appendNode(parent: NativeNode, child: NativeNode): void {
  const r = renderer as unknown as {
    insert?: (p: NativeNode, n: NativeNode, a: NativeNode | null) => void;
    append?: (a: NativeNode, n: NativeNode) => void;
  };
  if (typeof r.insert === "function") {
    r.insert(parent, child, null);
    return;
  }
  child.parent = parent;
  const last = parent.lastChild;
  child.previousSibling = last;
  child.nextSibling = null;
  if (last) last.nextSibling = child;
  else parent.firstChild = child;
  parent.lastChild = child;
  parent.childrenChanged();
}

function removeNode(node: NativeNode): void {
  const r = renderer as unknown as { remove?: (n: NativeNode) => void };
  if (typeof r.remove === "function") {
    r.remove(node);
    return;
  }
  const parent = node.parent;
  if (!parent) return;
  if (node.previousSibling) node.previousSibling.nextSibling = node.nextSibling;
  else parent.firstChild = node.nextSibling;
  if (node.nextSibling) node.nextSibling.previousSibling = node.previousSibling;
  else parent.lastChild = node.previousSibling;
  node.parent = node.previousSibling = node.nextSibling = null;
  parent.childrenChanged();
}

function createInMemoryJsi(pendingEvents: Array<{ tag: number; name: string; payload?: Record<string, unknown> }>) {
  const jsi: GlobalDirectEngineJsi = {
    loadStyleAtomPool() {
      return CoreStatus.Ok;
    },
    submitBatch() {
      return { status: CoreStatus.Ok, opsEmitted: 0, layoutBoundariesHit: 0, reclaimedSlots: [] };
    },
    getBoundingClientRect() {
      return { x: 0, y: 0, width: 100, height: 40 };
    },
    drainEvents() {
      const out = pendingEvents.slice();
      pendingEvents.length = 0;
      return out;
    },
  };
  return jsi;
}

describe("Closed-loop blind-spot gates: DirectRuntime touch reachability, throw isolation & DirectHost unlink/span hygiene", () => {
  test("queued tap #2 targeting a leaving screen, covered screen, or hidden Android modal is dropped in the same drainPendingEvents batch", () => {
    const queue: Array<{ tag: number; name: string; payload?: Record<string, unknown> }> = [];
    let wakeCb: (() => void) | null = null;
    const errors: unknown[] = [];

    const rt = createDirectRuntime({
      jsi: createInMemoryJsi(queue),
      engineModule: {
        addListener(name, listener) {
          if (name === "directWake") wakeCb = listener as () => void;
          return { remove() {} };
        },
      },
      onError: (e) => errors.push(e),
    });
    setInvalidationSink((n, r) => rt.host.onInvalidate(n, r));

    try {

    const rootNode = new NativeNode("fragment");
    rootNode.surfaceRoot = true;
    const stack = new NativeNode("element", "native-stack");
    const screenA = new NativeNode("element", "native-screen");
    screenA.setProp("nativeProps", { activityState: 2 });

    let screenABackTaps = 0;
    const backBtn = new NativeNode("element", "native-view");
    backBtn.setProp("nativeProps", {
      onPress: () => {
        screenABackTaps++;
        // Tap #1 starts popping Screen A -> sets activityState = 0 (`leaving`).
        screenA.setProp("nativeProps", { activityState: 0, pointerEvents: "none" });
      },
    });
    appendNode(screenA, backBtn);
    appendNode(stack, screenA);

    let screenCPushTaps = 0;
    const screenC = new NativeNode("element", "native-screen");
    screenC.setProp("nativeProps", { activityState: 2 });
    const pushBtn = new NativeNode("element", "native-view");
    pushBtn.setProp("nativeProps", {
      onPress: () => {
        screenCPushTaps++;
        const screenD = new NativeNode("element", "native-screen");
        screenD.setProp("nativeProps", { activityState: 2 });
        appendNode(stack, screenD);
      },
    });
    appendNode(screenC, pushBtn);

    let modalTaps = 0;
    const modal = new NativeNode("element", "native-modal");
    modal.setProp("nativeProps", { visible: true });
    const modalBtn = new NativeNode("element", "native-view");
    modalBtn.setProp("nativeProps", {
      onPress: () => {
        modalTaps++;
        modal.setProp("nativeProps", { visible: false });
      },
    });
    appendNode(modal, modalBtn);

    appendNode(rootNode, stack);
    appendNode(rootNode, modal);

    rt.host.startSurface(1, rootNode, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
    rt.flush();

    const backTag = rt.host.tagOf(backBtn)!;
    const modalTag = rt.host.tagOf(modalBtn)!;
    expect(backTag).toBeGreaterThan(0);
    expect(modalTag).toBeGreaterThan(0);

    // 1. Two queued clicks on Screen A's back button in ONE batch: #1 marks Screen A leaving, #2 MUST be dropped.
    queue.push({ tag: backTag, name: "click", payload: {} }, { tag: backTag, name: "click", payload: {} });
    wakeCb!();
    expect(screenABackTaps).toBe(1);

    // 2. Two queued clicks on Android Modal button in ONE batch: #1 hides modal (visible=false), #2 MUST be dropped.
    queue.push({ tag: modalTag, name: "click", payload: {} }, { tag: modalTag, name: "click", payload: {} });
    wakeCb!();
    expect(modalTaps).toBe(1);

    // 3. Covered screen: mount Screen C on top of Screen A, queue 2 clicks on Screen C where #1 appends Screen D above C.
    appendNode(stack, screenC);
    rt.flush();
    const pushTag = rt.host.tagOf(pushBtn)!;
    queue.push({ tag: pushTag, name: "click", payload: {} }, { tag: pushTag, name: "click", payload: {} });
    wakeCb!();
    expect(screenCPushTaps).toBe(1);

    // 4. Mid-press screen hide: touchStart on live button -> screen flips leaving -> touchEnd converts to cancel (0 onPress).
    const screenE = new NativeNode("element", "native-screen");
    screenE.setProp("nativeProps", { activityState: 2 });
    let pressE = 0;
    let pressOutE = 0;
    const btnE = new NativeNode("element", "native-view");
    btnE.setProp("nativeProps", {
      onPress: () => { pressE++; },
      onPressOut: () => { pressOutE++; },
    });
    appendNode(screenE, btnE);
    appendNode(stack, screenE);
    rt.flush();
    const tagE = rt.host.tagOf(btnE)!;

    expect(rt.handleDirectEvent(tagE, "touchStart", { identifier: 1, pageX: 10, pageY: 10, locationX: 10, locationY: 10, timestamp: 10 })).toBe(true);
    screenE.setProp("nativeProps", { activityState: 0, pointerEvents: "none" });
    rt.handleDirectEvent(tagE, "touchEnd", { identifier: 1, pageX: 10, pageY: 10, locationX: 10, locationY: 10, timestamp: 40 });
    expect(pressE).toBe(0);
    expect(pressOutE).toBe(1);

    // 5. Event-handler throw isolation: throwing listener in event #1 must NOT drop events #2 & #3 in the same batch.
    const screenF = new NativeNode("element", "native-screen");
    screenF.setProp("nativeProps", { activityState: 2 });
    let survivedClick = 0;
    let survivedDismiss = 0;
    const throwBtn = new NativeNode("element", "native-view");
    throwBtn.setProp("nativeProps", { onPress: () => { throw new Error("boom-handler"); } });
    const okBtn = new NativeNode("element", "native-view");
    okBtn.setProp("nativeProps", { onPress: () => { survivedClick++; } });
    screenF.setProp("nativeProps", { activityState: 2, onDismissed: () => { survivedDismiss++; } });
    appendNode(screenF, throwBtn);
    appendNode(screenF, okBtn);
    appendNode(stack, screenF);
    rt.flush();

    queue.push(
      { tag: rt.host.tagOf(throwBtn)!, name: "click", payload: {} },
      { tag: rt.host.tagOf(okBtn)!, name: "click", payload: {} },
      { tag: rt.host.tagOf(screenF)!, name: "dismissed", payload: {} },
    );
    wakeCb!();
    expect(errors).toHaveLength(1);
    expect(survivedClick).toBe(1);
    expect(survivedDismiss).toBe(1);
    } finally {
      setInvalidationSink(null);
      rt.dispose();
    }
  });

  test("renderer.remove passes prevParent to DirectHost.onUnlink (never dirties root) and inline text spans stay lazy", () => {
    const transport: DirectEngineTransport = {
      loadStyleAtomPool() {
        return CoreStatus.Ok;
      },
      submitBatch(): DirectCommitResult {
        return { status: CoreStatus.Ok, opsEmitted: 0, layoutBoundariesHit: 0, reclaimedSlots: [] };
      },
      getBoundingClientRect() {
        return { x: 0, y: 0, width: 100, height: 40 };
      },
    };
    const host = new DirectHost(createHostContext({ transport }));
    setUnlinkSink((node, prevParent) => host.onUnlink(node, prevParent));

    try {
      const rootNode = new NativeNode("fragment");
      rootNode.surfaceRoot = true;
      const box = new NativeNode("element", "native-view");
      const childA = new NativeNode("element", "native-view");
      const childB = new NativeNode("element", "native-view");
      appendNode(box, childA);
      appendNode(box, childB);

      const textNode = new NativeNode("element", "native-text");
      const spans: NativeNode[] = [];
      for (let i = 0; i < 40; i++) {
        const sp = new NativeNode("element", "native-text");
        sp.setProp("style", { fontWeight: "700", color: "#1d9bf0" });
        const t = new NativeNode("text", "", `@user${i} `);
        appendNode(sp, t);
        appendNode(textNode, sp);
        spans.push(sp);
      }

      appendNode(rootNode, box);
      appendNode(rootNode, textNode);

      host.startSurface(9, rootNode, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
      host.flushAll();

      for (const sp of spans) {
        expect((sp as unknown as { _hostState: unknown })._hostState).toBeNull();
      }
      const lazySnap = spans[0]!.hostState as { tag: number; viewName: string; props: { style: { color: string } } } | null;
      expect(lazySnap).not.toBeNull();
      expect(lazySnap!.viewName).toBe("RCTVirtualText");
      expect(lazySnap!.tag).toBeGreaterThanOrEqual(0x60000002);
      expect(lazySnap!.props.style.color.toLowerCase()).toBe("#1d9bf0");

      const nodeMap = (host as unknown as { nodeMap: WeakMap<NativeNode, { childrenDirty: boolean }> }).nodeMap;
      const rootRec = nodeMap.get(rootNode)!;
      const boxRec = nodeMap.get(box)!;
      expect(rootRec.childrenDirty).toBe(false);
      expect(boxRec.childrenDirty).toBe(false);

      removeNode(childA);
      expect(boxRec.childrenDirty).toBe(true);
      expect(rootRec.childrenDirty).toBe(false);

      host.flushAll();
      host.stopSurface(9);
    } finally {
      setUnlinkSink(null);
    }
  });
});

const ROUTER_FIXTURE = `<script lang="ts">
  import RouterView from "expo-svelte/Router.svelte";
  import { createRouter, type Router, type StackNode } from "expo-svelte/router.svelte.ts";
  import NestedPage from "virtual:cl-nested.svelte";
  import LeafPage from "virtual:cl-leaf.svelte";

  let { onReady }: { onReady: (r: Router) => void } = $props();
  const leafLoad = async () => ({ component: LeafPage, layouts: [] });
  const nestedLoad = async () => ({ component: NestedPage, layouts: [] });
  const tree: StackNode = {
    kind: "stack",
    id: "root",
    path: "/",
    routes: [
      { kind: "page", id: "/", path: "/", presentation: "push", load: leafLoad },
      { kind: "page", id: "/thread", path: "/thread", presentation: "push", load: leafLoad },
      { kind: "page", id: "/actor", path: "/actor", presentation: "push", load: leafLoad },
      {
        kind: "stack",
        id: "sub",
        path: "/sub",
        layout: nestedLoad,
        routes: [
          { kind: "page", id: "/sub", path: "/sub", presentation: "push", load: leafLoad },
          { kind: "page", id: "/sub/detail", path: "/sub/detail", presentation: "push", load: leafLoad },
        ],
      },
    ],
  };
  const router = createRouter(tree, "/");
  onReady(router);
</script>
<RouterView {router} />`;

const NESTED_PAGE = `<script lang="ts">
  import RouterView from "expo-svelte/Router.svelte";
  import { useRouter, type Router } from "expo-svelte/router.svelte.ts";
  const router = useRouter();
  (globalThis as unknown as { __clNestedRouter?: Router }).__clNestedRouter = router;
</script>
<RouterView {router} />`;

const LEAF_PAGE = `<script lang="ts">
  let { url }: { url?: URL } = $props();
</script>
<native-view testID={url?.pathname ?? "leaf"} />`;

describe("Closed-loop router & back-dispatcher blind spots", () => {
  fakeHost();
  test("query-param drill-down ({ push: true }), screen-scoped back(key), post-dismiss absorption, nested index-0 dismissed, autoPrepared discard & 300-seed chaos", async () => {
    const tree: StackNode = {
      kind: "stack",
      id: "root",
      path: "/",
      routes: [
        { kind: "page", id: "/", path: "/", presentation: "push", load: async () => ({ component: (() => {}) as never, layouts: [] }) },
        { kind: "page", id: "/thread", path: "/thread", presentation: "push", load: async () => ({ component: (() => {}) as never, layouts: [] }) },
      ],
    };
    const targetB = resolve(tree, "/thread?uri=B");
    expect(plan({ root: { entries: ["/", "/thread?uri=A"] } }, targetB, { push: true })).toEqual([
      { node: "root", op: "push", href: "/thread?uri=B", presentation: "push" },
    ]);

    const plugin: Plugin = {
      name: "closed-loop-router-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /^expo-svelte\/Router\.svelte$/ }, () => ({ path: src("Router.svelte") }));
        builder.onResolve({ filter: /^expo-svelte\/router\.svelte\.ts$/ }, () => ({ path: src("router.svelte.ts") }));
        const virtuals: Record<string, string> = {
          "virtual:cl-root.svelte": ROUTER_FIXTURE,
          "virtual:cl-nested.svelte": NESTED_PAGE,
          "virtual:cl-leaf.svelte": LEAF_PAGE,
        };
        for (const [id, code] of Object.entries(virtuals)) {
          const fname = id.replace("virtual:", "");
          builder.onResolve({ filter: new RegExp(`^${id.replace(".", "\\.")}$`) }, () => ({
            path: resolvePath(tests, `navigation/fixtures/${fname}`),
          }));
          builder.onLoad({ filter: new RegExp(`${fname.replace(".", "\\.")}$`) }, async () => {
            const { componentOptions } = await import("../../src/compile-options.ts");
            const out = compile(code, componentOptions(fname));
            return { contents: out.js.code, loader: "js", resolveDir: tests };
          });
        }
      },
    };

    type MountedRouter = {
      readonly entries: readonly { key: number; url: URL }[];
      readonly screens: readonly { entry: { key: number }; leaving: boolean }[];
      readonly current: { key: number; url: URL };
      goto(href: string, options?: { replaceState?: boolean; reset?: boolean; push?: boolean }): void;
      prepare(href: string): { ready: Promise<boolean>; commit(): void; discard(): void };
      back(expectedKey?: number): boolean;
      dismissed(key: number): void;
      exited(key: number): void;
    };

    const m = await load<{
      startSurface: (tag: number, app: unknown, props: Record<string, unknown>) => unknown;
      stopSurface: (tag: number) => void;
      Root: unknown;
      triggerBack: () => boolean;
      tick: () => Promise<void>;
    }>({
      platform: "android",
      plugins: [plugin],
      stubs: {
        ...baseStubs("android"),
        "react-native/Libraries/Linking/Linking": `
          export default {
            addEventListener: () => ({ remove() {} }),
            getInitialURL: async () => null,
            openURL: async () => {},
          };
        `,
        "react-native/Libraries/Utilities/BackHandler": `
          const listeners = [];
          export const __triggerBack = () => {
            for (let i = listeners.length - 1; i >= 0; i--) {
              if (listeners[i]() === true) return true;
            }
            return false;
          };
          export default {
            addEventListener(_e, fn) {
              listeners.push(fn);
              return { remove() { const idx = listeners.indexOf(fn); if (idx !== -1) listeners.splice(idx, 1); } };
            },
          };
        `,
      },
      entry: `
        import 'svelte/internal/flags/async';
        export { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
        export { __triggerBack as triggerBack } from "react-native/Libraries/Utilities/BackHandler";
        export { default as Root } from "virtual:cl-root.svelte";
        export { tick } from "svelte";
      `,
    });

    let router!: MountedRouter;
    m.startSurface(91, m.Root, { onReady: (r: MountedRouter) => { router = r; } });
    await m.tick();
    await Promise.resolve();

    // 1. Same-route query drill-down with `{ push: true }` pushes a distinct screen entry.
    router.goto("/thread?uri=A", { push: true });
    await m.tick();
    const keyA = router.current.key;
    router.goto("/thread?uri=B", { push: true });
    await m.tick();
    const keyB = router.current.key;
    expect(router.entries.map((e) => e.url.pathname + e.url.search)).toEqual(["/", "/thread?uri=A", "/thread?uri=B"]);
    expect(keyB).not.toBe(keyA);

    // Default query update (no `push`) updates `url.search` in place.
    router.goto("/thread?uri=B&tab=likes");
    await m.tick();
    expect(router.entries).toHaveLength(3);
    expect(router.current.url.search).toBe("?uri=B&tab=likes");

    // 2. Screen-scoped `back(expectedKey)`: double-tapping Thread B's back button pops ONLY B, never A.
    expect(router.back(keyB)).toBe(true);
    expect(router.entries.map((e) => e.url.pathname + e.url.search)).toEqual(["/", "/thread?uri=A"]);
    expect(router.back(keyB)).toBe(false);
    expect(router.entries.map((e) => e.url.pathname + e.url.search)).toEqual(["/", "/thread?uri=A"]);

    // 3. Native `dismissed(keyA)` drops depth 2 -> 1; immediate queued hardwareBackPress is absorbed (never exits app!).
    router.dismissed(keyA);
    expect(router.entries.map((e) => e.url.pathname)).toEqual(["/"]);
    expect(m.triggerBack()).toBe(true);

    // 4. Nested stack `dismissed(key)` at `index === 0` (`baseBack = true`) delegates dismissal upward to `above`.
    router.goto("/sub");
    await m.tick();
    await Promise.resolve();
    await m.tick();
    const nested = (globalThis as unknown as { __clNestedRouter?: MountedRouter }).__clNestedRouter;
    expect(nested).toBeDefined();
    expect(router.entries.map((e) => e.url.pathname)).toEqual(["/", "/sub"]);
    expect(nested!.entries).toHaveLength(1);
    nested!.dismissed(nested!.entries[0]!.key);
    expect(router.entries.map((e) => e.url.pathname)).toEqual(["/"]);

    // 5. `autoPrepared` cleanup: preparing `/actor?handle=x` then navigating elsewhere resolves stale handle false.
    const handle = router.prepare("/actor?handle=x");
    router.goto("/thread?uri=C", { push: true });
    expect(await handle.ready).toBe(false);

    // 6. 300-seed adversarial slow-JS back/push/dismiss chaos loop (0 false exits right after native dismissal).
    for (let seed = 1; seed <= 300; seed++) {
      let s = BigInt(seed) * 0x9e3779b97f4a7c15n;
      const next = (n: number) => {
        s = (s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
        return Number((s >> 33n) % BigInt(n));
      };
      router.goto("/", { reset: true });
      for (let step = 0; step < 30; step++) {
        const op = next(5);
        if (op === 0 && router.entries.length < 5) {
          router.goto(`/thread?uri=p${seed}_${step}`, { push: true });
        } else if (op === 1 && router.entries.length > 1) {
          const k = router.current.key;
          expect(router.back(k)).toBe(true);
          expect(router.back(k)).toBe(false);
        } else if (op === 2 && router.entries.length === 2) {
          const k = router.current.key;
          router.dismissed(k);
          expect(router.entries).toHaveLength(1);
          expect(m.triggerBack()).toBe(true);
        } else if (op === 3) {
          const leaving = router.screens.find((sc) => sc.leaving);
          if (leaving) router.exited(leaving.entry.key);
        } else if (op === 4 && router.entries.length > 1) {
          expect(m.triggerBack()).toBe(true);
        }
        expect(router.entries.length).toBeGreaterThanOrEqual(1);
      }
    }

    m.stopSurface(91);
  });

  test("multi-pointer / dual-row simultaneous tap within one drain batch drops second row after first pushes and covers previous screen", () => {
    const queue: Array<{ tag: number; name: string; payload?: Record<string, unknown> }> = [];
    let wakeCb: (() => void) | null = null;
    const rt = createDirectRuntime({
      jsi: createInMemoryJsi(queue),
      engineModule: {
        addListener(name, listener) {
          if (name === "directWake") wakeCb = listener as () => void;
          return { remove() {} };
        },
      },
    });
    setInvalidationSink((n, r) => rt.host.onInvalidate(n, r));

    try {
      const rootNode = new NativeNode("fragment");
      rootNode.surfaceRoot = true;
      const stack = new NativeNode("element", "native-stack");
      const homeScreen = new NativeNode("element", "native-screen");
      homeScreen.setProp("nativeProps", { activityState: 2 });
      const rowA = new NativeNode("element", "native-view");
      const rowB = new NativeNode("element", "native-view");
      const pushed: string[] = [];

      const pushRoute = (id: string) => {
        pushed.push(id);
        // First row tap synchronously pushes a new active screen covering Home (`activityState = 0`).
        homeScreen.setProp("nativeProps", { activityState: 0 });
        const detail = new NativeNode("element", "native-screen");
        detail.setProp("nativeProps", { activityState: 2 });
        appendNode(stack, detail);
      };
      rowA.setProp("nativeProps", { onPress: () => pushRoute("rowA") });
      rowB.setProp("nativeProps", { onPress: () => pushRoute("rowB") });

      appendNode(homeScreen, rowA);
      appendNode(homeScreen, rowB);
      appendNode(stack, homeScreen);
      appendNode(rootNode, stack);

      rt.host.startSurface(92, rootNode, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
      rt.flush();

      const tagA = rt.host.tagOf(rowA)!;
      const tagB = rt.host.tagOf(rowB)!;
      expect(tagA).toBeGreaterThan(0);
      expect(tagB).toBeGreaterThan(0);

      // Two-finger simultaneous tap on sibling rows queued in the exact same native batch.
      queue.push({ tag: tagA, name: "click", payload: {} });
      queue.push({ tag: tagB, name: "click", payload: {} });
      wakeCb!();

      expect(pushed).toEqual(["rowA"]);
      rt.host.stopSurface(92);
    } finally {
      setInvalidationSink(null);
      rt.dispose();
    }
  });
});

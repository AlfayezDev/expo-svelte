/**
 * Mounted Fabric host + web SSR tests for #166:
 * - `<Portal>` & `<PortalHost>` deterministic `(layer, order)` z-ordering without OS `<Modal>` windows
 * - Svelte 5 `{#key}` simultaneous teardown + remount survival via synchronous backing list
 * - Coordinated LIFO + priority `useBackHandler` with `<Portal onRequestClose>` and `<Router>` priority ordering
 * - Android `importantForAccessibility="no-hide-descendants"` + iOS `accessibilityElementsHidden` / `accessibilityViewIsModal` toggling
 * - SSR-safe `.web.svelte` / `.web.ts` counterparts with zero `react-native` imports
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "esbuild";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
import { baseStubs, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import type { FakeNode } from "../support/host.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

const host = fakeHost();

function findByTestID(rootTag: number, id: string): FakeNode | undefined {
  return host.nodes(rootTag).find((n) => n.props.testID === id);
}

function findOverlayContainer(rootTag: number): FakeNode | undefined {
  return host.nodes(rootTag).find((n) => n.props.pointerEvents === "box-none" && n.children.every((c) => c.props.pointerEvents === "box-none"));
}

const CONTEXT_CHILD = `<script lang="ts">
  import { getContext } from "svelte";
  const session = getContext<{ user: string } | undefined>("test-session");
</script>
<native-view testID="portal-ctx-child" accessibilityLabel={session ? "session:" + session.user : "session:missing"} />`;

const CONTEXT_PROVIDER = `<script lang="ts">
  import { setContext, type Snippet } from "svelte";
  let { user, children }: { user: string; children: Snippet } = $props();
  setContext("test-session", { user });
</script>
{@render children()}`;

const FIXTURE = `<script lang="ts">
  import Portal from "expo-svelte/Portal.svelte";
  import PortalHost from "expo-svelte/PortalHost.svelte";
  import { hasActiveModalPortal } from "expo-svelte/portal.svelte.ts";
  import { useBackHandler } from "expo-svelte/back-handler.svelte.ts";
  import ContextProvider from "virtual:p166-provider.svelte";
  import ContextChild from "virtual:p166-child.svelte";

  let { ctrl }: {
    ctrl: {
      sheetA: boolean;
      sheetB: boolean;
      menu: boolean;
      toast: boolean;
      dialog: boolean;
      keyId: number;
      showKeyed: boolean;
      screenGuard: boolean;
      rebindTick: number;
      dismissKeyboard: boolean;
      ctxPortal?: boolean;
      events: string[];
    };
  } = $props();

  useBackHandler(() => {
    ctrl.events.push("screen-A-fallthrough");
    return false;
  }, { priority: 0 });

  useBackHandler(() => {
    ctrl.events.push("screen-B-guard");
    return true;
  }, { priority: 0, enabled: () => ctrl.screenGuard });
</script>

<PortalHost>
  <native-view testID="app-content" accessibilityLabel={hasActiveModalPortal() ? "modal-open" : "modal-closed"}>
    <native-view testID="screen-body" />

    <Portal open={ctrl.toast} layer={20}>
      <native-view testID="portal-toast" />
    </Portal>

    <Portal
      open={ctrl.sheetA}
      layer={0}
      modal={true}
      dismissKeyboardOnBack={ctrl.dismissKeyboard}
      onRequestClose={() => {
        void ctrl.rebindTick;
        ctrl.events.push("close-sheetA");
        ctrl.sheetA = false;
      }}
    >
      <native-view testID="portal-sheetA" />
    </Portal>

    <Portal
      open={ctrl.menu}
      layer={10}
      onRequestClose={() => {
        ctrl.events.push("close-menu");
        ctrl.menu = false;
      }}
    >
      <native-view testID="portal-menu" />
    </Portal>

    <Portal open={ctrl.sheetB} layer={0}>
      <native-view testID="portal-sheetB" />
    </Portal>

    <Portal
      open={ctrl.dialog}
      layer={15}
      modal={true}
      onRequestClose={() => {
        ctrl.events.push("close-dialog");
        ctrl.dialog = false;
      }}
    >
      <native-view testID="portal-dialog" />
    </Portal>

    {#if ctrl.showKeyed}
      {#key ctrl.keyId}
        <Portal open={true} layer={5}>
          <native-view testID={"portal-keyed-" + ctrl.keyId} />
        </Portal>
      {/key}
    {/if}

    <ContextProvider user="mohammed">
      <Portal open={Boolean(ctrl.ctxPortal)} layer={2}>
        <ContextChild />
      </Portal>
    </ContextProvider>
  </native-view>
</PortalHost>`;

type Ctrl = {
  sheetA: boolean;
  sheetB: boolean;
  menu: boolean;
  toast: boolean;
  dialog: boolean;
  keyId: number;
  showKeyed: boolean;
  screenGuard: boolean;
  rebindTick: number;
  dismissKeyboard: boolean;
  ctxPortal?: boolean;
  events: string[];
};

type Harness = {
  startSurface: (rootTag: number, app: unknown, props: Record<string, unknown>) => unknown;
  stopSurface: (rootTag: number) => void;
  Fixture: unknown;
  createCtrl: (initial: Ctrl) => Ctrl;
  hasActiveModalPortal: () => boolean;
  registerBackHandler: (fn: () => boolean | void, opts?: { priority?: number; enabled?: () => boolean }) => () => void;
  ROUTER_BACK_PRIORITY: number;
  triggerHardwareBack: () => boolean;
  backListenerCount: () => number;
  setKeyboardVisible: (visible: boolean) => void;
  keyboardDismissCount: () => number;
  tick: () => Promise<void>;
};

async function loadHarness(platform: "android" | "ios" = "android"): Promise<Harness> {
  const virtualPlugin: Plugin = {
    name: "portal-166-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^expo-svelte\/Portal\.svelte$/ }, () => ({ path: src("components/Portal.svelte") }));
      builder.onResolve({ filter: /^expo-svelte\/PortalHost\.svelte$/ }, () => ({ path: src("components/PortalHost.svelte") }));
      builder.onResolve({ filter: /^expo-svelte\/portal\.svelte\.ts$/ }, () => ({ path: src("portal.svelte.ts") }));
      builder.onResolve({ filter: /^expo-svelte\/back-handler\.svelte\.ts$/ }, () => ({ path: src("back-handler.svelte.ts") }));
      builder.onResolve({ filter: /^virtual:p166-fixture\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p166-virtual.svelte") }));
      builder.onLoad({ filter: /p166-virtual\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        const out = compile(FIXTURE, componentOptions("p166-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p166-provider\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p166-provider.svelte") }));
      builder.onLoad({ filter: /p166-provider\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        const out = compile(CONTEXT_PROVIDER, componentOptions("p166-provider.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p166-child\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p166-child.svelte") }));
      builder.onLoad({ filter: /p166-child\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        const out = compile(CONTEXT_CHILD, componentOptions("p166-child.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p166-ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "components/fixtures/p166-ctrl.svelte.ts") }));
      builder.onLoad({ filter: /p166-ctrl\.svelte\.ts$/ }, async () => {
        const { compileModule } = await import("svelte/compiler");
        const out = compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", { filename: "p166-ctrl.svelte.ts", generate: "client", dev: false });
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
    },
  };

  return load<Harness>({
    platform,
    plugins: [virtualPlugin],
    stubs: {
      ...baseStubs(platform),
      ...reanimatedStubs,
      "react-native/Libraries/Utilities/BackHandler": `
        const listeners = [];
        export const __triggerBack = () => {
          for (let i = listeners.length - 1; i >= 0; i--) {
            if (listeners[i]() === true) return true;
          }
          return false;
        };
        export const __backCount = () => listeners.length;
        export default {
          addEventListener(_event, fn) {
            listeners.push(fn);
            return { remove() { const idx = listeners.indexOf(fn); if (idx !== -1) listeners.splice(idx, 1); } };
          },
        };
      `,
      "react-native/Libraries/Components/Keyboard/Keyboard": `
        let visible = false;
        let dismissed = 0;
        export const __setKeyboardVisible = (next) => { visible = next; };
        export const __dismissCount = () => dismissed;
        export default {
          isVisible: () => visible,
          dismiss: () => { dismissed++; visible = false; },
        };
      `,
    },
    entry: `
      export { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      export { hasActiveModalPortal } from ${JSON.stringify(src("portal.svelte.ts"))};
      export { registerBackHandler, ROUTER_BACK_PRIORITY } from ${JSON.stringify(src("back-handler.svelte.ts"))};
      export { __triggerBack as triggerHardwareBack, __backCount as backListenerCount } from "react-native/Libraries/Utilities/BackHandler";
      export { __setKeyboardVisible as setKeyboardVisible, __dismissCount as keyboardDismissCount } from "react-native/Libraries/Components/Keyboard/Keyboard";
      export { default as Fixture } from "virtual:p166-fixture.svelte";
      export { createCtrl } from "virtual:p166-ctrl.svelte.ts";
      export { tick } from "svelte";
    `,
  });
}

describe("#166: <Portal>, <PortalHost>, LIFO useBackHandler, and Android modal accessibility isolation", () => {
  test("z-order sorting, {#key} replacement survival, LIFO BackHandler priority, and Android/iOS modal a11y hiding", async () => {
    const h = await loadHarness();
    const ctrl = h.createCtrl({
      sheetA: false,
      sheetB: false,
      menu: false,
      toast: false,
      dialog: false,
      keyId: 1,
      showKeyed: false,
      screenGuard: true,
      rebindTick: 0,
      dismissKeyboard: false,
      events: [],
    });

    h.startSurface(81, h.Fixture, { ctrl });
    await h.tick();
    await Promise.resolve();

    const flushAll = async () => {
      await h.tick();
      await Promise.resolve();
      await Promise.resolve();
    };

    // 1. No portals open: zero overlay container mounted, no OS RCTModalHostView, underlying content accessible.
    expect(findOverlayContainer(81)).toBeUndefined();
    expect(host.nodes(81).some((n) => n.name === "RCTModalHostView")).toBe(false);
    expect(h.hasActiveModalPortal()).toBe(false);
    const contentWrapper = () => host.nodes(81).find((n) => n.children.some((c) => c.props.testID === "app-content"))!;
    expect(contentWrapper().props.importantForAccessibility ?? "auto").toBe("auto");
    expect(findByTestID(81, "app-content")!.props.accessibilityLabel).toBe("modal-closed");
    // Only 1 single native BackHandler listener is attached even with multiple `useBackHandler` calls.
    expect(h.backListenerCount()).toBe(1);

    // 2. Deterministic z-ordering across layers `(layer, order)`:
    // Mount toast (layer 20), sheetA (layer 0), menu (layer 10), sheetB (layer 0).
    ctrl.toast = true;
    ctrl.sheetA = true;
    ctrl.menu = true;
    ctrl.sheetB = true;
    await flushAll();

    const overlay = findOverlayContainer(81)!;
    expect(overlay).toBeDefined();
    expect(host.nodes(81).some((n) => n.name === "RCTModalHostView")).toBe(false);
    const renderedOrder = overlay.children.map((layer) => layer.children[0]?.props.testID);
    expect(renderedOrder).toEqual(["portal-sheetA", "portal-sheetB", "portal-menu", "portal-toast"]);

    // 3. Android modal accessibility isolation when sheetA (`layer: 0, modal: true`) is active:
    // Underlying content is hidden (`no-hide-descendants`); toast/menu ABOVE sheetA stay accessible (`auto`).
    expect(h.hasActiveModalPortal()).toBe(true);
    expect(findByTestID(81, "app-content")!.props.accessibilityLabel).toBe("modal-open");
    expect(contentWrapper().props.importantForAccessibility).toBe("no-hide-descendants");
    expect(overlay.children[0]!.props.importantForAccessibility ?? "auto").toBe("auto");
    expect(overlay.children[3]!.props.importantForAccessibility ?? "auto").toBe("auto");

    // Open a higher modal (`dialog` at `layer: 15, modal: true`): lower modal (`sheetA`) and `sheetB`/`menu` become obscured!
    ctrl.dialog = true;
    await flushAll();
    const overlay2 = findOverlayContainer(81)!;
    expect(overlay2.children.map((layer) => layer.children[0]?.props.testID)).toEqual([
      "portal-sheetA",
      "portal-sheetB",
      "portal-menu",
      "portal-dialog",
      "portal-toast",
    ]);
    // Indices 0, 1, 2 are below top modal (index 3) -> obscured on Android!
    for (const idx of [0, 1, 2]) {
      expect(overlay2.children[idx]!.props.importantForAccessibility).toBe("no-hide-descendants");
    }
    // Index 3 (`portal-dialog`) is the active top modal; Index 4 (`portal-toast`) above it remains accessible.
    expect(overlay2.children[3]!.props.importantForAccessibility ?? "auto").toBe("auto");
    expect(overlay2.children[4]!.props.importantForAccessibility ?? "auto").toBe("auto");

    // 4. Svelte 5 `{#key}` simultaneous teardown + remount survival:
    ctrl.showKeyed = true;
    await flushAll();
    expect(findByTestID(81, "portal-keyed-1")).toBeDefined();
    ctrl.keyId = 2;
    await flushAll();
    expect(findByTestID(81, "portal-keyed-1")).toBeUndefined();
    expect(findByTestID(81, "portal-keyed-2")).toBeDefined();
    ctrl.keyId = 3;
    await flushAll();
    expect(findByTestID(81, "portal-keyed-2")).toBeUndefined();
    expect(findByTestID(81, "portal-keyed-3")).toBeDefined();
    ctrl.showKeyed = false;
    await flushAll();
    expect(findByTestID(81, "portal-keyed-3")).toBeUndefined();

    // 5. Coordinated Back button order:
    // Rebind `sheetA` callback to verify parent re-renders never break layer/LIFO ordering.
    ctrl.rebindTick = 1;
    await flushAll();

    // Register a simulated router handler at `ROUTER_BACK_PRIORITY` (-1000).
    const unbindRouter = h.registerBackHandler(() => {
      ctrl.events.push("router-back");
      return true;
    }, { priority: h.ROUTER_BACK_PRIORITY });

    // Back 1: topmost closable portal is `dialog` (layer 15).
    expect(h.triggerHardwareBack()).toBe(true);
    await flushAll();
    expect(ctrl.dialog).toBe(false);
    expect(ctrl.events).toEqual(["close-dialog"]);

    // Back 2: next topmost closable portal is `menu` (layer 10).
    expect(h.triggerHardwareBack()).toBe(true);
    await flushAll();
    expect(ctrl.menu).toBe(false);
    expect(ctrl.events).toEqual(["close-dialog", "close-menu"]);

    // Back 3 with `dismissKeyboardOnBack={true}` while keyboard is visible: dismisses keyboard first without closing `sheetA`.
    ctrl.dismissKeyboard = true;
    h.setKeyboardVisible(true);
    await flushAll();
    expect(h.triggerHardwareBack()).toBe(true);
    await flushAll();
    expect(h.keyboardDismissCount()).toBe(1);
    expect(ctrl.sheetA).toBe(true);

    // Back 4 (keyboard now hidden): closes `sheetA` (layer 0), restoring underlying accessibility immediately!
    expect(h.triggerHardwareBack()).toBe(true);
    await flushAll();
    expect(ctrl.sheetA).toBe(false);
    expect(h.hasActiveModalPortal()).toBe(false);
    expect(contentWrapper().props.importantForAccessibility).toBe("auto");

    // Back 5: no closable portals left -> screen-level LIFO `useBackHandler` B (`screenGuard: true`) consumes it!
    expect(h.triggerHardwareBack()).toBe(true);
    expect(ctrl.events).toEqual(["close-dialog", "close-menu", "close-sheetA", "screen-B-guard"]);

    // Back 6: disable `screenGuard` -> skips B, runs A (returns false), falls through to router!
    ctrl.screenGuard = false;
    await flushAll();
    expect(h.triggerHardwareBack()).toBe(true);
    expect(ctrl.events).toEqual(["close-dialog", "close-menu", "close-sheetA", "screen-B-guard", "screen-A-fallthrough", "router-back"]);

    unbindRouter();
    h.stopSurface(81);
    await flushAll();
    // Native BackHandler listener is cleanly detached once all handlers unmount!
    expect(h.backListenerCount()).toBe(0);
  });

  test("iOS modal accessibility isolation sets accessibilityElementsHidden and accessibilityViewIsModal and restores on close", async () => {
    const h = await loadHarness("ios");
    const ctrl = h.createCtrl({
      sheetA: false,
      sheetB: false,
      menu: false,
      toast: true,
      dialog: false,
      keyId: 1,
      showKeyed: false,
      screenGuard: false,
      rebindTick: 0,
      dismissKeyboard: false,
      events: [],
    });

    h.startSurface(82, h.Fixture, { ctrl });
    const flushAll = async () => {
      await h.tick();
      await Promise.resolve();
      await Promise.resolve();
    };
    await flushAll();

    const contentWrapper = () => host.nodes(82).find((n) => n.children.some((c) => c.props.testID === "app-content"))!;
    expect(contentWrapper().props.accessibilityElementsHidden ?? false).toBe(false);

    ctrl.sheetA = true;
    await flushAll();
    expect(contentWrapper().props.accessibilityElementsHidden).toBe(true);
    const overlay = findOverlayContainer(82)!;
    expect(overlay.children[0]!.props.accessibilityViewIsModal).toBe(true);
    expect(overlay.children[0]!.props.accessibilityElementsHidden ?? false).toBe(false);
    expect(overlay.children[1]!.props.accessibilityElementsHidden ?? false).toBe(false);

    ctrl.dialog = true;
    await flushAll();
    const overlay2 = findOverlayContainer(82)!;
    // sheetA (idx 0) is now obscured by dialog (idx 1); toast (idx 2) above dialog stays accessible.
    expect(overlay2.children[0]!.props.accessibilityElementsHidden).toBe(true);
    expect(overlay2.children[1]!.props.accessibilityViewIsModal).toBe(true);
    expect(overlay2.children[1]!.props.accessibilityElementsHidden ?? false).toBe(false);
    expect(overlay2.children[2]!.props.accessibilityElementsHidden ?? false).toBe(false);

    ctrl.dialog = false;
    ctrl.sheetA = false;
    await flushAll();
    expect(contentWrapper().props.accessibilityElementsHidden).toBe(false);

    h.stopSurface(82);
  });

  test("preserves Svelte 5 ancestor contexts across <Portal> into an outer <PortalHost>", async () => {
    const h = await loadHarness("android");
    const ctrl = h.createCtrl({
      sheetA: false,
      sheetB: false,
      menu: false,
      toast: false,
      dialog: false,
      keyId: 1,
      showKeyed: false,
      screenGuard: false,
      rebindTick: 0,
      dismissKeyboard: false,
      ctxPortal: false,
      events: [],
    });
    h.startSurface(30, h.Fixture, { ctrl });
    await h.tick();
    expect(findByTestID(30, "portal-ctx-child")).toBeUndefined();

    ctrl.ctxPortal = true;
    await h.tick();
    const child = findByTestID(30, "portal-ctx-child");
    expect(child).toBeDefined();
    expect(child?.props.accessibilityLabel).toBe("session:mohammed");

    ctrl.ctxPortal = false;
    await h.tick();
    expect(findByTestID(30, "portal-ctx-child")).toBeUndefined();
    h.stopSurface(30);
  });

  test("web counterparts (Portal.web.svelte, PortalHost.web.svelte, back-handler.web.ts) are SSR-safe with zero react-native imports", async () => {
    const pkgRoot = resolve(tests, "..");
    for (const rel of [
      "src/back-handler.web.ts",
      "src/portal.web.svelte.ts",
      "src/components/Portal.web.svelte",
      "src/components/PortalHost.web.svelte",
      "src/components/PortalScope.svelte",
    ]) {
      const text = readFileSync(resolve(pkgRoot, rel), "utf8");
      expect(text).not.toContain("react-native");
    }

    // Verify `back-handler.web.ts` is a pure SSR-safe no-op.
    const webBack = await import("../../src/back-handler.web.ts");
    const unsub = webBack.registerBackHandler(() => true, { priority: 10 });
    expect(webBack.dispatchBackPress()).toBe(false);
    unsub();

    // Compile `PortalHost.web.svelte` + `Portal.web.svelte` for SSR (`generate: "server"`) and execute `svelte/server` `render()`.
    const dir = mkdtempSync(join(pkgRoot, ".tmp-portal-ssr-"));
    try {
      const portalWebSrc = readFileSync(resolve(pkgRoot, "src/components/Portal.web.svelte"), "utf8").replace(
        "../portal.web.svelte.ts",
        "./portal-state.web.mjs",
      );
      const hostWebSrc = readFileSync(resolve(pkgRoot, "src/components/PortalHost.web.svelte"), "utf8")
        .replace("../portal.web.svelte.ts", "./portal-state.web.mjs")
        .replace("./PortalScope.svelte", "./PortalScope.mjs");
      const scopeSrc = readFileSync(resolve(pkgRoot, "src/components/PortalScope.svelte"), "utf8");
      const portalModSrc = readFileSync(resolve(pkgRoot, "src/portal.web.svelte.ts"), "utf8");
      const { compileModule } = await import("svelte/compiler");
      const { transform } = await import("esbuild");
      const jsMod = (await transform(portalModSrc, { loader: "ts" })).code;
      writeFileSync(join(dir, "portal-state.web.mjs"), compileModule(jsMod, { filename: "portal.web.svelte.ts", generate: "server" }).js.code);
      writeFileSync(join(dir, "PortalScope.mjs"), compile(scopeSrc, { filename: "PortalScope.svelte", generate: "server" }).js.code);
      writeFileSync(join(dir, "Portal.web.mjs"), compile(portalWebSrc, { filename: "Portal.web.svelte", generate: "server" }).js.code);
      writeFileSync(join(dir, "PortalHost.web.mjs"), compile(hostWebSrc, { filename: "PortalHost.web.svelte", generate: "server" }).js.code);

      const pageSvelte = `<script>
        import PortalHost from "./PortalHost.web.mjs";
        import Portal from "./Portal.web.mjs";
      </script>
      <PortalHost>
        <main>Hello SSR</main>
        <Portal open={true} layer={5} modal={true}><p>Overlay</p></Portal>
      </PortalHost>`;
      writeFileSync(join(dir, "Page.mjs"), compile(pageSvelte, { filename: "Page.svelte", generate: "server" }).js.code);

      const { default: Page } = await import(join(dir, "Page.mjs"));
      const html = render(Page);
      expect(html.body).toContain("<main>Hello SSR</main>");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

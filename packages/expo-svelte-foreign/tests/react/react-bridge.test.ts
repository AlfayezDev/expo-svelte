import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { load, src } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import { type FakeNode, flatten, settle } from "../support/host.ts";
import type { BridgeLog } from "./fixtures/react-bridge-fixture.svelte";

const host = fakeHost();

type Surface = Pick<typeof import("../../src/fabric/host.ts"), "startSurface" | "stopSurface"> & {
  tick: () => Promise<void>;
  Fixture: Parameters<typeof import("../../src/fabric/host.ts").startSurface>[1];
  defineViewKind: typeof import("../../src/fabric/view-configs.ts").defineViewKind;
};

const entry = `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures/react-bridge-fixture.svelte"))};
  import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
  import { defineViewKind } from ${JSON.stringify(src("fabric/view-configs.ts"))};
  import { tick } from "svelte";
  export { startSurface, stopSurface, defineViewKind, tick, Fixture };`;

const find = (nodes: FakeNode[], name: string): FakeNode[] => flatten(nodes).filter((node) => node.name === name);
const byTestId = (nodes: FakeNode[], id: string): FakeNode | undefined =>
  flatten(nodes).find((node) => (node.props as { testID?: string }).testID === id);

describe("expo-svelte/react bridge (native reconciler + sveltify + portals)", () => {
  test("mounts foreign GPU views, preserves zero-wrapper direct Skia nesting, bridges React Context through Svelte views, and cleans up on unmount", async () => {
    const m = await load<Surface>({ entry, viewConfigs: "real" });
    // Register foreign view configs matching WebGPUView & SkiaPictureView
    m.defineViewKind("WebGPUView", { plain: "contextId" });
    m.defineViewKind("SkiaPictureView", { plain: "" });

    const log: BridgeLog = {
      mounts: 0,
      unmounts: 0,
      canvasRenders: 0,
      circleRenders: 0,
      directCanvasChildrenTypes: [],
      consumerDevices: [],
      refHandles: [],
      nodeHandleTags: [],
      skiaShadowNodes: [],
      lastLayoutWidth: null,
    };

    const app = m.startSurface(31, m.Fixture, { log }) as {
      setContextId: (id: number) => void;
      setShowGpu: (v: boolean) => void;
      setDevice: (d: string) => void;
      setRadius: (r: number) => void;
      setCircles: (next: Array<{ id: number; cx: number }>) => void;
      setShowMixedSvelte: (v: boolean) => void;
      getGpuHandle: () => { getTag: () => number | null; ping: (msg: string) => void } | null;
    };
    await settle(m);

    const rootTree = host.roots[31] ?? [];
    const allNodes = flatten(rootTree);

    // 1. Zero `native-slot` Fabric views exist — `native-slot` flattens transparently in Fabric!
    expect(allNodes.some((n) => n.name === "native-slot")).toBe(false);

    // 2. WebGPU foreign view mounted directly with `contextId` prop & typed forwardRef handle + `findNodeHandle`!
    const webgpuNodes = find(rootTree, "WebGPUView");
    expect(webgpuNodes).toHaveLength(1);
    expect((webgpuNodes[0]!.props as { contextId?: number }).contextId).toBe(1);
    expect(log.mounts).toBe(1);
    expect(log.unmounts).toBe(0);
    expect(typeof log.nodeHandleTags[0]).toBe("number");
    expect(app.getGpuHandle()?.getTag()).toBe(webgpuNodes[0]!.tag);

    // Dispatch command through forwardRef -> useImperativeHandle -> HostHandle -> Fabric binding!
    host.calls.length = 0;
    app.getGpuHandle()?.ping("draw");
    expect(host.calls).toContain(`dispatchCommand ${webgpuNodes[0]!.tag} ping ["draw"]`);

    // Dispatch native `topLayout` event onto the React RCTView wrapper -> verify SyntheticEvent callback fires!
    const webgpuParent = flatten(rootTree).find((n) => n.children.some((c) => c.name === "WebGPUView"));
    expect(webgpuParent).toBeDefined();
    host.emit(webgpuParent!.target, "topLayout", { layout: { x: 0, y: 0, width: 390, height: 240 } });
    expect(log.lastLayoutWidth).toBe(390);

    // 3. Reactive Svelte prop update updates WebGPUView WITHOUT remounting!
    app.setContextId(42);
    await settle(m);
    const updatedWebgpu = find(host.roots[31] ?? [], "WebGPUView");
    expect((updatedWebgpu[0]!.props as { contextId?: number }).contextId).toBe(42);
    expect(log.mounts).toBe(1);
    expect(log.unmounts).toBe(0);

    // 4. Skia-style direct nested React components: ZERO host wrapper nodes inside `<react.FakeSkiaCanvas>`,
    //    AND Reanimated-style callback `ref` receives a live Fabric shadow node synchronously during mount!
    expect(log.skiaShadowNodes.length).toBeGreaterThanOrEqual(1);
    expect(log.skiaShadowNodes[0]).toBeTruthy();
    expect(log.directCanvasChildrenTypes).toEqual(["component:SlotBridge"]);
    expect(byTestId(host.roots[31] ?? [], "skia-group-0.9")).toBeDefined();
    expect(byTestId(host.roots[31] ?? [], "skia-circle-10-40")).toBeDefined();
    expect(byTestId(host.roots[31] ?? [], "skia-circle-50-40")).toBeDefined();

    // Fine-grained prop update on nested `<react.FakeSkiaCircle r={radius} />` re-renders Circles WITHOUT re-rendering Canvas!
    const canvasRendersBefore = log.canvasRenders;
    const circleRendersBefore = log.circleRenders;
    app.setRadius(99);
    await settle(m);
    expect(log.canvasRenders).toBe(canvasRendersBefore);
    expect(log.circleRenders).toBeGreaterThan(circleRendersBefore);
    expect(byTestId(host.roots[31] ?? [], "skia-circle-10-99")).toBeDefined();
    expect(byTestId(host.roots[31] ?? [], "skia-circle-50-99")).toBeDefined();

    // Dynamic `{#each}` update inside `<react.FakeSkiaGroup>` reorders/adds circles cleanly!
    app.setCircles([{ id: 3, cx: 75 }]);
    await settle(m);
    expect(byTestId(host.roots[31] ?? [], "skia-circle-10-99")).toBeUndefined();
    expect(byTestId(host.roots[31] ?? [], "skia-circle-75-99")).toBeDefined();

    // 5. React Context flows RIGHT THROUGH Svelte's `<native-view testID="svelte-middle-wrapper">` via portals!
    const middle = byTestId(host.roots[31] ?? [], "svelte-middle-wrapper");
    expect(middle).toBeDefined();
    expect(byTestId(middle!.children, "consumer-deep-gpu-0")).toBeDefined();
    expect(log.consumerDevices).toContain("deep:gpu-0");

    // Updating Provider prop propagates React Context across the Svelte middle wrapper!
    app.setDevice("gpu-1");
    await settle(m);
    const middleAfter = byTestId(host.roots[31] ?? [], "svelte-middle-wrapper");
    expect(byTestId(middleAfter!.children, "consumer-deep-gpu-1")).toBeDefined();
    expect(log.consumerDevices).toContain("deep:gpu-1");

    // 6. Mixed React + Svelte siblings inside a React Provider preserve exact order AND Context!
    const topView = (host.roots[31] ?? [])[0]!;
    const mixedIds = topView.children.map((c) => (c.props as { testID?: string }).testID).filter(Boolean);
    const siblingIdx = mixedIds.indexOf("consumer-sibling-mixed-gpu");
    const svelteSiblingIdx = mixedIds.indexOf("svelte-mixed-sibling");
    expect(siblingIdx).toBeGreaterThanOrEqual(0);
    expect(svelteSiblingIdx).toBeGreaterThan(siblingIdx);

    // Toggling the Svelte sibling off dynamically keeps `<react.DeviceConsumer>` intact with Context!
    app.setShowMixedSvelte(false);
    await settle(m);
    expect(byTestId(host.roots[31] ?? [], "svelte-mixed-sibling")).toBeUndefined();
    expect(byTestId(host.roots[31] ?? [], "consumer-sibling-mixed-gpu")).toBeDefined();

    // 7. Standalone `<ReactView component={DeviceConsumer} props={{ label: "standalone" }} />` works too!
    expect(byTestId(host.roots[31] ?? [], "consumer-standalone-none")).toBeDefined();

    // 8. Unmounting `{#if showGpu}` runs React `useEffect` cleanup (e.g. `RNWebGPU.destroyContext`) and removes `WebGPUView`!
    app.setShowGpu(false);
    await settle(m);
    expect(log.unmounts).toBe(1);
    expect(find(host.roots[31] ?? [], "WebGPUView")).toHaveLength(0);

    m.stopSurface(31);
  });
});

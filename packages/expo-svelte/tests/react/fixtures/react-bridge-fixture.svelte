<script lang="ts">
  import { createContext, createElement, forwardRef, useContext, useEffect, useImperativeHandle, useRef, type ReactNode } from "react";
  import { findNodeHandle, getNodeFromInternalInstanceHandle } from "../../../src/fabric/renderer-stub.ts";
  import { ReactView, sveltify } from "../../../src/react/index.ts";

  export type BridgeLog = {
    mounts: number;
    unmounts: number;
    canvasRenders: number;
    circleRenders: number;
    directCanvasChildrenTypes: string[];
    consumerDevices: string[];
    refHandles: unknown[];
    nodeHandleTags: Array<number | null>;
    skiaShadowNodes: unknown[];
    lastLayoutWidth: number | null;
  };

  let { log }: { log: BridgeLog } = $props();

  const DeviceContext = createContext("none");

  function DeviceProvider({ device, children }: { device: string; children?: ReactNode }) {
    return createElement(DeviceContext.Provider, { value: device }, children);
  }

  function DeviceConsumer({ label }: { label: string }) {
    const dev = useContext(DeviceContext);
    log.consumerDevices.push(`${label}:${dev}`);
    return createElement("RCTView", { testID: `consumer-${label}-${dev}` }, createElement("RCTText", null, `${label}=${dev}`));
  }

  type WebGPUHandle = { getTag: () => number | null; ping: (msg: string) => void };
  const FakeWebGPUCanvas = forwardRef<WebGPUHandle, { contextId: number; style?: Record<string, unknown>; onLayout?: (e: { nativeEvent: { layout: { width: number } } }) => void }>(
    function FakeWebGPUCanvas({ contextId, style, onLayout }, ref) {
      const nativeRef = useRef<{ dispatchCommand?: (name: string, args?: unknown[]) => void; tag?: number } | null>(null);
      useEffect(() => {
        log.mounts++;
        log.refHandles.push(nativeRef.current);
        log.nodeHandleTags.push(findNodeHandle(nativeRef.current));
        return () => {
          log.unmounts++;
        };
      }, []);
      useImperativeHandle(ref, () => ({
        getTag: () => findNodeHandle(nativeRef.current),
        ping: (msg: string) => nativeRef.current?.dispatchCommand?.("ping", [msg]),
      }));
      return createElement(
        "RCTView",
        { style, onLayout },
        createElement("WebGPUView", { ref: nativeRef, contextId, style: { flex: 1 } }),
      );
    },
  );

  // Simulates a Skia-like custom-reconciler Canvas that inspects its direct React children
  // (verifying zero host wrapper views are injected between Canvas -> Group -> Circle).
  function FakeSkiaCanvas({ style, children }: { style?: Record<string, unknown>; children?: ReactNode }) {
    log.canvasRenders++;
    const items = Array.isArray(children) ? children : children ? [children] : [];
    log.directCanvasChildrenTypes = items.map((item) => {
      if (item !== null && typeof item === "object" && "type" in item) {
        const t = (item as { type: unknown }).type;
        return typeof t === "string" ? `host:${t}` : `component:${(t as { name?: string }).name ?? "fn"}`;
      }
      return typeof item;
    });
    return createElement("SkiaPictureView", {
      style,
      ref: (instance: { __internalInstanceHandle?: unknown } | null) => {
        if (!instance) return;
        const internal = instance.__internalInstanceHandle;
        const shadow = getNodeFromInternalInstanceHandle(internal);
        log.skiaShadowNodes.push(shadow);
      },
    }, children);
  }

  function FakeSkiaGroup({ opacity, children }: { opacity: number; children?: ReactNode }) {
    return createElement("RCTView", { testID: `skia-group-${opacity}` }, children);
  }

  function FakeSkiaCircle({ cx, r }: { cx: number; r: number }) {
    log.circleRenders++;
    return createElement("RCTView", { testID: `skia-circle-${cx}-${r}` });
  }

  const react = sveltify({
    DeviceProvider,
    DeviceConsumer,
    FakeWebGPUCanvas,
    FakeSkiaCanvas,
    FakeSkiaGroup,
    FakeSkiaCircle,
  });

  let showGpu = $state(true);
  let contextId = $state(1);
  let device = $state("gpu-0");
  let radius = $state(40);
  let circles = $state([{ id: 1, cx: 10 }, { id: 2, cx: 50 }]);
  let showMixedSvelte = $state(true);
  let gpuHandle: WebGPUHandle | null = null;

  export function setContextId(id: number): void { contextId = id; }
  export function setShowGpu(v: boolean): void { showGpu = v; }
  export function setDevice(d: string): void { device = d; }
  export function setRadius(r: number): void { radius = r; }
  export function setCircles(next: Array<{ id: number; cx: number }>): void { circles = next; }
  export function setShowMixedSvelte(v: boolean): void { showMixedSvelte = v; }
  export function getGpuHandle(): WebGPUHandle | null { return gpuHandle; }
</script>

<native-view style={{ flex: 1 }}>
  {#if showGpu}
    <react.FakeWebGPUCanvas
      ref={(h) => { gpuHandle = h; }}
      {contextId}
      style={{ flex: 1 }}
      onLayout={(e) => { log.lastLayoutWidth = e.nativeEvent.layout.width; }}
    />
  {/if}

  <react.FakeSkiaCanvas style={{ height: 200 }}>
    <react.FakeSkiaGroup opacity={0.9}>
      {#each circles as item (item.id)}
        <react.FakeSkiaCircle cx={item.cx} r={radius} />
      {/each}
    </react.FakeSkiaGroup>
  </react.FakeSkiaCanvas>

  <react.DeviceProvider {device}>
    <native-view testID="svelte-middle-wrapper">
      <react.DeviceConsumer label="deep" />
    </native-view>
  </react.DeviceProvider>

  <react.DeviceProvider device="mixed-gpu">
    <react.DeviceConsumer label="sibling" />
    {#if showMixedSvelte}
      <native-view testID="svelte-mixed-sibling" />
    {/if}
  </react.DeviceProvider>

  <ReactView component={DeviceConsumer} props={{ label: "standalone" }} />
</native-view>

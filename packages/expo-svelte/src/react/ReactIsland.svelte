<script lang="ts">
  import { createElement } from "react";
  import { getAllContexts, getContext, untrack, type Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import ChildrenHost from "./ChildrenHost.svelte";
  import { createCollector, createPortal, createRoot, mountChildrenHost, type CollectorHandle, type MountedReactRoot } from "./driver";
  import { REACT_BRIDGE_CTX, REACT_COMPONENT_KEY, ReactSlot, SlotBridge, type ReactBridgeContext } from "./slot.ts";
  import type { ReactComponentType } from "./types.ts";

  let rawProps: Record<string | symbol, unknown> = $props();

  const parentCtx = getContext<ReactBridgeContext | undefined>(REACT_BRIDGE_CTX);
  const inheritedContexts = getAllContexts();

  function readComponent(): ReactComponentType {
    const bound = rawProps[REACT_COMPONENT_KEY] as ReactComponentType | undefined;
    if (bound) return bound;
    return rawProps.component as ReactComponentType;
  }

  function readChildren(): Snippet | undefined {
    const value = rawProps.children;
    return typeof value === "function" ? (value as Snippet) : undefined;
  }

  function snapshotReactProps(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const bound = rawProps[REACT_COMPONENT_KEY] !== undefined;
    if (!bound) {
      // `<ReactView component={Comp} props={{ ... }} />` form
      const forwarded = rawProps.props as Record<string, unknown> | undefined;
      if (forwarded && typeof forwarded === "object") {
        for (const key of Object.keys(forwarded)) {
          if (key !== "children" && key !== "key") out[key] = forwarded[key];
        }
      }
      return out;
    }
    // `sveltify` form: `<react.Comp ...props />`
    for (const key of Object.keys(rawProps)) {
      if (key === "children" || key === "key") continue;
      out[key] = rawProps[key];
    }
    return out;
  }

  const slot = new ReactSlot(untrack(readComponent), untrack(snapshotReactProps));

  // Track every reactive Svelte prop read and forward changes to this slot's React bridge.
  $effect(() => {
    const nextComp = readComponent();
    const nextProps = snapshotReactProps();
    slot.update(nextComp, nextProps);
  });

  function mountSlot(hostElement: unknown): { destroy(): void } {
    let collector: CollectorHandle | null = null;
    let unmountChildren: (() => void) | null = null;
    let root: MountedReactRoot | null = null;
    let unregisterDirect: (() => void) | null = null;
    let registeredPortal = false;

    const syncChildren = () => {
      if (!collector) return;
      slot.updateChildren(collector.collect());
    };

    const ensureChildrenMounted = () => {
      if (collector || !readChildren()) return;
      collector = createCollector(syncChildren);
      const childCtx: ReactBridgeContext = {
        slot,
        collector: collector.node,
        isDirectChild: (el) => collector?.isDirectChild(el) ?? false,
        hasSvelteElements: () => collector?.hasSvelteElements() ?? false,
        registerDirectChild: (marker, childSlot) => collector?.registerDirectChild(marker, childSlot) ?? (() => {}),
        refreshChildren: syncChildren,
      };
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- static context map handed to `mount()`
      const ctxMap = new Map<unknown, unknown>(inheritedContexts);
      ctxMap.set(REACT_BRIDGE_CTX, childCtx);
      unmountChildren = mountChildrenHost(ChildrenHost, collector, ctxMap, {
        get children() {
          return readChildren();
        },
      });
      syncChildren();
    };

    // Mount children into the virtual collector BEFORE committing this component to React so
    // initial mount resolves nested children/portals in a single synchronous React pass.
    ensureChildrenMounted();

    if (parentCtx && parentCtx.isDirectChild(hostElement)) {
      // Direct child of an enclosing React component (`<react.Canvas><react.Circle /></react.Canvas>`):
      // joins parent's React children array directly with zero wrapper views.
      unregisterDirect = parentCtx.registerDirectChild(hostElement, slot);
    } else if (parentCtx) {
      // Separated from enclosing React component by Svelte elements (`<react.Provider><View><react.Canvas /></View></react.Provider>`):
      // mounts via React portal inside the parent React tree so React Context flows uninterrupted.
      parentCtx.slot.portals.add(
        slot.id,
        createElement(SlotBridge, { key: `slot:${slot.id}`, slot, createPortal }),
        hostElement,
      );
      registeredPortal = true;
    } else {
      // Top-level React island inside Svelte: mounts a React 19 concurrent root directly into `hostElement`.
      root = createRoot(hostElement);
      root.render(createElement(SlotBridge, { slot, createPortal }));
    }

    return {
      destroy() {
        if (unregisterDirect) {
          unregisterDirect();
          unregisterDirect = null;
        }
        if (registeredPortal && parentCtx) {
          parentCtx.slot.portals.remove(slot.id);
          registeredPortal = false;
        }
        if (root) {
          root.unmount();
          root = null;
        }
        if (unmountChildren) {
          unmountChildren();
          unmountChildren = null;
        }
        if (collector) {
          collector.dispose();
          collector = null;
        }
      },
    };
  }
</script>
<native-slot style="display: contents" data-expo-svelte-react="1" use:mountSlot></native-slot>

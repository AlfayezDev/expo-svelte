/**
 * Native React mount driver (`expo-svelte/react` on iOS/Android).
 *
 * Mounts React trees directly into `expo-svelte`'s `NativeNode` tree via our lightweight
 * `react-reconciler` adapter (`./reconciler.ts`), with zero `react-dom` and zero wrapper views.
 */
import { createElement, type ReactNode } from "react";
import { mount, unmount, type Component } from "svelte";
import renderer, { NativeNode } from "../renderer.ts";
import { createNativeReactPortal, createNativeReactRoot, SVELTE_PASSTHROUGH } from "./reconciler.ts";
import { SlotBridge, type ReactSlot } from "./slot.ts";

export type MountedReactRoot = {
  render(element: ReactNode): void;
  unmount(): void;
};

export type CollectorHandle = {
  readonly node: NativeNode;
  isDirectChild(slotElement: unknown): boolean;
  hasSvelteElements(): boolean;
  registerDirectChild(marker: unknown, slot: ReactSlot): () => void;
  collect(): ReactNode | readonly ReactNode[] | undefined;
  dispose(): void;
};

/** Detached `native-slot` collecting Svelte children of a React component and firing `onChange` on structural/text updates. */
class CollectorNode extends NativeNode {
  private readonly onChange: () => void;
  constructor(onChange: () => void) {
    super("element", "native-slot");
    this.onChange = onChange;
  }
  override childrenChanged(): void {
    super.childrenChanged();
    this.onChange();
  }
}

const watchedTextNodes = new WeakMap<NativeNode, () => void>();

function watchTextNode(node: NativeNode, onChange: () => void): void {
  if (watchedTextNodes.has(node)) {
    watchedTextNodes.set(node, onChange);
    return;
  }
  watchedTextNodes.set(node, onChange);
  const original = node.setText.bind(node);
  node.setText = (text: string) => {
    original(text);
    watchedTextNodes.get(node)?.();
  };
}

export function createRoot(hostElement: unknown): MountedReactRoot {
  return createNativeReactRoot(hostElement as NativeNode);
}

export function createPortal(element: ReactNode, hostElement: unknown, key: string): ReturnType<typeof createNativeReactPortal> {
  return createNativeReactPortal(element, hostElement as NativeNode, key);
}

export function createCollector(onChange: () => void): CollectorHandle {
  const directChildren = new Map<unknown, ReactSlot>();
  let modeHasSvelte = false;
  let disposed = false;

  const trigger = () => {
    if (!disposed) onChange();
  };

  const collector = new CollectorNode(trigger);

  const scanHasSvelte = (): boolean => {
    for (let child = collector.firstChild; child; child = child.nextSibling) {
      if (child.kind === "comment") continue;
      if (child.kind === "text") continue;
      if (child.kind === "element" && child.name === "native-slot" && (directChildren.has(child) || child.getProp("data-expo-svelte-react") === "1")) continue;
      return true;
    }
    return false;
  };

  return {
    node: collector,
    isDirectChild(slotElement: unknown): boolean {
      return slotElement instanceof NativeNode && slotElement.parent === collector;
    },
    hasSvelteElements(): boolean {
      modeHasSvelte = scanHasSvelte();
      return modeHasSvelte;
    },
    registerDirectChild(marker: unknown, slot: ReactSlot): () => void {
      directChildren.set(marker, slot);
      trigger();
      return () => {
        directChildren.delete(marker);
        trigger();
      };
    },
    collect(): ReactNode | readonly ReactNode[] | undefined {
      modeHasSvelte = scanHasSvelte();
      if (modeHasSvelte) {
        // Mode 2: Svelte elements live inside `collector` (`native-slot`). Mount `collector` directly
        // via SVELTE_PASSTHROUGH (0 wrapper Yoga nodes); any direct React siblings inside `collector`
        // portal into their own `native-slot` markers, preserving exact Svelte DOM order and Context.
        const mixed: ReactNode[] = [createElement(SVELTE_PASSTHROUGH, { key: `svelte:${collector.id}`, node: collector })];
        for (const [marker, childSlot] of directChildren) {
          mixed.push(
            createPortal(
              createElement(SlotBridge, { key: `slot:${childSlot.id}`, slot: childSlot, createPortal }),
              marker,
              `direct-portal:${childSlot.id}`,
            ),
          );
        }
        return mixed.length === 1 ? mixed[0] : mixed;
      }
      // Mode 1: Pure React + text children (e.g. Skia `<Canvas><Group><Circle /></Group></Canvas>`).
      // Emit direct React elements with zero host wrapper nodes so inner reconcilers work verbatim.
      const out: ReactNode[] = [];
      for (let child = collector.firstChild; child; child = child.nextSibling) {
        if (child.kind === "comment") continue;
        if (child.kind === "text") {
          watchTextNode(child, trigger);
          const text = child.textValue;
          if (text !== "" && (directChildren.size === 0 || text.trim() !== "")) out.push(text);
          continue;
        }
        const childSlot = directChildren.get(child);
        if (childSlot) {
          out.push(createElement(SlotBridge, { key: `slot:${childSlot.id}`, slot: childSlot, createPortal }));
        }
      }
      if (out.length === 0) return undefined;
      return out.length === 1 ? out[0] : out;
    },
    dispose(): void {
      disposed = true;
      directChildren.clear();
    },
  };
}

export function mountChildrenHost<Props extends Record<string, unknown>>(
  Host: Component<Props>,
  collector: CollectorHandle,
  context: Map<unknown, unknown>,
  props: Props,
): () => void {
  const instance = mount(Host, {
    target: collector.node,
    renderer,
    context,
    props,
  });
  return () => {
    void unmount(instance);
  };
}

/**
 * Web React mount driver (`expo-svelte/react` in browser / SvelteKit web builds).
 *
 * Resolved ahead of `./driver.ts` by `expoSvelte()`'s `.web.ts` extension order so web apps use
 * standard `react-dom/client` + `react-dom` portals and never bundle native `react-reconciler`.
 */
import { createElement, useEffect, useRef, type ReactNode, type ReactPortal } from "react";
// `react-dom` is optional and only loaded when using `expo-svelte/react` on the web target.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- optional web-only dependency
// @ts-ignore
import { createPortal as reactDomCreatePortal } from "react-dom";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- optional web-only dependency
// @ts-ignore
import { createRoot as reactDomCreateRoot } from "react-dom/client";
import { mount, unmount, type Component } from "svelte";
import { SlotBridge, type ReactSlot } from "./slot.ts";

export type MountedReactRoot = {
  render(element: ReactNode): void;
  unmount(): void;
};

type ReactDomRoot = { render(node: ReactNode): void; unmount(): void };

export type CollectorHandle = {
  readonly node: HTMLElement;
  isDirectChild(slotElement: unknown): boolean;
  hasSvelteElements(): boolean;
  registerDirectChild(marker: unknown, slot: ReactSlot): () => void;
  collect(): ReactNode | readonly ReactNode[] | undefined;
  dispose(): void;
};

function WebSvelteHost({ container }: { container: HTMLElement }): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    host.appendChild(container);
    return () => {
      if (container.parentNode === host) host.removeChild(container);
    };
  }, [container]);
  return createElement("span", { ref, style: { display: "contents" } });
}

export function createRoot(hostElement: unknown): MountedReactRoot {
  const root = (reactDomCreateRoot as (container: Element) => ReactDomRoot)(hostElement as HTMLElement);
  return {
    render(element) {
      root.render(element);
    },
    unmount() {
      root.unmount();
    },
  };
}

export function createPortal(element: ReactNode, hostElement: unknown, key: string): ReactPortal {
  return (reactDomCreatePortal as (children: ReactNode, container: Element, key?: string | null) => ReactPortal)(
    element,
    hostElement as HTMLElement,
    key,
  );
}

export function createCollector(onChange: () => void): CollectorHandle {
  const directChildren = new Map<unknown, ReactSlot>();
  const container = document.createElement("native-slot");
  container.style.display = "contents";
  let disposed = false;

  const trigger = () => {
    if (!disposed) onChange();
  };

  const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(trigger) : null;
  observer?.observe(container, { childList: true, characterData: true, subtree: true });

  const scanHasSvelte = (): boolean => {
    for (let node = container.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 8 /* COMMENT_NODE */) continue;
      if (node.nodeType === 3 /* TEXT_NODE */) continue;
      if (directChildren.has(node) || (node.nodeType === 1 && (node as Element).getAttribute("data-expo-svelte-react") === "1")) continue;
      return true;
    }
    return false;
  };

  return {
    node: container,
    isDirectChild(slotElement: unknown): boolean {
      return (slotElement as Node | null)?.parentNode === container;
    },
    hasSvelteElements: scanHasSvelte,
    registerDirectChild(marker: unknown, slot: ReactSlot): () => void {
      directChildren.set(marker, slot);
      trigger();
      return () => {
        directChildren.delete(marker);
        trigger();
      };
    },
    collect(): ReactNode | readonly ReactNode[] | undefined {
      if (scanHasSvelte()) {
        const mixed: ReactNode[] = [createElement(WebSvelteHost, { key: "web-svelte-host", container })];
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
      const out: ReactNode[] = [];
      for (let node = container.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === 8) continue;
        if (node.nodeType === 3) {
          const text = node.textContent ?? "";
          if (text !== "" && (directChildren.size === 0 || text.trim() !== "")) out.push(text);
          continue;
        }
        const childSlot = directChildren.get(node);
        if (childSlot) {
          out.push(createElement(SlotBridge, { key: `slot:${childSlot.id}`, slot: childSlot, createPortal }));
        }
      }
      if (out.length === 0) return undefined;
      return out.length === 1 ? out[0] : out;
    },
    dispose(): void {
      disposed = true;
      observer?.disconnect();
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
    context,
    props,
  });
  return () => {
    void unmount(instance);
  };
}

/**
 * Platform-independent Svelte 5 <-> React bridge state:
 * - `ReactSlot`: fine-grained reactive bridge for one `<react.Comp>` instance (props + children + portals).
 * - `SlotBridge`: minimal React function component subscribed to `ReactSlot` via `useSyncExternalStore`.
 * - `REACT_BRIDGE_CTX`: Svelte context propagating parent React slot + collector down Svelte subtrees
 *   so React Context flows uninterrupted across interleaved Svelte/React boundaries via `createPortal`.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactNode, type ReactPortal } from "react";
import type { ReactComponentType } from "./types.ts";

/** Non-enumerable symbol attaching the wrapped React component onto a Svelte 5 props proxy. */
export const REACT_COMPONENT_KEY = Symbol("expo-svelte.react.component");

/** Svelte context key connecting nested `<react.*>` components to their enclosing React ancestor. */
export const REACT_BRIDGE_CTX = Symbol("expo-svelte.react.bridge");

let nextSlotId = 1;

export type PortalFactory = (element: ReactNode, target: unknown, key: string) => ReactPortal;

export type ReactBridgeContext = {
  /** Enclosing React component's slot (receives portals from nested React islands inside Svelte children). */
  readonly slot: ReactSlot;
  /** Collector container holding the enclosing React component's Svelte children. */
  readonly collector: unknown;
  /** Returns whether `slotElement` is a direct child of `collector` (no Svelte wrapper elements in between). */
  isDirectChild(slotElement: unknown): boolean;
  /** True when `collector` contains Svelte host elements (Mode 2: portals preserve exact Svelte DOM order). */
  hasSvelteElements(): boolean;
  /** Registers a direct-child `ReactSlot` for its marker element inside `collector`. */
  registerDirectChild(marker: unknown, childSlot: ReactSlot): () => void;
  /** Requests an immediate rescan of `collector` (called when a direct child registers or unregisters). */
  refreshChildren(): void;
};

/** Reactive portal registry owned by a `ReactSlot`; portals render INSIDE the slot's component so React Context propagates. */
export class PortalRegistry {
  private readonly items = new Map<number, { element: ReactNode; target: unknown }>();
  private version = 0;
  private readonly listeners = new Set<() => void>();

  get size(): number {
    return this.items.size;
  }

  add(id: number, element: ReactNode, target: unknown): void {
    this.items.set(id, { element, target });
    this.notify();
  }

  remove(id: number): void {
    if (!this.items.delete(id)) return;
    this.notify();
  }

  entries(): Array<[number, { element: ReactNode; target: unknown }]> {
    return [...this.items.entries()];
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): number => this.version;

  private notify(): void {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Reactive bridge state for one sveltified React component instance. */
export class ReactSlot {
  readonly id = nextSlotId++;
  readonly portals = new PortalRegistry();
  component: ReactComponentType;
  props: Record<string, unknown>;
  children: ReactNode | readonly ReactNode[] | undefined = undefined;
  private version = 0;
  private readonly listeners = new Set<() => void>();

  constructor(component: ReactComponentType, props: Record<string, unknown>) {
    this.component = component;
    this.props = props;
  }

  update(component: ReactComponentType, nextProps: Record<string, unknown>): void {
    if (this.component === component && shallowEqual(this.props, nextProps)) return;
    this.component = component;
    this.props = nextProps;
    this.notify();
  }

  updateChildren(nextChildren: ReactNode | readonly ReactNode[] | undefined): void {
    if (sameChildren(this.children, nextChildren)) return;
    this.children = nextChildren;
    this.notify();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): number => this.version;

  private notify(): void {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }
}

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

function sameChildren(
  a: ReactNode | readonly ReactNode[] | undefined,
  b: ReactNode | readonly ReactNode[] | undefined,
): boolean {
  if (Object.is(a, b)) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function PortalOutlet({ registry, createPortal }: { registry: PortalRegistry; createPortal: PortalFactory }): ReactNode {
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  if (registry.size === 0) return null;
  const items = registry.entries();
  return createElement(
    Fragment,
    null,
    ...items.map(([id, entry]) => createPortal(entry.element, entry.target, `portal:${id}`)),
  );
}

/**
 * Fine-grained React bridge wrapper for a single `ReactSlot`.
 *
 * Subscribes only to this slot's own props/children/portals so updating a prop on a nested
 * `<react.Circle r={radius} />` re-renders only that Circle, not its parent `<react.Canvas>`.
 */
export function SlotBridge({ slot, createPortal }: { slot: ReactSlot; createPortal: PortalFactory }): ReactNode {
  useSyncExternalStore(slot.subscribe, slot.getSnapshot, slot.getSnapshot);
  useSyncExternalStore(slot.portals.subscribe, slot.portals.getSnapshot, slot.portals.getSnapshot);

  const Comp = slot.component;
  const props = slot.props;
  const direct = slot.children;
  const hasPortals = slot.portals.size > 0;

  if (direct === undefined && !hasPortals) {
    return createElement(Comp, props);
  }

  const list: ReactNode[] = [];
  if (direct !== undefined) {
    if (Array.isArray(direct)) {
      for (let i = 0; i < direct.length; i++) list.push(direct[i]);
    } else {
      list.push(direct as ReactNode);
    }
  }
  if (hasPortals) {
    list.push(createElement(PortalOutlet, { key: "__expo_svelte_portals", registry: slot.portals, createPortal }));
  }

  if (list.length === 1) {
    return createElement(Comp, props, list[0]);
  }
  return createElement(Comp, props, ...list);
}

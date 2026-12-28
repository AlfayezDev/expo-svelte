/**
 * Reactive registry for in-tree `<Portal>` overlays.
 *
 * Uses a synchronous plain backing array paired with a `$state.raw` snapshot so simultaneous teardown + mount inside
 * a Svelte 5 `{#key}` flush can never overwrite or lose a newly registered portal entry, and coordinates closable
 * portals with the LIFO Android Back handler stack (`back-handler.svelte.ts`).
 */
import type { Snippet } from "svelte";
import { PORTAL_BACK_PRIORITY, registerBackHandler } from "./back-handler.svelte.ts";
import { keyboard } from "./keyboard.ts";
import { attachPortalLayer, detachPortalLayer, type NativeNode } from "./renderer.ts";

export type PortalEntry = {
  readonly id: number;
  readonly order: number;
  readonly layer: number;
  readonly modal: boolean;
  readonly onRequestClose?: () => void;
  readonly dismissKeyboardOnBack?: boolean;
  readonly contexts?: ReadonlyMap<unknown, unknown>;
  readonly children?: Snippet;
  readonly layerNode?: NativeNode | null;
};

const backing: PortalEntry[] = [];
const layerBackUnsubscribers: Record<number, () => void> = Object.create(null);
const hostIds: number[] = [];
let activeOverlayNode: NativeNode | null = null;

let nextPortalId = 1;
let nextPortalOrder = 1;
let nextHostId = 1;

let entriesSnapshot = $state.raw<readonly PortalEntry[]>([]);
let activeHostId = $state.raw<number | null>(null);

function sortBacking(): void {
  backing.sort((a, b) => (a.layer - b.layer) || (a.order - b.order));
}

function syncPortalOverlay(): void {
  const overlay = activeOverlayNode;
  if (!overlay) {
    for (const item of backing) {
      if (item.layerNode?.parent) detachPortalLayer(item.layerNode);
    }
    return;
  }
  const desired: NativeNode[] = [];
  for (const item of backing) {
    if (item.layerNode) desired.push(item.layerNode);
  }
  const desiredSet = new Set(desired);
  for (let ch = overlay.firstChild, next: NativeNode | null; ch; ch = next) {
    next = ch.nextSibling;
    if (ch.hasProp("data-portal-layer") && !desiredSet.has(ch)) {
      detachPortalLayer(ch);
    }
  }
  let cursor = overlay.firstChild;
  for (const layerNode of desired) {
    while (cursor && !cursor.hasProp("data-portal-layer")) {
      cursor = cursor.nextSibling;
    }
    if (cursor === layerNode) {
      cursor = cursor.nextSibling;
      continue;
    }
    attachPortalLayer(overlay, layerNode, cursor);
  }
}

function publish(): void {
  entriesSnapshot = backing.slice();
}

/** Keeps one coordinated BackHandler per layer with >=1 closable portal, dispatching to the visually topmost portal (`order` descending). */
function syncLayerBackHandlers(): void {
  const activeLayers: Record<number, true> = Object.create(null);
  for (const item of backing) {
    if (item.onRequestClose !== undefined) activeLayers[item.layer] = true;
  }
  for (const key of Object.keys(layerBackUnsubscribers)) {
    const layer = Number(key);
    if (!activeLayers[layer]) {
      layerBackUnsubscribers[layer]!();
      delete layerBackUnsubscribers[layer];
    }
  }
  for (const key of Object.keys(activeLayers)) {
    const layer = Number(key);
    if (layerBackUnsubscribers[layer] !== undefined) continue;
    const unsub = registerBackHandler(
      () => {
        // `backing` is sorted ascending by `(layer, order)`; reverse scan picks the visually topmost closable portal in this layer.
        for (let i = backing.length - 1; i >= 0; i--) {
          const current = backing[i]!;
          if (current.layer !== layer || current.onRequestClose === undefined) continue;
          if (current.dismissKeyboardOnBack && keyboard().isVisible()) {
            keyboard().dismiss();
            return true;
          }
          current.onRequestClose();
          return true;
        }
        return false;
      },
      { priority: PORTAL_BACK_PRIORITY + layer },
    );
    layerBackUnsubscribers[layer] = unsub;
  }
}

export function allocPortalId(): number {
  return nextPortalId++;
}

export function allocPortalOrder(): number {
  return nextPortalOrder++;
}

/** Inserts or updates a portal entry synchronously in `(layer, order)` z-order. */
export function upsertPortal(entry: PortalEntry): void {
  const index = backing.findIndex((item) => item.id === entry.id);
  if (index === -1) {
    backing.push(entry);
  } else {
    const prev = backing[index]!;
    backing[index] = entry.layerNode === undefined && prev.layerNode !== undefined
      ? { ...entry, layerNode: prev.layerNode }
      : entry;
  }
  sortBacking();
  syncLayerBackHandlers();
  syncPortalOverlay();
  publish();
}

export function setPortalLayerNode(id: number, layerNode: NativeNode | null): void {
  const index = backing.findIndex((item) => item.id === id);
  if (index === -1) {
    if (layerNode?.parent) detachPortalLayer(layerNode);
    return;
  }
  const prev = backing[index]!;
  if (prev.layerNode && prev.layerNode !== layerNode && prev.layerNode.parent) {
    detachPortalLayer(prev.layerNode);
  }
  backing[index] = { ...prev, layerNode };
  syncPortalOverlay();
}

export function setPortalHostOverlay(hostId: number, overlay: NativeNode | null): void {
  if (activeHostId !== hostId) return;
  activeOverlayNode = overlay;
  syncPortalOverlay();
}

export function removePortal(id: number): void {
  const index = backing.findIndex((item) => item.id === id);
  if (index === -1) return;
  const [removed] = backing.splice(index, 1);
  if (removed?.layerNode?.parent) detachPortalLayer(removed.layerNode);
  syncLayerBackHandlers();
  syncPortalOverlay();
  publish();
}

/** Registers a `<PortalHost>` instance; the outermost mounted host owns portal rendering so nested hosts never double-render. */
export function registerPortalHost(): { readonly id: number; readonly release: () => void } {
  const id = nextHostId++;
  hostIds.push(id);
  activeHostId = hostIds[0] ?? null;
  let released = false;
  return {
    id,
    release() {
      if (released) return;
      released = true;
      const wasActive = activeHostId === id;
      const idx = hostIds.indexOf(id);
      if (idx !== -1) hostIds.splice(idx, 1);
      activeHostId = hostIds[0] ?? null;
      if (wasActive) {
        activeOverlayNode = null;
        syncPortalOverlay();
      }
    },
  };
}

export function isActivePortalHost(id: number): boolean {
  return activeHostId === id;
}

/** Reactive read of currently mounted portal entries in deterministic `(layer, order)` z-order. */
export function getPortalEntries(): readonly PortalEntry[] {
  return entriesSnapshot;
}

/** Reactive index of the topmost open `modal={true}` portal entry, or `-1` when none is open. */
export function topModalPortalIndex(): number {
  const list = entriesSnapshot;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].modal) return i;
  }
  return -1;
}

/**
 * Reactive boolean reporting whether any open `<Portal modal={true}>` is currently mounted.
 * Useful for disabling background swipe-back gestures or hiding underlying content from accessibility.
 */
export function hasActiveModalPortal(): boolean {
  return topModalPortalIndex() !== -1;
}

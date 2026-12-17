/**
 * Reactive registry for in-tree `<Portal>` overlays (`#166`).
 *
 * Uses a synchronous plain backing array paired with a `$state.raw` snapshot so simultaneous teardown + mount inside
 * a Svelte 5 `{#key}` flush can never overwrite or lose a newly registered portal entry, and coordinates closable
 * portals with the LIFO Android Back handler stack (`back-handler.svelte.ts`).
 */
import type { Snippet } from "svelte";
import { PORTAL_BACK_PRIORITY, registerBackHandler } from "./back-handler.svelte.ts";
import { keyboard } from "./keyboard.ts";

export type PortalEntry = {
  readonly id: number;
  readonly order: number;
  readonly layer: number;
  readonly modal: boolean;
  readonly onRequestClose?: () => void;
  readonly dismissKeyboardOnBack?: boolean;
  readonly children: Snippet;
};

// Synchronous backing storage: mutated directly by `upsertPortal` / `removePortal` without reading reactive state,
// preventing Svelte 5 `{#key}` teardown+mount races from losing newly mounted portal entries.
const backing: PortalEntry[] = [];
const backUnsubscribers: Record<number, () => void> = Object.create(null);
const hostIds: number[] = [];

let nextPortalId = 1;
let nextPortalOrder = 1;
let nextHostId = 1;

let entriesSnapshot = $state.raw<readonly PortalEntry[]>([]);
let activeHostId = $state.raw<number | null>(null);

function sortBacking(): void {
  backing.sort((a, b) => (a.layer - b.layer) || (a.order - b.order));
}

function publish(): void {
  entriesSnapshot = backing.slice();
}

function syncPortalBack(id: number, layer: number, closable: boolean): void {
  const prev = backUnsubscribers[id];
  if (prev !== undefined) {
    prev();
    delete backUnsubscribers[id];
  }
  if (!closable) return;
  const unsub = registerBackHandler(
    () => {
      const current = backing.find((item) => item.id === id);
      if (current?.onRequestClose === undefined) return false;
      if (current.dismissKeyboardOnBack === true && keyboard().isVisible()) {
        keyboard().dismiss();
        return true;
      }
      current.onRequestClose();
      return true;
    },
    { priority: PORTAL_BACK_PRIORITY + layer },
  );
  backUnsubscribers[id] = unsub;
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
  const prev = index === -1 ? undefined : backing[index];
  if (index === -1) backing.push(entry);
  else backing[index] = entry;
  sortBacking();
  const prevClosable = prev?.onRequestClose !== undefined;
  const nextClosable = entry.onRequestClose !== undefined;
  if (prev === undefined || prev.layer !== entry.layer || prevClosable !== nextClosable) {
    syncPortalBack(entry.id, entry.layer, nextClosable);
  }
  publish();
}

/** Removes a portal entry synchronously by its unique instance id. */
export function removePortal(id: number): void {
  const unsub = backUnsubscribers[id];
  if (unsub !== undefined) {
    unsub();
    delete backUnsubscribers[id];
  }
  const index = backing.findIndex((item) => item.id === id);
  if (index === -1) return;
  backing.splice(index, 1);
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
      const idx = hostIds.indexOf(id);
      if (idx !== -1) hostIds.splice(idx, 1);
      activeHostId = hostIds[0] ?? null;
    },
  };
}

/** Whether the given `<PortalHost>` id is the active root portal owner. */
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
    if ((list[i] as PortalEntry).modal) return i;
  }
  return -1;
}

/**
 * Reactive boolean reporting whether any open `<Portal modal={true}>` is currently mounted (`#166`).
 * Useful for disabling background swipe-back gestures or hiding underlying content from accessibility.
 */
export function hasActiveModalPortal(): boolean {
  return topModalPortalIndex() !== -1;
}

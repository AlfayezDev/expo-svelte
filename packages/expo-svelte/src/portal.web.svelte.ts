/**
 * SSR-safe web counterpart of `src/portal.svelte.ts` with zero React Native imports.
 * Coordinates portal ordering, `hasActiveModalPortal()`, and browser Escape-key dismissal for topmost closable portals.
 */
import type { Snippet } from "svelte";

export type PortalEntry = {
  readonly id: number;
  readonly order: number;
  readonly layer: number;
  readonly modal: boolean;
  readonly onRequestClose?: () => void;
  readonly dismissKeyboardOnBack?: boolean;
  readonly contexts?: ReadonlyMap<unknown, unknown>;
  readonly children: Snippet;
};

const backing: PortalEntry[] = [];
const hostIds: number[] = [];

let nextPortalId = 1;
let nextPortalOrder = 1;
let nextHostId = 1;
let keydownBound = false;

let entriesSnapshot = $state.raw<readonly PortalEntry[]>([]);
let activeHostId = $state.raw<number | null>(null);

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  for (let i = backing.length - 1; i >= 0; i--) {
    const entry = backing[i];
    if (entry.onRequestClose !== undefined) {
      event.preventDefault();
      entry.onRequestClose();
      return;
    }
  }
}

function syncKeyListener(): void {
  if (typeof window === "undefined") return;
  const needs = backing.some((entry) => entry.onRequestClose !== undefined);
  if (needs && !keydownBound) {
    keydownBound = true;
    window.addEventListener("keydown", onKeyDown);
  } else if (!needs && keydownBound) {
    keydownBound = false;
    window.removeEventListener("keydown", onKeyDown);
  }
}

function publish(): void {
  backing.sort((a, b) => (a.layer - b.layer) || (a.order - b.order));
  syncKeyListener();
  entriesSnapshot = backing.slice();
}

export function allocPortalId(): number {
  return nextPortalId++;
}

export function allocPortalOrder(): number {
  return nextPortalOrder++;
}

export function upsertPortal(entry: PortalEntry): void {
  const index = backing.findIndex((item) => item.id === entry.id);
  if (index === -1) backing.push(entry);
  else backing[index] = entry;
  publish();
}

export function removePortal(id: number): void {
  const index = backing.findIndex((item) => item.id === id);
  if (index === -1) return;
  backing.splice(index, 1);
  publish();
}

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

export function isActivePortalHost(id: number): boolean {
  return activeHostId === id;
}

export function hasMountedPortalHost(): boolean {
  return activeHostId !== null;
}

export function getPortalEntries(): readonly PortalEntry[] {
  return entriesSnapshot;
}

export function topModalPortalIndex(): number {
  const list = entriesSnapshot;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].modal) return i;
  }
  return -1;
}

export function hasActiveModalPortal(): boolean {
  return topModalPortalIndex() !== -1;
}

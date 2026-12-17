/**
 * Coordinated LIFO Android hardware Back button stack (`#166`).
 *
 * Uses a single native `BackHandler.addEventListener("hardwareBackPress", ...)` listener (lazily required and attached
 * only while at least one handler is registered, removed when empty) so `<Portal onRequestClose>` overlays,
 * screen-level `useBackHandler` callbacks, and the root `<Router>` compose deterministically in descending `priority`
 * order with LIFO tie-breaking instead of fighting over raw `BackHandler` registration order.
 */
type NativeBackHandler = {
  addEventListener(eventName: "hardwareBackPress", handler: () => boolean | null | undefined): { remove(): void };
};

let backHandlerModule: NativeBackHandler | null | undefined;
/** Supplies the React Native `BackHandler` module when a caller (such as `router.svelte.ts`) has already loaded it. */
export function setNativeBackHandler(mod: NativeBackHandler): void {
  backHandlerModule = mod;
}

function nativeBackHandler(): NativeBackHandler | null {
  if (backHandlerModule === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required lazily on first registration
      const mod = require("react-native/Libraries/Utilities/BackHandler") as { default?: NativeBackHandler };
      backHandlerModule = mod.default ?? null;
    } catch {
      backHandlerModule = null;
    }
  }
  return backHandlerModule;
}

export type BackHandlerCallback = () => boolean | void;

export type BackHandlerOptions = {
  /** Higher priority runs first; equal priorities run in LIFO registration order. Default `0`. */
  priority?: number;
  /** Optional predicate checked when Back is pressed; returning `false` skips this handler. */
  enabled?: () => boolean;
};

/** Default priority of `<Router>`'s fallback Back handler (runs after screens and portals). */
export const ROUTER_BACK_PRIORITY = -1000;
/** Base priority for open `<Portal onRequestClose>` entries (`PORTAL_BACK_PRIORITY + layer`). */
export const PORTAL_BACK_PRIORITY = 1000;

type Entry = {
  readonly id: number;
  priority: number;
  handler: BackHandlerCallback;
  enabled?: () => boolean;
};

const entries: Entry[] = [];
let nextId = 1;
let nativeSubscription: { remove(): void } | null = null;

function insertSorted(entry: Entry): void {
  // Ordered by descending `priority`, then descending `id` (most recently registered first).
  let index = entries.length;
  for (let i = 0; i < entries.length; i++) {
    const cur = entries[i] as Entry;
    if (entry.priority > cur.priority || (entry.priority === cur.priority && entry.id > cur.id)) {
      index = i;
      break;
    }
  }
  entries.splice(index, 0, entry);
}

function attachNative(): void {
  if (nativeSubscription !== null) return;
  const mod = nativeBackHandler();
  if (mod && typeof mod.addEventListener === "function") {
    nativeSubscription = mod.addEventListener("hardwareBackPress", dispatchBackPress);
  }
}

function detachNative(): void {
  if (nativeSubscription === null) return;
  const sub = nativeSubscription;
  nativeSubscription = null;
  sub.remove();
}

/**
 * Dispatches one hardware Back press through the coordinated priority/LIFO stack.
 * Stops at the first enabled handler that returns `true`.
 */
export function dispatchBackPress(): boolean {
  // Snapshot so handlers that unmount/unregister entries during dispatch never skip siblings.
  const snapshot = entries.slice();
  for (let i = 0; i < snapshot.length; i++) {
    const entry = snapshot[i] as Entry;
    if (!entries.includes(entry)) continue;
    if (entry.enabled !== undefined && !entry.enabled()) continue;
    if (entry.handler() === true) return true;
  }
  return false;
}

/**
 * Imperatively registers a hardware Back handler in the coordinated stack and returns an unsubscribe function.
 * Prefer `useBackHandler` inside Svelte components so cleanup runs automatically on unmount.
 */
export function registerBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): () => void {
  const entry: Entry = {
    id: nextId++,
    priority: options?.priority ?? 0,
    handler,
    enabled: options?.enabled,
  };
  insertSorted(entry);
  if (entries.length === 1) attachNative();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const idx = entries.indexOf(entry);
    if (idx !== -1) entries.splice(idx, 1);
    if (entries.length === 0) detachNative();
  };
}

/**
 * Component-scoped LIFO Android hardware Back interceptor (`#166`).
 * Registers while mounted and automatically unregisters on destroy (or when reactive options change).
 */
export function useBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): void {
  $effect(() => registerBackHandler(handler, options));
}

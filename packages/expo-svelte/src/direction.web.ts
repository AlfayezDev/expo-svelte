import { createSubscriber } from "svelte/reactivity";

export type LayoutDirection = "ltr" | "rtl";
export type DirectionChangeEvent = { direction: LayoutDirection };
export type DirectionSubscription = { remove(): void };

let ssrDirection: LayoutDirection = "ltr";
const localListeners = new Set<(event: DirectionChangeEvent) => void>();
const reactiveUpdates = new Set<() => void>();

function readDomDirection(): LayoutDirection {
  if (typeof document === "undefined" || !document.documentElement) return ssrDirection;
  const attr = document.documentElement.getAttribute("dir")?.toLowerCase();
  if (attr === "rtl") return "rtl";
  if (attr === "ltr") return "ltr";
  if (typeof getComputedStyle === "function") {
    try {
      return getComputedStyle(document.documentElement).direction === "rtl" ? "rtl" : "ltr";
    } catch { /* fall through */ }
  }
  return ssrDirection;
}

function notifyAll(dir: LayoutDirection): void {
  for (const listener of [...localListeners]) listener({ direction: dir });
  for (const update of [...reactiveUpdates]) update();
}

/** Reads the current document layout direction (`"ltr"` or `"rtl"`), returning `"ltr"` during SSR unless overridden. */
export function getDirection(): LayoutDirection {
  return readDomDirection();
}

/** Updates `document.documentElement.dir` and notifies reactive readers of `direction.current`. */
export function setDirection(next: LayoutDirection): void {
  if (next !== "ltr" && next !== "rtl") {
    throw new Error(`expo-svelte: invalid layout direction ${JSON.stringify(next)} (expected "ltr" or "rtl")`);
  }
  ssrDirection = next;
  if (typeof document !== "undefined" && document.documentElement) {
    if (document.documentElement.getAttribute("dir") !== next) {
      document.documentElement.setAttribute("dir", next);
    }
  }
  notifyAll(next);
}

/** Subscribes to runtime layout direction changes. */
export function addDirectionListener(listener: (event: DirectionChangeEvent) => void): DirectionSubscription {
  localListeners.add(listener);
  return {
    remove() {
      localListeners.delete(listener);
    },
  };
}

const subscribe = createSubscriber((update) => {
  reactiveUpdates.add(update);
  let observer: MutationObserver | undefined;
  if (typeof document !== "undefined" && document.documentElement && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      const next = readDomDirection();
      for (const listener of [...localListeners]) listener({ direction: next });
      update();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["dir"] });
  }
  return () => {
    reactiveUpdates.delete(update);
    observer?.disconnect();
  };
});

/** Web counterpart of `direction`: reactive reader/writer over `document.documentElement.dir`, SSR-safe. */
export const direction = {
  get current(): LayoutDirection {
    subscribe();
    return getDirection();
  },
  set current(next: LayoutDirection) {
    setDirection(next);
  },
};

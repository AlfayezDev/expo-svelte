/**
 * Vsync-coalesced background data batcher (`createVsyncBatch`).
 *
 * Coalesces high-frequency updates from WebSockets, SpacetimeDB subscriptions, SQLite queries,
 * or crypto workers into at most one Svelte state commit per animation frame (`requestAnimationFrame`),
 * preventing 60/90/120 Hz UI frames from being starved by bursty network/data callbacks.
 */

export type VsyncOverflowPolicy = "flush-now" | "drop-oldest" | "drop-newest";

export type VsyncBatchOptions<T> = {
  /** Maximum queued items before applying `overflow` policy (default 4096; clamped to [1, 65536]). */
  maxQueue?: number;
  /** Behavior when `push()` hits `maxQueue` (default `"flush-now"` so updates are never silently lost). */
  overflow?: VsyncOverflowPolicy;
  /** Optional key extractor for per-frame last-write-wins coalescing (e.g., row id or message id). */
  keyOf?: (item: T) => string | number;
};

export type VsyncBatch<T> = {
  /** Enqueues one item for delivery on the next vsync frame. */
  push(item: T): void;
  /** Enqueues multiple items for delivery on the next vsync frame. */
  pushMany(items: readonly T[]): void;
  /** Immediately flushes any queued items synchronously and cancels the pending frame callback. */
  flushSync(): void;
  /** Drops all queued items and cancels the pending frame callback. */
  cancel(): void;
  /** Disposes the batcher (cancels pending work; subsequent pushes are ignored). */
  dispose(): void;
  /** Number of currently queued items awaiting the next frame commit. */
  readonly pending: number;
};

const DEFAULT_MAX_QUEUE = 4096;
const HARD_MAX_QUEUE = 65536;

type FrameScheduler = {
  schedule(fn: () => void): number;
  cancel(id: number): void;
};

function defaultScheduler(): FrameScheduler {
  const scope = globalThis as {
    requestAnimationFrame?: (cb: () => void) => number;
    cancelAnimationFrame?: (id: number) => void;
  };
  if (typeof scope.requestAnimationFrame === "function" && typeof scope.cancelAnimationFrame === "function") {
    return {
      schedule: (fn) => scope.requestAnimationFrame!(fn),
      cancel: (id) => scope.cancelAnimationFrame!(id),
    };
  }
  return {
    schedule: (fn) => setTimeout(fn, 16) as unknown as number,
    cancel: (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };
}

/**
 * Creates a vsync-coalesced batcher delivering at most one `apply(batch)` call per frame.
 * Re-entrant pushes made inside `apply()` are cleanly deferred to the following frame.
 */
export function createVsyncBatch<T>(
  apply: (batch: readonly T[]) => void,
  options: VsyncBatchOptions<T> = {},
): VsyncBatch<T> {
  const maxQueue = Math.max(1, Math.min(HARD_MAX_QUEUE, Math.floor(options.maxQueue ?? DEFAULT_MAX_QUEUE)));
  const overflow: VsyncOverflowPolicy = options.overflow ?? "flush-now";
  const keyOf = options.keyOf;

  let queue: T[] = [];
  let keyedIndex: Map<string | number, number> | null = keyOf ? new Map() : null;
  let frameHandle: number | null = null;
  let activeScheduler: FrameScheduler | null = null;
  let disposed = false;

  const cancelFrame = () => {
    if (frameHandle !== null && activeScheduler !== null) {
      activeScheduler.cancel(frameHandle);
    }
    frameHandle = null;
    activeScheduler = null;
  };

  const drain = () => {
    cancelFrame();
    if (disposed || queue.length === 0) return;
    const batch = queue;
    queue = [];
    if (keyedIndex !== null) keyedIndex.clear();
    apply(batch);
  };

  const ensureScheduled = () => {
    if (frameHandle !== null || disposed) return;
    const sched = defaultScheduler();
    activeScheduler = sched;
    frameHandle = sched.schedule(drain);
  };

  const enqueueOne = (item: T): void => {
    if (disposed) return;
    if (keyOf !== undefined && keyedIndex !== null) {
      const k = keyOf(item);
      const existing = keyedIndex.get(k);
      if (existing !== undefined) {
        queue[existing] = item;
        ensureScheduled();
        return;
      }
      if (queue.length >= maxQueue) {
        if (overflow === "drop-newest") return;
        if (overflow === "drop-oldest") {
          const dropped = queue.shift();
          if (dropped !== undefined) {
            keyedIndex.clear();
            for (let i = 0; i < queue.length; i++) keyedIndex.set(keyOf(queue[i]!), i);
          }
        } else {
          drain();
          if (disposed || keyedIndex === null) return;
        }
      }
      keyedIndex.set(k, queue.length);
      queue.push(item);
      ensureScheduled();
      return;
    }

    if (queue.length >= maxQueue) {
      if (overflow === "drop-newest") return;
      if (overflow === "drop-oldest") queue.shift();
      else {
        drain();
        if (disposed) return;
      }
    }
    queue.push(item);
    ensureScheduled();
  };

  return {
    push: enqueueOne,
    pushMany(items: readonly T[]) {
      for (let i = 0; i < items.length; i++) enqueueOne(items[i]!);
    },
    flushSync: drain,
    cancel() {
      cancelFrame();
      queue = [];
      keyedIndex?.clear();
    },
    dispose() {
      disposed = true;
      cancelFrame();
      queue = [];
      keyedIndex?.clear();
      keyedIndex = null;
    },
    get pending() {
      return queue.length;
    },
  };
}

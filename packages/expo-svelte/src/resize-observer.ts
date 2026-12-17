export type HostResizeRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type HostResizeListener = (rect: HostResizeRect) => void;

type HostResizeBinder = (target: unknown, listener: HostResizeListener) => () => void;

let hostResizeBinder: HostResizeBinder | null = null;

/**
 * Registers the Fabric host layout observer implementation without coupling `polyfills.ts` (loaded before Fabric)
 * to `fabric/host.ts`, Reanimated, or Worklets.
 */
export function registerHostResizeObserver(binder: HostResizeBinder): void {
  hostResizeBinder = binder;
}

export type ResizeObserverSizeLike = {
  readonly inlineSize: number;
  readonly blockSize: number;
};

export type ResizeObserverEntryLike = {
  readonly target: unknown;
  readonly contentRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly borderBoxSize: readonly ResizeObserverSizeLike[];
  readonly contentBoxSize: readonly ResizeObserverSizeLike[];
};

export type ResizeObserverCallbackLike = (entries: ResizeObserverEntryLike[], observer: ExpoResizeObserver) => void;

function toEntry(target: unknown, rect: HostResizeRect): ResizeObserverEntryLike {
  const size: ResizeObserverSizeLike = { inlineSize: rect.width, blockSize: rect.height };
  return {
    target,
    contentRect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      left: rect.x,
    },
    borderBoxSize: [size],
    contentBoxSize: [size],
  };
}

/**
 * HostHandle-compatible W3C `ResizeObserver` for native views (#170).
 * React Native's built-in canary `ResizeObserver` enforces `target instanceof ReactNativeElement` and throws on
 * Expo Svelte `HostHandle` refs; this observer attaches directly to Fabric `onLayout` updates with zero overhead
 * on unobserved views and coalesces notifications per microtask.
 */
export class ExpoResizeObserver {
  private readonly callback: ResizeObserverCallbackLike;
  private readonly subscriptions = new Map<object, () => void>();
  private readonly lastSize = new Map<object, string>();
  private pending: ResizeObserverEntryLike[] = [];
  private scheduled = false;

  constructor(callback: ResizeObserverCallbackLike) {
    if (typeof callback !== "function") throw new TypeError("ResizeObserver callback must be a function");
    this.callback = callback;
  }

  observe(target: unknown): void {
    if (!target || typeof target !== "object") return;
    if (this.subscriptions.has(target)) return;
    if (!hostResizeBinder) return;
    const stop = hostResizeBinder(target, (rect) => {
      const key = `${rect.width},${rect.height}`;
      if (this.lastSize.get(target) === key) return;
      this.lastSize.set(target, key);
      this.pending.push(toEntry(target, rect));
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => {
          this.scheduled = false;
          if (this.pending.length === 0) return;
          const batch = this.pending;
          this.pending = [];
          this.callback(batch, this);
        });
      }
    });
    this.subscriptions.set(target, stop);
  }

  unobserve(target: unknown): void {
    if (!target || typeof target !== "object") return;
    const stop = this.subscriptions.get(target);
    if (!stop) return;
    stop();
    this.subscriptions.delete(target);
    this.lastSize.delete(target);
  }

  disconnect(): void {
    for (const stop of this.subscriptions.values()) stop();
    this.subscriptions.clear();
    this.lastSize.clear();
    this.pending = [];
  }
}

export { ExpoResizeObserver as ResizeObserver };

export function loadResizeObserver(): typeof ExpoResizeObserver {
  return ExpoResizeObserver;
}

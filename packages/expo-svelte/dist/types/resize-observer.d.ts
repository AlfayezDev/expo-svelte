export type HostResizeRect = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};
export type HostResizeListener = (rect: HostResizeRect) => void;
type HostResizeBinder = (target: unknown, listener: HostResizeListener) => () => void;
/**
 * Registers the Fabric host layout observer implementation without coupling `polyfills.ts` (loaded before Fabric)
 * to `fabric/host.ts`, Reanimated, or Worklets.
 */
export declare function registerHostResizeObserver(binder: HostResizeBinder): void;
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
/**
 * HostHandle-compatible W3C `ResizeObserver` for native views (#170).
 * React Native's built-in canary `ResizeObserver` enforces `target instanceof ReactNativeElement` and throws on
 * Expo Svelte `HostHandle` refs; this observer attaches directly to Fabric `onLayout` updates with zero overhead
 * on unobserved views and coalesces notifications per microtask.
 */
export declare class ExpoResizeObserver {
    private readonly callback;
    private readonly subscriptions;
    private readonly lastSize;
    private pending;
    private scheduled;
    constructor(callback: ResizeObserverCallbackLike);
    observe(target: unknown): void;
    unobserve(target: unknown): void;
    disconnect(): void;
}
export { ExpoResizeObserver as ResizeObserver };
export declare function loadResizeObserver(): typeof ExpoResizeObserver;

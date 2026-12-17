/**
 * Coordinated LIFO Android hardware Back button stack (`#166`).
 *
 * Uses a single native `BackHandler.addEventListener("hardwareBackPress", ...)` listener (lazily required and attached
 * only while at least one handler is registered, removed when empty) so `<Portal onRequestClose>` overlays,
 * screen-level `useBackHandler` callbacks, and the root `<Router>` compose deterministically in descending `priority`
 * order with LIFO tie-breaking instead of fighting over raw `BackHandler` registration order.
 */
type NativeBackHandler = {
    addEventListener(eventName: "hardwareBackPress", handler: () => boolean | null | undefined): {
        remove(): void;
    };
};
/** Supplies the React Native `BackHandler` module when a caller (such as `router.svelte.ts`) has already loaded it. */
export declare function setNativeBackHandler(mod: NativeBackHandler): void;
export type BackHandlerCallback = () => boolean | void;
export type BackHandlerOptions = {
    /** Higher priority runs first; equal priorities run in LIFO registration order. Default `0`. */
    priority?: number;
    /** Optional predicate checked when Back is pressed; returning `false` skips this handler. */
    enabled?: () => boolean;
};
/** Default priority of `<Router>`'s fallback Back handler (runs after screens and portals). */
export declare const ROUTER_BACK_PRIORITY = -1000;
/** Base priority for open `<Portal onRequestClose>` entries (`PORTAL_BACK_PRIORITY + layer`). */
export declare const PORTAL_BACK_PRIORITY = 1000;
/**
 * Dispatches one hardware Back press through the coordinated priority/LIFO stack.
 * Stops at the first enabled handler that returns `true`.
 */
export declare function dispatchBackPress(): boolean;
/**
 * Imperatively registers a hardware Back handler in the coordinated stack and returns an unsubscribe function.
 * Prefer `useBackHandler` inside Svelte components so cleanup runs automatically on unmount.
 */
export declare function registerBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): () => void;
/**
 * Component-scoped LIFO Android hardware Back interceptor (`#166`).
 * Registers while mounted and automatically unregisters on destroy (or when reactive options change).
 */
export declare function useBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): void;
export {};

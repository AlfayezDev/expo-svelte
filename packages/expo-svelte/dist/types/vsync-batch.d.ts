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
/**
 * Creates a vsync-coalesced batcher delivering at most one `apply(batch)` call per frame.
 * Re-entrant pushes made inside `apply()` are cleanly deferred to the following frame.
 */
export declare function createVsyncBatch<T>(apply: (batch: readonly T[]) => void, options?: VsyncBatchOptions<T>): VsyncBatch<T>;

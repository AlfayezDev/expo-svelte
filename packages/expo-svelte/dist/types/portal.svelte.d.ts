/**
 * Reactive registry for in-tree `<Portal>` overlays.
 *
 * Uses a synchronous plain backing array paired with a `$state.raw` snapshot so simultaneous teardown + mount inside
 * a Svelte 5 `{#key}` flush can never overwrite or lose a newly registered portal entry, and coordinates closable
 * portals with the LIFO Android Back handler stack (`back-handler.svelte.ts`).
 */
import type { Snippet } from "svelte";
import { type NativeNode } from "./renderer.js";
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
export declare function allocPortalId(): number;
export declare function allocPortalOrder(): number;
/** Inserts or updates a portal entry synchronously in `(layer, order)` z-order. */
export declare function upsertPortal(entry: PortalEntry): void;
export declare function setPortalLayerNode(id: number, layerNode: NativeNode | null): void;
export declare function setPortalHostOverlay(hostId: number, overlay: NativeNode | null): void;
export declare function removePortal(id: number): void;
/** Registers a `<PortalHost>` instance; the outermost mounted host owns portal rendering so nested hosts never double-render. */
export declare function registerPortalHost(): {
    readonly id: number;
    readonly release: () => void;
};
export declare function isActivePortalHost(id: number): boolean;
/** Reactive read of currently mounted portal entries in deterministic `(layer, order)` z-order. */
export declare function getPortalEntries(): readonly PortalEntry[];
/** Reactive index of the topmost open `modal={true}` portal entry, or `-1` when none is open. */
export declare function topModalPortalIndex(): number;
/**
 * Reactive boolean reporting whether any open `<Portal modal={true}>` is currently mounted.
 * Useful for disabling background swipe-back gestures or hiding underlying content from accessibility.
 */
export declare function hasActiveModalPortal(): boolean;

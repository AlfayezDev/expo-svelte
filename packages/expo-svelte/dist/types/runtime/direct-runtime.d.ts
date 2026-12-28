/**
 * Live runtime controller for the Direct Svelte Engine.
 *
 * Bridges `SvelteEngineModule` / `SvelteDirectModule` (`directWake`, `holdMounts`, `dispatchCommand`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional pluggable `ForeignSlotAdapter`.
 */
import { DirectHost, type DirectHostHooks, type DirectResolvedAsset, type DirectSurfaceConfig, type ForeignSlotAdapter, type GlobalDirectEngineJsi } from "../direct/index.js";
import { type Component } from "./deps-svelte.js";
export interface DirectEngineModuleLike {
    addListener?(eventName: "directWake", listener: () => void): {
        remove(): void;
    };
    addListener?(eventName: string, listener: (event: Record<string, unknown>) => void): {
        remove(): void;
    };
    holdMounts?(): void;
    releaseMounts?(): void;
    dispatchCommand?(tag: number, name: string, args: unknown[]): void;
    setNativeProps?(tag: number, props: Record<string, unknown>): void;
    /** Android: the mode the native header, tab bar, toolbar and system bars draw in. */
    setColorScheme?(dark: boolean): boolean;
    /** Updates native root semantic direction (`DirectRootView.semanticContentAttribute`, `DirectTabBar`, etc.). */
    setDirection?(rtl: boolean): void;
}
export interface DirectRuntimeOptions {
    readonly jsi: GlobalDirectEngineJsi;
    readonly engineModule?: DirectEngineModuleLike | null;
    readonly foreignAdapter?: ForeignSlotAdapter | null;
    readonly platformStyle?: DirectHostHooks["platformStyle"];
    readonly readWindowConfig?: () => DirectSurfaceConfig;
    readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
    readonly subscribeColorScheme?: (onChange: (scheme: "light" | "dark") => void) => () => void;
    readonly onFirstCommit?: (surfaceId: number) => void;
    readonly onError?: (error: unknown) => void;
}
export interface DirectRuntimeStats {
    readonly directEngine: true;
    readonly surfaces: number;
    readonly activeSlots: number;
    readonly pendingReclaimSlots: number;
    readonly liveRuntimeSlots: number;
    readonly atoms: number;
    readonly foreignSlots: number;
    readonly waiting: number;
    readonly flushes: number;
    readonly gestures: {
        readonly records: number;
        readonly handlers: number;
        readonly eventHandlers: number;
    };
}
export interface DirectRuntimeController {
    readonly host: DirectHost;
    setForeignAdapter(adapter: ForeignSlotAdapter | null): void;
    startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props: Props): Record<string, unknown>;
    stopSurface(rootTag: number): void;
    flush(): void;
    handleDirectEvent(tag: number, name: string, payload: string | Record<string, unknown>): boolean;
    stats(): DirectRuntimeStats;
    dispose(): void;
}
/** Creates a self-contained Direct Engine runtime controller (live Hermes or deterministic unit test). */
export declare function createDirectRuntime(options: DirectRuntimeOptions): DirectRuntimeController;

/**
 * Live runtime controller for the Direct Svelte Engine.
 *
 * Bridges `SvelteEngineModule` / `SvelteDirectModule` (`directWake`, `holdMounts`, `dispatchCommand`, `engineAnimate`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional pluggable `ForeignSlotAdapter`.
 */
import { DirectHost, type DirectResolvedAsset, type DirectSurfaceConfig, type ForeignSlotAdapter, type GlobalDirectEngineJsi } from "../direct/index.js";
import { type Component } from "./deps-svelte.js";
import { type EngineAnimatorHost } from "./engine-animator.js";
export interface DirectEngineModuleLike extends Omit<Partial<EngineAnimatorHost>, "addListener"> {
    addListener?(eventName: "directWake", listener: () => void): {
        remove(): void;
    };
    addListener?(eventName: "animFinish", listener: (payload: {
        id: number;
        finished: boolean;
    }) => void): {
        remove(): void;
    };
    addListener?(eventName: string, listener: (event: Record<string, unknown>) => void): {
        remove(): void;
    };
    holdMounts?(): void;
    releaseMounts?(): void;
    dispatchCommand?(tag: number, name: string, args: unknown[]): void;
    setNativeProps?(tag: number, props: Record<string, unknown>): void;
    engineArmFlip?(tag: number, durationMs: number, easing: number): boolean;
    /** Android: the mode the native header, tab bar, toolbar and system bars draw in. */
    setColorScheme?(dark: boolean): boolean;
}
export interface DirectRuntimeOptions {
    readonly jsi: GlobalDirectEngineJsi;
    readonly engineModule?: DirectEngineModuleLike | null;
    readonly foreignAdapter?: ForeignSlotAdapter | null;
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
    readonly atoms: number;
    readonly foreignSlots: number;
    readonly waiting: number;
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
/**
 * Checks whether native `SvelteEngineModule` / `SvelteDirectModule` installed `globalThis.__svelteDirectEngine`.
 */
export declare function maybeInstallDirectRuntime(engineModule: DirectEngineModuleLike | null, options?: Omit<DirectRuntimeOptions, "jsi" | "engineModule">): DirectRuntimeController | null;

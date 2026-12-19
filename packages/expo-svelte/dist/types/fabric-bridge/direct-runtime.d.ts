/**
 * Live Runtime Controller for the Direct Svelte Engine (`src/fabric-bridge/direct-runtime.ts`).
 *
 * Bridges `SvelteEngineModule` (`directEvent`, `holdMounts`, `dispatchCommand`, `engineAnimate`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional lazy `ForeignSlotAdapter`.
 *
 * Kept in `src/fabric-bridge/` so `src/direct/` remains 100% air-gapped (Law 4).
 */
import { DirectHost, type DirectResolvedAsset, type DirectSurfaceConfig, type ForeignSlotAdapter, type GlobalDirectEngineJsi } from "../direct/index.js";
import { type Component } from "../fabric/deps-svelte.js";
import { type EngineAnimatorHost } from "../fabric/engine-animator.js";
export interface DirectEventEnvelope {
    readonly tag?: number;
    readonly name?: string;
    readonly payload?: string | Record<string, unknown>;
}
export interface DirectEngineModuleLike extends Omit<Partial<EngineAnimatorHost>, "addListener"> {
    addListener?(eventName: "directEvent", listener: (event: DirectEventEnvelope) => void): {
        remove(): void;
    };
    addListener?(eventName: "animFinish", listener: (payload: {
        id: number;
        finished: boolean;
    }) => void): {
        remove(): void;
    };
    addListener?(eventName: string, listener: (event: DirectEventEnvelope) => void): {
        remove(): void;
    };
    holdMounts?(): void;
    releaseMounts?(): void;
    dispatchCommand?(tag: number, name: string, args: unknown[]): void;
    setNativeProps?(tag: number, props: Record<string, unknown>): void;
    reanimatedLoaded?(): void;
    animatedBatch?(): void;
    setDirectLayoutAnim?(tag: number, flags: number): boolean;
    engineArmFlip?(tag: number, durationMs: number, easing: number): boolean;
}
export interface DirectRuntimeOptions {
    readonly jsi: GlobalDirectEngineJsi;
    readonly engineModule?: DirectEngineModuleLike | null;
    readonly foreignAdapter?: ForeignSlotAdapter | null;
    readonly readWindowConfig?: () => DirectSurfaceConfig;
    readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
    readonly subscribeColorScheme?: (onChange: (scheme: "light" | "dark") => void) => () => void;
    readonly onFirstCommit?: (surfaceId: number) => void;
    readonly onReanimatedLoaded?: () => void;
    readonly onError?: (error: unknown) => void;
}
export interface DirectRuntimeStats {
    readonly directEngine: true;
    readonly surfaces: number;
    readonly activeSlots: number;
    readonly pendingReclaimSlots: number;
    readonly atoms: number;
    readonly foreignSlots: number;
}
export interface DirectRuntimeController {
    readonly host: DirectHost;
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
 * Checks whether native `SvelteEngineModule` installed `globalThis.__svelteDirectEngine`
 * (active when launched with `--ez svelteDirect true` or `?direct=1`). Returns `null` otherwise.
 */
export declare function maybeInstallDirectRuntime(engineModule: DirectEngineModuleLike | null, options?: Omit<DirectRuntimeOptions, "jsi" | "engineModule">): DirectRuntimeController | null;

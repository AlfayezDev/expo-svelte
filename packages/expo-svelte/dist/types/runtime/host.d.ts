/**
 * Direct-only runtime host bootstrap for `expo-svelte` (both iOS & Android).
 *
 * Replaces the legacy 3,123-LOC `src/fabric/host.ts` with a thin bootstrap around
 * `createDirectRuntime` (`DirectHost` -> C++20 `DirectEngineCore` -> Android/iOS MountingManager),
 * startup-chrome manifest encoding, OS navigation state restore, and an optional pluggable
 * foreign-slot adapter hook for `@expo-svelte/foreign`.
 */
import { type DirectHostHandle, type ForeignSlotAdapter } from "../direct/index.js";
import type { Adoption } from "../hmr-state.js";
import type { NativeNode } from "../renderer.js";
import type { Component } from "./deps-svelte.js";
import { type DirectEngineModuleLike } from "./direct-runtime.js";
/** Synchronous line metrics shape kept for compatibility with `<Text>` handles. */
export type TextLayoutLine = {
    readonly text: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly ascender: number;
    readonly descender: number;
    readonly capHeight: number;
    readonly xHeight: number;
};
export type TextLayoutMetrics = {
    readonly lines: readonly TextLayoutLine[];
};
/** What a `ref` attribute on a host element receives. */
export type HostHandle = DirectHostHandle & {
    getTextLayout?(): TextLayoutMetrics | undefined;
};
/** One safe-area-anchored placeholder block painted natively on frame 0 before JS boots. */
export type StartupChromePlaceholder = {
    anchor?: "top" | "bottom";
    xDp: number;
    yDp: number;
    widthDp: number;
    heightDp: number;
    radiusDp?: number;
    color: string | number;
};
/** Compact native first-frame chrome manifest painted while Hermes boots on the next cold start. */
export type StartupChromeManifest = {
    bgColor?: string | number;
    headerBg?: string | number;
    headerTextColor?: string | number;
    headerBorderColor?: string | number;
    headerHeightDp?: number;
    headerTitle?: string;
    tabBg?: string | number;
    tabBorderColor?: string | number;
    tabActiveColor?: string | number;
    tabInactiveColor?: string | number;
    tabCount?: number;
    activeTab?: number;
    tabHeightDp?: number;
    isRtl?: boolean;
    placeholders?: readonly StartupChromePlaceholder[];
};
type EngineModuleWithMeta = DirectEngineModuleLike & {
    install?(): boolean;
    saveNavigation?(json: string | null): void;
    finishing?(): boolean;
    boostMount?(): boolean;
    saveStartupChrome?(encoded: string | null): boolean;
};
type ForeignAdapterFactory = (engineModule: DirectEngineModuleLike | null) => ForeignSlotAdapter | null;
/** Optional registration hook called by `@expo-svelte/foreign` when an app opts into third-party Fabric views. */
export declare function registerForeignSlotAdapterFactory(factory: ForeignAdapterFactory | null): void;
/** Looks up the Direct Engine Expo module once (`SvelteDirect` on iOS, `SvelteEngine` on Android). */
export declare function probeEngine(): EngineModuleWithMeta | null;
/** Encodes a `StartupChromeManifest` into the bounded `StartupChromeRules` `key=value` wire format. */
export declare function encodeStartupChrome(manifest: StartupChromeManifest | null): string | null;
/** Saves (or clears when `null`) the native startup chrome shell shown while Hermes boots. */
export declare function saveStartupChrome(manifest: StartupChromeManifest | null): boolean;
/** Hands the root router's navigation state to the native host for process-death restoration. */
export declare function saveNavigation(json: string): void;
/** Reads and validates any saved OS navigation state from the previous process launch. */
export declare function hostNavigation(): string | undefined;
/** Notifies the iOS navigation module whether the root router adopted the saved state. */
export declare function navigationAdopted(adoption: Adoption | undefined): void;
/** True when the host Activity is finishing permanently (back/recents) rather than recreating. */
export declare function hostFinishing(): boolean;
export declare function startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props?: Props): Record<string, unknown>;
export declare function stopSurface(rootTag: number): void;
export declare function flush(): void;
export declare function flushHostNode(_node?: NativeNode): void;
export declare function hostHandleFor(node: NativeNode): HostHandle;
export declare function fabricStats(): {
    engineInstalled: boolean;
    directEngine: boolean;
    waiting: number;
    flushes: number;
    gestures: {
        readonly records: number;
        readonly handlers: number;
        readonly eventHandlers: number;
    } | null;
    direct: import("./direct-runtime.js").DirectRuntimeStats | null;
};
/** Resets cached singletons in unit tests (`tests/support/direct-host.ts`). */
export declare function resetDirectHostForTest(): void;
export {};

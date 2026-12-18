import type { Adoption } from "../hmr-state.js";
import { type Component } from "./deps-svelte.js";
import { type HostResizeListener, type HostResizeRect } from "../resize-observer.js";
/** A style whose values are all numbers, strings and booleans: none can be a shared value, and no key is an animation or transition. */
export declare function plainStyle(style: unknown): boolean;
/**
 * Once the animation layer is loaded: whether a node that has never been through it can need it (`animationProps` returns the attributes
 * as they are for any other node, and building one costs a pass over them): the attributes it reads, a CSS key beside the style or in it,
 * or a style value that could be a shared value.
 */
export declare function mayAnimate(attributes: Record<string, unknown>): boolean;
/**
 * How many nodes a commit has to attach to the animation layer for the first time for the engine to be told (`animatedBatch`). Registering a node costs
 * the UI runtime about 0.8 ms on the A16's coldest core (0.6 for the animation the app starts on its shared value, 0.17 for the descriptor and the mapper),
 * the whole commit is one UI-thread message, and a message over about half a frame period (6 ms at 90 Hz) delays the frame behind it: eight nodes is the
 * first commit that can. One animated button, a row's icon or a handful of badges stay below it.
 */
export declare const BULK_ANIMATED_NODES = 8;
import { NativeNode } from "../renderer.js";
/** Synchronous line metrics returned by RN-next `<Text>` `getTextLayout()`. */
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
export type HostHandle = {
    readonly tag: number;
    /** React Native public-instance tag aliases for `findNodeHandle` and `getNativeTagFromPublicInstance`. */
    readonly _nativeTag?: number;
    readonly __nativeTag?: number;
    /** React Native Fabric internal-instance shapes for Reanimated `getShadowNodeWrapperFromRef` and `ReactFabricPublicInstance`. */
    readonly _internalInstanceHandle?: {
        readonly stateNode: {
            readonly node: object | null;
            readonly canonical?: {
                readonly publicInstance: HostHandle;
            };
        };
    };
    readonly __internalInstanceHandle?: {
        readonly stateNode: {
            readonly node: object | null;
            readonly canonical?: {
                readonly publicInstance: HostHandle;
            };
        };
    };
    measure(callback: (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void): void;
    measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
    measureLayout?(relativeTo: unknown, onSuccess: (x: number, y: number, width: number, height: number) => void, onFail?: () => void): void;
    getBoundingClientRect?(): DOMRectReadOnly;
    unstable_getBoundingClientRect?(): DOMRectReadOnly;
    /** Synchronous text layout metrics on RN-next `<Text>` hosts; returns `undefined` on RN versions without `getTextLayout`. */
    getTextLayout?(): TextLayoutMetrics | undefined;
    dispatchCommand(name: string, args?: unknown[]): void;
    /**
     * Where the element is in the document: the index among the siblings at each level, from the root down. Two positions compare as the
     * elements do in the document (the first index that differs decides), which is how a component that has no native view tells which of
     * its kind comes first (`components/svg/registry.ts`). Read when asked, from the tree as it is then.
     */
    position(): number[];
    /** `scrollTo`, `scrollToEnd`, `focus`, `blur`, `isFocused`, `setSelection` and `setNativeProps` keep React Native's instance signatures. */
    scrollTo(options?: {
        x?: number;
        y?: number;
        animated?: boolean;
    } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
    scrollToEnd(options?: {
        animated?: boolean;
    }): void;
    focus(): void;
    blur(): void;
    isFocused(): boolean;
    setSelection(start: number, end: number): void;
    setNativeProps(props: Record<string, unknown>): void;
};
/** One safe-area-anchored placeholder block painted natively on frame 0 before JS boots. */
export type StartupChromePlaceholder = {
    /** `"top"` anchors `yDp` below the top safe-area inset (and header); `"bottom"` anchors `yDp` above the bottom safe-area inset (and tab bar). Default `"top"`. */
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
    /** Up to 16 rounded placeholder blocks painted natively before JS commits frame 1. */
    placeholders?: readonly StartupChromePlaceholder[];
};
/** Encodes a `StartupChromeManifest` into the bounded `StartupChromeRules.kt` `key=value` wire format. */
export declare function encodeStartupChrome(manifest: StartupChromeManifest | null): string | null;
/** Saves (or clears when `null`) the native startup chrome shell shown while Hermes boots. */
export declare function saveStartupChrome(manifest: StartupChromeManifest | null): boolean;
/** Hands the root router's navigation state to the host, which keeps it for a restart of the process (Android: the Activity's saved instance state; iOS: a file it writes when the app goes to the background). Nothing happens without either module. */
export declare function saveNavigation(json: string): void;
/**
 * The state the previous process left, when the host keeps it in its own way (iOS) and not in `initialProps.navigation` (Android): the JSON of a
 * record that is fresh and that the router can read (`freshNavigation`: the system's say, the build, the attempts, the age), once. A record that is not used is
 * cleared at once, the host being told why; one that is used is cleared by `navigationAdopted` when the surface has started, with what the router did with it.
 * Restoring is best effort: a host that throws leaves the app on its first screen.
 */
export declare function hostNavigation(): string | undefined;
/**
 * The surface started with the state `hostNavigation` gave it: the host can forget it (a start that dies before this is counted, and a state that failed twice is
 * dropped) and write down what the root router made of it (`adoption`, which it left in `hmrState()`): `restored` when it took the state, `dropped` with its reason
 * when it refused it (a route that is gone) or when no router asked for it.
 */
export declare function navigationAdopted(adoption: Adoption | undefined): void;
/** Whether the host's window went away because the user left (Back, a swipe from Recents) and not because it is being recreated: Android's `Activity.isFinishing`. */
export declare function hostFinishing(): boolean;
export declare function fabricStats(): {
    waiting: number;
    engineInstalled: boolean;
    directEngine: boolean;
    direct: import("../fabric-bridge/direct-runtime.js").DirectRuntimeStats | null;
    animationLoaded: boolean;
    gesturesLoaded: boolean;
    gestures: {
        records: number;
        handlers: number;
        eventHandlers: number;
    } | null;
    flushes: number;
    lastFlushMs: number;
    lastCreated: number;
    lastCloned: number;
    lastCompleted: number;
    payloadMs: number;
    createMs: number;
    appendMs: number;
    completeMs: number;
};
/**
 * Spike instrumentation: the cost of the Fabric binding itself, per call, measured without Svelte.
 * Nodes created here are never committed; they are released when garbage collected.
 */
export declare function microbench(count?: number): Record<string, number> | null;
/**
 * `ref` for a Fabric element: the shadow node handle is read at call time, so it is always the latest committed clone. The handle is given when the element is made (`earlyRef`),
 * before there is a view: what is asked of it until then (`focus()` in `onMount`, a measurement) waits, in order, and is done as soon as the view is on the screen.
 */
export type { HostResizeRect };
/**
 * Subscribes a `ResizeObserver` callback directly to a `HostHandle` (or `NativeNode`) layout stream with zero
 * overhead on unobserved views. Returns an unsubscribe function.
 */
export declare function observeHostResize(target: unknown, listener: HostResizeListener): () => void;
/** Commits every pending change in one Fabric transaction per root. */
export declare function flush(): void;
/** Mounts a Svelte component as the content of a Fabric surface and returns the component's exports. */
export declare function startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props: Props): Record<string, unknown>;
/**
 * Synchronously commits the Fabric tree containing `node` when attached to a live surface.
 * Used by `expo-svelte/react` in `resetAfterCommit` so shadow nodes exist before React layout effects and refs (e.g. Reanimated `useAnimatedRef`) run.
 */
export declare function flushHostNode(node: NativeNode): void;
/**
 * Returns (creating `State` if needed) a live `HostHandle` for a host `NativeNode`.
 * Used by `expo-svelte/react` to satisfy React `ref` (`getPublicInstance`) with the same deferred-until-committed handle as Svelte refs.
 */
export declare function hostHandleFor(node: NativeNode): HostHandle;
export declare function stopSurface(rootTag: number): void;

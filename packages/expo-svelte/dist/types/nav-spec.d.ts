/**
 * Canonical Navigation Specification IR (no Fabric, React, or React Native imports).
 *
 * Shared source of truth for:
 *   - Android Direct Engine binary navigation wire (`src/direct/nav-binary.ts` -> `NavBinaryWire.h`)
 *   - iOS `nativeID="svelte:..."` encoder (`encodeNavSpecToNativeId` -> `ExpoSvelteID.cpp`)
 */
import { Kind } from "./direct/wire-constants.js";
type Detent = number | "auto";
type Presentation = "push" | "modal" | "transparentModal" | "sheet" | "formSheet";
type ScreenAnimation = "default" | "none" | "fade" | "slide_from_right" | "slide_from_left" | "slide_from_bottom" | "fade_from_bottom" | "simple_push" | "flip" | "android_activity";
export declare const SHEET_MAX_DETENTS = 4;
export declare const SHEET_DEFAULT_DETENTS: readonly Detent[];
export declare const BACK_BUTTON_WIDTH = 48;
export declare const TAB_ICON_SIZE = 24;
export declare const TOOLBAR_METRICS: {
    readonly android: {
        readonly edge: 4;
        readonly item: 48;
        readonly gap: 0;
    };
    readonly ios: {
        readonly edge: 16;
        readonly item: 44;
        readonly gap: 4;
    };
};
export declare const SLOT_LEFT = 1;
export declare const SLOT_CENTER = 2;
export declare const SLOT_RIGHT = 4;
export declare const SLOT_SEARCH = 8;
export declare const SLOT_TOOLBAR_CENTER = 1;
export interface OptColor {
    readonly set: boolean;
    readonly argb: number;
}
export interface ScreenNavSpec {
    readonly kind: typeof Kind.Screen;
    readonly activityState: number;
    readonly presentation: Presentation;
    readonly presentationCode: number;
    readonly gestureEnabled: 0 | 1;
    readonly animation: ScreenAnimation;
    readonly animationCode: number;
    readonly nativeBack: 0 | 1;
    readonly detents: readonly Detent[];
    readonly detentFractions: readonly number[];
    readonly initialDetent: number;
    readonly grabber: 0 | 1;
    readonly dismissible: 0 | 1;
    readonly noBackdrop: 0 | 1;
    readonly hasSystemBars: boolean;
    readonly statusBarStyle: 0 | 1 | 2;
    readonly statusBarHidden: 0 | 1;
    readonly navBarColor: OptColor;
    readonly navBarStyle: 0 | 1 | 2;
}
export interface HeaderNavSpec {
    readonly kind: typeof Kind.Header;
    readonly flags: number;
    readonly title: string | undefined;
    readonly subtitle: string | undefined;
    readonly backTitle: string | undefined;
    readonly tintColor: OptColor;
    readonly bgColor: OptColor;
    readonly slotMask: number;
}
export interface SlotNavSpec {
    readonly kind: typeof Kind.HeaderSlot;
    readonly slotName: "header-left" | "header-center" | "header-right" | "header-search" | "toolbar-center";
    readonly slotCode: 0 | 1 | 2 | 3 | 4;
    readonly isSearch: boolean;
    readonly placeholder: string | undefined;
    readonly value: string | undefined;
    readonly eventCount: number;
}
export interface TabsNavSpec {
    readonly kind: typeof Kind.Tabs;
    readonly selectedIndex: number;
    readonly selectCount: number;
    readonly tintColor: OptColor;
    readonly inactiveTintColor: OptColor;
    readonly bgColor: OptColor;
    readonly hideLabels: 0 | 1;
}
export interface TabNavSpec {
    readonly kind: typeof Kind.Tab;
    readonly key: string | undefined;
    readonly title: string | undefined;
    readonly icon: string | undefined;
    readonly selectedIcon: string | undefined;
    readonly iconIsView: 0 | 1;
    readonly badge: string | undefined;
    readonly disabled: 0 | 1;
}
export interface TabIconNavSpec {
    readonly kind: typeof Kind.TabIcon;
}
export interface ToolbarNavSpec {
    readonly kind: typeof Kind.Toolbar;
    readonly flags: number;
    readonly tintColor: OptColor;
    readonly bgColor: OptColor;
    readonly slotMask: number;
}
export interface ToolbarItemNavSpec {
    readonly kind: typeof Kind.ToolbarItem;
    readonly key: string | undefined;
    readonly title: string | undefined;
    readonly icon: string | undefined;
    readonly iconIsView: 0 | 1;
    readonly badge: string | undefined;
    readonly disabled: 0 | 1;
    readonly spacer: 0 | 1;
}
export interface StackNavSpec {
    readonly kind: typeof Kind.Stack;
}
export type NavSpec = StackNavSpec | ScreenNavSpec | HeaderNavSpec | SlotNavSpec | TabsNavSpec | TabNavSpec | TabIconNavSpec | ToolbarNavSpec | ToolbarItemNavSpec;
/** Formats an `OptColor` (or CSS color / ARGB int) into `rrggbbaa` hex for `svelte:*` `nativeID`s. */
export declare function colorToWire(value: unknown): string | undefined;
/** Normalizes up to 4 sheet detents (fractions in `(0, 1]` or `"auto"`), deduplicated, falling back to `[0.5, 1]`. */
export declare function normalizeDetents(input: unknown): Detent[];
/** Normalizes a tab / toolbar-item badge (`true` -> `""` dot, `> 99` -> `"99+"`). */
export declare function badgeText(badge: unknown): string | undefined;
/** Normalizes any `native-*` navigation tag + attributes into a canonical `NavSpec` IR (or `null` for non-nav tags). */
export declare function normalizeNavSpec(tagName: string, attrs: Readonly<Record<string, unknown>>): NavSpec | null;
/** Bottom-anchored Yoga box for a sheet screen sized from its detents and available surface height. */
export declare function sheetStyle(detents: readonly Detent[], available: number | undefined): Record<string, unknown>;
/** Layout box styles owned by navigation tags (identical across Android Direct Engine and iOS Fabric). */
export declare function navLayoutStyle(tagName: string, attrs: Readonly<Record<string, unknown>>): Record<string, unknown>;
/**
 * Encodes a canonical `NavSpec` into the iOS `nativeID="svelte:..."` wire format
 * (consumed by `ExpoSvelteID.cpp` and verified differentially against Android `NavBinaryWire`).
 */
export declare function encodeNavSpecToNativeId(spec: NavSpec): string;
export {};

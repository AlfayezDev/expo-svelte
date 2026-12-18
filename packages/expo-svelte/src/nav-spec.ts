/**
 * Canonical Navigation Specification IR (`nav-spec.ts`) — ZERO Fabric / React / RN imports.
 *
 * Shared single source of truth for:
 *   1. Android Direct Engine binary navigation wire (`src/direct/nav-binary.ts` -> `NavBinaryWire.h`)
 *   2. iOS transitional `nativeID="svelte:..."` encoder (`encodeNavSpecToNativeId` -> `ExpoSvelteID.cpp`)
 *   3. Differential 3-way parity tests (`decodeNavSpecRecords` vs C++ `NavBinaryWire` & `ExpoSvelteID`)
 */

import { Kind } from "./direct/wire-constants.ts";

export type Detent = number | "auto";
export type Presentation = "push" | "modal" | "transparentModal" | "sheet" | "formSheet";
export type BarStyle = "light" | "dark";
export type ScreenAnimation =
  | "default"
  | "none"
  | "fade"
  | "slide_from_right"
  | "slide_from_left"
  | "slide_from_bottom"
  | "fade_from_bottom"
  | "simple_push"
  | "flip"
  | "android_activity";

export const SHEET_MAX_DETENTS = 4;
export const SHEET_DEFAULT_DETENTS: readonly Detent[] = [0.5, 1];
export const BACK_BUTTON_WIDTH = 48;
export const TAB_ICON_SIZE = 24;
export const TOOLBAR_METRICS = {
  ios: { item: 36, gap: 4, edge: 8 },
  android: { item: 40, gap: 4, edge: 8 },
} as const;

export const SLOT_LEFT = 1;
export const SLOT_CENTER = 2;
export const SLOT_RIGHT = 4;
export const SLOT_SEARCH = 8;
export const SLOT_TOOLBAR_CENTER = 1;

export interface OptColor {
  readonly set: boolean;
  readonly argb: number;
}

export const NO_COLOR: OptColor = Object.freeze({ set: false, argb: 0 });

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
  readonly detentFractions: readonly number[]; // -1 for "auto"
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
  readonly flags: number; // bit0 large, bit1 translucent, bit2 back, bit3 hideShadow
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
  readonly flags: number; // bit0 hidden, bit1 translucent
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

export type NavSpec =
  | StackNavSpec
  | ScreenNavSpec
  | HeaderNavSpec
  | SlotNavSpec
  | TabsNavSpec
  | TabNavSpec
  | TabIconNavSpec
  | ToolbarNavSpec
  | ToolbarItemNavSpec;

const PRESENTATION_CODE: Readonly<Record<Presentation, number>> = {
  push: 0,
  modal: 1,
  transparentModal: 2,
  sheet: 3,
  formSheet: 4,
};

const ANIMATION_CODE: Readonly<Record<ScreenAnimation, number>> = {
  default: 0,
  none: 1,
  fade: 2,
  slide_from_right: 3,
  slide_from_bottom: 4,
  slide_from_left: 5,
  fade_from_bottom: 6,
  android_activity: 7,
  flip: 8,
  simple_push: 9,
};

const SLOT_CODE_BY_TAG: Readonly<
  Record<string, { name: SlotNavSpec["slotName"]; code: 0 | 1 | 2 | 3 | 4 }>
> = {
  "native-header-left": { name: "header-left", code: 0 },
  "native-header-center": { name: "header-center", code: 1 },
  "native-header-right": { name: "header-right", code: 2 },
  "native-header-search": { name: "header-search", code: 3 },
  "native-toolbar-center": { name: "toolbar-center", code: 4 },
};

/** `rrggbbaa` wire string matching `navigation.ts:colorToWire`. */
export function colorToWire(value: unknown): string | undefined {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? `${byte((value >>> 16) & 255)}${byte((value >>> 8) & 255)}${byte(value & 255)}${byte((value >>> 24) & 255)}`
      : undefined;
  }
  if (typeof value !== "string") return undefined;
  const source = value.trim().toLowerCase();
  if (source === "transparent") return "00000000";
  const hex = /^#([0-9a-f]+)$/.exec(source)?.[1];
  if (hex && (hex.length === 3 || hex.length === 4 || hex.length === 6 || hex.length === 8)) {
    const full = hex.length <= 4 ? [...hex].map((d) => d + d).join("") : hex;
    return full.length === 6 ? `${full}ff` : full;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/.exec(source);
  if (rgb) {
    return `${byte(Number(rgb[1]))}${byte(Number(rgb[2]))}${byte(Number(rgb[3]))}${byte(rgb[4] === undefined ? 255 : Number(rgb[4]) * 255)}`;
  }
  return undefined;
}

/** Parses any color accepted by `colorToWire` into a signed 32-bit `0xAARRGGBB` OptColor. */
export function colorToOptArgb(value: unknown): OptColor {
  const wire = colorToWire(value);
  if (!wire || !/^[0-9a-fA-F]{8}$/.test(wire)) return NO_COLOR;
  const rgba = Number.parseInt(wire, 16);
  const argb = (((rgba & 255) << 24) | (rgba >>> 8)) | 0;
  return { set: true, argb };
}

/** Normalizes up to 4 sheet detents (fractions in `(0, 1]` or `"auto"`), deduplicated, falling back to `[0.5, 1]`. */
export function normalizeDetents(input: unknown): Detent[] {
  const out: Detent[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      const valid = item === "auto" || (typeof item === "number" && Number.isFinite(item) && item > 0 && item <= 1);
      if (valid && !out.includes(item as Detent) && out.length < SHEET_MAX_DETENTS) {
        out.push(item as Detent);
      }
    }
  }
  return out.length > 0 ? out : [...SHEET_DEFAULT_DETENTS];
}

/** Normalizes a tab / toolbar-item badge (`true` -> `""` dot, `> 99` -> `"99+"`). */
export function badgeText(badge: unknown): string | undefined {
  if (badge === true) return "";
  if (typeof badge === "number" && Number.isFinite(badge) && badge > 0) {
    return badge > 99 ? "99+" : String(Math.floor(badge));
  }
  return typeof badge === "string" && badge !== "" ? badge : undefined;
}

function nonEmptyString(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function barStyleCode(v: unknown): 0 | 1 | 2 {
  return v === "light" ? 1 : v === "dark" ? 2 : 0;
}

export function normalizeScreenSpec(attrs: Readonly<Record<string, unknown>>): ScreenNavSpec {
  const pRaw = attrs.stackPresentation;
  const presentation: Presentation =
    typeof pRaw === "string" && Object.hasOwn(PRESENTATION_CODE, pRaw) ? (pRaw as Presentation) : "push";
  const aRaw = attrs.stackAnimation;
  const animation: ScreenAnimation =
    typeof aRaw === "string" && Object.hasOwn(ANIMATION_CODE, aRaw) ? (aRaw as ScreenAnimation) : "default";
  const activityState = typeof attrs.activityState === "number" && Number.isFinite(attrs.activityState) ? attrs.activityState | 0 : 2;
  const isForm = presentation === "formSheet";
  const detents: Detent[] = isForm ? [1] : presentation === "sheet" ? normalizeDetents(attrs.sheetDetents) : [...SHEET_DEFAULT_DETENTS];
  const detentFractions = detents.map((d) => (d === "auto" ? -1 : d));
  const initialRaw = presentation === "sheet" ? detents.indexOf(attrs.sheetInitialDetent as Detent) : 0;
  const initialDetent = Math.max(0, Math.min(initialRaw < 0 ? 0 : initialRaw, detentFractions.length - 1));
  const grabber: 0 | 1 = isForm ? (attrs.sheetGrabber === true ? 1 : 0) : attrs.sheetGrabber === false ? 0 : 1;
  const dismissible: 0 | 1 = attrs.sheetDismissible === false ? 0 : 1;
  const noBackdrop: 0 | 1 = attrs.sheetBackdrop === "none" ? 1 : 0;

  const statusBarStyle = barStyleCode(attrs.statusBarStyle);
  const statusBarHidden: 0 | 1 = attrs.statusBarHidden === true ? 1 : 0;
  const navBarColor = colorToOptArgb(attrs.navigationBarColor);
  const navBarStyle = barStyleCode(attrs.navigationBarStyle);
  const hasSystemBars = statusBarStyle !== 0 || statusBarHidden === 1 || navBarColor.set || navBarStyle !== 0;

  return {
    kind: Kind.Screen,
    activityState,
    presentation,
    presentationCode: PRESENTATION_CODE[presentation],
    gestureEnabled: attrs.gestureEnabled === false ? 0 : 1,
    animation,
    animationCode: ANIMATION_CODE[animation],
    nativeBack: attrs.nativeBackButtonDismissalEnabled === false ? 0 : 1,
    detents,
    detentFractions,
    initialDetent,
    grabber,
    dismissible,
    noBackdrop,
    hasSystemBars,
    statusBarStyle,
    statusBarHidden,
    navBarColor,
    navBarStyle,
  };
}

export function normalizeHeaderSpec(attrs: Readonly<Record<string, unknown>>): HeaderNavSpec {
  const flags =
    (attrs.large === true ? 1 : 0) |
    (attrs.translucent === true ? 2 : 0) |
    (attrs.back === true ? 4 : 0) |
    (attrs.hideShadow === true ? 8 : 0);
  const slotMask = typeof attrs.slots === "number" && attrs.slots > 0 ? attrs.slots | 0 : 0;
  return {
    kind: Kind.Header,
    flags,
    title: nonEmptyString(attrs.title),
    subtitle: nonEmptyString(attrs.subtitle),
    backTitle: nonEmptyString(attrs.backTitle),
    tintColor: colorToOptArgb(attrs.tint),
    bgColor: colorToOptArgb(attrs.background),
    slotMask,
  };
}

export function normalizeSlotSpec(tagName: string, attrs: Readonly<Record<string, unknown>>): SlotNavSpec {
  const meta = SLOT_CODE_BY_TAG[tagName] ?? { name: "header-left" as const, code: 0 as const };
  const isSearch = meta.code === 3;
  return {
    kind: Kind.HeaderSlot,
    slotName: meta.name,
    slotCode: meta.code,
    isSearch,
    placeholder: isSearch ? nonEmptyString(attrs.placeholder) : undefined,
    value: isSearch ? nonEmptyString(attrs.value) : undefined,
    eventCount: isSearch && typeof attrs.eventCount === "number" && attrs.eventCount > 0 ? attrs.eventCount | 0 : 0,
  };
}

export function normalizeTabsSpec(attrs: Readonly<Record<string, unknown>>): TabsNavSpec {
  return {
    kind: Kind.Tabs,
    selectedIndex: typeof attrs.selectedIndex === "number" ? attrs.selectedIndex | 0 : 0,
    selectCount: typeof attrs.selectCount === "number" && attrs.selectCount > 0 ? attrs.selectCount | 0 : 0,
    tintColor: colorToOptArgb(attrs.tint),
    inactiveTintColor: colorToOptArgb(attrs.inactiveTint),
    bgColor: colorToOptArgb(attrs.background),
    hideLabels: attrs.labels === "never" ? 1 : 0,
  };
}

export function normalizeTabSpec(attrs: Readonly<Record<string, unknown>>): TabNavSpec {
  return {
    kind: Kind.Tab,
    key: nonEmptyString(attrs.tabKey),
    title: nonEmptyString(attrs.title),
    icon: nonEmptyString(attrs.icon),
    selectedIcon: nonEmptyString(attrs.selectedIcon),
    iconIsView: attrs.iconView === true ? 1 : 0,
    badge: badgeText(attrs.badge),
    disabled: attrs.disabled === true ? 1 : 0,
  };
}

export function normalizeToolbarSpec(attrs: Readonly<Record<string, unknown>>): ToolbarNavSpec {
  const flags = (attrs.hidden === true ? 1 : 0) | (attrs.translucent === true ? 2 : 0);
  const slotMask = typeof attrs.slots === "number" && attrs.slots > 0 ? attrs.slots | 0 : 0;
  return {
    kind: Kind.Toolbar,
    flags,
    tintColor: colorToOptArgb(attrs.tint),
    bgColor: colorToOptArgb(attrs.background),
    slotMask,
  };
}

export function normalizeToolbarItemSpec(attrs: Readonly<Record<string, unknown>>): ToolbarItemNavSpec {
  if (attrs.spacer === true) {
    return {
      kind: Kind.ToolbarItem,
      key: undefined,
      title: undefined,
      icon: undefined,
      iconIsView: 0,
      badge: undefined,
      disabled: 0,
      spacer: 1,
    };
  }
  return {
    kind: Kind.ToolbarItem,
    key: nonEmptyString(attrs.itemKey),
    title: nonEmptyString(attrs.title),
    icon: nonEmptyString(attrs.icon),
    iconIsView: attrs.iconView === true ? 1 : 0,
    badge: badgeText(attrs.badge),
    disabled: attrs.disabled === true ? 1 : 0,
    spacer: 0,
  };
}

/** Normalizes any `native-*` navigation tag + attributes into a canonical `NavSpec` IR (or `null` for non-nav tags). */
export function normalizeNavSpec(tagName: string, attrs: Readonly<Record<string, unknown>>): NavSpec | null {
  switch (tagName) {
    case "native-stack":
      return { kind: Kind.Stack };
    case "native-screen":
      return normalizeScreenSpec(attrs);
    case "native-header":
      return normalizeHeaderSpec(attrs);
    case "native-header-left":
    case "native-header-center":
    case "native-header-right":
    case "native-header-search":
    case "native-toolbar-center":
      return normalizeSlotSpec(tagName, attrs);
    case "native-tabs":
      return normalizeTabsSpec(attrs);
    case "native-tab":
      return normalizeTabSpec(attrs);
    case "native-tab-icon":
      return { kind: Kind.TabIcon };
    case "native-toolbar":
      return normalizeToolbarSpec(attrs);
    case "native-toolbar-item":
      return normalizeToolbarItemSpec(attrs);
    default:
      return null;
  }
}

/** Layout box styles owned by navigation tags (identical across Android Direct Engine and iOS Fabric). */
export function navLayoutStyle(tagName: string, attrs: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (tagName === "native-stack" || tagName === "native-tabs") return { flex: 1 };
  if (tagName === "native-screen") {
    const spec = normalizeScreenSpec(attrs);
    if (spec.presentation === "sheet") {
      const avail = typeof attrs.availableHeight === "number" ? attrs.availableHeight : undefined;
      const fracs = spec.detents.filter((d): d is number => d !== "auto");
      const tallest = fracs.length > 0 ? Math.max(...fracs) : 0;
      const size = (f: number) => (avail === undefined ? `${Math.round(f * 100)}%` : Math.round(f * avail));
      const box: Record<string, unknown> = {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        maxHeight: avail === undefined ? "100%" : Math.round(avail),
      };
      if (spec.detents.includes("auto")) {
        if (tallest) box.minHeight = size(tallest);
      } else {
        box.height = size(tallest);
      }
      return box;
    }
    if (spec.presentation === "formSheet") {
      return { position: "absolute", top: typeof attrs.topInset === "number" ? attrs.topInset : 0, left: 0, right: 0, bottom: 0 };
    }
    return { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };
  }
  if (tagName === "native-header") {
    const overlay = attrs.large === true || attrs.translucent === true;
    const inset = typeof attrs.headerInset === "number" ? attrs.headerInset : 0;
    const height = typeof attrs.headerHeight === "number" ? attrs.headerHeight : 0;
    return {
      ...(overlay ? { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1 } : {}),
      height,
      paddingTop: inset,
      paddingStart: attrs.back === true ? BACK_BUTTON_WIDTH : 0,
      flexDirection: "row",
      alignItems: "center",
    };
  }
  if (tagName === "native-header-left" || tagName === "native-header-right") {
    return { flexDirection: "row", alignItems: "center" };
  }
  if (tagName === "native-header-center") {
    return { flexDirection: "row", alignItems: "center", flex: 1, justifyContent: attrs.align === "start" ? "flex-start" : "center" };
  }
  if (tagName === "native-header-search") {
    const below =
      typeof attrs.surfaceHeight === "number" && typeof attrs.headerHeight === "number"
        ? Math.max(0, attrs.surfaceHeight - attrs.headerHeight)
        : undefined;
    return { position: "absolute", top: "100%", left: 0, right: 0, ...(below === undefined ? { bottom: 0 } : { height: below }) };
  }
  if (tagName === "native-tab") {
    const bottom = typeof attrs.barHeight === "number" ? attrs.barHeight : 0;
    return { position: "absolute", top: 0, left: 0, right: 0, bottom };
  }
  if (tagName === "native-tab-icon") {
    return { position: "absolute", top: 0, left: 0, width: TAB_ICON_SIZE, height: TAB_ICON_SIZE, alignItems: "center", justifyContent: "center" };
  }
  const metrics = TOOLBAR_METRICS[attrs.toolbarPlatform === "ios" ? "ios" : "android"];
  if (tagName === "native-toolbar") {
    const inset = typeof attrs.toolbarInset === "number" ? attrs.toolbarInset : 0;
    const height = typeof attrs.toolbarHeight === "number" ? attrs.toolbarHeight : 0;
    return {
      ...(attrs.translucent === true ? { position: "absolute", left: 0, right: 0, bottom: 0 } : {}),
      height,
      paddingBottom: inset,
      paddingHorizontal: metrics.edge,
      flexDirection: "row",
      alignItems: "center",
    };
  }
  if (tagName === "native-toolbar-item") {
    if (attrs.spacer === true) return { flexGrow: attrs.centered === true ? 0 : 1 };
    return { width: metrics.item, marginHorizontal: metrics.gap, flexDirection: "row", alignItems: "center", justifyContent: "center" };
  }
  if (tagName === "native-toolbar-center") {
    return { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center" };
  }
  return {};
}

/**
 * Encodes a canonical `NavSpec` into the iOS `nativeID="svelte:..."` wire format
 * (consumed by `ExpoSvelteID.cpp` and verified differentially against Android `NavBinaryWire`).
 */
export function encodeNavSpecToNativeId(spec: NavSpec): string {
  const enc = (v: string | number) => encodeURIComponent(String(v));
  const pairs: Array<readonly [string, string | number | undefined]> = [];
  const argbToWire = (c: OptColor): string | undefined => {
    if (!c.set) return undefined;
    const u = c.argb >>> 0;
    const rgba = (((u & 0x00ffffff) << 8) | ((u >>> 24) & 0xff)) >>> 0;
    return rgba.toString(16).padStart(8, "0");
  };
  const barChar = (code: 0 | 1 | 2): string | undefined => (code === 1 ? "l" : code === 2 ? "d" : undefined);

  let kindStr = "stack";
  switch (spec.kind) {
    case Kind.Stack:
      return "svelte:stack";
    case Kind.TabIcon:
      return "svelte:tab-icon";
    case Kind.Screen: {
      kindStr = "screen";
      pairs.push(
        ["a", spec.activityState],
        ["p", spec.presentation],
        ["g", spec.gestureEnabled],
        ["s", spec.animation],
        ["b", spec.nativeBack],
      );
      if (spec.presentation === "sheet") {
        pairs.push(
          ["dt", spec.detents.map(enc).join(",")],
          ["di", spec.initialDetent === 0 ? undefined : spec.initialDetent],
          ["gr", spec.grabber === 0 ? 0 : undefined],
          ["dm", spec.dismissible === 0 ? 0 : undefined],
          ["bd", spec.noBackdrop === 1 ? 1 : undefined],
        );
      } else if (spec.presentation === "formSheet") {
        pairs.push(
          ["gr", spec.grabber === 1 ? 1 : undefined],
          ["dm", spec.dismissible === 0 ? 0 : undefined],
          ["bd", spec.noBackdrop === 1 ? 1 : undefined],
        );
      }
      if (spec.hasSystemBars) {
        pairs.push(
          ["ss", barChar(spec.statusBarStyle)],
          ["sx", spec.statusBarHidden === 1 ? 1 : undefined],
          ["nc", argbToWire(spec.navBarColor)],
          ["ns", barChar(spec.navBarStyle)],
        );
      }
      break;
    }
    case Kind.Header: {
      kindStr = "header";
      pairs.push(
        ["t", spec.title !== undefined ? enc(spec.title) : undefined],
        ["st", spec.subtitle !== undefined ? enc(spec.subtitle) : undefined],
        ["bt", spec.backTitle !== undefined ? enc(spec.backTitle) : undefined],
        ["l", (spec.flags & 1) !== 0 ? 1 : undefined],
        ["tl", (spec.flags & 2) !== 0 ? 1 : undefined],
        ["bk", (spec.flags & 4) !== 0 ? 1 : undefined],
        ["hs", (spec.flags & 8) !== 0 ? 1 : undefined],
        ["tc", argbToWire(spec.tintColor)],
        ["bg", argbToWire(spec.bgColor)],
        ["sl", spec.slotMask > 0 ? spec.slotMask : undefined],
      );
      break;
    }
    case Kind.HeaderSlot: {
      kindStr = spec.slotName;
      if (spec.isSearch) {
        pairs.push(
          ["ph", spec.placeholder !== undefined ? enc(spec.placeholder) : undefined],
          ["v", spec.value !== undefined ? enc(spec.value) : undefined],
          ["ec", spec.eventCount > 0 ? spec.eventCount : undefined],
        );
      }
      break;
    }
    case Kind.Tabs: {
      kindStr = "tabs";
      pairs.push(
        ["sel", spec.selectedIndex],
        ["sc", spec.selectCount > 0 ? spec.selectCount : undefined],
        ["tc", argbToWire(spec.tintColor)],
        ["uc", argbToWire(spec.inactiveTintColor)],
        ["bg", argbToWire(spec.bgColor)],
        ["lb", spec.hideLabels === 1 ? 1 : undefined],
      );
      break;
    }
    case Kind.Tab: {
      kindStr = "tab";
      pairs.push(
        ["k", spec.key !== undefined ? enc(spec.key) : undefined],
        ["t", spec.title !== undefined ? enc(spec.title) : undefined],
        ["ic", spec.icon !== undefined ? enc(spec.icon) : undefined],
        ["is", spec.selectedIcon !== undefined ? enc(spec.selectedIcon) : undefined],
        ["iv", spec.iconIsView === 1 ? 1 : undefined],
        ["bd", spec.badge !== undefined ? enc(spec.badge) : undefined],
        ["ds", spec.disabled === 1 ? 1 : undefined],
      );
      break;
    }
    case Kind.Toolbar: {
      kindStr = "toolbar";
      pairs.push(
        ["hd", (spec.flags & 1) !== 0 ? 1 : undefined],
        ["tl", (spec.flags & 2) !== 0 ? 1 : undefined],
        ["tc", argbToWire(spec.tintColor)],
        ["bg", argbToWire(spec.bgColor)],
        ["sl", spec.slotMask > 0 ? spec.slotMask : undefined],
      );
      break;
    }
    case Kind.ToolbarItem: {
      kindStr = "toolbar-item";
      if (spec.spacer === 1) {
        pairs.push(["sp", 1]);
      } else {
        pairs.push(
          ["k", spec.key !== undefined ? enc(spec.key) : undefined],
          ["t", spec.title !== undefined ? enc(spec.title) : undefined],
          ["ic", spec.icon !== undefined ? enc(spec.icon) : undefined],
          ["iv", spec.iconIsView === 1 ? 1 : undefined],
          ["bd", spec.badge !== undefined ? enc(spec.badge) : undefined],
          ["ds", spec.disabled === 1 ? 1 : undefined],
        );
      }
      break;
    }
  }
  let out = `svelte:${kindStr}`;
  for (const [k, v] of pairs) {
    if (v !== undefined) out += `;${k}=${v}`;
  }
  return out;
}

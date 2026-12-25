/**
 * Test-only legacy `nativeID="svelte:..."` encoder and reference decoder (`decodeRecords`).
 *
 * Production Android and iOS use the binary `CmdOp.SetNavRecord` wire (`src/direct/nav-binary.ts`),
 * while `DirectTestHost` and navigation contract/DST tests project `NavSpec` into `nativeID` strings
 * for compact readable assertions and differential testing.
 */
import {
  SHEET_DEFAULT_DETENTS,
  SHEET_MAX_DETENTS,
  navLayoutStyle,
  normalizeNavSpec,
  type NavSpec,
  type OptColor,
} from "../../src/nav-spec.ts";
import { Kind } from "../../src/direct/wire-constants.ts";

type Pair = readonly [key: string, value: string | number | undefined];

/** `svelte:<kind>` plus the pairs whose value is defined; values are percent-encoded. */
export function encodeNativeID(kind: string, pairs: readonly Pair[]): string {
  let id = `svelte:${kind}`;
  for (const [key, value] of pairs) if (value !== undefined) id += `;${key}=${value}`;
  return id;
}

/** The parts of a `nativeID`: its kind and its raw (still encoded) values; use `decodeValue` and `decodeList` to read them. */
export function parseNativeID(id: string): { kind: string; pairs: Record<string, string> } | null {
  if (!id.startsWith("svelte:")) return null;
  const [kind, ...rest] = id.slice("svelte:".length).split(";");
  const pairs: Record<string, string> = {};
  for (const part of rest) {
    const at = part.indexOf("=");
    if (at > 0) pairs[part.slice(0, at)] = part.slice(at + 1);
  }
  return { kind, pairs };
}

export const decodeValue = (raw: string): string => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

export const decodeList = (raw: string): string[] => (raw === "" ? [] : raw.split(",").map(decodeValue));

const wireInt = (raw: string | undefined, fallback: number): number => {
  const value = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isNaN(value) ? fallback : value;
};

const argb = (raw: string | undefined): [number, number] => {
  if (!raw || !/^[0-9a-fA-F]{8}$/.test(raw)) return [0, 0];
  const rgba = Number.parseInt(raw, 16);
  return [1, (((rgba & 255) << 24) | (rgba >>> 8)) >>> 0];
};

/** Encodes a canonical `NavSpec` into the test-only `nativeID="svelte:..."` representation. */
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

const SCREEN_KEYS = ["activityState", "stackPresentation", "gestureEnabled", "stackAnimation", "nativeBackButtonDismissalEnabled", "sheetDetents", "sheetInitialDetent", "sheetGrabber", "sheetDismissible", "sheetBackdrop", "availableHeight", "topInset", "statusBarStyle", "statusBarHidden", "navigationBarColor", "navigationBarStyle"];
const HEADER_KEYS = ["title", "subtitle", "backTitle", "large", "translucent", "back", "hideShadow", "tint", "background", "slots", "headerHeight", "headerInset", "align"];
const SLOT_KEYS = ["placeholder", "value", "eventCount", "align", "surfaceHeight", "headerHeight"];
const TABS_KEYS = ["selectedIndex", "selectCount", "tint", "inactiveTint", "background", "labels", "barHeight"];
const TAB_KEYS = ["tabKey", "title", "icon", "selectedIcon", "iconView", "badge", "disabled", "barHeight"];
const TOOLBAR_KEYS = ["hidden", "translucent", "tint", "background", "slots", "toolbarHeight", "toolbarInset", "toolbarPlatform"];
const TOOLBAR_ITEM_KEYS = ["itemKey", "title", "icon", "iconView", "badge", "disabled", "spacer", "centered", "toolbarPlatform"];

const CONSUMED_KEYS: Record<string, readonly string[]> = {
  "native-screen": SCREEN_KEYS,
  "native-header": HEADER_KEYS,
  "native-header-left": SLOT_KEYS,
  "native-header-center": SLOT_KEYS,
  "native-header-right": SLOT_KEYS,
  "native-header-search": SLOT_KEYS,
  "native-tabs": TABS_KEYS,
  "native-tab": TAB_KEYS,
  "native-tab-icon": TAB_KEYS,
  "native-toolbar": TOOLBAR_KEYS,
  "native-toolbar-item": TOOLBAR_ITEM_KEYS,
  "native-toolbar-center": TOOLBAR_ITEM_KEYS,
};

function withId(attributes: Record<string, unknown>, consumed: readonly string[] | undefined, nativeID: string, style: Record<string, unknown>): Record<string, unknown> {
  if (!consumed) return { ...attributes, nativeID, style: [style, attributes.style] };
  const rest: Record<string, unknown> = {};
  for (const key in attributes) if (!consumed.includes(key)) rest[key] = attributes[key];
  return { ...rest, nativeID, style: [style, attributes.style] };
}

export function navigationProps(name: string, attributes: Record<string, unknown>): Record<string, unknown> {
  const spec = normalizeNavSpec(name, attributes);
  const nativeID = spec ? encodeNavSpecToNativeId(spec) : "svelte:stack";
  const style = navLayoutStyle(name, attributes);
  const encoded = withId(attributes, CONSUMED_KEYS[name], nativeID, style);
  if (name === "native-toolbar-item" && attributes.spacer !== true) {
    return { ...encoded, pointerEvents: "box-only" };
  }
  return encoded;
}

export type NavRecord = { id: number; values: (number | string)[] };
export const NAV_KINDS: Record<string, number> = { stack: 10, screen: 11, header: 12, "header-left": 13, "header-center": 13, "header-right": 13, "header-search": 13, tabs: 14, tab: 15, "tab-icon": 16, toolbar: 17, "toolbar-item": 18, "toolbar-center": 13 };
const SLOTS: Record<string, number> = { "header-left": 0, "header-center": 1, "header-right": 2, "header-search": 3, "toolbar-center": 4 };
const PRESENTATION_CODE: Record<string, number> = { push: 0, modal: 1, transparentModal: 2, sheet: 3, formSheet: 4 };
const ANIMATION_CODE: Record<string, number> = {
  default: 0, none: 1, fade: 2, slide_from_right: 3, slide_from_bottom: 4, slide_from_left: 5, fade_from_bottom: 6, android_activity: 7, flip: 8, simple_push: 9,
};
const barCode = (raw: string | undefined) => (raw === "l" ? 1 : raw === "d" ? 2 : 0);

export function decodeRecords(nativeID: string): { kind: number; records: NavRecord[] } | null {
  const parsed = parseNativeID(nativeID);
  const kind = parsed ? NAV_KINDS[parsed.kind] : undefined;
  if (!parsed || kind === undefined) return null;
  const { pairs } = parsed;
  const string = (key: string): string | number => (pairs[key] === undefined ? -1 : decodeValue(pairs[key]));
  const records: NavRecord[] = [];
  switch (parsed.kind) {
    case "screen": {
      records.push({ id: 110, values: [wireInt(pairs.a, 2), PRESENTATION_CODE[pairs.p] ?? 0, wireInt(pairs.g, 1), ANIMATION_CODE[pairs.s] ?? 0, wireInt(pairs.b, 1)] });
      if (pairs.p === "sheet" || pairs.p === "formSheet") {
        const form = pairs.p === "formSheet";
        const parsedDetents = form ? [1] : pairs.dt === undefined ? [...SHEET_DEFAULT_DETENTS] : decodeList(pairs.dt).map((item) => (item === "auto" ? "auto" : Number(item)));
        const detents = parsedDetents.length > 0 ? parsedDetents : [...SHEET_DEFAULT_DETENTS];
        const fractions = detents.slice(0, SHEET_MAX_DETENTS).map((item) => (item === "auto" ? -1 : item));
        const initialDetent = Math.max(0, Math.min(wireInt(pairs.di, 0), fractions.length - 1));
        records.push({ id: 122, values: [fractions.length, ...fractions, initialDetent, wireInt(pairs.gr, form ? 0 : 1), wireInt(pairs.dm, 1), wireInt(pairs.bd, 0)] });
      }
      if (["ss", "sx", "nc", "ns"].some((key) => pairs[key] !== undefined)) {
        records.push({ id: 125, values: [barCode(pairs.ss), wireInt(pairs.sx, 0), ...argb(pairs.nc), barCode(pairs.ns)] });
      }
      break;
    }
    case "header": {
      const flags = (pairs.l === "1" ? 1 : 0) | (pairs.tl === "1" ? 2 : 0) | (pairs.bk === "1" ? 4 : 0) | (pairs.hs === "1" ? 8 : 0);
      records.push({ id: 120, values: [flags, string("t"), string("st"), string("bt"), ...argb(pairs.tc), ...argb(pairs.bg)] });
      records.push({ id: 121, values: [wireInt(pairs.sl, 0)] });
      break;
    }
    case "header-left": case "header-center": case "header-right": case "header-search": case "toolbar-center": {
      records.push({ id: 126, values: [SLOTS[parsed.kind]] });
      if (parsed.kind === "header-search") records.push({ id: 127, values: [string("ph"), string("v"), wireInt(pairs.ec, 0)] });
      break;
    }
    case "tabs":
      records.push({ id: 123, values: [wireInt(pairs.sel, 0), wireInt(pairs.sc, 0), ...argb(pairs.tc), ...argb(pairs.uc), ...argb(pairs.bg), wireInt(pairs.lb, 0)] });
      break;
    case "tab":
      records.push({ id: 124, values: [string("k"), string("t"), string("ic"), string("is"), wireInt(pairs.iv, 0), pairs.bd === undefined ? 0 : decodeValue(pairs.bd) === "" ? 1 : 2, pairs.bd === undefined ? -1 : decodeValue(pairs.bd), wireInt(pairs.ds, 0)] });
      break;
    case "toolbar":
      records.push({ id: 128, values: [(pairs.hd === "1" ? 1 : 0) | (pairs.tl === "1" ? 2 : 0), ...argb(pairs.tc), ...argb(pairs.bg), wireInt(pairs.sl, 0)] });
      break;
    case "toolbar-item":
      records.push({ id: 129, values: [string("k"), string("t"), string("ic"), wireInt(pairs.iv, 0), pairs.bd === undefined ? 0 : decodeValue(pairs.bd) === "" ? 1 : 2, pairs.bd === undefined ? -1 : decodeValue(pairs.bd), wireInt(pairs.ds, 0), wireInt(pairs.sp, 0)] });
      break;
  }
  return { kind, records };
}

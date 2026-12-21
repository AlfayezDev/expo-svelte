import { getContext, type Snippet } from "svelte";
import type { NavigationState } from "../hmr-state.ts";
import {
  BACK_BUTTON_WIDTH,
  SHEET_DEFAULT_DETENTS,
  SHEET_MAX_DETENTS,
  SLOT_CENTER,
  SLOT_LEFT,
  SLOT_RIGHT,
  SLOT_SEARCH,
  SLOT_TOOLBAR_CENTER,
  TAB_ICON_SIZE,
  TOOLBAR_METRICS,
  badgeText,
  colorToWire,
  encodeNavSpecToNativeId,
  navLayoutStyle,
  normalizeDetents,
  normalizeNavSpec,
  sheetStyle,
} from "../nav-spec.ts";
export {
  BACK_BUTTON_WIDTH,
  SHEET_DEFAULT_DETENTS,
  SHEET_MAX_DETENTS,
  SLOT_CENTER,
  SLOT_LEFT,
  SLOT_RIGHT,
  SLOT_SEARCH,
  SLOT_TOOLBAR_CENTER,
  TAB_ICON_SIZE,
  TOOLBAR_METRICS,
  badgeText,
  colorToWire,
  normalizeDetents,
  sheetStyle,
};

/**
 * The navigation tags on the Fabric host. They are plain `RCTView` nodes: the engine tells them apart by `nativeID`
 * and reads their configuration from it, because `RCTView` has no codegen props for them and Fabric keeps no raw
 * props it could rely on. The contract (API, grammar, records, events) is `native/svelte-core/SPEC.md`,
 * "Screen API contract (header, sheet, tabs)"; this module is its executable form: pure encoders, a reference decoder
 * (`decodeRecords`) that native decoders are tested against, and the layout constants JavaScript and native share.
 *
 * `nativeID` = `svelte:<kind>` followed by `;key=value` pairs. Values are `encodeURIComponent` output (so `;`, `=`, `,`
 * and `%` never appear raw); a list is its items encoded and joined by `,`. Keys are unique per kind, unknown keys are
 * ignored by decoders, and a key that is absent means its default. Kinds and keys:
 *
 * - `stack`
 * - `screen`: `a` activityState, `p` presentation, `g` gesture, `s` animation, `b` nativeBack (always present, in this order);
 *   `dt` detents and `di` initial detent index (sheet only), `gr` grabber (`0` off for a sheet, `1` on for a form sheet),
 *   `dm=0` not dismissible, `bd=1` no backdrop (sheet and formSheet);
 *   `ss` status bar style (`l`|`d`), `sx=1` status bar hidden, `nc` navigation bar color, `ns` navigation bar style (`l`|`d`)
 * - `header`: `t` title, `st` subtitle, `bt` backTitle, `l=1` large, `tl=1` translucent, `bk=1` back button, `hs=1` no shadow,
 *   `tc` tint, `bg` background, `sl` slot mask
 * - `header-left`, `header-center`, `header-right`
 * - `header-search`: `ph` placeholder, `v` value, `ec` event count
 * - `tabs`: `sel` selected index, `sc` select count, `tc` tint, `uc` inactive tint, `bg` background, `lb=1` no labels
 * - `tab`: `k` key, `t` title, `ic` icon uri, `is` selected icon uri, `iv=1` icon is a view, `bd` badge text (present and empty = dot), `ds=1` disabled
 * - `tab-icon`
 * - `toolbar`: `hd=1` hidden, `tl=1` translucent, `tc` tint, `bg` background, `sl` slot mask (bit 1 center)
 * - `toolbar-item`: `k` key, `t` title, `ic` icon uri, `iv=1` icon is a view, `bd` badge text (present and empty = dot), `ds=1` disabled, `sp=1` flexible space (a spacer carries no other key)
 * - `toolbar-center`
 *
 * Colors are `rrggbbaa` (8 hex digits). Events are ordinary handlers: the engine emits `top<Name>` on the node's emitter
 * and the host maps it to the `on<Name>` attribute.
 */
export const navigationTags: ReadonlySet<string> = new Set([
  "native-stack",
  "native-screen",
  "native-header",
  "native-header-left",
  "native-header-center",
  "native-header-right",
  "native-header-search",
  "native-tabs",
  "native-tab",
  "native-tab-icon",
  "native-toolbar",
  "native-toolbar-item",
  "native-toolbar-center",
]);

/** Context keys shared by the components: the nearest `Screen` (nested screens register into it) and its header geometry. */
export const SCREEN_CONTEXT = Symbol.for("expo-svelte.screen");
export const HEADER_CONTEXT = Symbol.for("expo-svelte.header");
export const TOOLBAR_CONTEXT = Symbol.for("expo-svelte.toolbar");
/** Set by a router (`Router.svelte`), by a `Screen` that makes a stack of its own and by `<Native name="native-stack">` (`Host.svelte`), for everything inside the `native-stack`; `Modal` and `Tabs` clear it. A `Screen` with no stack above it (and no screen around it) makes a one-entry stack of its own: on iOS only a stack draws a screen's header. */
export const IN_STACK_CONTEXT = Symbol.for("expo-svelte.in-stack");
/** Set by `Tabs` for everything inside a pane: the pane ends at the tab bar, which already covers the bottom inset. */
export const PANE_CONTEXT = Symbol.for("expo-svelte.pane");
/**
 * Set by a `Screen` for everything inside it: the background it is drawn with (its own, else the one it took). A screen of a stack inside it (a tab's, a nested stack's) that has
 * none of its own takes it, so a tab's screens look as the screen of the tab bar does, and only a screen inside no screen has the system's (`system-colors.ts`).
 */
export const BACKGROUND_CONTEXT = Symbol.for("expo-svelte.background");

/** The header geometry of the screen around the caller, in dp: `height` includes the status bar `inset`. Read it to pad content under a `large` or `translucent` header. */
export function useHeader(): { readonly height: number; readonly inset: number } {
  return getContext<{ readonly height: number; readonly inset: number } | undefined>(HEADER_CONTEXT) ?? { height: 0, inset: 0 };
}

/** The toolbar geometry of the screen around the caller, in dp: `height` includes the bottom `inset`. Read it to pad content under a `translucent` toolbar. */
export function useToolbar(): { readonly height: number; readonly inset: number } {
  return getContext<{ readonly height: number; readonly inset: number } | undefined>(TOOLBAR_CONTEXT) ?? { height: 0, inset: 0 };
}

/** Whether the caller sits in a tab pane: the pane ends at the tab bar, which already covers the bottom inset, so content there pads no bottom inset of its own. */
export function inTabPane(): boolean {
  return getContext<boolean | undefined>(PANE_CONTEXT) === true;
}

/** A source `resolveAssetSource` accepts: a `require`d asset or `{ uri }`. Drawn as a template image, tinted by the bar. */
export type TabIconSource = number | { uri: string };
export type TabItem = {
  key: string;
  title: string;
  /** An asset, or a snippet drawn as a template (alpha only) by the bar; it receives whether the tab is selected. */
  icon?: TabIconSource | Snippet<[selected: boolean]>;
  selectedIcon?: TabIconSource;
  /** Text or a number (above 99 it reads "99+"); `true` shows a dot. */
  badge?: string | number | boolean;
  disabled?: boolean;
  /** Label of the tab bar item (default: its title and badge); not the pane's. */
  accessibilityLabel?: string;
  testID?: string;
};
/** What a tab's `content` snippet receives. Hand it to the tab's router as `{ scope: tab.key, active: () => tab.selected }`. */
export type TabHandle = { readonly key: string; readonly selected: boolean };

/**
 * What `createRouter` takes to keep one stack per tab: the router answers `useRouter(scope)`, and handles back and links only while `active()`.
 * `restore` is for the root router: the state a process that died left (`parseNavigation(initialProps.navigation)`), adopted unless a stopped surface left a fresher one.
 */
export type RouterScopeOptions = { scope?: string; active?: () => boolean; restore?: NavigationState; keepAlive?: number };

// Layout constants shared by the encoders, the components and both native sides (dp on Android, pt on iOS).
export type NavigationPlatform = "android" | "ios";
/** Bar height without the status bar inset: Material app bar height, UIKit navigation bar height. */
export const HEADER_BAR: Record<NavigationPlatform, number> = { android: 56, ios: 44 };
/** Extra height of an expanded large title: a second 56 dp row on Android, the 52 pt large title area of UIKit. */
export const HEADER_LARGE_EXTRA: Record<NavigationPlatform, number> = { android: 56, ios: 52 };
/** Tab bar height without the bottom inset: icon 24 + label 12 sp + padding on Android, UITabBar on iOS. */
export const TAB_BAR: Record<NavigationPlatform, number> = { android: 64, ios: 49 };
/** Toolbar height without the bottom inset: Material bottom app bar, UIKit toolbar. */
export const TOOLBAR_BAR: Record<NavigationPlatform, number> = { android: 56, ios: 44 };
/**
 * Whether the native stack of a platform keeps a screen whose `activityState` JavaScript set to 0 on screen, takes it
 * away with its exit transition and then sends `topExited` (SPEC.md, "Screen exit"). Where it does, the router keeps a
 * popped entry mounted until that event, so the unmount of the page leaves the transition's frames; where it does not,
 * the router removes the entry at once and the stack animates the removal itself (how Android worked before `EngineStack.exitScreen`).
 */
export const EXIT_REPORTED: Record<NavigationPlatform, boolean> = { android: true, ios: true };
/** How long the router waits for `topExited` before it removes a popped entry anyway (and says so). The longest exit is a sheet's, about 0.5 s. */
export const EXIT_TIMEOUT_MS = 2500;

/** Total header height (status bar inset included) before the native side reports its own with `onMetrics`. */
export function headerHeight(platform: NavigationPlatform, inset: number, large: boolean): number {
  return inset + HEADER_BAR[platform] + (large ? HEADER_LARGE_EXTRA[platform] : 0);
}

/** Total toolbar height (bottom inset included) before the native side reports its own with `onMetrics`. */
export function toolbarHeight(platform: NavigationPlatform, inset: number): number {
  return TOOLBAR_BAR[platform] + inset;
}

export type Detent = number | "auto";
export type Presentation = "push" | "modal" | "transparentModal" | "sheet" | "formSheet";
export type BarStyle = "auto" | "light" | "dark";
export type HeaderOptions = {
  hidden?: boolean;
  /** Large title that collapses with the screen's first scroll view. */
  large?: boolean;
  /** The header overlays the content instead of reserving space. */
  translucent?: boolean;
  hideBack?: boolean;
  /** iOS back button label; the Android arrow's accessibility label. */
  backTitle?: string;
  tint?: string;
  background?: string;
  hideShadow?: boolean;
};
export type SearchOptions = {
  value?: string;
  placeholder?: string;
  onChangeText?: (text: string) => void;
  onSubmit?: (text: string) => void;
  onCancel?: () => void;
};
export type SheetOptions = {
  /** Heights as fractions of the space below the top inset, ascending; `"auto"` is the content height. Default `[0.5, 1]`. */
  detents?: readonly Detent[];
  /** The detent shown first, one of `detents`; default the first. */
  initialDetent?: Detent;
  grabber?: boolean;
  dismissible?: boolean;
  backdrop?: "dim" | "none";
};
/** One action of a screen's toolbar; `{ key, spacer: true }` is flexible space and takes nothing else. */
export type ToolbarItem = {
  key: string;
  title?: string;
  /** An asset, drawn as a template image and tinted by the bar; or a snippet, which receives `pressed` (always `false` for now: the contract has no pressed-state event). A snippet is drawn, not pressed: a `Pressable` inside it never fires, the item is the only press (`ToolbarOptions.onPress`). */
  icon?: TabIconSource | Snippet<[pressed: boolean]>;
  /** Text or a number (above 99 it reads "99+"); `true` shows a dot. */
  badge?: string | number | boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  spacer?: boolean;
};
export type ToolbarOptions = {
  items?: readonly ToolbarItem[];
  /** No toolbar node at all. */
  hidden?: boolean;
  /** The toolbar overlays the content instead of reserving space; pad content with `useToolbar().height`. */
  translucent?: boolean;
  tint?: string;
  background?: string;
  /** A press on an item, by its key. */
  onPress?: (key: string) => void;
};
export type StatusBarOptions = { style?: BarStyle; hidden?: boolean };
export type NavigationBarOptions = { color?: string; style?: BarStyle };
export type DetentChange = { index: number; fraction: number };
export type HeaderMetrics = { height: number; inset: number };
export type ScreenAnimation =
  | "default" | "none" | "fade" | "slide_from_right" | "slide_from_left" | "slide_from_bottom" | "fade_from_bottom" | "simple_push" | "flip" | "android_activity";

/** Everything a `Screen` takes besides its content. Nested screens of one stack entry merge into one of these. */
export type ScreenOptions = {
  title?: string;
  subtitle?: string;
  header?: HeaderOptions;
  headerLeft?: Snippet;
  headerRight?: Snippet;
  headerCenter?: Snippet;
  headerSearch?: Snippet;
  search?: SearchOptions;
  toolbar?: ToolbarOptions;
  /** Custom content in the toolbar between its items (a composer, a segmented control). */
  toolbarCenter?: Snippet;
  presentation?: Presentation;
  sheet?: SheetOptions;
  statusBar?: StatusBarOptions;
  navigationBar?: NavigationBarOptions;
  animation?: ScreenAnimation;
  gestureEnabled?: boolean;
  nativeBackButtonDismissalEnabled?: boolean;
  /** 0 detached/inactive, 1 transitioning, 2 active; only the top active screen takes touches. */
  activityState?: 0 | 1 | 2;
  /** Whether the stack has a screen below this one; the header then reserves and draws the back button. */
  canGoBack?: boolean;
  style?: unknown;
  onAppear?: () => void;
  onDisappear?: () => void;
  onDismiss?: () => void;
  /** The exit transition of a screen whose `activityState` JavaScript set to 0 ended (only on platforms in `EXIT_REPORTED`): the router removes it. */
  onExited?: () => void;
  onDetentChange?: (event: DetentChange) => void;
};

const definedEntries = (value: object) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
const objectOptions = ["header", "search", "sheet", "statusBar", "navigationBar", "toolbar"] as const;
const eventOptions = ["onAppear", "onDisappear", "onDismiss", "onExited", "onDetentChange"] as const;

/**
 * One option set laid over another, as nested `Screen`s do: a defined value of `over` wins, object options (`header`,
 * `sheet`, ...) merge key by key, and event handlers are chained (`base` first) so neither side loses its callbacks.
 */
export function mergeScreenOptions(base: Readonly<ScreenOptions>, over: Readonly<ScreenOptions>): ScreenOptions {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) if (value !== undefined) merged[key] = value;
  for (const key of objectOptions) if (base[key] && over[key]) merged[key] = { ...base[key], ...definedEntries(over[key]) };
  for (const key of eventOptions) {
    const first = base[key] as ((event?: never) => void) | undefined;
    const second = over[key] as ((event?: never) => void) | undefined;
    if (first && second) merged[key] = (event?: never) => { first(event); second(event); };
  }
  return merged as ScreenOptions;
}

// Grammar.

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
export const decodeList = (raw: string): string[] => raw === "" ? [] : raw.split(",").map(decodeValue);

const wireInt = (raw: string | undefined, fallback: number): number => {
  const value = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isNaN(value) ? fallback : value;
};
const argb = (raw: string | undefined): [number, number] => {
  if (!raw || !/^[0-9a-fA-F]{8}$/.test(raw)) return [0, 0];
  const rgba = Number.parseInt(raw, 16);
  return [1, (((rgba & 255) << 24) | (rgba >>> 8)) >>> 0];
};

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

/** Attributes the encoder consumed leave the props; the rest (handlers, `ref`, accessibility, `testID`) pass through. */
function withId(attributes: Record<string, unknown>, consumed: readonly string[] | undefined, nativeID: string, style: Record<string, unknown>): Record<string, unknown> {
  if (!consumed) return { ...attributes, nativeID, style: [style, attributes.style] };
  const rest: Record<string, unknown> = {};
  for (const key in attributes) if (!consumed.includes(key)) rest[key] = attributes[key];
  return { ...rest, nativeID, style: [style, attributes.style] };
}

/** `activityState` 0 detached/inactive, 1 transitioning, 2 active; the other props default as in react-native-screens. */
export function navigationProps(name: string, attributes: Record<string, unknown>): Record<string, unknown> {
  const spec = normalizeNavSpec(name, attributes);
  const nativeID = spec ? encodeNavSpecToNativeId(spec) : "svelte:stack";
  const style = navLayoutStyle(name, attributes);
  const encoded = withId(attributes, CONSUMED_KEYS[name], nativeID, style);
  // The item is the only press (`toolbar.onPress(key)`, from the native control): `box-only` ends a JavaScript touch at the item
  // node, which has no press handler, so a Pressable inside a snippet never fires, on either platform.
  if (name === "native-toolbar-item" && attributes.spacer !== true) {
    return { ...encoded, pointerEvents: "box-only" };
  }
  return encoded;
}

// Reference decoder: what the engine's C++ (Android) and the iOS components must read out of a `nativeID`.

export type NavRecord = { id: number; values: (number | string)[] };
/** Engine view kinds of the navigation tags (10 and 11 predate the screen API). */
export const NAV_KINDS: Record<string, number> = { stack: 10, screen: 11, header: 12, "header-left": 13, "header-center": 13, "header-right": 13, "header-search": 13, tabs: 14, tab: 15, "tab-icon": 16, toolbar: 17, "toolbar-item": 18, "toolbar-center": 13 };
/** Slot codes of record 126: the toolbar's center content is slot 4 of the header slots' kind. */
const SLOTS: Record<string, number> = { "header-left": 0, "header-center": 1, "header-right": 2, "header-search": 3, "toolbar-center": 4 };
const PRESENTATION_CODE: Record<string, number> = { push: 0, modal: 1, transparentModal: 2, sheet: 3, formSheet: 4 };
const ANIMATION_CODE: Record<string, number> = {
  default: 0, none: 1, fade: 2, slide_from_right: 3, slide_from_bottom: 4, slide_from_left: 5, fade_from_bottom: 6, android_activity: 7, flip: 8, simple_push: 9,
};
const barCode = (raw: string | undefined) => raw === "l" ? 1 : raw === "d" ? 2 : 0;

/**
 * The prop records a `nativeID` stands for, in the order the batch carries them, as the SPEC tables define them.
 * Strings are the decoded text or -1 when absent, colors are `hasColor` then unsigned `0xAARRGGBB`, flags and enums
 * are their codes, detents are fractions with -1 for `"auto"`. Null for a string that is not a navigation `nativeID`.
 */
export function decodeRecords(nativeID: string): { kind: number; records: NavRecord[] } | null {
  const parsed = parseNativeID(nativeID);
  const kind = parsed ? NAV_KINDS[parsed.kind] : undefined;
  if (!parsed || kind === undefined) return null;
  const { pairs } = parsed;
  const string = (key: string): string | number => pairs[key] === undefined ? -1 : decodeValue(pairs[key]);
  const records: NavRecord[] = [];
  switch (parsed.kind) {
    case "screen": {
      records.push({ id: 110, values: [wireInt(pairs.a, 2), PRESENTATION_CODE[pairs.p] ?? 0, wireInt(pairs.g, 1), ANIMATION_CODE[pairs.s] ?? 0, wireInt(pairs.b, 1)] });
      if (pairs.p === "sheet" || pairs.p === "formSheet") {
        const form = pairs.p === "formSheet";
        const parsedDetents = form ? [1] : pairs.dt === undefined ? [...SHEET_DEFAULT_DETENTS] : decodeList(pairs.dt).map((item) => item === "auto" ? "auto" : Number(item));
        const detents = parsedDetents.length > 0 ? parsedDetents : [...SHEET_DEFAULT_DETENTS];
        const fractions = detents.slice(0, SHEET_MAX_DETENTS).map((item) => item === "auto" ? -1 : item);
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

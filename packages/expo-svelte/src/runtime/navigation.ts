import { getContext, type Snippet } from "svelte";
import { NAV_TAG_NAMES } from "../direct/host-types.ts";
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
  normalizeDetents,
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
 * Shared navigation context keys, screen option types/merging, and layout metrics used by
 * `Screen`, `Header`, `Tabs`, and `Toolbar` on Direct Engine (`src/direct/nav-binary.ts`).
 */
export const navigationTags: ReadonlySet<string> = NAV_TAG_NAMES;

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

/** The header geometry of the screen around the caller, in dp: `height` includes the status bar `inset`. Read it to pad content under a `large` or `translucent` header. The screen's first vertical `ScrollView` needs none: it starts below the header by itself. */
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

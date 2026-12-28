/** Shared types, wire enum tables, and pure style/text/grid helpers for `DirectHost`. */

import type { NativeNode } from "../renderer.ts";
import type { HtmlDir } from "../runtime/bidi.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import { resolveFontForText } from "../runtime/font-stack.ts";
import type { EncodedTextFragment } from "./command-wire.ts";
import type { DirectRect } from "./host-context.ts";
import type { StyleObject } from "./style-atoms.ts";
import { Kind, type KindValue } from "./wire-constants.ts";

export interface DirectHostHandle {
  readonly tag: number;
  readonly _nativeTag: number;
  readonly __nativeTag: number;
  readonly node: NativeNode;
  measure(cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
  measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void;
  measureLayout(
    relativeTo: unknown,
    onSuccess: (x: number, y: number, w: number, h: number) => void,
    onFail?: () => void,
  ): void;
  getBoundingClientRect(): DirectRect;
  unstable_getBoundingClientRect(): DirectRect;
  dispatchCommand(name: string, args?: readonly unknown[]): void;
  position(): number[];
  scrollTo(options?: { x?: number; y?: number; animated?: boolean } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
  scrollToEnd(options?: { animated?: boolean }): void;
  focus(): void;
  blur(): void;
  isFocused(): boolean;
  setSelection(start: number, end: number): void;
  setNativeProps(props: Record<string, unknown>): void;
  /** Runs `fn(tag)` immediately if committed on C++ Core, or right after the next surface commit. */
  onTagReady(fn: (tag: number) => void): () => void;
}

export type DirectResizeListener = (rect: DirectRect) => void;

export interface DirectSurfaceConfig {
  widthDp: number;
  heightDp: number;
  density: number;
  fontScale: number;
  rtl: boolean;
}

/** What a fragment can have besides its font and colour. A background and an opacity are only ever a nested text's: any other text's are its view's. */
export type TextExtras = Pick<
  EncodedTextFragment,
  "backgroundColor" | "opacity" | "shadowColor" | "shadowDxDp" | "shadowDyDp" | "shadowRadiusDp" | "fontVariant"
>;

export interface TextInheritedStyle {
  color: number;
  hasExplicitColor: boolean;
  fontSizeDp: number;
  fontWeight: number;
  italic: boolean;
  fontFamily: string | undefined;
  letterSpacingDp: number;
  lineHeightDp: number;
  lineHeightFactor: number | undefined;
  letterSpacingEm: number | undefined;
  allowFontScaling: boolean;
  maxFontSizeMultiplier: number;
  textAlign: number;
  textTransform: number;
  textFlags: number;
  extras: TextExtras | undefined;
  dir: HtmlDir | undefined;
}

export interface NodeRecord {
  readonly node: NativeNode;
  readonly surfaceId: number;
  readonly kind: KindValue;
  readonly slot: number;
  readonly gen: number;
  readonly tag: number;
  committedOnCore: boolean;
  propsDirty: boolean;
  childrenDirty: boolean;
  textDirty: boolean;
  subtreeDirty: boolean;
  usesDefaultInk: boolean;
  hasLayoutHandler: boolean;
  atomId: number | null;
  prevStyle: StyleObject | null;
  prevViewFlags: number;
  prevA11yState: number;
  prevA11yMode: number;
  prevClearMask: number;
  prevCurrentColor: number;
  usesCurrentColorStyle: boolean;
  prevChildTags: number[];
  prevChildRecords: NodeRecord[];
  lastBaseInherited: TextInheritedStyle | null;
  lastDerivedInherited: TextInheritedStyle | null;
  clampLines: number | undefined;
  clampMode: string | undefined;
  // Pragmatic CSS Grid container state (`grid-cols-2..24`).
  gridCtx: GridContext | null;
  gridWidth: number;
  // Implicit text runs owned by this container when bare text children appear inside a view.
  implicitRunTags: Array<{ slot: number; gen: number; tag: number; committed: boolean }>;
  // Virtual fragment target tags owned by nested `<native-text>` spans inside a `Kind.Text` paragraph or implicit run.
  inlineSpanTags: number[] | null;
  inlineSpanNodes: NativeNode[] | null;
  // Implicit single `Kind.View` content container owned by `Kind.Scroll` (`ScrollView` can host only 1 direct child on Android).
  scrollContent: {
    slot: number;
    gen: number;
    tag: number;
    committed: boolean;
    prevStyle: StyleObject | null;
    prevChildTags: number[];
  } | null;
  // Foreign view metadata (only set when `kind === Kind.Foreign`).
  foreignViewName: string | null;
  foreignMounted: boolean;
  // Input echo & focus tracking (`nativeInputEcho`, `isFocused`).
  inputEventCount: number;
  inputLastText: string | undefined;
  prevInputAttrs: Readonly<Record<string, unknown>> | null;
  focused: boolean;
  // Last ref prop observed (`fn` or `{ current }`) so unchanged object refs do not churn on re-render.
  activeRefRaw: unknown;
  activeRef: ((handle: DirectHostHandle | null) => void) | null;
  handle: DirectHostHandle | null;
  // Last observed layout rects for `ResizeObserver` and `onLayout`.
  lastRect: DirectRect | null;
  lastLayoutRect: DirectRect | null;
  // Last merged attrs & HTML flex flag for zero-alloc lazy `NativeNode.hostState` inspection.
  lastAttrs: Readonly<Record<string, unknown>> | null;
  isHtmlFlex: boolean | undefined;
}

export interface SurfaceRecord {
  readonly surfaceId: number;
  readonly rootNode: NativeNode;
  config: DirectSurfaceConfig;
  dirty: boolean;
  configDirty: boolean;
  createdOnCore: boolean;
  firstCommitSent: boolean;
  nodes: Set<NodeRecord>;
}

export const NAV_TAG_NAMES = new Set([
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

export const TRANSPARENT_TAGS = new Set(["native-slot", "native-anchor", "portal-anchor"]);

export const KIND_BY_TAG: Readonly<Record<string, KindValue>> = {
  "native-view": Kind.View,
  "native-pressable": Kind.View,
  "native-safe-area": Kind.View,
  "native-keyboard": Kind.View,
  "native-text": Kind.Text,
  "native-scroll": Kind.Scroll,
  "native-input": Kind.Input,
  "native-switch": Kind.Switch,
  "native-spinner": Kind.Progress,
  "native-activity-indicator": Kind.Progress,
  "native-progress": Kind.Progress,
  "native-image": Kind.Image,
  "native-modal": Kind.Modal,
  "native-stack": Kind.Stack,
  "native-screen": Kind.Screen,
  "native-header": Kind.Header,
  "native-header-left": Kind.HeaderSlot,
  "native-header-center": Kind.HeaderSlot,
  "native-header-right": Kind.HeaderSlot,
  "native-header-search": Kind.HeaderSlot,
  "native-toolbar-center": Kind.HeaderSlot,
  "native-tabs": Kind.Tabs,
  "native-tab": Kind.Tab,
  "native-tab-icon": Kind.TabIcon,
  "native-toolbar": Kind.Toolbar,
  "native-toolbar-item": Kind.ToolbarItem,
  "native-foreign": Kind.Foreign,
  "native-expo-view": Kind.Foreign,
  "native-list": Kind.List,
  "native-swipe-row": Kind.SwipeRow,
  "native-blur": Kind.Blur,
  "native-plugin": Kind.DirectPlugin,
  "native-canvas": Kind.Canvas,
};

export const EMPTY_ATTRS: Readonly<Record<string, unknown>> = Object.freeze({});
export const EMPTY_STYLE: StyleObject = Object.freeze({});
export const FRAGMENT_ROOT_STYLE: StyleObject = Object.freeze({ flex: 1, width: "100%", height: "100%" });
export const SCROLL_DEFAULT_VERT_STYLE: StyleObject = Object.freeze({ flexGrow: 1, flexShrink: 1 });
export const SCROLL_DEFAULT_HORIZ_STYLE: StyleObject = Object.freeze({ flexGrow: 1, flexShrink: 1, flexDirection: "row" });
export const PROGRESS_DEFAULT_SM_STYLE: StyleObject = Object.freeze({ width: 20, height: 20 });
export const PROGRESS_DEFAULT_LG_STYLE: StyleObject = Object.freeze({ width: 36, height: 36 });
export const EMPTY_CLAMP: { clampLines?: number; clampMode?: string } = Object.freeze({});

// Wire enum codes matching `TextLayouts.kt`, `CoreProps.cpp`, and `EngineImage.kt`.
export const TEXT_ALIGN_CODE: Readonly<Record<string, number>> = { auto: 0, left: 0, center: 1, right: 2, justify: 3 };
export const INPUT_TEXT_ALIGN_CODE: Readonly<Record<string, number>> = { auto: 0, center: 1, right: 2, justify: 3, left: 4 };
export const ELLIPSIZE_CODE: Readonly<Record<string, number>> = { tail: 0, head: 1, middle: 2, clip: 3 };
export const RESIZE_MODE_CODE: Readonly<Record<string, number>> = {
  cover: 0, contain: 1, stretch: 2, fill: 2, center: 3, "scale-down": 3, none: 3, repeat: 4,
};
export const IMAGE_CACHE_POLICY_CODE: Readonly<Record<string, number>> = {
  "memory-disk": 0, memory: 1, disk: 2, none: 3,
};
export const TEXT_TRANSFORM_CODE: Readonly<Record<string, number>> = { none: 0, uppercase: 1, lowercase: 2, capitalize: 3 };
export const KEYBOARD_TYPE_CODE: Readonly<Record<string, number>> = {
  default: 0,
  numeric: 1,
  "number-pad": 2,
  "decimal-pad": 3,
  "email-address": 4,
  "phone-pad": 5,
  "visible-password": 6,
  url: 7,
};
export const AUTO_CAPITALIZE_CODE: Readonly<Record<string, number>> = { none: 0, characters: 1, words: 2, sentences: 3 };
export const RETURN_KEY_CODE: Readonly<Record<string, number>> = { done: 0, go: 1, next: 2, none: 3, previous: 4, search: 5, send: 6 };
export const SUBMIT_BEHAVIOR_CODE: Readonly<Record<string, number>> = { submit: 1, blurAndSubmit: 2, newline: 3 };
export const IMPORTANT_FOR_AUTOFILL_CODE: Readonly<Record<string, number>> = {
  auto: 0,
  no: 1,
  noExcludeDescendants: 2,
  yes: 3,
  yesExcludeDescendants: 4,
};
export const TEXT_ALIGN_VERTICAL_CODE: Readonly<Record<string, number>> = { auto: 0, top: 1, center: 2, bottom: 3 };
export const WRITING_DIR_CODE: Readonly<Record<string, number>> = { auto: 0, ltr: 1, rtl: 2 };
export const SNAP_ALIGN_CODE: Readonly<Record<string, number>> = { start: 1, center: 2, end: 3 };
export const KEYBOARD_DISMISS_CODE: Readonly<Record<string, number>> = { none: 0, "on-drag": 1, interactive: 2 };
export const OVERSCROLL_CODE: Readonly<Record<string, number>> = { auto: 0, always: 1, never: 2 };
export const LIVE_REGION_CODE: Readonly<Record<string, number>> = { none: 0, polite: 1, assertive: 2 };
export const IMPORTANT_A11Y_CODE: Readonly<Record<string, number>> = { auto: 0, yes: 1, no: 2, "no-hide-descendants": 3 };
export const ARIA_ROLES_MAP: Readonly<Record<string, number>> = Object.fromEntries(
  [
    "alert", "alertdialog", "application", "article", "banner", "button", "cell", "checkbox", "columnheader", "combobox", "complementary",
    "contentinfo", "definition", "dialog", "directory", "document", "feed", "figure", "form", "grid", "group", "heading", "img", "link",
    "list", "listitem", "log", "main", "marquee", "math", "menu", "menubar", "menuitem", "meter", "navigation", "none", "note", "option",
    "presentation", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "searchbox", "separator",
    "slider", "spinbutton", "status", "summary", "switch", "tab", "table", "tablist", "tabpanel", "term", "timer", "toolbar", "tooltip",
    "tree", "treegrid", "treeitem",
  ].map((name, idx) => [name, idx]),
);

export function parseFontWeight(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw | 0;
  if (typeof raw === "string") {
    if (raw === "bold") return 700;
    if (raw === "normal") return 400;
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) return n;
  }
  // 0 = unset (matches CoreProps.cpp and Props.kt `frag.styled`).
  return 0;
}

/** The bit of a fragment's `flags` that says it has a background; 1 is an underline, 2 a line through. */
export const TEXT_HAS_BACKGROUND = 4;

const FONT_VARIANTS: readonly string[] = [
  "small-caps", "oldstyle-nums", "lining-nums", "tabular-nums", "proportional-nums",
  ...["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen",
    "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"].map((n) => `stylistic-${n}`),
];

/** React Native's `FontVariant` bits (the first name is bit 1) of a list of names, or of a string of them. */
function parseFontVariant(raw: unknown): number {
  const names: unknown[] = typeof raw === "string" ? raw.split(" ") : Array.isArray(raw) ? raw : [];
  let bits = 0;
  for (const name of names) {
    const index = FONT_VARIANTS.indexOf(name as string);
    if (index >= 0) bits |= 2 << index;
  }
  return bits;
}

/** The colour of a text shadow without one, on Android and iOS. */
const TEXT_SHADOW_COLOR = 0x55000000;

/** The text shadow and the font variant of a style over the ones it inherits; `base` when it has neither. */
export function deriveTextExtras(base: TextExtras | undefined, style: StyleObject): TextExtras | undefined {
  const { fontVariant, textShadowColor: color, textShadowOffset, textShadowRadius: radius } = style;
  const hasShadow = color !== undefined || textShadowOffset !== undefined || radius !== undefined;
  if (fontVariant === undefined && !hasShadow) return base;
  const offset = textShadowOffset as { width?: unknown; height?: unknown } | null | undefined;
  const dp = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  return {
    ...base,
    ...(fontVariant !== undefined ? { fontVariant: parseFontVariant(fontVariant) } : {}),
    ...(hasShadow
      ? {
          shadowColor: typeof color === "string" || typeof color === "number" ? parseColorArgb(color) : (base?.shadowColor ?? TEXT_SHADOW_COLOR),
          shadowDxDp: offset === undefined ? base?.shadowDxDp : dp(offset?.width),
          shadowDyDp: offset === undefined ? base?.shadowDyDp : dp(offset?.height),
          shadowRadiusDp: radius === undefined ? base?.shadowRadiusDp : dp(radius),
        }
      : {}),
  };
}

/** Resolves CSS multi-font fallback stack (`"Inter, ReadexPro, sans-serif"`) for a fragment's text script. */
export function resolveFontFamilyForText(fontFamily: string | undefined, text: string): string | undefined {
  if (!fontFamily) return undefined;
  const trimmed = fontFamily.trim();
  if (trimmed.length === 0) return undefined;
  return resolveFontForText(trimmed, text);
}

export function isTransparentNode(node: NativeNode): boolean {
  return node.kind === "comment" || node.kind === "fragment" || (node.kind === "element" && TRANSPARENT_TAGS.has(node.name));
}

export function resolveKindForElement(node: NativeNode): KindValue {
  if (Object.hasOwn(KIND_BY_TAG, node.name)) return KIND_BY_TAG[node.name]!;
  if (typeof node.getProp("foreignViewName") === "string" || typeof node.getProp("viewName") === "string") {
    return Kind.Foreign;
  }
  return Kind.View;
}

export function collectPlainText(node: NativeNode): string {
  let out = "";
  for (let ch = node.firstChild; ch; ch = ch.nextSibling) {
    if (ch.kind === "text") out += ch.textValue;
    else if (ch.kind === "element" || isTransparentNode(ch)) out += collectPlainText(ch);
  }
  return out;
}

export interface GridContext {
  readonly cols: number;
  readonly colGap: number;
  readonly innerWidth: number;
}

export function resolveHorizontalPadding(style: StyleObject): number {
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const all = num(style.padding) ?? 0;
  const horiz = num(style.paddingHorizontal) ?? all;
  const left = num(style.paddingLeft) ?? num(style.paddingStart) ?? horiz;
  const right = num(style.paddingRight) ?? num(style.paddingEnd) ?? horiz;
  return left + right;
}

export function gridItemStyleFor(grid: GridContext, childStyle: StyleObject): StyleObject {
  const rawSpan = childStyle.gridColSpan;
  const span =
    rawSpan === -1
      ? grid.cols
      : typeof rawSpan === "number" && rawSpan >= 1
        ? Math.min(grid.cols, Math.floor(rawSpan))
        : 1;
  if (span >= grid.cols) return { width: "100%" };
  if (grid.colGap <= 0) {
    const pct = Math.round((span / grid.cols) * 1_000_000) / 10_000;
    return { width: `${pct}%` };
  }
  if (grid.innerWidth > 0) {
    const track = (grid.innerWidth - (grid.cols - 1) * grid.colGap) / grid.cols;
    const width = Math.max(0, Math.floor((track * span + (span - 1) * grid.colGap) * 100) / 100);
    return { width };
  }
  const exactPct = Math.round((span / grid.cols) * 1_000_000) / 10_000;
  const basisPct = Math.max(1, Math.round(((span / grid.cols) * 100 - 4) * 100) / 100);
  return { flexGrow: span, flexShrink: 1, flexBasis: `${basisPct}%`, maxWidth: `${exactPct}%` };
}

export function sameTextInherited(a: TextInheritedStyle | null, b: TextInheritedStyle): boolean {
  if (a === null) return false;
  if (a === b) return true;
  return (
    a.color === b.color &&
    a.hasExplicitColor === b.hasExplicitColor &&
    a.fontSizeDp === b.fontSizeDp &&
    a.fontWeight === b.fontWeight &&
    a.italic === b.italic &&
    a.fontFamily === b.fontFamily &&
    a.letterSpacingDp === b.letterSpacingDp &&
    a.lineHeightDp === b.lineHeightDp &&
    a.lineHeightFactor === b.lineHeightFactor &&
    a.letterSpacingEm === b.letterSpacingEm &&
    a.allowFontScaling === b.allowFontScaling &&
    a.maxFontSizeMultiplier === b.maxFontSizeMultiplier &&
    a.textAlign === b.textAlign &&
    a.textTransform === b.textTransform &&
    a.textFlags === b.textFlags &&
    a.dir === b.dir &&
    sameTextExtras(a.extras, b.extras)
  );
}

function sameTextExtras(a: TextExtras | undefined, b: TextExtras | undefined): boolean {
  return (
    a === b ||
    (a?.backgroundColor === b?.backgroundColor &&
      a?.opacity === b?.opacity &&
      a?.shadowColor === b?.shadowColor &&
      a?.shadowDxDp === b?.shadowDxDp &&
      a?.shadowDyDp === b?.shadowDyDp &&
      a?.shadowRadiusDp === b?.shadowRadiusDp &&
      a?.fontVariant === b?.fontVariant)
  );
}

export function sameIntArray(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function sameShallowExceptKey(
  a: Readonly<Record<string, unknown>> | null,
  b: Readonly<Record<string, unknown>>,
  skipKey: string,
): boolean {
  if (a === null) return false;
  let countA = 0;
  for (const k in a) {
    if (k === skipKey || !Object.hasOwn(a, k)) continue;
    countA++;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  let countB = 0;
  for (const k in b) {
    if (k === skipKey || !Object.hasOwn(b, k)) continue;
    countB++;
  }
  return countA === countB;
}

export function sameStyleShallow(a: StyleObject | null, b: StyleObject): boolean {
  return sameShallowExceptKey(a, b, "");
}

const HEADING_FONT_SCALE: Readonly<Record<string, number>> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67 };

export function argbToCssHex(argb: number): string {
  const u = argb >>> 0;
  const a = (u >>> 24) & 0xff;
  const r = (u >>> 16) & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = u & 0xff;
  if (a === 0xff) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  if (u === 0) return "transparent";
  return `rgba(${r}, ${g}, ${b}, ${Number((a / 255).toFixed(4))})`;
}

export function kindToHostViewName(kind: KindValue): string {
  switch (kind) {
    case Kind.Text: return "RCTText";
    case Kind.Scroll: return "RCTScrollView";
    case Kind.Input: return "AndroidTextInput";
    case Kind.Switch: return "AndroidSwitch";
    case Kind.Progress: return "AndroidProgressBar";
    case Kind.Image: return "RCTImageView";
    case Kind.Modal: return "ModalHostView";
    case Kind.List: return "SvelteList";
    case Kind.SwipeRow: return "SvelteSwipeRow";
    case Kind.Blur: return "SvelteBlur";
    case Kind.Foreign: return "SvelteForeign";
    default: return "RCTView";
  }
}

/** Default native styles for HTML elements lowered with `nativeBase="..."`. */
export function resolveNativeBaseStyle(token: string, density: number): StyleObject | null {
  switch (token) {
    case "hairline": {
      const d = density > 0 ? density : 1;
      const rounded = Math.round(0.4 * d) / d;
      return { height: Math.max(rounded, 1 / d), backgroundColor: "#c7c7cc", marginVertical: 8 };
    }
    case "b":
    case "strong":
      return { fontWeight: "700" };
    case "em":
    case "i":
    case "cite":
    case "dfn":
    case "var":
      return { fontStyle: "italic" };
    case "u":
    case "ins":
      return { textDecorationLine: "underline" };
    case "s":
    case "del":
      return { textDecorationLine: "line-through" };
    case "code":
    case "kbd":
    case "samp":
    case "pre":
      return { fontFamily: "monospace" };
    case "small":
      return { fontScale: 0.8 };
    case "sub":
    case "sup":
      return { fontScale: 0.75 };
    case "mark":
      return { backgroundColor: "#ffff00", color: "#000000" };
    default:
      return Object.hasOwn(HEADING_FONT_SCALE, token)
        ? { fontWeight: "700", fontScale: HEADING_FONT_SCALE[token]! }
        : null;
  }
}

/** Converts CSS-string `node.dom.inline` writes (Svelte transitions / `animate:` / `element.inert`) to RN style values. */
export function parseDomInlineStyle(inline: Readonly<Record<string, string>>): StyleObject | null {
  let out: Record<string, unknown> | null = null;
  for (const key in inline) {
    if (!Object.hasOwn(inline, key)) continue;
    const raw = inline[key];
    if (typeof raw !== "string" || raw.length === 0) continue;
    if (key === "width" || key === "height") {
      const trimmed = raw.trim();
      if (trimmed.endsWith("%")) {
        out ??= {};
        out[key] = trimmed;
      } else {
        const n = Number.parseFloat(trimmed);
        if (Number.isFinite(n)) {
          out ??= {};
          out[key] = n;
        }
      }
    } else if (key === "overflow" || key === "position" || key === "pointerEvents") {
      out ??= {};
      out[key] = raw;
    }
  }
  return out;
}

export const HANDLE_PROTOTYPE = Object.create(Object.prototype) as object;

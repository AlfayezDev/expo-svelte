/**
 * In-memory Direct Svelte Engine test host (`tests/support/direct-host.ts`).
 *
 * Implements `GlobalDirectEngineJsi` (`globalThis.__svelteDirectEngine`) + mock native
 * `SvelteEngine` / `SvelteDirect` Expo module (`globalThis.__svelteDirectTestEngine`),
 * decoding `CommandBatchSlice` + `DirectStyleAtomPool` + `NavBinaryWire` into inspectable
 * `FakeNode` trees per surface with synchronous `EventRing` dispatch (`emit`).
 *
 * Every test using this harness exercises the real production `DirectHost`, `createDirectRuntime`,
 * `CommandWriter`, `DirectStyleAtomPool`, `NavSpec` binary encoder, and `EventRing` drain path
 * with zero React Native Fabric binding.
 */
import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import {
  CmdOp,
  CoreStatus,
  Kind,
  StylePropId,
  ValueUnit,
  isDirectTag,
  type CoreStatusValue,
  type KindValue,
} from "../../src/direct/wire-constants.ts";
import type { DirectRect } from "../../src/direct/host-context.ts";
import type { DirectDrainedEvent, GlobalDirectEngineJsi } from "../../src/direct/jsi-transport.ts";
import { type NavSpec, type OptColor } from "../../src/nav-spec.ts";
import { encodeNavSpecToNativeId } from "./nav-native-id.ts";
import { snapshotGlobals } from "./globals.ts";

function resetRuntimeHost(): void {
  (globalThis as { __expoSvelteResetDirectHost?: () => void }).__expoSvelteResetDirectHost?.();
}

export type FakeNode = {
  tag: number;
  kind: KindValue;
  name: string;
  props: Record<string, unknown>;
  style: Record<string, unknown>;
  children: FakeNode[];
  sealed: boolean;
  target: number;
  fragments?: DecodedTextFragment[];
};

export type DecodedTextFragment = {
  text: string;
  fontSizeDp: number;
  color: number;
  fontWeight: number;
  italic: boolean;
  fontFamily: string;
  letterSpacingDp: number;
  lineHeightDp: number;
  allowFontScaling: boolean;
  maxFontSizeMultiplier: number;
  flags: number;
  transform: number;
  targetTag: number;
  isLink: boolean;
  backgroundColor?: number;
  opacity?: number;
  shadowColor?: number;
  shadowDxDp?: number;
  shadowDyDp?: number;
  shadowRadiusDp?: number;
  fontVariant?: number;
};

export type CommitRecord = {
  root: number;
  tags: number[];
};

export type Installed = { restore(): void };

export type DirectTestHostOptions = {
  calls?: string[];
  globals?: Record<string, unknown>;
  scope?: "test" | "file";
};

export type DirectTestHost = {
  readonly jsi: GlobalDirectEngineJsi;
  readonly engineModule: Record<string, unknown>;
  /** Compat shim for tests that intercept `dispatchCommand` or `measure` on `host.fake`. */
  readonly fake: {
    dispatchCommand: (node: FakeNode, command: string, args: unknown[]) => void;
    measure: (node: FakeNode, callback: (...args: number[]) => void) => void;
    completeRoot: (root: number, set: { children: FakeNode[] }) => void;
    onSubmitBatch?: (cmds: Int32Array, strings: readonly string[]) => void;
  };
  readonly calls: string[];
  readonly commits: CommitRecord[];
  roots: Record<number, FakeNode[]>;
  /** Custom rect override per tag for layout / measure / ResizeObserver tests. */
  rects: Map<number, DirectRect>;
  /** Pushes a native event onto the EventRing and fires `directWake` listeners synchronously. */
  emit(target: unknown, type: string, event?: Record<string, unknown>): void;
  /** Flattened committed nodes of `rootTag`, parents before children. */
  nodes(rootTag: number): FakeNode[];
  /** Clears recorded trees, commits, calls, and queued events. */
  reset(): void;
  /** Installs `__svelteDirectEngine`, `__svelteDirectTestEngine`, and `globals` with snapshot restore. */
  install(globals?: Record<string, unknown>): Installed;
};

const _fbuf = new ArrayBuffer(4);
const _i32 = new Int32Array(_fbuf);
const _f32 = new Float32Array(_fbuf);
function bitsToFloat(bits: number): number {
  _i32[0] = bits | 0;
  return _f32[0]!;
}

function argbToCss(argb: number): string {
  const u = argb >>> 0;
  const a = (u >>> 24) & 0xff;
  const r = (u >>> 16) & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = u & 0xff;
  const hex2 = (n: number) => n.toString(16).padStart(2, "0");
  if (a === 0xff) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  if (u === 0) return "transparent";
  return `rgba(${r}, ${g}, ${b}, ${Number((a / 255).toFixed(4))})`;
}

const FLEX_DIR_NAME = ["column", "column-reverse", "row", "row-reverse"] as const;
const JUSTIFY_NAME = ["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"] as const;
const ALIGN_NAME = ["auto", "flex-start", "center", "flex-end", "stretch", "baseline", "space-between", "space-around", "space-evenly"] as const;
const WRAP_NAME = ["nowrap", "wrap", "wrap-reverse"] as const;
const POS_TYPE_NAME = ["static", "relative", "absolute"] as const;
const DISPLAY_NAME = ["flex", "none", "contents"] as const;
const OVERFLOW_NAME = ["visible", "hidden", "scroll"] as const;
const DIR_NAME = ["inherit", "ltr", "rtl"] as const;
const PE_NAME = ["auto", "none", "box-none", "box-only"] as const;
const BORDER_STYLE_NAME = ["solid", "dashed", "dotted"] as const;
const TEXT_ALIGN_NAME = ["auto", "center", "right", "justify", "left"] as const;
const ELLIPSIZE_NAME = ["tail", "head", "middle", "clip"] as const;
const RESIZE_MODE_NAME = ["cover", "contain", "stretch", "center", "repeat"] as const;
const KEYBOARD_TYPE_NAME = ["default", "numeric", "number-pad", "decimal-pad", "email-address", "phone-pad", "visible-password", "url"] as const;
const AUTO_CAPITALIZE_NAME = ["none", "characters", "words", "sentences"] as const;
const RETURN_KEY_NAME = ["done", "go", "next", "none", "previous", "search", "send"] as const;
const PRESENTATION_NAME = ["push", "modal", "transparentModal", "sheet", "formSheet"] as const;
const ANIMATION_NAME = [
  "default",
  "none",
  "fade",
  "slide_from_right",
  "slide_from_left",
  "slide_from_bottom",
  "fade_from_bottom",
  "simple_push",
  "flip",
  "android_activity",
] as const;
const SLOT_NAME = ["header-left", "header-center", "header-right", "header-search", "toolbar-center"] as const;

const MARGIN_EDGE_KEY = ["marginLeft", "marginTop", "marginRight", "marginBottom", "marginStart", "marginEnd", "marginHorizontal", "marginVertical", "margin"] as const;
const PADDING_EDGE_KEY = ["paddingLeft", "paddingTop", "paddingRight", "paddingBottom", "paddingStart", "paddingEnd", "paddingHorizontal", "paddingVertical", "padding"] as const;
const POSITION_EDGE_KEY = ["left", "top", "right", "bottom", "start", "end", "insetHorizontal", "insetVertical", "inset"] as const;
const BORDER_WIDTH_KEY = ["borderLeftWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderStartWidth", "borderEndWidth", "borderWidth", "borderWidth", "borderWidth"] as const;
const BORDER_RADIUS_KEY = ["borderRadius", "borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius", "borderTopStartRadius", "borderTopEndRadius", "borderBottomStartRadius", "borderBottomEndRadius"] as const;
const BORDER_COLOR_KEY = ["borderColor", "borderLeftColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderStartColor", "borderEndColor"] as const;
const GAP_KEY = ["columnGap", "rowGap", "gap"] as const;

function kindToViewName(kind: KindValue): string {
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

function decodeLengthValue(unit: number, val: number): number | string | undefined {
  if (unit === ValueUnit.Point) return val;
  if (unit === ValueUnit.Percent) return `${val}%`;
  if (unit === ValueUnit.Auto) return "auto";
  return undefined;
}

function normalizeEventName(type: string): string {
  if (type.startsWith("top") && type.length > 3) {
    return type.charAt(3).toLowerCase() + type.slice(4);
  }
  return type;
}

export const flatten = (nodes: FakeNode[]): FakeNode[] =>
  nodes.flatMap((node) => [node, ...flatten(node.children)]);

export const flat = (style: unknown): Record<string, unknown> =>
  Array.isArray(style)
    ? Object.assign({}, ...style.filter(Boolean).map(flat))
    : ((style as Record<string, unknown>) ?? {});

export const textOf = (node: FakeNode): string =>
  node.children
    .map((child) => (child.name === "RCTRawText" ? String(child.props.text ?? "") : textOf(child)))
    .join("");

export const settle = async (loaded: { tick: () => Promise<void> }): Promise<void> => {
  await loaded.tick();
  await Promise.resolve();
  await Promise.resolve();
};

interface InternalNode {
  tag: number;
  surfaceId: number;
  kind: KindValue;
  props: Record<string, unknown>;
  style: Record<string, unknown>;
  childTags: number[];
  fragments: DecodedTextFragment[] | null;
  paragraph: Record<string, unknown> | null;
}

interface AtomPoolState {
  ops: Int32Array;
  offsets: Uint32Array;
  lengths: Uint32Array;
  strings: readonly string[];
}

const outstanding: Installed[] = [];
let before = new Set<Installed>();

export function beginDirectTest(): void { before = new Set(outstanding); }
export function endDirectTest(): void {
  for (const installed of outstanding.filter((candidate) => !before.has(candidate)).reverse()) installed.restore();
}
export function restoreDirectStrays(): void {
  for (const installed of [...outstanding].reverse()) installed.restore();
}

export function createDirectTestHost(options: DirectTestHostOptions = {}): DirectTestHost {
  const calls = options.calls ?? [];
  const commits: CommitRecord[] = [];
  const rects = new Map<number, DirectRect>();
  const nodesByTag = new Map<number, InternalNode>();
  const surfaceRoots = new Map<number, number>();
  const eventQueue: DirectDrainedEvent[] = [];
  const wakeListeners = new Set<() => void>();
  const extraListeners = new Map<string, Set<(payload: unknown) => void>>();
  let atomPool: AtomPoolState | null = null;
  let current: Installed | undefined;

  function readStr(idx: number, strings: readonly string[]): string {
    return idx >= 0 && idx < strings.length ? strings[idx]! : "";
  }

  function applyPropOp(
    node: InternalNode,
    propId: number,
    ops: Int32Array,
    cursorRef: { i: number },
    end: number,
    strings: readonly string[],
    isUnset: boolean,
  ): CoreStatusValue {
    const readInt = (): number => ops[cursorRef.i++]!;
    const readF = (): number => bitsToFloat(ops[cursorRef.i++]!);
    const st = node.style;
    const pr = node.props;

    if (isUnset) {
      switch (propId) {
        case StylePropId.Width: delete st.width; return CoreStatus.Ok;
        case StylePropId.Height: delete st.height; return CoreStatus.Ok;
        case StylePropId.MinWidth: delete st.minWidth; return CoreStatus.Ok;
        case StylePropId.MinHeight: delete st.minHeight; return CoreStatus.Ok;
        case StylePropId.MaxWidth: delete st.maxWidth; return CoreStatus.Ok;
        case StylePropId.MaxHeight: delete st.maxHeight; return CoreStatus.Ok;
        case StylePropId.FlexBasis: delete st.flexBasis; return CoreStatus.Ok;
        case StylePropId.Flex: delete st.flex; return CoreStatus.Ok;
        case StylePropId.FlexGrow: delete st.flexGrow; return CoreStatus.Ok;
        case StylePropId.FlexShrink: delete st.flexShrink; return CoreStatus.Ok;
        case StylePropId.AspectRatio: delete st.aspectRatio; return CoreStatus.Ok;
        case StylePropId.Display: delete st.display; return CoreStatus.Ok;
        case StylePropId.FlexDirection: delete st.flexDirection; return CoreStatus.Ok;
        case StylePropId.JustifyContent: delete st.justifyContent; return CoreStatus.Ok;
        case StylePropId.AlignItems: delete st.alignItems; return CoreStatus.Ok;
        case StylePropId.AlignSelf: delete st.alignSelf; return CoreStatus.Ok;
        case StylePropId.AlignContent: delete st.alignContent; return CoreStatus.Ok;
        case StylePropId.FlexWrap: delete st.flexWrap; return CoreStatus.Ok;
        case StylePropId.PositionType: delete st.position; return CoreStatus.Ok;
        case StylePropId.Overflow: delete st.overflow; return CoreStatus.Ok;
        case StylePropId.Direction: delete st.direction; return CoreStatus.Ok;
        case StylePropId.Margin: { const e = readInt(); delete st[MARGIN_EDGE_KEY[e] ?? "margin"]; return CoreStatus.Ok; }
        case StylePropId.Padding: { const e = readInt(); delete st[PADDING_EDGE_KEY[e] ?? "padding"]; return CoreStatus.Ok; }
        case StylePropId.Position: { const e = readInt(); delete st[POSITION_EDGE_KEY[e] ?? "inset"]; return CoreStatus.Ok; }
        case StylePropId.BorderWidth: { const e = readInt(); delete st[BORDER_WIDTH_KEY[e] ?? "borderWidth"]; return CoreStatus.Ok; }
        case StylePropId.Gap: { const g = readInt(); delete st[GAP_KEY[g] ?? "gap"]; return CoreStatus.Ok; }
        case StylePropId.BackgroundColor: delete st.backgroundColor; return CoreStatus.Ok;
        case StylePropId.Opacity: delete st.opacity; return CoreStatus.Ok;
        case StylePropId.BorderRadiusEdge:
        case StylePropId.BorderRadiusPercent: { const e = readInt(); delete st[BORDER_RADIUS_KEY[e] ?? "borderRadius"]; return CoreStatus.Ok; }
        case StylePropId.BorderColorEdge: { const e = readInt(); delete st[BORDER_COLOR_KEY[e] ?? "borderColor"]; return CoreStatus.Ok; }
        case StylePropId.BorderStyle: delete st.borderStyle; return CoreStatus.Ok;
        case StylePropId.Transform: delete st.transform; return CoreStatus.Ok;
        case StylePropId.TransformOrigin: delete st.transformOrigin; return CoreStatus.Ok;
        case StylePropId.BoxShadow: delete st.boxShadow; return CoreStatus.Ok;
        case StylePropId.Filter: delete st.filter; return CoreStatus.Ok;
        case StylePropId.LinearGradient: delete st.backgroundImage; return CoreStatus.Ok;
        case StylePropId.Elevation: delete st.zIndex; delete st.elevation; return CoreStatus.Ok;
        case StylePropId.PointerEvents: delete pr.pointerEvents; return CoreStatus.Ok;
        case StylePropId.TestId: delete pr.testID; return CoreStatus.Ok;
        case StylePropId.AccessibilityLabel: delete pr.accessibilityLabel; return CoreStatus.Ok;
        case StylePropId.Accessible: delete pr.accessible; return CoreStatus.Ok;
        case StylePropId.AccessibilityRole: delete pr.accessibilityRole; return CoreStatus.Ok;
        case StylePropId.A11yHint: delete pr.accessibilityHint; return CoreStatus.Ok;
        case StylePropId.A11yValue: delete pr.accessibilityValue; return CoreStatus.Ok;
        case StylePropId.A11yActions: delete pr.accessibilityActions; return CoreStatus.Ok;
        case StylePropId.ListItem: delete pr.listItem; return CoreStatus.Ok;
        case StylePropId.SwipeRole: delete pr.swipeRole; return CoreStatus.Ok;
        case StylePropId.BlurConfig: delete pr.intensity; delete pr.tint; return CoreStatus.Ok;
        case StylePropId.PluginProps: delete pr.pluginProps; return CoreStatus.Ok;
        case StylePropId.CanvasCommands: delete pr.canvasCommands; return CoreStatus.Ok;
        case StylePropId.ScrollSnapOffsets: delete pr.snapToOffsets; return CoreStatus.Ok;
        default: return CoreStatus.Ok;
      }
    }

    if (cursorRef.i >= end) return CoreStatus.TruncatedCommand;
    switch (propId) {
      case StylePropId.Width: st.width = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.Height: st.height = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.MinWidth: st.minWidth = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.MinHeight: st.minHeight = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.MaxWidth: st.maxWidth = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.MaxHeight: st.maxHeight = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.FlexBasis: st.flexBasis = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok;
      case StylePropId.FlexDirection: st.flexDirection = FLEX_DIR_NAME[readInt()] ?? "column"; return CoreStatus.Ok;
      case StylePropId.JustifyContent: st.justifyContent = JUSTIFY_NAME[readInt()] ?? "flex-start"; return CoreStatus.Ok;
      case StylePropId.AlignItems: st.alignItems = ALIGN_NAME[readInt()] ?? "stretch"; return CoreStatus.Ok;
      case StylePropId.AlignSelf: st.alignSelf = ALIGN_NAME[readInt()] ?? "auto"; return CoreStatus.Ok;
      case StylePropId.AlignContent: st.alignContent = ALIGN_NAME[readInt()] ?? "flex-start"; return CoreStatus.Ok;
      case StylePropId.FlexWrap: st.flexWrap = WRAP_NAME[readInt()] ?? "nowrap"; return CoreStatus.Ok;
      case StylePropId.PositionType: st.position = POS_TYPE_NAME[readInt()] ?? "relative"; return CoreStatus.Ok;
      case StylePropId.Display: st.display = DISPLAY_NAME[readInt()] ?? "flex"; return CoreStatus.Ok;
      case StylePropId.Overflow: st.overflow = OVERFLOW_NAME[readInt()] ?? "visible"; return CoreStatus.Ok;
      case StylePropId.Direction: st.direction = DIR_NAME[readInt()] ?? "inherit"; return CoreStatus.Ok;
      case StylePropId.Flex: st.flex = readF(); return CoreStatus.Ok;
      case StylePropId.FlexGrow: st.flexGrow = readF(); return CoreStatus.Ok;
      case StylePropId.FlexShrink: st.flexShrink = readF(); return CoreStatus.Ok;
      case StylePropId.AspectRatio: st.aspectRatio = readF(); return CoreStatus.Ok;
      case StylePropId.Margin: { const e = readInt(); st[MARGIN_EDGE_KEY[e] ?? "margin"] = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok; }
      case StylePropId.Padding: { const e = readInt(); st[PADDING_EDGE_KEY[e] ?? "padding"] = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok; }
      case StylePropId.Position: { const e = readInt(); st[POSITION_EDGE_KEY[e] ?? "inset"] = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok; }
      case StylePropId.BorderWidth: { const e = readInt(); st[BORDER_WIDTH_KEY[e] ?? "borderWidth"] = readF(); return CoreStatus.Ok; }
      case StylePropId.Gap: { const g = readInt(); st[GAP_KEY[g] ?? "gap"] = decodeLengthValue(readInt(), readF()); return CoreStatus.Ok; }

      case StylePropId.BackgroundColor: {
        const argb = readInt();
        st.backgroundColor = argbToCss(argb);
        return CoreStatus.Ok;
      }
      case StylePropId.Opacity: st.opacity = readF(); return CoreStatus.Ok;
      case StylePropId.BorderRadiusEdge: { const e = readInt(); st[BORDER_RADIUS_KEY[e] ?? "borderRadius"] = readF(); return CoreStatus.Ok; }
      case StylePropId.BorderRadiusPercent: { const e = readInt(); st[BORDER_RADIUS_KEY[e] ?? "borderRadius"] = `${readF()}%`; return CoreStatus.Ok; }
      case StylePropId.BorderColorEdge: { const e = readInt(); st[BORDER_COLOR_KEY[e] ?? "borderColor"] = argbToCss(readInt()); return CoreStatus.Ok; }
      case StylePropId.BorderStyle: st.borderStyle = BORDER_STYLE_NAME[readInt()] ?? "solid"; return CoreStatus.Ok;
      case StylePropId.Transform: {
        const tx = readF(); const ty = readF(); const sx = readF(); const sy = readF(); const rot = readF();
        const t: Record<string, unknown>[] = [];
        if (tx !== 0) t.push({ translateX: tx });
        if (ty !== 0) t.push({ translateY: ty });
        if (sx !== 1) t.push({ scaleX: sx });
        if (sy !== 1) t.push({ scaleY: sy });
        if (rot !== 0) t.push({ rotate: `${rot}deg` });
        st.transform = t;
        return CoreStatus.Ok;
      }
      case StylePropId.TransformOrigin: {
        const xu = readInt(); const x = readF(); const yu = readInt(); const y = readF();
        st.transformOrigin = [xu === ValueUnit.Percent ? `${x}%` : x, yu === ValueUnit.Percent ? `${y}%` : y];
        return CoreStatus.Ok;
      }
      case StylePropId.PointerEvents: pr.pointerEvents = PE_NAME[readInt()] ?? "auto"; return CoreStatus.Ok;
      case StylePropId.Elevation: { st.zIndex = readF(); st.elevation = readF(); return CoreStatus.Ok; }
      case StylePropId.TestId: pr.testID = readStr(readInt(), strings); return CoreStatus.Ok;
      case StylePropId.AccessibilityLabel: pr.accessibilityLabel = readStr(readInt(), strings); return CoreStatus.Ok;
      case StylePropId.Accessible: pr.accessible = readInt() !== 0; return CoreStatus.Ok;
      case StylePropId.AccessibilityRole: pr.accessibilityRole = readStr(readInt(), strings); return CoreStatus.Ok;
      case StylePropId.HitSlop: {
        pr.hitSlop = { left: readF(), top: readF(), right: readF(), bottom: readF() };
        return CoreStatus.Ok;
      }
      case StylePropId.ViewFlags: {
        const flags = readInt();
        pr._viewFlags = flags;
        if ((flags & 1) !== 0) pr.needsOffscreenAlphaCompositing = true;
        if ((flags & 2) !== 0) pr.renderToHardwareTextureAndroid = true;
        if ((flags & 4) !== 0) pr.onClick = true;
        else delete pr.onClick;
        return CoreStatus.Ok;
      }
      case StylePropId.A11yState: {
        const bits = readInt();
        const checkedCode = (bits >> 3) & 3;
        const expandedCode = (bits >> 5) & 3;
        const a11yState: Record<string, unknown> = {
          disabled: (bits & 1) !== 0,
          selected: (bits & 2) !== 0,
          busy: (bits & 4) !== 0,
        };
        if (checkedCode === 1) a11yState.checked = false;
        else if (checkedCode === 2) a11yState.checked = true;
        else if (checkedCode === 3) a11yState.checked = "mixed";
        if (expandedCode === 1) a11yState.expanded = false;
        else if (expandedCode === 2) a11yState.expanded = true;
        pr.accessibilityState = a11yState;
        return CoreStatus.Ok;
      }
      case StylePropId.A11yHint: pr.accessibilityHint = readStr(readInt(), strings); return CoreStatus.Ok;
      case StylePropId.A11yValue: {
        const mask = readInt();
        const val: Record<string, unknown> = {};
        if ((mask & 1) !== 0) val.min = readInt();
        if ((mask & 2) !== 0) val.max = readInt();
        if ((mask & 4) !== 0) val.now = readInt();
        if ((mask & 8) !== 0) val.text = readStr(readInt(), strings);
        pr.accessibilityValue = val;
        return CoreStatus.Ok;
      }
      case StylePropId.A11yActions: {
        const n = readInt();
        const acts: { name: string; label?: string }[] = [];
        for (let i = 0; i < n; i++) {
          const name = readStr(readInt(), strings);
          const lIdx = readInt();
          acts.push(lIdx >= 0 ? { name, label: readStr(lIdx, strings) } : { name });
        }
        pr.accessibilityActions = acts;
        return CoreStatus.Ok;
      }
      case StylePropId.A11yMode: {
        const mode = readInt();
        const live = ["none", "polite", "assertive"][mode & 3];
        const imp = ["auto", "yes", "no", "no-hide-descendants"][(mode >> 2) & 3];
        if (live) pr.accessibilityLiveRegion = live;
        if (imp) {
          pr.importantForAccessibility = imp;
          pr.accessibilityElementsHidden = imp === "no-hide-descendants";
        }
        if (((mode >> 4) & 1) !== 0) pr.accessibilityViewIsModal = true;
        else delete pr.accessibilityViewIsModal;
        return CoreStatus.Ok;
      }
      case StylePropId.A11yRole: { pr._a11yRoleOrdinal = readInt(); return CoreStatus.Ok; }
      case StylePropId.BoxShadow: {
        const n = readInt();
        const shadows: Record<string, unknown>[] = [];
        for (let i = 0; i < n; i++) {
          shadows.push({
            offsetX: readF(), offsetY: readF(), blurRadius: readF(), spreadDistance: readF(),
            color: argbToCss(readInt()), inset: readInt() !== 0,
          });
        }
        st.boxShadow = shadows;
        return CoreStatus.Ok;
      }
      case StylePropId.Filter: {
        const n = readInt();
        const filters: Record<string, unknown>[] = [];
        for (let i = 0; i < n; i++) {
          filters.push({ op: readInt(), a: readF(), b: readF(), c: readF(), color: readInt() });
        }
        st.filter = filters;
        return CoreStatus.Ok;
      }
      case StylePropId.LinearGradient: {
        const n = readInt();
        if (n < 2) { delete st.backgroundImage; return CoreStatus.Ok; }
        const x0 = readF(); const y0 = readF(); const x1 = readF(); const y1 = readF();
        const stops: { color: string; position: number }[] = [];
        for (let i = 0; i < n; i++) stops.push({ color: argbToCss(readInt()), position: readF() });
        st.backgroundImage = [{ type: "linear-gradient", x0, y0, x1, y1, stops }];
        return CoreStatus.Ok;
      }
      case StylePropId.ScrollHorizontal: pr.horizontal = readInt() !== 0; return CoreStatus.Ok;
      case StylePropId.ScrollIndicator: pr.showsVerticalScrollIndicator = readInt() !== 0; return CoreStatus.Ok;
      case StylePropId.ScrollEnabled: pr.scrollEnabled = readInt() !== 0; return CoreStatus.Ok;
      case StylePropId.ScrollThrottle: pr.scrollEventThrottle = readF(); return CoreStatus.Ok;
      case StylePropId.ScrollContentOffset: pr.contentOffset = { x: readF(), y: readF() }; return CoreStatus.Ok;
      case StylePropId.ScrollSnap: {
        pr.pagingEnabled = readInt() !== 0;
        pr.snapToInterval = readF();
        pr.snapToAlignment = readInt();
        pr.disableIntervalMomentum = readInt() !== 0;
        pr.snapToStart = readInt() !== 0;
        pr.snapToEnd = readInt() !== 0;
        return CoreStatus.Ok;
      }
      case StylePropId.ScrollSnapOffsets: {
        const n = readInt();
        const offs: number[] = [];
        for (let i = 0; i < n; i++) offs.push(readF());
        pr.snapToOffsets = offs;
        return CoreStatus.Ok;
      }
      case StylePropId.ScrollDeceleration: pr.decelerationRate = readF(); return CoreStatus.Ok;
      case StylePropId.ScrollKeyboardDismiss: pr.keyboardDismissMode = ["none", "on-drag", "interactive"][readInt()] ?? "none"; return CoreStatus.Ok;
      case StylePropId.ScrollOverScroll: pr.overScrollMode = ["auto", "always", "never"][readInt()] ?? "auto"; return CoreStatus.Ok;
      case StylePropId.InputTextProp: {
        pr.text = readStr(readInt(), strings);
        pr.mostRecentEventCount = readInt();
        return CoreStatus.Ok;
      }
      case StylePropId.InputTextStyle: {
        st.fontSize = readF();
        const hasColor = readInt() !== 0;
        const colorArgb = readInt();
        if (hasColor) st.color = argbToCss(colorArgb);
        st.fontWeight = String(readInt());
        if (readInt() !== 0) st.fontStyle = "italic";
        const fam = readStr(readInt(), strings);
        if (fam) st.fontFamily = fam;
        st.letterSpacing = readF();
        const lh = readF();
        if (lh > 0) st.lineHeight = lh;
        st.textAlign = TEXT_ALIGN_NAME[readInt()] ?? "auto";
        pr.allowFontScaling = readInt() !== 0;
        pr.maxFontSizeMultiplier = readF();
        return CoreStatus.Ok;
      }
      case StylePropId.InputPlaceholder: {
        const phIdx = readInt();
        if (phIdx >= 0) pr.placeholder = readStr(phIdx, strings);
        else delete pr.placeholder;
        const hasC = readInt() !== 0;
        const c = readInt();
        if (hasC) pr.placeholderTextColor = argbToCss(c);
        else delete pr.placeholderTextColor;
        return CoreStatus.Ok;
      }
      case StylePropId.InputBehavior: {
        pr.secureTextEntry = readInt() !== 0;
        pr.multiline = readInt() !== 0;
        pr.editable = readInt() !== 0;
        const maxLen = readInt();
        if (maxLen > 0) pr.maxLength = maxLen;
        pr.includeFontPadding = readInt() !== 0;
        return CoreStatus.Ok;
      }
      case StylePropId.InputKeyboard: {
        const kb = readInt();
        const cap = readInt();
        pr.keyboardTypeCode = kb;
        pr.keyboardType = KEYBOARD_TYPE_NAME[kb] ?? "default";
        pr.autoCapitalizeCode = cap;
        pr.autoCapitalize = AUTO_CAPITALIZE_NAME[cap] ?? "sentences";
        pr.autoCorrectCode = readInt();
        return CoreStatus.Ok;
      }
      case StylePropId.InputReturnKey: {
        const rk = readInt();
        pr.returnKeyTypeCode = rk;
        pr.returnKeyType = RETURN_KEY_NAME[rk] ?? "done";
        pr.submitBehaviorCode = readInt();
        return CoreStatus.Ok;
      }
      case StylePropId.InputColors: {
        const hs = readInt() !== 0; const sc = readInt();
        const hc = readInt() !== 0; const cc = readInt();
        if (hs) pr.selectionColor = argbToCss(sc);
        if (hc) pr.cursorColor = argbToCss(cc);
        return CoreStatus.Ok;
      }
      case StylePropId.InputFocusFlags: {
        pr.autoFocus = readInt() !== 0;
        pr.selectTextOnFocus = readInt() !== 0;
        pr.caretHidden = readInt() !== 0;
        return CoreStatus.Ok;
      }
      case StylePropId.InputSelection: {
        pr.selectionCode = readInt();
        pr.selection = { start: readInt(), end: readInt() };
        return CoreStatus.Ok;
      }
      case StylePropId.InputAutofill: {
        const ac = readStr(readInt(), strings);
        if (ac) pr.autoComplete = ac;
        else delete pr.autoComplete;
        pr.importantForAutofill = readInt();
        const soft = readInt();
        if (soft === 1) pr.showSoftInputOnFocus = true;
        else if (soft === 2) pr.showSoftInputOnFocus = false;
        else delete pr.showSoftInputOnFocus;
        return CoreStatus.Ok;
      }
      case StylePropId.InputEvents: {
        pr.onContentSizeChange = readInt() !== 0 ? true : null;
        pr.onScroll = readInt() !== 0 ? true : null;
        return CoreStatus.Ok;
      }
      case StylePropId.InputAlignment: { pr.textAlignVertical = readInt(); pr.writingDirection = readInt(); return CoreStatus.Ok; }
      case StylePropId.SwitchValue: pr.value = readInt() !== 0; pr.on = pr.value; return CoreStatus.Ok;
      case StylePropId.SwitchEnabled: pr.enabled = readInt() !== 0; pr.disabled = !pr.enabled; return CoreStatus.Ok;
      case StylePropId.SwitchThumb: { const h = readInt() !== 0; const c = readInt(); if (h) pr.thumbTintColor = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.SwitchTrackFalse: { const h = readInt() !== 0; const c = readInt(); if (h) pr.trackTintForFalse = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.SwitchTrackTrue: { const h = readInt() !== 0; const c = readInt(); if (h) pr.trackTintForTrue = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.SwitchTrackTint: { const h = readInt() !== 0; const c = readInt(); if (h) pr.trackColor = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.SpinnerStyle: pr.styleAttr = readInt(); return CoreStatus.Ok;
      case StylePropId.SpinnerAnimating: pr.animating = readInt() !== 0; return CoreStatus.Ok;
      case StylePropId.SpinnerColor: { const h = readInt() !== 0; const c = readInt(); if (h) pr.color = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.SpinnerProgress: { pr.indeterminate = readInt() !== 0; pr.progress = readF(); return CoreStatus.Ok; }
      case StylePropId.ImageSource: {
        const uri = readStr(readInt(), strings);
        const width = readF(); const height = readF(); const scale = readF();
        pr.src = [{ uri, width, height, scale }];
        pr.source = { uri, width, height, scale };
        return CoreStatus.Ok;
      }
      case StylePropId.ImageResizeMode: pr.resizeMode = RESIZE_MODE_NAME[readInt()] ?? "cover"; return CoreStatus.Ok;
      case StylePropId.ImageTint: { const h = readInt() !== 0; const c = readInt(); if (h) pr.tintColor = argbToCss(c); return CoreStatus.Ok; }
      case StylePropId.ImageHeaders: {
        const n = readInt();
        const headers: Record<string, string> = {};
        for (let i = 0; i < n; i++) headers[readStr(readInt(), strings)] = readStr(readInt(), strings);
        pr.headers = headers;
        return CoreStatus.Ok;
      }
      case StylePropId.ImageOptions: {
        pr.cacheKey = readStr(readInt(), strings);
        pr.recyclingKey = readStr(readInt(), strings);
        pr.cachePolicy = readInt();
        pr.decodeFormat = readInt();
        pr.transitionMs = readInt();
        return CoreStatus.Ok;
      }
      case StylePropId.ListConfig: {
        pr.listConfig = {
          totalCount: readInt(), estimatedItemDp: readF(), flags: readInt(),
          padStartDp: readF(), padEndDp: readF(), overscan: readInt(), initialIndex: readInt(),
        };
        return CoreStatus.Ok;
      }
      case StylePropId.ListItem: {
        pr.listItem = { role: readInt(), index: readInt(), key: readStr(readInt(), strings) };
        return CoreStatus.Ok;
      }
      case StylePropId.SwipeConfig: {
        pr.swipeConfig = {
          mode: readInt() === 1 ? "pull" : "tray",
          enabled: readInt() !== 0,
          leftWidth: readF(), rightWidth: readF(), armThreshold: readF(), hysteresis: readF(),
          pullDirection: readInt(), linearEnd: readF(), maxPull: readF(), pullArm: readF(),
          pullDisarm: readF(), reduceMotion: readInt() !== 0, resetKey: readStr(readInt(), strings),
        };
        return CoreStatus.Ok;
      }
      case StylePropId.SwipeRole: pr.swipeRole = readInt(); return CoreStatus.Ok;
      case StylePropId.BlurConfig: { pr.intensity = readF(); pr.tint = readStr(readInt(), strings); return CoreStatus.Ok; }
      case StylePropId.PluginProps: {
        const pluginType = readStr(readInt(), strings);
        const ic = readInt();
        const ints: number[] = [];
        for (let k = 0; k < ic; k++) ints.push(readInt());
        const fc = readInt();
        const floats: number[] = [];
        for (let k = 0; k < fc; k++) floats.push(readF());
        const sc = readInt();
        const strs: string[] = [];
        for (let k = 0; k < sc; k++) strs.push(readStr(readInt(), strings));
        pr.pluginProps = { pluginType, ints, floats, strings: strs };
        return CoreStatus.Ok;
      }
      case StylePropId.CanvasCommands: {
        const ic = readInt();
        const ops: number[] = [];
        for (let k = 0; k < ic; k++) ops.push(readInt());
        const fc = readInt();
        const floats: number[] = [];
        for (let k = 0; k < fc; k++) floats.push(readF());
        pr.canvasCommands = { ops, floats };
        return CoreStatus.Ok;
      }
      case StylePropId.ModalProps: {
        pr.animationType = ["none", "slide", "fade"][readInt()] ?? "none";
        pr.transparent = readInt() !== 0;
        pr.statusBarTranslucent = readInt() !== 0;
        pr.navigationBarTranslucent = readInt() !== 0;
        pr.hardwareAccelerated = readInt() !== 0;
        pr.visible = readInt() !== 0;
        return CoreStatus.Ok;
      }
      default:
        return CoreStatus.InvalidOpcode;
    }
  }

  function decodeNavRecord(
    navKind: number,
    cmds: Int32Array,
    cursorRef: { i: number },
    strings: readonly string[],
  ): NavSpec | null {
    const readInt = (): number => cmds[cursorRef.i++]!;
    const readF = (): number => bitsToFloat(cmds[cursorRef.i++]!);
    const readOptStr = (): string | undefined => {
      const idx = readInt();
      return idx >= 0 && idx < strings.length ? strings[idx]! : undefined;
    };
    const readOptColor = (): OptColor => {
      const set = readInt() !== 0;
      const argb = readInt();
      return { set, argb };
    };
    switch (navKind) {
      case Kind.Screen: {
        const activityState = readInt();
        const presentationCode = readInt();
        const gestureEnabled = (readInt() ? 1 : 0) as 0 | 1;
        const animationCode = readInt();
        const nativeBack = (readInt() ? 1 : 0) as 0 | 1;
        const detentCount = readInt();
        const detentFractions: number[] = [];
        const detents: (number | "auto")[] = [];
        for (let d = 0; d < detentCount; d++) {
          const raw = readF();
          const v = raw < 0 ? raw : Math.round(raw * 10_000) / 10_000;
          detentFractions.push(v);
          detents.push(v < 0 ? "auto" : v);
        }
        const initialDetent = readInt();
        const grabber = (readInt() ? 1 : 0) as 0 | 1;
        const dismissible = (readInt() ? 1 : 0) as 0 | 1;
        const noBackdrop = (readInt() ? 1 : 0) as 0 | 1;
        const hasSystemBars = readInt() !== 0;
        let statusBarStyle: 0 | 1 | 2 = 0;
        let statusBarHidden: 0 | 1 = 0;
        let navBarColor: OptColor = { set: false, argb: 0 };
        let navBarStyle: 0 | 1 | 2 = 0;
        if (hasSystemBars) {
          statusBarStyle = readInt() as 0 | 1 | 2;
          statusBarHidden = (readInt() ? 1 : 0) as 0 | 1;
          navBarColor = readOptColor();
          navBarStyle = readInt() as 0 | 1 | 2;
        }
        return {
          kind: Kind.Screen,
          activityState,
          presentation: PRESENTATION_NAME[presentationCode] ?? "push",
          presentationCode,
          gestureEnabled,
          animation: ANIMATION_NAME[animationCode] ?? "default",
          animationCode,
          nativeBack,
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
      case Kind.Header: {
        const flags = readInt();
        const title = readOptStr();
        const subtitle = readOptStr();
        const backTitle = readOptStr();
        const tintColor = readOptColor();
        const bgColor = readOptColor();
        const slotMask = readInt();
        return { kind: Kind.Header, flags, title, subtitle, backTitle, tintColor, bgColor, slotMask };
      }
      case Kind.HeaderSlot: {
        const slotCode = readInt() as 0 | 1 | 2 | 3 | 4;
        const isSearch = readInt() !== 0;
        const placeholder = readOptStr();
        const value = readOptStr();
        const eventCount = readInt();
        return {
          kind: Kind.HeaderSlot,
          slotName: SLOT_NAME[slotCode] ?? "header-left",
          slotCode,
          isSearch,
          placeholder,
          value,
          eventCount,
        };
      }
      case Kind.Tabs: {
        const selectedIndex = readInt();
        const selectCount = readInt();
        const tintColor = readOptColor();
        const inactiveTintColor = readOptColor();
        const bgColor = readOptColor();
        const hideLabels = (readInt() ? 1 : 0) as 0 | 1;
        return { kind: Kind.Tabs, selectedIndex, selectCount, tintColor, inactiveTintColor, bgColor, hideLabels };
      }
      case Kind.Tab: {
        const key = readOptStr();
        const title = readOptStr();
        const icon = readOptStr();
        const selectedIcon = readOptStr();
        const iconIsView = (readInt() ? 1 : 0) as 0 | 1;
        const hasBadge = readInt() !== 0;
        const badgeRaw = readOptStr();
        const disabled = (readInt() ? 1 : 0) as 0 | 1;
        return {
          kind: Kind.Tab,
          key,
          title,
          icon,
          selectedIcon,
          iconIsView,
          badge: hasBadge ? (badgeRaw ?? "") : undefined,
          disabled,
        };
      }
      case Kind.Toolbar: {
        const flags = readInt();
        const tintColor = readOptColor();
        const bgColor = readOptColor();
        const slotMask = readInt();
        return { kind: Kind.Toolbar, flags, tintColor, bgColor, slotMask };
      }
      case Kind.ToolbarItem: {
        const key = readOptStr();
        const title = readOptStr();
        const icon = readOptStr();
        const iconIsView = (readInt() ? 1 : 0) as 0 | 1;
        const hasBadge = readInt() !== 0;
        const badgeRaw = readOptStr();
        const disabled = (readInt() ? 1 : 0) as 0 | 1;
        const spacer = (readInt() ? 1 : 0) as 0 | 1;
        return {
          kind: Kind.ToolbarItem,
          key,
          title,
          icon,
          iconIsView,
          badge: hasBadge ? (badgeRaw ?? "") : undefined,
          disabled,
          spacer,
        };
      }
      default:
        return null;
    }
  }

  function materialize(tag: number): FakeNode | null {
    const rec = nodesByTag.get(tag);
    if (!rec) return null;
    const styleCopy = { ...rec.style };
    const propsCopy: Record<string, unknown> = { ...rec.props };
    if (Object.keys(styleCopy).length > 0) {
      propsCopy.style = styleCopy;
    }
    if (rec.paragraph) {
      Object.assign(propsCopy, rec.paragraph);
    }
    const children: FakeNode[] = [];
    for (let i = 0; i < rec.childTags.length; i++) {
      const ch = materialize(rec.childTags[i]!);
      if (ch) children.push(ch);
    }
    if (rec.kind === Kind.Text && rec.fragments) {
      for (let i = 0; i < rec.fragments.length; i++) {
        const f = rec.fragments[i]!;
        const dec =
          (f.flags & 3) === 3 ? "underline line-through" :
          (f.flags & 1) !== 0 ? "underline" :
          (f.flags & 2) !== 0 ? "line-through" :
          undefined;
        const fontSize = Math.round(f.fontSizeDp * 10_000) / 10_000;
        const fragStyle: Record<string, unknown> = {
          fontSize,
          color: argbToCss(f.color),
          fontWeight: String(f.fontWeight),
          ...(f.italic ? { fontStyle: "italic" } : {}),
          ...(f.fontFamily ? { fontFamily: f.fontFamily } : {}),
          ...(f.letterSpacingDp ? { letterSpacing: f.letterSpacingDp } : {}),
          ...(f.lineHeightDp > 0 ? { lineHeight: Math.round(f.lineHeightDp * 10_000) / 10_000 } : {}),
          ...(dec ? { textDecorationLine: dec } : {}),
          ...(f.backgroundColor ? { backgroundColor: argbToCss(f.backgroundColor) } : {}),
        };
        if (i === 0 && !propsCopy.style) propsCopy.style = fragStyle;
        const raw: FakeNode = {
          tag: f.targetTag || rec.tag,
          kind: Kind.Text,
          name: "RCTRawText",
          props: { text: f.text, style: fragStyle, color: fragStyle.color, fontSize: f.fontSizeDp, ...(f.isLink ? { isLink: true } : {}) },
          style: fragStyle,
          children: [],
          sealed: true,
          target: f.targetTag || rec.tag,
        };
        children.push(raw);
      }
    }
    return {
      tag: rec.tag,
      kind: rec.kind,
      name: kindToViewName(rec.kind),
      props: propsCopy,
      style: styleCopy,
      children,
      sealed: true,
      target: rec.tag,
      ...(rec.fragments ? { fragments: rec.fragments } : {}),
    };
  }

  function rebuildSurface(surfaceId: number): void {
    const rootTag = surfaceRoots.get(surfaceId) ?? 0;
    if (rootTag === 0) {
      host.roots[surfaceId] = [];
      commits.push({ root: surfaceId, tags: [] });
      return;
    }
    const rootNode = materialize(rootTag);
    // `DirectHost` wraps every surface in a synthetic root `Kind.View`; expose its children as the surface's top-level nodes.
    const list = rootNode
      ? (rootNode.kind === Kind.View && !rootNode.props.testID && !rootNode.props.nativeID ? rootNode.children : [rootNode])
      : [];
    host.roots[surfaceId] = list;
    commits.push({ root: surfaceId, tags: list.map((n) => n.tag) });
  }

  const jsi: GlobalDirectEngineJsi = {
    loadStyleAtomPool(ops, offsets, lengths, _metaFlags, strings) {
      atomPool = {
        ops: new Int32Array(ops),
        offsets: new Uint32Array(offsets),
        lengths: new Uint32Array(lengths),
        strings: [...strings],
      };
      return CoreStatus.Ok;
    },

    submitBatch(cmds, strings) {
      fake.onSubmitBatch?.(cmds, strings);
      const reclaimedSlots: number[] = [];
      const cursorRef = { i: 0 };
      const len = cmds.length;
      while (cursorRef.i < len) {
        const op = cmds[cursorRef.i++]!;
        switch (op) {
          case CmdOp.CreateSurface: {
            const sid = cmds[cursorRef.i++]!;
            cursorRef.i += 5; // w, h, d, fs, rtl
            surfaceRoots.set(sid, 0);
            calls.push(`createSurface ${sid}`);
            break;
          }
          case CmdOp.DestroySurface: {
            const sid = cmds[cursorRef.i++]!;
            surfaceRoots.delete(sid);
            for (const [t, rec] of [...nodesByTag.entries()]) {
              if (rec.surfaceId === sid) {
                nodesByTag.delete(t);
                reclaimedSlots.push((t >>> 1) & 0xffff);
              }
            }
            host.roots[sid] = [];
            commits.push({ root: sid, tags: [] });
            calls.push(`destroySurface ${sid}`);
            break;
          }
          case CmdOp.SetSurfaceConfig: {
            cursorRef.i += 6;
            break;
          }
          case CmdOp.CreateNode: {
            const sid = cmds[cursorRef.i++]!;
            const tag = cmds[cursorRef.i++]!;
            cursorRef.i++; // fullGen
            const kind = cmds[cursorRef.i++]! as KindValue;
            const initialProps: Record<string, unknown> = {};
            if (kind === Kind.Stack) initialProps.nativeID = "svelte:stack";
            else if (kind === Kind.TabIcon) initialProps.nativeID = "svelte:tab-icon";
            nodesByTag.set(tag, {
              tag,
              surfaceId: sid,
              kind,
              props: initialProps,
              style: {},
              childTags: [],
              fragments: null,
              paragraph: null,
            });
            calls.push(`create ${kindToViewName(kind)}`);
            break;
          }
          case CmdOp.DeleteNode: {
            const tag = cmds[cursorRef.i++]!;
            cursorRef.i++; // fullGen
            nodesByTag.delete(tag);
            reclaimedSlots.push((tag >>> 1) & 0xffff);
            break;
          }
          case CmdOp.SetChildren: {
            const parentOrSid = cmds[cursorRef.i++]!;
            const count = cmds[cursorRef.i++]!;
            const childTags: number[] = [];
            for (let k = 0; k < count; k++) childTags.push(cmds[cursorRef.i++]!);
            if (!isDirectTag(parentOrSid)) {
              surfaceRoots.set(parentOrSid, childTags[0] ?? 0);
            } else {
              const parent = nodesByTag.get(parentOrSid);
              if (parent) parent.childTags = childTags;
            }
            break;
          }
          case CmdOp.ApplyAtom: {
            const tag = cmds[cursorRef.i++]!;
            const atomId = cmds[cursorRef.i++]!;
            const node = nodesByTag.get(tag);
            if (node && atomPool && atomId >= 0 && atomId < atomPool.offsets.length) {
              const start = atomPool.offsets[atomId]!;
              const end = start + atomPool.lengths[atomId]!;
              const aCur = { i: start };
              while (aCur.i < end) {
                const pid = atomPool.ops[aCur.i++]!;
                const st = applyPropOp(node, pid, atomPool.ops, aCur, end, atomPool.strings, false);
                if (st !== CoreStatus.Ok) return { status: st };
              }
            }
            break;
          }
          case CmdOp.SetProp:
          case CmdOp.UnsetProp: {
            const tag = cmds[cursorRef.i++]!;
            const pid = cmds[cursorRef.i++]!;
            const node = nodesByTag.get(tag);
            if (!node) return { status: CoreStatus.StaleGeneration };
            const st = applyPropOp(node, pid, cmds, cursorRef, len, strings, op === CmdOp.UnsetProp);
            if (st !== CoreStatus.Ok) return { status: st };
            break;
          }
          case CmdOp.SetTextFragments: {
            const tag = cmds[cursorRef.i++]!;
            const alignment = cmds[cursorRef.i++]!;
            const maxLines = cmds[cursorRef.i++]!;
            const ellipsize = cmds[cursorRef.i++]!;
            cursorRef.i++; // breakStrategy
            const includeFontPadding = cmds[cursorRef.i++]! !== 0;
            cursorRef.i++; // hyphenation
            const adjustsFontSizeToFit = cmds[cursorRef.i++]! !== 0;
            cursorRef.i++; // minFontPx
            cursorRef.i++; // textAlignVertical
            const baseWritingDirection = cmds[cursorRef.i++]!;
            const fragCount = cmds[cursorRef.i++]!;
            const FRAG_HAS_EXTRA = 1 << 30;
            const frags: DecodedTextFragment[] = [];
            for (let k = 0; k < fragCount; k++) {
              const text = readStr(cmds[cursorRef.i++]!, strings);
              const fontSizeDp = bitsToFloat(cmds[cursorRef.i++]!);
              const color = cmds[cursorRef.i++]!;
              const fontWeight = cmds[cursorRef.i++]!;
              const italic = cmds[cursorRef.i++]! !== 0;
              const fontFamily = readStr(cmds[cursorRef.i++]!, strings);
              const letterSpacingDp = bitsToFloat(cmds[cursorRef.i++]!);
              const lineHeightDp = bitsToFloat(cmds[cursorRef.i++]!);
              const allowFontScaling = cmds[cursorRef.i++]! !== 0;
              const maxFontSizeMultiplier = bitsToFloat(cmds[cursorRef.i++]!);
              const rawFlags = cmds[cursorRef.i++]!;
              const transform = cmds[cursorRef.i++]!;
              const targetTag = cmds[cursorRef.i++]!;
              const isLink = cmds[cursorRef.i++]! !== 0;
              const extra: Partial<DecodedTextFragment> = {};
              if ((rawFlags & FRAG_HAS_EXTRA) !== 0) {
                const bg = cmds[cursorRef.i++]!;
                if (bg !== 0) extra.backgroundColor = bg;
                const opacity = bitsToFloat(cmds[cursorRef.i++]!);
                if (!Number.isNaN(opacity)) extra.opacity = opacity;
                extra.shadowDxDp = bitsToFloat(cmds[cursorRef.i++]!);
                extra.shadowDyDp = bitsToFloat(cmds[cursorRef.i++]!);
                extra.shadowRadiusDp = bitsToFloat(cmds[cursorRef.i++]!);
                extra.shadowColor = cmds[cursorRef.i++]!;
                extra.fontVariant = cmds[cursorRef.i++]!;
              }
              frags.push({
                text,
                fontSizeDp,
                color,
                fontWeight,
                italic,
                fontFamily,
                letterSpacingDp,
                lineHeightDp,
                allowFontScaling,
                maxFontSizeMultiplier,
                flags: rawFlags & ~FRAG_HAS_EXTRA,
                transform,
                targetTag,
                isLink,
                ...extra,
              });
            }
            const node = nodesByTag.get(tag);
            if (node) {
              node.fragments = frags;
              const ellip = ELLIPSIZE_NAME[ellipsize] ?? "tail";
              node.paragraph = {
                ...(maxLines > 0 ? { numberOfLines: maxLines } : {}),
                ellipsizeMode: ellip,
                includeFontPadding,
                adjustsFontSizeToFit,
                ...(alignment > 0 ? { textAlign: TEXT_ALIGN_NAME[alignment] } : {}),
                ...(baseWritingDirection >= 0 ? { writingDirection: baseWritingDirection === 1 ? "rtl" : "ltr" } : {}),
              };
              if (maxLines > 0) node.props.numberOfLines = maxLines;
              else delete node.props.numberOfLines;
              node.props.ellipsizeMode = ellip;
            }
            break;
          }
          case CmdOp.SetNavRecord: {
            const tag = cmds[cursorRef.i++]!;
            const navKind = cmds[cursorRef.i++]!;
            const spec = decodeNavRecord(navKind, cmds, cursorRef, strings);
            const node = nodesByTag.get(tag);
            if (node && spec) {
              node.props.nativeID = encodeNavSpecToNativeId(spec);
              node.props._navSpec = spec;
            }
            break;
          }
          case CmdOp.SetModalSize: {
            const tag = cmds[cursorRef.i++]!;
            const w = bitsToFloat(cmds[cursorRef.i++]!);
            const h = bitsToFloat(cmds[cursorRef.i++]!);
            const node = nodesByTag.get(tag);
            if (node) {
              node.style.width = w;
              node.style.height = h;
            }
            break;
          }
          case CmdOp.ReclaimSlots: {
            const count = cmds[cursorRef.i++]!;
            cursorRef.i += count;
            break;
          }
          case CmdOp.Commit: {
            const sid = cmds[cursorRef.i++]!;
            cursorRef.i += 2; // txLo, txHi
            calls.push("completeRoot");
            rebuildSurface(sid);
            fake.completeRoot(sid, { children: host.roots[sid] ?? [] });
            break;
          }
          default:
            return { status: CoreStatus.InvalidOpcode };
        }
      }
      return { status: CoreStatus.Ok, reclaimedSlots };
    },

    getBoundingClientRect(tag) {
      return jsi_getBoundingClientRect(tag);
    },

    getLayoutFrame(tag) {
      return rects.get(tag) ?? { x: 0, y: 0, width: 0, height: 0 };
    },

    drainEvents() {
      if (eventQueue.length === 0) return [];
      return eventQueue.splice(0, eventQueue.length);
    },

    motionBatch() {
      return true;
    },

    gestureBatch() {
      return true;
    },
  };

  const overrideEngine = (): Record<string, unknown> | undefined => {
    const mods = (globalThis as { __nativeModules?: Record<string, Record<string, unknown>> }).__nativeModules;
    return mods?.SvelteEngine ?? mods?.SvelteDirect;
  };

  function findNodeOrVirtualSpan(tag: number): FakeNode | null {
    const direct = materialize(tag);
    if (direct) return direct;
    if (tag >= 0x60000002) {
      for (const rec of nodesByTag.values()) {
        if (rec.kind === Kind.Text && rec.fragments) {
          const f = rec.fragments.find((frag) => frag.targetTag === tag);
          if (f) {
            return {
              tag,
              kind: Kind.Text,
              name: "RCTVirtualText",
              props: { text: f.text, ...(f.isLink ? { isLink: true } : {}) },
              style: {},
              children: [],
              sealed: true,
              target: tag,
            };
          }
        }
      }
    }
    return null;
  }

  const jsi_getBoundingClientRect = (tag: number): DirectRect => {
    const explicit = rects.get(tag);
    if (explicit) return explicit;
    if (fake.measure !== defaultMeasure) {
      const node = findNodeOrVirtualSpan(tag);
      if (node) {
        let measured: DirectRect | null = null;
        fake.measure(node, (x?: number, y?: number, w?: number, h?: number, px?: number, py?: number) => {
          if (typeof w === "number" && typeof h === "number") {
            measured = { x: px ?? x ?? 0, y: py ?? y ?? 0, width: w, height: h };
          }
        });
        if (measured) return measured;
      }
    }
    return { x: 0, y: 0, width: 0, height: 0 };
  };

  const defaultDispatchCommand = (node: FakeNode, command: string, args: unknown[] = []): void => {
    calls.push(`dispatchCommand ${node.tag} ${command} ${JSON.stringify(args)}`);
  };
  const defaultMeasure = (_node: FakeNode, callback: (...args: number[]) => void): void => {
    callback(0, 0, 0, 0, 0, 0);
  };
  const defaultCompleteRoot = (): void => {};
  const fake: DirectTestHost["fake"] = {
    dispatchCommand: defaultDispatchCommand,
    measure: defaultMeasure,
    completeRoot: defaultCompleteRoot,
  };

  const engineModule: Record<string, unknown> = {
    install: () => {
      wakeListeners.clear();
      return true;
    },
    addListener(eventName: string, listener: (payload: unknown) => void) {
      if (eventName === "directWake") {
        wakeListeners.add(listener as () => void);
        return { remove: () => { wakeListeners.delete(listener as () => void); } };
      }
      let set = extraListeners.get(eventName);
      if (!set) {
        set = new Set();
        extraListeners.set(eventName, set);
      }
      set.add(listener);
      return { remove: () => { set?.delete(listener); } };
    },
    dispatchCommand(tag: number, command: string, args: unknown[] = []) {
      const node = findNodeOrVirtualSpan(tag) ?? {
        tag,
        kind: Kind.View,
        name: "RCTView",
        props: {},
        style: {},
        children: [],
        sealed: true,
        target: tag,
      };
      fake.dispatchCommand(node, command, args);
    },
    setNativeProps(tag: number, props: Record<string, unknown>) {
      calls.push(`setNativeProps ${tag} ${JSON.stringify(props)}`);
    },
    holdMounts() {},
    releaseMounts() {},
    getInsets() {
      const ov = overrideEngine()?.getInsets as (() => unknown) | undefined;
      if (ov) return ov();
      return (globalThis as { __navigationInsets?: unknown }).__navigationInsets ?? null;
    },
    saveNavigation(json: string | null) {
      (overrideEngine()?.saveNavigation as ((j: string | null) => void) | undefined)?.(json);
    },
    finishing() {
      return (overrideEngine()?.finishing as (() => boolean) | undefined)?.() ?? false;
    },
    saveStartupChrome(encoded: string | null) {
      return (overrideEngine()?.saveStartupChrome as ((e: string | null) => boolean) | undefined)?.(encoded) ?? false;
    },
  };

  const host: DirectTestHost = {
    jsi,
    engineModule,
    fake,
    calls,
    commits,
    roots: {},
    rects,
    emit(target, type, event = {}) {
      const tag = typeof target === "number"
        ? target
        : typeof (target as { tag?: unknown } | null)?.tag === "number"
          ? ((target as { tag: number }).tag)
          : 0;
      if (!tag) return;
      const name = normalizeEventName(type);
      if (name === "layout") {
        const lay = (event as { layout?: { x?: number; y?: number; width?: number; height?: number } }).layout;
        if (lay && typeof lay.width === "number" && typeof lay.height === "number") {
          rects.set(tag, { x: lay.x ?? 0, y: lay.y ?? 0, width: lay.width, height: lay.height });
        }
      }
      eventQueue.push({ tag, name, payload: event });
      for (const fn of [...wakeListeners]) fn();
    },
    nodes(rootTag) {
      return flatten(host.roots[rootTag] ?? []);
    },
    reset() {
      calls.length = 0;
      commits.length = 0;
      host.roots = {};
      rects.clear();
      nodesByTag.clear();
      surfaceRoots.clear();
      eventQueue.length = 0;
      wakeListeners.clear();
      extraListeners.clear();
      atomPool = null;
      resetRuntimeHost();
    },
    install(globals = {}) {
      if (!current) {
        const snapshot = snapshotGlobals();
        let restored = false;
        const installed: Installed = {
          restore() {
            if (restored) return;
            restored = true;
            resetRuntimeHost();
            snapshot.restore();
            if (current === installed) current = undefined;
            const at = outstanding.indexOf(installed);
            if (at >= 0) outstanding.splice(at, 1);
          },
        };
        current = installed;
        outstanding.push(installed);
      }
      Object.assign(globalThis, {
        __svelteDirectEngine: jsi,
        __svelteDirectTestEngine: engineModule,
        ...globals,
      });
      return current;
    },
  };

  return host;
}

export function directHost(options: DirectTestHostOptions = {}): DirectTestHost {
  const host = createDirectTestHost(options);
  let installed: Installed | undefined;
  const open = () => {
    host.reset();
    installed = host.install(options.globals);
  };
  const close = () => {
    installed?.restore();
    installed = undefined;
  };
  if (options.scope === "file") {
    beforeAll(open);
    afterAll(close);
  } else {
    beforeEach(open);
    afterEach(close);
  }
  return host;
}

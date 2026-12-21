/**
 * Expo Svelte host for React Native's Fabric renderer, without React.
 *
 * The Svelte custom renderer keeps a mutable node tree; this module mirrors it into Fabric's
 * persistent shadow tree through the `nativeFabricUIManager` JSI binding, the same contract the
 * React reconciler uses: `createNode` for new nodes, `cloneNodeWithNew…` for changed ones,
 * `appendChild` to rebuild a changed node's child list, and one `completeRoot` per flush.
 * Props go through the host's own payload builder and static view configs (`view-configs.ts`: style
 * flattening, colours, transforms), and events arrive through `registerEventHandler` with the Svelte node as target.
 */
import { bootSummary, mark, runBootTasks } from "../boot-marks.ts";
import { loadReanimated, onReanimatedLoaded } from "./reanimated-load.ts";
import { onFirstCommit } from "../updates/launch.ts";
import { resolveAssetSource, Platform, pixelRatio, appearance } from "./deps-rn.ts";
import { styleValue, textColor, type Scheme } from "../system-colors.ts";
import { dynamicStyleOf, stateStylesOf } from "../classes.ts";
import { createPayload, diffPayload, diffPayloadFlat, engineNativeProps, viewConfigFor } from "./view-configs.ts";
import { encodeInteractiveDelta, int32ArraysEqual, VisualBatchWriter } from "./visual-wire.ts";
import { engineDrawnTransform, engineGetAnimations, setEngineAnimatorHost, tryEngineAnimate, type EngineAnimatorHost } from "./engine-animator.ts";
import { attachUiEntries, extractUiStyle, hasUiSignal, type UiDriveAttachment, type UiStyleEntry } from "../ui-state.ts";
import { getLinkPrepareSink, setMountBooster } from "../router-hooks.ts";
import { requireOptionalNativeModule } from "./deps-expo.ts";
import { droppedReasons, freshNavigation } from "../navigation-restore.ts";
import type { Adoption } from "../hmr-state.ts";
import { mount, unmount, untrack, type Component } from "./deps-svelte.ts";
import { inheritedStyle, textStyleOf, type TextStyle } from "./text-inherit.ts";
import { detectFirstStrongDir, inlineBidiPrefix, normalizeHtmlDir, paragraphBidiPrefix, PDI, type HtmlDir } from "../runtime/bidi.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import { resolveFontForText } from "../runtime/font-stack.ts";
import { mayAnimate, plainStyle, wantsAnimation } from "../runtime/animation-keys.ts";
import { getColorSchemeOverride, onColorSchemeOverride } from "../color-scheme-state.ts";
import { registerHostResizeObserver, type HostResizeListener, type HostResizeRect } from "../resize-observer.ts";
import { flexKeysOf, isFlexContainer, isHidden, isInlineLevel } from "./html-flow.ts";
// The animation layer (Reanimated + worklets, ≈ 90 ms of bundle evaluation and a second Hermes runtime on a mid-range
// phone) loads on the first node that needs it; a plain first screen boots without it.
type AnimationModule = typeof import("./animation.ts");
let animation: AnimationModule | null = null;
export { mayAnimate, plainStyle };
/**
 * How many nodes a commit has to attach to the animation layer for the first time for the engine to be told (`animatedBatch`). Registering a node costs
 * the UI runtime about 0.8 ms on the A16's coldest core (0.6 for the animation the app starts on its shared value, 0.17 for the descriptor and the mapper),
 * the whole commit is one UI-thread message, and a message over about half a frame period (6 ms at 90 Hz) delays the frame behind it: eight nodes is the
 * first commit that can. One animated button, a row's icon or a handful of badges stay below it.
 */
export const BULK_ANIMATED_NODES = 8;
/**
 * Tells the engine, once, that Reanimated is loaded after it: its mounting delegate must sit behind Reanimated's layout-animation proxy, and the engine re-orders itself. Whoever loads Reanimated
 * first causes this (`onReanimatedLoaded`, at install): the host on its first animated node, but also the public `animation` module and the gesture builders, which can come long before it.
 * The proxy attaches to a surface while Reanimated loads and sees nothing of the engine's mutations until the delegate is behind it: a node created in between is not in the proxy's tree, and
 * its next update crashes `mqt_v_js` with a null dereference in `LayoutAnimationsProxy::updateLightNodeProps`. The word has to follow the load within the same turn of JavaScript.
 */
function announceReanimated(): void {
  if (reanimatedAnnounced) return;
  reanimatedAnnounced = true;
  if (!engineInstalled || (reanimatedAtInstall && directRuntime === null)) return;
  // Called from the load's own listeners: a throw of the engine's must not fail the `require` that came first (the animation that asked for Reanimated gets it either way).
  try {
    engineModule?.reanimatedLoaded?.();
  } catch (error) {
    console.warn("expo-svelte: the engine could not be told that Reanimated is loaded", error);
  }
}
/** Loads Reanimated (also upgrading the public `animation` module's exports to its own functions) and tells the engine once. */
function ensureReanimated(): void {
  loadReanimated();
  announceReanimated();
}
function loadAnimation(): AnimationModule {
  if (animation) return animation;
  ensureReanimated();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  animation = require("./animation.ts") as AnimationModule;
  return animation;
}
// Svelte's transitions and `animate:` (`transitions.ts`) are played by the animation layer, and load with it on the first `element.animate`.
type TransitionsModule = typeof import("./transitions.ts");
let transitions: TransitionsModule | null = null;
function loadTransitions(): TransitionsModule {
  if (transitions) return transitions;
  loadAnimation();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  transitions = require("./transitions.ts") as TransitionsModule;
  return transitions;
}
// The gesture host (react-native-gesture-handler's detector, `fabric/gestures.ts`) loads on the first node with a `gesture`
// attribute, after Reanimated: UI-thread callbacks are worklets, which must be created against the real functions.
type GesturesModule = typeof import("./gestures.ts");
let gestures: GesturesModule | null = null;
function loadGestures(): GesturesModule {
  if (gestures) return gestures;
  ensureReanimated();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  gestures = require("./gestures.ts") as GesturesModule;
  return gestures;
}
import { navigationProps, navigationTags } from "./navigation.ts";
import { iosNavigationViewName } from "./navigation.ios.ts";
import { mergeHostProps } from "../native-props.ts";
import { applyAriaProps, isAriaKey } from "./accessibility.ts";
import { foreignText, type ForeignText } from "./foreign-text.ts";
import { assertComponent } from "./foreign-libraries.ts";
import renderer, { InstantAnimation, NativeNode, resolveSourceObject, setAnimationDriver, setInvalidationSink, setRefSink, setTransitionSink, setUnlinkSink, type AnimationDriver, type Invalidation } from "../renderer.ts";
import { applyInlineStyle, effectiveStyle, parseOrigin, transformOps, transformRect, type Rect } from "./dom-style.ts";
import { Pressability, type PressabilityConfig, type ResponderHandlers } from "./pressability.ts";
import { createResponder } from "./responder.ts";
import { FabricForeignSlotAdapter, createFabricIslandDriver, maybeInstallDirectRuntime, type DirectEngineModuleLike, type DirectRuntimeController, type ForeignEngineBridgeModule } from "../fabric-bridge/index.ts";
import { dispatchMotionFinishEvent, dispatchNativeGestureEvent, registerGestureBackend, registerMotionBackend } from "../direct/index.ts";

type IosMotionNativeModule = {
  motionBatch?: (ints: number[], floats: number[]) => boolean;
  viewDeleted?: (tag: number) => boolean;
  addListener?: (event: string, listener: (payload: { id: number; seq: number; finished: boolean; value: number }) => void) => unknown;
};

type IosGestureNativeModule = {
  gestureBatch?: (ints: number[], floats: number[]) => boolean;
  viewDeleted?: (tag: number) => boolean;
  addListener?: (event: string, listener: (payload: Record<string, unknown>) => void) => unknown;
};

let iosDirectBridgeInstalled = false;
let iosMotionMod: IosMotionNativeModule | null = null;
let iosGestureMod: IosGestureNativeModule | null = null;

function installIosMotionGestureBridge(): void {
  if (iosDirectBridgeInstalled) return;
  iosDirectBridgeInstalled = true;
  if (Platform.OS !== "ios") return;
  const motion = requireOptionalNativeModule<IosMotionNativeModule>("SvelteMotion");
  if (motion && typeof motion.motionBatch === "function") {
    const motionBatch = motion.motionBatch.bind(motion);
    iosMotionMod = motion;
    registerMotionBackend({
      motionBatch(ints: Int32Array, floats: Float32Array): boolean {
        return Boolean(motionBatch(Array.from(ints), Array.from(floats)));
      },
    });
    motion.addListener?.("motionFinish", (ev) => {
      if (ev && typeof ev.id === "number" && typeof ev.seq === "number") {
        dispatchMotionFinishEvent(ev.id, ev.seq, Boolean(ev.finished), typeof ev.value === "number" ? ev.value : 0);
      }
    });
  }
  const gesture = requireOptionalNativeModule<IosGestureNativeModule>("SvelteGesture");
  if (gesture && typeof gesture.gestureBatch === "function") {
    const gestureBatch = gesture.gestureBatch.bind(gesture);
    iosGestureMod = gesture;
    registerGestureBackend({
      gestureBatch(ints: Int32Array, floats: Float32Array): boolean {
        return Boolean(gestureBatch(Array.from(ints), Array.from(floats)));
      },
    });
    gesture.addListener?.("gestureEvent", (ev) => {
      if (ev && typeof ev === "object") {
        dispatchNativeGestureEvent(ev);
      }
    });
  }
}

type FabricNode = object;
type Binding = {
  createNode(tag: number, viewName: string, rootTag: number, payload: object | null, instanceHandle: object): FabricNode;
  cloneNodeWithNewChildren(node: FabricNode): FabricNode;
  cloneNodeWithNewProps(node: FabricNode, payload: object): FabricNode;
  cloneNodeWithNewChildrenAndProps(node: FabricNode, payload: object): FabricNode;
  createChildSet(rootTag: number): object;
  appendChild(parent: FabricNode, child: FabricNode): void;
  appendChildToSet(set: object, child: FabricNode): void;
  completeRoot(rootTag: number, set: object): void;
  registerEventHandler(handler: (target: unknown, type: string, nativeEvent: object) => void): void;
  measure?(node: FabricNode, callback: (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void): void;
  measureInWindow?(node: FabricNode, callback: (x: number, y: number, width: number, height: number) => void): void;
  measureLayout?(node: FabricNode, relativeTo: FabricNode, onFail: () => void, onSuccess: (x: number, y: number, width: number, height: number) => void): void;
  /** React Native's synchronous layout read of the committed tree: `[x, y, width, height]` in the window, `undefined` when the surface has no revision. */
  getBoundingClientRect?(node: FabricNode, includeTransform: boolean): readonly number[] | undefined;
  /** RN-next synchronous text layout query (optional: present on RN versions implementing getTextLayout). */
  getTextLayout?(node: FabricNode): TextLayoutMetrics | undefined;
  dispatchCommand?(node: FabricNode, name: string, args: unknown[]): void;
  setNativeProps?(node: FabricNode, props: object): void;
};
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
  readonly _internalInstanceHandle?: { readonly stateNode: { readonly node: object | null; readonly canonical?: { readonly publicInstance: HostHandle } } };
  readonly __internalInstanceHandle?: { readonly stateNode: { readonly node: object | null; readonly canonical?: { readonly publicInstance: HostHandle } } };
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
  scrollTo(options?: { x?: number; y?: number; animated?: boolean } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
  scrollToEnd(options?: { animated?: boolean }): void;
  focus(): void;
  blur(): void;
  isFocused(): boolean;
  setSelection(start: number, end: number): void;
  setNativeProps(props: Record<string, unknown>): void;
};
// Packed 32-bit host-private boolean flags on `State` (saves 12 NaN-boxed slots per node and keeps one monomorphic HiddenClass).
const F_CHILDREN_DIRTY = 1 << 0;
const F_FOCUSED = 1 << 1;
const F_PRESSED = 1 << 2;
const F_HAS_ACTIVE = 1 << 3;
const F_HAS_FOCUS = 1 << 4;
const F_FOREIGN = 1 << 5;
const F_LONE = 1 << 6;
const F_ANIMATED = 1 << 7;
const F_HTML = 1 << 8;
const F_DEAD = 1 << 9;
const F_INK_RUNS = 1 << 10;
const F_FLEX = 1 << 11;
const F_UNCOMMITTED = 1 << 12;
const F_VISUAL_AHEAD = 1 << 13;
const F_NATIVE_ACTIVE = 1 << 14;
const F_NATIVE_FOCUS = 1 << 15;
const F_NATIVE_INTERACTIVE = 1 << 16;
const F_TEXT_CONTENT_SENSITIVE = 1 << 17;
const F_BIDI_ACTIVE = 1 << 18;
const F_HAS_FOCUS_WITHIN = 1 << 19;
const F_FOCUS_WITHIN = 1 << 20;
const F_GRID_MEASURE = 1 << 21;

type GridContext = { readonly cols: number; readonly colGap: number; readonly innerWidth: number };
const EMPTY_NODES: readonly NativeNode[] = [];
/** Focused nodes currently tracked for `:focus-within` ancestor refcounts. */
let focusedNodesCount = 0;
const focusWithinCounts = new WeakMap<NativeNode, number>();
const focusedAncestors = new WeakMap<NativeNode, readonly NativeNode[]>();
/** Measured outer widths of multi-column CSS Grid containers with non-zero column gap. */
const gridWidths = new WeakMap<NativeNode, number>();
const gridSnapshots = new WeakMap<State, string>();

function applyFocusWithinDelta(target: NativeNode, focused: boolean): void {
  if (focused) {
    if (focusedAncestors.has(target)) return;
    focusedNodesCount++;
    let list: NativeNode[] | undefined;
    for (let cur: NativeNode | null = target; cur; cur = cur.parent) {
      const st = stateOf(cur);
      if (st && (st.flags & F_HAS_FOCUS_WITHIN) !== 0) {
        const next = (focusWithinCounts.get(cur) ?? 0) + 1;
        focusWithinCounts.set(cur, next);
        (list ??= []).push(cur);
        if (next === 1) {
          st.flags |= F_FOCUS_WITHIN;
          onInvalidate(cur, "props");
        }
      }
    }
    focusedAncestors.set(target, list ?? EMPTY_NODES);
    return;
  }
  const list = focusedAncestors.get(target);
  if (list === undefined) return;
  focusedAncestors.delete(target);
  focusedNodesCount = Math.max(0, focusedNodesCount - 1);
  for (const anc of list) {
    const next = Math.max(0, (focusWithinCounts.get(anc) ?? 1) - 1);
    focusWithinCounts.set(anc, next);
    if (next === 0) {
      const st = stateOf(anc);
      if (st && (st.flags & F_FOCUS_WITHIN) !== 0) {
        st.flags &= ~F_FOCUS_WITHIN;
        if ((st.flags & F_DEAD) === 0) onInvalidate(anc, "props");
      }
    }
  }
}

function markDirectChildrenPropsDirty(container: NativeNode): void {
  const visit = (child: NativeNode): void => {
    if (child.kind === "element" && child.name === "native-slot") {
      for (let inner = child.firstChild; inner; inner = inner.nextSibling) visit(inner);
      return;
    }
    if (child.kind === "element") {
      const st = stateOf(child);
      if (st) st.propsDirty = true;
    }
  };
  for (let child = container.firstChild; child; child = child.nextSibling) visit(child);
}

function resolveHorizontalPadding(style: unknown): number {
  const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const all = num(styleValue(style, "padding")) ?? 0;
  const horiz = num(styleValue(style, "paddingHorizontal")) ?? all;
  const left = num(styleValue(style, "paddingLeft")) ?? num(styleValue(style, "paddingStart")) ?? horiz;
  const right = num(styleValue(style, "paddingRight")) ?? num(styleValue(style, "paddingEnd")) ?? horiz;
  return left + right;
}

function gridItemStyleFor(grid: GridContext, childStyle: unknown): Record<string, unknown> {
  const rawSpan = styleValue(childStyle, "gridColSpan");
  const span = rawSpan === -1 ? grid.cols : typeof rawSpan === "number" && rawSpan >= 1 ? Math.min(grid.cols, Math.floor(rawSpan)) : 1;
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

type Handler = (event: { nativeEvent: object; currentTarget?: unknown; target?: unknown }) => void;
type State = {
  tag: number;
  viewName: string;
  node: FabricNode | null;
  /** The React Native props the current Fabric node was built from, for diffing. */
  props: Record<string, unknown>;
  handlers: Record<string, Handler>;
  /** Dedicated boolean kept for `AnimationTarget` compatibility (`fabric/animation.ts`). */
  propsDirty: boolean;
  /** Packed host-private boolean flags (`F_*` bitmask constants above). */
  flags: number;
  /** The inner content view a scroll view wraps its children in, as React Native's ScrollView does. */
  content: FabricNode | null;
  /** The `ref` callback last handed a handle, so it is called again only when the attribute changes. */
  ref: unknown;
  /** Text inputs: the `eventCount` of the last native change, echoed back as `mostRecentEventCount` (React Native's controlled-text protocol). */
  eventCount: number;
  /** Marked HTML block view's resolved truncation props (`truncate` / `line-clamp-*`) so direct inline text children inherit and rebuild when they change. */
  clampLines: number | undefined;
  clampMode: string | undefined;
  /** Whether the node's view config declares a prop as an attribute of the view (the animation layer leaves those to the view: `fabric/animation.ts`, `AnimationTarget.declares`). */
  declares: ((key: string) => boolean) | undefined;
  /** The view config `declares` was made for: it is made again only when that changes (a kind defined anew gives a new config), not on every build of the node. */
  declaredFor: object | undefined;
  /** The text style of the node and the marked elements above it, which a marked text or input below takes. */
  textStyle: TextStyle | undefined;
  /** A text or input drawn in the default colour (`withInk`): the mode it was drawn in. */
  ink: Scheme | undefined;
  /** The text of an implicit run: what it was built from (`buildRun`), so it is built again only when that changes. */
  run: { items: NativeNode[]; handles: unknown[] } | undefined;
};
type Root = { rootTag: number; node: NativeNode; instance: Record<string, unknown> | null };

const raw = (globalThis as { nativeFabricUIManager?: Binding }).nativeFabricUIManager;
const debug = (globalThis as { __svelteFabricTrace?: boolean }).__svelteFabricTrace === true; // set the flag before the first commit to log every binding call
const tagsOf = new WeakMap<object, string>();
const trace: string[] = [];
function labelled<T extends object>(handle: T, label: string): T { tagsOf.set(handle, label); return handle; }
const binding: Binding | undefined = raw && debug ? {
  createNode: (tag, viewName, rootTag, payload, instanceHandle) => { trace.push(`create ${viewName}#${tag}`); return labelled(raw.createNode(tag, viewName, rootTag, payload, instanceHandle), `${viewName}#${tag}`); },
  cloneNodeWithNewChildren: (node) => { const l = tagsOf.get(node); trace.push(`cloneChildren ${l}`); return labelled(raw.cloneNodeWithNewChildren(node), `${l}'`); },
  cloneNodeWithNewProps: (node, payload) => { const l = tagsOf.get(node); trace.push(`cloneProps ${l}`); return labelled(raw.cloneNodeWithNewProps(node, payload), `${l}'`); },
  cloneNodeWithNewChildrenAndProps: (node, payload) => { const l = tagsOf.get(node); trace.push(`cloneBoth ${l}`); return labelled(raw.cloneNodeWithNewChildrenAndProps(node, payload), `${l}'`); },
  createChildSet: (rootTag) => raw.createChildSet(rootTag),
  appendChild: (parent, child) => { trace.push(`append ${tagsOf.get(child)} -> ${tagsOf.get(parent)}`); raw.appendChild(parent, child); },
  appendChildToSet: (set, child) => { trace.push(`toSet ${tagsOf.get(child)}`); raw.appendChildToSet(set, child); },
  completeRoot: (rootTag, set) => { console.log("[fabric trace]", trace.join(" | ")); trace.length = 0; raw.completeRoot(rootTag, set); },
  registerEventHandler: (handler) => raw.registerEventHandler(handler),
} : raw;
const android = () => Platform.OS === "android";
const viewConfig = (viewName: string) => viewConfigFor(viewName, android() ? "android" : "ios");

/** Fabric component names, as React Native registers them; a function picks by platform and props. */
const viewNames: Record<string, string | ((props: Record<string, unknown>) => string)> = {
  "native-view": "RCTView",
  "native-pressable": "RCTView",
  "native-animated-view": "RCTView",
  "native-text": "RCTText",
  "native-scroll": "RCTScrollView",
  "native-input": (props) => android() ? "AndroidTextInput" : props.multiline === true ? "RCTMultilineTextInputView" : "RCTSinglelineTextInputView",
  "native-image": "RCTImageView",
  "native-switch": () => android() ? "AndroidSwitch" : "RCTSwitch",
  "native-spinner": () => android() ? "AndroidProgressBar" : "RCTActivityIndicatorView",
  "native-modal": "RCTModalHostView",
  "native-keyboard": "RCTView",
  "native-safe-area": () => android() ? "RCTView" : "RCTSafeAreaView",
  "native-stack": () => android() ? "RCTView" : iosNavigationViewName("native-stack"),
  "native-screen": () => android() ? "RCTView" : iosNavigationViewName("native-screen"),
  "native-header": () => android() ? "RCTView" : iosNavigationViewName("native-header"),
  "native-header-left": () => android() ? "RCTView" : iosNavigationViewName("native-header-left"),
  "native-header-center": () => android() ? "RCTView" : iosNavigationViewName("native-header-center"),
  "native-header-right": () => android() ? "RCTView" : iosNavigationViewName("native-header-right"),
  "native-header-search": () => android() ? "RCTView" : iosNavigationViewName("native-header-search"),
  "native-tabs": () => android() ? "RCTView" : iosNavigationViewName("native-tabs"),
  "native-tab": () => android() ? "RCTView" : iosNavigationViewName("native-tab"),
  "native-tab-icon": "RCTView",
  "native-toolbar": () => android() ? "RCTView" : iosNavigationViewName("native-toolbar"),
  "native-toolbar-item": () => android() ? "RCTView" : iosNavigationViewName("native-toolbar-item"),
  "native-toolbar-center": () => android() ? "RCTView" : iosNavigationViewName("native-toolbar-center"),
  // A component another library mounts through React Native's own mounting (SPEC.md, "Foreign views"), by its Fabric name.
  "native-foreign": (props) => {
    if (typeof props.component !== "string" || !props.component) throw new Error("native-foreign needs the name of the component to mount");
    // A component of an optional library the build does not have says how to turn it on (`libraries` of the plugin options), instead of failing in the native mounting.
    assertComponent(props.component);
    return props.component;
  },
};
const stateOf = (node: NativeNode): State | null => node.hostState as State | null;
const dirty = new Set<NativeNode>();
const roots = new Map<number, Root>();
let nextTag = 2;
let flushScheduled = false;
let childrenInvalidated = false;
let engineInstalled = false;
let reanimatedAtInstall = false;
let reanimatedAnnounced = false;
let engineModule: (EngineAnimatorHost & {
  reanimatedLoaded?: () => void;
  animatedBatch?: () => void;
  holdMounts?: () => void;
  releaseMounts?: () => void;
  dispatchCommand?: (tag: number, name: string, args: unknown[]) => void;
  setNativeProps?: (tag: number, props: Record<string, unknown>) => void;
  flushVisualBatch?: (ints: Int32Array, count: number) => boolean;
  setInteractiveState?: (tag: number, active: Int32Array | null, focus: Int32Array | null, focusActive: Int32Array | null, disabled: boolean) => boolean;
  scrollDrive?: (scrollTag: number, targetTag: number, op: string, args: unknown[]) => boolean;
  registerForeign?: (name: string) => boolean;
  saveNavigation?: (json: string) => void;
  saveStartupChrome?: (encoded: string | null) => boolean;
  boostMount?: () => boolean;
  finishing?: () => boolean;
}) | null = null;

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

const MAX_STARTUP_PLACEHOLDERS = 16;

/** Encodes a `StartupChromeManifest` into the bounded `StartupChromeRules.kt` `key=value` wire format. */
export function encodeStartupChrome(manifest: StartupChromeManifest | null): string | null {
  if (!manifest) return null;
  const clampInt = (v: number | undefined, max: number): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : 0;
  const bg = manifest.bgColor !== undefined ? parseColorArgb(manifest.bgColor) : 0;
  const hbg = manifest.headerBg !== undefined ? parseColorArgb(manifest.headerBg) : 0;
  const hfg = manifest.headerTextColor !== undefined ? parseColorArgb(manifest.headerTextColor) : 0;
  const hb = manifest.headerBorderColor !== undefined ? parseColorArgb(manifest.headerBorderColor) : 0;
  const hh = clampInt(manifest.headerHeightDp, 160);
  const ht = (manifest.headerTitle ?? "").replace(/[\r\n\0]/g, "").slice(0, 80);
  const tbg = manifest.tabBg !== undefined ? parseColorArgb(manifest.tabBg) : 0;
  const tb = manifest.tabBorderColor !== undefined ? parseColorArgb(manifest.tabBorderColor) : 0;
  const tac = manifest.tabActiveColor !== undefined ? parseColorArgb(manifest.tabActiveColor) : 0;
  const tic = manifest.tabInactiveColor !== undefined ? parseColorArgb(manifest.tabInactiveColor) : 0;
  const tc = clampInt(manifest.tabCount, 8);
  const ta = tc > 0 ? clampInt(manifest.activeTab, tc - 1) : 0;
  const th = clampInt(manifest.tabHeightDp, 160);
  const rects: string[] = [];
  if (Array.isArray(manifest.placeholders)) {
    for (let i = 0; i < manifest.placeholders.length && rects.length < MAX_STARTUP_PLACEHOLDERS; i++) {
      const p = manifest.placeholders[i];
      if (!p) continue;
      const w = clampInt(p.widthDp, 2000);
      const h = clampInt(p.heightDp, 2000);
      const c = parseColorArgb(p.color);
      if (w <= 0 || h <= 0 || ((c >>> 24) & 0xff) === 0) continue;
      const anchor = p.anchor === "bottom" ? 1 : 0;
      const x = clampInt(p.xDp, 2000);
      const y = clampInt(p.yDp, 2000);
      const r = clampInt(p.radiusDp, 100);
      rects.push(`pr=${anchor},${x},${y},${w},${h},${r},${c}`);
    }
  }
  if (((bg >>> 24) & 0xff) === 0 && hh === 0 && tc === 0 && rects.length === 0) return null;
  const lines = [
    "v=1",
    `bg=${bg}`,
    `hbg=${hbg}`,
    `hfg=${hfg}`,
    ...(hb !== 0 ? [`hb=${hb}`] : []),
    `hh=${hh}`,
    ...(ht ? [`ht=${ht}`] : []),
    `tbg=${tbg}`,
    ...(tb !== 0 ? [`tb=${tb}`] : []),
    ...(tac !== 0 ? [`tac=${tac}`] : []),
    ...(tic !== 0 ? [`tic=${tic}`] : []),
    `tc=${tc}`,
    `ta=${ta}`,
    `th=${th}`,
    `rtl=${manifest.isRtl ? 1 : 0}`,
    ...rects,
  ];
  return lines.join("\n");
}

/** Saves (or clears when `null`) the native startup chrome shell shown while Hermes boots. */
export function saveStartupChrome(manifest: StartupChromeManifest | null): boolean {
  const encoded = encodeStartupChrome(manifest);
  const mod = engineModule ?? (probeEngine() as typeof engineModule);
  if (mod?.saveStartupChrome) return mod.saveStartupChrome(encoded);
  const nav = navigationModule() as { saveStartupChrome?: (encoded: string | null) => boolean } | null;
  return nav?.saveStartupChrome?.(encoded) ?? false;
}
/** Latest displayed props for nodes whose paint-only updates bypassed Fabric (`F_VISUAL_AHEAD`); `State.props` always stays equal to Fabric's committed ShadowNode. */
const visualAhead = new WeakMap<State, Record<string, unknown>>();
/** Latest native `(text, eventCount)` echoed from `topChange` on TextInputs so verbatim JS `bind:value` keystrokes skip Fabric round-trips. */
const nativeInputEcho = new WeakMap<State, { text: string; count: number }>();
type UiDriveRecord = { rawKey: unknown; entries: readonly UiStyleEntry[]; handle: UiDriveAttachment | null; retries: number };
const uiDriveRecords = new WeakMap<State, UiDriveRecord>();
const pendingUiDrives = new Set<State>();
let uiDriveCount = 0;

function extractNodeUiEntries(node: NativeNode): { rawKey: unknown; entries: readonly UiStyleEntry[] } | null {
  const peek = node.peekProps();
  const drive = peek.nativeUiDrive;
  const uiStyle = peek.nativeUiStyle;
  const nativeStyle = peek.nativeStyle;
  const legacyStyle = peek.nativeProps && typeof peek.nativeProps === "object" ? (peek.nativeProps as Record<string, unknown>).style : undefined;
  const plain = peek.style !== undefined ? peek.style : legacyStyle;
  let hasAny = drive !== undefined || uiStyle !== undefined;
  if (!hasAny && nativeStyle !== undefined && hasUiSignal(nativeStyle)) hasAny = true;
  if (!hasAny && plain !== undefined && hasUiSignal(plain)) hasAny = true;
  if (!hasAny) return null;
  const entries: UiStyleEntry[] = [];
  if (uiStyle !== undefined) entries.push(...extractUiStyle(uiStyle).entries);
  else if (nativeStyle !== undefined && hasUiSignal(nativeStyle)) entries.push(...extractUiStyle(nativeStyle).entries);
  else if (plain !== undefined && hasUiSignal(plain)) entries.push(...extractUiStyle(plain).entries);
  if (drive !== undefined) entries.push(...extractUiStyle(drive).entries);
  if (entries.length === 0) return null;
  const rawKey = drive ?? uiStyle ?? nativeStyle ?? plain;
  return { rawKey, entries };
}

function sameUiEntries(a: readonly UiStyleEntry[], b: readonly UiStyleEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.property !== b[i]!.property || a[i]!.signal !== b[i]!.signal) return false;
  }
  return true;
}

function disposeUiDrive(own: State): void {
  const prev = uiDriveRecords.get(own);
  if (!prev) return;
  prev.handle?.dispose();
  uiDriveRecords.delete(own);
  pendingUiDrives.delete(own);
  uiDriveCount--;
}

function syncUiDrive(own: State, node: NativeNode): boolean {
  const extracted = extractNodeUiEntries(node);
  const existing = uiDriveRecords.get(own);
  if (!extracted) {
    if (existing) disposeUiDrive(own);
    return false;
  }
  if (existing && (existing.rawKey === extracted.rawKey || sameUiEntries(existing.entries, extracted.entries))) {
    return true;
  }
  if (existing) {
    existing.handle?.dispose();
    existing.rawKey = extracted.rawKey;
    existing.entries = extracted.entries;
    existing.handle = null;
    existing.retries = 0;
  } else {
    uiDriveRecords.set(own, { rawKey: extracted.rawKey, entries: extracted.entries, handle: null, retries: 0 });
    uiDriveCount++;
  }
  pendingUiDrives.add(own);
  return true;
}

function flushPendingUiDrives(): void {
  if (pendingUiDrives.size === 0) return;
  const batch = [...pendingUiDrives];
  pendingUiDrives.clear();
  for (let i = 0; i < batch.length; i++) {
    const own = batch[i]!;
    if ((own.flags & F_DEAD) !== 0) {
      disposeUiDrive(own);
      continue;
    }
    const rec = uiDriveRecords.get(own);
    if (!rec) continue;
    rec.handle?.dispose();
    const attachment = attachUiEntries(own.tag, rec.entries);
    rec.handle = attachment;
    if (!attachment.resolvedAll && rec.retries < 2) {
      rec.retries++;
      queueMicrotask(() => {
        if ((own.flags & F_DEAD) !== 0 || uiDriveRecords.get(own) !== rec) return;
        pendingUiDrives.add(own);
        flushPendingUiDrives();
      });
    }
  }
}
type NativeInteractiveEntry = { active: Int32Array | null; focus: Int32Array | null; focusActive: Int32Array | null; disabled: boolean };
const nativeInteractiveCache = new WeakMap<State, NativeInteractiveEntry>();
const pendingInteractive: Array<{ tag: number; active: Int32Array | null; focus: Int32Array | null; focusActive: Int32Array | null; disabled: boolean }> = [];
const visualBatch = new VisualBatchWriter();
const displayedPropsOf = (own: State): Record<string, unknown> => ((own.flags & F_VISUAL_AHEAD) !== 0 ? (visualAhead.get(own) ?? own.props) : own.props);
function flushVisualChunk(buf: Int32Array, count: number): void { engineModule?.flushVisualBatch?.(buf, count); }
function flushPendingInteractive(): void {
  if (pendingInteractive.length === 0) return;
  const send = engineModule?.setInteractiveState;
  for (let i = 0; i < pendingInteractive.length; i++) {
    const item = pendingInteractive[i]!;
    send?.(item.tag, item.active, item.focus, item.focusActive, item.disabled);
  }
  pendingInteractive.length = 0;
}
/** The foreign components the engine was told about: its mounting delegate must know a component's name before the first node of it is committed. */
const foreignNames = new Set<string>();
function registerForeign(viewName: string): void {
  if (foreignNames.has(viewName)) return;
  foreignNames.add(viewName);
  if (engineInstalled) engineModule?.registerForeign?.(viewName);
}
let engineTried = false;
let directRuntime: DirectRuntimeController | null = null;
const stats = { flushes: 0, lastFlushMs: 0, lastCreated: 0, lastCloned: 0, lastCompleted: 0, payloadMs: 0, createMs: 0, appendMs: 0, completeMs: 0 };
/** When `globalThis.__svelteFabricProfile` is set, each flush also records time spent in payload building and in each binding call. */
const profiling = () => (globalThis as { __svelteFabricProfile?: boolean }).__svelteFabricProfile === true;
let profile = false;
const now = () => performance.now();

/** Timings of the most recent flush, for the lab; also published on `globalThis.__svelteFabric` so app code needs no import. */
/** iOS's navigation module (`native/svelte-core/ios/navigation`): keeps the router's state for the next start of the process and gives it back once. Android has the engine module's `saveNavigation` and `initialProps` instead. */
type NavigationHost = { save?: (json: string, update: string | null) => void; restore?: () => unknown; restored?: (outcome: string, reason: string) => void };
let navigationHost: NavigationHost | null | undefined;
/** Looks up the Direct Engine Expo module once (`SvelteDirect` on iOS, `SvelteEngine` on Android). */
let engineProbe: object | null | undefined;
function probeEngine(): object | null {
  if (engineProbe === undefined) {
    engineProbe = Platform.OS === "ios"
      ? (requireOptionalNativeModule<object>("SvelteDirect") ?? requireOptionalNativeModule<object>("SvelteEngine"))
      : requireOptionalNativeModule<object>("SvelteEngine");
  }
  return engineProbe;
}
function navigationModule(): NavigationHost | null {
  if (navigationHost === undefined) {
    navigationHost = requireOptionalNativeModule<object>("SvelteEngine")
      ? null
      : requireOptionalNativeModule<NavigationHost>("SvelteNavigation");
  }
  return navigationHost;
}
/** Hands the root router's navigation state to the host, which keeps it for a restart of the process (Android: the Activity's saved instance state; iOS: a file it writes when the app goes to the background). Nothing happens without either module. */
export function saveNavigation(json: string): void { engineModule?.saveNavigation?.(json); navigationModule()?.save?.(json, runningUpdate()); }
/** The id of the OTA update this process runs, lowercase, as `updateId` of the updates module reads it; null for the embedded bundle and for a build without that module. Kept with every saved state: a state of another update is not restored. */
let updateIdOfProcess: string | null | undefined;
function runningUpdate(): string | null {
  if (updateIdOfProcess === undefined) {
    const id = requireOptionalNativeModule<{ updateId?: string | null }>("SvelteUpdates")?.updateId;
    updateIdOfProcess = typeof id === "string" && id !== "" ? id.toLowerCase() : null;
  }
  return updateIdOfProcess;
}
/**
 * The state the previous process left, when the host keeps it in its own way (iOS) and not in `initialProps.navigation` (Android): the JSON of a
 * record that is fresh and that the router can read (`freshNavigation`: the system's say, the build, the attempts, the age), once. A record that is not used is
 * cleared at once, the host being told why; one that is used is cleared by `navigationAdopted` when the surface has started, with what the router did with it.
 * Restoring is best effort: a host that throws leaves the app on its first screen.
 */
export function hostNavigation(): string | undefined {
  try {
    const module = navigationModule();
    if (!module?.restore) return undefined;
    const verdict = freshNavigation(module.restore(), Date.now(), undefined, runningUpdate());
    if ("json" in verdict) return verdict.json;
    if (verdict.dropped === "none") return undefined;
    console.info(`[Svelte navigation] the saved state was not restored: ${verdict.dropped}`);
    module.restored?.("dropped", droppedReasons[verdict.dropped]);
  } catch (error) {
    console.warn("[Svelte navigation] the host could not give the saved state back", error);
  }
  return undefined;
}
/**
 * The surface started with the state `hostNavigation` gave it: the host can forget it (a start that dies before this is counted, and a state that failed twice is
 * dropped) and write down what the root router made of it (`adoption`, which it left in `hmrState()`): `restored` when it took the state, `dropped` with its reason
 * when it refused it (a route that is gone) or when no router asked for it.
 */
export function navigationAdopted(adoption: Adoption | undefined): void {
  const [outcome, reason] = adoption === undefined ? ["dropped", "no router took the saved state"]
    : "restored" in adoption ? ["restored", "the router adopted the saved state"]
    : ["dropped", `the router rejected the saved state: ${adoption.rejected}`];
  if (outcome === "dropped") console.info(`[Svelte navigation] ${reason}`);
  try { navigationModule()?.restored?.(outcome, reason); } catch (error) { console.warn("[Svelte navigation] the host could not forget the saved state", error); }
}
/** Whether the host's window went away because the user left (Back, a swipe from Recents) and not because it is being recreated: Android's `Activity.isFinishing`. */
export function hostFinishing(): boolean { return engineModule?.finishing?.() === true; }
export function fabricStats() { return { ...stats, waiting: waiting.length, engineInstalled, directEngine: directRuntime !== null, direct: directRuntime?.stats() ?? null, animationLoaded: animation !== null, gesturesLoaded: gestures !== null, gestures: gestures?.stats() ?? null }; }
/**
 * Spike instrumentation: the cost of the Fabric binding itself, per call, measured without Svelte.
 * Nodes created here are never committed; they are released when garbage collected.
 */
export function microbench(count = 900): Record<string, number> | null {
  const root = roots.values().next().value;
  if (!binding || !root) return null;
  const rootTag = root.rootTag;
  const viewConfigOfView = viewConfig("RCTView");
  const viewConfigOfText = viewConfig("RCTText");
  const style = { padding: 10, borderRadius: 8, backgroundColor: "#ffffff" };
  const textStyle = { fontSize: 14, color: "#191b1e" };
  const viewPayload = createPayload({ style }, viewConfigOfView) ?? {};
  const textPayload = createPayload({ style: textStyle }, viewConfigOfText) ?? {};
  const handle = {};
  let tag = 1_000_000;
  const nextTag = () => { tag += 2; return tag; };
  const perCall = (run: () => void): number => { const t0 = now(); run(); return Math.round(((now() - t0) * 1000) / count * 100) / 100; };
  const result: Record<string, number> = {};
  result.crossingUs = perCall(() => { for (let i = 0; i < count; i++) binding.createChildSet(rootTag); });
  result.payloadViewUs = perCall(() => { for (let i = 0; i < count; i++) createPayload({ style }, viewConfigOfView); });
  result.createViewEmptyUs = perCall(() => { for (let i = 0; i < count; i++) binding.createNode(nextTag(), "RCTView", rootTag, {}, handle); });
  result.createViewStyledUs = perCall(() => { for (let i = 0; i < count; i++) binding.createNode(nextTag(), "RCTView", rootTag, viewPayload, handle); });
  result.createTextUs = perCall(() => { for (let i = 0; i < count; i++) binding.createNode(nextTag(), "RCTText", rootTag, textPayload, handle); });
  result.createRawTextUs = perCall(() => { for (let i = 0; i < count; i++) binding.createNode(nextTag(), "RCTRawText", rootTag, { text: `Row ${i}` }, handle); });
  const parent = binding.createNode(nextTag(), "RCTView", rootTag, viewPayload, handle);
  const children: FabricNode[] = [];
  for (let i = 0; i < count; i++) children.push(binding.createNode(nextTag(), "RCTView", rootTag, viewPayload, handle));
  result.appendUs = perCall(() => { for (let i = 0; i < count; i++) binding.appendChild(parent, children[i]); });
  result.cloneChildrenUs = perCall(() => { for (let i = 0; i < count; i++) binding.cloneNodeWithNewChildren(children[i]); });
  result.clonePropsUs = perCall(() => { for (let i = 0; i < count; i++) binding.cloneNodeWithNewProps(children[i], textPayload); });
  result.count = count;
  return result;
}
(globalThis as { __svelteFabric?: { stats: typeof fabricStats; microbench: typeof microbench; engine: boolean; directEngine?: boolean } }).__svelteFabric = { stats: fabricStats, microbench, engine: false, directEngine: false };

function allocateTag(): number {
  const tag = nextTag;
  nextTag += 2;
  return tag;
}

function state(node: NativeNode, viewName: string): State {
  let current = stateOf(node);
  if (!current) {
    current = {
      tag: allocateTag(),
      viewName,
      node: null,
      props: {},
      handlers: {},
      propsDirty: true,
      flags: F_CHILDREN_DIRTY,
      content: null,
      ref: undefined,
      eventCount: 0,
      clampLines: undefined,
      clampMode: undefined,
      declares: undefined,
      declaredFor: undefined,
      textStyle: undefined,
      ink: undefined,
      run: undefined,
    };
    node.hostState = current;
  }
  return current;
}

const baseStyles = new Map<string, Record<string, unknown> | null>();
const monospace = () => (Platform.OS === "ios" ? "Menlo" : "monospace");
const HEADING_SCALE: Record<string, number> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67 };
/**
 * What an element looks like until its class or style says otherwise (`nativeBase`, `lower-html.ts`), as a browser's own style sheet has it: an `<hr>` is a hairline across the
 * width of its parent in the grey of a separator, with a margin above and below; `b` is bold, `em` italic, `u` underlined, `code` monospace, `h1` to `h6` bold at their sizes
 * (`fontScale`: a factor of the font size the element inherits, `text-inherit.ts`) and so on. `a` has no default: its color is the app's to give.
 */
function baseStyle(token: string): Record<string, unknown> | null {
  let style = baseStyles.get(token);
  if (style !== undefined) return style;
  switch (token) {
    case "hairline": style = { height: Math.max(pixelRatio().roundToNearestPixel(0.4), 1 / pixelRatio().get()), backgroundColor: "#c7c7cc", marginVertical: 8 }; break;
    case "b": case "strong": style = { fontWeight: "700" }; break;
    case "em": case "i": case "cite": case "dfn": case "var": style = { fontStyle: "italic" }; break;
    case "u": case "ins": style = { textDecorationLine: "underline" }; break;
    case "s": case "del": style = { textDecorationLine: "line-through" }; break;
    case "code": case "kbd": case "samp": case "pre": style = { fontFamily: monospace() }; break;
    case "small": style = { fontScale: 0.8 }; break;
    case "sub": case "sup": style = { fontScale: 0.75 }; break;
    case "mark": style = { backgroundColor: "#ffff00", color: "#000000" }; break;
    default: style = Object.hasOwn(HEADING_SCALE, token) ? { fontWeight: "700", fontScale: HEADING_SCALE[token] } : null;
  }
  baseStyles.set(token, style);
  return style;
}
let spanAnimationWarned = false;
function warnSpanAnimation(): void {
  if (spanAnimationWarned || typeof __DEV__ === "undefined" || !__DEV__) return;
  spanAnimationWarned = true;
  console.warn("[Svelte transitions] a transition or animate: on text inside a text (a span, <b>, <a> in a paragraph) is not drawn: React Native draws it as part of the paragraph. It runs its length, and the node goes when its outro ends. Put it on the element that holds the paragraph.");
}
/** The element's attributes as React Native props (see `mergeHostProps`), with each listener registered on the node as its `on…` handler. */
function nativeProps(node: NativeNode, view = true): Record<string, unknown> {
  const own = node.peekProps();
  const props = mergeHostProps(typeof own.nativeBase === "string" ? { ...own, nativeBase: baseStyle(own.nativeBase) } : own);
  // What Svelte's transitions and `animate:` wrote to `node.style`, and the worklet that draws their animations (`transitions.ts`). A span of a text has no view of its own for the worklet to
  // write to (React Native draws it as part of the paragraph): its animations run their length, and nothing is drawn. When the span becomes a text of its own it gets the worklet then.
  if (node.dom !== null) {
    if (node.dom.inline !== null) applyInlineStyle(props, node.dom.inline);
    if (node.dom.animation !== null) {
      if (view) loadTransitions().injectAnimations(node, props);
      else warnSpanAnimation();
    }
  }
  if (node.listeners.size > 0) for (const type of node.listeners.keys()) props[`on${type[0]?.toUpperCase()}${type.slice(1)}`] = node.dispatcher(type);
  return props;
}

/** What was asked of a handle before its view was on the screen (`measure`, `focus`, ...), of all of them in the order it was asked: done after the flush that puts the view there (`drainQueues`). */
let waiting: { current: State; operation: () => void }[] = [];
/** The states made in the flush that is under way, and given their handle in it (`build`): the handle is asked for things in its `ref` callback, before the commit. */
const uncommitted = new Set<State>();
/** What a handle is: an object of its own kind, not a plain one, so Svelte's `$state` does not wrap it in a proxy when it is bound (`bind:this={els[i]}`): the variable holds the very handle. */
const handlePrototype = Object.create(Object.prototype) as object;

/**
 * `ref` for a Fabric element: the shadow node handle is read at call time, so it is always the latest committed clone. The handle is given when the element is made (`earlyRef`),
 * before there is a view: what is asked of it until then (`focus()` in `onMount`, a measurement) waits, in order, and is done as soon as the view is on the screen.
 */
export type { HostResizeRect };
const handleTargets = new WeakMap<object, { current: State; node: NativeNode | null }>();
const resizeSubscribers = new Map<State, Set<HostResizeListener>>();

/**
 * Subscribes a `ResizeObserver` callback directly to a `HostHandle` (or `NativeNode`) layout stream with zero
 * overhead on unobserved views. Returns an unsubscribe function.
 */
export function observeHostResize(target: unknown, listener: HostResizeListener): () => void {
  if (!target || typeof target !== "object") return () => {};
  const mapped = handleTargets.get(target);
  const targetState = mapped ? undefined : stateOf(target as NativeNode);
  const current = mapped?.current ?? targetState;
  const node = mapped?.node ?? (targetState ? (target as NativeNode) : null);
  if (!current) return () => {};
  let set = resizeSubscribers.get(current);
  const first = !set;
  if (!set) {
    set = new Set();
    resizeSubscribers.set(current, set);
  }
  set.add(listener);
  if (first && node && (current.flags & F_DEAD) === 0) onInvalidate(node, "props");
  // Emit initial measurement synchronously when the node already has a non-empty layout box.
  if (node) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      listener({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    }
  }
  return () => {
    const currentSet = resizeSubscribers.get(current);
    if (!currentSet) return;
    currentSet.delete(listener);
    if (currentSet.size === 0) {
      resizeSubscribers.delete(current);
      if (node && (current.flags & F_DEAD) === 0) onInvalidate(node, "props");
    }
  };
}
registerHostResizeObserver(observeHostResize);

function handleFor(current: State, node: NativeNode | null = null): HostHandle {
  const later = (operation: () => void): void => {
    if (current.node && (current.flags & F_UNCOMMITTED) === 0) operation();
    // The element is gone: no view is coming for it.
    else if ((current.flags & F_DEAD) === 0) waiting.push({ current, operation });
  };
  const handle = Object.create(handlePrototype) as HostHandle;
  handleTargets.set(handle, { current, node });
  const internalHandle = () => {
    if (!current.node && !flushing && node) flushHostNode(node);
    return { stateNode: { node: current.node, canonical: { publicInstance: handle } } };
  };
  const readRect = () => node ? node.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) } as DOMRectReadOnly;
  // The tag is the element's now, not the one it had when the handle was made: an element that is made again (`remake`) has another, and the handle it gave out still reaches it.
  Object.defineProperty(handle, "tag", { get: () => current.tag, enumerable: true });
  Object.defineProperty(handle, "_nativeTag", { get: () => current.tag, enumerable: false });
  Object.defineProperty(handle, "__nativeTag", { get: () => current.tag, enumerable: false });
  Object.defineProperty(handle, "_internalInstanceHandle", { get: internalHandle, enumerable: false });
  Object.defineProperty(handle, "__internalInstanceHandle", { get: internalHandle, enumerable: false });
  return Object.assign(handle, {
    position: () => {
      const path: number[] = [];
      for (let at = node; at?.parent; at = at.parent) {
        let index = 0;
        for (let before = at.previousSibling; before; before = before.previousSibling) index++;
        path.push(index);
      }
      return path.reverse();
    },
    measure: (callback: Parameters<HostHandle["measure"]>[0]) => { later(() => { if (current.node) binding?.measure?.(current.node, callback); }); },
    measureInWindow: (callback: Parameters<HostHandle["measureInWindow"]>[0]) => { later(() => { if (current.node) binding?.measureInWindow?.(current.node, callback); }); },
    measureLayout: (relativeTo: unknown, onSuccess: (x: number, y: number, width: number, height: number) => void, onFail?: () => void) => {
      later(() => {
        const fail = onFail ?? (() => {});
        const target = relativeTo as {
          __internalInstanceHandle?: { stateNode?: { node?: FabricNode | null } };
          _internalInstanceHandle?: { stateNode?: { node?: FabricNode | null } };
        } | null;
        const targetNode = target?.__internalInstanceHandle?.stateNode?.node ?? target?._internalInstanceHandle?.stateNode?.node ?? null;
        if (current.node && targetNode && binding?.measureLayout) {
          binding.measureLayout(current.node, targetNode, fail, onSuccess);
          return;
        }
        if (current.node && binding?.measureInWindow) {
          binding.measureInWindow(current.node, (x, y, width, height) => {
            if (targetNode && binding?.measureInWindow) {
              binding.measureInWindow(targetNode, (rx, ry) => onSuccess(x - rx, y - ry, width, height));
            } else {
              onSuccess(x, y, width, height);
            }
          });
          return;
        }
        fail();
      });
    },
    getBoundingClientRect: readRect,
    unstable_getBoundingClientRect: readRect,
    getTextLayout: () => (current.node && binding?.getTextLayout ? binding.getTextLayout(current.node) : undefined),
    // Engine views take their commands from the engine; a foreign view's view is React Native's, so its commands go through Fabric.
    dispatchCommand: (name: string, args: unknown[] = []) => {
      later(() => {
        if ((current.flags & F_FOREIGN) === 0 && engineInstalled && engineModule?.dispatchCommand) engineModule.dispatchCommand(current.tag, name, args);
        else if (current.node) binding?.dispatchCommand?.(current.node, name, args);
      });
    },
    scrollTo(options?: { x?: number; y?: number; animated?: boolean } | number, deprecatedY?: number, deprecatedAnimated?: boolean) {
      const spec = typeof options === "number" ? { x: options, y: deprecatedY, animated: deprecatedAnimated } : options ?? {};
      this.dispatchCommand("scrollTo", [spec.x ?? 0, spec.y ?? 0, spec.animated !== false]);
    },
    scrollToEnd(options?: { animated?: boolean }) { this.dispatchCommand("scrollToEnd", [options?.animated !== false]); },
    focus() { this.dispatchCommand("focus"); },
    blur() { this.dispatchCommand("blur"); },
    isFocused() { return (current.flags & (F_DEAD | F_FOCUSED)) === F_FOCUSED; },
    setSelection(start: number, end: number) { this.dispatchCommand("setTextAndSelection", [current.eventCount, null, start, end]); },
    setNativeProps(props: Record<string, unknown>) {
      later(() => {
        if ((current.flags & F_FOREIGN) === 0 && engineInstalled && engineModule?.setNativeProps) engineModule.setNativeProps(current.tag, engineNativeProps(props, android() ? "android" : "ios"));
        else if (current.node) binding?.setNativeProps?.(current.node, props);
      });
    },
  });
}

/** What was asked of a handle before its view existed, now that the flush has put the views on the screen, in the order it was asked (of different handles too). What is asked of a view that is not built yet waits for a later flush. */
function drainQueues(): void {
  for (const made of uncommitted) made.flags &= ~F_UNCOMMITTED;
  uncommitted.clear();
  const asked = waiting;
  waiting = [];
  for (const entry of asked) {
    if (entry.current.node) entry.operation();
    else if ((entry.current.flags & F_DEAD) === 0) waiting.push(entry);
  }
  flushPendingUiDrives();
}

function normalizeContentFit(contentFit: unknown): string | undefined {
  if (contentFit === "fill") return "stretch";
  if (contentFit === "none") return "center";
  if (contentFit === "scale-down") return "contain";
  if (contentFit === "cover" || contentFit === "contain") return contentFit;
  return undefined;
}

/**
 * The `source` array and default style React Native's Image.android.js builds for the native image, with its `width` and `height` (the size of an image with no style of its
 * own, under the style) and `alt` (its label, and it makes the image an accessibility element), which an HTML `<img>` writes.
 */
function imageProps(props: Record<string, unknown>): Record<string, unknown> {
  const { width, height, alt, contentFit, ...rest } = props;
  const rawSource = typeof props.source === "string" ? { uri: props.source } : props.source;
  const resolved = Array.isArray(rawSource)
    ? rawSource.map((item) => resolveSourceObject(typeof item === "string" ? { uri: item } : item))
    : [resolveAssetSource(resolveSourceObject(rawSource) as never) ?? { uri: "" }];
  const first = (resolved[0] ?? {}) as { width?: number; height?: number };
  const next: Record<string, unknown> = { ...rest, source: resolved, style: [resolved.length === 1 && { width: first.width ?? width, height: first.height ?? height }, { overflow: "hidden" }, props.style] };
  if (next.resizeMode === undefined && contentFit !== undefined) {
    const mapped = normalizeContentFit(contentFit);
    if (mapped !== undefined) next.resizeMode = mapped;
  }
  if (alt != null) {
    next.accessibilityLabel ??= alt;
    next.accessible = true;
  }
  if (props.onLoadStart || props.onLoad || props.onLoadEnd || props.onError) next.shouldNotifyLoadEvents = true;
  return next;
}

let labelledByWarned = false;
/** The Android engine does not read `accessibilityLabelledBy` (SPEC.md, "Accessibility props": not ported), so `aria-labelledby` gives its element no label there: development says so, once. */
function warnLabelledBy(): void {
  labelledByWarned = true;
  if (typeof __DEV__ !== "undefined" && __DEV__) console.warn("[Svelte accessibility] `aria-labelledby` / `accessibilityLabelledBy` is ignored by the Android engine: the element gets no label from the nodes it names. Give it an `aria-label` (or `accessibilityLabel`).");
}

/** Splits a primitive's attributes into React Native props (functions become `true`, as React does) and event handlers. */
const scrollBaseVertical = { flexGrow: 1, flexShrink: 1, flexDirection: "column", overflow: "scroll" };
const scrollBaseHorizontal = { flexGrow: 1, flexShrink: 1, flexDirection: "row", overflow: "scroll" };

function splitProps(attributes: Record<string, unknown>, into: State, navigation = false, node?: NativeNode): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const handlers: Record<string, Handler> = {};
  const textInput = isTextInputView(into.viewName);
  let aria = false;
  for (const key in attributes) {
    const value = attributes[key];
    if (key === "ref" || key === "contentContainerStyle" || key === "nativeDisabled" || key === "nativeReadOnly") continue;
    if (value === undefined) continue;
    if (typeof value === "function" && key.startsWith("on")) { handlers[key] = value as Handler; props[key] = true; }
    else if (textInput && key === "value") props.text = value; // the native text input prop is `text`, as React Native's TextInput passes it
    else { props[key] = value; if (isAriaKey(key)) aria = true; }
  }
  // `aria-*` is an alias React Native resolves in `View.js`, which a Svelte host has no part of (accessibility.ts); a foreign view's props are its own.
  if (aria && (into.flags & F_FOREIGN) === 0) applyAriaProps(props);
  if (!labelledByWarned && engineInstalled && (into.flags & F_FOREIGN) === 0 && props.accessibilityLabelledBy !== undefined) warnLabelledBy();
  if (textInput) props.mostRecentEventCount = into.eventCount;
  // React Native's ScrollView merges this under the caller's style. `overflow: scroll` is what makes Yoga lay the content
  // out at its own height; without it a `flexGrow: 1` content container took the viewport's height and nothing scrolled.
  // `flexShrink: 1` keeps the scroll view inside its parent: with Yoga's FixFlexBasisFitContent (on in React Native) a
  // container child's flex basis is its content height, and only shrink brings it back to the viewport. Done here, not
  // in ScrollView.svelte: the lowering rewrites `<ScrollView>` to `<native-scroll>` at compile time, so the component
  // never runs for lowered call sites.
  if (into.viewName === "RCTScrollView") props.style = [attributes.horizontal === true ? scrollBaseHorizontal : scrollBaseVertical, props.style];
  // A pressable node listens for `click`: Fabric's view props carry the event, and the Android engine makes the view
  // clickable for accessibility services, whose activation comes back as `click` (see `responder.click`).
  // On iOS a view is not an accessibility element unless it says so. React Native's Text sets `accessible` (a block of text is
  // read by VoiceOver) and so does its Pressable (a button is a button with a label of its own); the lowered tags and the
  // components that bypass them must do the same, unless the caller says `accessible={false}`.
  if (Platform.OS === "ios" && props.accessible === undefined && into.viewName === "RCTText") props.accessible = true;
  // React Native's Text sends `ellipsizeMode: "tail"` when the caller gives none, and the native side depends on it: Fabric measures a paragraph with
  // the C++ default, `clip`, while Android's text view draws with its own, `END`. With `numberOfLines` and no mode, a text too long for its lines was
  // measured at its line count and drawn on more, over whatever came below it (the Web APIs screen's SHA-256 line, 14 Nov 2026).
  if (into.viewName === "RCTText") {
    // Walk past transparent zero-view `native-slot` wrappers so clamped HTML parents propagate `clampLines`/`clampMode`.
    let clampParent = node?.parent ?? null;
    while (clampParent && clampParent.kind === "element" && clampParent.name === "native-slot") clampParent = clampParent.parent;
    const parentState = clampParent && isHtmlView(clampParent) ? stateOf(clampParent) : null;
    if (props.numberOfLines === undefined) {
      const fromStyle = styleValue(props.style, "numberOfLines") ?? parentState?.clampLines;
      if (typeof fromStyle === "number" && fromStyle > 0) props.numberOfLines = fromStyle;
    }
    if (props.ellipsizeMode === undefined) {
      const fromStyle = styleValue(props.style, "ellipsizeMode") ?? parentState?.clampMode;
      props.ellipsizeMode = typeof fromStyle === "string" ? fromStyle : "tail";
    }
  }
  if (textInput && props.placeholderTextColor === undefined) {
    const fromStyle = styleValue(props.style, "placeholderTextColor");
    if (typeof fromStyle === "string") props.placeholderTextColor = fromStyle;
  }
  // A navigation tag's `onPress` is the engine's own event (the toolbar's `topPress { key, index }`), not a responder
  // handler: it must neither make the node clickable and an accessibility element nor start Pressability on it.
  // Only interactive pressables (`native-pressable` or nodes carrying a press handler) attach Pressability for `active:` so decorative `<div>`s never steal taps.
  let wantsPress = (into.flags & F_HAS_ACTIVE) !== 0 && node?.name === "native-pressable" && !navigation;
  for (let index = 0; index < pressHandlerNames.length && !navigation && !wantsPress; index++) {
    if (handlers[pressHandlerNames[index] as string]) wantsPress = true;
  }
  if (wantsPress) {
    props.onClick = true;
    if (Platform.OS === "ios" && props.accessible === undefined) props.accessible = true;
  }
  if (into.viewName === "AndroidProgressBar") {
    // React Native's ActivityIndicator always sends these; the native measure path dereferences `styleAttr`.
    props.styleAttr = props.styleAttr ?? (props.size === "large" ? "Large" : "Normal");
    props.indeterminate = props.indeterminate ?? true;
    props.animating = props.animating ?? true;
    // React Native gives the indicator a fixed size style, so Yoga never calls the Java measure path (which crashes without state).
    const dimension = props.size === "large" ? 36 : 20;
    props.style = [props.style, { width: dimension, height: dimension }];
  }
  into.handlers = handlers;
  return props;
}

const isTextInputView = (viewName: string) => viewName === "AndroidTextInput" || viewName === "RCTSinglelineTextInputView" || viewName === "RCTMultilineTextInputView";

/** The light or dark mode the default text colour follows (`withInk`): read the first time a text needs it, then kept by a listener. */
let inkScheme: Scheme | null = null;
const inkStyles = new Map<Scheme, { color: string }>();

function schemeNow(): Scheme {
  const override = getColorSchemeOverride();
  if (override !== null) return override;
  return appearance().getColorScheme() === "dark" ? "dark" : "light";
}

/**
 * The mode, listening for it the first time it is asked. When it changes, every text of every surface that has the default colour is built again: the trees are walked, so a text
 * that is gone is not held, and one parked outside the tree is built again by `build` when it comes back (`State.ink`).
 */
function currentInkScheme(): Scheme {
  if (inkScheme === null) {
    inkScheme = schemeNow();
    const syncInk = () => {
      const next = schemeNow();
      if (next === inkScheme) return;
      inkScheme = next;
      for (const root of roots.values()) invalidateInk(root.node);
    };
    appearance().addChangeListener(syncInk);
    onColorSchemeOverride(syncInk);
  }
  return inkScheme;
}

function invalidateInk(top: NativeNode): void {
  const pending = [top];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const own = stateOf(node);
    if (own?.ink !== undefined) onInvalidate(node, "props");
    // The text of a run (`buildRun`) is no child of the element: its children are built again, and the run with them.
    if (own && (own.flags & F_INK_RUNS) !== 0) onInvalidate(node, "children");
    for (let child = node.firstChild; child; child = child.nextSibling) pending.push(child);
  }
}

/**
 * A text (the paragraph: a span takes its colour from it) or a text input left with no colour by its style, its class and the HTML elements above it is drawn in the system's text
 * colour of the app's light or dark mode (`system-colors.ts`). React Native draws it black in both modes, so it vanished on a dark screen. The colour goes after the text's own style,
 * since it is added only when that style leaves none: `{ color: undefined }` after a colour leaves none too, as React Native flattens a style.
 */
function withInk(node: NativeNode, current: State, props: Record<string, unknown>): void {
  if (styleValue(props.style, "color") != null) {
    current.ink = undefined;
    return;
  }
  const scheme = currentInkScheme();
  let ink = inkStyles.get(scheme);
  if (!ink) {
    ink = { color: textColor(scheme, Platform.OS) };
    inkStyles.set(scheme, ink);
  }
  props.style = props.style === undefined || props.style === null ? ink : [props.style, ink];
  current.ink = scheme;
  if (runTexts.has(node) && node.parent) {
    const owner = stateOf(node.parent);
    if (owner) owner.flags |= F_INK_RUNS;
  }
}

function isText(node: NativeNode): boolean { return node.name === "native-text"; }

/**
 * The text that is all of [node]'s content, when it is: what a span of a foreign text component takes as its `content` (`foreign-text.ts`). Comments
 * and the empty strings Svelte leaves where a block starts are not content; an empty string alone is (`<TSpan>{""}</TSpan>` has an empty `content`).
 */
function loneText(node: NativeNode): NativeNode | null {
  let only: NativeNode | null = null;
  let empty: NativeNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.kind === "comment") continue;
    if (child.kind === "text" && child.textValue === "") { empty ??= child; continue; }
    if (only) return null;
    only = child;
  }
  if (only) return only.kind === "text" ? only : null;
  return empty;
}

/** A string inside a foreign text component, built as the span the library makes of it (`foreign-text.ts`). */
function buildSpan(child: NativeNode, rootTag: number, text: ForeignText): FabricNode {
  if (!binding) throw new Error("nativeFabricUIManager is not installed");
  const { viewName, props } = text.span(child.textValue);
  registerForeign(viewName);
  const current = state(child, viewName);
  current.flags |= F_FOREIGN;
  const config = viewConfig(viewName);
  if (!current.node) {
    current.node = binding.createNode(current.tag, viewName, rootTag, createPayload(props, config), child);
    stats.lastCreated++;
  } else if (current.propsDirty) {
    const payload = diffPayload(current.props, props, config);
    if (payload) { current.node = binding.cloneNodeWithNewProps(current.node, payload); stats.lastCloned++; }
  }
  current.props = props;
  current.propsDirty = false;
  current.flags &= ~F_CHILDREN_DIRTY;
  return current.node;
}

/** One `declares` per view config, not one closure per node: the config it answers for is the same for all of them. A kind defined anew (`defineViewKind`) gives its name a new config, and the entry is made again. */
const declaresByView = new Map<string, { config: object; declares: (key: string) => boolean }>();
function declaresOf(viewName: string, config: ReturnType<typeof viewConfig>): (key: string) => boolean {
  let entry = declaresByView.get(viewName);
  if (entry?.config !== config) {
    entry = { config, declares: (key) => Object.hasOwn(config.attributes, key) };
    declaresByView.set(viewName, entry);
  }
  return entry.declares;
}

/** The text style of the nearest marked element above `node` (the ones between it and the node are not marked: React Native's own views let it through). */
function textStyleAbove(node: NativeNode): TextStyle | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const above = stateOf(parent);
    if (above && (above.flags & F_HTML) !== 0) return above.textStyle;
  }
  return undefined;
}

/**
 * The marked elements below `node` (an element the lowering made from HTML) rebuild: the text style they inherit changed. Between them and `node` the nodes that were built are
 * rebuilt too, to reach them; a marked element that is rebuilt hands the change on to the ones below it when its own text style changes (`inheritTextStyle`).
 */
function markInheritors(node: NativeNode): boolean {
  let found = false;
  const view = isHtmlView(node);
  for (let child = node.firstChild; child; child = child.nextSibling) {
    // The text of a marked view is drawn in a text of its own (`buildRun`), which takes the text style the view has.
    if (child.kind === "text") {
      if (view && !isBlankText(child)) found = true;
      continue;
    }
    if (child.kind !== "element") continue;
    if (child.name === "native-slot") {
      if (markInheritors(child)) found = true;
      continue;
    }
    const own = stateOf(child);
    if (!own) continue;
    if ((own.flags & F_HTML) !== 0) {
      own.propsDirty = true;
      found = true;
    } else if (markInheritors(child)) {
      own.flags |= F_CHILDREN_DIRTY;
      found = true;
    }
  }
  return found;
}

/** An element the lowering made from HTML: a `nativeHtml` of `true`, or `"inline"` for the text elements that flow in a line (`span`, `b`, an `<a>` among text, ...). */
const isHtml = (node: NativeNode): boolean => {
  const html = node.getProp("nativeHtml");
  return html !== undefined && html !== false;
};
/** A marked element that draws views and, now, the text that is bare in it: it is drawn in a text of its own (`buildRun`). */
const isViewTag = (node: NativeNode): boolean => node.name === "native-view" || node.name === "native-pressable" || node.name === "native-modal";
const isHtmlView = (node: NativeNode): boolean => isViewTag(node) && isHtml(node);
const isBlankText = (node: NativeNode): boolean => /^[ \t\n\r\f]*$/.test(node.textValue);
/** Bare text, or a text element that flows in a line: what a marked view draws in a text of its own. */
const flowsInLine = (node: NativeNode): boolean => node.kind === "text" || (node.kind === "element" && node.getProp("nativeHtml") === "inline");
/** The style an element has from its class, its own style and its default, which is what its `display` is read from: undefined when it has none, which is most of them. */
function ownStyle(node: NativeNode): unknown {
  const own = node.peekProps();
  if (own.style === undefined && own.nativeStyle === undefined && own.nativeClass === undefined) return undefined;
  return mergeHostProps(own).style;
}

let droppedText = false;
/** Development says once that text outside a `Text` is not drawn: the one thing React Native does not tell you, and the one a missing wrapper looks like. */
function warnDropped(text: string): void {
  if (droppedText || !(typeof __DEV__ !== "undefined" && __DEV__) || isBlankText({ textValue: text } as NativeNode)) return;
  droppedText = true;
  console.warn(`[Expo Svelte] text that is not inside a Text is not drawn: ${JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}...` : text)}. Put it in a Text (an HTML element does it for you: a div, a p, a button).`);
}

const layoutWarned = new WeakSet<NativeNode>();
/** Development says once for a text element that the keys of a flex container do nothing on it: a text draws its own text, and its children are not laid out as items (a `div` is the element for that). */
function warnTextLayout(node: NativeNode, style: unknown): void {
  if (layoutWarned.has(node)) return;
  const keys = flexKeysOf(style);
  if (keys.length === 0) return;
  layoutWarned.add(node);
  console.warn(`[Expo Svelte] ${keys.join(", ")} on a text (a p, h1 to h6, span, or a link among text) does nothing: a text does not lay its children out as flex items. Use a div for flex layout.`);
}

/** The text a run of text and inline elements is drawn in, for each run: one node, kept for as long as the run starts with the same node. It has no place in the tree, but its parent is the marked view, which is where it takes its text style from. */
const implicitTexts = new WeakMap<NativeNode, NativeNode>();
/** The stand-ins `implicitText` made: a run's text, which is no child of the element that holds it. */
const runTexts = new WeakSet<NativeNode>();
function implicitText(first: NativeNode, parent: NativeNode): NativeNode {
  let standIn = implicitTexts.get(first);
  if (!standIn) {
    standIn = new NativeNode("element", "native-text");
    standIn.setProp("nativeHtml", true);
    implicitTexts.set(first, standIn);
    runTexts.add(standIn);
  }
  standIn.parent = parent;
  return standIn;
}

/**
 * The text that is bare in a marked view, and the text elements that flow with it, are one line, as in a browser: a native text of their own holds them (the inline elements are its
 * spans), and its first and last strings lose the whitespace at the edge of the line. A run of nothing but blanks is nothing; a run of one element is that element. This is what draws
 * `<button>{@render children()}</button>` with a string in `children`, which the build cannot see.
 */
function buildRun(parent: NativeNode, members: NativeNode[], rootTag: number, foreign: boolean): FabricNode | null {
  let from = 0;
  let to = members.length;
  while (from < to && (members[from] as NativeNode).kind === "text" && isBlankText(members[from] as NativeNode)) from++;
  while (to > from && (members[to - 1] as NativeNode).kind === "text" && isBlankText(members[to - 1] as NativeNode)) to--;
  if (from === to) return null;
  const items = members.slice(from, to);
  const only = items[0] as NativeNode;
  if (items.length === 1 && only.kind === "element") return build(only, rootTag, false, foreign);
  const standIn = implicitText(only, parent);
  const own = state(standIn, "RCTText");
  // Its own props are worked out each time (the text style it inherits may have changed: a few comparisons, and a clone only if something did). Its children are built again only when the run
  // is not what they were made from: other members, or a member that is not the node it was (an element that was made again) or has something to say.
  own.propsDirty = true;
  if (!own.node || own.run === undefined || own.run.items.length !== items.length || items.some((member, index) => member !== own.run?.items[index] || changedSince(member, own.run.handles[index]))) own.flags |= F_CHILDREN_DIRTY;
  const handle = build(standIn, rootTag, false, foreign, items, { first: only, last: items[items.length - 1] as NativeNode });
  own.run = { items, handles: items.map((member) => stateOf(member)?.node) };
  return handle;
}

/** Whether a member of a run is not the Fabric node the run's text was built with, or has a change to be built. */
function changedSince(member: NativeNode, handle: unknown): boolean {
  const own = stateOf(member);
  return own === null || own.propsDirty || (own.flags & F_CHILDREN_DIRTY) !== 0 || own.node !== handle;
}

type BidiSpan = { prefix?: string; suffix?: string; first?: NativeNode; last?: NativeNode };

function pushReversedChildren(stack: NativeNode[], node: NativeNode): void {
  const rev: NativeNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) rev.push(c);
  for (let i = rev.length - 1; i >= 0; i--) stack.push(rev[i]);
}

function initTextWalkStack(node: NativeNode, only?: readonly NativeNode[]): NativeNode[] {
  const stack: NativeNode[] = [];
  if (only) {
    for (let i = only.length - 1; i >= 0; i--) stack.push(only[i]);
  } else {
    pushReversedChildren(stack, node);
  }
  return stack;
}

/** Collects raw text beneath `node` (or `only` run items) with a hard cap; only invoked for `dir="auto"` or comma-separated `fontFamily` stacks. */
function collectNodeText(node: NativeNode, only?: readonly NativeNode[]): string {
  let out = "";
  const stack = initTextWalkStack(node, only);
  let cur: NativeNode | undefined;
  while (out.length < 4096 && (cur = stack.pop()) !== undefined) {
    if (cur.kind === "text") out += cur.textValue;
    else if (cur.kind === "element") pushReversedChildren(stack, cur);
  }
  return out;
}

/** Finds the first and last non-empty text nodes beneath `node` (or `only`) for Android BiDi mark placement. */
function findTextBounds(node: NativeNode, only?: readonly NativeNode[]): { first?: NativeNode; last?: NativeNode } {
  let first: NativeNode | undefined;
  let last: NativeNode | undefined;
  const stack = initTextWalkStack(node, only);
  let cur: NativeNode | undefined;
  while ((cur = stack.pop()) !== undefined) {
    if (cur.kind === "text") {
      if (cur.textValue !== "") {
        first ??= cur;
        last = cur;
      }
    } else if (cur.kind === "element") {
      pushReversedChildren(stack, cur);
    }
  }
  return { first, last };
}

/** Replaces a comma-separated CSS `fontFamily` fallback stack with the single resolved native font for `text`. */
function replaceFontFamilyInStyle(style: unknown, family: string): unknown {
  if (Array.isArray(style)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < style.length; i++) {
      const item = style[i];
      const next = replaceFontFamilyInStyle(item, family);
      if (next !== item) {
        if (out === undefined) out = style.slice();
        out[i] = next;
      }
    }
    return out ?? style;
  }
  if (style === null || typeof style !== "object") return style;
  const obj = style as Record<string, unknown>;
  if (typeof obj.fontFamily !== "string" || !obj.fontFamily.includes(",")) return style;
  return { ...obj, fontFamily: family };
}

function applyFontFallback(node: NativeNode, current: State, attributes: Record<string, unknown>, viewName: string, only?: readonly NativeNode[]): Record<string, unknown> {
  if (viewName !== "RCTText" && viewName !== "RCTVirtualText" && !isTextInputView(viewName)) return attributes;
  const rawFamily = styleValue(attributes.style, "fontFamily");
  if (typeof rawFamily !== "string" || !rawFamily.includes(",")) return attributes;
  current.flags |= F_TEXT_CONTENT_SENSITIVE;
  const text = isTextInputView(viewName) ? String(attributes.value ?? attributes.placeholder ?? "") : collectNodeText(node, only);
  const picked = resolveFontForText(rawFamily, text);
  const nextStyle = replaceFontFamilyInStyle(attributes.style, picked);
  return nextStyle === attributes.style ? attributes : { ...attributes, style: nextStyle };
}

const DIR_STYLES: Record<"ltr" | "rtl" | "auto", Readonly<Record<string, string>>> = {
  ltr: Object.freeze({ writingDirection: "ltr" }),
  rtl: Object.freeze({ writingDirection: "rtl" }),
  auto: Object.freeze({ writingDirection: "auto" }),
};
const VIEW_DIR_STYLES: Record<"ltr" | "rtl", Readonly<Record<string, string>>> = {
  ltr: Object.freeze({ direction: "ltr", writingDirection: "ltr" }),
  rtl: Object.freeze({ direction: "rtl", writingDirection: "rtl" }),
};

/**
 * An element the lowering made from HTML: its text style (`text-inherit.ts`) is the one of the marked elements above it with its own style over it, a text that is not inside
 * another and an input are drawn with the text style they inherit under their own, and the font-relative values (a unitless `line-height`) are made into dp for the font size
 * the element ends up with. When the text style of the element changes, the marked elements below it are built again.
 */
function inheritTextStyle(
  node: NativeNode,
  current: State,
  attributes: Record<string, unknown>,
  insideText: boolean,
  only?: readonly NativeNode[],
): { attributes: Record<string, unknown>; htmlDir: HtmlDir | undefined; resolvedDir: HtmlDir | undefined } {
  current.flags |= F_HTML;
  // A marked button is disabled for the screen reader too, as React Native's Pressable makes it (the lowering keeps `disabled` as it was written, and so does a spread's).
  if (node.name === "native-pressable" && attributes.disabled !== undefined && attributes["aria-disabled"] === undefined && attributes.accessibilityState === undefined) attributes["aria-disabled"] = Boolean(attributes.disabled);
  const htmlDir = normalizeHtmlDir(attributes.dir);
  let resolvedDir: HtmlDir | undefined;
  if (htmlDir !== undefined) {
    attributes = { ...attributes };
    delete attributes.dir;
    if (htmlDir === "auto") {
      current.flags |= F_TEXT_CONTENT_SENSITIVE;
      resolvedDir = detectFirstStrongDir(collectNodeText(node, only)) ?? "auto";
    } else {
      resolvedDir = htmlDir;
    }
    const dirStyle = isViewTag(node) && (resolvedDir === "ltr" || resolvedDir === "rtl") ? VIEW_DIR_STYLES[resolvedDir] : DIR_STYLES[resolvedDir];
    attributes.style = attributes.style === undefined || attributes.style === null ? dirStyle : [dirStyle, attributes.style];
  }
  const above = textStyleAbove(node);
  const next = textStyleOf(above, attributes.style, current.textStyle);
  const changed = next !== current.textStyle;
  current.textStyle = next;
  if (changed && markInheritors(node)) current.flags |= F_CHILDREN_DIRTY;
  // An HTML-lowered `<svg>` root (`RNSVGSvgView` / `RNSVGSvgViewAndroid`) resolves `currentColor` from its native `color` prop:
  // inherit the enclosing HTML text color (or system ink when none is set) so `<button class="text-primary-foreground"><Mail /></button>` matches web CSS.
  if (node.name === "native-foreign" && (current.viewName === "RNSVGSvgView" || current.viewName === "RNSVGSvgViewAndroid")) {
    const ownColor = attributes.color ?? styleValue(attributes.style, "color");
    if (ownColor == null || ownColor === "currentColor") {
      if (above?.color != null) {
        attributes = { ...attributes, color: above.color };
        current.ink = undefined;
      } else {
        const scheme = currentInkScheme();
        attributes = { ...attributes, color: textColor(scheme, Platform.OS) };
        current.ink = scheme;
      }
    } else {
      current.ink = undefined;
    }
    return { attributes, htmlDir, resolvedDir };
  }
  // A rasterized monochrome SVG icon (`<RasterIcon>`) draws as `<native-image>` with `tintColor`:
  // resolve `tintColor` from own `tintColor`/`color`/CSS `text-*`, else inherited HTML text color, else reactive system ink.
  if (node.name === "native-image" && node.getProp("nativeRasterIcon") === true) {
    const ownColor = attributes.tintColor ?? attributes.color ?? styleValue(attributes.style, "color");
    if (ownColor == null || ownColor === "currentColor") {
      if (above?.color != null) {
        attributes = { ...attributes, tintColor: above.color };
        current.ink = undefined;
      } else {
        const scheme = currentInkScheme();
        attributes = { ...attributes, tintColor: textColor(scheme, Platform.OS) };
        current.ink = scheme;
      }
    } else if (attributes.tintColor === undefined) {
      attributes = { ...attributes, tintColor: ownColor };
      current.ink = undefined;
    } else {
      current.ink = undefined;
    }
    if ("color" in attributes) {
      attributes = { ...attributes };
      delete attributes.color;
    }
    return { attributes, htmlDir, resolvedDir };
  }
  attributes.style = inheritedStyle(above, attributes.style, !insideText && (isText(node) || node.name === "native-input"));
  // A single-line input draws its text centred in the field whatever the line height, as on the web. React Native's iOS input lays a line height out above the
  // text instead (a `text-base` input, line-height 24 at 16 px, drew its text 2 pt low), and a field view reused for another input kept it (12 Nov: every
  // sheet input of the QA app after the HTML screen moved down 2 pt). So an HTML input that is not multiline sends no line height, inherited or its own.
  if (node.name === "native-input" && attributes.multiline !== true) attributes.style = withoutLineHeight(attributes.style);
  return { attributes, htmlDir, resolvedDir };
}

/** [style] (an object, or arrays of them) with no `lineHeight` anywhere: the same value when it has none. */
function withoutLineHeight(style: unknown): unknown {
  if (Array.isArray(style)) {
    let changed = false;
    const items = style.map((item) => {
      const next = withoutLineHeight(item);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? items : style;
  }
  if (style === null || typeof style !== "object" || !("lineHeight" in style)) return style;
  const rest: Record<string, unknown> = { ...(style as Record<string, unknown>) };
  delete rest.lineHeight;
  return rest;
}

/**
 * The element is to be another component than the one its Fabric node is: nothing of the node is kept, and everything it held is built into the new one. The old handle's `ref` hears
 * `null` (and the animation and gesture layers let go of the old tag, which they know the view by) before `build` gives the new one its handle.
 */
function remake(current: State, node: NativeNode): void {
  animation?.detachAnimation(node);
  gestures?.detachGesture(node);
  const previous = current.ref;
  current.ref = undefined;
  if (typeof previous === "function") {
    refCount--;
    (previous as (handle: null) => void)(null);
  }
  current.tag = allocateTag();
  current.node = null;
  current.props = {};
  current.content = null;
  current.declaredFor = undefined;
  current.propsDirty = true;
  visualAhead.delete(current);
  nativeInteractiveCache.delete(current);
  gridSnapshots.delete(current);
  current.flags = (current.flags & ~(F_LONE | F_VISUAL_AHEAD | F_NATIVE_ACTIVE | F_NATIVE_FOCUS | F_NATIVE_INTERACTIVE | F_GRID_MEASURE)) | F_CHILDREN_DIRTY;
}

/** Scratch bitmask populated synchronously by `resolveStateStyles` (zero per-build flags object allocation). */
let seenStateFlags = 0;
let seenDynamicStyle = false;

/** Resolves out-of-band interactive/attribute state styles (`stateStylesOf` / `dynamicStyleOf`) in-place within `style` (preserving inline `style` precedence) with zero copies when idle. */
function resolveStateStyles(
  style: unknown,
  isDisabled: boolean,
  isFocused: boolean,
  isPressed: boolean,
  isFocusWithin: boolean,
  attributes: Readonly<Record<string, unknown>>,
  node: NativeNode,
): unknown {
  if (Array.isArray(style)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < style.length; i++) {
      const item = style[i];
      const next = resolveStateStyles(item, isDisabled, isFocused, isPressed, isFocusWithin, attributes, node);
      if (next !== item) {
        if (out === undefined) out = style.slice();
        out[i] = next;
      }
    }
    return out ?? style;
  }
  if (style === null || typeof style !== "object") return style;
  const dynamicSpec = dynamicStyleOf(style);
  if (dynamicSpec !== undefined) {
    seenDynamicStyle = true;
    if (dynamicSpec.hasActive) seenStateFlags |= F_HAS_ACTIVE;
    if (dynamicSpec.hasFocus) seenStateFlags |= F_HAS_FOCUS;
    if (dynamicSpec.hasFocusWithin) seenStateFlags |= F_HAS_FOCUS_WITHIN;
    return dynamicSpec.resolve(isDisabled, isFocused, isPressed, isFocusWithin, attributes, dynamicSpec.hasDataAttr ? node.peekProps() : undefined);
  }
  const map = stateStylesOf(style);
  if (map === undefined) return style;
  if (map.active !== undefined || map["focus+active"] !== undefined) seenStateFlags |= F_HAS_ACTIVE;
  if (map.focus !== undefined || map["focus+active"] !== undefined) seenStateFlags |= F_HAS_FOCUS;
  if (isDisabled && map.disabled !== undefined) return map.disabled;
  if (!isDisabled) {
    if (isFocused && isPressed && map["focus+active"] !== undefined) return map["focus+active"];
    if (isFocused && map.focus !== undefined) return map.focus;
    if (isPressed && map.active !== undefined) return map.active;
  }
  return style;
}

function isDisabledAttrs(attributes: Record<string, unknown>): boolean {
  return attributes.disabled === true
    || attributes.nativeDisabled === true
    || (attributes.editable === false && attributes.readOnly !== true && attributes.nativeReadOnly !== true);
}

function hasPressHandlerAttrs(attributes: Record<string, unknown>): boolean {
  for (let i = 0; i < pressHandlerNames.length; i++) {
    if (typeof attributes[pressHandlerNames[i] as string] === "function") return true;
  }
  return false;
}

function clearNativeInteractive(current: State, disabled: boolean): void {
  current.flags &= ~(F_NATIVE_ACTIVE | F_NATIVE_FOCUS);
  if ((current.flags & F_NATIVE_INTERACTIVE) === 0) return;
  current.flags &= ~F_NATIVE_INTERACTIVE;
  nativeInteractiveCache.delete(current);
  pendingInteractive.push({ tag: current.tag, active: null, focus: null, focusActive: null, disabled });
}

/**
 * Resolves CSS `"currentColor"` in `outlineColor` and `boxShadow` strings (e.g. `ring-2` without an explicit ring color, `outline-current`)
 * against the element's own color, inherited HTML text color, or system ink.
 */
function resolveCurrentColors(style: unknown, getColor: () => string): unknown {
  if (Array.isArray(style)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < style.length; i++) {
      const item = style[i];
      const next = resolveCurrentColors(item, getColor);
      if (next !== item) {
        if (out === undefined) out = style.slice();
        out[i] = next;
      }
    }
    return out ?? style;
  }
  if (style === null || typeof style !== "object") return style;
  const obj = style as Record<string, unknown>;
  const hasOutline = obj.outlineColor === "currentColor";
  const hasShadow = typeof obj.boxShadow === "string" && obj.boxShadow.includes("currentColor");
  if (!hasOutline && !hasShadow) return style;
  const resolved = getColor();
  const copy: Record<string, unknown> = { ...obj };
  if (hasOutline) copy.outlineColor = resolved;
  if (hasShadow) copy.boxShadow = (obj.boxShadow as string).replaceAll("currentColor", resolved);
  return copy;
}

function applyCurrentColor(node: NativeNode, current: State, attributes: Record<string, unknown>): Record<string, unknown> {
  if ((current.flags & F_FOREIGN) !== 0 || attributes.style === undefined) return attributes;
  let cached: string | undefined;
  const getColor = (): string => {
    if (cached !== undefined) return cached;
    const own = styleValue(attributes.style, "color");
    if (typeof own === "string" && own !== "currentColor") return (cached = own);
    const inherited = current.textStyle?.color ?? textStyleAbove(node)?.color;
    if (typeof inherited === "string" && inherited !== "currentColor") return (cached = inherited);
    const scheme = currentInkScheme();
    current.ink = scheme;
    return (cached = textColor(scheme, Platform.OS));
  };
  const nextStyle = resolveCurrentColors(attributes.style, getColor);
  return nextStyle === attributes.style ? attributes : { ...attributes, style: nextStyle };
}

function buildStateRnProps(
  node: NativeNode,
  current: State,
  rawAttributes: Record<string, unknown>,
  stateStyle: unknown,
  html: boolean,
  insideText: boolean,
): Record<string, unknown> {
  let attrs: Record<string, unknown> = stateStyle === rawAttributes.style ? rawAttributes : { ...rawAttributes, style: stateStyle };
  if (html) {
    const above = textStyleAbove(node);
    const copy: Record<string, unknown> = attrs === rawAttributes ? { ...attrs } : attrs;
    copy.style = inheritedStyle(above, copy.style, !insideText && (isText(node) || node.name === "native-input"));
    if (node.name === "native-input" && copy.multiline !== true) copy.style = withoutLineHeight(copy.style);
    attrs = copy;
  }
  attrs = applyCurrentColor(node, current, attrs);
  const savedHandlers = current.handlers;
  const savedInk = current.ink;
  const rnProps = splitProps(attrs, current, false, node);
  if (current.viewName === "AndroidTextInput") withInk(node, current, rnProps);
  current.handlers = savedHandlers;
  current.ink = savedInk;
  return rnProps;
}

/**
 * Classifies and registers frame-0 UI-thread `active:`/`focus:` visual deltas on Android `SvelteEngine` when every
 * changed property of the state fits `AnimatedWire` (no JS round-trip or Fabric clone on press/focus).
 * Layout-changing or text-inheriting states stay on Fabric.
 */
function syncNativeInteractive(
  node: NativeNode,
  current: State,
  rawAttributes: Record<string, unknown>,
  idleStyle: unknown,
  idleRnProps: Record<string, unknown>,
  config: ReturnType<typeof viewConfig>,
  isDisabled: boolean,
  html: boolean,
  insideText: boolean,
): void {
  if (!engineInstalled || !engineModule?.setInteractiveState) return;
  const eligible =
    (current.flags & (F_FOREIGN | F_ANIMATED | F_DEAD)) === 0
    && !navigationTags.has(node.name)
    && (current.viewName === "RCTView" || current.viewName === "AndroidTextInput");
  const hasActive = (current.flags & F_HAS_ACTIVE) !== 0;
  const hasFocus = (current.flags & F_HAS_FOCUS) !== 0;
  if (!eligible || seenDynamicStyle || (!hasActive && !hasFocus)) {
    clearNativeInteractive(current, isDisabled);
    return;
  }
  if (isDisabled) {
    clearNativeInteractive(current, true);
    return;
  }
  const hasPressDelay =
    (typeof rawAttributes.delayPressIn === "number" && rawAttributes.delayPressIn > 0)
    || (typeof rawAttributes.unstable_pressDelay === "number" && rawAttributes.unstable_pressDelay > 0);
  // Never take over `active:` mid-press while Fabric owns the active press (Android NativePressTracker only captures pointers on ACTION_DOWN):
  // keep it on Fabric until release, then `onPressChange(false)` triggers one rebuild that promotes it to native for all future presses.
  const midFabricPress = (current.flags & F_PRESSED) !== 0 && (current.flags & F_NATIVE_ACTIVE) === 0;
  const canActive = hasActive && !hasPressDelay && !midFabricPress && (node.name === "native-pressable" || hasPressHandlerAttrs(rawAttributes));
  const canFocus = hasFocus && current.viewName === "AndroidTextInput";
  if (!canActive && !canFocus) {
    clearNativeInteractive(current, false);
    return;
  }

  const above = html ? textStyleAbove(node) : undefined;
  // When `prevNativeFlags === 0` while currently pressed or focused, `idleRnProps` came from the active/focused style,
  // so build the true idle base once before diffing state deltas against it.
  const trueIdleStyle =
    ((current.flags & F_PRESSED) !== 0 && (current.flags & F_NATIVE_ACTIVE) === 0)
    || ((current.flags & F_FOCUSED) !== 0 && (current.flags & F_NATIVE_FOCUS) === 0)
      ? resolveStateStyles(rawAttributes.style, false, false, false, false, rawAttributes, node)
      : idleStyle;
  const trueIdleRnProps = trueIdleStyle === idleStyle ? idleRnProps : buildStateRnProps(node, current, rawAttributes, trueIdleStyle, html, insideText);
  const idleTextStyle = html ? textStyleOf(above, trueIdleStyle, current.textStyle) : undefined;
  const encodeFor = (focused: boolean, pressed: boolean): Int32Array | null => {
    const stateStyle = resolveStateStyles(rawAttributes.style, false, focused, pressed, false, rawAttributes, node);
    // An HTML view whose `active:`/`focus:` changes inherited text style (`text-*`, `font-*`) must stay on Fabric so child text runs inherit it.
    if (html && current.viewName === "RCTView" && textStyleOf(above, stateStyle, idleTextStyle) !== idleTextStyle) return null;
    const stateRn = buildStateRnProps(node, current, rawAttributes, stateStyle, html, insideText);
    const diff = diffPayloadFlat(trueIdleRnProps, stateRn, config);
    if (diff === null) return null;
    return encodeInteractiveDelta(diff.payload, diff.before, diff.after, current.viewName);
  };

  let activeDelta = canActive ? encodeFor(false, true) : null;
  let focusDelta = canFocus ? encodeFor(true, false) : null;
  let focusActiveDelta: Int32Array | null = null;
  if (canActive && canFocus) {
    focusActiveDelta = encodeFor(true, true);
    // If combined `focus+active` needs layout, keep both states together on Fabric so cascade precedence never splits.
    if (focusActiveDelta === null || activeDelta === null || focusDelta === null) {
      activeDelta = null;
      focusDelta = null;
      focusActiveDelta = null;
    }
  } else if (hasFocus && !canFocus && activeDelta !== null) {
    // Non-input view with both `focus:` and `active:`: keep coherent if `focus` is ever driven from JS.
    if (encodeFor(true, true) === null) activeDelta = null;
  }

  const nativeActive = activeDelta !== null;
  const nativeFocus = focusDelta !== null;
  if (!nativeActive && !nativeFocus) {
    clearNativeInteractive(current, false);
    return;
  }

  if (nativeActive) current.flags |= F_NATIVE_ACTIVE; else current.flags &= ~F_NATIVE_ACTIVE;
  if (nativeFocus) current.flags |= F_NATIVE_FOCUS; else current.flags &= ~F_NATIVE_FOCUS;
  current.flags |= F_NATIVE_INTERACTIVE;

  const wireActive = activeDelta;
  const wireFocus = focusDelta;
  const wireFocusActive = focusActiveDelta;
  const prev = nativeInteractiveCache.get(current);
  if (
    prev !== undefined
    && prev.disabled === false
    && int32ArraysEqual(prev.active, wireActive)
    && int32ArraysEqual(prev.focus, wireFocus)
    && int32ArraysEqual(prev.focusActive, wireFocusActive)
  ) return;
  nativeInteractiveCache.set(current, { active: wireActive, focus: wireFocus, focusActive: wireFocusActive, disabled: false });
  pendingInteractive.push({ tag: current.tag, active: wireActive, focus: wireFocus, focusActive: wireFocusActive, disabled: false });
}

/** Applies interactive CSS pseudo-state styles (`disabled:`, `focus:`, `active:`) in-place, preserving CSS cascade order relative to inline `style`. */
function applyInteractiveStyle(node: NativeNode, current: State, attributes: Record<string, unknown>, nativeOwned = false): Record<string, unknown> {
  const isDisabled = isDisabledAttrs(attributes);
  if (isDisabled) {
    current.flags &= ~F_PRESSED;
    const press = pressabilities.get(node);
    if (press) {
      press.reset();
      pressabilities.delete(node);
    }
  }
  seenStateFlags = 0;
  seenDynamicStyle = false;
  const useFocused = nativeOwned && (current.flags & F_NATIVE_FOCUS) !== 0 ? false : (current.flags & F_FOCUSED) !== 0;
  const usePressed = nativeOwned && (current.flags & F_NATIVE_ACTIVE) !== 0 ? false : (current.flags & F_PRESSED) !== 0;
  const isFocusWithin = (current.flags & F_FOCUS_WITHIN) !== 0;
  const nextStyle = resolveStateStyles(attributes.style, isDisabled, useFocused, usePressed, isFocusWithin, attributes, node);
  current.flags = (current.flags & ~(F_HAS_ACTIVE | F_HAS_FOCUS | F_HAS_FOCUS_WITHIN)) | seenStateFlags;
  if (nextStyle === attributes.style) return attributes;
  return { ...attributes, style: nextStyle };
}

/** Builds (or rebuilds) the Fabric node for a Svelte element and returns the handle to append into its parent. */
function build(
  node: NativeNode,
  rootTag: number,
  insideText: boolean,
  insideForeign = false,
  only?: readonly NativeNode[],
  edges?: { first: NativeNode; last: NativeNode },
  bidi?: BidiSpan,
  grid?: GridContext,
): FabricNode | null {
  if (!binding) throw new Error("nativeFabricUIManager is not installed");
  if (node.kind === "comment" || node.kind === "fragment") return null;
  // A place in the tree with no view (`Stop`, `FeMergeNode`): only its `ref` is served.
  if (node.name === "native-anchor") {
    const current = state(node, node.name);
    current.propsDirty = false;
    current.flags &= ~F_CHILDREN_DIRTY;
    callRef(current, node, node.getProp("ref"));
    return null;
  }
  if (node.kind === "text") {
    let text = node.textValue;
    if (!insideText) { // bare text outside a Text is not renderable, as in React Native (a marked view draws it in a text of its own: `buildRun`)
      warnDropped(text);
      return null;
    }
    // The first and last string of a line lose the whitespace at its edges.
    if (edges && node === edges.first) text = text.replace(/^[ \t\n\r\f]+/, "");
    if (edges && node === edges.last) text = text.replace(/[ \t\n\r\f]+$/, "");
    if (bidi !== undefined && text !== "") {
      if (bidi.prefix !== undefined && node === bidi.first) text = bidi.prefix + text;
      if (bidi.suffix !== undefined && node === bidi.last) text = text + bidi.suffix;
    }
    const current = state(node, "RCTRawText");
    // The props object is the payload, and it is made only when there is a node to make (a text that is built again with the same string is the same node).
    if (!current.node) {
      const props = { text };
      const t0 = profile ? now() : 0;
      current.node = binding.createNode(current.tag, "RCTRawText", rootTag, props, node);
      if (profile) stats.createMs += now() - t0;
      stats.lastCreated++;
      current.props = props;
    } else if (current.props.text !== text) {
      const props = { text };
      current.node = binding.cloneNodeWithNewProps(current.node, props);
      stats.lastCloned++;
      current.props = props;
    }
    current.propsDirty = false;
    current.flags &= ~F_CHILDREN_DIRTY;
    return current.node;
  }
  let attributes = nativeProps(node, !(insideText && isText(node)));
  const entry = viewNames[node.name];
  if (!entry) throw new Error(`Expo Svelte (Fabric) has no mapping for ${node.name}`);
  const viewName = insideText && isText(node) ? "RCTVirtualText" : typeof entry === "function" ? entry(attributes) : entry;
  const foreign = insideForeign || node.name === "native-foreign";
  if (node.name === "native-foreign") registerForeign(viewName);
  // A foreign library's text component takes the strings between its tags itself (`foreign-text.ts`): as the `content` of the span it is, or as spans of their own.
  const text = foreignText.handler;
  const textMode = text && node.name === "native-foreign" ? text.mode(viewName) : null;
  // `childrenAsArray`: the library's XML renderer hands its elements an array of children even for one string, which makes a span of it rather than its `content`.
  const lone = textMode === "span" && attributes.childrenAsArray !== true ? loneText(node) : null;
  if (lone) attributes = { ...attributes, content: lone.textValue };
  const current = state(node, viewName);
  // A Fabric node cannot become another component: an element whose view name changed (a text that is a span of the text it is in, and a text of its own when the run that held it is gone; a
  // text input that turns multiline) is made again, as React does for a component of another type.
  if (current.node && current.viewName !== viewName) remake(current, node);
  // Its node is made in this build, and not committed until the flush ends: the `ref` it is given below may ask its handle for things, which wait for the view.
  const fresh = !current.node;
  current.viewName = viewName;
  if (foreign) current.flags |= F_FOREIGN; else current.flags &= ~F_FOREIGN;
  if (current.ink !== undefined && current.ink !== inkScheme) current.propsDirty = true;
  const html = isHtml(node);
  const rawAttributes = attributes;
  const isDisabled = isDisabledAttrs(rawAttributes);
  const needsInteractiveProbe = engineInstalled && engineModule?.setInteractiveState !== undefined && (fresh || current.propsDirty);
  const prevNativeFlags = current.flags & (F_NATIVE_ACTIVE | F_NATIVE_FOCUS);
  // First pass resolves idle/disabled base when probing native offload so Fabric always commits pure base props for native-owned states.
  attributes = applyInteractiveStyle(node, current, rawAttributes, needsInteractiveProbe ? true : true);
  const idleResolvedStyle = attributes.style;
  current.flags &= ~F_TEXT_CONTENT_SENSITIVE;
  let htmlDir: HtmlDir | undefined;
  let resolvedDir: HtmlDir | undefined;
  if (html || (current.flags & F_HTML) !== 0) {
    const inherited = inheritTextStyle(node, current, attributes, insideText, only);
    attributes = inherited.attributes;
    htmlDir = inherited.htmlDir;
    resolvedDir = inherited.resolvedDir;
  }
  attributes = applyFontFallback(node, current, attributes, viewName, only);
  attributes = applyCurrentColor(node, current, attributes);
  if (grid !== undefined) {
    const itemStyle = gridItemStyleFor(grid, attributes.style);
    attributes = { ...attributes, style: attributes.style === undefined ? itemStyle : [itemStyle, attributes.style] };
  }
  // Compute Android BiDi isolation marks (`LRI`/`RLI`/`FSI` + `PDI` for inline spans, `LRM`/`RLM` for paragraphs whose heuristic disagrees).
  let childBidi: BidiSpan | undefined = isText(node) ? bidi : undefined;
  if (Platform.OS === "android" && isText(node)) {
    let ownBidi: BidiSpan | undefined;
    if (insideText && htmlDir !== undefined) {
      const bounds = findTextBounds(node, only);
      if (bounds.first !== undefined) {
        const outerPrefix = bidi?.prefix !== undefined && bounds.first === bidi.first ? bidi.prefix : "";
        const outerSuffix = bidi?.suffix !== undefined && bounds.last === bidi.last ? bidi.suffix : "";
        ownBidi = { prefix: outerPrefix + inlineBidiPrefix(htmlDir), suffix: PDI + outerSuffix, first: bounds.first, last: bounds.last };
      }
    } else if (!insideText) {
      const effectiveDir = resolvedDir ?? styleValue(attributes.style, "writingDirection") ?? current.textStyle?.writingDirection;
      if (effectiveDir === "ltr" || effectiveDir === "rtl") {
        const pfx = paragraphBidiPrefix(collectNodeText(node, only), effectiveDir);
        if (pfx !== undefined) {
          const bounds = findTextBounds(node, only);
          if (bounds.first !== undefined) ownBidi = { prefix: pfx, first: bounds.first };
        }
      }
    }
    const wasBidi = (current.flags & F_BIDI_ACTIVE) !== 0;
    const isBidi = ownBidi !== undefined;
    if (isBidi) current.flags |= F_BIDI_ACTIVE;
    else current.flags &= ~F_BIDI_ACTIVE;
    if (!fresh && (wasBidi || isBidi) && current.propsDirty) current.flags |= F_CHILDREN_DIRTY;
    if (ownBidi !== undefined) childBidi = ownBidi;
  }
  if (html && typeof __DEV__ !== "undefined" && __DEV__ && isText(node)) warnTextLayout(node, attributes.style);
  const config = viewConfig(viewName);
  if (current.declaredFor !== config) {
    current.declaredFor = config;
    current.declares = declaresOf(viewName, config);
  }
  // `animatedStyle`, `animatedProps` and the CSS keys never reach the payload. The animation layer is loaded by the first node that wants it; from then on a node
  // goes through it when it can need it (`mayAnimate`) or has been through it before (`F_ANIMATED`: the layer keeps a record of the node, and detaches it only here).
  let animated = attributes;
  if (animation ? (current.flags & F_ANIMATED) !== 0 || mayAnimate(attributes) : wantsAnimation(attributes)) {
    current.flags |= F_ANIMATED;
    animated = loadAnimation().animationProps(node, current, attributes);
  }
  // `gesture` never reaches the payload either; the gesture host forces `collapsable: false` so the view keeps its tag.
  const gestured = gestures || attributes.gesture !== undefined ? loadGestures().gestureProps(node, current, animated) : animated;
  let rnProps = splitProps(node.name === "native-image" ? imageProps(gestured) : navigationTags.has(node.name) ? navigationProps(node.name, gestured) : gestured, current, navigationTags.has(node.name), node);
  if (syncUiDrive(current, node)) rnProps.collapsable = false;
  if (viewName === "RCTText" || isTextInputView(viewName)) withInk(node, current, rnProps);
  if (needsInteractiveProbe) {
    syncNativeInteractive(node, current, rawAttributes, idleResolvedStyle, rnProps, config, isDisabled, html || (current.flags & F_HTML) !== 0, insideText);
    // If native ownership flipped while the node is currently pressed or focused, re-resolve props once with the updated ownership flags.
    const nextNativeFlags = current.flags & (F_NATIVE_ACTIVE | F_NATIVE_FOCUS);
    if (nextNativeFlags !== prevNativeFlags && (((current.flags & F_PRESSED) !== 0) || ((current.flags & F_FOCUSED) !== 0))) {
      attributes = applyInteractiveStyle(node, current, rawAttributes, true);
      if (html || (current.flags & F_HTML) !== 0) attributes = inheritTextStyle(node, current, attributes, insideText, only).attributes;
      attributes = applyFontFallback(node, current, attributes, viewName, only);
      attributes = applyCurrentColor(node, current, attributes);
      if (grid !== undefined) {
        const itemStyle = gridItemStyleFor(grid, attributes.style);
        attributes = { ...attributes, style: attributes.style === undefined ? itemStyle : [itemStyle, attributes.style] };
      }
      animated = (current.flags & F_ANIMATED) !== 0 ? loadAnimation().animationProps(node, current, attributes) : attributes;
      const reGestured = gestures || attributes.gesture !== undefined ? loadGestures().gestureProps(node, current, animated) : animated;
      rnProps = splitProps(node.name === "native-image" ? imageProps(reGestured) : navigationTags.has(node.name) ? navigationProps(node.name, reGestured) : reGestured, current, navigationTags.has(node.name), node);
      if (viewName === "RCTText" || isTextInputView(viewName)) withInk(node, current, rnProps);
    }
  }
  const scroll = viewName === "RCTScrollView";
  let childGrid: GridContext | undefined;
  if (only === undefined && viewName === "RCTView" && !navigationTags.has(node.name)) {
    const rawGridCols = styleValue(attributes.style, "gridCols");
    if (typeof rawGridCols === "number" && rawGridCols >= 2) {
      const rawGap = styleValue(attributes.style, "columnGap") ?? styleValue(attributes.style, "gap");
      const colGap = typeof rawGap === "number" && rawGap > 0 ? rawGap : 0;
      if (colGap > 0) {
        current.flags |= F_GRID_MEASURE;
        rnProps.onLayout = true;
      } else {
        current.flags &= ~F_GRID_MEASURE;
      }
      const measured = colGap > 0 ? (gridWidths.get(node) ?? 0) : 0;
      const innerWidth = measured > 0 ? Math.max(0, measured - resolveHorizontalPadding(attributes.style)) : 0;
      childGrid = { cols: Math.floor(rawGridCols), colGap, innerWidth };
      const snap = `${childGrid.cols},${childGrid.colGap},${childGrid.innerWidth}`;
      if (!fresh && gridSnapshots.get(current) !== snap) {
        current.flags |= F_CHILDREN_DIRTY;
        markDirectChildrenPropsDirty(node);
      }
      gridSnapshots.set(current, snap);
    } else if ((current.flags & F_GRID_MEASURE) !== 0 || gridSnapshots.has(current)) {
      current.flags &= ~F_GRID_MEASURE;
      gridSnapshots.delete(current);
      if (!fresh) {
        current.flags |= F_CHILDREN_DIRTY;
        markDirectChildrenPropsDirty(node);
      }
    }
  }
  if (resizeSubscribers.has(current)) rnProps.onLayout = true;
  const view = only === undefined && html && isViewTag(node);
  // A flex container's children are items: each element is one, and each run of text is an anonymous one. Which it is, is read from the style (`html-flow.ts`), and a change of it is a change of the children.
  const flex = view && isFlexContainer(attributes.style);
  if (view) {
    if (current.node && ((current.flags & F_FLEX) !== 0) !== flex) current.flags |= F_CHILDREN_DIRTY;
    if (flex) current.flags |= F_FLEX; else current.flags &= ~F_FLEX;
    const rawLines = styleValue(attributes.style, "numberOfLines");
    const nextLines = typeof rawLines === "number" && rawLines > 0 ? rawLines : undefined;
    const rawMode = nextLines !== undefined ? styleValue(attributes.style, "ellipsizeMode") : undefined;
    const nextMode = typeof rawMode === "string" ? rawMode : undefined;
    if (current.node && (current.clampLines !== nextLines || current.clampMode !== nextMode)) {
      current.flags |= F_CHILDREN_DIRTY;
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.kind === "element" && isText(child)) {
          const childState = stateOf(child);
          if (childState) childState.propsDirty = true;
        }
      }
    }
    current.clampLines = nextLines;
    current.clampMode = nextMode;
  }
  const childrenHost = (parent: FabricNode) => {
    // Not a marked view and not a run: each child is built in place, with no line to gather (a list of 300 rows of host tags pays nothing for HTML elements).
    if (!view && only === undefined) {
      const visitDirect = (child: NativeNode) => {
        if (child.kind === "element" && child.name === "native-slot") {
          for (let inner = child.firstChild; inner; inner = inner.nextSibling) visitDirect(inner);
          return;
        }
        if (textMode && child.kind === "text" && text) {
          if (child === lone || child.textValue === "") return; // the text of `lone` is the `content` above
          binding.appendChild(parent, buildSpan(child, rootTag, text));
          return;
        }
        const handle = build(child, rootTag, isText(node), foreign, undefined, edges, childBidi, childGrid);
        if (!handle) return;
        const t0 = profile ? now() : 0;
        binding.appendChild(parent, handle);
        if (profile) stats.appendMs += now() - t0;
      };
      for (let child = node.firstChild; child; child = child.nextSibling) visitDirect(child);
      return;
    }
    // The children are the nodes of a run, for the text built for one, and otherwise what is linked in the node.
    let run: NativeNode[] = [];
    const append = (handle: FabricNode | null) => {
      if (!handle) return;
      const t0 = profile ? now() : 0;
      binding.appendChild(parent, handle);
      if (profile) stats.appendMs += now() - t0;
    };
    const endRun = () => {
      if (run.length === 0) return;
      const members = run;
      run = [];
      append(buildRun(node, members, rootTag, foreign));
    };
    const visit = (child: NativeNode) => {
      if (child.kind === "element" && child.name === "native-slot") {
        for (let inner = child.firstChild; inner; inner = inner.nextSibling) visit(inner);
        return;
      }
      if (textMode && child.kind === "text" && text) {
        if (child === lone || child.textValue === "") return; // the text of `lone` is the `content` above
        binding.appendChild(parent, buildSpan(child, rootTag, text));
        return;
      }
      if (view) {
        if (child.kind === "comment" || child.kind === "fragment") return;
        // Text is a line with the inline elements, which only a block container makes of them: a flex container's items are its elements, and what is between them is an item of its own. An
        // element that sets its own `display` (`class="block"`) is not in a line either.
        const inLine = !flex && child.kind === "element" && flowsInLine(child);
        const style = inLine ? ownStyle(child) : undefined;
        if (child.kind === "text" || (inLine && isInlineLevel(style))) {
          run.push(child);
          return;
        }
        // An element with `display: none` has no box: it is built as an item of its own (a hidden text cannot be a span: a span takes no `display`), and the line goes on around it.
        if (inLine && isHidden(style)) {
          append(build(child, rootTag, false, foreign, undefined, edges));
          return;
        }
        endRun();
      }
      // A view in a text is not inside it, as in React Native: what it holds is built as a text of its own.
      append(build(child, rootTag, isText(node), foreign, undefined, edges, childBidi, childGrid));
    };
    if (only) for (const child of only) visit(child);
    else for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    endRun();
  };
  let propsSyncedToFabric = fresh;
  if (!current.node) {
    const t0 = profile ? now() : 0;
    const payload = createPayload(rnProps, config);
    const t1 = profile ? now() : 0;
    current.node = binding.createNode(current.tag, viewName, rootTag, payload, node);
    if (profile) { const t2 = now(); stats.payloadMs += t1 - t0; stats.createMs += t2 - t1; }
    stats.lastCreated++;
    if (scroll) {
      const content = state(contentNode(node), "RCTView");
      content.props = contentProps(attributes);
      content.node = binding.createNode(content.tag, "RCTView", rootTag, createPayload(content.props, viewConfig("RCTView")), contentNode(node));
      stats.lastCreated++;
      childrenHost(content.node);
      binding.appendChild(current.node, content.node);
      current.content = content.node;
    } else childrenHost(current.node);
  } else {
    // The text of a span is one of its props: a change of it alone (the node's children changed, its attributes did not) still has to reach the payload,
    // and so does the lone string turning into mixed content, which takes `content` away.
    const childrenDirty = (current.flags & F_CHILDREN_DIRTY) !== 0;
    const checkingProps = current.propsDirty || lone !== null || (current.flags & F_LONE) !== 0;
    let payload = checkingProps ? diffPayload(current.props, rnProps, config) : null;
    if (checkingProps && (current.flags & F_VISUAL_AHEAD) !== 0) {
      const aheadProps = visualAhead.get(current);
      if (aheadProps) {
        // Native view was mutated ahead of Fabric via `flushVisualBatch`; diff against what native
        // actually draws so reverting a visual prop back to `current.props` still reaches native.
        const visualResync = diffPayload(aheadProps, rnProps, config);
        if (visualResync) payload = payload ? { ...visualResync, ...payload } : visualResync;
      }
    }
    if (checkingProps && current.viewName === "AndroidTextInput" && (current.flags & F_VISUAL_AHEAD) !== 0) {
      const echo = nativeInputEcho.get(current);
      if (echo && rnProps.text !== echo.text) {
        payload = { ...(payload ?? {}), text: rnProps.text ?? "", mostRecentEventCount: rnProps.mostRecentEventCount ?? current.eventCount };
        nativeInputEcho.delete(current);
      }
    }
    if (checkingProps) propsSyncedToFabric = true;
    if (scroll && current.content && (childrenDirty || current.propsDirty)) {
      // The content container follows the scroll view's own attributes (`contentContainerStyle`, `horizontal`), which
      // `splitProps` keeps out of the scroll view's payload: a change of them alone (a direction switch, a padding) is a
      // clone of the container with its rows kept, and the scroll view takes that clone.
      const content = state(contentNode(node), "RCTView");
      const nextContent = contentProps(attributes);
      const contentPayload = diffPayload(content.props, nextContent, viewConfig("RCTView"));
      if (childrenDirty || contentPayload) {
        content.node = childrenDirty
          ? contentPayload ? binding.cloneNodeWithNewChildrenAndProps(content.node as FabricNode, contentPayload) : binding.cloneNodeWithNewChildren(content.node as FabricNode)
          : binding.cloneNodeWithNewProps(content.node as FabricNode, contentPayload as Record<string, unknown>);
        content.props = nextContent;
        stats.lastCloned++;
        if (childrenDirty) childrenHost(content.node);
        current.node = payload ? binding.cloneNodeWithNewChildrenAndProps(current.node, payload) : binding.cloneNodeWithNewChildren(current.node);
        stats.lastCloned++;
        binding.appendChild(current.node, content.node);
        current.content = content.node;
      } else if (payload) {
        current.node = binding.cloneNodeWithNewProps(current.node, payload);
        stats.lastCloned++;
      }
    } else if (childrenDirty) {
      current.node = payload ? binding.cloneNodeWithNewChildrenAndProps(current.node, payload) : binding.cloneNodeWithNewChildren(current.node);
      stats.lastCloned++;
      childrenHost(current.node);
    } else if (payload) {
      current.node = binding.cloneNodeWithNewProps(current.node, payload);
      stats.lastCloned++;
    }
  }
  if (propsSyncedToFabric || (current.flags & F_VISUAL_AHEAD) === 0) {
    current.props = rnProps;
    if ((current.flags & F_VISUAL_AHEAD) !== 0) {
      current.flags &= ~F_VISUAL_AHEAD;
      visualAhead.delete(current);
    }
  }
  current.propsDirty = false;
  current.flags = (current.flags & ~(F_CHILDREN_DIRTY | F_LONE)) | (lone !== null ? F_LONE : 0);
  if (fresh && typeof attributes.ref === "function" && attributes.ref !== current.ref) {
    current.flags |= F_UNCOMMITTED;
    uncommitted.add(current);
  }
  callRef(current, node, attributes.ref);
  return current.node;
}

/**
 * React's contract for a callback `ref`: it gets the handle when the element is built; when the attribute changes the old callback hears `null`
 * before the new one gets the handle (and one that is taken away hears `null`); `releaseRefs` gives it `null` when the element is destroyed.
 */
function callRef(current: State, node: NativeNode, ref: unknown): void {
  const previous = current.ref;
  if (ref === previous) return;
  current.ref = ref;
  if (typeof previous === "function") { refCount--; (previous as (handle: null) => void)(null); }
  if (typeof ref === "function") { refCount++; (ref as (handle: HostHandle) => void)(handleFor(current, node)); }
}

/**
 * The `ref` of an element is called when the renderer sets it, while Svelte is building the element, and not when the host builds the view a microtask later: `onMount` and the
 * effects of the same flush find the handle (`el.focus()` in an `{#if}`). What is asked of the handle before the view exists waits for it (`handleFor`). The callback runs untracked:
 * it writes state (`bind:this`), which Svelte forbids from a block's own effect and allows from an untracked call.
 */
function earlyRef(node: NativeNode): void {
  const own = node.peekProps();
  let ref = own.ref;
  if (typeof ref !== "function") {
    const legacy = own.nativeProps;
    ref = legacy !== null && typeof legacy === "object" ? (legacy as { ref?: unknown }).ref : undefined;
  }
  if (typeof ref !== "function") return;
  const entry = viewNames[node.name];
  let viewName: string;
  try {
    viewName = typeof entry === "function" ? entry({}) : entry ?? node.name;
  } catch {
    return; // a node whose view cannot be told yet (`native-foreign` needs its component): it is built, and its ref called, with the rest
  }
  const current = state(node, viewName);
  untrack(() => callRef(current, node, ref));
}

/** Nodes with a function `ref` that are alive: while there are none, a removal costs the host nothing. */
let refCount = 0;
/** Nodes taken out of their parent since the last flush ended (`setUnlinkSink`): destroyed unless they were moved. */
const unlinked = new Set<NativeNode>();
function onUnlink(node: NativeNode): void { if (refCount > 0 || uiDriveCount > 0 || focusedNodesCount > 0 || resizeSubscribers.size > 0) unlinked.add(node); }

/** `ref(null)` for the node and everything below it, parents first (as React detaches): the subtree is gone. */
function releaseRefs(node: NativeNode): void {
  const own = stateOf(node);
  if (own) {
    // What a handle was asked before its view was built is not done for a view that will never be: it would wait for good, once for each element that came and went in one flush.
    own.flags |= F_DEAD;
    resizeSubscribers.delete(own);
    if ((own.flags & F_FOCUSED) !== 0) {
      own.flags &= ~F_FOCUSED;
      applyFocusWithinDelta(node, false);
    }
    disposeUiDrive(own);
    visualAhead.delete(own);
    nativeInteractiveCache.delete(own);
    gridSnapshots.delete(own);
    own.flags &= ~(F_VISUAL_AHEAD | F_NATIVE_ACTIVE | F_NATIVE_FOCUS | F_NATIVE_INTERACTIVE | F_GRID_MEASURE);
    if (waiting.length > 0) waiting = waiting.filter((entry) => entry.current !== own);
    if (typeof own.ref === "function") {
      const ref = own.ref as (handle: null) => void;
      own.ref = undefined;
      refCount--;
      if (own.tag > 0) {
        iosMotionMod?.viewDeleted?.(own.tag);
        iosGestureMod?.viewDeleted?.(own.tag);
      }
      ref(null);
    }
  }
  for (let child = node.firstChild; child; child = child.nextSibling) releaseRefs(child);
}

/** After a flush: the nodes that were unlinked and are not under a live root any more were destroyed (the others were moved). */
function sweepRefs(): void {
  if (unlinked.size === 0) return;
  const candidates = [...unlinked];
  unlinked.clear();
  const live = new Set<NativeNode>();
  for (const root of roots.values()) live.add(root.node);
  for (const node of candidates) {
    let top = node;
    while (top.parent) top = top.parent;
    if (!live.has(top)) releaseRefs(node);
  }
}

/** The scroll content container keeps `collapsable: false`, as React Native's ScrollView does, so Fabric never flattens it into the ScrollView. */
// The content container of a scroll view, as React Native's ScrollView builds it: a row for a horizontal one.
const contentProps = (attributes: Record<string, unknown>): Record<string, unknown> => ({ style: [attributes.horizontal ? { flexDirection: "row" } : null, attributes.contentContainerStyle], collapsable: false });
const contentNodes = new WeakMap<NativeNode, NativeNode>();
/** A stand-in Svelte node for a scroll view's content container, so it can carry Fabric state like any other element. */
function contentNode(scroll: NativeNode): NativeNode {
  let node = contentNodes.get(scroll);
  if (!node) { node = new NativeNode("element", "native-view"); contentNodes.set(scroll, node); }
  return node;
}

function onInvalidate(node: NativeNode, reason: Invalidation): void {
  const current = stateOf(node);
  if (current) {
    if (reason === "children") current.flags |= F_CHILDREN_DIRTY;
    else current.propsDirty = true;
  } else if (!node.surfaceRoot) {
    // Not built yet. Under a parent that is not built either (a subtree Svelte is still putting together) there is nothing to mark: the
    // change that attaches the subtree is reported on the parent it is attached to. Transparent `native-slot` containers carry no state of
    // their own, so walk past them to the nearest real host parent.
    let parent = node.parent;
    while (parent && parent.name === "native-slot") parent = parent.parent;
    if (parent === null || (!parent.surfaceRoot && stateOf(parent) === null)) return;
  }
  if (reason === "children") childrenInvalidated = true;
  if (reason !== "animation") layoutPending = true;
  dirty.add(node);
  if (reason === "animation") {
    // An animation starts the next one in a microtask of its own (Svelte's `animate:` plays a hold of no length, and its `onfinish` starts the move), and each item of a list does it in
    // its turn. A commit that came after the first of them would carry the first item's first frame and leave the others, in their new places and untransformed, to the next commit,
    // and a frame between the two shows it. So the commit waits until a few microtasks pass with no animation started.
    animationHops = ANIMATION_HOPS;
    if (!animationWaiting) { animationWaiting = true; flushScheduled = true; queueMicrotask(waitForAnimations); }
    return;
  }
  if (!flushScheduled) { flushScheduled = true; queueMicrotask(flushAfterSvelte); }
}
/**
 * Whether a node has been given a transition since the last commit (the renderer says so, `setTransitionSink`). Svelte 5.59 starts a transition in a microtask of its own (`element.animate` is no longer
 * called while the element's effect runs), queued after the first change of the element it is on, so a commit made by the first microtask would carry the element without the first frame of its
 * transition, and a frame drawn between that commit and the next one shows the element whole. A commit that has such a node takes one more hop, which lets Svelte's microtask run first (the animation it
 * starts holds the commit for its own hops: `waitForAnimations`).
 */
let transitionBound = false;
const onTransition = (): void => { transitionBound = true; };
function flushAfterSvelte(): void {
  if (transitionBound) {
    transitionBound = false;
    queueMicrotask(flush);
  } else flush();
}
const ANIMATION_HOPS = 3;
let animationHops = 0;
let animationWaiting = false;
function waitForAnimations(): void {
  if (--animationHops > 0) { queueMicrotask(waitForAnimations); return; }
  animationWaiting = false;
  flush();
}

/** Whether a node is still under a mounted surface. */
function isLive(node: NativeNode): boolean {
  let top = node;
  while (top.parent) top = top.parent;
  for (const root of roots.values()) if (root.node === top) return true;
  return false;
}

/** Nodes that left the tree are not reported by the renderer (a move unlinks and relinks), so after a commit that changed children, animated and gesture nodes no longer under a live root are detached. */
function detachRemovedAnimations(): void {
  animation?.sweepAnimations(isLive);
  gestures?.sweepGestures(isLive);
}

/** A commit is being built: a layout read (`layoutOf`) made from inside it (a `ref` callback) reads the tree as it was, and does not start another. */
let flushing = false;
/** Whether a pending change can move layout: anything but an `animation` invalidation. A layout read commits first only then. */
let layoutPending = false;
/** Commits every pending change in one Fabric transaction per root. */
export function flush(): void {
  if (directRuntime) {
    directRuntime.flush();
    return;
  }
  if (flushing) return;
  flushScheduled = false;
  if (!binding || dirty.size === 0) return;
  layoutPending = false;
  flushing = true;
  try {
    commit();
  } finally {
    flushing = false;
    affines = null;
  }
  if (mountsHeld && ++heldCommits >= 2) releaseMounts();
}

/**
 * Attempts to satisfy a mounted node's prop update purely through `SvelteEngine.flushVisualBatch` (0 Fabric shadow-node
 * clones, 0 ancestor clones, 0 Yoga passes). Strictly fail-closed: restores every mutated field on `own` and returns
 * `false` whenever any changed prop, HTML inheritance, flex/clamp mode, ref, handler flag, or animation requires Fabric.
 */
function tryVisualFastPath(node: NativeNode): boolean {
  if (node.kind !== "element") return false;
  const own = stateOf(node);
  if (!own || !own.node || !own.propsDirty) return false;
  if ((own.flags & (F_CHILDREN_DIRTY | F_FOREIGN | F_ANIMATED | F_LONE | F_DEAD | F_TEXT_CONTENT_SENSITIVE)) !== 0) return false;
  if (own.viewName !== "RCTView" && own.viewName !== "AndroidTextInput") return false;
  if (navigationTags.has(node.name)) return false;

  const entry = viewNames[node.name];
  if (!entry) return false;
  const rawAttributes = nativeProps(node, true);
  const nextViewName = typeof entry === "function" ? entry(rawAttributes) : entry;
  if (nextViewName !== own.viewName) return false;
  if (rawAttributes.ref !== own.ref) return false;
  if (animation ? mayAnimate(rawAttributes) : wantsAnimation(rawAttributes)) return false;
  if (gestures || rawAttributes.gesture !== undefined) return false;
  if (uiDriveRecords.has(own) || extractNodeUiEntries(node) !== null) return false;
  if (gridSnapshots.has(own)) return false;
  let parentNode = node.parent;
  while (parentNode && parentNode.name === "native-slot") parentNode = parentNode.parent;
  const parentState = parentNode ? stateOf(parentNode) : null;
  if (parentState && gridSnapshots.has(parentState)) return false;

  const prevFlags = own.flags;
  const prevHandlers = own.handlers;
  const prevInk = own.ink;
  const prevTextStyle = own.textStyle;

  const html = isHtml(node) || (own.flags & F_HTML) !== 0;
  const isDisabled = isDisabledAttrs(rawAttributes);
  let attrs = applyInteractiveStyle(node, own, rawAttributes, true);
  const idleResolvedStyle = attrs.style;

  if (html) {
    if (node.name === "native-pressable" && attrs.disabled !== undefined && attrs["aria-disabled"] === undefined && attrs.accessibilityState === undefined) {
      attrs = attrs === rawAttributes ? { ...attrs, "aria-disabled": Boolean(attrs.disabled) } : (attrs["aria-disabled"] = Boolean(attrs.disabled), attrs);
    }
    const above = textStyleAbove(node);
    const nextTextStyle = textStyleOf(above, attrs.style, own.textStyle);
    if (nextTextStyle !== own.textStyle) {
      own.flags = prevFlags;
      return false;
    }
    if (typeof styleValue(attrs.style, "gridCols") === "number") {
      own.flags = prevFlags;
      return false;
    }
    if (isViewTag(node)) {
      const flex = isFlexContainer(attrs.style);
      if (((own.flags & F_FLEX) !== 0) !== flex) {
        own.flags = prevFlags;
        return false;
      }
      const rawLines = styleValue(attrs.style, "numberOfLines");
      const nextLines = typeof rawLines === "number" && rawLines > 0 ? rawLines : undefined;
      const rawMode = nextLines !== undefined ? styleValue(attrs.style, "ellipsizeMode") : undefined;
      const nextMode = typeof rawMode === "string" ? rawMode : undefined;
      if (own.clampLines !== nextLines || own.clampMode !== nextMode) {
        own.flags = prevFlags;
        return false;
      }
    }
    const copy: Record<string, unknown> = attrs === rawAttributes ? { ...attrs } : attrs;
    copy.style = inheritedStyle(above, copy.style, node.name === "native-input");
    if (node.name === "native-input" && copy.multiline !== true) copy.style = withoutLineHeight(copy.style);
    attrs = copy;
  }

  const config = viewConfig(own.viewName);
  const rnProps = splitProps(attrs, own, false, node);
  // Preserve ResizeObserver opt-in `onLayout` on the post-mount fast path so subscribing post-mount never drops layout events.
  if (resizeSubscribers.has(own) && rnProps.onLayout === undefined) {
    rnProps.onLayout = true;
  }
  if (own.viewName === "AndroidTextInput") withInk(node, own, rnProps);

  const displayed = displayedPropsOf(own);
  const diff = diffPayloadFlat(displayed, rnProps, config);
  if (diff === null) {
    own.flags = prevFlags; own.handlers = prevHandlers; own.ink = prevInk; own.textStyle = prevTextStyle;
    return false;
  }
  const prevNativeFlags = prevFlags & (F_NATIVE_ACTIVE | F_NATIVE_FOCUS);
  const prevPendingLen = pendingInteractive.length;
  const prevCache = nativeInteractiveCache.get(own);
  // Check native interactive ownership BEFORE appending to visualBatch so any mid-press/focus ownership flip can cleanly bail out to Fabric.
  if (engineModule?.setInteractiveState) {
    syncNativeInteractive(node, own, rawAttributes, idleResolvedStyle, rnProps, config, isDisabled, html, false);
    const nextNativeFlags = own.flags & (F_NATIVE_ACTIVE | F_NATIVE_FOCUS);
    if (nextNativeFlags !== prevNativeFlags && (((own.flags & F_PRESSED) !== 0) || ((own.flags & F_FOCUSED) !== 0))) {
      pendingInteractive.length = prevPendingLen;
      if (prevCache === undefined) nativeInteractiveCache.delete(own); else nativeInteractiveCache.set(own, prevCache);
      own.flags = prevFlags; own.handlers = prevHandlers; own.ink = prevInk; own.textStyle = prevTextStyle;
      return false;
    }
  }
  const isEcho = diff.payload !== null && own.viewName === "AndroidTextInput" && rnProps.multiline !== true && (() => {
    const echo = nativeInputEcho.get(own);
    if (!echo || rnProps.text !== echo.text || rnProps.mostRecentEventCount !== echo.count) return false;
    for (const key in diff.payload) if (key !== "text" && key !== "mostRecentEventCount") return false;
    return true;
  })();
  if (!isEcho && diff.payload !== null && !visualBatch.tryAppend(own.tag, diff.payload, diff.before, diff.after, own.viewName, flushVisualChunk)) {
    pendingInteractive.length = prevPendingLen;
    if (prevCache === undefined) nativeInteractiveCache.delete(own); else nativeInteractiveCache.set(own, prevCache);
    own.flags = prevFlags; own.handlers = prevHandlers; own.ink = prevInk; own.textStyle = prevTextStyle;
    return false;
  }

  // Keep `own.props` equal to Fabric's committed ShadowNode and track the latest
  // displayed/logical props (`disabled`, `minPressDuration`, visual styles) in `visualAhead` for `pressabilityFor`.
  visualAhead.set(own, rnProps);
  own.flags |= F_VISUAL_AHEAD;
  own.propsDirty = false;
  return true;
}

function commit(): void {
  if (!binding) return;
  const started = performance.now();
  profile = profiling();
  stats.lastCreated = 0; stats.lastCloned = 0; stats.lastCompleted = 0; stats.payloadMs = 0; stats.createMs = 0; stats.appendMs = 0; stats.completeMs = 0;
  if (engineInstalled && engineModule?.flushVisualBatch && !childrenInvalidated && dirty.size > 0) {
    visualBatch.reset();
    let fallback: NativeNode[] | null = null;
    for (const node of dirty) {
      if (!tryVisualFastPath(node)) {
        fallback ??= [];
        fallback.push(node);
      }
    }
    dirty.clear();
    visualBatch.flushTo(flushVisualChunk);
    if (fallback === null) {
      flushPendingInteractive();
      if (waiting.length > 0 || uncommitted.size > 0 || pendingUiDrives.size > 0) drainQueues();
      sweepRefs();
      stats.flushes++;
      stats.lastFlushMs = performance.now() - started;
      return;
    }
    for (let i = 0; i < fallback.length; i++) {
      const node = fallback[i]!;
      const own = stateOf(node);
      if (own && node.kind === "text") own.propsDirty = true;
      for (let parent = node.parent; parent; parent = parent.parent) {
        const ancestor = stateOf(parent);
        if (ancestor) {
          ancestor.flags |= F_CHILDREN_DIRTY;
          if ((ancestor.flags & F_TEXT_CONTENT_SENSITIVE) !== 0) ancestor.propsDirty = true;
        }
      }
    }
  } else {
    for (const node of dirty) {
      const own = stateOf(node);
      if (own && node.kind === "text") own.propsDirty = true;
      for (let parent = node.parent; parent; parent = parent.parent) {
        const ancestor = stateOf(parent);
        if (ancestor) {
          ancestor.flags |= F_CHILDREN_DIRTY;
          if ((ancestor.flags & F_TEXT_CONTENT_SENSITIVE) !== 0) ancestor.propsDirty = true;
        }
      }
    }
    dirty.clear();
  }
  for (const root of roots.values()) {
    const set = binding.createChildSet(root.rootTag);
    const appendRootChild = (child: NativeNode) => {
      if (child.kind === "element" && child.name === "native-slot") {
        for (let inner = child.firstChild; inner; inner = inner.nextSibling) appendRootChild(inner);
        return;
      }
      const handle = build(child, root.rootTag, false);
      if (handle) binding.appendChildToSet(set, handle);
    };
    for (let child = root.node.firstChild; child; child = child.nextSibling) appendRootChild(child);
    const t0 = profile ? now() : 0;
    binding.completeRoot(root.rootTag, set);
    if (profile) stats.completeMs += now() - t0;
    stats.lastCompleted++;
  }
  flushPendingInteractive();
  if (waiting.length > 0 || uncommitted.size > 0 || pendingUiDrives.size > 0) drainQueues();
  // Tens of animated nodes attached at once are one long message on the UI thread and a cold RenderThread: the engine puts both on the big cores.
  if ((animation?.commitAnimations() ?? 0) >= BULK_ANIMATED_NODES && engineInstalled) engineModule?.animatedBatch?.();
  gestures?.commitGestures(isLive);
  if (childrenInvalidated) { childrenInvalidated = false; detachRemovedAnimations(); }
  sweepRefs();
  stats.flushes++;
  stats.lastFlushMs = performance.now() - started;
  if (profile) {
    const scope = globalThis as { __svelteFlushLog?: unknown[] };
    scope.__svelteFlushLog ??= [];
    scope.__svelteFlushLog.push({ at: started, ms: stats.lastFlushMs, created: stats.lastCreated, cloned: stats.lastCloned, payloadMs: stats.payloadMs, createMs: stats.createMs, appendMs: stats.appendMs, completeMs: stats.completeMs });
  }
}

const noEvents: ReadonlyMap<string, string> = new Map();
/** Registration names (`topChange` to `onChange`) of the events a view emits; a raw text node has no view config. */
function eventNamesOf(viewName: string): ReadonlyMap<string, string> {
  return viewName === "RCTRawText" ? noEvents : viewConfig(viewName).events;
}

const pressHandlerNames = ["onPress", "onPressIn", "onPressOut", "onPressMove", "onLongPress", "onPressChange"];
/**
 * The press region of a node. A Text nested in a Text has no frame of its own: Fabric answers `measure` for it with no numbers (its words are laid out in the
 * paragraph, and the Android engine draws them there), which Pressability reads as "no region" and so never sees the finger leave. Its region is the paragraph's
 * (the nearest Text that is not nested), widened by the retention offset as any other: a press that starts on a span is cancelled when the finger goes that far
 * from the paragraph.
 */
function measurePressRegion(own: State, node: NativeNode, callback: Parameters<HostHandle["measure"]>[0]): void {
  let host = node;
  let hosted = own;
  while (hosted.viewName === "RCTVirtualText" && host.parent) {
    let up: NativeNode | null = host.parent;
    while (up && up.kind === "element" && up.name === "native-slot") up = up.parent;
    const next = up ? stateOf(up) : undefined;
    if (!next || !up) break;
    host = up;
    hosted = next;
  }
  handleFor(hosted, host).measure(callback);
}
const pressabilities = new WeakMap<NativeNode, Pressability>();
/** Pressability's responder handlers for a node that carries press handlers; created on first use and disposed when the handlers go away. */
function pressabilityFor(node: NativeNode): ResponderHandlers | undefined {
  const own = stateOf(node);
  let press = pressabilities.get(node);
  if (!own || navigationTags.has(node.name) || (!((own.flags & F_HAS_ACTIVE) !== 0 && node.name === "native-pressable") && !pressHandlerNames.some((name) => own.handlers[name]))) {
    if (press) { press.reset(); pressabilities.delete(node); }
    if (own && (own.flags & F_PRESSED) !== 0) { own.flags &= ~F_PRESSED; if ((own.flags & F_NATIVE_ACTIVE) === 0) onInvalidate(node, "props"); }
    return undefined;
  }
  if (!press) { press = new Pressability({}, (callback) => measurePressRegion(own, node, callback)); pressabilities.set(node, press); }
  const { handlers } = own;
  const props = displayedPropsOf(own);
  // React Native's `Pressable` takes `pressRetentionOffset` and hands Pressability `pressRectOffset`; the host reads the props itself, so it maps the name.
  const { pressRectOffset, pressRetentionOffset } = props as PressabilityConfig & { pressRetentionOffset?: PressabilityConfig["pressRectOffset"] };
  const userPressChange = handlers.onPressChange as unknown as PressabilityConfig["onPressChange"];
  const onPressChange: PressabilityConfig["onPressChange"] = (own.flags & F_HAS_ACTIVE) !== 0
    ? (pressed) => {
        if (((own.flags & F_PRESSED) !== 0) !== pressed) {
          if (pressed) own.flags |= F_PRESSED; else own.flags &= ~F_PRESSED;
          if ((own.flags & F_NATIVE_ACTIVE) === 0) onInvalidate(node, "props");
        }
        userPressChange?.(pressed);
      }
    : userPressChange;
  const rawHrefVal = node.peekProps().href;
  const rawHref = typeof rawHrefVal === "string" && rawHrefVal.startsWith("/") ? rawHrefVal : null;
  const userPressIn = handlers.onPressIn;
  const userPressOut = handlers.onPressOut;
  const linkSink = rawHref ? getLinkPrepareSink() : null;
  const onPressIn = rawHref && linkSink
    ? (ev: Parameters<Handler>[0]) => { getLinkPrepareSink()?.prepare(rawHref); userPressIn?.(ev); }
    : userPressIn;
  const onPressOut = rawHref && linkSink
    ? (ev: Parameters<Handler>[0]) => { getLinkPrepareSink()?.discard(rawHref); userPressOut?.(ev); }
    : userPressOut;
  press.configure({
    ...(props as PressabilityConfig),
    pressRectOffset: pressRectOffset ?? pressRetentionOffset,
    onPress: handlers.onPress, onPressIn, onPressOut, onPressMove: handlers.onPressMove, onLongPress: handlers.onLongPress,
    onPressChange,
  });
  return press.getEventHandlers();
}
/** A user's responder handler. Listener attributes go through `NativeNode.dispatcher`, which drops return values, so the raw function is read from the node. */
function userHandler(node: NativeNode, name: string): ((...args: unknown[]) => unknown) | undefined {
  const raw = node.listeners.get(name.slice(2)) ?? node.listeners.get(`${name[2]?.toLowerCase()}${name.slice(3)}`);
  if (raw) for (const listener of raw) return listener;
  return stateOf(node)?.handlers[name] as never;
}
const responder = createResponder<NativeNode>({
  parent: (node) => node.parent,
  handler: userHandler,
  pressability: pressabilityFor,
  // `blockNativeResponder` and `releaseNativeResponder` are not wired: RNGH 2 heard of a responder that blocks the native ones (its `onResponderGrant`
  // answered true) through React Native's `UIManager.setJSResponder`, which it patched into `handleSetJSResponder` of its module. RNGH 3 has no such
  // call (its module lost both, and its recognisers are cancelled by a handler's `cancelsJSResponder`, which the other direction needs no call for), so
  // a responder that answers true no longer holds RNGH's handlers back.
  // A node that was removed from the tree while it held the gesture (a link whose paragraph re-rendered without it, a screen that was popped) is no responder any more.
  mounted: isLive,
  abandon: (node) => {
    const press = pressabilities.get(node);
    if (press) { press.reset(); pressabilities.delete(node); }
    const own = stateOf(node);
    if (own && (own.flags & F_PRESSED) !== 0) {
      own.flags &= ~F_PRESSED;
      if ((own.flags & F_NATIVE_ACTIVE) === 0) onInvalidate(node, "props");
    }
  },
});

function dispatchEvent(target: unknown, topLevelType: string, nativeEvent: object): void {
  if (target) {
    if (topLevelType.startsWith("topTouch")) responder.touch(target as NativeNode, topLevelType, nativeEvent);
    else if (topLevelType === "topClick" && responder.click(target as NativeNode, nativeEvent)) return;
  }
  for (let node = target as NativeNode | null; node; node = node.parent) {
    const own = stateOf(node);
    const name = (own && eventNamesOf(own.viewName).get(topLevelType)) ?? `on${topLevelType.replace(/^top/, "")}`;
    if (own) {
      if (name === "onFocus") {
        const wasFocused = (own.flags & F_FOCUSED) !== 0;
        own.flags |= F_FOCUSED;
        if (!wasFocused) applyFocusWithinDelta(node, true);
        if ((own.flags & F_HAS_FOCUS) !== 0 && (own.flags & F_NATIVE_FOCUS) === 0) onInvalidate(node, "props");
      } else if (name === "onBlur") {
        const wasFocused = (own.flags & F_FOCUSED) !== 0;
        own.flags &= ~F_FOCUSED;
        if (wasFocused) applyFocusWithinDelta(node, false);
        if ((own.flags & F_HAS_FOCUS) !== 0 && (own.flags & F_NATIVE_FOCUS) === 0) onInvalidate(node, "props");
      } else if (name === "onLayout") {
        const layout = (nativeEvent as { layout?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown } }).layout;
        if ((own.flags & F_GRID_MEASURE) !== 0 && layout && typeof layout.width === "number" && layout.width > 0) {
          const prev = gridWidths.get(node) ?? 0;
          if (Math.abs(layout.width - prev) > 0.5) {
            gridWidths.set(node, layout.width);
            markDirectChildrenPropsDirty(node);
            onInvalidate(node, "children");
          }
        }
        if (resizeSubscribers.size > 0 && layout && typeof layout.width === "number" && typeof layout.height === "number") {
          const listeners = resizeSubscribers.get(own);
          if (listeners) {
            const rect: HostResizeRect = {
              x: typeof layout.x === "number" ? layout.x : 0,
              y: typeof layout.y === "number" ? layout.y : 0,
              width: layout.width,
              height: layout.height,
            };
            for (const listener of listeners) listener(rect);
          }
        }
      }
    }
    const handler = own?.handlers[name];
    // An element lowered from HTML gets the element the handler is on and the one the event came from, as a web event has (a lowered `<form>` finds the input an Enter came from by them: `hostSubmit`).
    if (handler) handler(own && (own.flags & F_HTML) !== 0 ? { nativeEvent, currentTarget: node, target } : { nativeEvent });
    if (own && name === "onChange") {
      // Component-level conveniences React Native's TextInput and Switch provide on top of the native `onChange`, after it, as there: a raw
      // `onChange` does not take them away (the bound value, `onChangeText`, `onValueChange`), and the edit's count is the one the next text is sent with.
      const event = nativeEvent as { text?: string; eventCount?: number; value?: boolean };
      if (typeof event.eventCount === "number") {
        own.eventCount = event.eventCount;
        if (typeof event.text === "string") nativeInputEcho.set(own, { text: event.text, count: event.eventCount });
      }
      const changeText = own.handlers.onChangeText as unknown as ((text: string) => void) | undefined;
      if (changeText && typeof event.text === "string") { changeText(event.text); return; }
      const valueChange = own.handlers.onValueChange as unknown as ((value: boolean) => void) | undefined;
      if (valueChange && typeof event.value === "boolean") { valueChange(event.value); return; }
    }
    if (handler) return;
    if (!topLevelType.startsWith("topTouch")) return; // only touch events bubble
  }
}

/**
 * `loadTransitions`, or null when Reanimated (or the animation layer) does not load: an app without it still ends its transitions, at once. The layer is also tried at the first layout read
 * (`layoutOf`), which cannot tell Svelte's measure for an `animate:` from a caller's own: that one fails silently, and the warning (once) is for the first animation that cannot be played.
 */
let transitionsFailure: unknown;
let transitionsFailed = false;
let transitionsWarned = false;
function ensureTransitions(announce: boolean): TransitionsModule | null {
  if (transitions) return transitions;
  if (!transitionsFailed) {
    try {
      const module = loadTransitions();
      module.warmUp();
      return module;
    } catch (error) {
      transitionsFailed = true;
      transitionsFailure = error;
    }
  }
  if (announce && !transitionsWarned) {
    transitionsWarned = true;
    console.warn("[Svelte transitions] react-native-reanimated did not load, so transitions and animate: end at once instead of playing", transitionsFailure);
  }
  return null;
}

/** One read of React Native's layout of the committed tree for a node's shadow node: `[x, y, width, height]` in the window. */
function readBox(current: State, includeTransform: boolean): Rect | null {
  const box = current.node ? binding?.getBoundingClientRect?.(current.node, includeTransform) : undefined;
  return box ? { x: box[0] as number, y: box[1] as number, width: box[2] as number, height: box[3] as number } : null;
}

/** What is pending is committed before a layout is read (Svelte reads one right after it changed the tree), unless it only paints: `animate:` reads every item's box after it started the items before it, and committing each would mount the list a few items at a time. */
function commitBeforeRead(): void {
  if (layoutPending) flush();
}

/**
 * A layout read is the first sign of an `animate:` or a transition that measures: Svelte reads where the items are before it changes the tree and where they are after, and then
 * starts the animations that draw the move. That is two commits, the new tree (which the host commits in the microtask after the change, or before the read that needs it) and the
 * animations' first frames. The Android engine applies each commit in a message of its own, and a frame drawn between the two shows the new tree untransformed (a flip's items in their
 * new places, a slide's element whole), so the engine is asked, at the first read, to hold what is committed and to apply it together (`holdMounts`; the engine's SPEC.md, "Transaction
 * order"). The hold ends with the second commit, or after a few dozen microtasks when no second commit comes (a read that no animation follows), or by itself after 100 ms. (Not
 * `setImmediate`: here it runs before the microtasks that follow the read, and would end the hold before the first commit.)
 */
let mountsHeld = false;
let heldCommits = 0;
let heldHops = 0;
/** Microtask hops a hold waits for the second commit: all of Svelte's work after a read (the commit of the change, the animations that start one another, the wait for them) is well inside. */
const HOLD_HOPS = 24;
function holdMounts(): void {
  if (mountsHeld || !engineInstalled || !engineModule?.holdMounts) return;
  mountsHeld = true;
  heldCommits = 0;
  heldHops = HOLD_HOPS;
  engineModule.holdMounts();
  queueMicrotask(heldHop);
}
function heldHop(): void {
  if (!mountsHeld) return;
  if (--heldHops > 0) queueMicrotask(heldHop);
  else releaseMounts();
}
function releaseMounts(): void {
  if (!mountsHeld) return;
  mountsHeld = false;
  engineModule?.releaseMounts?.();
}

/**
 * A node's own size, before any transform (`clientWidth`, `clientHeight`, the `width` a transition reads), from the committed tree. Null for a node that has no view yet.
 */
function sizeOf(node: NativeNode): { width: number; height: number } | null {
  if (!binding?.getBoundingClientRect) return null;
  holdMounts();
  commitBeforeRead();
  const current = stateOf(node);
  const box = current ? readBox(current, false) : null;
  return box ? { width: box.width, height: box.height } : null;
}

/** What the transforms of an ancestor (and of everything above it, and a scroll offset) do to a point inside it: `x' = sx * x + tx`, `y' = sy * y + ty`; exact for translations and scales. */
type Affine = { sx: number; sy: number; tx: number; ty: number };
const IDENTITY: Affine = { sx: 1, sy: 1, tx: 0, ty: 0 };
/** The ancestors read in this JS task, by the host state they were read for: a list of items under one parent asks the same two questions of it once each, not once per item. A commit empties it. */
let affines: Map<State, Affine> | null = null;

/**
 * What the transforms of the node's ancestors do to what is inside them: the nearest ancestor that has a view is read with and without its transforms, and React Native applies the flag to
 * the whole chain up to the root (scroll offsets are among them), so the two boxes give the map that takes the layout box of a child to where it is drawn. A translation and a scale are exact;
 * a rotation is not (the map is read off an axis-aligned box). A scroll view's own box is not moved by its scroll offset, only what is inside it, so for a direct child of one the read is made through
 * its content container.
 */
function ancestorMap(node: NativeNode): Affine {
  for (let up = node.parent; up; up = up.parent) {
    let view = stateOf(up);
    if (!view?.node) continue;
    if (view.viewName === "RCTScrollView") {
      const content = stateOf(contentNode(up));
      if (content?.node) view = content;
    }
    if (affines === null) {
      affines = new Map();
      queueMicrotask(() => { affines = null; });
    }
    let map = affines.get(view);
    if (map === undefined) {
      const moved = readBox(view, true);
      const laid = readBox(view, false);
      const sx = moved && laid && laid.width > 0 ? moved.width / laid.width : 1;
      const sy = moved && laid && laid.height > 0 ? moved.height / laid.height : 1;
      map = moved && laid ? { sx, sy, tx: moved.x - sx * laid.x, ty: moved.y - sy * laid.y } : IDENTITY;
      affines.set(view, map);
    }
    return map;
  }
  return IDENTITY;
}

/**
 * A node's box as `getBoundingClientRect` reports it, from React Native's synchronous layout read of the committed tree: its layout box moved by its own transform about its origin, then by
 * what its ancestors' transforms do (`ancestorMap`). The own transform is in the units of the space the node is in, which its ancestors scale with everything in it, so it comes first: under
 * a parent scaled by 2, an animation that has moved the node 12.5 has moved it 25 in the window. It is the transform an animation of the node draws now when one does (the UI thread draws it,
 * the committed tree does not have it), and the one its style gives it otherwise. A rotation is not applied. Null for a node that has no view yet.
 */
function layoutOf(node: NativeNode): Rect | null {
  if (!binding?.getBoundingClientRect) return null;
  // When Android's native EngineAnimator is available, paint-only transitions and animate:flip run
  // natively without Reanimated; avoid eagerly loading Reanimated's second VM on layout reads.
  const canUseEngineAnimator = engineInstalled && typeof engineModule?.engineAnimate === "function";
  const module = canUseEngineAnimator ? transitions : ensureTransitions(false);
  holdMounts(); // after any load, which takes longer than the engine waits for a hold to end
  commitBeforeRead();
  const current = stateOf(node);
  const laid = current ? readBox(current, false) : null;
  if (!laid) return null;
  const drawn = engineDrawnTransform(node) ?? (node.dom?.animation ? module?.drawnTransform(node) ?? null : null);
  const style = effectiveStyle(node.peekProps(), node.dom?.inline ?? null);
  const ops = drawn?.ops ?? transformOps(style.transform);
  const own = ops.length === 0 ? laid : transformRect(laid, ops, parseOrigin(drawn?.origin ?? style.transformOrigin, laid));
  const map = ancestorMap(node);
  return { x: map.sx * own.x + map.tx, y: map.sy * own.y + map.ty, width: map.sx * own.width, height: map.sy * own.height };
}

/**
 * The shadow node of a node's view, made again under the same tag and attached to no tree: what Reanimated needs to forget the tag (`forgetAnimatedValues`). Its props must stay `{}`: a prop
 * that makes it a node of its own kind (a form control's, `FormsView`) makes React Native delete the live view of that tag when the ghost is collected (`FabricMountingManager`).
 * A node that has animated values of its own is left alone: forgetting the tag takes those away too (`ownsAnimatedValues`).
 */
function forgetAnimated(node: NativeNode): void {
  const current = stateOf(node);
  if (!binding || !current?.node || (current.flags & F_FOREIGN) !== 0 || !animation || current.viewName === "RCTVirtualText") return; // a span of a text has no view, and no registry entry
  if (animation.ownsAnimatedValues(node, mergeHostProps(node.peekProps()))) return;
  let top = node;
  while (top.parent) top = top.parent;
  for (const root of roots.values()) {
    if (root.node !== top) continue;
    animation.forgetAnimatedValues(binding.createNode(current.tag, "RCTView", root.rootTag, {}, node));
    return;
  }
}

let engineReleaseQueued = false;
function releaseAfterEngineAnimate(): void {
  if (!mountsHeld || engineReleaseQueued) return;
  engineReleaseQueued = true;
  queueMicrotask(() => {
    engineReleaseQueued = false;
    releaseMounts();
  });
}

const animationDriver: AnimationDriver = {
  animate: (node, keyframes, options) => {
    if (engineInstalled && engineModule?.engineAnimate) {
      const own = stateOf(node);
      if (own && (own.flags & F_FOREIGN) === 0 && own.viewName !== "RCTVirtualText") {
        const nativeAnim = tryEngineAnimate(engineModule, node, own.tag, keyframes, options);
        if (nativeAnim !== null) {
          if (mountsHeld) releaseAfterEngineAnimate();
          return nativeAnim;
        }
      }
    }
    return ensureTransitions(true)?.animate(node, keyframes, options) ?? new InstantAnimation();
  },
  getAnimations: (node) => {
    const engineAnims = engineGetAnimations(node);
    const reanimatedAnims = transitions?.getAnimations(node) ?? [];
    return engineAnims.length === 0 ? reanimatedAnims : reanimatedAnims.length === 0 ? engineAnims : [...engineAnims, ...reanimatedAnims];
  },
  layout: layoutOf,
  size: sizeOf,
  forget: forgetAnimated,
};

let handlerRegistered = false;
let bootLogged = false;

/** Mounts a Svelte component as the content of a Fabric surface and returns the component's exports. */
export function startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props: Props): Record<string, unknown> {
  const hasDirectGlobal = typeof (globalThis as { __svelteDirectEngine?: unknown }).__svelteDirectEngine === "object" && (globalThis as { __svelteDirectEngine?: unknown }).__svelteDirectEngine !== null;
  if (!binding && !hasDirectGlobal) throw new Error("nativeFabricUIManager is not installed; the Fabric host needs the new architecture");
  if (!engineTried) {
    engineTried = true;
    const engine = probeEngine() as { install: (reanimatedReady: boolean) => boolean; dispatchCommand?: (tag: number, name: string, args: unknown[]) => void } | null;
    reanimatedAtInstall = typeof (globalThis as { __reanimatedModuleProxy?: unknown }).__reanimatedModuleProxy !== "undefined";
    engineInstalled = engine ? engine.install(reanimatedAtInstall) : false;
    engineModule = engine as typeof engineModule;
    const islandDriver = binding
      ? createFabricIslandDriver(engineModule as ForeignEngineBridgeModule | null, announceReanimated)
      : null;
    const directForeignAdapter = islandDriver ? new FabricForeignSlotAdapter(islandDriver) : null;
    directRuntime = (engineInstalled || hasDirectGlobal)
      ? maybeInstallDirectRuntime(engineModule as DirectEngineModuleLike | null, {
          foreignAdapter: directForeignAdapter,
          resolveAssetSource,
          onReanimatedLoaded: announceReanimated,
        })
      : null;
    setEngineAnimatorHost(engineInstalled ? engineModule : null);
    setMountBooster(engineInstalled && engineModule?.boostMount ? () => { engineModule?.boostMount?.(); } : null);
    // Now, when Reanimated is already loaded (a load that came before the engine did); at the load otherwise, whoever makes it.
    onReanimatedLoaded(announceReanimated);
    const published = (globalThis as { __svelteFabric?: { engine: boolean; directEngine?: boolean } }).__svelteFabric;
    if (published) {
      published.engine = engineInstalled;
      published.directEngine = directRuntime !== null;
    }
  }
  if (directRuntime) {
    const instance = directRuntime.startSurface(rootTag, App, props);
    if (!bootLogged) {
      bootLogged = true;
      mark("first commit");
      console.log(`[Svelte boot] ${bootSummary()} (directEngine=true)`);
      onFirstCommit();
      setTimeout(runBootTasks, 0);
    }
    requireOptionalNativeModule<{ hide: () => void }>("ExpoSplashScreen")?.hide();
    return instance;
  }
  if (!binding) throw new Error("nativeFabricUIManager is not installed; the Fabric host needs the new architecture");
  installIosMotionGestureBridge();
  if (!handlerRegistered) { binding.registerEventHandler(dispatchEvent); handlerRegistered = true; }
  setInvalidationSink(onInvalidate);
  setTransitionSink(onTransition);
  setUnlinkSink(onUnlink);
  setAnimationDriver(animationDriver);
  setRefSink(earlyRef);
  const node = new NativeNode("fragment");
  node.surfaceRoot = true;
  const root: Root = { rootTag, node, instance: null };
  roots.set(rootTag, root);
  dirty.add(node);
  let instance: Record<string, unknown>;
  try {
    instance = mount(App, { target: node, renderer, props }) as Record<string, unknown>;
    root.instance = instance;
  } catch (error) {
    roots.delete(rootTag);
    dirty.delete(node);
    throw error;
  }
  flush();
  if (!bootLogged) {
    bootLogged = true;
    // Dismiss any native frame-0 startup chrome overlay atomically after the first Fabric commit
    // (when the Android engine is active, `MountingManager.apply` dismisses it inside the mount transaction).
    if (!engineInstalled) {
      requireOptionalNativeModule<{ dismissStartupChrome?: () => boolean }>("SvelteNavigation")?.dismissStartupChrome?.();
      requireOptionalNativeModule<{ dismissStartupChrome?: () => boolean }>("SvelteEngine")?.dismissStartupChrome?.();
    }
    mark("first commit");
    console.log(`[Svelte boot] ${bootSummary()}`);
    onFirstCommit(); // the updates store records a successful launch and starts the background check the build asked for
    setTimeout(runBootTasks, 0); // what waits for the first commit (React Native's Keyboard), after what the first screen started
  }
  // React Native's Java mounting never reports content for engine surfaces, so Expo's splash screen would wait forever.
  if (engineInstalled) requireOptionalNativeModule<{ hide: () => void }>("ExpoSplashScreen")?.hide();
  return instance;
}

/**
 * Synchronously commits the Fabric tree containing `node` when attached to a live surface.
 * Used by `expo-svelte/react` in `resetAfterCommit` so shadow nodes exist before React layout effects and refs (e.g. Reanimated `useAnimatedRef`) run.
 */
export function flushHostNode(node: NativeNode): void {
  if (directRuntime) {
    directRuntime.flush();
    return;
  }
  if (flushing || !binding) return;
  let top = node;
  while (top.parent) top = top.parent;
  if (!top.surfaceRoot) return;
  dirty.add(node);
  let ancestor: NativeNode | null = node;
  while (ancestor && !ancestor.surfaceRoot && stateOf(ancestor) === null) ancestor = ancestor.parent;
  if (ancestor) dirty.add(ancestor);
  flush();
}

/**
 * Returns (creating `State` if needed) a live `HostHandle` for a host `NativeNode`.
 * Used by `expo-svelte/react` to satisfy React `ref` (`getPublicInstance`) with the same deferred-until-committed handle as Svelte refs.
 */
export function hostHandleFor(node: NativeNode): HostHandle {
  if (directRuntime) return directRuntime.host.handleForNode(node) as unknown as HostHandle;
  const existing = stateOf(node);
  if (existing) return handleFor(existing, node);
  const entry = viewNames[node.name];
  let viewName = node.name;
  if (entry !== undefined) {
    try {
      viewName = typeof entry === "function" ? entry(node.peekProps() as Record<string, unknown>) : entry;
    } catch {
      viewName = node.name;
    }
  }
  if (node.name === "native-foreign" && viewName !== "native-foreign") registerForeign(viewName);
  return handleFor(state(node, viewName), node);
}

export function stopSurface(rootTag: number): void {
  if (directRuntime) {
    directRuntime.stopSurface(rootTag);
    return;
  }
  const root = roots.get(rootTag);
  if (!root || !binding) return;
  if (root.instance) void unmount(root.instance);
  roots.delete(rootTag);
  detachRemovedAnimations();
  sweepRefs();
  releaseRefs(root.node);
  binding.completeRoot(rootTag, binding.createChildSet(rootTag));
}
mark("host");

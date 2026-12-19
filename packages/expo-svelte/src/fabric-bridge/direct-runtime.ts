/**
 * Live Runtime Controller for the Direct Svelte Engine (`src/fabric-bridge/direct-runtime.ts`).
 *
 * Bridges `SvelteEngineModule` (`directEvent`, `holdMounts`, `dispatchCommand`, `engineAnimate`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional lazy `ForeignSlotAdapter`.
 *
 * Kept in `src/fabric-bridge/` so `src/direct/` remains 100% air-gapped (Law 4).
 */

import { dynamicStyleOf, stateStylesOf } from "../classes.ts";
import { getColorSchemeOverride, onColorSchemeOverride } from "../color-scheme-state.ts";
import {
  DirectHost,
  Kind,
  createDefaultDirectHostContext,
  getDirectEngineJsi,
  type DirectHostHandle,
  type DirectHostHooks,
  type DirectResolvedAsset,
  type DirectSurfaceConfig,
  type ForeignSlotAdapter,
  type GlobalDirectEngineJsi,
  type KindValue,
} from "../direct/index.ts";
import { addDirectionListener, getDirection } from "../direction.ts";
import { mergeHostProps } from "../native-props.ts";
import renderer, {
  InstantAnimation,
  NativeNode,
  setAnimationDriver,
  setInvalidationSink,
  setRefSink,
  setTransitionSink,
  setUnlinkSink,
  type AnimationDriver,
} from "../renderer.ts";
import { registerHostResizeObserver } from "../resize-observer.ts";
import { getLinkPrepareSink } from "../router-hooks.ts";
import { extractUiStyle, hasUiSignal, type UiStyleEntry } from "../ui-state-core.ts";
import type { UiDriveAttachment } from "../ui-state.ts";
import type { AnimationTarget } from "../fabric/animation.ts";
import { mount, unmount, untrack, type Component } from "../fabric/deps-svelte.ts";
import { engineGetAnimations, tryEngineAnimate, type EngineAnimatorHost } from "../fabric/engine-animator.ts";
import { navigationTags } from "../fabric/navigation.ts";
import { Pressability, type PressabilityConfig, type ResponderHandlers } from "../fabric/pressability.ts";
import { loadReanimated } from "../fabric/reanimated-load.ts";
import { createResponder } from "../fabric/responder.ts";

export interface DirectEventEnvelope {
  readonly tag?: number;
  readonly name?: string;
  readonly payload?: string | Record<string, unknown>;
}

export interface DirectEngineModuleLike extends Omit<Partial<EngineAnimatorHost>, "addListener"> {
  addListener?(eventName: "directEvent", listener: (event: DirectEventEnvelope) => void): { remove(): void };
  addListener?(eventName: "animFinish", listener: (payload: { id: number; finished: boolean }) => void): { remove(): void };
  addListener?(eventName: string, listener: (event: DirectEventEnvelope) => void): { remove(): void };
  holdMounts?(): void;
  releaseMounts?(): void;
  dispatchCommand?(tag: number, name: string, args: unknown[]): void;
  setNativeProps?(tag: number, props: Record<string, unknown>): void;
  reanimatedLoaded?(): void;
  animatedBatch?(): void;
  setDirectLayoutAnim?(tag: number, flags: number): boolean;
  engineArmFlip?(tag: number, durationMs: number, easing: number): boolean;
}

export interface DirectRuntimeOptions {
  readonly jsi: GlobalDirectEngineJsi;
  readonly engineModule?: DirectEngineModuleLike | null;
  readonly foreignAdapter?: ForeignSlotAdapter | null;
  readonly readWindowConfig?: () => DirectSurfaceConfig;
  readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
  readonly subscribeColorScheme?: (onChange: (scheme: "light" | "dark") => void) => () => void;
  readonly onFirstCommit?: (surfaceId: number) => void;
  readonly onReanimatedLoaded?: () => void;
  readonly onError?: (error: unknown) => void;
}

export interface DirectRuntimeStats {
  readonly directEngine: true;
  readonly surfaces: number;
  readonly activeSlots: number;
  readonly pendingReclaimSlots: number;
  readonly atoms: number;
  readonly foreignSlots: number;
}

export interface DirectRuntimeController {
  readonly host: DirectHost;
  startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props: Props): Record<string, unknown>;
  stopSurface(rootTag: number): void;
  flush(): void;
  handleDirectEvent(tag: number, name: string, payload: string | Record<string, unknown>): boolean;
  stats(): DirectRuntimeStats;
  dispose(): void;
}

interface MountedDirectSurface {
  readonly rootTag: number;
  readonly rootNode: NativeNode;
  instance: Record<string, unknown> | null;
}

const PRESS_HANDLER_NAMES = ["onPress", "onPressIn", "onPressOut", "onPressMove", "onLongPress", "onPressChange"] as const;

const ANIMATION_ATTRIBUTES = new Set(["animatedStyle", "animatedProps", "entering", "exiting", "layout"]);
const CSS_ANIMATION_KEY = /^(?:animation[A-Z]|transition(?:[A-Z]|$))/;
const BULK_ANIMATED_NODES = 8;

type AnimationModule = typeof import("../fabric/animation.ts");
type GesturesModule = typeof import("../fabric/gestures.ts");

function styleHasCssAnimKey(style: unknown): boolean {
  if (Array.isArray(style)) {
    for (let i = 0; i < style.length; i++) if (styleHasCssAnimKey(style[i])) return true;
    return false;
  }
  if (!style || typeof style !== "object") return false;
  for (const key in style as Record<string, unknown>) {
    const c = key.charCodeAt(0);
    if ((c === 97 || c === 116) && CSS_ANIMATION_KEY.test(key)) return true;
  }
  return false;
}

function isPlainStyleValues(style: unknown): boolean {
  if (Array.isArray(style)) {
    for (let i = 0; i < style.length; i++) if (!isPlainStyleValues(style[i])) return false;
    return true;
  }
  if (!style || typeof style !== "object") return true;
  const obj = style as Record<string, unknown>;
  for (const key in obj) {
    const v = obj[key];
    if (v !== null && (typeof v === "object" || typeof v === "function")) return false;
    const c = key.charCodeAt(0);
    if ((c === 97 || c === 116) && CSS_ANIMATION_KEY.test(key)) return false;
  }
  return true;
}

function attrsWantAnimation(attrs: Readonly<Record<string, unknown>>, loaded: boolean): boolean {
  for (const key in attrs) {
    if (ANIMATION_ATTRIBUTES.has(key)) return true;
    const c = key.charCodeAt(0);
    if ((c === 97 || c === 116) && CSS_ANIMATION_KEY.test(key)) return true;
  }
  if (styleHasCssAnimKey(attrs.style)) return true;
  return loaded ? !isPlainStyleValues(attrs.style) : false;
}

function kindToViewName(kind: KindValue): string {
  switch (kind) {
    case Kind.Text: return "RCTText";
    case Kind.Scroll: return "RCTScrollView";
    case Kind.Input: return "AndroidTextInput";
    case Kind.Switch: return "AndroidSwitch";
    case Kind.Progress: return "AndroidProgressBar";
    case Kind.Image: return "RCTImageView";
    case Kind.Modal: return "RCTModalHostView";
    default: return "RCTView";
  }
}

function isDisabledAttrs(attrs: Readonly<Record<string, unknown>>): boolean {
  return (
    attrs.disabled === true ||
    attrs.nativeDisabled === true ||
    (attrs.editable === false && attrs.readOnly !== true && attrs.nativeReadOnly !== true)
  );
}

const DIRECT_STATE_ACTIVE = 1 << 0;
const DIRECT_STATE_FOCUS = 1 << 1;
const DIRECT_STATE_FOCUS_WITHIN = 1 << 2;

function resolveInteractiveStyle(
  style: unknown,
  isDisabled: boolean,
  isFocused: boolean,
  isPressed: boolean,
  isFocusWithin: boolean,
  attrs: Readonly<Record<string, unknown>>,
  node: NativeNode,
  outFlags: { mask: number },
): unknown {
  if (Array.isArray(style)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < style.length; i++) {
      const item = style[i];
      const next = resolveInteractiveStyle(item, isDisabled, isFocused, isPressed, isFocusWithin, attrs, node, outFlags);
      if (next !== item) {
        if (out === undefined) out = style.slice();
        out[i] = next;
      }
    }
    return out ?? style;
  }
  if (style === null || typeof style !== "object") return style;
  const dyn = dynamicStyleOf(style);
  if (dyn !== undefined) {
    if (dyn.hasActive) outFlags.mask |= DIRECT_STATE_ACTIVE;
    if (dyn.hasFocus) outFlags.mask |= DIRECT_STATE_FOCUS;
    if (dyn.hasFocusWithin) outFlags.mask |= DIRECT_STATE_FOCUS_WITHIN;
    return dyn.resolve(isDisabled, isFocused, isPressed, isFocusWithin, attrs, dyn.hasDataAttr ? node.peekProps() : undefined);
  }
  const map = stateStylesOf(style);
  if (map === undefined) return style;
  if (map.active !== undefined || map["focus+active"] !== undefined) outFlags.mask |= DIRECT_STATE_ACTIVE;
  if (map.focus !== undefined || map["focus+active"] !== undefined) outFlags.mask |= DIRECT_STATE_FOCUS;
  if (isDisabled && map.disabled !== undefined) return map.disabled;
  if (!isDisabled) {
    if (isFocused && isPressed && map["focus+active"] !== undefined) return map["focus+active"];
    if (isFocused && map.focus !== undefined) return map.focus;
    if (isPressed && map.active !== undefined) return map.active;
  }
  return style;
}

const TOUCH_TOP_LEVEL: Readonly<Record<string, string>> = {
  touchStart: "topTouchStart",
  touchMove: "topTouchMove",
  touchEnd: "topTouchEnd",
  touchCancel: "topTouchCancel",
};

function defaultReadWindowConfig(): DirectSurfaceConfig {
  let widthDp = 390;
  let heightDp = 844;
  let density = 2;
  let fontScale = 1;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RN lookup only when Direct runtime boots on device
    const dimsMod = require("react-native/Libraries/Utilities/Dimensions") as {
      default?: { get(dim: "window" | "screen"): { width?: number; height?: number; scale?: number; fontScale?: number } };
      get?(dim: "window" | "screen"): { width?: number; height?: number; scale?: number; fontScale?: number };
    };
    const dims = dimsMod.default ?? dimsMod;
    const win = dims?.get?.("window");
    if (win) {
      if (typeof win.width === "number" && win.width > 0) widthDp = win.width;
      if (typeof win.height === "number" && win.height > 0) heightDp = win.height;
      if (typeof win.scale === "number" && win.scale > 0) density = win.scale;
      if (typeof win.fontScale === "number" && win.fontScale > 0) fontScale = win.fontScale;
    }
  } catch {
    // Offline unit test or headless runtime without React Native Dimensions.
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RN lookup only when Direct runtime boots on device
    const prMod = require("react-native/Libraries/Utilities/PixelRatio") as {
      default?: { get(): number };
      get?(): number;
    };
    const pr = prMod.default ?? prMod;
    const s = pr?.get?.();
    if (typeof s === "number" && s > 0) density = s;
  } catch {
    // Fallback to Dimensions scale or default 2.
  }
  let rtl: boolean;
  try {
    rtl = getDirection() === "rtl";
  } catch {
    rtl = false;
  }
  return { widthDp, heightDp, density, fontScale, rtl };
}

function lazyAppearance(): { getColorScheme(): string | null | undefined; addChangeListener(listener: () => void): { remove(): void } } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RN lookup only when Direct runtime boots on device
    const mod = require("react-native/Libraries/Utilities/Appearance") as {
      default?: { getColorScheme(): string | null | undefined; addChangeListener(listener: () => void): { remove(): void } };
      getColorScheme?(): string | null | undefined;
      addChangeListener?(listener: () => void): { remove(): void };
    };
    const app = mod.default ?? mod;
    return app && typeof app.getColorScheme === "function" ? (app as { getColorScheme(): string | null | undefined; addChangeListener(listener: () => void): { remove(): void } }) : null;
  } catch {
    return null;
  }
}

function defaultSubscribeColorScheme(onChange: (scheme: "light" | "dark") => void): () => void {
  const resolveScheme = (): "light" | "dark" => {
    const override = getColorSchemeOverride();
    if (override) return override;
    return lazyAppearance()?.getColorScheme() === "dark" ? "dark" : "light";
  };
  onChange(resolveScheme());
  const stopOverride = onColorSchemeOverride(() => onChange(resolveScheme()));
  const appSub = lazyAppearance()?.addChangeListener(() => onChange(resolveScheme())) ?? null;
  return () => {
    stopOverride();
    appSub?.remove();
  };
}

function parseEventPayload(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    if (raw.length === 0) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return raw;
}

function readPressHandler(node: NativeNode, attrs: Readonly<Record<string, unknown>>, name: string): ((...args: unknown[]) => unknown) | undefined {
  const fromAttr = attrs[name];
  if (typeof fromAttr === "function") return fromAttr as (...args: unknown[]) => unknown;
  const raw = node.listeners.get(name.slice(2)) ?? node.listeners.get(`${name[2]?.toLowerCase()}${name.slice(3)}`);
  if (raw) {
    for (const listener of raw) return listener;
  }
  return undefined;
}

/** Creates a self-contained Direct Engine runtime controller (live Hermes or deterministic unit test). */
export function createDirectRuntime(options: DirectRuntimeOptions): DirectRuntimeController {
  const engineMod = options.engineModule ?? null;
  const foreignAdapter = options.foreignAdapter ?? null;

  // Lazy Reanimated & RNGH bridges (loaded only on first animated/gesture node -> 0 boot tax on plain screens).
  let animationMod: AnimationModule | null = null;
  let gesturesMod: GesturesModule | null = null;
  let reanimatedNotified = false;
  const animTargets = new WeakMap<NativeNode, AnimationTarget>();
  const animatedNodes = new WeakSet<NativeNode>();
  const gestureNodes = new WeakSet<NativeNode>();

  // Interactive pseudo-state tracking (`active:`, `focus:`, `focus-within:`, `disabled:`, `aria-*:`, `data-*:`).
  const pressedNodes = new WeakSet<NativeNode>();
  const focusedNodes = new WeakSet<NativeNode>();
  const interactiveFlags = new WeakMap<NativeNode, number>();
  const focusWithinCounts = new WeakMap<NativeNode, number>();
  const focusedAncestors = new WeakMap<NativeNode, readonly NativeNode[]>();

  // Declarative `uiStyle` (`scrollY`/`scrollX`/`keyboardHeight`/`uiState`) attachments.
  const uiDriveRecords = new Map<NativeNode, { tag: number; entries: readonly UiStyleEntry[]; handle: UiDriveAttachment | null }>();
  const pendingUiDrives = new Set<NativeNode>();

  const loadAnimation = (): AnimationModule => {
    if (animationMod) return animationMod;
    loadReanimated();
    if (!reanimatedNotified) {
      reanimatedNotified = true;
      options.onReanimatedLoaded?.();
      try {
        engineMod?.reanimatedLoaded?.();
      } catch (err) {
        console.warn("expo-svelte: Direct reanimatedLoaded hook failed", err);
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy Reanimated load on first animated node
    animationMod = require("../fabric/animation.ts") as AnimationModule;
    return animationMod;
  };

  const loadGestures = (): GesturesModule => {
    if (gesturesMod) return gesturesMod;
    // RNGH UI-thread callbacks require Reanimated/Worklets initialized first.
    loadAnimation();
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RNGH load on first gesture node
    gesturesMod = require("../fabric/gestures.ts") as GesturesModule;
    return gesturesMod;
  };

  const setDirectLayoutAnimFn = engineMod?.setDirectLayoutAnim
    ? (tag: number, flags: number) => { engineMod.setDirectLayoutAnim?.(tag, flags); }
    : undefined;

  const targetFor = (node: NativeNode, tag: number, kind: KindValue): AnimationTarget => {
    let target = animTargets.get(node);
    const viewName = kindToViewName(kind);
    if (!target) {
      target = {
        tag,
        viewName,
        node: null,
        propsDirty: true,
        declares: kind === Kind.Modal ? (k) => k === "animationType" : undefined,
        setDirectLayoutAnim: setDirectLayoutAnimFn,
      };
      animTargets.set(node, target);
    } else {
      target.tag = tag;
      target.viewName = viewName;
      target.propsDirty = true;
    }
    return target;
  };

  const hooks: DirectHostHooks = {
    prepareProps(rawNode, tag, kind, attrs) {
      const node = rawNode as NativeNode;
      let next: Record<string, unknown> = attrs as Record<string, unknown>;

      // 1. Resolve interactive pseudo-state & attribute styles (`disabled:`, `focus:`, `active:`, `focus-within:`, `aria-*:`, `data-*:`).
      if (next.style !== undefined) {
        const isDisabled = isDisabledAttrs(next);
        if (isDisabled) pressedNodes.delete(node);
        const stateFlags = { mask: 0 };
        const isFocused = focusedNodes.has(node);
        const isPressed = pressedNodes.has(node);
        const isFocusWithin = (focusWithinCounts.get(node) ?? 0) > 0;
        const resolvedStyle = resolveInteractiveStyle(next.style, isDisabled, isFocused, isPressed, isFocusWithin, next, node, stateFlags);
        if (stateFlags.mask !== 0) interactiveFlags.set(node, stateFlags.mask);
        else interactiveFlags.delete(node);
        if (resolvedStyle !== next.style) {
          next = { ...next, style: resolvedStyle };
        }
      } else {
        interactiveFlags.delete(node);
      }

      // 2. Extract declarative `uiStyle` (`scrollY`/`scrollX`/`keyboardHeight`/`uiState`) entries.
      if (kind !== Kind.Foreign && (uiDriveRecords.has(node) || hasUiSignal(next.style))) {
        const extracted = extractUiStyle(next.style);
        if (extracted.entries.length > 0) {
          const prev = uiDriveRecords.get(node);
          uiDriveRecords.set(node, { tag, entries: extracted.entries, handle: prev?.handle ?? null });
          pendingUiDrives.add(node);
        } else {
          const prev = uiDriveRecords.get(node);
          if (prev) {
            prev.handle?.dispose();
            uiDriveRecords.delete(node);
            pendingUiDrives.delete(node);
          }
        }
        if (extracted.staticStyle !== next.style) {
          next = { ...next, style: extracted.staticStyle };
        }
      }

      // 3. Reanimated (`animatedStyle`, `animatedProps`, CSS animations/transitions, `entering`/`exiting`/`layout`, inline SharedValues).
      // Foreign nodes run their own Fabric Reanimated attachment inside `fabric-island-driver.ts`.
      if (kind !== Kind.Foreign) {
        const wasAnim = animatedNodes.has(node);
        if (wasAnim || attrsWantAnimation(next, animationMod !== null)) {
          const anim = loadAnimation();
          animatedNodes.add(node);
          next = anim.animationProps(node, targetFor(node, tag, kind), next);
        }
      }

      // 4. RNGH gestures (`gesture={Gesture.Pan()...}`).
      if (next.gesture !== undefined || gestureNodes.has(node)) {
        const gest = loadGestures();
        if (next.gesture !== undefined) gestureNodes.add(node);
        next = gest.gestureProps(node, targetFor(node, tag, kind), next);
      }

      return next;
    },

    onPostFlush(_surfaceId, hadRemovals) {
      if (animationMod) {
        const fresh = animationMod.commitAnimations();
        if (fresh >= BULK_ANIMATED_NODES) engineMod?.animatedBatch?.();
        if (hadRemovals) animationMod.sweepAnimations((n: NativeNode) => host.isLiveNode(n));
      }
      if (gesturesMod) {
        gesturesMod.commitGestures((n: NativeNode) => host.isLiveNode(n));
        if (hadRemovals) gesturesMod.sweepGestures((n: NativeNode) => host.isLiveNode(n));
      }
      if (pendingUiDrives.size > 0) {
        for (const node of [...pendingUiDrives]) {
          pendingUiDrives.delete(node);
          const rec = uiDriveRecords.get(node);
          if (!rec) continue;
          rec.handle?.dispose();
          if (!host.isLiveNode(node)) {
            uiDriveRecords.delete(node);
            continue;
          }
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy native ui-state binder only when a node actually uses uiStyle signals
          const uiMod = require("../ui-state.ts") as typeof import("../ui-state.ts");
          rec.handle = uiMod.attachUiEntries(rec.tag, rec.entries);
        }
      }
    },

    onNodeUnmounted(rawNode) {
      const node = rawNode as NativeNode;
      if (animationMod && animatedNodes.has(node)) {
        animationMod.detachAnimation(node);
        animatedNodes.delete(node);
      }
      if (gesturesMod && gestureNodes.has(node)) {
        gesturesMod.detachGesture(node);
        gestureNodes.delete(node);
      }
      const uiRec = uiDriveRecords.get(node);
      if (uiRec) {
        uiRec.handle?.dispose();
        uiDriveRecords.delete(node);
        pendingUiDrives.delete(node);
      }
      pressedNodes.delete(node);
      if (focusedNodes.delete(node)) applyFocusWithin(node, false);
      interactiveFlags.delete(node);
      const press = pressabilities.get(node);
      if (press) {
        press.reset();
        pressabilities.delete(node);
      }
    },
  };

  const ctx = createDefaultDirectHostContext(options.jsi, foreignAdapter, {
    holdMounts: engineMod?.holdMounts ? () => engineMod.holdMounts?.() : undefined,
    releaseMounts: engineMod?.releaseMounts ? () => engineMod.releaseMounts?.() : undefined,
    dispatchCommand: engineMod?.dispatchCommand ? (tag, name, args) => engineMod.dispatchCommand?.(tag, name, [...args]) : undefined,
    setNativeProps: engineMod?.setNativeProps ? (tag, props) => engineMod.setNativeProps?.(tag, props) : undefined,
    resolveAssetSource: options.resolveAssetSource,
    onFirstCommit: options.onFirstCommit,
    onError: options.onError,
    hooks,
  });
  const host = new DirectHost(ctx);
  // Cache JSI HostFunction once so hot coalesced scroll wakes never hit `HostObject::get`.
  const takePendingScrollFn = options.jsi.takePendingScroll
    ? options.jsi.takePendingScroll.bind(options.jsi)
    : null;
  const surfaces = new Map<number, MountedDirectSurface>();
  const pressabilities = new WeakMap<NativeNode, Pressability>();

  const applyFocusWithin = (target: NativeNode, focused: boolean): void => {
    if (focused) {
      if (focusedAncestors.has(target)) return;
      const list: NativeNode[] = [];
      for (let cur: NativeNode | null = target; cur; cur = cur.parent) {
        const flags = interactiveFlags.get(cur) ?? 0;
        if ((flags & DIRECT_STATE_FOCUS_WITHIN) !== 0) {
          const next = (focusWithinCounts.get(cur) ?? 0) + 1;
          focusWithinCounts.set(cur, next);
          list.push(cur);
          if (next === 1) host.onInvalidate(cur, "props");
        }
      }
      focusedAncestors.set(target, list);
      return;
    }
    const list = focusedAncestors.get(target);
    if (!list) return;
    focusedAncestors.delete(target);
    for (let i = 0; i < list.length; i++) {
      const anc = list[i]!;
      const next = Math.max(0, (focusWithinCounts.get(anc) ?? 1) - 1);
      focusWithinCounts.set(anc, next);
      if (next === 0 && host.isLiveNode(anc)) host.onInvalidate(anc, "props");
    }
  };

  const pressabilityFor = (node: NativeNode): ResponderHandlers | undefined => {
    let press = pressabilities.get(node);
    if (navigationTags.has(node.name)) {
      if (press) {
        press.reset();
        pressabilities.delete(node);
      }
      return undefined;
    }
    const attrs = mergeHostProps(node.peekProps());
    const onPress = readPressHandler(node, attrs, "onPress");
    const onPressIn = readPressHandler(node, attrs, "onPressIn");
    const onPressOut = readPressHandler(node, attrs, "onPressOut");
    const onPressMove = readPressHandler(node, attrs, "onPressMove");
    const onLongPress = readPressHandler(node, attrs, "onLongPress");
    const onPressChange = readPressHandler(node, attrs, "onPressChange");
    const hasActiveStyle = ((interactiveFlags.get(node) ?? 0) & DIRECT_STATE_ACTIVE) !== 0;
    const hasAny =
      hasActiveStyle ||
      onPress !== undefined ||
      onPressIn !== undefined ||
      onPressOut !== undefined ||
      onPressMove !== undefined ||
      onLongPress !== undefined ||
      onPressChange !== undefined;
    if (!hasAny) {
      if (press) {
        press.reset();
        pressabilities.delete(node);
      }
      return undefined;
    }
    if (!press) {
      press = new Pressability({}, (cb) => host.measurePressRegion(node, cb));
      pressabilities.set(node, press);
    }
    const { pressRectOffset, pressRetentionOffset } = attrs as PressabilityConfig & {
      pressRetentionOffset?: PressabilityConfig["pressRectOffset"];
    };
    const rawHrefVal = node.peekProps().href;
    const rawHref = typeof rawHrefVal === "string" && rawHrefVal.startsWith("/") ? rawHrefVal : null;
    const linkSink = rawHref ? getLinkPrepareSink() : null;
    const wrappedPressIn: PressabilityConfig["onPressIn"] =
      rawHref && linkSink
        ? (ev) => {
            getLinkPrepareSink()?.prepare(rawHref);
            onPressIn?.(ev);
          }
        : (onPressIn as PressabilityConfig["onPressIn"]);
    const wrappedPressOut: PressabilityConfig["onPressOut"] =
      rawHref && linkSink
        ? (ev) => {
            getLinkPrepareSink()?.discard(rawHref);
            onPressOut?.(ev);
          }
        : (onPressOut as PressabilityConfig["onPressOut"]);
    const wrappedPressChange: PressabilityConfig["onPressChange"] = hasActiveStyle
      ? (pressed) => {
          const prev = pressedNodes.has(node);
          if (pressed) pressedNodes.add(node);
          else pressedNodes.delete(node);
          if (prev !== pressed && host.isLiveNode(node)) host.onInvalidate(node, "props");
          onPressChange?.(pressed);
        }
      : (onPressChange as PressabilityConfig["onPressChange"]);
    press.configure({
      ...(attrs as PressabilityConfig),
      pressRectOffset: pressRectOffset ?? pressRetentionOffset,
      onPress: onPress as PressabilityConfig["onPress"],
      onPressIn: wrappedPressIn,
      onPressOut: wrappedPressOut,
      onPressMove: onPressMove as PressabilityConfig["onPressMove"],
      onLongPress: onLongPress as PressabilityConfig["onLongPress"],
      onPressChange: wrappedPressChange,
    });
    return press.getEventHandlers();
  };

  const responder = createResponder<NativeNode>({
    parent: (node) => node.parent,
    handler: (node, name) => {
      if ((PRESS_HANDLER_NAMES as readonly string[]).includes(name)) return undefined;
      const attrs = mergeHostProps(node.peekProps());
      return readPressHandler(node, attrs, name);
    },
    pressability: pressabilityFor,
    mounted: (node) => host.isLiveNode(node),
    abandon: (node) => {
      const press = pressabilities.get(node);
      if (press) {
        press.reset();
        pressabilities.delete(node);
      }
    },
  });

  const handleDirectEvent = (tag: number, name: string, rawPayload: string | Record<string, unknown>): boolean => {
    // Coalesced Direct scroll wake: always drain the C++ slot first (even if the node unmounted)
    // so the in-flight bit clears and JS renders directly at the latest offset with zero JSON parse.
    if (name === "scroll" && (rawPayload === "" || rawPayload === undefined) && takePendingScrollFn) {
      const latest = takePendingScrollFn(tag);
      if (!latest) return false;
      const scrollNode = host.nodeForTag(tag);
      if (!scrollNode) return false;
      return host.dispatchNativeEvent(tag, "scroll", latest);
    }
    const payload = parseEventPayload(rawPayload);
    if (name === "surfaceConfig") {
      const patch: Partial<DirectSurfaceConfig> = {};
      if (typeof payload.widthDp === "number" && payload.widthDp > 0) patch.widthDp = payload.widthDp;
      if (typeof payload.heightDp === "number" && payload.heightDp > 0) patch.heightDp = payload.heightDp;
      if (typeof payload.density === "number" && payload.density > 0) patch.density = payload.density;
      if (typeof payload.fontScale === "number" && payload.fontScale > 0) patch.fontScale = payload.fontScale;
      if (typeof payload.rtl === "boolean") patch.rtl = payload.rtl;
      host.setSurfaceConfig(tag, patch);
      return true;
    }
    if (name === "modalSize") {
      const w = typeof payload.width === "number" ? payload.width : 0;
      const h = typeof payload.height === "number" ? payload.height : 0;
      host.setModalSize(tag, w, h);
      return true;
    }
    const node = host.nodeForTag(tag);
    if (!node) return false;
    const topTouch = TOUCH_TOP_LEVEL[name];
    if (topTouch !== undefined) {
      const consumed = responder.touch(node, topTouch, payload);
      const direct = host.dispatchNativeEvent(tag, name, payload);
      return consumed || direct;
    }
    if (name === "click") {
      if (responder.click(node, payload)) return true;
      return host.dispatchNativeEvent(tag, "click", payload);
    }
    if (name === "focus" || name === "blur") {
      const nextFocused = name === "focus";
      const prevFocused = focusedNodes.has(node);
      if (nextFocused) focusedNodes.add(node);
      else focusedNodes.delete(node);
      if (prevFocused !== nextFocused) {
        applyFocusWithin(node, nextFocused);
        if (((interactiveFlags.get(node) ?? 0) & DIRECT_STATE_FOCUS) !== 0 && host.isLiveNode(node)) {
          host.onInvalidate(node, "props");
        }
      }
    }
    return host.dispatchNativeEvent(tag, name, payload);
  };

  const eventSub = engineMod?.addListener?.("directEvent", (ev) => {
    if (!ev || typeof ev.tag !== "number" || typeof ev.name !== "string") return;
    handleDirectEvent(ev.tag, ev.name, ev.payload ?? "");
  });

  const stopColorScheme = (options.subscribeColorScheme ?? defaultSubscribeColorScheme)((scheme) => {
    host.setColorScheme(scheme);
  });

  const dirSub = addDirectionListener((ev) => {
    host.setDirection(ev.direction === "rtl");
  });

  const animationDriver: AnimationDriver = {
    animate: (node, keyframes, animOptions) => {
      if (engineMod?.engineAnimate) {
        if (host.tagOf(node) === null) host.flushAll();
        const tag = host.tagOf(node);
        if (tag !== null) {
          const nativeAnim = tryEngineAnimate(engineMod as EngineAnimatorHost, node, tag, keyframes, animOptions);
          if (nativeAnim !== null) return nativeAnim;
        }
      }
      return new InstantAnimation();
    },
    getAnimations: (node) => engineGetAnimations(node),
    layout: (node) => host.getBoundingClientRect(node),
    size: (node) => {
      const r = host.getBoundingClientRect(node);
      return { width: r.width, height: r.height };
    },
    forget: () => {},
  };

  let installedSinks = false;
  const installSinks = () => {
    if (installedSinks) return;
    installedSinks = true;
    setInvalidationSink((node, reason) => host.onInvalidate(node, reason));
    setTransitionSink(() => host.holdMounts());
    setUnlinkSink((node) => host.onUnlink(node));
    setAnimationDriver(animationDriver);
    setRefSink((node) => untrack(() => host.deliverEarlyRef(node)));
    registerHostResizeObserver((target, listener) => {
      const handle = target as DirectHostHandle | null;
      if (!handle || !(handle.node instanceof NativeNode)) return () => {};
      return host.observeResize(handle.node, listener);
    });
  };

  return {
    host,
    startSurface<Props extends Record<string, unknown>>(rootTag: number, App: Component<Props>, props: Props): Record<string, unknown> {
      installSinks();
      const rootNode = new NativeNode("fragment");
      rootNode.surfaceRoot = true;
      const entry: MountedDirectSurface = { rootTag, rootNode, instance: null };
      surfaces.set(rootTag, entry);
      let instance: Record<string, unknown>;
      try {
        instance = mount(App, { target: rootNode, renderer, props }) as Record<string, unknown>;
        entry.instance = instance;
      } catch (error) {
        surfaces.delete(rootTag);
        throw error;
      }
      const config = (options.readWindowConfig ?? defaultReadWindowConfig)();
      host.startSurface(rootTag, rootNode, config);
      return instance;
    },
    stopSurface(rootTag: number): void {
      const entry = surfaces.get(rootTag);
      if (!entry) return;
      if (entry.instance) void unmount(entry.instance);
      surfaces.delete(rootTag);
      host.stopSurface(rootTag);
    },
    flush(): void {
      host.flushAll();
    },
    handleDirectEvent,
    stats(): DirectRuntimeStats {
      return {
        directEngine: true,
        surfaces: surfaces.size,
        activeSlots: ctx.allocator.activeSlots,
        pendingReclaimSlots: ctx.allocator.pendingReclaimSlots,
        atoms: host.atomPool.size,
        foreignSlots: foreignAdapter?.activeCount() ?? 0,
      };
    },
    dispose(): void {
      eventSub?.remove();
      dirSub?.remove();
      stopColorScheme();
      for (const rec of uiDriveRecords.values()) rec.handle?.dispose();
      uiDriveRecords.clear();
      pendingUiDrives.clear();
      for (const rootTag of [...surfaces.keys()]) {
        this.stopSurface(rootTag);
      }
    },
  };
}

/**
 * Checks whether native `SvelteEngineModule` installed `globalThis.__svelteDirectEngine`
 * (active when launched with `--ez svelteDirect true` or `?direct=1`). Returns `null` otherwise.
 */
export function maybeInstallDirectRuntime(
  engineModule: DirectEngineModuleLike | null,
  options: Omit<DirectRuntimeOptions, "jsi" | "engineModule"> = {},
): DirectRuntimeController | null {
  const jsi = getDirectEngineJsi();
  if (!jsi) return null;
  return createDirectRuntime({ ...options, jsi, engineModule });
}

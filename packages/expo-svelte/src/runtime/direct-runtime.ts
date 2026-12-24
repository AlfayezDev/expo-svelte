/**
 * Live runtime controller for the Direct Svelte Engine.
 *
 * Bridges `SvelteEngineModule` / `SvelteDirectModule` (`directWake`, `holdMounts`, `dispatchCommand`, `engineAnimate`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional pluggable `ForeignSlotAdapter`.
 */

import { dynamicStyleOf, stateStylesOf } from "../classes.ts";
import { getColorSchemeOverride, onColorSchemeOverride } from "../color-scheme-state.ts";
import {
  DirectHost,
  Kind,
  createDefaultDirectHostContext,
  dispatchMotionFinishEvent,
  dispatchNativeGestureEvent,
  getDirectEngineJsi,
  getMotionBackend,
  isDirectTag,
  slotOf,
  type DirectHostHandle,
  type DirectHostHooks,
  type DirectResolvedAsset,
  type DirectSurfaceConfig,
  type ForeignSlotAdapter,
  type GlobalDirectEngineJsi,
} from "../direct/index.ts";
import { addDirectionListener, getDirection } from "../direction.ts";
import { mergeHostProps } from "../native-props.ts";
import renderer, {
  InstantAnimation,
  NativeNode,
  setAnimationDriver,
  setHostStateReader,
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
import { mount, unmount, untrack, type Component } from "./deps-svelte.ts";
import { parseOrigin, transformRect } from "./dom-style.ts";
import { engineDrawnTransform, engineGetAnimations, tryEngineAnimate } from "./engine-animator.ts";
import { navigationTags } from "./navigation.ts";
import { Pressability, type PressabilityConfig, type ResponderHandlers } from "./pressability.ts";
import { createResponder } from "./responder.ts";

export interface DirectEngineModuleLike {
  addListener?(eventName: "directWake", listener: () => void): { remove(): void };
  addListener?(eventName: string, listener: (event: Record<string, unknown>) => void): { remove(): void };
  holdMounts?(): void;
  releaseMounts?(): void;
  dispatchCommand?(tag: number, name: string, args: unknown[]): void;
  setNativeProps?(tag: number, props: Record<string, unknown>): void;
  /** Android: the mode the native header, tab bar, toolbar and system bars draw in. */
  setColorScheme?(dark: boolean): boolean;
}

export interface DirectRuntimeOptions {
  readonly jsi: GlobalDirectEngineJsi;
  readonly engineModule?: DirectEngineModuleLike | null;
  readonly foreignAdapter?: ForeignSlotAdapter | null;
  readonly readWindowConfig?: () => DirectSurfaceConfig;
  readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
  readonly subscribeColorScheme?: (onChange: (scheme: "light" | "dark") => void) => () => void;
  readonly onFirstCommit?: (surfaceId: number) => void;
  readonly onError?: (error: unknown) => void;
}

export interface DirectRuntimeStats {
  readonly directEngine: true;
  readonly surfaces: number;
  readonly activeSlots: number;
  readonly pendingReclaimSlots: number;
  readonly liveRuntimeSlots: number;
  readonly atoms: number;
  readonly foreignSlots: number;
  readonly waiting: number;
}

export interface DirectRuntimeController {
  readonly host: DirectHost;
  setForeignAdapter(adapter: ForeignSlotAdapter | null): void;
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
  const rtl = getDirection() === "rtl";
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

function parseEventPayload(
  raw: string | Record<string, unknown> | undefined,
  onError?: (error: unknown) => void,
): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    if (raw.length === 0) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch (err) {
      onError?.(err);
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

interface RuntimeSlotState {
  readonly slot: number;
  tag: number;
  node: NativeNode;
  pressed: boolean;
  focused: boolean;
  interactiveFlags: number;
  focusWithinCount: number;
  focusedAncestors: readonly NativeNode[] | null;
  pressability: Pressability | null;
  uiEntries: readonly UiStyleEntry[] | null;
  uiHandle: UiDriveAttachment | null;
}

/** Creates a self-contained Direct Engine runtime controller (live Hermes or deterministic unit test). */
export function createDirectRuntime(options: DirectRuntimeOptions): DirectRuntimeController {
  const engineMod = options.engineModule ?? null;
  const foreignAdapter = options.foreignAdapter ?? null;

  // Unified slot-indexed JS runtime state arena (replaces 7 separate WeakMap/WeakSet/Map side-tables).
  // Slotless virtual nested `<Text>` spans (`0x60000002+`) fall back to a tiny WeakMap only when pressed.
  const runtimeSlots: Array<RuntimeSlotState | undefined> = [];
  const virtualPressabilities = new WeakMap<NativeNode, Pressability>();
  let liveRuntimeSlots = 0;
  const pendingUiSlots = new Set<number>();

  const getRuntimeSlot = (slot: number): RuntimeSlotState | undefined =>
    slot >= 0 && slot < runtimeSlots.length ? runtimeSlots[slot] : undefined;

  const ensureRuntimeSlot = (slot: number, tag: number, node: NativeNode): RuntimeSlotState => {
    let st = runtimeSlots[slot];
    if (!st || st.tag !== tag) {
      if (st) {
        st.uiHandle?.dispose();
        st.pressability?.reset();
      } else {
        liveRuntimeSlots++;
      }
      st = {
        slot,
        tag,
        node,
        pressed: false,
        focused: false,
        interactiveFlags: 0,
        focusWithinCount: 0,
        focusedAncestors: null,
        pressability: null,
        uiEntries: null,
        uiHandle: null,
      };
      runtimeSlots[slot] = st;
    }
    return st;
  };

  const releaseRuntimeSlot = (slot: number): void => {
    const st = getRuntimeSlot(slot);
    if (!st) return;
    pendingUiSlots.delete(slot);
    if (st.uiHandle) {
      st.uiHandle.dispose();
      st.uiHandle = null;
    }
    st.uiEntries = null;
    if (st.focused) {
      st.focused = false;
      applyFocusWithin(st.node, st, false);
    }
    if (st.pressability) {
      st.pressability.reset();
      st.pressability = null;
    }
    st.focusedAncestors = null;
    runtimeSlots[slot] = undefined;
    liveRuntimeSlots = Math.max(0, liveRuntimeSlots - 1);
  };

  const hooks: DirectHostHooks = {
    prepareProps(rawNode, tag, kind, attrs) {
      const node = rawNode as NativeNode;
      const slot = isDirectTag(tag) ? slotOf(tag) : -1;
      let next: Record<string, unknown> = attrs as Record<string, unknown>;
      let st = slot >= 0 ? getRuntimeSlot(slot) : undefined;
      if (st && st.tag !== tag) st = undefined;

      // Resolve interactive pseudo-state & attribute styles (`disabled:`, `focus:`, `active:`, `focus-within:`, `aria-*:`, `data-*:`).
      if (next.style !== undefined) {
        const isDisabled = isDisabledAttrs(next);
        if (isDisabled && st) st.pressed = false;
        const stateFlags = { mask: 0 };
        const isFocused = st?.focused === true;
        const isPressed = st?.pressed === true;
        const isFocusWithin = (st?.focusWithinCount ?? 0) > 0;
        const resolvedStyle = resolveInteractiveStyle(next.style, isDisabled, isFocused, isPressed, isFocusWithin, next, node, stateFlags);
        if (stateFlags.mask !== 0 && slot >= 0) {
          st = ensureRuntimeSlot(slot, tag, node);
          st.interactiveFlags = stateFlags.mask;
        } else if (st) {
          st.interactiveFlags = 0;
        }
        if (resolvedStyle !== next.style) {
          next = { ...next, style: resolvedStyle };
        }
      } else if (st) {
        st.interactiveFlags = 0;
      }

      // Extract declarative `uiStyle` (`scrollY`/`scrollX`/`keyboardHeight`/`uiState`) and `use:uiDrive` (`nativeUiDrive`) entries.
      // Read from raw `node.peekProps()` because `mergeHostProps` already stripped `UiSignal` values into `staticStyle`!
      const rawProps = node.peekProps();
      const rawUiDrive = rawProps.nativeUiDrive;
      const rawUiStyle =
        rawProps.nativeUiStyle ??
        rawProps.nativeStyle ??
        (rawProps.nativeProps && typeof rawProps.nativeProps === "object"
          ? (rawProps.nativeProps as Record<string, unknown>).style
          : undefined);
      if (kind !== Kind.Foreign && slot >= 0 && (st?.uiEntries !== null && st?.uiEntries !== undefined || rawUiDrive !== undefined || hasUiSignal(rawUiStyle))) {
        const extracted = hasUiSignal(rawUiStyle) ? extractUiStyle(rawUiStyle) : null;
        const driveExtracted = rawUiDrive !== undefined ? extractUiStyle(rawUiDrive) : null;
        const combinedEntries = [
          ...(extracted?.entries ?? []),
          ...(driveExtracted?.entries ?? []),
        ];
        if (combinedEntries.length > 0) {
          st = ensureRuntimeSlot(slot, tag, node);
          st.uiEntries = combinedEntries;
          pendingUiSlots.add(slot);
        } else if (st && (st.uiEntries !== null || st.uiHandle !== null)) {
          st.uiHandle?.dispose();
          st.uiHandle = null;
          st.uiEntries = null;
          pendingUiSlots.delete(slot);
        }
      }

      return next;
    },

    onPostFlush() {
      const attachPending = (allowRetry: boolean): void => {
        if (pendingUiSlots.size === 0) return;
        const retry: number[] = [];
        for (const slot of [...pendingUiSlots]) {
          pendingUiSlots.delete(slot);
          const st = getRuntimeSlot(slot);
          if (!st || !st.uiEntries) continue;
          st.uiHandle?.dispose();
          st.uiHandle = null;
          if (!host.isLiveNode(st.node)) {
            releaseRuntimeSlot(slot);
            continue;
          }
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy native ui-state binder only when a node actually uses uiStyle signals
          const uiMod = require("../ui-state.ts") as typeof import("../ui-state.ts");
          const handle = uiMod.attachUiEntries(st.tag, st.uiEntries);
          st.uiHandle = handle;
          if (!handle.resolvedAll && allowRetry) retry.push(slot);
        }
        if (retry.length > 0) {
          queueMicrotask(() => {
            for (const s of retry) {
              if (getRuntimeSlot(s)?.uiEntries) pendingUiSlots.add(s);
            }
            attachPending(false);
          });
        }
      };
      attachPending(true);
    },

    onNodeUnmounted(rawNode, tag) {
      if (isDirectTag(tag)) {
        releaseRuntimeSlot(slotOf(tag));
      } else if (rawNode instanceof NativeNode) {
        const vp = virtualPressabilities.get(rawNode);
        if (vp) {
          vp.reset();
          virtualPressabilities.delete(rawNode);
        }
      }
    },

    untrack,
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
  // Cache JSI HostFunction once so hot wakes never hit `HostObject::get`.
  const drainEventsFn = options.jsi.drainEvents ? options.jsi.drainEvents.bind(options.jsi) : null;
  const surfaces = new Map<number, MountedDirectSurface>();

  const slotStateForNode = (node: NativeNode): RuntimeSlotState | undefined => {
    const s = host.slotOfNode(node);
    return s >= 0 ? getRuntimeSlot(s) : undefined;
  };

  const applyFocusWithin = (target: NativeNode, targetSlot: RuntimeSlotState | undefined, focused: boolean): void => {
    if (focused) {
      if (targetSlot?.focusedAncestors) return;
      const list: NativeNode[] = [];
      for (let cur: NativeNode | null = target; cur; cur = cur.parent) {
        const curSt = slotStateForNode(cur);
        if (curSt && (curSt.interactiveFlags & DIRECT_STATE_FOCUS_WITHIN) !== 0) {
          curSt.focusWithinCount++;
          list.push(cur);
          if (curSt.focusWithinCount === 1) host.onInvalidate(cur, "props");
        }
      }
      if (targetSlot) targetSlot.focusedAncestors = list;
      return;
    }
    const list = targetSlot?.focusedAncestors;
    if (!list) return;
    targetSlot.focusedAncestors = null;
    for (let i = 0; i < list.length; i++) {
      const anc = list[i]!;
      const ancSt = slotStateForNode(anc);
      if (!ancSt) continue;
      ancSt.focusWithinCount = Math.max(0, ancSt.focusWithinCount - 1);
      if (ancSt.focusWithinCount === 0 && host.isLiveNode(anc)) host.onInvalidate(anc, "props");
    }
  };

  const pressabilityFor = (node: NativeNode): ResponderHandlers | undefined => {
    const slot = host.slotOfNode(node);
    const tag = host.tagOf(node);
    let st = slot >= 0 ? getRuntimeSlot(slot) : undefined;
    let press = slot >= 0 ? (st?.pressability ?? null) : (virtualPressabilities.get(node) ?? null);
    if (navigationTags.has(node.name)) {
      if (press) {
        press.reset();
        if (st) st.pressability = null;
        else virtualPressabilities.delete(node);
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
    const hasActiveStyle = ((st?.interactiveFlags ?? 0) & DIRECT_STATE_ACTIVE) !== 0;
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
        if (st) st.pressability = null;
        else virtualPressabilities.delete(node);
      }
      return undefined;
    }
    if (!press) {
      press = new Pressability({}, (cb) => host.measurePressRegion(node, cb));
      if (slot >= 0 && tag !== null) {
        st = ensureRuntimeSlot(slot, tag, node);
        st.pressability = press;
      } else {
        virtualPressabilities.set(node, press);
      }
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
          const cur = slotStateForNode(node);
          const prev = cur?.pressed === true;
          if (cur) cur.pressed = pressed;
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
      const st = slotStateForNode(node);
      if (st?.pressability) {
        st.pressability.reset();
        st.pressability = null;
      }
      const vp = virtualPressabilities.get(node);
      if (vp) {
        vp.reset();
        virtualPressabilities.delete(node);
      }
    },
  });

  const handleDirectEvent = (tag: number, name: string, rawPayload: string | Record<string, unknown>): boolean => {
    const payload = parseEventPayload(rawPayload, options.onError);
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
    if (name === "motionFinish") {
      const id = typeof payload.id === "number" ? payload.id : tag;
      const seq = typeof payload.seq === "number" ? payload.seq : 0;
      const finished = payload.finished === true;
      const value = typeof payload.value === "number" ? payload.value : 0;
      const finishedAtMs =
        typeof payload.finishedAtMs === "number" && payload.finishedAtMs > 0 ? payload.finishedAtMs : undefined;
      return dispatchMotionFinishEvent(id, seq, finished, value, finishedAtMs);
    }
    if (name === "gestureEvent" || name === "gestureUpdate") {
      return dispatchNativeGestureEvent(payload);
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
      const primaryTag = host.tagOf(node) ?? tag;
      const slot = host.slotOfNode(node);
      const st = slot >= 0 ? (nextFocused ? ensureRuntimeSlot(slot, primaryTag, node) : getRuntimeSlot(slot)) : undefined;
      const prevFocused = st?.focused === true;
      if (st) st.focused = nextFocused;
      if (prevFocused !== nextFocused) {
        applyFocusWithin(node, st, nextFocused);
        if (((st?.interactiveFlags ?? 0) & DIRECT_STATE_FOCUS) !== 0 && host.isLiveNode(node)) {
          host.onInvalidate(node, "props");
        }
      }
    }
    return host.dispatchNativeEvent(tag, name, payload);
  };

  const EMPTY_EVENT_PAYLOAD: Record<string, unknown> = Object.freeze({});
  const drainPendingEvents = (): void => {
    if (!drainEventsFn) return;
    const batch = drainEventsFn();
    for (let i = 0; i < batch.length; i++) {
      const ev = batch[i]!;
      if (typeof ev.tag === "number" && typeof ev.name === "string") {
        handleDirectEvent(ev.tag, ev.name, ev.payload ?? EMPTY_EVENT_PAYLOAD);
      }
    }
  };

  const wakeSub = engineMod?.addListener?.("directWake", drainPendingEvents);

  const stopColorScheme = (options.subscribeColorScheme ?? defaultSubscribeColorScheme)((scheme) => {
    engineMod?.setColorScheme?.(scheme === "dark");
    host.setColorScheme(scheme);
  });

  const dirSub = addDirectionListener((ev) => {
    host.setDirection(ev.direction === "rtl");
  });

  let transitionHoldActive = false;
  const acquireTransitionHold = () => {
    if (transitionHoldActive) return;
    transitionHoldActive = true;
    host.holdMounts();
    queueMicrotask(() => {
      if (!transitionHoldActive) return;
      transitionHoldActive = false;
      engineMod?.releaseMounts?.();
    });
  };

  const animationDriver: AnimationDriver = {
    animate: (node, keyframes, animOptions) => {
      if (getMotionBackend() !== null) {
        if (host.tagOf(node) === null) host.flushAll();
        const tag = host.tagOf(node);
        if (tag !== null) {
          const nativeAnim = tryEngineAnimate(node, tag, keyframes, animOptions);
          if (nativeAnim !== null) {
            if (!transitionHoldActive) {
              queueMicrotask(() => engineMod?.releaseMounts?.());
            }
            return nativeAnim;
          }
        }
      }
      return new InstantAnimation();
    },
    getAnimations: (node) => engineGetAnimations(node),
    layout: (node) => {
      const r = host.getBoundingClientRect(node);
      const drawn = engineDrawnTransform(node);
      return drawn?.ops ? transformRect(r, drawn.ops, parseOrigin(drawn.origin, r)) : r;
    },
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
    setHostStateReader((node) => host.readHostState(node));
    setTransitionSink(acquireTransitionHold);
    setUnlinkSink((node) => untrack(() => host.onUnlink(node)));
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
    setForeignAdapter(adapter: ForeignSlotAdapter | null): void {
      host.setForeignAdapter(adapter);
    },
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
      drainPendingEvents();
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
        liveRuntimeSlots,
        atoms: host.atomPool.size,
        foreignSlots: foreignAdapter?.activeCount() ?? 0,
        waiting: host.waitingRefOpCount,
      };
    },
    dispose(): void {
      wakeSub?.remove();
      dirSub?.remove();
      stopColorScheme();
      for (let s = 0; s < runtimeSlots.length; s++) {
        if (runtimeSlots[s] !== undefined) releaseRuntimeSlot(s);
      }
      pendingUiSlots.clear();
      for (const rootTag of [...surfaces.keys()]) {
        this.stopSurface(rootTag);
      }
    },
  };
}

/**
 * Checks whether native `SvelteEngineModule` / `SvelteDirectModule` installed `globalThis.__svelteDirectEngine`.
 */
export function maybeInstallDirectRuntime(
  engineModule: DirectEngineModuleLike | null,
  options: Omit<DirectRuntimeOptions, "jsi" | "engineModule"> = {},
): DirectRuntimeController | null {
  const jsi = getDirectEngineJsi();
  if (!jsi) return null;
  return createDirectRuntime({ ...options, jsi, engineModule });
}

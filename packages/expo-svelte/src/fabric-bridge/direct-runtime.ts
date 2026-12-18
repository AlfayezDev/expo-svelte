/**
 * Live Runtime Controller for the Direct Svelte Engine (`src/fabric-bridge/direct-runtime.ts`).
 *
 * Bridges `SvelteEngineModule` (`directEvent`, `holdMounts`, `dispatchCommand`, `engineAnimate`)
 * and `globalThis.__svelteDirectEngine` (Hermes JSI) into `DirectHost`, `createResponder`,
 * `Pressability`, `ResizeObserver`, `colorScheme`, and optional lazy `ForeignSlotAdapter`.
 *
 * Kept in `src/fabric-bridge/` so `src/direct/` remains 100% air-gapped (Law 4).
 */

import { getColorSchemeOverride, onColorSchemeOverride } from "../color-scheme-state.ts";
import {
  DirectHost,
  createDefaultDirectHostContext,
  getDirectEngineJsi,
  type DirectHostHandle,
  type DirectResolvedAsset,
  type DirectSurfaceConfig,
  type ForeignSlotAdapter,
  type GlobalDirectEngineJsi,
} from "../direct/index.ts";
import { getDirection } from "../direction.ts";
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
import { mount, unmount, type Component } from "../fabric/deps-svelte.ts";
import { engineGetAnimations, tryEngineAnimate, type EngineAnimatorHost } from "../fabric/engine-animator.ts";
import { navigationTags } from "../fabric/navigation.ts";
import { Pressability, type PressabilityConfig, type ResponderHandlers } from "../fabric/pressability.ts";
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
  const ctx = createDefaultDirectHostContext(options.jsi, foreignAdapter, {
    holdMounts: engineMod?.holdMounts ? () => engineMod.holdMounts?.() : undefined,
    releaseMounts: engineMod?.releaseMounts ? () => engineMod.releaseMounts?.() : undefined,
    dispatchCommand: engineMod?.dispatchCommand ? (tag, name, args) => engineMod.dispatchCommand?.(tag, name, [...args]) : undefined,
    setNativeProps: engineMod?.setNativeProps ? (tag, props) => engineMod.setNativeProps?.(tag, props) : undefined,
    resolveAssetSource: options.resolveAssetSource,
    onFirstCommit: options.onFirstCommit,
    onError: options.onError,
  });
  const host = new DirectHost(ctx);
  const surfaces = new Map<number, MountedDirectSurface>();
  const pressabilities = new WeakMap<NativeNode, Pressability>();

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
    const hasAny =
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
    press.configure({
      ...(attrs as PressabilityConfig),
      pressRectOffset: pressRectOffset ?? pressRetentionOffset,
      onPress: onPress as PressabilityConfig["onPress"],
      onPressIn: wrappedPressIn,
      onPressOut: wrappedPressOut,
      onPressMove: onPressMove as PressabilityConfig["onPressMove"],
      onLongPress: onLongPress as PressabilityConfig["onLongPress"],
      onPressChange: onPressChange as PressabilityConfig["onPressChange"],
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
    return host.dispatchNativeEvent(tag, name, payload);
  };

  const eventSub = engineMod?.addListener?.("directEvent", (ev) => {
    if (!ev || typeof ev.tag !== "number" || typeof ev.name !== "string") return;
    handleDirectEvent(ev.tag, ev.name, ev.payload ?? "");
  });

  const stopColorScheme = (options.subscribeColorScheme ?? defaultSubscribeColorScheme)((scheme) => {
    host.setColorScheme(scheme);
  });

  const animationDriver: AnimationDriver = {
    animate: (node, keyframes, animOptions) => {
      if (engineMod?.engineAnimate) {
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
    setRefSink(null);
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
      stopColorScheme();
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

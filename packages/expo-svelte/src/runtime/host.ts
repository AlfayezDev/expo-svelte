/**
 * Direct-only runtime host bootstrap for `expo-svelte` (both iOS & Android).
 *
 * Replaces the legacy 3,123-LOC `src/fabric/host.ts` with a thin bootstrap around
 * `createDirectRuntime` (`DirectHost` -> C++20 `DirectEngineCore` -> Android/iOS MountingManager),
 * startup-chrome manifest encoding, OS navigation state restore, and an optional pluggable
 * foreign-slot adapter hook for `@expo-svelte/foreign`.
 */

import { bootSummary, mark, runBootTasks } from "../boot-marks.ts";
import { onFirstCommit as confirmUpdatesLaunch } from "../updates/launch.ts";
import { getDirectEngineJsi, type DirectHostHandle, type ForeignSlotAdapter } from "../direct/index.ts";
import type { Adoption } from "../hmr-state.ts";
import { droppedReasons, freshNavigation } from "../navigation-restore.ts";
import type { NativeNode } from "../renderer.ts";
import { setMountBooster } from "../router-hooks.ts";
import { parseColorArgb } from "./color-parse.ts";
import { requireOptionalNativeModule } from "./deps-expo.ts";
import { Platform, resolveAssetSource } from "./deps-rn.ts";
import type { Component } from "./deps-svelte.ts";
import {
  createDirectRuntime,
  type DirectEngineModuleLike,
  type DirectRuntimeController,
} from "./direct-runtime.ts";
import { iosShadowStyle } from "./ios-shadow.ts";

/** Synchronous line metrics shape kept for compatibility with `<Text>` handles. */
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
export type HostHandle = DirectHostHandle & {
  getTextLayout?(): TextLayoutMetrics | undefined;
};

/** One safe-area-anchored placeholder block painted natively on frame 0 before JS boots. */
export type StartupChromePlaceholder = {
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
  placeholders?: readonly StartupChromePlaceholder[];
};

type EngineModuleWithMeta = DirectEngineModuleLike & {
  install?(): boolean;
  saveNavigation?(json: string | null): void;
  finishing?(): boolean;
  boostMount?(): boolean;
  saveStartupChrome?(encoded: string | null): boolean;
};

type NavigationHost = {
  save?: (json: string, update: string | null) => void;
  restore?: () => unknown;
  restored?: (outcome: string, reason: string) => void;
  saveStartupChrome?: (encoded: string | null) => boolean;
};

type ForeignAdapterFactory = (engineModule: DirectEngineModuleLike | null) => ForeignSlotAdapter | null;

const MAX_STARTUP_PLACEHOLDERS = 16;

let engineInstalled = false;
let engineModule: EngineModuleWithMeta | null = null;
let engineProbe: EngineModuleWithMeta | null | undefined;
let navigationHost: NavigationHost | null | undefined;
let updateIdOfProcess: string | null | undefined;
let directRuntime: DirectRuntimeController | null = null;
let foreignAdapterFactory: ForeignAdapterFactory | null = null;

/** Optional registration hook called by `@expo-svelte/foreign` when an app opts into third-party Fabric views. */
export function registerForeignSlotAdapterFactory(factory: ForeignAdapterFactory | null): void {
  foreignAdapterFactory = factory;
  if (directRuntime !== null) {
    directRuntime.setForeignAdapter(factory ? factory(engineModule) : null);
  }
}

/** Looks up the Direct Engine Expo module once (`SvelteDirect` on iOS, `SvelteEngine` on Android). */
export function probeEngine(): EngineModuleWithMeta | null {
  if (engineProbe === undefined) {
    engineProbe = Platform.OS === "ios"
      ? (requireOptionalNativeModule<EngineModuleWithMeta>("SvelteDirect") ??
          requireOptionalNativeModule<EngineModuleWithMeta>("SvelteEngine"))
      : requireOptionalNativeModule<EngineModuleWithMeta>("SvelteEngine");
  }
  return engineProbe;
}

function navigationModule(): NavigationHost | null {
  if (navigationHost === undefined) {
    navigationHost = Platform.OS === "ios"
      ? requireOptionalNativeModule<NavigationHost>("SvelteNavigation")
      : requireOptionalNativeModule<object>("SvelteEngine")
        ? null
        : requireOptionalNativeModule<NavigationHost>("SvelteNavigation");
  }
  return navigationHost;
}

function runningUpdate(): string | null {
  if (updateIdOfProcess === undefined) {
    const id = requireOptionalNativeModule<{ updateId?: string | null }>("SvelteUpdates")?.updateId;
    updateIdOfProcess = typeof id === "string" && id !== "" ? id.toLowerCase() : null;
  }
  return updateIdOfProcess;
}

/** Encodes a `StartupChromeManifest` into the bounded `StartupChromeRules` `key=value` wire format. */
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
  return [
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
  ].join("\n");
}

/** Saves (or clears when `null`) the native startup chrome shell shown while Hermes boots. */
export function saveStartupChrome(manifest: StartupChromeManifest | null): boolean {
  const encoded = encodeStartupChrome(manifest);
  const mod = engineModule ?? probeEngine();
  if (mod?.saveStartupChrome) return mod.saveStartupChrome(encoded);
  return navigationModule()?.saveStartupChrome?.(encoded) ?? false;
}

/** Hands the root router's navigation state to the native host for process-death restoration. */
export function saveNavigation(json: string): void {
  engineModule?.saveNavigation?.(json);
  navigationModule()?.save?.(json, runningUpdate());
}

/** Reads and validates any saved OS navigation state from the previous process launch. */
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

/** Notifies the iOS navigation module whether the root router adopted the saved state. */
export function navigationAdopted(adoption: Adoption | undefined): void {
  const [outcome, reason] = adoption === undefined ? ["dropped", "no router took the saved state"]
    : "restored" in adoption ? ["restored", "the router adopted the saved state"]
    : ["dropped", `the router rejected the saved state: ${adoption.rejected}`];
  if (outcome === "dropped") console.info(`[Svelte navigation] ${reason}`);
  try {
    navigationModule()?.restored?.(outcome, reason);
  } catch (error) {
    console.warn("[Svelte navigation] the host could not forget the saved state", error);
  }
}

/** True when the host Activity is finishing permanently (back/recents) rather than recreating. */
export function hostFinishing(): boolean {
  return engineModule?.finishing?.() === true;
}

function ensureDirectRuntime(): DirectRuntimeController {
  if (directRuntime !== null) return directRuntime;
  const mod = probeEngine();
  if (mod && !engineInstalled) {
    engineInstalled = Boolean(mod.install?.());
    if (engineInstalled) engineModule = mod;
  }
  setMountBooster(() => {
    engineModule?.boostMount?.();
  });
  const jsi = getDirectEngineJsi();
  if (!jsi) {
    throw new Error(
      "expo-svelte: Direct Engine JSI (`globalThis.__svelteDirectEngine`) is not installed. " +
      "Ensure `SvelteCore` (iOS) or `svelte-core` (Android) native module is linked.",
    );
  }
  const foreignAdapter = foreignAdapterFactory ? foreignAdapterFactory(engineModule) : null;
  let firstCommitted = false;
  directRuntime = createDirectRuntime({
    jsi,
    engineModule,
    foreignAdapter,
    platformStyle: Platform.OS === "ios" ? iosShadowStyle : undefined,
    resolveAssetSource: (src) => resolveAssetSource(src) ?? null,
    onFirstCommit: () => {
      if (!firstCommitted) {
        firstCommitted = true;
        mark("first commit");
        console.info(`[Svelte boot] ${bootSummary()}`);
        confirmUpdatesLaunch();
        setTimeout(runBootTasks, 0);
      }
    },
  });
  return directRuntime;
}

export function startSurface<Props extends Record<string, unknown>>(
  rootTag: number,
  App: Component<Props>,
  props: Props = {} as Props,
): Record<string, unknown> {
  return ensureDirectRuntime().startSurface(rootTag, App, props);
}

export function stopSurface(rootTag: number): void {
  directRuntime?.stopSurface(rootTag);
}

export function flush(): void {
  directRuntime?.flush();
}

export function flushHostNode(_node?: NativeNode): void {
  void _node;
  directRuntime?.flush();
}

export function hostHandleFor(node: NativeNode): HostHandle {
  if (directRuntime) return directRuntime.host.handleForNode(node);
  const zero = { x: 0, y: 0, width: 0, height: 0 };
  return {
    tag: 0,
    _nativeTag: 0,
    __nativeTag: 0,
    node,
    measure: (cb) => cb(0, 0, 0, 0, 0, 0),
    measureInWindow: (cb) => cb(0, 0, 0, 0),
    measureLayout: (_rel, onSuccess) => onSuccess(0, 0, 0, 0),
    getBoundingClientRect: () => zero,
    unstable_getBoundingClientRect: () => zero,
    dispatchCommand: () => {},
    position: () => [],
    scrollTo: () => {},
    scrollToEnd: () => {},
    focus: () => {},
    blur: () => {},
    isFocused: () => false,
    setSelection: () => {},
    setNativeProps: () => {},
    onTagReady: () => () => {},
  };
}

export function fabricStats() {
  const direct = directRuntime?.stats() ?? null;
  return {
    engineInstalled,
    directEngine: directRuntime !== null,
    waiting: direct?.waiting ?? 0,
    flushes: direct?.flushes ?? 0,
    gestures: direct?.gestures ?? null,
    direct,
  };
}

/** Resets cached singletons in unit tests (`tests/support/direct-host.ts`). */
export function resetDirectHostForTest(): void {
  directRuntime?.dispose();
  directRuntime = null;
  engineInstalled = false;
  engineModule = null;
  engineProbe = undefined;
  navigationHost = undefined;
  updateIdOfProcess = undefined;
  setMountBooster(null);
}

if (typeof globalThis !== "undefined") {
  (globalThis as { __expoSvelteResetDirectHost?: () => void }).__expoSvelteResetDirectHost = resetDirectHostForTest;
  (globalThis as { __svelteDirectStats?: typeof fabricStats }).__svelteDirectStats = fabricStats;
}

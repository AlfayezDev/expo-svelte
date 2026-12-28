import { createSubscriber } from "svelte/reactivity";

export type LayoutDirection = "ltr" | "rtl";
export type DirectionChangeEvent = { direction: LayoutDirection };
export type DirectionSubscription = { remove(): void };

type LiveDirectionNative = {
  getDirection(): string;
  setDirection(direction: LayoutDirection): void;
  addListener(eventName: "directionChanged", listener: (event: { direction?: string }) => void): DirectionSubscription;
};

type ShimmedI18nManager = {
  isRTL?: boolean;
  getConstants?: () => { isRTL?: boolean };
  __refresh?: () => void;
  subscribe?: (listener: () => void) => () => void;
};

let cachedNative: LiveDirectionNative | null | undefined;
let fallbackDirection: LayoutDirection | undefined;
let explicitDirectionRtl: boolean | null = null;
const localListeners = new Set<(event: DirectionChangeEvent) => void>();
const nativeSyncListeners = new Set<(dir: LayoutDirection) => void>();
const reactiveUpdates = new Set<() => void>();
let inNativeSetDirection = false;
let nativeDeliveredDuringSet: Set<(dir: LayoutDirection) => void> | null = null;
const MAX_PENDING_SYNC_ECHOES = 16;

function invokeNativeSetDirection(native: LiveDirectionNative, next: LayoutDirection, refreshI18n: boolean): void {
  const prevInSet = inNativeSetDirection;
  const prevDelivered = nativeDeliveredDuringSet;
  const delivered = new Set<(dir: LayoutDirection) => void>();
  inNativeSetDirection = true;
  nativeDeliveredDuringSet = delivered;
  try {
    native.setDirection(next);
  } finally {
    inNativeSetDirection = prevInSet;
    nativeDeliveredDuringSet = prevDelivered;
  }
  if (refreshI18n) i18nManager()?.__refresh?.();
  // Deliver synchronously for native modules (Android/iOS ExpoModulesCore) whose `directionChanged`
  // event fires asynchronously, so `DirectHost.setDirection` commits atomically with Svelte text updates.
  for (const sync of [...nativeSyncListeners]) {
    if (!delivered.has(sync)) sync(next);
  }
}

function normalize(value: unknown): LayoutDirection {
  return value === "rtl" ? "rtl" : "ltr";
}

function nativeModule(): LiveDirectionNative | null {
  if (cachedNative !== undefined) return cachedNative;
  try {
    // Talk directly to the autolinked `LiveDirection` Expo module (`react-native-live-direction`) so pure Svelte apps
    // never pull React or React Native's root barrel into the JS bundle.
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on first use so boot pays nothing
    const core = require("expo-modules-core") as { requireOptionalNativeModule?: <T>(name: string) => T | null };
    const found = core.requireOptionalNativeModule?.<LiveDirectionNative>("LiveDirection") ?? null;
    cachedNative = found && typeof found.getDirection === "function" && typeof found.setDirection === "function" ? found : null;
  } catch {
    cachedNative = null;
  }
  return cachedNative;
}

function i18nManager(): ShimmedI18nManager | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on first use
    const loaded = require("react-native/Libraries/ReactNative/I18nManager") as { default?: ShimmedI18nManager } & ShimmedI18nManager;
    return loaded.default ?? loaded;
  } catch {
    return null;
  }
}

function notifyReactive(): void {
  for (const update of [...reactiveUpdates]) update();
}

/**
 * Reads the current native layout direction (`"ltr"` or `"rtl"`).
 * Uses the built-in `LiveDirection` native module when linked and falls back to `I18nManager.isRTL` otherwise.
 */
export function getDirection(): LayoutDirection {
  const native = nativeModule();
  if (native) return normalize(native.getDirection());
  if (fallbackDirection !== undefined) return fallbackDirection;
  const i18n = i18nManager();
  const rtl = i18n?.getConstants?.()?.isRTL ?? i18n?.isRTL ?? false;
  return rtl ? "rtl" : "ltr";
}

/** Returns the explicit RTL override set by JS `setDirection()`, or `null` if never explicitly set. */
export function getExplicitDirectionRtl(): boolean | null {
  return explicitDirectionRtl;
}

/**
 * Switches the native layout direction (`"ltr"` or `"rtl"`) at runtime without restarting the app:
 * Yoga re-runs, native headers and controls follow, shimmed `I18nManager` refreshes, and reactive readers of `direction.current` re-run.
 */
export function setDirection(next: LayoutDirection): void {
  if (next !== "ltr" && next !== "rtl") {
    throw new Error(`expo-svelte: invalid layout direction ${JSON.stringify(next)} (expected "ltr" or "rtl")`);
  }
  explicitDirectionRtl = next === "rtl";
  const native = nativeModule();
  if (native) {
    invokeNativeSetDirection(native, next, true);
  } else {
    fallbackDirection = next;
    i18nManager()?.__refresh?.();
    for (const listener of [...localListeners]) listener({ direction: next });
  }
  notifyReactive();
}

/** Subscribes to runtime layout direction changes. */
export function addDirectionListener(listener: (event: DirectionChangeEvent) => void): DirectionSubscription {
  const native = nativeModule();
  if (native && typeof native.addListener === "function") {
    const pendingSyncEchoes: LayoutDirection[] = [];
    const syncEntry = (dir: LayoutDirection) => {
      if (pendingSyncEchoes.length >= MAX_PENDING_SYNC_ECHOES) pendingSyncEchoes.shift();
      pendingSyncEchoes.push(dir);
      listener({ direction: dir });
    };
    const sub = native.addListener("directionChanged", (event) => {
      const dir = normalize(event?.direction);
      if (inNativeSetDirection) {
        nativeDeliveredDuringSet?.add(syncEntry);
        pendingSyncEchoes.length = 0;
        listener({ direction: dir });
        return;
      }
      if (pendingSyncEchoes.length > 0 && pendingSyncEchoes[0] === dir) {
        pendingSyncEchoes.shift();
        return;
      }
      pendingSyncEchoes.length = 0;
      listener({ direction: dir });
    });
    nativeSyncListeners.add(syncEntry);
    return {
      remove() {
        nativeSyncListeners.delete(syncEntry);
        sub?.remove?.();
      },
    };
  }
  localListeners.add(listener);
  return {
    remove() {
      localListeners.delete(listener);
    },
  };
}

// One shared native/I18nManager subscription across every reactive reader of `direction.current`.
const subscribe = createSubscriber((update) => {
  reactiveUpdates.add(update);
  const nativeSub = addDirectionListener(update);
  const unsubI18n = i18nManager()?.subscribe?.(update);
  return () => {
    reactiveUpdates.delete(update);
    nativeSub.remove();
    unsubI18n?.();
  };
});

/**
 * The app's live layout direction (`"ltr"` or `"rtl"`), reactive like `colorScheme`: a template, `$derived`, or `$effect`
 * that reads `direction.current` re-runs when the direction switches, and assigning `direction.current = "rtl"` flips the
 * native surface live without restarting the app.
 */
export const direction = {
  get current(): LayoutDirection {
    subscribe();
    return getDirection();
  },
  set current(next: LayoutDirection) {
    setDirection(next);
  },
};

/**
 * Installs the lazy `globalThis.__RTL_SET_DIRECTION__` bridge consumed by the shimmed `I18nManager.setDirection()`.
 * Called from `polyfills.ts` on device startup; loads no native module until `I18nManager.setDirection()` is invoked.
 */
export function installDirectionBridge(scope: Record<string, unknown> = globalThis as Record<string, unknown>): void {
  if (typeof scope.__RTL_SET_DIRECTION__ === "function") return;
  scope.__RTL_SET_DIRECTION__ = (next: LayoutDirection) => {
    if (next !== "ltr" && next !== "rtl") return;
    explicitDirectionRtl = next === "rtl";
    const native = nativeModule();
    if (native) {
      invokeNativeSetDirection(native, next, false);
    } else {
      fallbackDirection = next;
      for (const listener of [...localListeners]) listener({ direction: next });
    }
    notifyReactive();
  };
}

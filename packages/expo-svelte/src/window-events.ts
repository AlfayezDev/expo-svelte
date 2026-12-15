/**
 * Standard `window` lifecycle events (`focus`, `blur`, `visibilitychange`) and `window.open(url)` on the device.
 *
 * - `window.addEventListener("focus" | "blur" | "visibilitychange", listener)` follows React Native's `AppState`
 *   lazily (no native subscription is created until a listener is attached, and the subscription is released when
 *   the last listener is removed).
 * - Does NOT install a fake `document` global, so browser-DOM checks (`typeof document === "undefined"`) stay honest.
 * - `window.open(url)` opens `http:`/`https:` URLs in `expo-web-browser` when installed (SFSafariViewController /
 *   Chrome Custom Tabs), falling back to React Native's `Linking.openURL` for all URLs.
 */
import type { EventSubscription as NativeEventSubscription } from "react-native/Libraries/vendor/emitter/EventEmitter";

type WindowEventType = "focus" | "blur" | "visibilitychange";
type Listener = (event?: { type: string; visibilityState?: "visible" | "hidden" }) => void;

export type AppStateLike = {
  readonly currentState?: string;
  addEventListener(type: "change", listener: (state: string) => void): NativeEventSubscription;
};

export type OpenBrowserLike = {
  openBrowserAsync(url: string, options?: Record<string, unknown>): Promise<unknown>;
};

export type LinkingLike = {
  openURL(url: string): Promise<unknown>;
};

/* eslint-disable @typescript-eslint/no-require-imports -- lazy on first call so boot pays nothing */
const loadAppState = (): AppStateLike =>
  (require("react-native/Libraries/AppState/AppState") as { default: AppStateLike }).default;
const loadLinking = (): LinkingLike =>
  (require("react-native/Libraries/Linking/Linking") as { default: LinkingLike }).default;
const loadOptionalWebBrowser = (): OpenBrowserLike | null => {
  try {
    const core = require("expo-modules-core") as {
      requireOptionalNativeModule?: <T>(name: string) => T | null;
    };
    const mod = core.requireOptionalNativeModule?.<Partial<OpenBrowserLike>>("ExpoWebBrowser");
    return typeof mod?.openBrowserAsync === "function" ? (mod as OpenBrowserLike) : null;
  } catch {
    return null;
  }
};
/* eslint-enable @typescript-eslint/no-require-imports */

export type WindowPolyfillDeps = {
  appState?: () => AppStateLike;
  linking?: () => LinkingLike;
  webBrowser?: () => OpenBrowserLike | null;
};

const SUPPORTED_EVENTS = new Set<string>(["focus", "blur", "visibilitychange"]);

/** Installs `window.addEventListener` (`focus`, `blur`, `visibilitychange`), `removeEventListener`, and `window.open`. */
export function installWindowEvents(
  scope: Record<string, unknown>,
  deps: WindowPolyfillDeps = {},
): void {
  const getAppState = deps.appState ?? loadAppState;
  const getLinking = deps.linking ?? loadLinking;
  const getWebBrowser = deps.webBrowser ?? loadOptionalWebBrowser;

  if (typeof scope.addEventListener !== "function") {
    const listeners: Record<WindowEventType, Set<Listener>> = {
      focus: new Set(),
      blur: new Set(),
      visibilitychange: new Set(),
    };
    let appSub: NativeEventSubscription | null = null;
    let wasActive = true;

    const totalListeners = (): number =>
      listeners.focus.size + listeners.blur.size + listeners.visibilitychange.size;

    const dispatch = (type: WindowEventType, visibilityState: "visible" | "hidden"): void => {
      const event = { type, visibilityState };
      for (const listener of [...listeners[type]]) listener(event);
    };

    const ensureSubscription = (): void => {
      if (appSub !== null) return;
      const appState = getAppState();
      wasActive = (appState.currentState ?? "active") === "active";
      appSub = appState.addEventListener("change", (nextState) => {
        const isActive = nextState === "active";
        if (isActive === wasActive) return;
        wasActive = isActive;
        const visibilityState = isActive ? "visible" : "hidden";
        dispatch(isActive ? "focus" : "blur", visibilityState);
        dispatch("visibilitychange", visibilityState);
      });
    };

    const releaseIfEmpty = (): void => {
      if (appSub !== null && totalListeners() === 0) {
        appSub.remove();
        appSub = null;
      }
    };

    Object.assign(scope, {
      addEventListener(type: string, listener: Listener | null | undefined) {
        if (typeof listener !== "function" || !SUPPORTED_EVENTS.has(type)) return;
        listeners[type as WindowEventType].add(listener);
        ensureSubscription();
      },
      removeEventListener(type: string, listener: Listener | null | undefined) {
        if (typeof listener !== "function" || !SUPPORTED_EVENTS.has(type)) return;
        listeners[type as WindowEventType].delete(listener);
        releaseIfEmpty();
      },
    });
  }

  if (typeof scope.open !== "function") {
    Object.defineProperty(scope, "open", {
      value(url?: string | URL): null {
        if (url === undefined || url === null) return null;
        const href = String(url).trim();
        if (!href) return null;
        const isHttp = /^https?:\/\//i.test(href);
        const browser = isHttp ? getWebBrowser() : null;
        if (browser) {
          void browser.openBrowserAsync(href, {}).catch(() => getLinking().openURL(href));
        } else {
          void getLinking().openURL(href);
        }
        return null;
      },
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }
}

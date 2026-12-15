import { describe, expect, test } from "bun:test";
import { installWindowEvents, type AppStateLike } from "../../src/window-events.ts";

function fakeAppState(initial = "active") {
  let state = initial;
  const listeners = new Set<(next: string) => void>();
  let subscriptions = 0;
  let removals = 0;
  const api: AppStateLike = {
    get currentState() { return state; },
    addEventListener(_type, listener) {
      subscriptions++;
      listeners.add(listener);
      return {
        remove() {
          removals++;
          listeners.delete(listener);
        },
      } as ReturnType<AppStateLike["addEventListener"]>;
    },
  };
  return {
    api,
    emit(next: string) {
      state = next;
      for (const fn of [...listeners]) fn(next);
    },
    counts: () => ({ subscriptions, removals, active: listeners.size }),
  };
}

describe("window lifecycle events (focus, blur, visibilitychange)", () => {
  test("installs lazily with zero AppState subscriptions until a listener is attached, and releases on remove", () => {
    const appState = fakeAppState("active");
    const win: Record<string, unknown> = {};
    installWindowEvents(win, { appState: () => appState.api });

    expect(appState.counts()).toEqual({ subscriptions: 0, removals: 0, active: 0 });
    expect("document" in win).toBe(false);

    const seen: string[] = [];
    const onFocus = (ev?: { type: string; visibilityState?: string }) => seen.push(`${ev?.type}:${ev?.visibilityState}`);
    const onBlur = (ev?: { type: string; visibilityState?: string }) => seen.push(`${ev?.type}:${ev?.visibilityState}`);
    const onVis = (ev?: { type: string; visibilityState?: string }) => seen.push(`${ev?.type}:${ev?.visibilityState}`);

    const add = win.addEventListener as (type: string, fn: typeof onFocus) => void;
    const remove = win.removeEventListener as (type: string, fn: typeof onFocus) => void;

    // Unsupported events are ignored and do not subscribe.
    add("resize", onFocus);
    expect(appState.counts().subscriptions).toBe(0);

    add("focus", onFocus);
    add("blur", onBlur);
    add("visibilitychange", onVis);
    expect(appState.counts()).toEqual({ subscriptions: 1, removals: 0, active: 1 });

    // active -> background fires blur + visibilitychange(hidden)
    appState.emit("background");
    // background -> inactive is still non-active (deduped)
    appState.emit("inactive");
    // inactive -> active fires focus + visibilitychange(visible)
    appState.emit("active");

    expect(seen).toEqual([
      "blur:hidden",
      "visibilitychange:hidden",
      "focus:visible",
      "visibilitychange:visible",
    ]);

    remove("focus", onFocus);
    expect(appState.counts().active).toBe(1);
    remove("blur", onBlur);
    remove("visibilitychange", onVis);
    expect(appState.counts()).toEqual({ subscriptions: 1, removals: 1, active: 0 });
  });
});

describe("window.open", () => {
  test("opens http(s) URLs via expo-web-browser when available and falls back to Linking.openURL", async () => {
    const browserCalls: string[] = [];
    const linkingCalls: string[] = [];
    const win: Record<string, unknown> = {};
    installWindowEvents(win, {
      webBrowser: () => ({ openBrowserAsync: async (url) => { browserCalls.push(url); } }),
      linking: () => ({ openURL: async (url) => { linkingCalls.push(url); } }),
    });

    const open = win.open as (url?: string | URL) => null;
    expect(open("https://example.com/docs")).toBeNull();
    expect(open("mailto:hi@example.com")).toBeNull();
    expect(open("  ")).toBeNull();
    expect(open(undefined)).toBeNull();
    await Promise.resolve();

    expect(browserCalls).toEqual(["https://example.com/docs"]);
    expect(linkingCalls).toEqual(["mailto:hi@example.com"]);
  });

  test("falls back to Linking.openURL when expo-web-browser is absent or rejects", async () => {
    const linkingCalls: string[] = [];
    const win: Record<string, unknown> = {};
    installWindowEvents(win, {
      webBrowser: () => ({ openBrowserAsync: async () => { throw new Error("unavailable"); } }),
      linking: () => ({ openURL: async (url) => { linkingCalls.push(url); } }),
    });

    const open = win.open as (url?: string) => null;
    open("https://example.com/fallback");
    await new Promise((r) => setTimeout(r, 0));
    expect(linkingCalls).toEqual(["https://example.com/fallback"]);
  });

  test("online and offline events subscribe lazily to network changes and release on remove", () => {
    const listeners = new Set<(state: { isConnected?: boolean; isInternetReachable?: boolean | null }) => void>();
    let subs = 0;
    let removals = 0;
    const win: Record<string, unknown> = {};
    installWindowEvents(win, {
      network: () => ({
        addListener(_event, fn) {
          subs++;
          listeners.add(fn);
          return { remove() { removals++; listeners.delete(fn); } } as ReturnType<NonNullable<import("../../src/window-events.ts").NetworkLike["addListener"]>>;
        },
      }),
    });
    expect(subs).toBe(0);
    const seen: string[] = [];
    const onOffline = (e?: { type: string }) => seen.push(e?.type ?? "");
    const onOnline = (e?: { type: string }) => seen.push(e?.type ?? "");
    const add = win.addEventListener as (type: string, fn: typeof onOffline) => void;
    const remove = win.removeEventListener as (type: string, fn: typeof onOffline) => void;
    add("offline", onOffline);
    add("online", onOnline);
    expect(subs).toBe(1);
    for (const fn of [...listeners]) fn({ isConnected: false, isInternetReachable: false });
    for (const fn of [...listeners]) fn({ isConnected: true, isInternetReachable: true });
    expect(seen).toEqual(["offline", "online"]);
    remove("offline", onOffline);
    remove("online", onOnline);
    expect(removals).toBe(1);
  });
});

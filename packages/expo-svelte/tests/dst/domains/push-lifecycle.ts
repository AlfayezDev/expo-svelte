/**
 * DST Domain 4 — Push Notifications Lifecycle (`PushClient` ↔ Native `SveltePush` `ShowGate` / `BackgroundWaits` / `Linking`).
 *
 * Drives real production `PushClient` (`src/push/client.ts`) against an adversarial native `SveltePush`
 * simulator over `SimClock`, `NativeBus`, `SimStorage`, and `SimOS`:
 * - Foreground `ShowGate` CAS (900ms JS hook timeout vs 1000ms native fallback -> show AT MOST ONCE!)
 * - `BackgroundWaits` completion id (`backgroundDone(id)` called EXACTLY ONCE even if hook throws!)
 * - Token rotation racing slow/failing `save()` and `unsubscribe()` (`#generation` / `#rotations` guards!)
 * - Launch-tap vs running-tap `Linking` delivery across Activity/router restarts (`launchScope`).
 */

import {
  FOREGROUND_TIMEOUT_MS,
  PushClient,
  SAVED_TOKEN_KEY,
  type NativePushEvents,
  type NativePushModule,
  type PushPermission,
  type PushState,
} from "../../../src/push/client.ts";
import type { PushHooks } from "../../../src/push/hooks.ts";
import type { PushMessage, PushToken } from "../../../src/push/types.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  SimOS,
  SimStorage,
  type DstDomain,
} from "../kernel/index.ts";

const NATIVE_SHOW_TIMEOUT_MS = 1000;

type PushOp =
  | { kind: "subscribe"; saveDelayMs: number; saveFails: boolean; permOutcome: PushPermission }
  | { kind: "unsubscribe" }
  | { kind: "rotate-token"; suffix: number }
  | { kind: "foreground-message"; slowHookMs: number; bridgeDelayMs: number; hookThrows: boolean; banner: boolean }
  | { kind: "background-message"; hookThrows: boolean }
  | { kind: "opened-tap"; allowOpen: boolean; url: string }
  | { kind: "router-restart"; withLaunchTap: boolean; url: string }
  | { kind: "foreground-return" }
  | { kind: "advance"; ms: number };

export const pushLifecycleDomain: DstDomain<PushOp> = {
  name: "push-lifecycle",
  description: "PushClient <-> Native SveltePush ShowGate CAS, BackgroundWaits, token rotation vs unsubscribe, and Linking handoff",
  requiredCoverage: [
    "subscribe-saved",
    "subscribe-save-failed",
    "token-rotated",
    "unsubscribe-cleared",
    "foreground-shown-js",
    "foreground-timeout-fallback",
    "background-done-ok",
    "background-done-on-throw",
    "opened-url-delivered",
    "opened-url-suppressed",
    "launch-tap-after-restart",
  ],
  mutations: ["double-show-on-timeout", "drop-background-done", "resurrect-unsubscribed-token"],

  createSession({ rng, faults, ledger, mutation }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const storage = new SimStorage();
    const os = new SimOS();
    const opRng = rng.fork("ops");

    const listeners: { [K in keyof NativePushEvents]: Set<(payload: NativePushEvents[K]) => void> } = {
      token: new Set(),
      message: new Set(),
      opened: new Set(),
      background: new Set(),
    };

    let nativePerm: PushPermission = "prompt";
    let nextTokenVersion = 1;
    let currentNativeToken: PushToken | null = null;
    let launchMessage: PushMessage | null = null;
    let msgSeq = 1;
    let bgSeq = 1;

    // ShowGate per message id: ensures exact single-winner display (JS show() XOR native 1s fallback).
    const showGate = new Map<string, { shownCount: number; closed: boolean; fallbackTimer: number | null; bridgeDelayMs: number }>();
    // BackgroundWaits per completion id: ensures `backgroundDone(id)` fires exactly once!
    const bgWaits = new Map<string, { doneCount: number; startedAtMs: number }>();

    // Simulated backend token store & app hooks.
    let serverSavedToken: string | null = null;
    let isSubscribedIntent = false;
    let nextSaveDelayMs = 10;
    let nextSaveFails = false;
    let currentHooks: PushHooks = {};
    let currentRouterScope: object = { id: 1 };
    let routerScopeId = 1;
    let initialRouterBooted = false;
    const receivedUrls: string[] = [];

    const makeToken = (version: number): PushToken => ({
      provider: "fcm",
      token: `tok-v${version}`,
      app: "dev.example.app",
      environment: "production",
    });

    const native: NativePushModule = {
      enabled: true,
      permission: async () => nativePerm,
      requestPermission: async () => nativePerm,
      register: async () => {
        currentNativeToken ??= makeToken(nextTokenVersion++);
        return currentNativeToken;
      },
      unregister: async () => {
        currentNativeToken = null;
      },
      show: async (message: PushMessage) => {
        const gate = showGate.get(message.id);
        if (!gate) return;
        const deliver = (): void => {
          if (mutation === "double-show-on-timeout") {
            gate.shownCount++;
            return;
          }
          if (gate.closed) return;
          gate.closed = true;
          if (gate.fallbackTimer !== null) {
            clock.clearTimeout(gate.fallbackTimer);
            gate.fallbackTimer = null;
          }
          gate.shownCount++;
          ledger.hit("foreground-shown-js");
        };
        if (gate.bridgeDelayMs > 0) {
          await new Promise<void>((resolve) => {
            clock.setTimeout(() => {
              deliver();
              resolve();
            }, gate.bridgeDelayMs, `native-show-bridge:${message.id}`);
          });
        } else {
          deliver();
        }
      },
      takeLaunchMessage: () => {
        const m = launchMessage;
        launchMessage = null;
        return m;
      },
      backgroundDone: (id: string) => {
        if (mutation === "drop-background-done") return;
        const w = bgWaits.get(id);
        if (w) w.doneCount++;
      },
      addListener(event, listener) {
        const set = listeners[event] as Set<(payload: NativePushEvents[typeof event]) => void>;
        set.add(listener);
        return {
          remove() {
            set.delete(listener);
          },
        };
      },
    };

    const state: PushState = { permission: "prompt", token: null };
    const client = new PushClient({
      native,
      state,
      hooks: () => currentHooks,
      storage: () => storage,
      onForeground: (listener) => {
        os.onForeground(listener);
      },
      linking: os.linking,
      launchScope: () => currentRouterScope,
    });
    client.start();

    os.linking.addEventListener("url", (event) => {
      receivedUrls.push(event.url);
    });

    const saveFn = async (token: PushToken): Promise<void> => {
      const delay = nextSaveDelayMs;
      const shouldFail = nextSaveFails;
      await new Promise<void>((resolve, reject) => {
        clock.setTimeout(() => {
          if (shouldFail) reject(new Error("Simulated backend 503"));
          else resolve();
        }, delay, "push:save");
      });
      serverSavedToken = token.token;
    };

    const origConsoleError = console.error;
    const origConsoleWarn = console.warn;
    console.error = () => undefined;
    console.warn = () => undefined;

    return {
      nextOp(): PushOp {
        const kind = opRng.weighted<PushOp["kind"]>([
          ["subscribe", 18],
          ["unsubscribe", 10],
          ["rotate-token", 12],
          ["foreground-message", 16],
          ["background-message", 12],
          ["opened-tap", 12],
          ["router-restart", 8],
          ["foreground-return", 6],
          ["advance", 12],
        ]);
        switch (kind) {
          case "subscribe":
            return {
              kind: "subscribe",
              saveDelayMs: opRng.pick([5, 30, 120]),
              saveFails: opRng.bool(0.3),
              permOutcome: opRng.pick(["granted", "granted", "granted", "denied"] as const),
            };
          case "unsubscribe":
            return { kind: "unsubscribe" };
          case "rotate-token":
            return { kind: "rotate-token", suffix: nextTokenVersion++ };
          case "foreground-message": {
            const slowHookMs = opRng.pick([0, 20, 100, FOREGROUND_TIMEOUT_MS + 250]);
            const bridgeDelayMs = slowHookMs > FOREGROUND_TIMEOUT_MS ? opRng.pick([0, 180]) : opRng.pick([0, 10]);
            return {
              kind: "foreground-message",
              slowHookMs,
              bridgeDelayMs,
              hookThrows: opRng.bool(0.25),
              banner: opRng.bool(0.7),
            };
          }
          case "background-message":
            return { kind: "background-message", hookThrows: opRng.bool(0.35) };
          case "opened-tap":
            return { kind: "opened-tap", allowOpen: opRng.bool(0.7), url: `/orders/${opRng.int(1, 99)}` };
          case "router-restart":
            return { kind: "router-restart", withLaunchTap: opRng.bool(0.6), url: `/inbox/${opRng.int(1, 50)}` };
          case "foreground-return":
            return { kind: "foreground-return" };
          case "advance":
            return { kind: "advance", ms: opRng.pick([50, 250, 1100]) };
        }
      },

      async apply(op): Promise<void> {
        if (!initialRouterBooted) {
          initialRouterBooted = true;
          await os.linking.getInitialURL();
        }
        switch (op.kind) {
          case "subscribe": {
            nativePerm = op.permOutcome;
            nextSaveDelayMs = op.saveDelayMs;
            nextSaveFails = op.saveFails;
            const p = client.subscribe({ save: saveFn });
            await clock.advanceByAsync(op.saveDelayMs + 25);
            try {
              const res = await p;
              if (res !== null) {
                isSubscribedIntent = true;
                ledger.hit("subscribe-saved");
              }
            } catch {
              ledger.hit("subscribe-save-failed");
            }
            break;
          }
          case "unsubscribe": {
            isSubscribedIntent = false;
            const p = client.unsubscribe();
            await clock.advanceByAsync(30);
            await p;
            if (mutation === "resurrect-unsubscribed-token") {
              storage.setItem(SAVED_TOKEN_KEY, JSON.stringify(makeToken(999)));
            }
            ledger.hit("unsubscribe-cleared");
            break;
          }
          case "rotate-token": {
            const rotated = makeToken(op.suffix);
            currentNativeToken = rotated;
            nextSaveDelayMs = 15;
            nextSaveFails = false;
            for (const l of [...listeners.token]) l(rotated);
            await clock.advanceByAsync(40);
            ledger.hit("token-rotated");
            break;
          }
          case "foreground-message": {
            const id = `fg-${msgSeq++}`;
            const message: PushMessage = { id, title: "Alert", body: "Order ready", data: {} };
            const gate = {
              shownCount: 0,
              closed: false,
              fallbackTimer: null as number | null,
              bridgeDelayMs: op.bridgeDelayMs,
            };
            showGate.set(id, gate);
            // Native 1s fallback timer mirrors Android `ShowGate` / iOS `Presentation` timeout.
            gate.fallbackTimer = clock.setTimeout(
              () => {
                if (mutation === "double-show-on-timeout") {
                  gate.shownCount++;
                  ledger.hit("foreground-timeout-fallback");
                  return;
                }
                if (gate.closed) return;
                gate.closed = true;
                gate.shownCount++;
                ledger.hit("foreground-timeout-fallback");
              },
              NATIVE_SHOW_TIMEOUT_MS,
              `native-show-fallback:${id}`,
            );

            currentHooks = {
              foreground: async () => {
                if (op.slowHookMs > 0) {
                  await new Promise<void>((resolve) => clock.setTimeout(resolve, op.slowHookMs, `fg-hook:${id}`));
                }
                if (op.hookThrows) throw new Error("Simulated foreground hook crash");
                return { banner: op.banner, sound: true };
              },
            };
            for (const l of [...listeners.message]) l(message);
            await clock.advanceByAsync(Math.max(op.slowHookMs, NATIVE_SHOW_TIMEOUT_MS) + op.bridgeDelayMs + 50);
            break;
          }
          case "background-message": {
            const id = `bg-wake-${bgSeq++}`;
            bgWaits.set(id, { doneCount: 0, startedAtMs: clock.now() });
            currentHooks = {
              background: async () => {
                if (op.hookThrows) {
                  ledger.hit("background-done-on-throw");
                  throw new Error("Simulated background hook throw");
                }
                ledger.hit("background-done-ok");
              },
            };
            for (const l of [...listeners.background]) {
              l({ id, message: { id: `m-${id}`, data: { sync: "1" } } });
            }
            await clock.advanceByAsync(40);
            break;
          }
          case "opened-tap": {
            const before = receivedUrls.length;
            currentHooks = {
              opened: () => (op.allowOpen ? undefined : false),
            };
            for (const l of [...listeners.opened]) {
              l({ id: `tap-${msgSeq++}`, title: "Tap", body: "Open", url: op.url, data: {} });
            }
            await clock.advanceByAsync(20);
            if (op.allowOpen) {
              assertEq(receivedUrls.length, before + 1, "Allowed opened tap must emit Linking URL");
              ledger.hit("opened-url-delivered");
            } else {
              assertEq(receivedUrls.length, before, "Suppressed opened tap must NOT emit Linking URL");
              ledger.hit("opened-url-suppressed");
            }
            break;
          }
          case "router-restart": {
            currentRouterScope = { id: ++routerScopeId };
            currentHooks = {};
            if (op.withLaunchTap) {
              launchMessage = { id: `launch-${msgSeq++}`, title: "Launch", body: "Deep", url: op.url, data: {} };
            }
            const initial = await os.linking.getInitialURL();
            if (op.withLaunchTap) {
              assertInvariant(typeof initial === "string" && initial.includes(op.url), "Launch tap URL missing after router restart", {
                initial,
                expected: op.url,
              });
              ledger.hit("launch-tap-after-restart");
            }
            break;
          }
          case "foreground-return": {
            os.setAppState("background");
            os.setAppState("active");
            await clock.advanceByAsync(20);
            break;
          }
          case "advance":
            await clock.advanceByAsync(op.ms);
            break;
        }
      },

      checkInvariants(tick): void {
        // 1. Every settled foreground message MUST be shown AT MOST ONCE (never double-shown!).
        for (const [id, gate] of showGate) {
          assertInvariant(gate.shownCount <= 1, `Foreground message "${id}" displayed ${gate.shownCount} times (ShowGate violation!)`, { tick });
        }
        // 2. Every settled background wake MUST call `backgroundDone(id)` EXACTLY ONCE!
        for (const [id, wait] of bgWaits) {
          if (clock.now() - wait.startedAtMs >= 30) {
            assertEq(wait.doneCount, 1, `Background wake "${id}" called backgroundDone ${wait.doneCount} times`, { tick });
          }
        }
        // 3. When unsubscribed, persisted token MUST be cleared (never resurrected!).
        if (!isSubscribedIntent && state.token === null) {
          assertEq(storage.getItem(SAVED_TOKEN_KEY), null, "Unsubscribed push client retained/resurrected token in storage", { tick });
        }
      },

      snapshot() {
        return {
          now: clock.now(),
          perm: state.permission,
          token: state.token?.token ?? null,
          serverSavedToken,
          storage: storage.snapshot(),
          shownTotal: [...showGate.values()].reduce((s, g) => s + g.shownCount, 0),
          bgDoneTotal: [...bgWaits.values()].reduce((s, w) => s + w.doneCount, 0),
          urls: receivedUrls.length,
          bus: bus.stats,
        };
      },

      dispose() {
        console.error = origConsoleError;
        console.warn = origConsoleWarn;
        guard.restore();
      },
    };
  },
};

/**
 * Layer 1 Domain 4 — Real `src/push/client.ts` (`PushClient`) DST.
 *
 * ZERO mock-sabotage mutations: drives REAL `PushClient` directly against deterministic
 * boundary timing races (`subscribe` vs `unsubscribe`, concurrent account-switch `subscribe`,
 * launch-tap vs router-listener gap, out-of-order `opened` hooks, foreground `ShowGate` vs
 * native timeout, and `backgroundDone` on hook throw).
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
import type { PushToken } from "../../../src/push/types.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  SimOS,
  SimStorage,
  type DstDomain,
} from "../kernel/index.ts";

type PushClientOp =
  | { kind: "subscribe-and-rotate" }
  | { kind: "foreground-and-background"; hookThrows: boolean; slowHookMs: number }
  | { kind: "unsubscribe-vs-subscribe-race" }
  | { kind: "account-switch-concurrent-subscribe" }
  | { kind: "tap-between-launch-url-and-router-mount" }
  | { kind: "out-of-order-opened-hooks" };

export const pushClientDomain: DstDomain<PushClientOp> = {
  name: "push-client",
  description: "REAL src/push/client.ts (PushClient) under concurrent subscribe/unsubscribe, account switch, launch-tap & hook races",
  requiredCoverage: [
    "subscribe-saved",
    "token-rotated",
    "foreground-shown",
    "background-done-on-throw",
    "unsubscribe-cleared",
  ],
  knownBugs: [
    "BUG-TS-13:push-unsubscribe-vs-subscribe-provider-race",
    "BUG-TS-14:push-concurrent-subscribe-skips-second-save",
    "BUG-TS-15:push-tap-dropped-before-router-listener",
    "BUG-TS-16b:push-out-of-order-opened-hook-clobber",
  ],

  createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");
    const storage = new SimStorage();
    const os = new SimOS();

    const origError = console.error;
    const origWarn = console.warn;
    console.error = () => undefined;
    console.warn = () => undefined;

    const listeners: { [K in keyof NativePushEvents]: Set<(payload: NativePushEvents[K]) => void> } = {
      token: new Set(),
      message: new Set(),
      opened: new Set(),
      background: new Set(),
    };

    let providerRegisteredToken: PushToken | null = null;
    let nextVer = 1;
    let unregisterDelayMs = 0;
    let registerDelayMs = 0;
    let currentHooks: PushHooks = {};
    let currentScope: object = { id: 1 };
    let msgSeq = 1;
    const shownCounts = new Map<string, number>();
    const bgDoneCounts = new Map<string, number>();

    const makeToken = (v: number): PushToken => ({
      provider: "fcm",
      token: `tok-v${v}`,
      app: "dev.expo.svelte",
      environment: "production",
    });

    const native: NativePushModule = {
      enabled: true,
      permission: async () => "granted" as PushPermission,
      requestPermission: async () => "granted" as PushPermission,
      register: async () => {
        const delay = registerDelayMs;
        if (delay > 0) await new Promise<void>((r) => clock.setTimeout(r, delay, "push:register"));
        providerRegisteredToken ??= makeToken(nextVer++);
        return providerRegisteredToken;
      },
      unregister: async () => {
        const delay = unregisterDelayMs;
        if (delay > 0) await new Promise<void>((r) => clock.setTimeout(r, delay, "push:unregister"));
        providerRegisteredToken = null;
      },
      show: async (message) => {
        shownCounts.set(message.id, (shownCounts.get(message.id) ?? 0) + 1);
      },
      takeLaunchMessage: () => null,
      backgroundDone: (id) => {
        bgDoneCounts.set(id, (bgDoneCounts.get(id) ?? 0) + 1);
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
      onForeground: (l) => os.onForeground(l),
      linking: os.linking,
      launchScope: () => currentScope,
    });
    client.start();

    let completedOps = 0;

    return {
      nextOp(): PushClientOp {
        const kind = opRng.weighted<PushClientOp["kind"]>([
          ["subscribe-and-rotate", 28],
          ["foreground-and-background", 26],
          ["unsubscribe-vs-subscribe-race", hunt ? 14 : 4],
          ["account-switch-concurrent-subscribe", hunt ? 14 : 4],
          ["tap-between-launch-url-and-router-mount", hunt ? 12 : 4],
          ["out-of-order-opened-hooks", hunt ? 12 : 4],
        ]);
        if (kind === "foreground-and-background") {
          return {
            kind,
            hookThrows: opRng.bool(0.5),
            slowHookMs: opRng.pick([0, 30, FOREGROUND_TIMEOUT_MS + 100]),
          };
        }
        return { kind };
      },

      async apply(op): Promise<void> {
        completedOps++;
        switch (op.kind) {
          case "subscribe-and-rotate": {
            registerDelayMs = 0;
            unregisterDelayMs = 0;
            const saved: string[] = [];
            const tok = await clock.advanceUntilSettled(
              client.subscribe({
                save: async (t) => {
                  saved.push(t.token);
                },
              }),
            );
            assertInvariant(tok !== null, "subscribe() returned null under granted permission");
            ledger.hit("subscribe-saved");

            const rotated = makeToken(nextVer++);
            providerRegisteredToken = rotated;
            for (const l of [...listeners.token]) l(rotated);
            await clock.advanceByAsync(30);
            assertEq(state.token?.token, rotated.token, "Rotated token not reflected in PushState");
            assertEq(saved.at(-1), rotated.token, "Rotated token not saved to backend");
            ledger.hit("token-rotated");

            await clock.advanceUntilSettled(client.unsubscribe());
            assertEq(storage.getItem(SAVED_TOKEN_KEY), null, "unsubscribe() did not clear SAVED_TOKEN_KEY");
            ledger.hit("unsubscribe-cleared");
            break;
          }

          case "foreground-and-background": {
            const fgId = `fg-${msgSeq++}`;
            currentHooks = {
              foreground: async () => {
                if (op.slowHookMs > 0) await new Promise<void>((r) => clock.setTimeout(r, op.slowHookMs, "fg-hook"));
                if (op.hookThrows) throw new Error("hook threw");
                return { banner: true, sound: true };
              },
              background: async () => {
                if (op.hookThrows) throw new Error("bg hook threw");
              },
            };
            for (const l of [...listeners.message]) {
              l({ id: fgId, title: "Hi", body: "Msg", data: {} });
            }
            const bgId = `bg-${msgSeq++}`;
            for (const l of [...listeners.background]) {
              l({ id: bgId, message: { id: `m-${bgId}`, data: {} } });
            }
            await clock.advanceByAsync(op.slowHookMs + FOREGROUND_TIMEOUT_MS + 50);
            assertEq(shownCounts.get(fgId), 1, `Foreground message ${fgId} not shown exactly once`);
            assertEq(bgDoneCounts.get(bgId), 1, `Background wake ${bgId} did not call backgroundDone exactly once`);
            ledger.hit("foreground-shown");
            if (op.hookThrows) ledger.hit("background-done-on-throw");
            break;
          }

          case "unsubscribe-vs-subscribe-race": {
            if (!hunt) break;
            // HUNT BUG-TS-13: slow native.unregister() (100ms) races fast subscribe() (10ms).
            // Unregister finishes LAST, deleting the newly registered token at FCM/APNs while JS thinks state.token is active!
            registerDelayMs = 0;
            unregisterDelayMs = 0;
            await clock.advanceUntilSettled(client.subscribe({ save: async () => {} }));
            unregisterDelayMs = 100;
            registerDelayMs = 10;
            const unsubP = client.unsubscribe();
            const subP = client.subscribe({ save: async () => {} });
            await clock.advanceUntilSettled(Promise.all([unsubP, subP]));
            registerDelayMs = 0;
            unregisterDelayMs = 0;
            assertInvariant(
              state.token === null || providerRegisteredToken !== null,
              "[BUG-TS-13] unsubscribe() raced subscribe(): slow native.unregister() wiped newly registered provider token while PushClient still holds state.token",
              { jsToken: state.token?.token ?? null, providerToken: providerRegisteredToken?.token ?? null },
            );
            break;
          }

          case "account-switch-concurrent-subscribe": {
            if (!hunt) break;
            // HUNT BUG-TS-14: User A's slow save1(T1) is in flight; User B signs in and calls subscribe({ save: save2 })
            // on the same device token T1 -> PushClient joins save1 via `#saving.get(key)` and NEVER calls save2!
            await clock.advanceUntilSettled(client.unsubscribe());
            let save1Calls = 0;
            let save2Calls = 0;
            const p1 = client.subscribe({
              save: async () => {
                save1Calls++;
                await new Promise<void>((r) => clock.setTimeout(r, 80, "save1"));
              },
            });
            await clock.advanceByAsync(10);
            const p2 = client.subscribe({
              save: async () => {
                save2Calls++;
              },
            });
            await clock.advanceUntilSettled(Promise.all([p1, p2]));
            assertEq(save1Calls, 1, "save1 should have been called once");
            assertEq(
              save2Calls,
              1,
              "[BUG-TS-14] Concurrent subscribe({ save: save2 }) coalesced onto in-flight save1 and skipped save2 for new account",
            );
            break;
          }

          case "tap-between-launch-url-and-router-mount": {
            if (!hunt) break;
            // HUNT BUG-TS-15: openLaunchURL calls getInitialURL() BEFORE <Router> attaches its `url` listener!
            // Then a tap arrives BEFORE <Router> calls addEventListener("url") -> PushClient emits into void and drops the tap!
            const freshScope = { id: ++msgSeq };
            currentScope = freshScope;
            currentHooks = {};
            await os.linking.getInitialURL();
            // Tap arrives now while zero router listeners are attached!
            for (const l of [...listeners.opened]) {
              l({ id: `tap-${msgSeq++}`, title: "T", body: "B", url: "/orders/777", data: {} });
            }
            await clock.advanceByAsync(20);
            // Router finishes mounting and attaches its url listener + reads initial URL:
            const heard: string[] = [];
            const sub = os.linking.addEventListener("url", (e) => heard.push(e.url));
            const initial = await os.linking.getInitialURL();
            sub.remove();
            assertInvariant(
              heard.some((u) => u.includes("/orders/777")) || (typeof initial === "string" && initial.includes("/orders/777")),
              "[BUG-TS-15] Notification tap arriving between openLaunchURL() and <Router> addEventListener('url') was silently dropped",
              { heard, initial },
            );
            break;
          }

          case "out-of-order-opened-hooks": {
            if (!hunt) break;
            // HUNT BUG-TS-16b: Tap 1 has a slow async `opened` hook (80ms); Tap 2 arrives at t=10ms with a fast hook (5ms).
            // Tap 1 resolves AFTER Tap 2 and overwrites navigation back to stale Tap 1!
            const delivered: string[] = [];
            const sub = os.linking.addEventListener("url", (e) => delivered.push(e.url));
            await os.linking.getInitialURL();
            currentHooks = {
              opened: async (msg) => {
                const delay = msg.url === "/first-stale" ? 80 : 5;
                await new Promise<void>((r) => clock.setTimeout(r, delay, `opened:${msg.url}`));
              },
            };
            for (const l of [...listeners.opened]) {
              l({ id: `t1-${msgSeq++}`, title: "1", body: "1", url: "/first-stale", data: {} });
            }
            await clock.advanceByAsync(10);
            for (const l of [...listeners.opened]) {
              l({ id: `t2-${msgSeq++}`, title: "2", body: "2", url: "/second-latest", data: {} });
            }
            await clock.advanceByAsync(120);
            sub.remove();
            assertInvariant(
              delivered.at(-1)?.includes("/second-latest"),
              "[BUG-TS-16b] Slower earlier opened() hook resolved last and overwrote newer notification tap",
              { delivered },
            );
            break;
          }
        }
      },

      checkInvariants(): void {
        for (const [id, c] of shownCounts) {
          assertInvariant(c <= 1, `Foreground message ${id} shown ${c} times`);
        }
        for (const [id, c] of bgDoneCounts) {
          assertEq(c, 1, `Background wake ${id} called backgroundDone ${c} times`);
        }
      },

      snapshot() {
        return {
          completedOps,
          token: state.token?.token ?? null,
          shownTotal: shownCounts.size,
          bgDoneTotal: bgDoneCounts.size,
          storage: storage.snapshot(),
        };
      },

      dispose() {
        console.error = origError;
        console.warn = origWarn;
        guard.restore();
      },
    };
  },
};

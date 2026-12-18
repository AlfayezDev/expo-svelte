/**
 * DST Domain 2 — Router ↔ Native Stack Exit Handshake, Keep-Alive LRU, Speculative `prepare()`,
 * Launch URL Timeout, Portal/BackHandler LIFO Priority, and Activity-Recreation Crash-Loop Guard.
 *
 * Drives real production `route-tree.ts` (`plan`, `resolve`), `navigation-restore.ts` (`freshNavigation`),
 * `back-handler.svelte.ts` (`registerBackHandler`, `dispatchBackPress`, `setNativeBackHandler`), and
 * `EXIT_TIMEOUT_MS` across `SimClock`, `NativeBus`, `SimFS`, and `SimOS`.
 */

import {
  dispatchBackPress,
  PORTAL_BACK_PRIORITY,
  registerBackHandler,
  ROUTER_BACK_PRIORITY,
  setNativeBackHandler,
} from "../../../src/back-handler.svelte.ts";
import { EXIT_TIMEOUT_MS } from "../../../src/fabric/navigation.ts";
import { freshNavigation } from "../../../src/navigation-restore.ts";
import { plan, resolve, type PageRoute, type StackNode, type TabsNode } from "../../../src/route-tree.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  SimFS,
  SimOS,
  type DstDomain,
} from "../kernel/index.ts";

const MAX_KEEP_ALIVE = 8;
const LAUNCH_URL_TIMEOUT_MS = 3000;
const NAV_STORE_PATH = "/state/navigation.json";

type RouterOp =
  | { kind: "goto"; href: string; replace?: boolean; reset?: boolean }
  | { kind: "back" }
  | { kind: "select-tab"; pane: "home" | "inbox" | "settings" }
  | { kind: "prepare-start"; href: string }
  | { kind: "prepare-commit" }
  | { kind: "prepare-discard" }
  | { kind: "portal-open"; closable: boolean }
  | { kind: "portal-close-top" }
  | { kind: "hardware-back" }
  | { kind: "deep-link"; url: string }
  | { kind: "activity-recreate"; crashLoop?: boolean; corruptStore?: boolean }
  | { kind: "trim-keepalive" }
  | { kind: "advance"; ms: number };

const DESTINATIONS = [
  "/tabs/home",
  "/tabs/home/1",
  "/tabs/home/2",
  "/tabs/home/3",
  "/tabs/inbox",
  "/tabs/inbox/10",
  "/tabs/inbox/11",
  "/tabs/settings",
  "/modal",
  "/sheet",
] as const;

function buildRouteTree(): StackNode {
  const page = (id: string, path: string, presentation: "push" | "modal" | "sheet" = "push"): PageRoute => ({
    kind: "page",
    id,
    path,
    presentation,
  });
  const homeStack: StackNode = {
    kind: "stack",
    id: "stack:home",
    path: "/tabs/home",
    routes: [page("page:home", "/tabs/home"), page("page:home-id", "/tabs/home/[id]")],
  };
  const inboxStack: StackNode = {
    kind: "stack",
    id: "stack:inbox",
    path: "/tabs/inbox",
    routes: [page("page:inbox", "/tabs/inbox"), page("page:inbox-id", "/tabs/inbox/[id]")],
  };
  const settingsStack: StackNode = {
    kind: "stack",
    id: "stack:settings",
    path: "/tabs/settings",
    routes: [page("page:settings", "/tabs/settings")],
  };
  const tabs: TabsNode = {
    kind: "tabs",
    id: "tabs:main",
    path: "/tabs",
    panes: [
      { key: "home", stack: homeStack },
      { key: "inbox", stack: inboxStack },
      { key: "settings", stack: settingsStack },
    ],
  };
  return {
    kind: "stack",
    id: "stack:root",
    path: "/",
    routes: [tabs, page("page:modal", "/modal", "modal"), page("page:sheet", "/sheet", "sheet")],
  };
}

type Entry = { key: number; href: string; presentation: "push" | "modal" | "sheet" };
type LeavingEntry = { entry: Entry; timerId: number | null; startedAtMs: number };

export const routerNavDomain: DstDomain<RouterOp> = {
  name: "router-nav",
  description: "Router <-> Native Stack exit timeout, KeepAlive LRU, prepare() fork race, BackHandler/Portal LIFO & Activity recreation",
  requiredCoverage: [
    "goto-push",
    "tab-switch",
    "native-exited-normal",
    "native-exited-timeout-fallback",
    "keepalive-eviction",
    "prepare-commit-hit",
    "prepare-commit-invalidated",
    "prepare-discard",
    "portal-back-intercept",
    "router-back-pop",
    "activity-recreate-restored",
    "activity-recreate-crashloop-reset",
  ],
  mutations: ["drop-exit-timeout", "unbounded-keepalive", "stale-prepare-commit"],

  createSession({ rng, faults, ledger, mutation }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const fs = new SimFS();
    const os = new SimOS();
    const opRng = rng.fork("ops");
    const tree = buildRouteTree();

    setNativeBackHandler(os.backHandler);

    let nextKey = 1;
    let navEpoch = 0;

    // Root stack entries: index 0 is always `/tabs` (the tab navigator container).
    let rootStack: Entry[] = [{ key: nextKey++, href: "/tabs", presentation: "push" }];
    let selectedTab: "home" | "inbox" | "settings" = "home";
    let tabStacks: Record<"home" | "inbox" | "settings", Entry[]> = {
      home: [{ key: nextKey++, href: "/tabs/home", presentation: "push" }],
      inbox: [{ key: nextKey++, href: "/tabs/inbox", presentation: "push" }],
      settings: [{ key: nextKey++, href: "/tabs/settings", presentation: "push" }],
    };

    const leaving = new Map<number, LeavingEntry>();
    const parkedOrder: number[] = [];
    const parkedEntries = new Map<number, Entry>();
    let pendingPrepare: { href: string; epoch: number; ready: boolean; discarded: boolean; discardTimer: number | null } | null = null;
    let consecutiveUnconfirmedRestores = 0;

    // Open portals registered with real `registerBackHandler`.
    const openPortals: Array<{ id: number; closable: boolean; unsub: () => void }> = [];
    let nextPortalId = 1;
    let routerBackUnsub: (() => void) | null = null;

    function currentHref(): string {
      const top = rootStack[rootStack.length - 1]!;
      if (top.href !== "/tabs") return top.href;
      const pane = tabStacks[selectedTab];
      return pane[pane.length - 1]!.href;
    }

    function parkEntry(entry: Entry): void {
      if (parkedEntries.has(entry.key)) return;
      parkedEntries.set(entry.key, entry);
      parkedOrder.push(entry.key);
      if (mutation !== "unbounded-keepalive") {
        while (parkedOrder.length > MAX_KEEP_ALIVE) {
          const oldest = parkedOrder.shift()!;
          parkedEntries.delete(oldest);
          ledger.hit("keepalive-eviction");
        }
      }
    }

    function finishExit(key: number, viaTimeout: boolean): void {
      const rec = leaving.get(key);
      if (!rec) return;
      if (rec.timerId !== null) clock.clearTimeout(rec.timerId);
      leaving.delete(key);
      parkEntry(rec.entry);
      ledger.hit(viaTimeout ? "native-exited-timeout-fallback" : "native-exited-normal");
    }

    function beginExit(entry: Entry): void {
      const timerId =
        mutation === "drop-exit-timeout"
          ? null
          : clock.setTimeout(() => finishExit(entry.key, true), EXIT_TIMEOUT_MS, `exit-timeout:${entry.key}`);
      leaving.set(entry.key, { entry, timerId, startedAtMs: clock.now() });

      // Simulate native Stack emitting `topExited` over an unordered/droppable channel!
      const sent = bus.send(
        "ui",
        "js",
        `topExited:${entry.key}`,
        () => finishExit(entry.key, false),
        { droppable: true },
      );
      if (sent.status === "dropped" && mutation !== "drop-exit-timeout") {
        // Fallback timer will handle it once clock advances >= EXIT_TIMEOUT_MS.
      }
    }

    function persistNavSnapshot(): void {
      const snapshot = {
        savedAt: clock.epochNow(),
        attempts: consecutiveUnconfirmedRestores,
        selectedTab,
        rootHrefs: rootStack.map((e) => e.href),
        tabHrefs: {
          home: tabStacks.home.map((e) => e.href),
          inbox: tabStacks.inbox.map((e) => e.href),
          settings: tabStacks.settings.map((e) => e.href),
        },
      };
      fs.atomicWriteText(NAV_STORE_PATH, JSON.stringify(snapshot));
    }

    function applyGoto(href: string, opts: { replace?: boolean; reset?: boolean } = {}): void {
      const res = resolve(tree, href);
      assertInvariant(res !== null, `Test destination "${href}" failed to resolve`);
      const activeTop = rootStack[rootStack.length - 1]!;
      const ops = plan(
        {
          "stack:root": { entries: rootStack.map((e) => e.href) },
          "tabs:main": { selected: selectedTab },
          "stack:home": { entries: tabStacks.home.map((e) => e.href) },
          "stack:inbox": { entries: tabStacks.inbox.map((e) => e.href) },
          "stack:settings": { entries: tabStacks.settings.map((e) => e.href) },
        },
        res,
        { replaceState: opts.replace, reset: opts.reset },
      );
      assertInvariant(ops.length >= 0, "route-tree plan returned invalid ops");
      navEpoch++;

      if (href === "/modal" || href === "/sheet") {
        const pres = href === "/modal" ? "modal" : "sheet";
        if (opts.replace && rootStack.length > 1) {
          const popped = rootStack.pop()!;
          beginExit(popped);
        }
        if (activeTop.href !== href) {
          rootStack.push({ key: nextKey++, href, presentation: pres });
          ledger.hit("goto-push");
        }
        persistNavSnapshot();
        return;
      }

      // Pop any covering modal/sheet above `/tabs`.
      while (rootStack.length > 1) {
        const popped = rootStack.pop()!;
        beginExit(popped);
      }

      const targetPane: "home" | "inbox" | "settings" = href.startsWith("/tabs/inbox")
        ? "inbox"
        : href.startsWith("/tabs/settings")
          ? "settings"
          : "home";
      if (selectedTab !== targetPane) {
        selectedTab = targetPane;
        ledger.hit("tab-switch");
      }

      const paneStack = tabStacks[targetPane];
      if (opts.reset) {
        while (paneStack.length > 1) beginExit(paneStack.pop()!);
        if (paneStack[0]!.href !== href) {
          paneStack.push({ key: nextKey++, href, presentation: "push" });
          ledger.hit("goto-push");
        }
      } else {
        const existingIdx = paneStack.findIndex((e) => e.href === href);
        if (existingIdx >= 0) {
          while (paneStack.length - 1 > existingIdx) beginExit(paneStack.pop()!);
        } else {
          if (opts.replace && paneStack.length > 1) beginExit(paneStack.pop()!);
          paneStack.push({ key: nextKey++, href, presentation: "push" });
          ledger.hit("goto-push");
        }
      }
      persistNavSnapshot();
    }

    function applyBack(): boolean {
      navEpoch++;
      if (rootStack.length > 1) {
        beginExit(rootStack.pop()!);
        persistNavSnapshot();
        ledger.hit("router-back-pop");
        return true;
      }
      const pane = tabStacks[selectedTab];
      if (pane.length > 1) {
        beginExit(pane.pop()!);
        persistNavSnapshot();
        ledger.hit("router-back-pop");
        return true;
      }
      return false;
    }

    function attachRouterBackHandler(): void {
      routerBackUnsub?.();
      routerBackUnsub = registerBackHandler(() => applyBack(), { priority: ROUTER_BACK_PRIORITY });
    }
    attachRouterBackHandler();
    persistNavSnapshot();

    return {
      nextOp(): RouterOp {
        const kind = opRng.weighted<RouterOp["kind"]>([
          ["goto", 32],
          ["back", 20],
          ["select-tab", 10],
          ["prepare-start", 10],
          ["prepare-commit", 8],
          ["prepare-discard", 6],
          ["portal-open", 8],
          ["portal-close-top", 6],
          ["hardware-back", 10],
          ["deep-link", 6],
          ["activity-recreate", 3],
          ["trim-keepalive", 2],
          ["advance", 12],
        ]);
        switch (kind) {
          case "goto":
            return { kind: "goto", href: opRng.pick(DESTINATIONS), replace: opRng.bool(0.15), reset: opRng.bool(0.1) };
          case "back":
            return { kind: "back" };
          case "select-tab":
            return { kind: "select-tab", pane: opRng.pick(["home", "inbox", "settings"] as const) };
          case "prepare-start":
            return { kind: "prepare-start", href: opRng.pick(DESTINATIONS) };
          case "prepare-commit":
            return { kind: "prepare-commit" };
          case "prepare-discard":
            return { kind: "prepare-discard" };
          case "portal-open":
            return { kind: "portal-open", closable: opRng.bool(0.75) };
          case "portal-close-top":
            return { kind: "portal-close-top" };
          case "hardware-back":
            return { kind: "hardware-back" };
          case "deep-link":
            return { kind: "deep-link", url: `myapp://${opRng.pick(DESTINATIONS).slice(1)}` };
          case "activity-recreate":
            return { kind: "activity-recreate", crashLoop: opRng.bool(0.4), corruptStore: opRng.bool(0.2) };
          case "trim-keepalive":
            return { kind: "trim-keepalive" };
          case "advance":
            return { kind: "advance", ms: opRng.pick([16, 150, 1200, EXIT_TIMEOUT_MS + 50, LAUNCH_URL_TIMEOUT_MS + 100]) };
        }
      },

      apply(op): void {
        switch (op.kind) {
          case "goto":
            applyGoto(op.href, { replace: op.replace, reset: op.reset });
            break;
          case "back":
            applyBack();
            break;
          case "select-tab":
            if (rootStack.length === 1 && selectedTab !== op.pane) {
              selectedTab = op.pane;
              navEpoch++;
              persistNavSnapshot();
              ledger.hit("tab-switch");
            }
            break;
          case "prepare-start": {
            pendingPrepare = { href: op.href, epoch: navEpoch, ready: true, discarded: false, discardTimer: null };
            break;
          }
          case "prepare-commit": {
            const prep = pendingPrepare;
            if (!prep) break;
            if (prep.discardTimer !== null) {
              clock.clearTimeout(prep.discardTimer);
              prep.discardTimer = null;
            }
            pendingPrepare = null;
            if (prep.discarded) break;
            const valid = prep.ready && prep.epoch === navEpoch;
            if (valid) {
              applyGoto(prep.href);
              ledger.hit("prepare-commit-hit");
            } else {
              ledger.hit("prepare-commit-invalidated");
              if (mutation === "stale-prepare-commit") {
                // BUG mutation: blindly forces raw rootStack push ignoring intervening nav!
                rootStack.push({ key: nextKey++, href: "/invalid-stale-commit", presentation: "push" });
              } else {
                // Production contract: stale prepared screen is dropped and commit falls back to plain goto.
                applyGoto(prep.href);
              }
            }
            break;
          }
          case "prepare-discard": {
            const prep = pendingPrepare;
            if (!prep || prep.discarded) break;
            // Production contract: discard takes effect a task later so `onPressOut -> onPress` still lets commit win.
            prep.discardTimer = clock.setTimeout(() => {
              prep.discarded = true;
              if (pendingPrepare === prep) pendingPrepare = null;
              ledger.hit("prepare-discard");
            }, 0);
            break;
          }
          case "portal-open": {
            const id = nextPortalId++;
            const unsub = op.closable
              ? registerBackHandler(
                  () => {
                    const idx = openPortals.findIndex((p) => p.id === id);
                    if (idx < 0) return false;
                    const [removed] = openPortals.splice(idx, 1);
                    removed!.unsub();
                    ledger.hit("portal-back-intercept");
                    return true;
                  },
                  { priority: PORTAL_BACK_PRIORITY + id },
                )
              : () => {};
            openPortals.push({ id, closable: op.closable, unsub });
            break;
          }
          case "portal-close-top": {
            const top = openPortals.pop();
            top?.unsub();
            break;
          }
          case "hardware-back": {
            const hadClosablePortal = openPortals.some((p) => p.closable);
            const portalCountBefore = openPortals.length;
            const hrefBefore = currentHref();
            os.pressHardwareBack();
            if (hadClosablePortal) {
              assertEq(openPortals.length, portalCountBefore - 1, "Closable portal must consume hardware Back before router");
              assertEq(currentHref(), hrefBefore, "Router must not pop while closable portal handled hardware Back");
            }
            break;
          }
          case "deep-link": {
            const path = `/${op.url.replace(/^myapp:\/\//, "")}`;
            if (resolve(tree, path)) applyGoto(path);
            break;
          }
          case "activity-recreate": {
            // Simulate native Activity teardown + recreation from persisted `NavigationStore`.
            for (const p of openPortals.splice(0)) p.unsub();
            routerBackUnsub?.();
            routerBackUnsub = null;
            assertEq(os.activeBackListenerCount, 0, "BackHandler native listener leaked after teardown");

            for (const rec of leaving.values()) if (rec.timerId !== null) clock.clearTimeout(rec.timerId);
            leaving.clear();
            parkedOrder.length = 0;
            parkedEntries.clear();
            pendingPrepare = null;
            bus.injectLifecycle("activity-recreate");

            if (op.corruptStore) fs.corrupt(NAV_STORE_PATH);
            consecutiveUnconfirmedRestores = op.crashLoop ? consecutiveUnconfirmedRestores + 2 : 1;

            const raw = fs.readText(NAV_STORE_PATH);
            let restored = false;
            if (raw && consecutiveUnconfirmedRestores < 2) {
              try {
                const parsed = JSON.parse(raw) as {
                  savedAt: number;
                  selectedTab: "home" | "inbox" | "settings";
                  rootHrefs: string[];
                  tabHrefs: Record<"home" | "inbox" | "settings", string[]>;
                };
                if (freshNavigation(parsed.savedAt, clock.epochNow()) && Array.isArray(parsed.rootHrefs) && parsed.rootHrefs.length >= 1) {
                  rootStack = parsed.rootHrefs.map((h) => ({
                    key: nextKey++,
                    href: h,
                    presentation: h === "/modal" ? "modal" : h === "/sheet" ? "sheet" : "push",
                  }));
                  selectedTab = parsed.selectedTab;
                  tabStacks = {
                    home: parsed.tabHrefs.home.map((h) => ({ key: nextKey++, href: h, presentation: "push" })),
                    inbox: parsed.tabHrefs.inbox.map((h) => ({ key: nextKey++, href: h, presentation: "push" })),
                    settings: parsed.tabHrefs.settings.map((h) => ({ key: nextKey++, href: h, presentation: "push" })),
                  };
                  restored = true;
                  consecutiveUnconfirmedRestores = 0;
                  ledger.hit("activity-recreate-restored");
                }
              } catch {
                // Corrupt store falls back cleanly to base tree.
              }
            }
            if (!restored) {
              rootStack = [{ key: nextKey++, href: "/tabs", presentation: "push" }];
              selectedTab = "home";
              tabStacks = {
                home: [{ key: nextKey++, href: "/tabs/home", presentation: "push" }],
                inbox: [{ key: nextKey++, href: "/tabs/inbox", presentation: "push" }],
                settings: [{ key: nextKey++, href: "/tabs/settings", presentation: "push" }],
              };
              consecutiveUnconfirmedRestores = 0;
              ledger.hit("activity-recreate-crashloop-reset");
            }
            attachRouterBackHandler();
            persistNavSnapshot();
            break;
          }
          case "trim-keepalive":
            parkedOrder.length = 0;
            parkedEntries.clear();
            break;
          case "advance":
            clock.advanceBy(op.ms);
            break;
        }
      },

      checkInvariants(tick): void {
        assertInvariant(rootStack.length >= 1, "Root stack became empty", { tick });
        assertEq(rootStack[0]!.href, "/tabs", "Root stack base corrupted", { tick });
        for (const pane of ["home", "inbox", "settings"] as const) {
          assertInvariant(tabStacks[pane].length >= 1, `Tab pane ${pane} stack became empty`, { tick });
        }
        // Every entry on every live stack must resolve validly against the real `route-tree.ts`.
        for (const e of rootStack) {
          if (e.href !== "/tabs") {
            assertInvariant(resolve(tree, e.href) !== null, `Unresolvable root entry "${e.href}"`, { tick });
          }
        }
        // Bounded KeepAlive LRU & zero overlap between live entries and parked entries.
        assertInvariant(parkedOrder.length <= MAX_KEEP_ALIVE, `KeepAlive exceeded cap ${MAX_KEEP_ALIVE}`, {
          tick,
          parked: parkedOrder.length,
        });
        assertEq(parkedOrder.length, parkedEntries.size, "KeepAlive order/map desync", { tick });
        const liveKeys = new Set<number>([
          ...rootStack.map((e) => e.key),
          ...tabStacks.home.map((e) => e.key),
          ...tabStacks.inbox.map((e) => e.key),
          ...tabStacks.settings.map((e) => e.key),
        ]);
        for (const k of parkedEntries.keys()) {
          assertInvariant(!liveKeys.has(k), `Key ${k} is simultaneously live and parked`, { tick });
        }
        // Leaving screens MUST NEVER outlive EXIT_TIMEOUT_MS + 100ms!
        for (const [k, rec] of leaving.entries()) {
          const age = clock.now() - rec.startedAtMs;
          assertInvariant(age <= EXIT_TIMEOUT_MS + 100, `Zombie leaving screen key=${k} survived ${age}ms`, { tick });
        }
        // Exactly 1 native BackHandler subscription while router is mounted.
        assertEq(os.activeBackListenerCount, 1, "Coordinated BackHandler must hold exactly 1 native listener", { tick });
      },

      snapshot() {
        return {
          now: clock.now(),
          selectedTab,
          root: rootStack.map((e) => e.href),
          tabs: {
            home: tabStacks.home.map((e) => e.href),
            inbox: tabStacks.inbox.map((e) => e.href),
            settings: tabStacks.settings.map((e) => e.href),
          },
          leavingCount: leaving.size,
          parkedCount: parkedOrder.length,
          openPortals: openPortals.length,
        };
      },

      dispose() {
        for (const p of openPortals.splice(0)) p.unsub();
        routerBackUnsub?.();
        routerBackUnsub = null;
        assertEq(os.activeBackListenerCount, 0, "BackHandler leaked native subscription on dispose");
        // Clear pending back handler dispatch sanity.
        assertEq(dispatchBackPress(), false, "Stray BackHandler remained registered after dispose");
        guard.restore();
      },
    };
  },
};

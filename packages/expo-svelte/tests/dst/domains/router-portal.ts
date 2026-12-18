/**
 * Layer 1 Domain 2 — Real Router (`src/router.svelte.ts`) + Route Tree + Portal (`src/portal.svelte.ts`) + BackHandler DST.
 *
 * ZERO hand-written router mirrors:
 * - Loads REAL `src/router.svelte.ts` (`createStore`, `prepare`, `prepareLink`, `discardLink`, `navigate`,
 *   `root.exited`, `root.dismissed`, `keepAlive` park/reclaim) fresh per seed via `tests/support/router.ts`.
 * - Loads REAL `src/portal.svelte.ts` (`upsertPortal`, `removePortal`, `getPortalEntries`) + REAL
 *   `src/back-handler.svelte.ts` (`dispatchBackPress`) in the same fresh module graph.
 */

import type { Plugin } from "esbuild";
import { transform } from "esbuild";
import { readFile } from "node:fs/promises";
import { compileModule } from "svelte/compiler";
import type { StackNode } from "../../../src/route-tree.ts";
import type { NavigateOptions, PreparedNavigation, RouterScreen } from "../../../src/router.svelte.ts";
import { src } from "../../support/bundle.ts";
import { loadRouter } from "../../support/router.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

const exportRouterInternals: Plugin = {
  name: "dst-router-internals",
  setup(builder) {
    builder.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      let source = await readFile(path, "utf8");
      if (path.endsWith("/router.svelte.ts")) source += "\nexport { createStore };";
      const { code } = await transform(source, { loader: "ts" });
      return { contents: compileModule(code, { filename: path, experimental: { async: true } }).js.code, loader: "js" };
    });
  },
};

type RealStack = {
  entries: readonly { key: number; url: URL }[];
  screens: readonly RouterScreen[];
  exited(key: number): void;
  dismissed(key: number): void;
  trimKeepAlive(): void;
};

type RealStore = {
  start(href: string): void;
  markShown(value: boolean): void;
  snapshot(): { entries: { href: string; presentation: string }[] };
  navigate(href: string, navigation: NavigateOptions): void;
  prepare(href: string, navigation?: NavigateOptions): PreparedNavigation;
  prepareLink(href: string): void;
  discardLink(href: string): void;
  root: RealStack;
  dispose(): void;
};

type RouterBundle = {
  createStore(tree: StackNode, keepAliveLimit?: number): RealStore;
  allocPortalId: typeof import("../../../src/portal.svelte.ts").allocPortalId;
  allocPortalOrder: typeof import("../../../src/portal.svelte.ts").allocPortalOrder;
  upsertPortal: typeof import("../../../src/portal.svelte.ts").upsertPortal;
  removePortal: typeof import("../../../src/portal.svelte.ts").removePortal;
  getPortalEntries: typeof import("../../../src/portal.svelte.ts").getPortalEntries;
  dispatchBackPress: typeof import("../../../src/back-handler.svelte.ts").dispatchBackPress;
};

function loadRealRouterBundle(): Promise<RouterBundle> {
  return loadRouter<RouterBundle>(
    `import 'svelte/internal/flags/async';
     export { createStore } from ${JSON.stringify(src("router.svelte.ts"))};
     export { allocPortalId, allocPortalOrder, upsertPortal, removePortal, getPortalEntries } from ${JSON.stringify(src("portal.svelte.ts"))};
     export { dispatchBackPress } from ${JSON.stringify(src("back-handler.svelte.ts"))};`,
    { plugins: [exportRouterInternals], cacheKey: "dst-real-router-portal-v1" },
  );
}

const ROUTES = ["/", "/a", "/b", "/c", "/d", "/e"] as const;

function makeRouteTree(): StackNode {
  return {
    kind: "stack",
    id: "root",
    path: "/",
    routes: ROUTES.map((path) => ({
      kind: "page",
      id: path,
      path,
      presentation: "push",
      load: async () => ({ component: (() => {}) as never, layouts: [] }),
    })),
  };
}

const hrefOfEntry = (entry: { url: URL }): string => `${entry.url.pathname}${entry.url.search}${entry.url.hash}`;

type RouterPortalOp =
  | { kind: "navigate"; href: string; replace?: boolean; reset?: boolean }
  | { kind: "pop-back"; emitExitedNow: boolean }
  | { kind: "flush-exited" }
  | { kind: "link-hover-cancel-then-goto"; href: string }
  | { kind: "keepalive-park-and-reclaim" }
  | { kind: "prepare-fork-and-discard"; href: string }
  | { kind: "pop-then-repush-before-exit"; href: string }
  | { kind: "portal-layer-back-check" }
  | { kind: "advance"; ms: number };

export const routerPortalDomain: DstDomain<RouterPortalOp> = {
  name: "router-portal",
  description: "REAL src/router.svelte.ts (createStore, prepareLink, keepAlive, fork, exited) + REAL src/portal.svelte.ts + back-handler",
  requiredCoverage: [
    "navigate-push",
    "navigate-back-exited",
    "exit-timeout-reap",
    "keepalive-parked",
    "prepare-commit",
    "portal-back-closed-top",
  ],
  knownBugs: [
    "BUG-TS-06:router-autoprepared-drops-goto",
    "BUG-TS-07:router-keepalive-reclaim-zorder",
    "BUG-TS-08:router-live-and-parked-duplicate",
    "BUG-TS-08b:router-fork-discard-leaks-parkorder",
    "BUG-TS-09:portal-back-order-vs-visual-zorder",
  ],

  async createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");

    const origWarn = console.warn;
    const origError = console.error;
    console.warn = () => undefined;
    console.error = () => undefined;

    const mod = await loadRealRouterBundle();
    const store = mod.createStore(makeRouteTree(), 4);
    store.start("/");
    store.markShown(true);

    return {
      nextOp(): RouterPortalOp {
        const kind = opRng.weighted<RouterPortalOp["kind"]>([
          ["navigate", 26],
          ["pop-back", 18],
          ["flush-exited", 12],
          ["link-hover-cancel-then-goto", hunt ? 12 : 4],
          ["keepalive-park-and-reclaim", hunt ? 12 : 4],
          ["prepare-fork-and-discard", 10],
          ["pop-then-repush-before-exit", hunt ? 10 : 4],
          ["portal-layer-back-check", hunt ? 12 : 8],
          ["advance", 12],
        ]);
        switch (kind) {
          case "navigate":
            return { kind: "navigate", href: opRng.pick(ROUTES), replace: opRng.bool(0.15), reset: opRng.bool(0.08) };
          case "pop-back":
            return { kind: "pop-back", emitExitedNow: opRng.bool(0.55) };
          case "flush-exited":
            return { kind: "flush-exited" };
          case "link-hover-cancel-then-goto":
            return { kind: "link-hover-cancel-then-goto", href: opRng.pick(["/a", "/b", "/c"] as const) };
          case "keepalive-park-and-reclaim":
            return { kind: "keepalive-park-and-reclaim" };
          case "prepare-fork-and-discard":
            return { kind: "prepare-fork-and-discard", href: opRng.pick(["/a", "/b", "/c", "/d"] as const) };
          case "pop-then-repush-before-exit":
            return { kind: "pop-then-repush-before-exit", href: opRng.pick(["/a", "/b", "/c"] as const) };
          case "portal-layer-back-check":
            return { kind: "portal-layer-back-check" };
          case "advance":
            return { kind: "advance", ms: opRng.pick([50, 500, 2600]) };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "navigate": {
            store.navigate(op.href, {
              ...(op.replace ? { replaceState: true } : {}),
              ...(op.reset ? { reset: true } : {}),
            });
            ledger.hit("navigate-push");
            break;
          }
          case "pop-back": {
            const entries = store.root.entries;
            if (entries.length <= 1) break;
            const prevHref = hrefOfEntry(entries[entries.length - 2]!);
            store.navigate(prevHref, {});
            if (op.emitExitedNow) {
              for (const s of [...store.root.screens]) {
                if (s.leaving) store.root.exited(s.entry.key);
              }
              ledger.hit("navigate-back-exited");
            }
            break;
          }
          case "flush-exited": {
            let any = false;
            for (const s of [...store.root.screens]) {
              if (s.leaving) {
                store.root.exited(s.entry.key);
                any = true;
              }
            }
            if (any) ledger.hit("navigate-back-exited");
            break;
          }
          case "link-hover-cancel-then-goto": {
            if (!hunt) {
              const handle = store.prepare(op.href);
              await clock.advanceByAsync(20);
              handle.commit();
              ledger.hit("prepare-commit");
              break;
            }
            // HUNT BUG-TS-06: prepareLink -> discardLink -> 1 tick -> navigate(sameHref) MUST NOT drop navigation!
            store.navigate("/", { reset: true });
            for (const s of [...store.root.screens]) if (s.leaving) store.root.exited(s.entry.key);
            store.prepareLink(op.href);
            store.discardLink(op.href);
            await clock.advanceByAsync(10);
            store.navigate(op.href, {});
            const top = store.snapshot().entries.at(-1)?.href;
            assertEq(
              top,
              op.href,
              `[BUG-TS-06] router.navigate(${JSON.stringify(op.href)}) silently dropped after prepareLink+discardLink`,
            );
            ledger.hit("prepare-commit");
            break;
          }
          case "keepalive-park-and-reclaim": {
            // Reset to "/", push /a -> /b -> /c, dismiss /c and /b (parking both!), then reclaim /c then /b!
            store.navigate("/", { reset: true });
            store.root.trimKeepAlive();
            for (const s of [...store.root.screens]) if (s.leaving) store.root.exited(s.entry.key);
            store.navigate("/a", {});
            store.navigate("/b", {});
            store.navigate("/c", {});
            store.root.dismissed(store.root.entries.at(-1)!.key); // parks /c
            store.root.dismissed(store.root.entries.at(-1)!.key); // parks /b -> screens: [/, /a, /b(parked), /c(parked)]
            assertInvariant(
              store.root.screens.some((s) => s.parked && hrefOfEntry(s.entry) === "/c"),
              "Expected /c to be parked in keepAlive",
            );
            ledger.hit("keepalive-parked");
            if (!hunt) break;
            // Reclaim /c first, then /b -> entries=[/, /a, /c, /b], while screens retains old order [/, /a, /b, /c]!
            store.navigate("/c", {});
            store.navigate("/b", {});
            const activeScreenHrefs = store.root.screens.filter((s) => !s.leaving && !s.parked).map((s) => hrefOfEntry(s.entry));
            const entryHrefs = store.root.entries.map(hrefOfEntry);
            assertEq(
              JSON.stringify(activeScreenHrefs),
              JSON.stringify(entryHrefs),
              "[BUG-TS-07] Reclaiming parked keepAlive screens corrupted native Stack screen z-order vs entries",
            );
            break;
          }
          case "prepare-fork-and-discard": {
            if (!hunt) break;
            const handle = store.prepare(op.href);
            await clock.advanceByAsync(10);
            handle.discard();
            await clock.advanceByAsync(10);
            break;
          }
          case "pop-then-repush-before-exit": {
            if (!hunt) break;
            // HUNT BUG-TS-08: pop /b (leaving + parkPending), re-push /b BEFORE exited(key) arrives, then exited(key) fires!
            store.navigate("/", { reset: true });
            store.root.trimKeepAlive();
            for (const s of [...store.root.screens]) if (s.leaving) store.root.exited(s.entry.key);
            store.navigate(op.href, {});
            const firstKey = store.root.entries.at(-1)!.key;
            // Pop back to "/" with reportsExit=true -> firstKey becomes leaving + parkPending (via dismissed? Wait: back navigation sets park=true!).
            store.navigate("/", {});
            // Check if leaving screen exists and re-push same href before exit completes!
            const leavingFirst = store.root.screens.find((s) => s.leaving && s.entry.key === firstKey);
            store.navigate(op.href, {});
            if (leavingFirst) store.root.exited(firstKey);
            const liveHrefs = new Set(store.root.screens.filter((s) => !s.leaving && !s.parked).map((s) => hrefOfEntry(s.entry)));
            const parkedHrefs = store.root.screens.filter((s) => s.parked).map((s) => hrefOfEntry(s.entry));
            for (const ph of parkedHrefs) {
              assertInvariant(
                !liveHrefs.has(ph),
                `[BUG-TS-08] Route "${ph}" exists BOTH live and parked simultaneously after pop+repush before exited()`,
              );
            }
            break;
          }
          case "portal-layer-back-check": {
            const closed: string[] = [];
            const id1 = mod.allocPortalId();
            const order1 = mod.allocPortalOrder();
            const id2 = mod.allocPortalId();
            const order2 = mod.allocPortalOrder();
            const dummyChildren = (() => {}) as unknown as import("svelte").Snippet;

            mod.upsertPortal({ id: id1, order: order1, layer: 10, modal: true, onRequestClose: () => closed.push("p1"), children: dummyChildren });
            mod.upsertPortal({ id: id2, order: order2, layer: 10, modal: true, onRequestClose: () => closed.push("p2"), children: dummyChildren });

            if (hunt) {
              // HUNT BUG-TS-09: toggle p1's onRequestClose off then back on -> visual z-order STILL has p2 ABOVE p1 (order2 > order1)!
              mod.upsertPortal({ id: id1, order: order1, layer: 10, modal: true, onRequestClose: undefined, children: dummyChildren });
              mod.upsertPortal({ id: id1, order: order1, layer: 10, modal: true, onRequestClose: () => closed.push("p1"), children: dummyChildren });
            }

            const entries = mod.getPortalEntries();
            const topVisual = entries[entries.length - 1]!;
            const handled = mod.dispatchBackPress();
            assertEq(handled, true, "Hardware Back must be handled by open closable portal");
            const expectedTop = topVisual.id === id2 ? "p2" : "p1";
            assertEq(
              closed[0],
              expectedTop,
              `[BUG-TS-09] Hardware Back closed portal ${closed[0]} instead of visually topmost portal ${expectedTop} (layer=${topVisual.layer}, order=${topVisual.order})`,
            );
            mod.removePortal(id1);
            mod.removePortal(id2);
            ledger.hit("portal-back-closed-top");
            break;
          }
          case "advance": {
            const hadLeaving = store.root.screens.some((s) => s.leaving);
            await clock.advanceByAsync(op.ms);
            if (hadLeaving && !store.root.screens.some((s) => s.leaving)) {
              ledger.hit("exit-timeout-reap");
            }
            break;
          }
        }
      },

      checkInvariants(tick): void {
        assertInvariant(store.root.entries.length >= 1, "Router root stack became empty", { tick });
        const parkedCount = store.root.screens.filter((s) => s.parked).length;
        assertInvariant(parkedCount <= 4, `Parked keepAlive screens (${parkedCount}) exceeded cap 4`, { tick });
        if (hunt) {
          const activeHrefs = store.root.screens.filter((s) => !s.leaving && !s.parked).map((s) => hrefOfEntry(s.entry));
          const entryHrefs = store.root.entries.map(hrefOfEntry);
          assertEq(
            JSON.stringify(activeHrefs),
            JSON.stringify(entryHrefs),
            "[BUG-TS-07] Active router screens diverged in order from stack entries",
            { tick },
          );
        }
      },

      snapshot() {
        return {
          entries: store.root.entries.map(hrefOfEntry),
          screens: store.root.screens.map((s) => ({ href: hrefOfEntry(s.entry), leaving: s.leaving, parked: Boolean(s.parked) })),
          portals: mod.getPortalEntries().length,
        };
      },

      dispose() {
        store.dispose();
        console.warn = origWarn;
        console.error = origError;
        guard.restore();
      },
    };
  },
};

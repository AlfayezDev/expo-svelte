import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appStubs, baseStubs, bundle, evaluate, src } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createHost } from "../support/host.ts";

let globals: GlobalSnapshot;
beforeAll(() => {
  globals = snapshotGlobals();
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});
afterAll(() => { globals.restore(); });

describe("lazy IndexedDB, sync MMKV hydration, and StartupChrome encoding", () => {
  test("loadIndexedDB skips createMMKV and getAllKeys until indexedDB.open() runs", async () => {
    let createCalls = 0;
    let getAllKeysCalls = 0;
    const storeMap = new Map<string, Map<string, ArrayBuffer>>();
    const built = await bundle({
      entry: `export { loadIndexedDB } from ${JSON.stringify(src("indexed-db.ts"))};`,
      stubs: {
        ...baseStubs("android"),
        "react-native-mmkv": `
          export const createMMKV = ({ id }) => {
            globalThis.__mmkvTrace.createCalls++;
            let m = globalThis.__mmkvTrace.stores.get(id);
            if (!m) { m = new Map(); globalThis.__mmkvTrace.stores.set(id, m); }
            return {
              getBuffer: (k) => m.get(k),
              set: (k, v) => m.set(k, v),
              remove: (k) => m.delete(k),
              clearAll: () => m.clear(),
              getAllKeys: () => { globalThis.__mmkvTrace.getAllKeysCalls++; return [...m.keys()]; },
            };
          };
        `,
      },
      cacheKey: "phase3-lazy-idb",
    });
    const prev = (globalThis as Record<string, unknown>).__mmkvTrace;
    (globalThis as Record<string, unknown>).__mmkvTrace = {
      get createCalls() { return createCalls; },
      set createCalls(v: number) { createCalls = v; },
      get getAllKeysCalls() { return getAllKeysCalls; },
      set getAllKeysCalls(v: number) { getAllKeysCalls = v; },
      stores: storeMap,
    };
    try {
      const { loadIndexedDB } = await evaluate<{ loadIndexedDB: () => IDBFactory }>(built.code);
      const idb = loadIndexedDB();
      expect(createCalls).toBe(0);
      expect(getAllKeysCalls).toBe(0);

      // Opening a DB lazily instantiates MMKV inside the async task.
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = idb.open("lazy-test", 1);
        req.onupgradeneeded = () => { req.result.createObjectStore("kv"); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      expect(createCalls).toBeGreaterThanOrEqual(1);
      expect(db.objectStoreNames.contains("kv")).toBe(true);
      db.close();
    } finally {
      (globalThis as Record<string, unknown>).__mmkvTrace = prev;
    }
  });

  test("hydrateSync / saveSnapshot / clearSnapshot round-trip and fail closed on corrupt or invalid payloads", async () => {
    const built = await bundle({
      entry: `export { hydrateSync, saveSnapshot, clearSnapshot } from ${JSON.stringify(src("mmkv.ts"))};`,
      stubs: {
        ...baseStubs("android"),
        "react-native-mmkv": `export const createMMKV = () => ({ getString: () => undefined, set: () => {}, remove: () => {} });`,
      },
      cacheKey: "phase3-mmkv-hydrate",
    });
    const { hydrateSync, saveSnapshot, clearSnapshot } = await evaluate<{
      hydrateSync: <T>(k: string, fb: T, opts?: { store?: unknown; validate?: (v: unknown) => v is T }) => T;
      saveSnapshot: <T>(k: string, v: T, store?: unknown) => boolean;
      clearSnapshot: (k: string, store?: unknown) => void;
    }>(built.code);

    const backing = new Map<string, string>();
    const fakeStore = {
      getString: (k: string) => backing.get(k),
      set: (k: string, v: string) => { backing.set(k, v); },
      remove: (k: string) => { backing.delete(k); },
    };

    expect(hydrateSync("inbox", { unread: 0 }, { store: fakeStore })).toEqual({ unread: 0 });
    expect(saveSnapshot("inbox", { unread: 7, items: ["a", "b"] }, fakeStore)).toBe(true);
    expect(hydrateSync("inbox", { unread: 0, items: [] as string[] }, { store: fakeStore })).toEqual({ unread: 7, items: ["a", "b"] });

    // Custom validator fails closed to fallback on schema mismatch
    const isNumber = (v: unknown): v is number => typeof v === "number";
    expect(hydrateSync("inbox", -1, { store: fakeStore, validate: isNumber })).toBe(-1);

    // Corrupt JSON fails closed to fallback
    backing.set("__svelte_snap__:inbox", "{corrupt json");
    expect(hydrateSync("inbox", { unread: 0 }, { store: fakeStore })).toEqual({ unread: 0 });

    // clearSnapshot removes entry
    saveSnapshot("inbox", { unread: 3 }, fakeStore);
    clearSnapshot("inbox", fakeStore);
    expect(hydrateSync("inbox", { unread: 0 }, { store: fakeStore })).toEqual({ unread: 0 });
  });

  test("encodeStartupChrome serializes bounded manifest and rejects invisible specs", async () => {
    const built = await bundle({
      entry: `export { encodeStartupChrome } from ${JSON.stringify(src("runtime/host.ts"))};`,
      stubs: baseStubs("android"),
      cacheKey: "phase3-startup-chrome",
    });
    const { encodeStartupChrome } = await evaluate<{
      encodeStartupChrome: (m: Record<string, unknown> | null) => string | null;
    }>(built.code);

    expect(encodeStartupChrome(null)).toBeNull();
    expect(encodeStartupChrome({})).toBeNull();
    const wire = encodeStartupChrome({
      bgColor: "#0e1116",
      headerBg: "#141920",
      headerTextColor: "#ffffff",
      headerBorderColor: "#26303d",
      headerHeightDp: 56,
      headerTitle: "Inbox\nTitle",
      tabBg: "#141920",
      tabBorderColor: "#26303d",
      tabActiveColor: "#2563eb",
      tabInactiveColor: "#64748b",
      tabCount: 4,
      activeTab: 99,
      tabHeightDp: 64,
      isRtl: true,
      placeholders: [
        { anchor: "top", xDp: 16, yDp: 12, widthDp: 320, heightDp: 64, radiusDp: 12, color: "#1a222d" },
        { anchor: "bottom", xDp: 16, yDp: 16, widthDp: 320, heightDp: 44, radiusDp: 22, color: "#1a222d" },
      ],
    });
    expect(wire).not.toBeNull();
    expect(wire).toContain("v=1");
    expect(wire).toContain("ht=InboxTitle");
    expect(wire).toContain("hb=");
    expect(wire).toContain("tb=");
    expect(wire).toContain("tac=");
    expect(wire).toContain("tic=");
    expect(wire).toContain("tc=4");
    expect(wire).toContain("ta=3"); // clamped to tabCount - 1
    expect(wire).toContain("rtl=1");
    expect(wire).toContain("pr=0,16,12,320,64,12,");
    expect(wire).toContain("pr=1,16,16,320,44,22,");

    // Non-finite numeric inputs must never serialize literal `NaN` / `Infinity` into the native wire format.
    const sanitized = encodeStartupChrome({
      bgColor: "#0e1116",
      headerHeightDp: Number.NaN,
      tabCount: Number.POSITIVE_INFINITY,
      activeTab: Number.NaN,
      placeholders: [
        { xDp: Number.NaN, yDp: 10, widthDp: Number.NaN, heightDp: 40, color: "#ffffff" },
        { xDp: Number.NaN, yDp: 10, widthDp: 100, heightDp: 40, radiusDp: Number.NaN, color: "#ffffff" },
      ],
    });
    expect(sanitized).not.toBeNull();
    expect(sanitized).not.toContain("NaN");
    expect(sanitized).not.toContain("Infinity");
    expect(sanitized).toContain("hh=0");
    expect(sanitized).toContain("pr=0,0,10,100,40,0,");
  });
});

describe("bounded LRU keep-alive pool and touch-down router.prepare()", () => {
  test("keepAlive preserves component state & entry.key across pop/re-push, evicts LRU beyond cap, and clears on trimKeepAlive/reset", async () => {
    const detailMounts: string[] = [];
    const detailUnmounts: string[] = [];
    let detailLoadCount = 0;

    const HomePage = `
      <script lang="ts">
        import { useRouter } from ${JSON.stringify(src("router.svelte.ts"))};
        const router = useRouter();
        export { router };
      </script>
      <native-view>
        <native-pressable testID="go1" href="/detail/1" nativeProps={{ onPress: () => router.goto("/detail/1") }} />
      </native-view>
    `;

    const DetailPage = `
      <script lang="ts">
        import { onMount } from "svelte";
        let { params }: { params: { id: string } } = $props();
        let count = $state(0);
        onMount(() => {
          globalThis.__p3Trace.mounts.push(params.id);
          globalThis.__p3Trace.bumps.set(params.id, () => ++count);
          return () => { globalThis.__p3Trace.unmounts.push(params.id); };
        });
      </script>
      <native-text>{params.id}:{count}</native-text>
    `;

    const AppShell = `
      <script lang="ts">
        import Router from ${JSON.stringify(src("Router.svelte"))};
        import { createRouter, type StackNode } from ${JSON.stringify(src("router.svelte.ts"))};
        let { tree }: { tree: StackNode } = $props();
        const router = createRouter(tree, "/", { keepAlive: 2 });
        export { router };
      </script>
      <Router {router} />
    `;

    const built = await bundle({
      entry: `
        import App from "./App.svelte";
        import Home from "./Home.svelte";
        import Detail from "./Detail.svelte";
        import { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
        export { App, Home, Detail, startSurface, stopSurface };
      `,
      stubs: {
        ...baseStubs("android"),
        ...appStubs,
        "react-native/Libraries/Linking/Linking": `export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(null), openURL: () => Promise.resolve() };`,
        "expo-modules-core": `
          export const EventEmitter = class { addListener() { return { remove() {} }; } };
          export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? { ...globalThis.__svelteDirectTestEngine, ...globalThis.__p3Engine } : null;
        `,
      },
      viewConfigs: "pass-through",
      plugins: [{
        name: "phase3-virtual",
        setup(build) {
          const files: Record<string, string> = {
            "./App.svelte": AppShell,
            "./Home.svelte": HomePage,
            "./Detail.svelte": DetailPage,
          };
          build.onResolve({ filter: /^\.\/(App|Home|Detail)\.svelte$/ }, (args) => ({ path: `/virtual/${args.path.slice(2)}`, namespace: "phase3-v" }));
          build.onLoad({ filter: /.*/, namespace: "phase3-v" }, async (args) => {
            const key = `./${args.path.slice("/virtual/".length)}`;
            const { compile } = await import("svelte/compiler");
            const { componentOptions } = await import("../../src/compile-options.ts");
            const compiled = compile(files[key]!, { ...componentOptions(args.path), filename: args.path });
            return { contents: compiled.js.code, loader: "js", resolveDir: src("") };
          });
        },
      }],
      cacheKey: "phase3-keep-alive-auto-prep",
    });

    let boostCount = 0;
    const host = createHost();
    const bumps = new Map<string, () => number>();
    const installed = host.install({
      __p3Trace: { mounts: detailMounts, unmounts: detailUnmounts, bumps },
      __p3Engine: {
        install: () => true,
        boostMount: () => { boostCount++; return true; },
        saveStartupChrome: () => true,
        flushVisualBatch: () => true,
        setInteractiveState: () => true,
      },
    });
    try {
      const mod = await evaluate<{
        App: unknown;
        Home: unknown;
        Detail: unknown;
        startSurface: (rootTag: number, App: unknown, props: Record<string, unknown>) => { router: import("../../src/router.svelte.ts").Router };
        stopSurface: (rootTag: number) => void;
      }>(built.code);

      const tree = {
        kind: "stack" as const,
        id: "root",
        path: "/",
        routes: [
          { kind: "page" as const, id: "home", path: "/", presentation: "push" as const, load: async () => ({ component: mod.Home as never, layouts: [] }) },
          {
            kind: "page" as const,
            id: "detail",
            path: "/detail/[id]",
            presentation: "push" as const,
            load: async () => { detailLoadCount++; return { component: mod.Detail as never, layouts: [] }; },
          },
        ],
      };

      const { router } = mod.startSurface(21, mod.App, { tree });
      await new Promise((r) => setTimeout(r, 10));

      const pressable = host.nodes(21).find((n) => n.props.testID === "go1");
      expect(pressable).toBeDefined();
      expect(detailLoadCount).toBe(0);
      host.emit(pressable!.target, "topTouchStart", { identifier: 1, pageX: 10, pageY: 10, locationX: 10, locationY: 10, timestamp: 100 });
      await new Promise((r) => setTimeout(r, 10));
      expect(detailLoadCount).toBe(1);
      host.emit(pressable!.target, "topTouchCancel", { identifier: 1, pageX: 10, pageY: 10, locationX: 10, locationY: 10, timestamp: 110 });

      router.goto("/detail/1");
      expect(boostCount).toBeGreaterThanOrEqual(1);
      await new Promise((r) => setTimeout(r, 10));
      const key1 = router.current.key;
      expect(detailMounts).toEqual(["1"]);
      expect(bumps.get("1")!()).toBe(1);

      router.back();
      router.exited(key1);
      await new Promise((r) => setTimeout(r, 5));
      expect(detailUnmounts).toEqual([]);
      expect(router.screens.some((s) => s.entry.key === key1 && s.parked === true)).toBe(true);

      router.goto("/detail/1");
      await new Promise((r) => setTimeout(r, 5));
      expect(router.current.key).toBe(key1);
      expect(detailMounts).toEqual(["1"]);
      expect(bumps.get("1")!()).toBe(2);

      // Cap is 2, so pushing and popping 2 and 3 evicts the LRU entry ("1").
      router.back(); router.exited(key1);
      router.goto("/detail/2"); await new Promise((r) => setTimeout(r, 5));
      const key2 = router.current.key;
      router.back(); router.exited(key2);
      router.goto("/detail/3"); await new Promise((r) => setTimeout(r, 5));
      const key3 = router.current.key;
      router.back(); router.exited(key3);
      await new Promise((r) => setTimeout(r, 5));

      expect(detailUnmounts).toEqual(["1"]);
      expect(router.screens.filter((s) => s.parked).map((s) => s.entry.url.pathname).toSorted()).toEqual(["/detail/2", "/detail/3"]);

      router.trimKeepAlive();
      await new Promise((r) => setTimeout(r, 5));
      expect(detailUnmounts.toSorted()).toEqual(["1", "2", "3"]);
      expect(router.screens.some((s) => s.parked)).toBe(false);

      mod.stopSurface(21);
    } finally {
      installed.restore();
    }
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { build, type Plugin } from "esbuild";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, compileModule } from "svelte/compiler";
import { render } from "svelte/server";
import { upgradeToWebVariant } from "../../src/vite.ts";

const pkgRoot = resolve(import.meta.dirname, "../..");
const src = (p: string) => join(pkgRoot, "src", p);
const tempDirs: string[] = [];
let tempSeq = 0;

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function importEsm<T>(code: string): Promise<T> {
  const dir = mkdtempSync(join(pkgRoot, ".tmp-web-test-"));
  tempDirs.push(dir);
  const file = join(dir, `mod-${++tempSeq}.mjs`);
  writeFileSync(file, code, "utf8");
  return (await import(pathToFileURL(file).href)) as T;
}

/** Bundles a web/SSR entry through the exact `.web.*` upgrade logic of `expo-svelte/vite` and forbids `react-native`. */
async function bundleForWeb(entryCode: string, mode: "client" | "server" = "client"): Promise<{ code: string; imports: string[] }> {
  const dirCache = new Map<string, Set<string> | null>();
  const resolvedPaths: string[] = [];
  const webPlugin: Plugin = {
    name: "test-expo-svelte-web",
    setup(builder) {
      builder.onResolve({ filter: /^expo-svelte(?:\/.*)?$/ }, (args) => {
        const sub = args.path === "expo-svelte" ? "index.ts"
          : args.path === "expo-svelte/universal" ? "universal.ts"
          : args.path === "expo-svelte/core" ? "core.ts"
          : args.path === "expo-svelte/router" ? "router.svelte.ts"
          : undefined;
        if (!sub) return undefined;
        const base = src(sub);
        const target = upgradeToWebVariant(base, args.importer, dirCache) ?? base;
        resolvedPaths.push(target);
        return { path: target };
      });
      builder.onResolve({ filter: /^\.\.?\// }, (args) => {
        if (!args.resolveDir) return undefined;
        const base = resolve(args.resolveDir, args.path);
        const target = upgradeToWebVariant(base, args.importer, dirCache) ?? base;
        resolvedPaths.push(target);
        return { path: target };
      });
      builder.onResolve({ filter: /^react-native(?:\/|$)|^expo-modules-core$/ }, (args) => {
        throw new Error(`FORBIDDEN native import leaked into web bundle: ${args.path} (from ${args.importer})`);
      });
      builder.onLoad({ filter: /\.svelte$/ }, (args) => {
        const raw = readFileSync(args.path, "utf8");
        const out = compile(raw, { filename: args.path, generate: mode, dev: false, runes: true });
        return { contents: out.js.code, loader: "js", resolveDir: dirname(args.path) };
      });
      builder.onLoad({ filter: /\.svelte\.ts$/ }, async (args) => {
        const raw = readFileSync(args.path, "utf8");
        const tsStripped = await import("esbuild").then((e) => e.transform(raw, { loader: "ts", target: "es2022", sourcefile: args.path }));
        const out = compileModule(tsStripped.code, { filename: args.path, generate: mode, dev: false });
        return { contents: out.js.code, loader: "js", resolveDir: dirname(args.path) };
      });
    },
  };

  const result = await build({
    stdin: { contents: entryCode, resolveDir: pkgRoot, loader: "ts" },
    bundle: true,
    write: false,
    format: "esm",
    platform: mode === "server" ? "node" : "browser",
    conditions: mode === "server" ? ["node", "import", "default"] : ["browser", "import", "default"],
    external: ["svelte", "svelte/*"],
    plugins: [webPlugin],
  });
  return { code: result.outputFiles[0]!.text, imports: resolvedPaths };
}

describe("#164 universal .web.* shims, Vite resolution, and SSR safety", () => {
  test("upgradeToWebVariant upgrades native entries & modules to .web.* siblings without self-loops", () => {
    expect(upgradeToWebVariant(src("index.ts"), "/app/src/App.svelte")).toBe(src("index.web.ts"));
    expect(upgradeToWebVariant(src("universal.ts"), "/app/src/App.svelte")).toBe(src("universal.web.ts"));
    expect(upgradeToWebVariant(src("core.ts"), "/app/src/App.svelte")).toBe(src("core.web.ts"));
    expect(upgradeToWebVariant(src("window-size.ts"), "/app/src/App.svelte")).toBe(src("window-size.web.ts"));
    expect(upgradeToWebVariant(src("insets.svelte.ts"), "/app/src/App.svelte")).toBe(src("insets.web.svelte.ts"));
    expect(upgradeToWebVariant(src("color-scheme.ts"), "/app/src/App.svelte")).toBe(src("color-scheme.web.ts"));
    expect(upgradeToWebVariant(src("direction.ts"), "/app/src/App.svelte")).toBe(src("direction.web.ts"));
    expect(upgradeToWebVariant(src("lang.ts"), "/app/src/App.svelte")).toBe(src("lang.web.ts"));
    expect(upgradeToWebVariant(src("css/tokens.ts"), "/app/src/App.svelte")).toBe(src("css/tokens.web.ts"));
    expect(upgradeToWebVariant(src("router.svelte.ts"), "/app/src/App.svelte")).toBe(src("router.web.svelte.ts"));
    expect(upgradeToWebVariant(src("components/List.svelte"), "/app/src/App.svelte")).toBe(src("components/List.web.svelte"));
    // Preserves query strings (`?svelte&type=...`)
    expect(upgradeToWebVariant(`${src("components/List.svelte")}?raw`, "/app/src/App.svelte")).toBe(`${src("components/List.web.svelte")}?raw`);
    // Self-loop guard: a `.web.*` file importing its own base file never loops back to itself.
    expect(upgradeToWebVariant(src("window-size.ts"), src("window-size.web.ts"))).toBeUndefined();
    expect(upgradeToWebVariant(src("window-size.web.ts"), "/app/src/App.svelte")).toBeUndefined();
  });

  test("bundles both 'expo-svelte' and 'expo-svelte/universal' for web client & SSR with zero React Native imports", async () => {
    const entry = `
      import { insets, windowSize, colorScheme, setColorScheme, direction, getDirection, setDirection, lang, getLang, setLang, cssVar, getCssVar, tokens, useRouter, List } from "expo-svelte/universal";
      import { cssVarShared, prefersReducedMotion } from "expo-svelte";
      export { insets, windowSize, colorScheme, setColorScheme, direction, getDirection, setDirection, lang, getLang, setLang, cssVar, getCssVar, tokens, cssVarShared, prefersReducedMotion, useRouter, List };
    `;
    const clientOut = await bundleForWeb(entry, "client");
    const serverOut = await bundleForWeb(entry, "server");

    for (const out of [clientOut, serverOut]) {
      expect(out.code).not.toContain("react-native");
      expect(out.code).not.toContain("expo-modules-core");
      expect(out.imports.some((p) => p.includes("/fabric/"))).toBe(false);
    }
  });

  test("SSR safety: all reactive web primitives and <List> run cleanly with no window or document", async () => {
    const entry = `
      export { insets, windowSize, colorScheme, setColorScheme, direction, getDirection, setDirection, lang, getLang, setLang, cssVar, getCssVar, tokens, useRouter, List } from "expo-svelte/universal";
    `;
    const { code } = await bundleForWeb(entry, "server");
    const mod = await importEsm<{
      insets: { top: number; right: number; bottom: number; left: number; keyboardHeight: number; keyboardVisible: boolean; keyboardState: string };
      windowSize: { width: number; height: number; scale: number; fontScale: number; screen: { width: number; height: number } };
      colorScheme: { current: "light" | "dark" };
      setColorScheme: (next: "light" | "dark" | null) => void;
      direction: { current: "ltr" | "rtl" };
      getDirection: () => "ltr" | "rtl";
      setDirection: (next: "ltr" | "rtl") => void;
      lang: { current: string };
      getLang: () => string;
      setLang: (next: string) => void;
      cssVar: (name: string, fallback?: string | number) => string | number | undefined;
      getCssVar: (name: string, fallback?: string | number) => string | number | undefined;
      tokens: { current: Record<string, string | number> };
      useRouter: () => { current: { url: URL }; back: () => boolean; goto: (href: string) => void };
      List: Parameters<typeof render>[0];
    }>(code);

    expect(typeof window).toBe("undefined");
    expect(typeof document).toBe("undefined");

    expect(mod.insets.top).toBe(0);
    expect(mod.insets.bottom).toBe(0);
    expect(mod.insets.keyboardVisible).toBe(false);
    expect(mod.insets.keyboardState).toBe("closed");

    expect(mod.windowSize.width).toBe(0);
    expect(mod.windowSize.height).toBe(0);
    expect(mod.windowSize.scale).toBe(1);
    expect(mod.windowSize.fontScale).toBe(1);
    expect(mod.windowSize.screen).toEqual({ width: 0, height: 0 });

    expect(mod.colorScheme.current).toBe("light");
    mod.setColorScheme("dark");
    expect(mod.colorScheme.current).toBe("dark");
    mod.setColorScheme(null);
    expect(mod.colorScheme.current).toBe("light");

    expect(mod.getDirection()).toBe("ltr");
    expect(mod.direction.current).toBe("ltr");
    mod.setDirection("rtl");
    expect(mod.direction.current).toBe("rtl");
    mod.setDirection("ltr");

    expect(mod.getLang()).toBe("en");
    mod.setLang("ar-SA");
    expect(mod.lang.current).toBe("ar-SA");

    expect(mod.cssVar("--primary", "#2563eb")).toBe("#2563eb");
    expect(mod.getCssVar("--missing")).toBeUndefined();
    expect(mod.tokens.current).toEqual({});

    const router = mod.useRouter();
    expect(router.current.url.pathname).toBe("/");
    expect(router.back()).toBe(false);
    expect(() => router.goto("/settings")).not.toThrow();

    // Render `<List>` via Svelte 5 SSR `render()` using a compiled server wrapper component.
    const wrapperSrc = `<script lang="ts">
      import List from ${JSON.stringify(src("components/List.web.svelte"))};
      let { items }: { items: Array<{ id: string; label: string }> } = $props();
    </script>
    <List {items} keyOf={(it) => it.id} class="my-list">
      {#snippet header()}<header>Top</header>{/snippet}
      {#snippet row(item, index)}<p data-idx={index}>{item.label}</p>{/snippet}
      {#snippet empty()}<p>Empty</p>{/snippet}
      {#snippet footer()}<footer>End</footer>{/snippet}
    </List>`;
    const compiledWrapper = compile(wrapperSrc, { filename: "Wrapper.svelte", generate: "server", dev: false, runes: true }).js.code;
    const compiledList = compile(readFileSync(src("components/List.web.svelte"), "utf8"), { filename: "List.web.svelte", generate: "server", dev: false, runes: true }).js.code;
    const builtWrapper = await build({
      stdin: { contents: compiledWrapper, resolveDir: pkgRoot, loader: "js" },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      external: ["svelte", "svelte/*"],
      plugins: [{
        name: "list-ssr",
        setup(builder) {
          builder.onResolve({ filter: /List\.web\.svelte$/ }, () => ({ path: "list-web", namespace: "virt" }));
          builder.onLoad({ filter: /.*/, namespace: "virt" }, () => ({ contents: compiledList, loader: "js", resolveDir: pkgRoot }));
        },
      }],
    });
    const WrapperMod = await importEsm<{ default: Parameters<typeof render>[0] }>(builtWrapper.outputFiles[0]!.text);
    const filled = render(WrapperMod.default, { props: { items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] } });
    expect(filled.body).toContain("my-list");
    expect(filled.body).toContain("<header>Top</header>");
    expect(filled.body).toContain("Alpha");
    expect(filled.body).toContain("Beta");
    expect(filled.body).toContain("<footer>End</footer>");

    const emptyHtml = render(WrapperMod.default, { props: { items: [] } });
    expect(emptyHtml.body).toContain("Empty");
  });

  test("browser reactivity: windowSize, colorScheme, direction, lang, cssVar, and useRouter react to DOM updates", async () => {
    const winListeners = new Map<string, Set<() => void>>();
    const mqListeners = new Set<() => void>();
    let mqDark = false;
    const classes = new Set<string>();
    const attrs = new Map<string, string>([["dir", "ltr"]]);
    const cssProps = new Map<string, string>([["--primary", "#2563eb"], ["--bg", "#ffffff"]]);
    const historyStack: string[] = ["https://app.test/"];
    let historyIdx = 0;

    const fakeWindow = {
      innerWidth: 1024,
      innerHeight: 768,
      devicePixelRatio: 2,
      screen: { width: 1440, height: 900 },
      location: {
        get href() { return historyStack[historyIdx]!; },
        origin: "https://app.test",
        assign(u: string) { historyStack.push(u); historyIdx = historyStack.length - 1; },
      },
      history: {
        state: null,
        get length() { return historyStack.length; },
        pushState(_s: unknown, _t: string, url: string) {
          historyStack.splice(historyIdx + 1);
          historyStack.push(new URL(url, "https://app.test").href);
          historyIdx = historyStack.length - 1;
        },
        replaceState(_s: unknown, _t: string, url: string) {
          historyStack[historyIdx] = new URL(url, "https://app.test").href;
        },
        back() {
          if (historyIdx > 0) historyIdx--;
        },
      },
      addEventListener(ev: string, fn: () => void) {
        let set = winListeners.get(ev);
        if (!set) { set = new Set(); winListeners.set(ev, set); }
        set.add(fn);
      },
      removeEventListener(ev: string, fn: () => void) {
        winListeners.get(ev)?.delete(fn);
      },
      matchMedia(query: string) {
        return {
          media: query,
          get matches() { return query.includes("dark") ? mqDark : false; },
          addEventListener(_ev: string, fn: () => void) { mqListeners.add(fn); },
          removeEventListener(_ev: string, fn: () => void) { mqListeners.delete(fn); },
        };
      },
    };

    const fakeDoc = {
      documentElement: {
        lang: "en",
        style: Object.assign(["--primary", "--bg"], { length: 2 }),
        classList: {
          toggle(cls: string, force?: boolean) {
            if (force === true) classes.add(cls);
            else if (force === false) classes.delete(cls);
            else if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          },
          contains(cls: string) { return classes.has(cls); },
        },
        getAttribute(name: string) { return attrs.get(name) ?? null; },
        setAttribute(name: string, val: string) { attrs.set(name, val); },
      },
      styleSheets: [],
    };

    const g = globalThis as Record<string, unknown>;
    const prev = { window: g.window, document: g.document, getComputedStyle: g.getComputedStyle };
    g.window = fakeWindow;
    g.document = fakeDoc;
    g.getComputedStyle = () => ({
      fontSize: "16px",
      direction: attrs.get("dir") ?? "ltr",
      getPropertyValue(name: string) { return cssProps.get(name) ?? ""; },
    });

    try {
      const { code } = await bundleForWeb(
        `export { windowSize, colorScheme, setColorScheme, direction, setDirection, lang, setLang, cssVar, getCssVar, tokens, useRouter } from "expo-svelte/universal";
         export { setWebNavigationAdapter } from "expo-svelte";`,
        "client",
      );
      const mod = await importEsm<{
        windowSize: { width: number; height: number; scale: number; fontScale: number; screen: { width: number; height: number } };
        colorScheme: { current: "light" | "dark" };
        setColorScheme: (next: "light" | "dark" | null) => void;
        direction: { current: "ltr" | "rtl" };
        setDirection: (next: "ltr" | "rtl") => void;
        lang: { current: string };
        setLang: (next: string) => void;
        cssVar: (name: string, fallback?: string) => string | number | undefined;
        getCssVar: (name: string, fallback?: string) => string | number | undefined;
        tokens: { current: Record<string, string | number> };
        useRouter: () => { current: { url: URL }; goto: (h: string, o?: { replace?: boolean }) => void; replace: (h: string) => void; back: () => boolean };
        setWebNavigationAdapter: (a: { goto?: (u: string, o?: { replaceState?: boolean }) => void } | null) => void;
      }>(code);

      // windowSize
      expect(mod.windowSize.width).toBe(1024);
      expect(mod.windowSize.height).toBe(768);
      expect(mod.windowSize.scale).toBe(2);
      expect(mod.windowSize.screen).toEqual({ width: 1440, height: 900 });
      fakeWindow.innerWidth = 390;
      for (const fn of winListeners.get("resize") ?? []) fn();
      expect(mod.windowSize.width).toBe(390);

      // colorScheme + `.dark` class sync
      expect(mod.colorScheme.current).toBe("light");
      mod.setColorScheme("dark");
      expect(mod.colorScheme.current).toBe("dark");
      expect(classes.has("dark")).toBe(true);
      mod.setColorScheme(null);
      expect(mod.colorScheme.current).toBe("light");
      expect(classes.has("dark")).toBe(false);
      mqDark = true;
      for (const fn of mqListeners) fn();
      expect(mod.colorScheme.current).toBe("dark");

      // direction + documentElement.dir
      mod.setDirection("rtl");
      expect(attrs.get("dir")).toBe("rtl");
      expect(mod.direction.current).toBe("rtl");

      // lang + documentElement.lang
      mod.setLang("ar-SA");
      expect(fakeDoc.documentElement.lang).toBe("ar-SA");
      expect(mod.lang.current).toBe("ar-SA");

      // cssVar + tokens
      expect(mod.cssVar("--primary")).toBe("#2563eb");
      expect(mod.getCssVar("bg")).toBe("#ffffff");
      expect(mod.tokens.current).toEqual({ "--primary": "#2563eb", "--bg": "#ffffff" });

      // useRouter history fallback + SvelteKit adapter delegation
      // biome-ignore lint/correctness/useHookAtTopLevel: Svelte router accessor, not a React hook
      const router = mod.useRouter();
      router.goto("/inbox");
      expect(router.current.url.pathname).toBe("/inbox");
      router.replace("/settings");
      expect(router.current.url.pathname).toBe("/settings");
      expect(router.back()).toBe(true);
      expect(router.current.url.pathname).toBe("/");

      const calls: Array<{ url: string; replace?: boolean }> = [];
      mod.setWebNavigationAdapter({ goto: (u, o) => { calls.push({ url: u, replace: o?.replaceState }); } });
      router.goto("/profile", { replace: true });
      expect(calls).toEqual([{ url: "/profile", replace: true }]);
      mod.setWebNavigationAdapter(null);
    } finally {
      g.window = prev.window;
      g.document = prev.document;
      g.getComputedStyle = prev.getComputedStyle;
    }
  });
});

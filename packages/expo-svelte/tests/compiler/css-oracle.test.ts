import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { convertColor } from "../../src/css/color.ts";
import { convertCss } from "../../src/css/convert.ts";
import type { ClassRule, ClassTable } from "../../src/css/table.ts";
import { random } from "../support/random.ts";

/**
 * Browser-Engine Differential Oracle (Reference Model 1) for `expo-svelte`'s CSS compiler (`parse.ts`, `convert.ts`,
 * `properties.ts`, `color.ts`):
 *
 * Launches one headless Chromium instance via raw CDP (zero Playwright/Puppeteer dependency), renders:
 *   1. Real Tailwind v4 + Dimmed Sadu `oklch()` light/dark tokens + `rtl:`/`ltr:` + `active:`/`disabled:`/`focus:`/`::placeholder` + `truncate`/`line-clamp-*`,
 *   2. 120 seeded grammar-generated stylesheets & class lists exercising specificity (`.dark` / `html.dark` / `:root.dark` / `[data-theme="dark"]`
 *      before & after `:root`/`html`), `@layer`, `!important`, chained `var()`, `color-mix(in oklch, ...)`, shorthands vs longhands, and `null`-resets.
 *
 * Compares Chromium's `getComputedStyle(el)` (with CDP `CSS.forcePseudoState` for `:active`/`:focus` and `::placeholder`)
 * projected through `pi()` directly against `convertCss()` + pure table evaluation.
 */

const require = createRequire(import.meta.url);
const tailwindDir = dirname(require.resolve("tailwindcss/package.json"));
const tailwind = require("tailwindcss") as {
  compile(
    css: string,
    options: { base: string; loadStylesheet(id: string): Promise<{ path: string; base: string; content: string }> },
  ): Promise<{ build(candidates: string[]): string }>;
};

function findChromium(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ].filter((p): p is string => Boolean(p));
  for (const path of candidates) if (existsSync(path)) return path;
  const pwDir = join(homedir(), ".cache/ms-playwright");
  if (existsSync(pwDir)) {
    for (const entry of readdirSync(pwDir).filter((n) => n.startsWith("chromium-")).sort().reverse()) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const bin = join(pwDir, entry, sub);
        if (existsSync(bin)) return bin;
      }
    }
  }
  return null;
}

class CdpSession {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  async start(binary: string): Promise<void> {
    this.proc = Bun.spawn(
      [binary, "--headless=new", "--remote-debugging-port=0", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "about:blank"],
      { stdout: "pipe", stderr: "pipe" },
    );
    const wsUrl = await this.readDevToolsUrl(this.proc.stderr as ReadableStream<Uint8Array>);
    const baseHttp = wsUrl.replace(/^ws:\/\//, "http://").replace(/\/devtools\/browser\/.*$/, "");
    const targets = (await (await fetch(`${baseHttp}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
    const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) throw new Error("CDP: no page target found");

    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((res, rej) => {
      this.ws!.addEventListener("open", () => res(), { once: true });
      this.ws!.addEventListener("error", () => rej(new Error("CDP WebSocket error")), { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id === undefined) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(`CDP error: ${msg.error.message}`));
      else entry.resolve(msg.result);
    });
    await this.send("Page.enable");
    await this.send("DOM.enable");
    await this.send("CSS.enable");
    await this.send("Emulation.setDeviceMetricsOverride", { width: 400, height: 800, deviceScaleFactor: 1, mobile: false });
  }

  private async readDevToolsUrl(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const deadline = Date.now() + 10_000;
    try {
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buffer);
        if (m) return m[1]!;
      }
    } finally {
      reader.releaseLock();
    }
    throw new Error(`CDP: Chromium failed to emit DevTools URL:\n${buffer.slice(0, 500)}`);
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  async setHtml(html: string): Promise<number> {
    const tree = await this.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
    await this.send("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html });
    const doc = await this.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
    return doc.root.nodeId;
  }

  async eval<T>(expression: string): Promise<T> {
    const res = await this.send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(`CDP eval error: ${res.exceptionDetails.text}`);
    return res.result.value;
  }

  async close(): Promise<void> {
    this.ws?.close();
    this.proc?.kill();
    await this.proc?.exited;
  }
}

/** Pure table evaluator (no Svelte/RN mocks) matching `runtime.ts` semantics for differential comparison against Chromium. */
function evaluateTable(
  table: ClassTable,
  classList: string,
  env: { scheme: "light" | "dark"; dir: "ltr" | "rtl"; width?: number; state?: "active" | "disabled" | "focus" },
): Record<string, unknown> {
  const width = env.width ?? 400;
  const rules: ClassRule[] = [];
  for (const name of new Set(classList.split(/\s+/).filter(Boolean))) {
    for (const rule of table.classes[name] ?? []) {
      const w = rule.when;
      if (w?.scheme !== undefined && w.scheme !== env.scheme) continue;
      if (w?.dir !== undefined && w.dir !== env.dir) continue;
      if (w?.minWidth !== undefined && width < w.minWidth) continue;
      if (w?.maxWidth !== undefined && width >= w.maxWidth) continue;
      if (w?.state !== undefined && w.state !== env.state) continue;
      rules.push(rule);
    }
  }
  rules.sort((a, b) => a.order - b.order);
  const out: Record<string, unknown> = {};
  for (const rule of rules) {
    for (const key in rule.style) {
      const value = rule.style[key];
      if (value === null || value === undefined) delete out[key];
      else out[key] = value;
    }
  }
  return out;
}

/** Parses `#rrggbb` or `rgba(r, g, b, a)` or `rgb(r, g, b)` into `[r, g, b, a]` for numeric channel comparison. */
function parseRgba(color: string): [number, number, number, number] {
  const converted = convertColor(color);
  const norm = "color" in converted ? converted.color : color;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(norm);
  if (hex) return [Number.parseInt(hex[1]!, 16), Number.parseInt(hex[2]!, 16), Number.parseInt(hex[3]!, 16), 1];
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(norm);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] === undefined ? 1 : Number(rgba[4])];
  throw new Error(`Unparseable color: ${color} -> ${norm}`);
}

/** Asserts native color matches Chromium's computed color within ±2/255 sRGB channel rounding (OKLab gamut/float precision). */
function expectColorClose(nativeColor: unknown, browserColor: string, label: string): void {
  expect(typeof nativeColor, label).toBe("string");
  const [nr, ng, nb, na] = parseRgba(nativeColor as string);
  const [br, bg, bb, ba] = parseRgba(browserColor);
  expect(Math.abs(nr - br), `${label} R: native=${nativeColor} browser=${browserColor}`).toBeLessThanOrEqual(2);
  expect(Math.abs(ng - bg), `${label} G: native=${nativeColor} browser=${browserColor}`).toBeLessThanOrEqual(2);
  expect(Math.abs(nb - bb), `${label} B: native=${nativeColor} browser=${browserColor}`).toBeLessThanOrEqual(2);
  expect(Math.abs(na - ba), `${label} A: native=${nativeColor} browser=${browserColor}`).toBeLessThanOrEqual(0.015);
}

const chromiumBin = findChromium();
const runOracle = chromiumBin !== null || process.env.EXPO_SVELTE_ORACLE === "1";

describe.skipIf(!runOracle)("Chromium CDP Differential Oracle (CSS compiler vs real browser engine)", () => {
  const cdp = new CdpSession();

  beforeAll(async () => {
    if (!chromiumBin) throw new Error("EXPO_SVELTE_ORACLE=1 requested, but no Chromium binary was found");
    await cdp.start(chromiumBin);
  });

  afterAll(async () => {
    await cdp.close();
  });

  test("Oracle A: real Tailwind v4 + Dimmed Sadu oklch() light/dark, rtl/ltr, active/disabled/focus/placeholder, truncate & line-clamp match Chromium 1:1", async () => {
    const css = `
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));
@theme inline {
  --color-background: var(--background);
  --color-card: var(--card);
  --color-well: var(--well);
  --color-secondary-bg: var(--secondary-bg);
  --color-foreground: var(--foreground);
  --color-muted-foreground: var(--muted-foreground);
  --color-placeholder: var(--placeholder);
  --color-border: var(--border);
  --color-focus-border: var(--focus-border);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-soft: var(--destructive-soft);
  --color-success: var(--success);
}
:root {
  --background: oklch(0.932 0.0115 85);
  --card: oklch(0.976 0.007 89);
  --well: oklch(1 0 0);
  --secondary-bg: oklch(0.22 0.01 62 / 0.075);
  --foreground: oklch(0.22 0.0074 67);
  --muted-foreground: oklch(0.427 0.0105 68);
  --placeholder: oklch(0.478 0.009 70);
  --border: oklch(0.22 0.01 62 / 0.105);
  --focus-border: oklch(0.24 0.008 75 / 0.62);
  --primary: oklch(0.233 0.0088 75);
  --primary-foreground: oklch(0.976 0.007 89);
  --destructive: oklch(0.47 0.105 22);
  --destructive-soft: oklch(0.47 0.105 22 / 0.1);
  --success: oklch(0.44 0.062 152);
}
.dark {
  --background: oklch(0.196 0.0026 68);
  --card: oklch(0.222 0.0041 85);
  --well: oklch(0.209 0.0042 85);
  --secondary-bg: oklch(0.95 0.007 75 / 0.105);
  --foreground: oklch(0.88 0.0088 85);
  --muted-foreground: oklch(0.755 0.009 74);
  --placeholder: oklch(0.68 0.009 76);
  --border: oklch(0.95 0.007 75 / 0.095);
  --focus-border: oklch(0.88 0.008 85 / 0.58);
  --primary: oklch(0.864 0.0101 87);
  --primary-foreground: oklch(0.201 0.0025 68);
  --destructive: oklch(0.75 0.072 22);
  --destructive-soft: oklch(0.75 0.072 22 / 0.1);
  --success: oklch(0.735 0.055 152);
}
`;
    const candidates = [
      "bg-background", "bg-card", "bg-well", "bg-secondary-bg", "bg-primary", "bg-destructive", "bg-destructive-soft",
      "text-foreground", "text-muted-foreground", "text-primary-foreground", "text-destructive", "text-success",
      "border", "border-border", "focus:border-focus-border", "placeholder:text-placeholder",
      "opacity-100", "active:opacity-75", "disabled:opacity-50", "dark:active:opacity-60",
      "rtl:ps-4", "ltr:pe-2", "rtl:text-right", "ltr:text-left",
      "truncate", "line-clamp-2", "line-clamp-none",
    ];
    const compiler = await tailwind.compile(css, {
      base: tailwindDir,
      loadStylesheet: async (id) => {
        const path = id === "tailwindcss" ? resolve(tailwindDir, "index.css") : resolve(tailwindDir, id);
        return { path, base: dirname(path), content: readFileSync(path, "utf8") };
      },
    });
    const compiledCss = compiler.build(candidates);
    const { table, unsupported } = convertCss(compiledCss);
    // Zero unsupported entries for every Dimmed Sadu + Phase 2 utility!
    for (const c of candidates) expect(unsupported.filter((u) => u.className === c), c).toEqual([]);

    const bgTokens = ["bg-background", "bg-card", "bg-well", "bg-secondary-bg", "bg-primary", "bg-destructive", "bg-destructive-soft"];
    const fgTokens = ["text-foreground", "text-muted-foreground", "text-primary-foreground", "text-destructive", "text-success"];

    const html = `<!doctype html><html id="root" dir="ltr"><head><style>${compiledCss}</style></head><body>
      ${bgTokens.map((c, i) => `<div id="bg${i}" class="${c}"></div>`).join("")}
      ${fgTokens.map((c, i) => `<div id="fg${i}" class="${c}">x</div>`).join("")}
      <button id="btn" class="bg-primary opacity-100 active:opacity-75 dark:active:opacity-60 disabled:opacity-50">Save</button>
      <button id="btnDis" disabled class="bg-primary opacity-100 active:opacity-75 disabled:opacity-50">Off</button>
      <input id="inp" class="border border-border focus:border-focus-border placeholder:text-placeholder" placeholder="hi" />
      <div id="dirEl" class="rtl:ps-4 ltr:pe-2 rtl:text-right ltr:text-left">Dir</div>
      <p id="trunc" class="truncate">Long text</p>
      <p id="clamp2" class="line-clamp-2">Long text</p>
      <p id="clampNone" class="line-clamp-2 line-clamp-none">Long text</p>
    </body></html>`;

    const docId = await cdp.setHtml(html);
    const btnNode = await cdp.send<{ nodeId: number }>("DOM.querySelector", { nodeId: docId, selector: "#btn" });
    const inpNode = await cdp.send<{ nodeId: number }>("DOM.querySelector", { nodeId: docId, selector: "#inp" });

    for (const scheme of ["light", "dark"] as const) {
      await cdp.eval(`document.documentElement.classList.toggle("dark", ${scheme === "dark"})`);

      // Compare every Dimmed Sadu oklch() background & text token against Chromium.
      const browserColors = await cdp.eval<{ bgs: string[]; fgs: string[]; ph: string; borderIdle: string; disOpacity: string }>(`(() => ({
        bgs: [${bgTokens.map((_, i) => `getComputedStyle(bg${i}).backgroundColor`).join(",")}],
        fgs: [${fgTokens.map((_, i) => `getComputedStyle(fg${i}).color`).join(",")}],
        ph: getComputedStyle(inp, "::placeholder").color,
        borderIdle: getComputedStyle(inp).borderTopColor,
        disOpacity: getComputedStyle(btnDis).opacity,
      }))()`);

      for (const [i, cls] of bgTokens.entries()) {
        const native = evaluateTable(table, cls, { scheme, dir: "ltr" });
        expectColorClose(native.backgroundColor, browserColors.bgs[i]!, `${scheme} ${cls}`);
      }
      for (const [i, cls] of fgTokens.entries()) {
        const native = evaluateTable(table, cls, { scheme, dir: "ltr" });
        expectColorClose(native.color, browserColors.fgs[i]!, `${scheme} ${cls}`);
      }
      // `::placeholder` color
      expectColorClose(
        evaluateTable(table, "placeholder:text-placeholder", { scheme, dir: "ltr" }).placeholderTextColor,
        browserColors.ph,
        `${scheme} placeholder:text-placeholder`,
      );
      // `:disabled` opacity
      expect(evaluateTable(table, "opacity-100 active:opacity-75 disabled:opacity-50", { scheme, dir: "ltr", state: "disabled" }).opacity)
        .toBeCloseTo(Number(browserColors.disOpacity), 3);

      // Force `:active` on `#btn` via CDP and compare opacity.
      await cdp.send("CSS.forcePseudoState", { nodeId: btnNode.nodeId, forcedPseudoClasses: ["active"] });
      const activeOpacity = Number(await cdp.eval<string>("getComputedStyle(btn).opacity"));
      expect(evaluateTable(table, "bg-primary opacity-100 active:opacity-75 dark:active:opacity-60 disabled:opacity-50", { scheme, dir: "ltr", state: "active" }).opacity)
        .toBeCloseTo(activeOpacity, 3);
      await cdp.send("CSS.forcePseudoState", { nodeId: btnNode.nodeId, forcedPseudoClasses: [] });

      // Force `:focus` on `#inp` via CDP and compare borderTopColor.
      await cdp.send("CSS.forcePseudoState", { nodeId: inpNode.nodeId, forcedPseudoClasses: ["focus"] });
      const focusBorder = await cdp.eval<string>("getComputedStyle(inp).borderTopColor");
      expectColorClose(
        evaluateTable(table, "border border-border focus:border-focus-border", { scheme, dir: "ltr", state: "focus" }).borderTopColor,
        focusBorder,
        `${scheme} focus:border-focus-border`,
      );
      await cdp.send("CSS.forcePseudoState", { nodeId: inpNode.nodeId, forcedPseudoClasses: [] });
    }

    // Compare `ltr` vs `rtl` logical padding and text-align against Chromium.
    await cdp.eval('document.documentElement.classList.remove("dark")');
    for (const dir of ["ltr", "rtl"] as const) {
      await cdp.eval(`document.documentElement.setAttribute("dir", "${dir}")`);
      const dirComputed = await cdp.eval<{ ps: string; pe: string; align: string }>(`(() => {
        const s = getComputedStyle(dirEl);
        return { ps: s.paddingInlineStart, pe: s.paddingInlineEnd, align: s.textAlign };
      })()`);
      const native = evaluateTable(table, "rtl:ps-4 ltr:pe-2 rtl:text-right ltr:text-left", { scheme: "light", dir });
      expect(native.paddingStart ?? 0).toBe(Number.parseFloat(dirComputed.ps));
      expect(native.paddingEnd ?? 0).toBe(Number.parseFloat(dirComputed.pe));
      expect(native.textAlign).toBe(dirComputed.align);
    }

    // Compare `truncate`, `line-clamp-2`, and `line-clamp-none` projection against Chromium.
    const clampComputed = await cdp.eval<{ truncWs: string; truncTo: string; clamp2: string; clampNone: string }>(`(() => ({
      truncWs: getComputedStyle(trunc).whiteSpace,
      truncTo: getComputedStyle(trunc).textOverflow,
      clamp2: getComputedStyle(clamp2).webkitLineClamp,
      clampNone: getComputedStyle(clampNone).webkitLineClamp,
    }))()`);
    expect(clampComputed).toEqual({ truncWs: "nowrap", truncTo: "ellipsis", clamp2: "2", clampNone: "none" });
    expect(evaluateTable(table, "truncate", { scheme: "light", dir: "ltr" })).toMatchObject({ numberOfLines: 1, ellipsizeMode: "tail" });
    expect(evaluateTable(table, "line-clamp-2", { scheme: "light", dir: "ltr" })).toMatchObject({ numberOfLines: 2, ellipsizeMode: "tail" });
    expect(evaluateTable(table, "line-clamp-2 line-clamp-none", { scheme: "light", dir: "ltr" }).numberOfLines).toBeUndefined();
  });

  test("Oracle B: 120 seeded grammar-generated CSS rulesets match Chromium across light/dark, specificity order, @layer, !important, var() chains & shorthands", async () => {
    const next = random(0xcafe_babe);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
    const ledger = new Set<string>();

    const lightPalette = ["#f9f7f2", "oklch(0.932 0.0115 85)", "rgb(245, 240, 232)", "hsl(40 30% 94%)"];
    const darkPalette = [
      "#1c1b19",
      "oklch(0.222 0.0041 85)",
      "rgb(30, 28, 25)",
      "color-mix(in oklab, #d89c94 35%, #1c1b19)",
      "color-mix(in oklch, oklch(0.748 0.073 27.5) 35%, oklch(0.222 0.0041 84.6))",
      "color-mix(in oklch, oklch(0.47 0.105 22) 45%, transparent)",
    ];
    const rootLightSelectors = [":root", "html"] as const;
    const rootDarkSelectors = [".dark", "html.dark", ":root.dark", '[data-theme="dark"]'] as const;

    const cases: Array<{ id: string; css: string; classes: string; checkProps: readonly ("backgroundColor" | "paddingTop" | "paddingLeft" | "opacity")[] }> = [];

    for (let i = 0; i < 120; i++) {
      const clsA = `ca${i}`;
      const clsB = `cb${i}`;
      const vBase = `--v${i}`;
      const vAlias = `--a${i}`;
      const lightVal = pick(lightPalette);
      const darkVal = pick(darkPalette);
      const rootLight = pick(rootLightSelectors);
      const rootDark = pick(rootDarkSelectors);
      const darkBeforeRoot = next() < 0.45;
      const layered = next() < 0.5;
      const important = next() < 0.25;
      const useDarkAncestor = next() < 0.35;
      const useRtlRule = next() < 0.35;
      const useShorthandPair = next() < 0.5;

      ledger.add(`rootLight:${rootLight}`);
      ledger.add(`rootDark:${rootDark}`);
      ledger.add(darkBeforeRoot ? "order:dark-before-root" : "order:root-before-dark");
      ledger.add(layered ? "layer:yes" : "layer:no");
      if (important) ledger.add("important:yes");
      if (useDarkAncestor) ledger.add("ancestor:dark");
      if (useRtlRule) ledger.add("dir:rtl");
      if (useShorthandPair) ledger.add("shorthand:pair");

      const lightBlock = `${rootLight} { ${vBase}: ${lightVal}; ${vAlias}: var(${vBase}); }`;
      const darkBlock = `${rootDark} { ${vBase}: ${darkVal}; }`;
      const varBlocks = darkBeforeRoot ? `${darkBlock}\n${lightBlock}` : `${lightBlock}\n${darkBlock}`;

      const rules: string[] = [];
      const bgRule = `.${clsA} { background-color: var(${vAlias})${important ? " !important" : ""}; opacity: ${pick(["0.5", "0.8", "1"])}; }`;
      const padRule = useShorthandPair
        ? `.${clsA} { padding: 8px 12px; } .${clsB} { padding-left: 20px; }`
        : `.${clsA} { padding-top: 4px; padding-left: 6px; } .${clsB} { padding: 10px; }`;
      if (layered) {
        rules.push(`@layer base, utilities;`);
        rules.push(`@layer utilities { ${bgRule} ${padRule} }`);
      } else {
        rules.push(bgRule, padRule);
      }
      if (useDarkAncestor) rules.push(`.dark .${clsA} { opacity: 0.65; }`);
      if (useRtlRule) rules.push(`:root[dir="rtl"] .${clsB} { padding-top: 18px; }`);

      cases.push({
        id: `case${i}`,
        css: `${varBlocks}\n${rules.join("\n")}`,
        classes: `${clsA} ${clsB}`,
        checkProps: ["backgroundColor", "paddingTop", "paddingLeft", "opacity"],
      });
    }

    // Batch all 120 cases into ONE Chromium document (<150 ms total!).
    const combinedCss = cases.map((c) => c.css).join("\n");
    const { table } = convertCss(combinedCss);
    const html = `<!doctype html><html id="root" dir="ltr"><head><style>${combinedCss}</style></head><body>${cases
      .map((c) => `<div id="${c.id}" class="${c.classes}"></div>`)
      .join("")}</body></html>`;
    await cdp.setHtml(html);

    for (const scheme of ["light", "dark"] as const) {
      for (const dir of ["ltr", "rtl"] as const) {
        await cdp.eval(`(() => {
          document.documentElement.classList.toggle("dark", ${scheme === "dark"});
          if (${scheme === "dark"}) document.documentElement.setAttribute("data-theme", "dark");
          else document.documentElement.removeAttribute("data-theme");
          document.documentElement.setAttribute("dir", "${dir}");
        })()`);

        const computed = await cdp.eval<Array<{ bg: string; pt: number; pl: number; op: number }>>(`(() => [${cases
          .map(
            (c) => `(() => { const s = getComputedStyle(${c.id}); return { bg: s.backgroundColor, pt: parseFloat(s.paddingTop), pl: parseFloat(s.paddingLeft), op: parseFloat(s.opacity) }; })()`,
          )
          .join(",")}])()`);

        for (let i = 0; i < cases.length; i++) {
          const c = cases[i]!;
          const browser = computed[i]!;
          const native = evaluateTable(table, c.classes, { scheme, dir });
          const tag = `${c.id} (${scheme}/${dir})`;
          expectColorClose(native.backgroundColor, browser.bg, `${tag} bg`);
          expect(native.paddingTop ?? 0, `${tag} pt`).toBe(browser.pt);
          expect(native.paddingLeft ?? 0, `${tag} pl`).toBe(browser.pl);
          expect(native.opacity ?? 1, `${tag} opacity`).toBeCloseTo(browser.op, 3);
        }
      }
    }

    // Semantic compiler coverage ledger: every axis cell must be hit.
    for (const cell of [
      "rootLight::root", "rootLight:html",
      "rootDark:.dark", "rootDark:html.dark", "rootDark::root.dark", 'rootDark:[data-theme="dark"]',
      "order:dark-before-root", "order:root-before-dark",
      "layer:yes", "layer:no", "important:yes", "ancestor:dark", "dir:rtl", "shorthand:pair",
    ]) {
      expect(ledger.has(cell), `missing semantic ledger cell: ${cell}`).toBe(true);
    }
  });

  test("Oracle C: fail-closed partition invariant — unsupported selectors and declarations never leak into table.classes", () => {
    const hostileCss = `
      .h:hover { opacity: 0.5; }
      :is(:where(.group):hover .gh) { color: red; }
      .before::before { content: "x"; color: red; }
      .ph-bad::placeholder { font-size: 14px; font-weight: 700; }
      .table-only { display: table; }
      .sticky-only { position: sticky; }
      .comb > .child { opacity: 0.5; }
    `;
    const { table, unsupported } = convertCss(hostileCss);
    expect(table.classes).toEqual({});
    const reported = new Set(unsupported.map((u) => u.className));
    for (const name of ["h", "gh", "before", "ph-bad", "table-only", "sticky-only", "comb"]) {
      expect(reported.has(name), `expected ${name} in unsupported`).toBe(true);
    }
  });
});

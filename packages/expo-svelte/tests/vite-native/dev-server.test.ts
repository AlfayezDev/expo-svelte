/** A Svelte app on the development server of `vite-native`: its bundles, source maps and live updates. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AnyMap, originalPositionFor } from "@jridgewell/trace-mapping";
import type { HmrServerMessage } from "@alfayez-dev/vite-native/protocol";
import { startNativeDevServer } from "../../src/vite-native/bundler.ts";
import { VIRTUAL_CLASSES, VIRTUAL_ROUTES } from "../../src/vite-native/resolve.ts";
import { nativeApp } from "../support/native-app.ts";

const page = (marker: string) => `<script lang="ts">
  import { tag } from "./tag";
  import Box from "./Box.svelte";
  const marker: string = "${marker}";
</script>
<div class="p-4 text-brand"><span>{marker} {tag}</span><Box /></div>
`;
const css = (brand: string) => `@import "tailwindcss";\n@theme { --color-brand: ${brand}; }\n`;

const app = nativeApp({
  "src/app.css": css("#112233"),
  "src/routes/+layout.mobile.svelte": `<script lang="ts">let { children } = $props();</script>\n{@render children()}\n`,
  "src/routes/+mobile.svelte": page("FIRST"),
  "src/routes/Box.svelte": `<div class="box"></div>\n<style>.box { background-color: var(--color-brand); }</style>\n`,
  "src/routes/tag.android.ts": `export const tag = "ANDROID_ONLY";\n`,
  "src/routes/tag.ios.ts": `export const tag = "IOS_ONLY";\n`,
});
const file = join(app.root, "src/routes/+mobile.svelte");
let server: Awaited<ReturnType<typeof startNativeDevServer>>;

beforeAll(async () => {
  server = await startNativeDevServer({ root: app.root, port: 0, host: "127.0.0.1", devMiddleware: false, loadViteConfig: false, css: "src/app.css" });
}, 60_000);
afterAll(async () => {
  await server?.close();
  app.remove();
});

const bundle = async (platform: "android" | "ios") => {
  const response = await fetch(`${server.url}/index.bundle?platform=${platform}&dev=true`);
  expect(response.status).toBe(200);
  return response.text();
};

test("each platform gets its own files, compiled for development", async () => {
  const [android, ios] = await Promise.all([bundle("android"), bundle("ios")]);
  expect(android).toContain("ANDROID_ONLY");
  expect(android).not.toContain("IOS_ONLY");
  expect(ios).toContain("IOS_ONLY");
  expect(ios).not.toContain("ANDROID_ONLY");
  // Neither React's renderer nor Metro's client.
  expect(android).not.toMatch(/ReactFabric-dev\.js|metro-runtime\/src\/modules\/HMRClient/);
}, 60_000);

test("the source map points into the component", async () => {
  const lines = (await bundle("android")).split("\n");
  const line = lines.findIndex((text) => text.includes(`"FIRST"`));
  const map = await (await fetch(`${server.url}/index.bundle.map?platform=android`)).json();
  const original = originalPositionFor(new AnyMap(map as never), { line: line + 1, column: lines[line]!.indexOf(`"FIRST"`) });
  expect(original.source).toContain("+mobile.svelte");
  expect(original.line).toBe(4);
}, 60_000);

test("live updates: a component, an error and its fix, the theme, a new page", async () => {
  await bundle("android");
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/__vite_native_hmr?platform=android`);
  const received: HmrServerMessage[] = [];
  let wake = () => {};
  socket.addEventListener("message", (event) => {
    received.push(JSON.parse(String(event.data)));
    wake();
  });
  /** The first message `match` accepts, because a save can be reported more than once. */
  const next = async <T>(match: (message: HmrServerMessage) => T | undefined): Promise<T> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      while (received.length > 0) {
        const hit = match(received.shift()!);
        if (hit !== undefined) return hit;
      }
      if (Date.now() > deadline) throw new Error("no such message from the server");
      await new Promise<void>((done) => { wake = done; setTimeout(done, 500); });
    }
  };
  const moduleWith = (id: string, text: string) => next((message) =>
    message.type === "update" ? message.modules.find((module) => module.id === id && module.code.includes(text)) : undefined);

  try {
    await next((message) => (message.type === "connected" ? true : undefined));

    app.write("src/routes/+mobile.svelte", page("SECOND"));
    await moduleWith(file, "SECOND");

    app.write("src/routes/+mobile.svelte", `<script lang="ts">\n  const broken = ;\n</script>\n<div />\n`);
    expect(await next((message) => (message.type === "error" ? message.message : undefined))).toContain("+mobile.svelte");
    app.write("src/routes/+mobile.svelte", page("THIRD"));
    await moduleWith(file, "THIRD");

    app.write("src/app.css", css("#abcdef"));
    const updated = await next((message) => (message.type === "update" ? message.modules : undefined));
    // The table of classes, and the component whose own styles use the theme.
    for (const id of [VIRTUAL_CLASSES, join(app.root, "src/routes/Box.svelte")]) {
      expect(updated.find((module) => module.id === id)?.code).toContain("#abcdef");
    }

    app.write("src/routes/about/+mobile.svelte", `<div>ABOUT</div>\n`);
    await moduleWith(VIRTUAL_ROUTES, "about");
    rmSync(join(app.root, "src/routes/about"), { recursive: true });
    await next((message) =>
      message.type === "update" ? message.modules.find((module) => module.id === VIRTUAL_ROUTES && !module.code.includes("about")) : undefined);
  } finally {
    socket.close();
  }
}, 90_000);

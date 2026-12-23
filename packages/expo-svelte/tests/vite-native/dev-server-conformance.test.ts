// Conformance Layer 5 (Vite 8 Native Dev Server, WS HMR, Symbolication, Platform Isolation,
// Hermes __copyProps / Loop Block-Scoping Mutation Oracles, and Mock-Fabric VM Boot):
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { AnyMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { transformSync as esbuildTransformSync } from "esbuild";
import { rolldown } from "rolldown";
import { extractStaticRequires, patchEsbuildCopyPropsForHermes } from "../../src/vite-native/dev-bundle.ts";
import { startNativeDevServer } from "../../src/vite-native/dev-server.ts";
import { patchRolldownCopyPropsForHermes } from "../../src/vite-native/hermes.ts";
import { needsLoopBlockScoping } from "../../src/vite-native/transform.ts";

const repoRoot = resolve(import.meta.dirname, "../../../..");

/** Minimal valid 1x1 PNG (67 bytes) for asset serving tests. */
const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

/**
 * Simulates Hermes without `-Xes6-block-scoping`, where `for (let x of ...)` allocates a SINGLE
 * shared environment slot instead of a fresh per-iteration binding.
 */
function simulateHermesLegacyForLet(code: string): string {
  return code.replace(/for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\b/g, "var $1; for ($1 of");
}

function createFixtureApp(): string {
  const dir = mkdtempSync(join(tmpdir(), "expo-svelte-dev-conformance-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "vite-dev-conformance-fixture", private: true, type: "module" }),
  );
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  // Symlink core RN/Svelte/Expo packages from the workspace so the fixture boots fast without copying.
  for (const pkg of [
    "react-native",
    "@react-native",
    "hermes-compiler",
    "svelte",
    "expo",
    "expo-modules-core",
    "expo-updates",
    "expo-asset",
    "expo-constants",
    "expo-font",
    "ws",
  ]) {
    const src = resolve(repoRoot, "node_modules", pkg);
    try {
      symlinkSync(src, join(dir, "node_modules", pkg));
    } catch {
      /* optional in some layouts */
    }
  }
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets/logo@2x.png"), PNG_1X1);
  // Both generic 1x and android override exist on disk: dev `/assets/` must honor `.android.png` first!
  const PNG_ANDROID_DIFF = Buffer.concat([PNG_1X1, Buffer.from("ANDROID")]);
  writeFileSync(join(dir, "assets/plat-icon.png"), PNG_1X1);
  writeFileSync(join(dir, "assets/plat-icon.android.png"), PNG_ANDROID_DIFF);
  writeFileSync(join(dir, "src/note.txt"), "RAW_TEXT_PAYLOAD_OK");
  writeFileSync(join(dir, "src/cjs-asset-user.cjs"), `const id = require("../assets/logo.png"); module.exports = { id };\n`);

  writeFileSync(join(dir, "src/platform-tag.android.ts"), `export const PLATFORM_TAG = "ANDROID_ONLY_MARKER";\n`);
  writeFileSync(join(dir, "src/platform-tag.ios.ts"), `export const PLATFORM_TAG = "IOS_ONLY_MARKER";\n`);
  writeFileSync(
    join(dir, "src/multi-export.ts"),
    `export function firstFn() { return "FIRST_OK"; }
export function secondFn() { return "SECOND_OK"; }
export const key = "shadow-key-trigger";
`,
  );
  writeFileSync(
    join(dir, "src/spread-target.ts"),
    `export const spreadPayload = { alpha: 1, beta: 2 };\n`,
  );
  writeFileSync(
    join(dir, "src/optional-dep.ts"),
    `export function loadOptional(): string {
  try {
    return String(require("nonexistent-optional-native-pkg"));
  } catch {
    return "OPTIONAL_CAUGHT_OK";
  }
}
`,
  );
  writeFileSync(
    join(dir, "src/Greeting.svelte"),
    `<script lang="ts">
  import { PLATFORM_TAG } from "./platform-tag";
  import { firstFn, secondFn } from "./multi-export";
  import { loadOptional } from "./optional-dep";
  import logo from "../assets/logo.png";
  import rawNote from "./note.txt?raw";
  import cjsAsset from "./cjs-asset-user.cjs";
  export const marker = "GREETING_V1";
  export const check = () => [PLATFORM_TAG, firstFn(), secondFn(), loadOptional(), logo, rawNote, cjsAsset.id, process.env.EXPO_OS];
  export const spreadCheck = () => ({ ...require("./spread-target.ts").spreadPayload });
</script>
<div><span>{marker}</span></div>
`,
  );
  writeFileSync(
    join(dir, "src/App.svelte"),
    `<script lang="ts">
  import Greeting from "./Greeting.svelte";
  export { Greeting };
</script>
<Greeting />
`,
  );
  return dir;
}

describe("Layer 5: Hermes __copyProps, loop block-scoping & static require mutation oracles", () => {
  test("anti-theatre mutation: Hermes single-slot for-let breaks unpatched esbuild __copyProps (incl. key2) and passes when patched", () => {
    // Include a top-level `key` variable so esbuild renames `__copyProps`'s loop variable to `key2`.
    const src = `
      export const key = "collide";
      export function polyfillGlobal() { return "GLOBAL_FN"; }
      export function polyfillObjectProperty() { return "OBJ_FN"; }
    `;
    const cjs = esbuildTransformSync(src, { format: "cjs", target: "es2022" }).code;
    expect(cjs).toContain("for (let key2 of __getOwnPropNames(from))");

    // 1. Mutation proof: under Hermes legacy single-slot for-let, UNPATCHED code fails (every export returns last key!).
    const brokenMod = { exports: {} as Record<string, () => string> };
    vm.runInNewContext(simulateHermesLegacyForLet(cjs), { module: brokenMod, exports: brokenMod.exports });
    expect(brokenMod.exports.polyfillGlobal!()).toBe("OBJ_FN"); // BUG reproduced!

    // 2. Patched code passes cleanly under the exact same Hermes legacy single-slot simulation.
    const patched = patchEsbuildCopyPropsForHermes(cjs);
    const fixedMod = { exports: {} as Record<string, () => string> };
    vm.runInNewContext(simulateHermesLegacyForHermesSafe(patched), { module: fixedMod, exports: fixedMod.exports });
    expect(fixedMod.exports.polyfillGlobal!()).toBe("GLOBAL_FN");
    expect(fixedMod.exports.polyfillObjectProperty!()).toBe("OBJ_FN");
  });

  test("anti-theatre mutation: Hermes single-slot for-let breaks unpatched Rolldown __copyProps (CJS -> ESM) and passes when patched", async () => {
    const bundle = await rolldown({
      input: "\0entry",
      plugins: [
        {
          name: "inline-copy-props-test",
          resolveId(id) {
            return id;
          },
          load(id) {
            // Importing a CJS module via ESM (`__toESM` -> `__copyProps`) copies plain configurable value properties,
            // hitting Rolldown's `: () => from[key]` getter branch directly!
            if (id === "\0entry") return `import * as m from "\0cjs"; globalThis.__RES = [m.alpha(), m.beta()];`;
            if (id === "\0cjs") return `module.exports = { alpha() { return "A"; }, beta() { return "B"; } };`;
            return null;
          },
        },
      ],
    });
    const { output } = await bundle.generate({ format: "iife", minify: false });
    await bundle.close();
    const raw = output[0]!.code;
    expect(raw).toContain("var __copyProps");

    // Unpatched under Hermes legacy single-slot for-let: BOTH alpha() and beta() return "B"!
    const brokenCtx: Record<string, unknown> = {};
    brokenCtx.globalThis = brokenCtx;
    vm.runInNewContext(simulateHermesLegacyForLet(raw), brokenCtx);
    expect(brokenCtx.__RES).toEqual(["B", "B"]);

    // Patched under the exact same simulation: returns ["A", "B"]!
    const patched = patchRolldownCopyPropsForHermes(raw);
    const fixedCtx: Record<string, unknown> = {};
    fixedCtx.globalThis = fixedCtx;
    vm.runInNewContext(simulateHermesLegacyForLet(patched), fixedCtx);
    expect(fixedCtx.__RES).toEqual(["A", "B"]);
  });

  test("needsLoopBlockScoping distinguishes loop-captured closures from plain loops/files", () => {
    expect(needsLoopBlockScoping(`for (let k of arr) fns.push(() => k);`)).toBe(true);
    expect(needsLoopBlockScoping(`for (let i = 0; i < 3; i++) { const y = i; setTimeout(function() { return y; }); }`)).toBe(true);
    expect(needsLoopBlockScoping(`while (cond) { const item = next(); handlers.push(() => item); }`)).toBe(true);
    expect(needsLoopBlockScoping(`do { let v = step(); cbs.push(() => v); } while (ok);`)).toBe(true);
    // Regression (#172): regex literals containing `'` or `` ` `` before a loop must never mask a real loop capture (see `fetch/headers.ts`).
    expect(
      needsLoopBlockScoping(
        "const TOKEN = /^[!#$%&'*+\\-.^_`|~0-9A-Za-z]+$/;\nfor (const name of names) { list.filter((e) => e === name); }\n",
      ),
    ).toBe(true);
    // ES6 concise object methods, getters, and setters capturing loop-scoped let/const MUST trigger Babel.
    expect(needsLoopBlockScoping(`for (let i = 0; i < 3; i++) items.push({ onPress() { return i; } });`)).toBe(true);
    expect(needsLoopBlockScoping(`for (const k of keys) items.push({ get value() { return k; } });`)).toBe(true);
    expect(needsLoopBlockScoping(`for (let i = 0; i < 3; i++) items.push({ set value(x) { out = i + x; } });`)).toBe(true);
    // Plain loops without closures inside the loop must NOT trigger Babel.
    expect(needsLoopBlockScoping(`const fn = () => 1; let sum = 0; for (let i = 0; i < 10; i++) sum += i;`)).toBe(false);
    expect(needsLoopBlockScoping(`for (var i = 0; i < 10; i++) arr.map(x => x + 1);`)).toBe(false);
    // Exact AST capture check: closures inside loops that do NOT capture loop-declared `let`/`const` (or shadow it) must NOT trigger Babel.
    expect(needsLoopBlockScoping(`for (let i = 0; i < n; i++) { const row = rows[i]; row.sort((a, b) => a - b); }`)).toBe(false);
    expect(needsLoopBlockScoping(`for (const item of items) { const out = arr.map((item) => item.id); }`)).toBe(false);
    // Non-computed member property name matching a loop variable is NOT a capture (`obj.i` != `i`).
    expect(needsLoopBlockScoping(`for (let i = 0; i < n; i++) { arr.map((obj) => obj.i); }`)).toBe(false);
  });

  test("extractStaticRequires handles spread ...require(), regex literals with quotes, and rejects member obj.require(), comments, and strings", () => {
    const sample = `
      const a = require("./direct.ts");
      const trimmed = val.replace(/^["']|["']$/g, "");
      const b = { ...require("./rngh.js").GestureObjects };
      const c = obj.require("./member-ignored.js");
      // require("./comment-ignored.js")
      const d = "require('./string-ignored.js')";
      const re = /require\\(["'].*["']\\)/;
      const e = require("./after-regex.ts");
    `;
    expect(extractStaticRequires(sample)).toEqual(["./direct.ts", "./rngh.js", "./after-regex.ts"]);
  });
});

function simulateHermesLegacyForHermesSafe(code: string): string {
  return simulateHermesLegacyForLet(code);
}

describe("Layer 5: Vite 8 Native Dev Server protocol, platform isolation, assets, symbolicate & live WS HMR", () => {
  test("serves /status, isolated android/ios bundles, /assets/@2x, /symbolicate, and live WS HMR update/error/recovery", async () => {
    const root = createFixtureApp();
    const deviceLogs: Array<{ platform: string; level: string; args: readonly string[] }> = [];
    const srv = await startNativeDevServer({
      root,
      port: 0,
      host: "127.0.0.1",
      customRoot: "src/App.svelte",
      onDeviceLog(platform, level, args) {
        deviceLogs.push({ platform, level, args });
      },
    });

    try {
      // 1. /status health check
      const statusRes = await fetch(`${srv.url}/status`);
      expect(statusRes.status).toBe(200);
      expect(await statusRes.text()).toBe("packager-status:running");

      // 2. Concurrent Android & iOS bundles with strict platform isolation + zero metro-runtime
      const [androidRes, iosRes] = await Promise.all([
        fetch(`${srv.url}/index.bundle?platform=android&dev=true`),
        fetch(`${srv.url}/.expo/.virtual-metro-entry.bundle?platform=ios&dev=true`),
      ]);
      expect(androidRes.status).toBe(200);
      expect(iosRes.status).toBe(200);
      const [androidCode, iosCode] = await Promise.all([androidRes.text(), iosRes.text()]);

      expect(androidCode).toContain("ANDROID_ONLY_MARKER");
      expect(androidCode).not.toContain("IOS_ONLY_MARKER");
      expect(iosCode).toContain("IOS_ONLY_MARKER");
      expect(iosCode).not.toContain("ANDROID_ONLY_MARKER");

      // Zero metro-runtime & zero unpatched __copyProps
      expect(androidCode).not.toContain("metro-runtime/src/modules/HMRClient");
      expect(androidCode).toContain("@react-native/js-polyfills/error-guard.js");
      expect(androidCode).toContain("@react-native/js-polyfills/console.js");
      expect(androidCode).toContain("spread-target.ts");
      expect(androidCode).not.toMatch(/for\s*\(\s*let\s+\w+\s+of\s+__getOwnPropNames\([^)]+\)\)[\s\S]{0,240}?get:\s*\(\)\s*=>/);

      // 3. Static @2x asset HTTP serving + platform override precedence when generic 1x also exists
      const assetRes = await fetch(`${srv.url}/assets/assets/logo.png?platform=android`);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("content-type")).toBe("image/png");
      const assetBytes = Buffer.from(await assetRes.arrayBuffer());
      expect(assetBytes.equals(PNG_1X1)).toBe(true);

      const platAndroidRes = await fetch(`${srv.url}/assets/assets/plat-icon.png?platform=android`);
      const platIosRes = await fetch(`${srv.url}/assets/assets/plat-icon.png?platform=ios`);
      expect(Buffer.from(await platAndroidRes.arrayBuffer()).toString("latin1")).toContain("ANDROID");
      expect(Buffer.from(await platIosRes.arrayBuffer()).equals(PNG_1X1)).toBe(true);

      // 4. GET /index.bundle.map serves a real ECMA-426 v3 index source map AND POST /symbolicate maps accurately
      const markerIdx = androidCode.indexOf("GREETING_V1");
      expect(markerIdx).toBeGreaterThan(0);
      const markerLine = androidCode.slice(0, markerIdx).split("\n").length;
      const lineStartIdx = androidCode.lastIndexOf("\n", markerIdx) + 1;
      const markerCol = markerIdx - lineStartIdx;

      const mapRes = await fetch(`${srv.url}/index.bundle.map?platform=android`);
      expect(mapRes.status).toBe(200);
      const mapJson = (await mapRes.json()) as { version: number; sections?: unknown[] };
      expect(mapJson.version).toBe(3);
      expect(Array.isArray(mapJson.sections)).toBe(true);
      expect(mapJson.sections!.length).toBeGreaterThan(5);
      const indexTrace = new AnyMap(mapJson as never);
      const mappedFromIndex = originalPositionFor(indexTrace, { line: markerLine, column: markerCol });
      expect(mappedFromIndex.source).toContain("Greeting.svelte");
      expect(mappedFromIndex.line).toBeGreaterThanOrEqual(1);
      expect(mappedFromIndex.line).toBeLessThanOrEqual(15);

      const symRes = await fetch(`${srv.url}/symbolicate?platform=android`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stack: [{ file: `${srv.url}/index.bundle`, lineNumber: markerLine, column: 10, methodName: "Greeting" }],
        }),
      });
      expect(symRes.status).toBe(200);
      const symBody = (await symRes.json()) as { stack: Array<{ file: string; lineNumber: number }> };
      expect(symBody.stack[0]?.file).toContain("Greeting.svelte");
      expect(symBody.stack[0]?.lineNumber).toBeGreaterThanOrEqual(1);
      expect(symBody.stack[0]?.lineNumber).toBeLessThanOrEqual(15);

      // 5. Mock-Fabric VM execution of the Android dev bundle: verify multi-export, spread require, ?raw, and CJS require(asset)
      const greetingId = resolve(root, "src/Greeting.svelte");
      const multiId = resolve(root, "src/multi-export.ts");
      const spreadId = resolve(root, "src/spread-target.ts");
      const optionalId = resolve(root, "src/optional-dep.ts");
      const cjsAssetId = resolve(root, "src/cjs-asset-user.cjs");
      const rawNoteId = `\0expo-svelte:raw:${resolve(root, "src/note.txt")}`;
      const bundler = srv.bundlerFor("android");
      const sandbox: Record<string, unknown> = { console, Object, Array, Map, Set, Symbol, Error, TypeError, Promise, Date, Math, JSON, RegExp, Number, String, Boolean };
      sandbox.globalThis = sandbox;
      // Evaluate the prelude + just the pure modules in the bundle without booting RN native host globals.
      const bootCallIdx = androidCode.lastIndexOf("__es_require(");
      const definitionsOnly = androidCode.slice(0, bootCallIdx);
      vm.runInNewContext(simulateHermesLegacyForLet(definitionsOnly), sandbox);
      const req = sandbox.__es_require as (id: string) => Record<string, unknown>;
      const multiMod = req(multiId) as { firstFn: () => string; secondFn: () => string };
      expect(multiMod.firstFn()).toBe("FIRST_OK");
      expect(multiMod.secondFn()).toBe("SECOND_OK");
      const spreadMod = req(spreadId) as { spreadPayload: { alpha: number; beta: number } };
      expect(spreadMod.spreadPayload).toEqual({ alpha: 1, beta: 2 });
      const optionalMod = req(optionalId) as { loadOptional: () => string };
      expect(optionalMod.loadOptional()).toBe("OPTIONAL_CAUGHT_OK");
      const rawMod = req(rawNoteId) as { default: string };
      expect(rawMod.default).toBe("RAW_TEXT_PAYLOAD_OK");
      const cjsAssetMod = req(cjsAssetId) as { id: unknown };
      expect(typeof cjsAssetMod.id).toBe("number");
      expect(cjsAssetMod.id).toBeGreaterThanOrEqual(1);

      // 6. Live WebSocket HMR: connected -> update -> compile error -> recovery -> log relay
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/__expo_svelte_hmr?platform=android`);
      const messages: Array<Record<string, unknown>> = [];
      const waiters: Array<(msg: Record<string, unknown>) => void> = [];
      const nextMessage = (timeoutMs = 5000): Promise<Record<string, unknown>> => {
        if (messages.length > 0) return Promise.resolve(messages.shift()!);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error("Timed out waiting for WS HMR message")), timeoutMs);
          waiters.push((msg) => {
            clearTimeout(timer);
            res(msg);
          });
        });
      };
      ws.addEventListener("message", (ev) => {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) waiter(parsed);
        else messages.push(parsed);
      });

      const hello = await nextMessage();
      expect(hello.type).toBe("connected");

      // Log relay from device -> server
      ws.send(JSON.stringify({ type: "log", level: "info", data: ["hello-from-hermes"] }));
      await new Promise((r) => setTimeout(r, 80));
      expect(deviceLogs).toEqual([{ platform: "android", level: "info", args: ["hello-from-hermes"] }]);

      // Incremental edit -> `update` patch
      const v2Source = `<script lang="ts">
  import { PLATFORM_TAG } from "./platform-tag";
  import { firstFn, secondFn } from "./multi-export";
  import logo from "../assets/logo.png";
  export const marker = "GREETING_V2_HMR";
  export const check = () => [PLATFORM_TAG, firstFn(), secondFn(), logo, process.env.EXPO_OS];
  export const spreadCheck = () => ({ ...require("./spread-target.ts").spreadPayload });
</script>
<div><span>{marker}</span></div>
`;
      writeFileSync(greetingId, v2Source);
      // Wait for watcher-driven WS update (or invoke handleFileChange directly if fs.watch debounces slowly)
      const updateMsg = await nextMessage();
      expect(updateMsg.type).toBe("update");
      const patchedMods = updateMsg.modules as Array<{ id: string; code: string }>;
      expect(patchedMods.some((m) => m.id === greetingId && m.code.includes("GREETING_V2_HMR"))).toBe(true);
      expect(updateMsg.invalidated as string[]).toContain(greetingId);

      // Syntax error -> `error` overlay payload (brief pause so Linux fs mtime ticks past the previous save)
      await new Promise((r) => setTimeout(r, 150));
      writeFileSync(greetingId, `<script lang="ts">\n  const broken = ;\n</script>\n<div />\n`);
      const errMsg = await nextMessage();
      expect(errMsg.type).toBe("error");
      expect(String(errMsg.message)).toContain("Greeting.svelte");

      // Recovery -> clean `update` patch
      await new Promise((r) => setTimeout(r, 150));
      writeFileSync(greetingId, v2Source.replace("GREETING_V2_HMR", "GREETING_V3_RECOVERED"));
      const recMsg = await nextMessage();
      expect(recMsg.type).toBe("update");
      const recMods = recMsg.modules as Array<{ id: string; code: string }>;
      expect(recMods.some((m) => m.id === greetingId && m.code.includes("GREETING_V3_RECOVERED"))).toBe(true);

      // Verify bundler's direct `handleFileChange` returns null for unrelated files outside the graph
      const unrelated = join(root, "README.md");
      writeFileSync(unrelated, "hello\n");
      expect(await bundler.handleFileChange(unrelated)).toBeNull();

      ws.close();
    } finally {
      await srv.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

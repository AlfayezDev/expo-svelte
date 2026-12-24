import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load, src } from "../../support/bundle.ts";

const PKG_ROOT = resolve(import.meta.dirname, "../../..");

function auditInitSource(source: string): string[] {
  const issues: string[] = [];
  if (/Libraries\/Core\/setUpXHR/.test(source)) {
    issues.push("init.ts must not eagerly import react-native/Libraries/Core/setUpXHR");
  }
  if (/^import\s+parseErrorStack\s+from/m.test(source)) {
    issues.push("init.ts must not eagerly import parseErrorStack at boot");
  }
  if (/^import\s+HMRClientProdShim\s+from/m.test(source)) {
    issues.push("init.ts must not eagerly import HMRClientProdShim at boot");
  }
  if (!source.includes('polyfillGlobal("XMLHttpRequest"')) {
    issues.push("init.ts must retain lazy XMLHttpRequest polyfill");
  }
  if (!source.includes('polyfillGlobal("AbortController"') || !source.includes('polyfillGlobal("AbortSignal"')) {
    issues.push("init.ts must retain lazy AbortController & AbortSignal polyfills");
  }
  return issues;
}

function auditPolyfillsSource(source: string): string[] {
  const issues: string[] = [];
  for (const mod of ["./indexed-db.ts", "./local-storage.ts", "./web-crypto.ts", "./web-storage.ts"]) {
    const eagerRe = new RegExp(`^import\\s+[^;]*${mod.replace(".", "\\.")}`, "m");
    if (eagerRe.test(source)) {
      issues.push(`polyfills.ts must not eagerly import ${mod} at boot`);
    }
  }
  return issues;
}

describe("Phase 5 Boot Trim & Lazy Polyfills Gate (Mutant M31)", () => {
  test("init.ts omits duplicate setUpXHR/parseErrorStack/HMRClientProdShim and polyfills.ts keeps IDB/storage/crypto lazy", () => {
    const initSrc = readFileSync(resolve(PKG_ROOT, "src/init.ts"), "utf8");
    const polySrc = readFileSync(resolve(PKG_ROOT, "src/polyfills.ts"), "utf8");
    expect(auditInitSource(initSrc)).toEqual([]);
    expect(auditPolyfillsSource(polySrc)).toEqual([]);
  });

  test("runtime boot of polyfills.ts evaluates ZERO of indexed-db/local-storage/web-crypto/web-storage until accessed", async () => {
    const g = globalThis as Record<string, unknown>;
    const savedNames = [
      "window",
      "fetch",
      "Headers",
      "Request",
      "Response",
      "Blob",
      "File",
      "FileReader",
      "FormData",
      "WebSocket",
      "crypto",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "IDBKeyRange",
      "ResizeObserver",
    ] as const;
    const saved = savedNames.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);

    try {
      for (const name of ["crypto", "localStorage", "sessionStorage", "indexedDB", "IDBKeyRange"] as const) {
        try {
          delete g[name];
        } catch {
          // non-configurable on some runtimes
        }
      }
      g.window = {};
      g.__bootEvalLog = [] as string[];

      await load({
        stubs: {
          "expo-modules-core": "export function requireOptionalNativeModule() { return null; } export function requireNativeModule() { return null; }",
          "react-native": "export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) }; export const Linking = { openURL: async () => {} }; export const I18nManager = { isRTL: false }; export const Platform = { OS: 'android' };",
          "expo/virtual/env": "export {};",
          "./expo-runtime.ts": "export {};",
          "./intl.ts": "export {};",
          "./direction.ts": "export function installDirectionBridge() {}",
          "./navigator.ts": "export function installNavigator() {}",
          "./window-events.ts": "export function installWindowEvents() {}",
          "./indexed-db.ts": "globalThis.__bootEvalLog.push('indexed-db'); export function loadIndexedDB() { return { __idb: true }; } export class PolyfillIDBKeyRange { static only(v) { return v; } }",
          "./local-storage.ts": "globalThis.__bootEvalLog.push('local-storage'); export function loadLocalStorage() { return { __ls: true }; }",
          "./web-crypto.ts": "globalThis.__bootEvalLog.push('web-crypto'); export function loadCrypto() { return { __crypto: true }; }",
          "./web-storage.ts": "globalThis.__bootEvalLog.push('web-storage'); export function createStorage() { return { __ss: true }; } export function memoryBackend() { return {}; }",
        },
        entry: `import ${JSON.stringify(src("polyfills.ts"))}; export const ok = true;`,
      });

      // Boot must NOT have evaluated any of the 4 lazy polyfill modules!
      expect(g.__bootEvalLog).toEqual([]);

      // First read of `IDBKeyRange` MUST be backed by a lazy getter and load ONLY `indexed-db.ts` (never self-skip).
      const idbDesc = Object.getOwnPropertyDescriptor(g, "IDBKeyRange");
      expect(idbDesc?.get).toBeDefined();
      const kr = g.IDBKeyRange as { only?: (v: number) => number };
      expect(kr?.only?.(42)).toBe(42);
      expect(g.__bootEvalLog).toEqual(["indexed-db"]);
    } finally {
      delete g.__bootEvalLog;
      for (const [n, desc] of saved) {
        try {
          if (desc) Object.defineProperty(globalThis, n, desc);
          else delete g[n];
        } catch {
          // ignore non-configurable host builtins like globalThis.crypto in Bun
        }
      }
    }
  });

  test("Mutant M31: restoring eager setUpXHR or eager indexed-db import is caught deterministically", () => {
    const initSrc = readFileSync(resolve(PKG_ROOT, "src/init.ts"), "utf8");
    const polySrc = readFileSync(resolve(PKG_ROOT, "src/polyfills.ts"), "utf8");

    const mutantInit = `import "react-native/Libraries/Core/setUpXHR";\n${initSrc}`;
    expect(auditInitSource(mutantInit).length).toBeGreaterThanOrEqual(1);

    const mutantPoly = `import { loadIndexedDB, PolyfillIDBKeyRange } from "./indexed-db.ts";\n${polySrc}`;
    expect(auditPolyfillsSource(mutantPoly).length).toBeGreaterThanOrEqual(1);
  });
});

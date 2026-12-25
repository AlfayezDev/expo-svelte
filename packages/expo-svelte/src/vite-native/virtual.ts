/** The modules `expo-svelte` generates for the bundle of an app: its entry, routes, hooks, class table and public environment. */
import { resolve } from "node:path";
import { findRootLayoutFile, hooksFile, routeFilesSync, serializeRouteTree } from "../build.ts";
import { buildTree } from "../route-tree.ts";
import type { ResolvedSvelteOptions } from "./options.ts";

export function generateVirtualRoutes(options: ResolvedSvelteOptions): string {
  const routesRoot = resolve(options.root, "src/routes");
  const tree = buildTree(routeFilesSync(routesRoot, { lab: options.lab }));
  // Keep function-scoped `require(absPath)` so Rolldown emits lazy `__esmMin` factories instead of eager boot imports.
  const code = (file: string) => `require(${JSON.stringify(resolve(routesRoot, file))}).default`;
  return `export const variant = ${JSON.stringify(options.variant)};\nexport const lab = ${options.lab};\nexport const tree = ${serializeRouteTree(tree, code)};\n`;
}

export function generateVirtualHooks(options: ResolvedSvelteOptions): string {
  const file = hooksFile(options.root);
  if (file === undefined) {
    return `import { registerHooks } from "expo-svelte/app";\nregisterHooks({});\n`;
  }
  return `import { registerHooks } from "expo-svelte/app";\nimport * as hooks from ${JSON.stringify(file)};\nregisterHooks(hooks);\n`;
}

export function generateVirtualEntry(options: ResolvedSvelteOptions, dev: boolean): string {
  // Install React Native's console hook and `globalThis.ErrorUtils` before `expo-svelte/app` (`init.ts`) runs.
  const polyfills =
    `import "@react-native/js-polyfills/console.js";\n`
    + `import "@react-native/js-polyfills/error-guard.js";\n`;
  const prelude = `${polyfills}import { createFabricApp, remountSurfaces } from "expo-svelte/app";\nimport "expo-svelte/hooks";\n`;
  const hot = dev
    ? `if (import.meta.hot) import.meta.hot.accept(() => remountSurfaces());\n`
    : "";
  if (options.customRoot) {
    const rootComp = resolve(options.root, options.customRoot);
    return `${prelude}import App from ${JSON.stringify(rootComp)};\ncreateFabricApp(App, {});\n${hot}`;
  }
  const routesRoot = resolve(options.root, "src/routes");
  const layout = resolve(routesRoot, findRootLayoutFile(routesRoot));
  return `${prelude}import App from ${JSON.stringify(layout)};\nimport { tree } from "expo-svelte/routes";\ncreateFabricApp(App, { tree });\n${hot}`;
}

export function generateVirtualPublicEnv(env: Record<string, string>): string {
  const lines = Object.entries(env)
    .filter(([key]) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "export {};\n";
}

export function expoCryptoShimSource(): string {
  // Implements the common `expo-crypto` API directly over vendored `react-native-quick-crypto` (`globalThis.crypto`).
  return `import QuickCrypto from "react-native-quick-crypto";
export const CryptoDigestAlgorithm = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
  MD2: "MD2",
  MD4: "MD4",
  MD5: "MD5",
};
export const CryptoEncoding = { HEX: "hex", BASE64: "base64" };
export function randomUUID() { return QuickCrypto.randomUUID(); }
export function getRandomBytes(byteCount) { return new Uint8Array(QuickCrypto.randomBytes(byteCount)); }
export async function getRandomBytesAsync(byteCount) { return getRandomBytes(byteCount); }
export function getRandomValues(typedArray) { return QuickCrypto.getRandomValues(typedArray); }
export async function digestStringAsync(algorithm, data, options = {}) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const enc = options.encoding === "base64" ? "base64" : "hex";
  return QuickCrypto.createHash(alg).update(data, "utf8").digest(enc);
}
export async function digest(algorithm, data) {
  const alg = String(algorithm).toLowerCase().replace("-", "");
  const bytes = QuickCrypto.createHash(alg).update(new Uint8Array(data)).digest();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
`;
}

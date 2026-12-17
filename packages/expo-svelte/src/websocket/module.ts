import type { SvelteWebSocketModule } from "./native.ts";

let loaded: SvelteWebSocketModule | null | undefined;

/**
 * Returns the optional `SvelteWebSocket` Expo native module, or `null` when running on a binary that predates it
 * (in which case `websocket/install.ts` falls back cleanly to React Native's built-in `WebSocket`).
 * Looked up once on first `WebSocket` access — zero boot cost when unused.
 */
export function optionalNative(): SvelteWebSocketModule | null {
  if (loaded === undefined) {
    const globalMod = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules?.SvelteWebSocket;
    if (globalMod && typeof globalMod === "object") {
      loaded = globalMod as SvelteWebSocketModule;
    } else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy optional lookup; never touched at boot
        const registry = require("expo-modules-core") as Partial<typeof import("expo-modules-core")>;
        loaded = registry.requireOptionalNativeModule?.<SvelteWebSocketModule>("SvelteWebSocket") ?? null;
      } catch {
        loaded = null;
      }
    }
  }
  return loaded;
}

export function native(): SvelteWebSocketModule {
  const mod = optionalNative();
  if (mod === null) throw new TypeError("The SvelteWebSocket native module is not part of this app: rebuild the native app");
  return mod;
}

/** Replaces the module in unit tests; `undefined` clears the cached lookup. */
export function setNativeModule(module: SvelteWebSocketModule | null | undefined): void {
  loaded = module;
}

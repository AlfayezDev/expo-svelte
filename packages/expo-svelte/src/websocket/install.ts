import { optionalNative } from "./module.ts";

/**
 * Lazy resolver called by `src/polyfills.ts` on the first read of `globalThis.WebSocket`.
 * Uses `SvelteWebSocket` when the native `SvelteWebSocket` module is linked, else React Native's built-in `WebSocket`.
 */
let resolved: unknown;

export function resolveGlobal(previous: PropertyDescriptor | undefined): unknown {
  if (resolved === undefined) {
    if (optionalNative() !== null) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on first WebSocket access
      resolved = (require("./websocket.ts") as typeof import("./websocket.ts")).SvelteWebSocket;
    } else if (previous) {
      resolved = previous.get ? previous.get.call(globalThis) : previous.value;
    } else {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- fallback only when SvelteWebSocket & previous global are absent
      resolved = (require("react-native/Libraries/WebSocket/WebSocket") as { default: unknown }).default;
    }
  }
  return resolved;
}

/** Clears the cached resolution (for unit tests). */
export function resetWebSocketInstall(): void {
  resolved = undefined;
}

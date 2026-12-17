import { optionalNative } from "./module.ts";

/**
 * Lazy resolver called by `src/polyfills.ts` on the first read of `globalThis.WebSocket` (`#167`).
 *
 * Uses Expo Svelte's native zero-copy binary `SvelteWebSocket` when the app binary includes the `SvelteWebSocket`
 * Expo module, and falls back seamlessly to React Native's built-in `WebSocket` when unlinked — zero startup cost
 * when `WebSocket` is never accessed.
 */
let resolved: unknown | undefined;

export function resolveGlobal(previous: PropertyDescriptor | undefined): unknown {
  if (resolved === undefined) {
    if (optionalNative() !== null) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on first WebSocket access
      resolved = (require("./websocket.ts") as typeof import("./websocket.ts")).SvelteWebSocket;
    } else {
      resolved = previous?.get ? previous.get.call(globalThis) : previous?.value;
    }
  }
  return resolved;
}

/** Clears the cached resolution (for unit tests). */
export function resetWebSocketInstall(): void {
  resolved = undefined;
}

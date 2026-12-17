/**
 * SSR-safe web counterpart for `ResizeObserver` (`expo-svelte/universal` / `.web.*`).
 * Uses native browser `globalThis.ResizeObserver` when available, and a safe no-op stub during SSR.
 */
class SsrResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

export const ResizeObserver = typeof globalThis.ResizeObserver === "function" ? globalThis.ResizeObserver : SsrResizeObserver;
export { ResizeObserver as ExpoResizeObserver };

/**
 * SSR-safe web counterpart of `src/back-handler.svelte.ts` (`#166`).
 * Web has no Android hardware Back button, so all registrations are zero-cost no-ops with zero React Native imports.
 */
export type BackHandlerCallback = () => boolean | void;

export type BackHandlerOptions = {
  priority?: number;
  enabled?: () => boolean;
};

export const ROUTER_BACK_PRIORITY = -1000;
export const PORTAL_BACK_PRIORITY = 1000;

export function dispatchBackPress(): boolean {
  return false;
}

export function registerBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): () => void {
  void handler;
  void options;
  return () => {};
}

export function useBackHandler(handler: BackHandlerCallback, options?: BackHandlerOptions): void {
  void handler;
  void options;
}

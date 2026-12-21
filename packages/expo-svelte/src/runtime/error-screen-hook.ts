/**
 * Host-agnostic runtime dev error-screen hook.
 * Decouples `src/init.ts` from `src/fabric/hmr.ts` so both Direct Engine and Fabric hosts
 * can register an error surface without a Core -> Fabric dependency.
 */
export type ErrorScreenHandler = (error: unknown, rootTags?: number[]) => boolean;

type RuntimeHooksGlobal = {
  __expoSvelteErrorScreen?: ErrorScreenHandler;
};

const scope = (): RuntimeHooksGlobal => globalThis as RuntimeHooksGlobal;

export function registerErrorScreen(handler: ErrorScreenHandler): void {
  scope().__expoSvelteErrorScreen = handler;
}

export function showRuntimeError(error: unknown, rootTags?: number[]): boolean {
  const registered = scope().__expoSvelteErrorScreen;
  if (registered) return registered(error, rootTags);
  return false;
}

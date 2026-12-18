/**
 * Host-agnostic runtime dev error-screen & HMR remount hooks.
 * Decouples `src/init.ts` and `src/runtime/vite-hmr-client.ts` from `src/fabric/hmr.ts`
 * so both Direct Engine and Fabric hosts can register their own error surface without
 * creating a Core -> Fabric dependency.
 */
export type ErrorScreenHandler = (error: unknown, rootTags?: number[]) => boolean;
export type RemountHandler = () => void;

type RuntimeHooksGlobal = {
  __expoSvelteErrorScreen?: ErrorScreenHandler;
  __expoSvelteRemount?: RemountHandler;
};

const scope = () => globalThis as unknown as RuntimeHooksGlobal;

export function registerErrorScreen(handler: ErrorScreenHandler): void {
  scope().__expoSvelteErrorScreen = handler;
}

export function showRuntimeError(error: unknown, rootTags?: number[]): boolean {
  const registered = scope().__expoSvelteErrorScreen;
  if (registered) return registered(error, rootTags);
  return false;
}

export function registerRemountHook(handler: RemountHandler): void {
  scope().__expoSvelteRemount = handler;
}

export function triggerRuntimeRemount(): boolean {
  const registered = scope().__expoSvelteRemount;
  if (!registered) return false;
  registered();
  return true;
}

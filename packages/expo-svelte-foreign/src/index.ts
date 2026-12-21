/**
 * `@expo-svelte/foreign` — Optional React Native Fabric / third-party native view interop
 * for `expo-svelte`'s Direct Svelte Engine.
 *
 * Call `installForeignAdapter()` once at app startup (or import `@expo-svelte/foreign`) to register
 * the hybrid Fabric island bridge (`FabricForeignSlotAdapter`) with `expo-svelte`.
 */
import { registerForeignSlotAdapterFactory } from "expo-svelte/bridge";
import { createFabricIslandDriver, type ForeignEngineBridgeModule } from "./bridge/fabric-island-driver.ts";
import { FabricForeignSlotAdapter } from "./bridge/foreign-slot-adapter.ts";

let installed = false;

/** Registers the hybrid Fabric foreign-slot adapter with `expo-svelte`'s Direct Engine host. */
export function installForeignAdapter(): void {
  if (installed) return;
  installed = true;
  registerForeignSlotAdapterFactory((engineModule) => {
    const driver = createFabricIslandDriver(engineModule as ForeignEngineBridgeModule | null);
    return driver ? new FabricForeignSlotAdapter(driver) : null;
  });
}

installForeignAdapter();

export * from "./foreign-entry.ts";
export {
  FabricForeignSlotAdapter,
  foreignTouchPassesToParent,
  sanitizeForeignInnerProps,
  type FabricIslandDriver,
} from "./bridge/foreign-slot-adapter.ts";
export { createFabricIslandDriver, type ForeignEngineBridgeModule } from "./bridge/fabric-island-driver.ts";

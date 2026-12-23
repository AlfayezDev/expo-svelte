import { registerForeignSlotAdapterFactory } from "expo-svelte/bridge";
import { createFabricIslandDriver, type ForeignEngineBridgeModule } from "./fabric-island-driver.ts";
import { FabricForeignSlotAdapter } from "./foreign-slot-adapter.ts";

let installed = false;

/** Registers the hybrid Fabric foreign-slot adapter with `expo-svelte`'s Direct Engine host (idempotent). */
export function installForeignAdapter(): void {
  if (installed) return;
  installed = true;
  registerForeignSlotAdapterFactory((engineModule) => {
    const driver = createFabricIslandDriver(engineModule as ForeignEngineBridgeModule | null);
    return driver ? new FabricForeignSlotAdapter(driver) : null;
  });
}

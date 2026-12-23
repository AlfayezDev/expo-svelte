/**
 * `@expo-svelte/foreign` — Optional React Native Fabric / third-party native view interop
 * for `expo-svelte`'s Direct Svelte Engine.
 *
 * Call `installForeignAdapter()` once at app startup (or import `@expo-svelte/foreign`) to register
 * the hybrid Fabric island bridge (`FabricForeignSlotAdapter`) with `expo-svelte`.
 */
import { installForeignAdapter } from "./bridge/install.ts";

installForeignAdapter();

export { installForeignAdapter };
export * from "./foreign-entry.ts";
export {
  FabricForeignSlotAdapter,
  foreignTouchPassesToParent,
  sanitizeForeignInnerProps,
  type FabricIslandDriver,
} from "./bridge/foreign-slot-adapter.ts";
export { createFabricIslandDriver, type ForeignEngineBridgeModule } from "./bridge/fabric-island-driver.ts";

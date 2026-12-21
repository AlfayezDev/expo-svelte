import "./init.ts";
import "./polyfills.ts";
import { createFabricApp, fabricStats, flush, remountSurfaces, showError } from "./runtime/app.ts";
import "./push/load.ts";

export { createFabricApp, fabricStats, flush, remountSurfaces, showError };
export { registerHooks, type MobileHooks } from "./app-hooks.ts";

import "./init.js";
import "./polyfills.js";
import { createFabricApp, fabricStats, flush, remountSurfaces, showError } from "./runtime/app.js";
import "./push/load.js";
export { createFabricApp, fabricStats, flush, remountSurfaces, showError };
export { registerHooks, type MobileHooks } from "./app-hooks.js";

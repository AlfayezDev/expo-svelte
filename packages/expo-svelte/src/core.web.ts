// Web counterpart of `src/core.ts` (`#164`): zero React Native imports, SSR-safe.
export { default as List } from "./components/List.web.svelte";
export { default as Portal } from "./components/Portal.web.svelte";
export { default as PortalHost } from "./components/PortalHost.web.svelte";
export { applyInsets, connectInsets, insets, resetInsets, type Frame, type InsetsEvent, type KeyboardState } from "./insets.web.svelte.ts";

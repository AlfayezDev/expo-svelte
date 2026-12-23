/**
 * `expo-svelte/react`: opt-in React interoperability for `expo-svelte`.
 *
 * - Not bundled or loaded unless imported.
 * - On native (iOS / Android): runs a React 19 reconciler directly on `expo-svelte`'s `NativeNode` tree
 *   (single Yoga layout tree, `<View>`/`<Text>` on `SvelteEngine`, third-party views via `ForeignSplit`,
 *   React Context preserved across interleaved Svelte layouts via portals, and nested React children like
 *   Skia `<Canvas><Group><Circle /></Group></Canvas>` passed directly with no wrapper views).
 * - On web: mounts through `react-dom/client` + `react-dom` portals with the same API.
 */
import { installForeignAdapter } from "../bridge/install.ts";

installForeignAdapter();

export { sveltify } from "./sveltify.ts";
export { default as ReactView } from "./ReactView.svelte";
export type { ReactComponentType, ReactViewProps, Sveltified, SveltifiedComponent, SveltifiedProps } from "./types.ts";

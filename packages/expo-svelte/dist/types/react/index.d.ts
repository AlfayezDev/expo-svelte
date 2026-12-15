/**
 * `expo-svelte/react`: zero-rewrite, opt-in React interoperability for `expo-svelte`.
 *
 * - Zero bundle and boot cost unless imported.
 * - On native (iOS / Android): runs a lightweight React 19 reconciler directly on `expo-svelte`'s
 *   `NativeNode` tree (single Yoga layout tree, zero native code, `<View>`/`<Text>` on `SvelteEngine`,
 *   third-party views via `ForeignSplit`, React Context preserved across interleaved Svelte layouts via portals,
 *   and nested React children like Skia `<Canvas><Group><Circle /></Group></Canvas>` passed directly with no wrapper views).
 * - On web: mounts through `react-dom/client` + `react-dom` portals with the exact same API.
 */
export { sveltify } from "./sveltify.js";
export { default as ReactView } from "./ReactView.svelte";
export type { ReactComponentType, ReactViewProps, Sveltified, SveltifiedComponent, SveltifiedProps } from "./types.js";

// Stands in for SvelteKit's `client/fetcher.js` in the client files this package reuses (`client/remote-functions/*`): SvelteKit 3.5+ imports
// `dev_fetch` from `fetcher.js` to tag dev-mode requests so its browser `window.fetch` warning wrapper ignores them. On native there is no
// browser `window.fetch` wrapper or SSR hydration cache, so `dev_fetch` delegates straight to the native `fetch` shim.
import { fetch } from "../globals.ts";

export function dev_fetch(resource: Parameters<typeof fetch>[0], opts?: Parameters<typeof fetch>[1]): ReturnType<typeof fetch> {
  return fetch(resource, opts);
}

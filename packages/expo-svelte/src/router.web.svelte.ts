import { createSubscriber } from "svelte/reactivity";
import { kitGoto, kitPreloadCode } from "./web-kit-nav.ts";

export type NavigateOptions = {
  replace?: boolean;
  reset?: boolean;
  presentation?: string;
};

export type WebLocation = {
  readonly key: number;
  readonly url: URL;
  readonly params: Record<string, string>;
};

export interface PreparedNavigation {
  readonly ready: Promise<boolean>;
  commit(): void;
  discard(): void;
}

export interface WebRouter {
  readonly scope: string | undefined;
  readonly nested: boolean;
  readonly current: WebLocation;
  readonly entries: readonly WebLocation[];
  readonly selected: string | undefined;
  active(): boolean;
  goto(href: string, options?: NavigateOptions): void;
  replace(href: string): void;
  replaceBase(href: string): void;
  back(): boolean;
  openURL(href: string, options?: NavigateOptions): boolean;
  preload(href: string): Promise<void>;
  prepare(href: string, options?: NavigateOptions): PreparedNavigation;
  select(key: string): void;
  trimKeepAlive(): void;
}

export type WebNavigationAdapter = {
  goto?: (url: string, opts?: { replaceState?: boolean }) => Promise<void> | void;
  preloadCode?: (...urls: string[]) => Promise<void> | void;
};

const SSR_ORIGIN = "https://localhost";
let customAdapter: WebNavigationAdapter | null = null;
let navVersion = 0;
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal callback registry notified imperatively
const listeners = new Set<() => void>();

/** Optional override for custom web routers (tests or non-SvelteKit web apps). */
export function setWebNavigationAdapter(adapter: WebNavigationAdapter | null): void {
  customAdapter = adapter;
}

function notifyLocation(): void {
  navVersion++;
  for (const fn of [...listeners]) fn();
}

function readUrl(): URL {
  if (typeof window === "undefined" || !window.location) return new URL(SSR_ORIGIN);
  try {
    return new URL(window.location.href);
  } catch {
    return new URL(SSR_ORIGIN);
  }
}

const subscribeLocation = createSubscriber((update) => {
  listeners.add(update);
  if (typeof window === "undefined") {
    return () => { listeners.delete(update); };
  }
  const onPop = () => update();
  window.addEventListener("popstate", onPop);
  window.addEventListener("hashchange", onPop);
  return () => {
    listeners.delete(update);
    window.removeEventListener("popstate", onPop);
    window.removeEventListener("hashchange", onPop);
  };
});

function navigate(href: string, replaceState: boolean): void {
  if (typeof window === "undefined") return;
  const gotoFn = customAdapter?.goto ?? kitGoto;
  if (typeof gotoFn === "function") {
    void Promise.resolve(gotoFn(href, { replaceState })).then(() => notifyLocation());
    return;
  }
  const resolved = new URL(href, window.location.href);
  if (resolved.origin !== window.location.origin) {
    window.location.assign(resolved.href);
    return;
  }
  if (replaceState) window.history.replaceState(window.history.state, "", resolved.pathname + resolved.search + resolved.hash);
  else window.history.pushState(null, "", resolved.pathname + resolved.search + resolved.hash);
  notifyLocation();
}

function createWebRouter(scope?: string): WebRouter {
  const location = (): WebLocation => {
    subscribeLocation();
    return { key: navVersion, url: readUrl(), params: {} };
  };
  return {
    scope,
    nested: false,
    get current() { return location(); },
    get entries() { return [location()]; },
    selected: undefined,
    active: () => true,
    goto(href: string, options?: NavigateOptions) {
      navigate(href, Boolean(options?.replace || options?.reset));
    },
    replace(href: string) {
      navigate(href, true);
    },
    replaceBase(href: string) {
      navigate(href, true);
    },
    back(): boolean {
      if (typeof window === "undefined" || !window.history || window.history.length <= 1) return false;
      window.history.back();
      return true;
    },
    openURL(href: string, options?: NavigateOptions): boolean {
      if (typeof window === "undefined") return false;
      navigate(href, Boolean(options?.replace || options?.reset));
      return true;
    },
    async preload(href: string): Promise<void> {
      if (typeof window === "undefined") return;
      const preloadFn = customAdapter?.preloadCode ?? kitPreloadCode;
      if (typeof preloadFn === "function") await preloadFn(href);
    },
    prepare(href: string, options?: NavigateOptions): PreparedNavigation {
      let active = true;
      const ready = (async () => {
        if (!active || typeof window === "undefined") return false;
        const preloadFn = customAdapter?.preloadCode ?? kitPreloadCode;
        if (typeof preloadFn === "function") {
          try { await preloadFn(href); } catch { return false; }
        }
        return active;
      })();
      return {
        ready,
        commit() {
          if (!active) return;
          active = false;
          navigate(href, Boolean(options?.replace || options?.reset));
        },
        discard() {
          active = false;
        },
      };
    },
    select() {},
    trimKeepAlive() {},
  };
}

const defaultRouter = createWebRouter(undefined);

/**
 * Web counterpart of `useRouter(scope?)`: SSR-safe router adapter delegating to SvelteKit's `$app/navigation`
 * when present and falling back to `window.history` otherwise.
 */
export function useRouter(scope?: string): WebRouter {
  return scope === undefined ? defaultRouter : createWebRouter(scope);
}

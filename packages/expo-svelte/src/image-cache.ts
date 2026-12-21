/** Image disk/memory cache helpers routed to `SvelteEngine` (Android) or `SvelteVisual` (iOS), falling back to `ExpoImage` when present. */
import { resolveSourceObject } from "./renderer.ts";

export type NativeImageSource = {
  uri?: string;
  headers?: Record<string, string>;
  width?: number | null;
  height?: number | null;
  scale?: number;
  blurhash?: string;
  thumbhash?: string;
  cacheKey?: string;
  webMaxViewportWidth?: number;
  isAnimated?: boolean;
};

export type NativeImageContentFit = "cover" | "contain" | "fill" | "none" | "scale-down";
export type NativeImageCachePolicy = "memory-disk" | "memory" | "disk" | "none";
export type NativeImageDecodeFormat = "argb" | "rgb" | "argb8888" | "rgb565";
export type NativeImagePrefetchCachePolicy = "memory" | "disk" | "memory-disk";
export type NativeImagePrefetchOptions = {
  cachePolicy?: NativeImagePrefetchCachePolicy;
  headers?: Record<string, string>;
  cacheKey?: string;
};

type SvelteEngineImageModule = {
  prefetchImage?: (
    uri: string,
    headers?: Record<string, string> | null,
    cacheKey?: string | null,
    cachePolicy?: string | null,
  ) => Promise<boolean>;
  clearImageMemoryCache?: () => Promise<boolean>;
  clearImageDiskCache?: () => Promise<boolean>;
};

type FallbackExpoImageModule = {
  prefetch?: (urls: string[], cachePolicy?: string, headers?: Record<string, string>) => Promise<boolean>;
  clearDiskCache?: () => Promise<boolean>;
  clearMemoryCache?: () => Promise<boolean>;
};

function expoModules(): Record<string, unknown> | undefined {
  return (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo?.modules;
}

function svelteEngineModule(): SvelteEngineImageModule | null {
  const mods = expoModules();
  const mod = mods?.SvelteEngine ?? mods?.SvelteDirect ?? mods?.SvelteVisual;
  return mod && typeof mod === "object" ? (mod as SvelteEngineImageModule) : null;
}

function fallbackExpoImageModule(): FallbackExpoImageModule | null {
  const mod = expoModules()?.ExpoImage;
  return mod && typeof mod === "object" ? (mod as FallbackExpoImageModule) : null;
}

/**
 * Prefetches one or more image URLs into the native engine's disk/memory cache.
 * Applies any registered `setImageSourceResolver` to relative URLs.
 */
export async function prefetchImage(
  urls: string | readonly string[],
  options?: NativeImagePrefetchCachePolicy | NativeImagePrefetchOptions,
): Promise<boolean> {
  const list = Array.isArray(urls) ? urls : [urls];
  if (list.length === 0) return true;

  let cachePolicy: NativeImagePrefetchCachePolicy = "memory-disk";
  let explicitHeaders: Record<string, string> | undefined;
  let explicitCacheKey: string | undefined;
  if (typeof options === "string") {
    cachePolicy = options;
  } else if (options) {
    if (options.cachePolicy) cachePolicy = options.cachePolicy;
    if (options.headers) explicitHeaders = options.headers;
    if (options.cacheKey) explicitCacheKey = options.cacheKey;
  }

  const engine = svelteEngineModule();
  if (engine && typeof engine.prefetchImage === "function") {
    let allOk = true;
    for (const raw of list) {
      const mapped = resolveSourceObject(raw);
      const obj = mapped !== null && typeof mapped === "object"
        ? (mapped as { uri?: unknown; headers?: Record<string, string>; cacheKey?: string })
        : null;
      const uri = typeof obj?.uri === "string" ? obj.uri : raw;
      const headers = obj?.headers && explicitHeaders
        ? { ...obj.headers, ...explicitHeaders }
        : (explicitHeaders ?? obj?.headers ?? null);
      const cacheKey = explicitCacheKey ?? (typeof obj?.cacheKey === "string" ? obj.cacheKey : null);
      const ok = Boolean(await engine.prefetchImage(uri, headers, cacheKey, cachePolicy));
      if (!ok) allOk = false;
    }
    return allOk;
  }

  const fallback = fallbackExpoImageModule();
  if (fallback && typeof fallback.prefetch === "function") {
    const resolvedUrls: string[] = [];
    let resolvedHeaders: Record<string, string> | undefined;
    for (const raw of list) {
      const mapped = resolveSourceObject(raw);
      const obj = mapped !== null && typeof mapped === "object"
        ? (mapped as { uri?: unknown; headers?: Record<string, string> })
        : null;
      if (typeof obj?.uri === "string") {
        resolvedUrls.push(obj.uri);
        if (!resolvedHeaders && obj.headers) resolvedHeaders = obj.headers;
      } else {
        resolvedUrls.push(raw);
      }
    }
    const headers = resolvedHeaders && explicitHeaders
      ? { ...resolvedHeaders, ...explicitHeaders }
      : (explicitHeaders ?? resolvedHeaders);
    return Boolean(await fallback.prefetch(resolvedUrls, cachePolicy, headers));
  }
  return false;
}

/** Clears the native engine's in-memory decoded image LRU cache. */
export async function clearImageMemoryCache(): Promise<boolean> {
  const engine = svelteEngineModule();
  if (engine && typeof engine.clearImageMemoryCache === "function") {
    return Boolean(await engine.clearImageMemoryCache());
  }
  const fallback = fallbackExpoImageModule();
  if (fallback && typeof fallback.clearMemoryCache === "function") {
    return Boolean(await fallback.clearMemoryCache());
  }
  return false;
}

/** Clears the native engine's persistent disk image cache. */
export async function clearImageDiskCache(): Promise<boolean> {
  const engine = svelteEngineModule();
  if (engine && typeof engine.clearImageDiskCache === "function") {
    return Boolean(await engine.clearImageDiskCache());
  }
  const fallback = fallbackExpoImageModule();
  if (fallback && typeof fallback.clearDiskCache === "function") {
    return Boolean(await fallback.clearDiskCache());
  }
  return false;
}

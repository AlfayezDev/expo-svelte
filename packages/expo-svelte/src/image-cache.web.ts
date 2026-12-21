/** SSR-safe web counterpart for native `EngineImage` cache helpers. */
import type { NativeImagePrefetchCachePolicy, NativeImagePrefetchOptions } from "./image-cache.ts";

export type {
  NativeImageCachePolicy,
  NativeImageContentFit,
  NativeImageDecodeFormat,
  NativeImagePrefetchCachePolicy,
  NativeImagePrefetchOptions,
  NativeImageSource,
} from "./image-cache.ts";

export async function prefetchImage(
  urls: string | readonly string[],
  options?: NativeImagePrefetchCachePolicy | NativeImagePrefetchOptions,
): Promise<boolean> {
  void urls;
  void options;
  return false;
}

export async function clearImageMemoryCache(): Promise<boolean> {
  return false;
}

export async function clearImageDiskCache(): Promise<boolean> {
  return false;
}

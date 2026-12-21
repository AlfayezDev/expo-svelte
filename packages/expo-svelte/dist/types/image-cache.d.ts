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
/**
 * Prefetches one or more image URLs into the native engine's disk/memory cache.
 * Applies any registered `setImageSourceResolver` to relative URLs.
 */
export declare function prefetchImage(urls: string | readonly string[], options?: NativeImagePrefetchCachePolicy | NativeImagePrefetchOptions): Promise<boolean>;
/** Clears the native engine's in-memory decoded image LRU cache. */
export declare function clearImageMemoryCache(): Promise<boolean>;
/** Clears the native engine's persistent disk image cache. */
export declare function clearImageDiskCache(): Promise<boolean>;

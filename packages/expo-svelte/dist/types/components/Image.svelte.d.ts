import type { ClassProps } from "../classes.js";
import type { ImageProps } from "react-native";
import type { NativeImageCachePolicy, NativeImageContentFit, NativeImageDecodeFormat, NativeImageSource } from "../image-cache.js";
type NativeImageProps = Omit<ImageProps, "source"> & {
    source?: ImageProps["source"] | NativeImageSource | string | null;
    contentFit?: NativeImageContentFit;
    cachePolicy?: NativeImageCachePolicy;
    decodeFormat?: NativeImageDecodeFormat;
    cacheKey?: string;
    recyclingKey?: string | null;
    transition?: number | {
        duration?: number;
    } | null;
    allowDownscaling?: boolean;
} & ClassProps;
declare const Image: import("svelte").Component<NativeImageProps, {}, "">;
type Image = ReturnType<typeof Image>;
export default Image;

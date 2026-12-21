import type { ClassProps } from "../classes.js";
import type { ImageProps, ImageStyle } from "react-native";
import type { GestureProps } from "../gestures/types.js";
import type { UiStyleProp } from "../ui-state-core.js";
import type { NativeImageCachePolicy, NativeImageContentFit, NativeImageDecodeFormat, NativeImageSource } from "../image-cache.js";
type NativeImageProps = Omit<ImageProps, "style" | "source"> & {
    source?: ImageProps["source"] | NativeImageSource | string | null;
    style?: UiStyleProp<ImageStyle, ImageProps["style"]>;
    contentFit?: NativeImageContentFit;
    cachePolicy?: NativeImageCachePolicy;
    decodeFormat?: NativeImageDecodeFormat;
    cacheKey?: string;
    recyclingKey?: string | null;
    transition?: number | {
        duration?: number;
    } | null;
    allowDownscaling?: boolean;
} & GestureProps & ClassProps;
declare const Image: import("svelte").Component<NativeImageProps, {}, "">;
type Image = ReturnType<typeof Image>;
export default Image;

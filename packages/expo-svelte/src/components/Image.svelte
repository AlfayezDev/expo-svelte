<script lang="ts">
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ImageProps } from "react-native";
  import type {
    NativeImageCachePolicy,
    NativeImageContentFit,
    NativeImageDecodeFormat,
    NativeImageSource,
  } from "../image-cache.ts";

  type NativeImageProps = Omit<ImageProps, "source"> & {
    source?: ImageProps["source"] | NativeImageSource | string | null;
    contentFit?: NativeImageContentFit;
    cachePolicy?: NativeImageCachePolicy;
    decodeFormat?: NativeImageDecodeFormat;
    cacheKey?: string;
    recyclingKey?: string | null;
    transition?: number | { duration?: number } | null;
    allowDownscaling?: boolean;
  } & ClassProps;

  let { ...attributes }: NativeImageProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-image nativeProps={resolveProps(attributes)}></native-image>

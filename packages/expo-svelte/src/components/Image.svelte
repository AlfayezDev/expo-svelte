<script lang="ts">
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import type { ImageProps, ImageStyle } from "react-native";
  import type { GestureProps } from "../gestures/types.ts";
  import type { UiStyleProp } from "../ui-state-core.ts";
  import type {
    NativeImageCachePolicy,
    NativeImageContentFit,
    NativeImageDecodeFormat,
    NativeImageSource,
  } from "../image-cache.ts";

  type NativeImageProps = Omit<ImageProps, "style" | "source"> & {
    source?: ImageProps["source"] | NativeImageSource | string | null;
    style?: UiStyleProp<ImageStyle, ImageProps["style"]>;
    contentFit?: NativeImageContentFit;
    cachePolicy?: NativeImageCachePolicy;
    decodeFormat?: NativeImageDecodeFormat;
    cacheKey?: string;
    recyclingKey?: string | null;
    transition?: number | { duration?: number } | null;
    allowDownscaling?: boolean;
  } & GestureProps & ClassProps;

  let { ...attributes }: NativeImageProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-image nativeProps={resolveProps(attributes)}></native-image>

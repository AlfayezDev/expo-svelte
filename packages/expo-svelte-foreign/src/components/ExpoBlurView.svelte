<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "expo-svelte/elements";
  import type { ClassProps } from "expo-svelte/bridge";
  import { createNativeProps } from "expo-svelte/bridge";
  import { expoViewName } from "../foreign/foreign.ts";
  import { Platform } from "expo-svelte/bridge";
  import { androidBlurBorderRadii, blurRadiusStyle } from "../foreign/foreign-blur.ts";
  import { View } from "expo-svelte";
  import type { ViewProps } from "react-native";

  /**
   * The blur of `expo-blur` (its `ExpoBlurView`; the library's own `BlurView` needs no package) as a Svelte component, with that package's props:
   * `intensity` (1 to 100), `tint`, `blurReductionFactor` and `blurMethod` (`experimentalBlurMethod` is its deprecated name) on Android, and `blurTarget`.
   *
   * iOS blurs what is behind the view. On Android `blurMethod="none"` (the default) draws a translucent tint colour, which needs
   * nothing else; the real blur (`dimezisBlurView`, `dimezisBlurViewSdk31Plus`) renders what a `BlurTargetView` holds, so the
   * content to blur goes in a `BlurTargetView` and `blurTarget` is its `ref` (the native view finds the target by its tag; the tag
   * reaches it with the first update after both views exist). The views inside a `BlurTargetView` are mounted by React Native
   * (the target is a foreign view): they draw and lay out as usual and take no JavaScript touch or responder events.
   *
   * The container's corner radii (and `overflow: "hidden"`) go to the native blur view too, as `expo-blur` 58 does, and on Android as its `borderRadii`: the blur is clipped to
   * the container's corners.
   */
  let { tint = "default", intensity = 50, blurReductionFactor = 4, blurMethod, experimentalBlurMethod, blurTarget, style, children, ref, ...attributes }: Omit<ViewProps, "children"> & {
    tint?: string;
    intensity?: number;
    blurReductionFactor?: number;
    blurMethod?: "none" | "dimezisBlurView" | "dimezisBlurViewSdk31Plus";
    /** @deprecated Use `blurMethod`. */
    experimentalBlurMethod?: "none" | "dimezisBlurView" | "dimezisBlurViewSdk31Plus";
    /** The `ref` value of a `BlurTargetView` (its host handle), or its native tag. */
    blurTarget?: { tag: number } | number | null;
    children?: Snippet;
    /** Receives the host handle of the container, or null on unmount. */
    ref?: (handle: unknown) => void;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
  const component = expoViewName("ExpoBlur", "ExpoBlurView");
  const blurTargetId = $derived(typeof blurTarget === "number" ? blurTarget : blurTarget?.tag);
  const fill = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 } as const;
  const radius = $derived(blurRadiusStyle(style));
  const radii = $derived(radius && Platform.OS === "android" ? { borderRadii: androidBlurBorderRadii(radius) } : null);
</script>
<View {...attributes} style={[{ backgroundColor: "transparent" }, style]} {ref}>
  <native-foreign {component} nativeProps={resolveProps({ ...radii, blurTargetId, tint, intensity, blurReductionFactor, blurMethod: blurMethod ?? experimentalBlurMethod ?? "none", style: radius ? [fill, radius] : fill })}></native-foreign>
  {@render children?.()}
</View>

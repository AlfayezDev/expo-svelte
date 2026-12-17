<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "../../elements.d.ts";
  import { mergeClass, type ClassProps } from "../../classes.ts";
  import { createNativeProps } from "../../native-props.ts";
  import { normalizeHtmlSvgProps, svgNativeProps, svgRootName, type SvgRootHandle } from "../../fabric/foreign-svg.ts";
  import { rootRef, type SvgRef } from "./handle.ts";
  import G from "./G.svelte";
  import type { SvgProps } from "react-native-svg";

  /**
   * `react-native-svg`'s `Svg`: the root of a drawing. `width` and `height` (or the style's), `viewBox` and `preserveAspectRatio` size and scale it as the
   * library does; the fill, stroke and font props are inherited by the elements inside. On Android the native view is a foreign view (SPEC.md,
   * "react-native-svg"): everything inside it is mounted by React Native, inside the frame the engine keeps for it. `ref` gets the handle with
   * `toDataURL(callback, options)` and the geometry methods. Touches: `onPress` and the other press handlers are the host's Pressability. On Android a tap on the Svg reaches JavaScript too (the view takes no touch of its
   * own, SPEC.md "Foreign views"), so the `Svg`'s own `onPress` and a `Pressable` around it (an icon-only button) work without `pointerEvents`; a shape's own `onPress` does not run there.
   */
  let { children, ref, nativeHtml, ...props }: Omit<SvgProps, "children"> & ClassProps & {
    children?: Snippet;
    ref?: SvgRef<SvgRootHandle>;
    /** Set by HTML lowering of `<svg>`: normalizes web SVG attributes (`stroke-width`, `class` sizing/color) and inherits `currentColor` from enclosing HTML elements. */
    nativeHtml?: boolean;
    /** A worklet returning native props of the root (`{ bbWidth: 64 }`): Reanimated writes them on the UI thread. */
    animatedProps?: (() => Record<string, unknown>) | ReadonlyArray<() => Record<string, unknown>>;
  } = $props();
  const resolveProps = createNativeProps();
  const hostRef = $derived(rootRef(ref));
  const merged = $derived(mergeClass(props as Record<string, unknown>));
  const prepared = $derived(nativeHtml ? normalizeHtmlSvgProps(merged, true) : merged);
  const parts = $derived(svgNativeProps(prepared, nativeHtml === true));
  const component = svgRootName();
</script>
<native-foreign {component} nativeHtml={nativeHtml} nativeProps={resolveProps({ ...parts.root, ref: hostRef })}><G {...parts.group}>{@render children?.()}</G></native-foreign>

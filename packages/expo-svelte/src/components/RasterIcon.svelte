<script lang="ts" module>
  import type { Component } from "svelte";

  export type RasterIconNode = readonly (readonly [string, Readonly<Record<string, string | number>>])[];

  type SvgFallbackMods = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Svg: Component<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    SvgElement: Component<any>;
  };

  let cachedSvg: SvgFallbackMods | undefined;
  function loadSvgFallback(): SvgFallbackMods {
    if (cachedSvg) return cachedSvg;
    // Lazy synchronous load: apps whose icons all take the `<native-image tintColor>` fast path never initialize `react-native-svg`.
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    const svgMod = require("./svg/Svg.svelte") as { default?: Component<any> } | Component<any>;
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    const elMod = require("./svg/SvgElement.svelte") as { default?: Component<any> } | Component<any>;
    cachedSvg = {
      Svg: typeof svgMod === "function" ? svgMod : svgMod.default!,
      SvgElement: typeof elMod === "function" ? elMod : elMod.default!,
    };
    return cachedSvg;
  }

  function toNumber(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const n = Number(value.trim());
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  }

  function styleProp(style: unknown, key: string): unknown {
    if (Array.isArray(style)) {
      let found: unknown;
      for (let i = 0; i < style.length; i++) {
        const v = styleProp(style[i], key);
        if (v !== undefined) found = v;
      }
      return found;
    }
    if (style !== null && typeof style === "object") return (style as Record<string, unknown>)[key];
    return undefined;
  }

  const RESERVED_PROPS = new Set([
    "asset", "iconNode", "name", "viewBox", "xmlns",
    "defaultWidth", "defaultHeight", "defaultFill", "defaultStroke",
    "defaultStrokeWidth", "defaultStrokeLinecap", "defaultStrokeLinejoin",
    "size", "width", "height", "color", "stroke", "fill",
    "strokeWidth", "stroke-width", "strokeLinecap", "stroke-linecap",
    "strokeLinejoin", "stroke-linejoin", "absoluteStrokeWidth",
    "class", "style", "onclick", "onPress", "animatedProps", "ref", "children",
  ]);
</script>
<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import { classStyle, type ClassValue } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";

  interface Props {
    /** Rasterized `@3x` white-on-transparent PNG asset handle (number from `AssetRegistry` or `{ uri, width, height }`). */
    asset: unknown;
    /** Original static SVG child geometry tuples for automatic `react-native-svg` fallback. */
    iconNode: RasterIconNode;
    name?: string;
    viewBox?: string;
    defaultWidth?: number;
    defaultHeight?: number;
    defaultFill?: string;
    defaultStroke?: string;
    defaultStrokeWidth?: number;
    defaultStrokeLinecap?: string;
    defaultStrokeLinejoin?: string;
    size?: number | string;
    width?: number | string;
    height?: number | string;
    color?: string;
    stroke?: string;
    fill?: string;
    strokeWidth?: number | string;
    "stroke-width"?: number | string;
    strokeLinecap?: string;
    "stroke-linecap"?: string;
    strokeLinejoin?: string;
    "stroke-linejoin"?: string;
    absoluteStrokeWidth?: boolean;
    class?: ClassValue;
    style?: unknown;
    onclick?: (event: unknown) => void;
    onPress?: (event: unknown) => void;
    animatedProps?: unknown;
    ref?: unknown;
    children?: Snippet;
    [key: string]: unknown;
  }

  let {
    asset,
    iconNode,
    name,
    viewBox = "0 0 24 24",
    defaultWidth = 24,
    defaultHeight = 24,
    defaultFill = "none",
    defaultStroke = "currentColor",
    defaultStrokeWidth = 2,
    defaultStrokeLinecap = "round",
    defaultStrokeLinejoin = "round",
    size,
    width,
    height,
    color,
    stroke,
    fill,
    strokeWidth,
    "stroke-width": strokeWidthAttr,
    strokeLinecap,
    "stroke-linecap": strokeLinecapAttr,
    strokeLinejoin,
    "stroke-linejoin": strokeLinejoinAttr,
    absoluteStrokeWidth = false,
    class: cls,
    style,
    onclick,
    onPress,
    animatedProps,
    ref,
    children,
    ...rest
  }: Props = $props();

  const resolvedClass = $derived(cls !== undefined && cls !== null && cls !== "" ? classStyle(cls, style) : undefined);
  const resolvedSizeW = $derived(toNumber(width) ?? toNumber(size) ?? defaultWidth);
  const resolvedSizeH = $derived(toNumber(height) ?? toNumber(size) ?? defaultHeight);

  const rawStrokeWidth = $derived(strokeWidth ?? strokeWidthAttr);
  const cssFill = $derived(styleProp(resolvedClass, "fill"));
  const cssStroke = $derived(styleProp(resolvedClass, "stroke"));
  const cssStrokeWidth = $derived(styleProp(resolvedClass, "strokeWidth"));

  const strokeOnly = $derived(defaultFill.toLowerCase() === "none" && defaultStroke.toLowerCase() !== "none");
  const fillOnly = $derived(defaultStroke.toLowerCase() === "none" && defaultFill.toLowerCase() !== "none");

  const effectiveStrokeWidth = $derived.by(() => {
    const base = toNumber(rawStrokeWidth) ?? toNumber(cssStrokeWidth) ?? defaultStrokeWidth;
    if (absoluteStrokeWidth) return (base * 24) / Math.max(1, resolvedSizeW);
    return base;
  });

  const needsSvgFallback = $derived.by(() => {
    if (children !== undefined || animatedProps !== undefined || ref !== undefined) return true;
    if (Math.abs(effectiveStrokeWidth - defaultStrokeWidth) > 1e-4) return true;
    const cap = strokeLinecap ?? strokeLinecapAttr;
    if (cap !== undefined && cap !== defaultStrokeLinecap) return true;
    const join = strokeLinejoin ?? strokeLinejoinAttr;
    if (join !== undefined && join !== defaultStrokeLinejoin) return true;

    const effFill = fill ?? (typeof cssFill === "string" ? cssFill : undefined);
    const effStroke = stroke ?? (typeof cssStroke === "string" ? cssStroke : undefined);
    if (strokeOnly) {
      // Adding any non-`"none"` fill to a stroke-only icon (e.g. `<Heart fill="#ef4444" />`) requires vector SVG rendering.
      if (effFill !== undefined && effFill.toLowerCase() !== "none") return true;
      if (effStroke !== undefined && effStroke.toLowerCase() === "none") return true;
    } else if (fillOnly) {
      if (effStroke !== undefined && effStroke.toLowerCase() !== "none") return true;
      if (effFill !== undefined && effFill.toLowerCase() === "none") return true;
    } else {
      if (effFill !== undefined && effFill !== defaultFill && effFill !== "currentColor") return true;
      if (effStroke !== undefined && effStroke !== defaultStroke && effStroke !== "currentColor") return true;
    }
    return false;
  });

  const explicitTint = $derived.by(() => {
    if (typeof color === "string" && color !== "" && color !== "currentColor") return color;
    if (strokeOnly) {
      const s = stroke ?? (typeof cssStroke === "string" ? cssStroke : undefined);
      if (typeof s === "string" && s !== "" && s !== "currentColor" && s !== "none") return s;
    } else if (fillOnly) {
      const f = fill ?? (typeof cssFill === "string" ? cssFill : undefined);
      if (typeof f === "string" && f !== "" && f !== "currentColor" && f !== "none") return f;
    }
    return undefined;
  });

  const baseStyle = $derived({ width: resolvedSizeW, height: resolvedSizeH, flexShrink: 0 });
  const pressHandler = $derived(onPress ?? onclick);

  const resolveImageProps = createNativeProps();

  const imageNativeProps = $derived.by(() => {
    const out: Record<string, unknown> = { source: asset, resizeMode: "contain" };
    if (explicitTint !== undefined) out.tintColor = explicitTint;
    if (pressHandler !== undefined) out.onPress = pressHandler;
    let hasLabel = false;
    for (const key in rest) {
      if (RESERVED_PROPS.has(key)) continue;
      if (key === "aria-label" || key === "aria-labelledby" || key === "accessibilityLabel" || key === "alt" || key === "title") hasLabel = true;
      out[key] = rest[key];
    }
    if (!hasLabel && out.accessible === undefined) out.accessible = false;
    return resolveImageProps(out);
  });

  const fallbackMods = $derived(needsSvgFallback ? loadSvgFallback() : undefined);
  const svgFallbackProps = $derived.by(() => {
    if (!needsSvgFallback) return undefined;
    const out: Record<string, unknown> = { ...rest };
    if (cls !== undefined) out.class = cls;
    if (style !== undefined) out.style = style;
    if (color !== undefined) out.color = color;
    if (animatedProps !== undefined) out.animatedProps = animatedProps;
    if (ref !== undefined) out.ref = ref;
    if (pressHandler !== undefined) out.onPress = pressHandler;
    out.viewBox = viewBox;
    out.width = resolvedSizeW;
    out.height = resolvedSizeH;
    out.fill = fill ?? defaultFill;
    out.stroke = stroke ?? (strokeOnly ? (color ?? defaultStroke) : defaultStroke);
    out.strokeWidth = effectiveStrokeWidth;
    out.strokeLinecap = strokeLinecap ?? strokeLinecapAttr ?? defaultStrokeLinecap;
    out.strokeLinejoin = strokeLinejoin ?? strokeLinejoinAttr ?? defaultStrokeLinejoin;
    if (name) out["data-icon"] = name;
    return out;
  });
</script>

{#if needsSvgFallback && fallbackMods && svgFallbackProps}
  {@const SvgComp = fallbackMods.Svg}
  {@const SvgElComp = fallbackMods.SvgElement}
  <SvgComp nativeHtml={true} {...svgFallbackProps}>
    {#each iconNode as [tag, attrs], index (index)}
      <SvgElComp {tag} {...attrs} />
    {/each}
    {@render children?.()}
  </SvgComp>
{:else}
  <native-image
    nativeHtml={true}
    nativeRasterIcon={true}
    nativeBase={baseStyle}
    nativeClass={resolvedClass}
    nativeStyle={style as never}
    nativeProps={imageNativeProps}
  ></native-image>
{/if}

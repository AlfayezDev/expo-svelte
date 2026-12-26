import { parseColorArgb } from "./color-parse.ts";

type Style = Readonly<Record<string, unknown>>;

/**
 * iOS's shadow styles (`shadowColor`, `shadowOffset`, `shadowOpacity`, `shadowRadius`) as the `boxShadow` the engine draws, with React Native's
 * defaults: no opacity is no shadow. A style that has a `boxShadow` keeps it.
 */
export function iosShadowStyle<S extends Style>(style: S): S {
  const { shadowOpacity: opacity, shadowOffset, shadowRadius, shadowColor } = style;
  if (typeof opacity !== "number" || opacity <= 0 || (style.boxShadow !== undefined && style.boxShadow !== null)) return style;
  const offset = (shadowOffset ?? { width: 0, height: -3 }) as { width?: number; height?: number };
  const color = parseColorArgb((shadowColor ?? "#000000") as string | number);
  const alpha = Math.round((color >>> 24) * Math.min(opacity, 1));
  const hex = (value: number, digits: number) => value.toString(16).padStart(digits, "0");
  // A layer's shadow radius is half of a CSS blur.
  const blur = (typeof shadowRadius === "number" ? shadowRadius : 3) * 2;
  return { ...style, boxShadow: `${offset.width ?? 0}px ${offset.height ?? 0}px ${blur}px #${hex(color & 0xffffff, 6)}${hex(alpha, 2)}` };
}

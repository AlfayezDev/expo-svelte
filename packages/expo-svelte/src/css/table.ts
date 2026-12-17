/**
 * The class table: what a CSS file's classes are in React Native styles, written at build time (`css/build.ts` runs Tailwind and
 * `css/convert.ts` converts its output) and read at run time (`css/runtime.ts`). It is plain data, so the generated module
 * (`.expo-svelte/classes.<variant>.ts`) is `export default <ClassTable as JSON>`.
 *
 * A class has one or more rules. A rule applies when its condition holds (`when`), and the style of a class list is the rules of
 * all its classes that apply, merged in `order` (the cascade: a later rule wins), then `dynamic` resolved against the device.
 */

/** Serialized parametrized CSS timing function hydrated at runtime into a Reanimated-compatible easing object with `.normalize()`. */
export type CssEasingSpec =
  | { readonly __easing: "cubicBezier"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
  | { readonly __easing: "steps"; readonly stepsNumber: number; readonly modifier: "jump-start" | "jump-end" | "jump-none" | "jump-both" | "start" | "end" }
  | { readonly __easing: "linear"; readonly points: readonly (number | readonly [number, string])[] };

export type KeyframePropValue =
  | string
  | number
  | CssEasingSpec
  | readonly (string | number | CssEasingSpec | Record<string, string | number>)[];

export type KeyframeBlock = Record<string, KeyframePropValue>;
export type KeyframeMap = Record<string, KeyframeBlock>;

/** A resolved CSS custom property value exported for JS and Reanimated worklets. */
export type CssVarValue = string | number | DynamicValue;

/** Pre-resolved `:root` / `.dark` / `@theme` / `:root[lang="..."]` CSS custom properties. */
export type CssVarTable = {
  light: Record<string, CssVarValue>;
  dark?: Record<string, CssVarValue>;
  lang?: Record<string, { light?: Record<string, CssVarValue>; dark?: Record<string, CssVarValue> }>;
};

/** One entry in a React Native `filter` array (`processFilter.js` / `Filter.h`). */
export type DropShadowFilter = {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly standardDeviation?: number;
  readonly color?: string;
};
export type FilterEntry =
  | { readonly blur: number }
  | { readonly brightness: number }
  | { readonly contrast: number }
  | { readonly grayscale: number }
  | { readonly hueRotate: string | number }
  | { readonly invert: number }
  | { readonly opacity: number }
  | { readonly saturate: number }
  | { readonly sepia: number }
  | { readonly dropShadow: DropShadowFilter };

/** A value a style key takes in React Native: a number (dp), a string (colour/percentage/keyword/keyframe ref), a list, filter entry, or an easing descriptor. */
export type StyleValue = KeyframePropValue | KeyframeMap | FilterEntry | DropShadowFilter | readonly (KeyframePropValue | KeyframeMap | FilterEntry | DropShadowFilter)[];

/** A value only the device knows: an inset of the safe area, a share of the window, a physical hairline multiple, a linear sum of device terms, or a min/max/clamp tree. */
export type DynamicValue =
  | { inset: "top" | "right" | "bottom" | "left"; scale?: number; add?: number }
  | { window: "width" | "height"; scale: number; add?: number }
  | { hairline: number; add?: number }
  | { px: number }
  | { terms: readonly DynamicValue[]; add?: number }
  | { op: "min" | "max" | "clamp"; args: readonly DynamicValue[] };

export type InteractiveState = "active" | "disabled" | "focus" | "focus-within";

/** Own-element `[aria-*]` or `[data-*]` attribute predicate (zero tree walk: evaluated directly on the element's own attributes). */
export type AttrPredicate = {
  name: string;
  /** Expected value (`[aria-expanded="true"]`, `[data-state="open"]`); omitted for presence (`[data-active]`). */
  value?: string;
  /** True for `:not([aria-...])` / `:not([data-...])`. */
  negated?: true;
};

export type ClassCondition = {
  /** The system's appearance (`prefers-color-scheme`, Tailwind's `dark:`, or class-based `.dark`). */
  scheme?: "light" | "dark";
  /** The window's width in dp: `min-width` inclusive, `max-width` exclusive (`width >= 48rem` is `minWidth: 768`, `width < 48rem` is `maxWidth: 768`). */
  minWidth?: number;
  maxWidth?: number;
  /** Tailwind's `ios:` / `android:` custom variants, when the CSS file defines them as `@media (platform: ios)`-like conditions. */
  platform?: "ios" | "android";
  /** The live layout direction (`rtl:` / `ltr:` variants or `[dir="rtl"]` selectors), reactive to `direction.current`. */
  dir?: "ltr" | "rtl";
  /** System reduced-motion preference (`motion-reduce:` → `true`, `motion-safe:` → `false`), reactive to `AccessibilityInfo`. */
  reducedMotion?: boolean;
  /** Active BCP-47 language prefix (`:root[lang="ar"]`, `:lang(ar)`), reactive to `lang.current`. */
  lang?: string;
  /** Interactive element state (`active:`, `disabled:`, `focus:` / `focus-visible:`). */
  state?: InteractiveState;
  /** Negated interactive states (`not-disabled:`, `not-active:`, `not-focus:`). */
  notStates?: readonly InteractiveState[];
  /** Own-element `aria-*` / `data-*` attribute predicates (`aria-invalid:*`, `data-[state=open]:*`, `not-aria-*`, `not-data-*`). */
  attrs?: readonly AttrPredicate[];
};

export type ClassRule = {
  /** Position in the cascade, unique across the table: layer first (theme < base < components < utilities < unlayered), then the CSS order. */
  order: number;
  when?: ClassCondition;
  /**
   * React Native style keys with their resolved values. `null` removes the key from what earlier rules set (`shadow-none` after
   * `shadow-md`, `dark:translate-none`), as a later declaration of the CSS property's initial value would.
   */
  style: Record<string, StyleValue | null>;
  /** Keys whose value depends on the device (safe-area insets, window size). */
  dynamic?: Record<string, DynamicValue>;
  /**
   * Keys whose value is relative to the font size: a unitless `line-height` (Tailwind's `leading-*`, `text-*`'s default leading) and an
   * `em` `letter-spacing` (`tracking-*`). React Native wants dp, so the runtime multiplies each by the merged style's `fontSize` (14 when none).
   */
  fontRelative?: Partial<Record<"lineHeight" | "letterSpacing", number>>;
};

/**
 * CSS has `translate`, `rotate` and `scale` as separate properties; React Native has one `transform` list. A rule writes them as these
 * keys in `style`, and the runtime composes the merged ones into `transform` in CSS's order (translate, rotate, scale), so
 * `translate-x-2 rotate-45` keeps both. Values: dp for the translations, a CSS angle string (`"45deg"`) for the rotations, numbers for scales.
 */
export const TRANSFORM_KEYS = ["transform:translateX", "transform:translateY", "transform:rotate", "transform:rotateX", "transform:rotateY", "transform:scaleX", "transform:scaleY"] as const;

/** Internal Tailwind v4 ring composition slots merged alongside `boxShadow` in `css/runtime.ts`. */
export const RING_KEYS = ["ring:width", "ring:color", "ring:inset", "ring:offsetWidth", "ring:offsetColor"] as const;

/** Internal Tailwind v4 CSS `filter` composition slots merged into React Native's `filter` array. */
export const FILTER_KEYS = [
  "filter:blur",
  "filter:brightness",
  "filter:contrast",
  "filter:grayscale",
  "filter:hueRotate",
  "filter:invert",
  "filter:opacity",
  "filter:saturate",
  "filter:sepia",
  "filter:dropShadow",
  "filter:dropShadowColor",
] as const;

/** Composes internal `filter:*` slots into React Native's `filter` array and removes the slot keys in place. */
export function composeFilterSlots(style: Record<string, unknown>): void {
  const entries: FilterEntry[] = [];
  const dsColorOverride = typeof style["filter:dropShadowColor"] === "string" ? style["filter:dropShadowColor"] : undefined;
  for (let i = 0; i < FILTER_KEYS.length; i++) {
    const key = FILTER_KEYS[i] as string;
    const val = style[key];
    delete style[key];
    if (val === undefined || val === null || key === "filter:dropShadowColor") continue;
    if (key === "filter:dropShadow") {
      const shadows = (Array.isArray(val) ? val : [val]) as DropShadowFilter[];
      for (let j = 0; j < shadows.length; j++) {
        const s = shadows[j] as DropShadowFilter;
        entries.push({
          dropShadow: dsColorOverride !== undefined ? { ...s, color: dsColorOverride } : s,
        });
      }
    } else if (typeof val === "number" || typeof val === "string") {
      entries.push({ [key.slice("filter:".length)]: val } as FilterEntry);
    }
  }
  if (entries.length > 0) {
    style.filter = [...entries, ...(Array.isArray(style.filter) ? (style.filter as FilterEntry[]) : [])];
  }
}

export type ClassTable = {
  version: 1;
  /** By class name as written in markup (`p-4`, `md:p-10`, `bg-sky-500/50`, `card`): unescaped. */
  classes: Record<string, readonly ClassRule[]>;
  /** Deduplicated `@keyframes` definitions referenced by `animationName: "@kf:<name>"`. Absent when empty. */
  keyframes?: Record<string, KeyframeMap>;
  /** Resolved `:root` / `.dark` / `@theme` / `:root[lang="..."]` CSS custom properties (`cssVar` / `cssVarShared`). Absent when empty. */
  vars?: CssVarTable;
  /** Optional `@font-face` `unicode-range` specs keyed by font-family name for script-based multi-font fallbacks. Absent when empty. */
  fontRanges?: Record<string, string>;
  /**
   * The classes the source mentions that the converter could not express (`hover:bg-sky-600`, `grid`, `transition`), each with a one-line reason; they are
   * not in `classes`. The runtime reads it when a class that has no rules is used, so the warning says why. Absent when there are none.
   */
  unsupported?: Record<string, string>;
};

/** What the converter could not express, for a build-time warning: the class, the CSS property and why. */
export type Unsupported = { className: string; property: string; reason: string };

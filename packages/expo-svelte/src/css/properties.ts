/**
 * CSS declarations to React Native style keys. Every shorthand is written as its longhand keys (`padding: 16px` is the four sides,
 * `inset`, `gap`, `border-radius`, `border-width` and `border-color` likewise): a style is merged key by key in cascade order, and
 * React Native itself would rank `paddingLeft` above `paddingHorizontal` above `padding` whatever the order of the CSS, so only
 * longhands keep `p-4 px-2` and `px-2 p-4` the way the cascade says.
 */
import { colorAlpha, convertColor } from "./color.ts";
import { splitTop } from "./parse.ts";
import { FILTER_KEYS, type CssEasingSpec, type DropShadowFilter, type DynamicValue, type FilterEntry, type StyleValue, TRANSFORM_KEYS } from "./table.ts";
import { clean, evaluate, evaluateLength, type Quantity, soleVar, substituteVars, toAngle, toLength, toNumber, type VarLookup } from "./values.ts";

export type Env = { remPx: number; lookup: VarLookup; inKeyframe?: boolean; hasKeyframe?: (name: string) => boolean };
export type Result = {
  /** `null` is a reset: the key a declaration of the property's initial value (`shadow-none`, `translate-none`) takes away from earlier rules. */
  style: Record<string, StyleValue | null>;
  dynamic: Record<string, DynamicValue>;
  fontRelative: Partial<Record<"lineHeight" | "letterSpacing", number>>;
};
export type Report = (property: string, reason: string) => void;

export const emptyResult = (): Result => ({ style: {}, dynamic: {}, fontRelative: {} });
export const isEmptyResult = (result: Result) => Object.keys(result.style).length + Object.keys(result.dynamic).length + Object.keys(result.fontRelative).length === 0;

/** An entry of a lookup table the CSS did not name by accident: a property called `constructor` is not `Object`'s. */
function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

type LengthOptions = { percent?: boolean; keywords?: Record<string, number | string | null> };

/** What a handler works with: the declaration's property (for reports), the environment and the result it writes to. */
class Declaration {
  // Fields, not parameter properties: Node strips the types of a file it loads itself (the transformer from the sources, `lower-html.ts` through `inline.ts`) and does not do those.
  readonly property: string;
  readonly env: Env;
  readonly out: Result;
  private readonly report: Report;

  constructor(property: string, env: Env, out: Result, report: Report) {
    this.property = property;
    this.env = env;
    this.out = out;
    this.report = report;
  }

  fail(reason: string): void {
    this.report(this.property, reason);
  }

  // A later declaration of the same key replaces an earlier one, whichever of the three places the earlier one put it in.
  set(key: string, value: StyleValue | null): void {
    delete this.out.dynamic[key];
    if (key === "lineHeight" || key === "letterSpacing") delete this.out.fontRelative[key];
    this.out.style[key] = value;
  }

  setDynamic(key: string, value: DynamicValue): void {
    delete this.out.style[key];
    this.out.dynamic[key] = value;
  }

  setRelative(key: "lineHeight" | "letterSpacing", value: number): void {
    delete this.out.style[key];
    this.out.fontRelative[key] = value;
  }

  /** Writes a length to `key`: dp, a percentage string, a keyword (`null` for one that resets the key), or a dynamic value. Returns false (after reporting) when it is none of them. */
  length(key: string, text: string, options: LengthOptions = {}): boolean {
    const keyword = options.keywords === undefined ? undefined : own(options.keywords, text.trim().toLowerCase());
    if (keyword !== undefined) {
      this.set(key, keyword);
      return true;
    }
    // A word that is not a keyword of this property (`fit-content`, `none`, `max-content`) has no React Native equivalent.
    if (/^[a-z][a-z-]*$/i.test(text.trim()) && !/^(infinity|pi|e|hairline)$/i.test(text.trim())) return this.bad(`${text} has no React Native equivalent`);
    const length = evaluateLength(text, this.env.remPx, { percent: options.percent === true });
    if ("error" in length) return this.bad(`${text}: ${length.error}`);
    if ("dynamic" in length) this.setDynamic(key, length.dynamic);
    else this.set(key, length.value);
    return true;
  }

  number(key: string, text: string, options: { percent?: boolean } = {}): boolean {
    const evaluated = evaluate(text, this.env.remPx);
    if ("error" in evaluated) return this.bad(evaluated.error);
    const number = toNumber(evaluated.q, options);
    if ("error" in number) return this.bad(`${text} is not a number`);
    this.set(key, number.value);
    return true;
  }

  color(keys: string[], text: string, options: { allowCurrentColor?: boolean } = {}): boolean {
    const color = convertColor(text, options);
    if ("error" in color) return this.bad(color.error);
    for (const key of keys) this.set(key, color.color);
    return true;
  }

  keyword(key: string, text: string, map: Record<string, string>): boolean {
    const value = own(map, text.trim().toLowerCase());
    if (value === undefined) return this.bad(`${text} has no React Native equivalent`);
    this.set(key, value);
    return true;
  }

  quantity(text: string): Quantity | null {
    const evaluated = evaluate(text, this.env.remPx);
    if ("error" in evaluated) {
      this.bad(evaluated.error);
      return null;
    }
    return evaluated.q;
  }

  private bad(reason: string): false {
    this.fail(reason);
    return false;
  }
}

type Handler = (d: Declaration, text: string) => void;

/** A keyword map where each word is its own value. */
const same = (...words: string[]): Record<string, string> => Object.fromEntries(words.map((word) => [word, word]));

// --- Shorthand helpers -------------------------------------------------------------------------------------------------------

/** One to four values around a box: `[top, right, bottom, left]`. */
function around(parts: string[]): [string, string, string, string] | null {
  const [a, b, c, d] = parts;
  if (a === undefined || parts.length > 4) return null;
  if (b === undefined) return [a, a, a, a];
  if (c === undefined) return [a, b, a, b];
  if (d === undefined) return [a, b, c, b];
  return [a, b, c, d];
}

function pair(parts: string[]): [string, string] | null {
  const [a, b] = parts;
  if (a === undefined || parts.length > 2) return null;
  return [a, b ?? a];
}

/** A handler that writes one to four values to `keys` (top, right, bottom, left) through `write`. */
function edges(keys: readonly [string, string, string, string], write: (d: Declaration, key: string, text: string) => void): Handler {
  return (d, text) => {
    const values = around(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one to four values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i] as string);
  };
}

function twoEdges(keys: readonly [string, string], write: (d: Declaration, key: string, text: string) => void): Handler {
  return (d, text) => {
    const values = pair(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one or two values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i] as string);
  };
}

function one(key: string, write: (d: Declaration, key: string, text: string) => void): Handler {
  return (d, text) => write(d, key, text);
}

const spacing = (d: Declaration, key: string, text: string) => d.length(key, text, { percent: true });
const margin = (d: Declaration, key: string, text: string) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
const sizing = (d: Declaration, key: string, text: string) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
const maxSizing = (d: Declaration, key: string, text: string) => d.length(key, text, { percent: true, keywords: { auto: "auto", none: null } });
const borderWidth = (d: Declaration, key: string, text: string) => d.length(key, text, { keywords: { thin: 1, medium: 3, thick: 5 } });
const borderColor = (d: Declaration, key: string, text: string) => void d.color([key], text);
const radius = (d: Declaration, key: string, text: string) => {
  // `rounded-full` is `calc(infinity * 1px)` (or a huge px count): the usual React Native answer is a radius larger than any view.
  const q = d.quantity(text);
  if (q === null) return;
  const px = q.px ?? 0;
  if (Object.keys(q).length === 1 && "px" in q && px > 1e6) d.set(key, 9999);
  else d.length(key, text, { percent: true });
};

const SIDE_KEYS = (prefix: string, suffix = "") => [`${prefix}Top${suffix}`, `${prefix}Right${suffix}`, `${prefix}Bottom${suffix}`, `${prefix}Left${suffix}`] as const;

/** `padding`, `margin`, `border-width`, `border-color`, `inset` families: the physical sides, plus the logical ones React Native has (`Start`/`End`). */
function boxFamily(
  prefix: string,
  cssPrefix: string,
  suffix: string,
  cssSuffix: string,
  write: (d: Declaration, key: string, text: string) => void,
  handlers: Record<string, Handler>,
): void {
  const [top, right, bottom, left] = SIDE_KEYS(prefix, suffix);
  const sides = [top, right, bottom, left] as const;
  handlers[`${cssPrefix}${cssSuffix}`] = edges(sides, write);
  for (const [name, key] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]] as const) handlers[`${cssPrefix}-${name}${cssSuffix}`] = one(key, write);
  handlers[`${cssPrefix}-inline${cssSuffix}`] = twoEdges([left, right], write);
  handlers[`${cssPrefix}-block${cssSuffix}`] = twoEdges([top, bottom], write);
  handlers[`${cssPrefix}-inline-start${cssSuffix}`] = one(`${prefix}Start${suffix}`, write);
  handlers[`${cssPrefix}-inline-end${cssSuffix}`] = one(`${prefix}End${suffix}`, write);
  handlers[`${cssPrefix}-block-start${cssSuffix}`] = one(top, write);
  handlers[`${cssPrefix}-block-end${cssSuffix}`] = one(bottom, write);
}

// --- Handlers ----------------------------------------------------------------------------------------------------------------

const handlers: Record<string, Handler> = {};
boxFamily("padding", "padding", "", "", spacing, handlers);
boxFamily("margin", "margin", "", "", margin, handlers);
boxFamily("border", "border", "Width", "-width", borderWidth, handlers);
boxFamily("border", "border", "Color", "-color", borderColor, handlers);

// `inset` and `top`/`right`/`bottom`/`left` write the position keys, which have no prefix.
{
  const keys = ["top", "right", "bottom", "left"] as const;
  handlers.inset = edges(keys, sizing);
  for (const key of keys) handlers[key] = one(key, sizing);
  handlers["inset-inline"] = twoEdges(["left", "right"], sizing);
  handlers["inset-block"] = twoEdges(["top", "bottom"], sizing);
  handlers["inset-inline-start"] = one("start", sizing);
  handlers["inset-inline-end"] = one("end", sizing);
  handlers["inset-block-start"] = one("top", sizing);
  handlers["inset-block-end"] = one("bottom", sizing);
}

for (const [property, key] of [["width", "width"], ["height", "height"], ["min-width", "minWidth"], ["min-height", "minHeight"]] as const) {
  handlers[property] = one(key, sizing);
}
// `max-w-none` is the initial value: it takes a max width away.
handlers["max-width"] = one("maxWidth", maxSizing);
handlers["max-height"] = one("maxHeight", maxSizing);

// Corners, in `border-radius` order: top-left, top-right, bottom-right, bottom-left.
handlers["border-radius"] = (d, text) => {
  if (text.includes("/")) return d.fail("elliptical radii (a / b) are not supported");
  const values = around(splitTop(text, " "));
  if (values === null) return d.fail(`${text} is not one to four values`);
  const keys = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
  // `around` returns the values by position (top, right, bottom, left), which for corners are top-left, top-right, bottom-right, bottom-left.
  for (const [i, key] of keys.entries()) radius(d, key, values[i] as string);
};
for (const [property, key] of [
  ["border-top-left-radius", "borderTopLeftRadius"],
  ["border-top-right-radius", "borderTopRightRadius"],
  ["border-bottom-right-radius", "borderBottomRightRadius"],
  ["border-bottom-left-radius", "borderBottomLeftRadius"],
  ["border-start-start-radius", "borderStartStartRadius"],
  ["border-start-end-radius", "borderStartEndRadius"],
  ["border-end-start-radius", "borderEndStartRadius"],
  ["border-end-end-radius", "borderEndEndRadius"],
] as const) {
  handlers[property] = (d, text) => {
    if (splitTop(text, " ").length > 1) return d.fail("elliptical radii (two values) are not supported");
    radius(d, key, text);
  };
}

/** `border-style: none`: no border is drawn, which is no style and a width of 0 on every side (what the style does to the width in CSS). */
function noBorder(d: Declaration): void {
  d.set("borderStyle", null);
  for (const key of SIDE_KEYS("border", "Width")) d.set(key, 0);
}

handlers["border-style"] = (d, text) => {
  const values = splitTop(text, " ");
  if (values.some((value) => value !== values[0])) return d.fail("a different border style per side is not supported");
  if (values[0] === "none" || values[0] === "hidden") return noBorder(d);
  d.keyword("borderStyle", values[0] ?? "", same("solid", "dashed", "dotted"));
};
for (const side of ["top", "right", "bottom", "left", "inline", "block", "inline-start", "inline-end", "block-start", "block-end"]) {
  handlers[`border-${side}-style`] = (d) => d.fail("a border style per side is not supported (React Native has one borderStyle)");
}

/** `border`, `border-top`...: width, style and color in any order. */
function borderShorthand(widthKeys: readonly string[], colorKeys: readonly string[]): Handler {
  return (d, text) => {
    for (const part of splitTop(text, " ")) {
      const word = part.toLowerCase();
      if (word === "solid" || word === "dashed" || word === "dotted") d.set("borderStyle", word);
      else if (word === "none" || word === "hidden") {
        d.set("borderStyle", null);
        for (const key of widthKeys) d.set(key, 0);
      }
      else if (["double", "groove", "ridge", "inset", "outset"].includes(word)) d.fail(`border style ${word} is not supported`);
      else if (["thin", "medium", "thick"].includes(word) || "q" in evaluate(part, d.env.remPx)) for (const key of widthKeys) borderWidth(d, key, part);
      else d.color([...colorKeys], part);
    }
  };
}
handlers.border = borderShorthand(SIDE_KEYS("border", "Width"), SIDE_KEYS("border", "Color"));
for (const side of ["Top", "Right", "Bottom", "Left"]) handlers[`border-${side.toLowerCase()}`] = borderShorthand([`border${side}Width`], [`border${side}Color`]);
handlers["border-inline"] = borderShorthand(["borderLeftWidth", "borderRightWidth"], ["borderLeftColor", "borderRightColor"]);
handlers["border-block"] = borderShorthand(["borderTopWidth", "borderBottomWidth"], ["borderTopColor", "borderBottomColor"]);

// Colors and native linear gradients.
handlers["background-color"] = (d, text) => void d.color(["backgroundColor"], text);
handlers["background-image"] = (d, text) => {
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === "none") {
    d.set("backgroundImage", null);
    return;
  }
  if (/^linear-gradient\(/i.test(trimmed)) {
    d.set("backgroundImage", trimmed);
    return;
  }
  d.fail("only linear-gradient() or none is supported for background-image");
};
handlers.color = (d, text) => void d.color(["color"], text);
// Internal pseudo-property emitted by `convert.ts` for `::placeholder { color: ... }`: peeled off by `fabric/host.ts` onto `TextInput`'s `placeholderTextColor` prop.
handlers["placeholder-text-color"] = (d, text) => void d.color(["placeholderTextColor"], text);
handlers.background = (d, text) => {
  const trimmed = text.trim();
  if (/^linear-gradient\(/i.test(trimmed)) {
    d.set("backgroundImage", trimmed);
    return;
  }
  if (splitTop(text, " ").length > 1 || /^(url|radial-gradient|conic-gradient)\(/i.test(trimmed)) return d.fail("only a background color or linear-gradient() is supported");
  d.color(["backgroundColor"], text);
};

// Layout.
handlers.display = (d, text) => {
  // React Native lays everything out as flex, so `block`, `inline` and `inline-block` are `flex` (what `md:block` needs to undo `hidden`); there is no grid or table. What the author wrote
  // goes with it as `htmlDisplay`, which the native view does not know and the host reads: a `div class="block"` holds a line of text, and a `div class="flex"` holds items (`fabric/html-flow.ts`).
  // `-webkit-box` is emitted by Tailwind's `line-clamp-*` utility alongside `-webkit-line-clamp` and maps to block flow on native.
  const word = text.trim().toLowerCase();
  if (word === "-webkit-box") {
    d.set("display", "flex");
    d.set("htmlDisplay", "block");
    return;
  }
  if (d.keyword("display", text, { flex: "flex", "inline-flex": "flex", grid: "flex", "inline-grid": "flex", block: "flex", "inline-block": "flex", inline: "flex", "flow-root": "flex", none: "none", contents: "contents" })) d.set("htmlDisplay", word);
};
handlers.position = (d, text) => void d.keyword("position", text, same("absolute", "relative", "static"));
// The direction of the box's text and of its children's start and end (`margin-inline-start`, a row's start): React Native's `direction`.
handlers.direction = (d, text) => void d.keyword("direction", text, same("ltr", "rtl"));
handlers["z-index"] = (d, text) => (text.trim() === "auto" ? d.set("zIndex", null) : void d.number("zIndex", text));
handlers.overflow = (d, text) => {
  const values = splitTop(text, " ");
  if (values.length > 1 && values[0] !== values[1]) return d.fail("a different overflow per axis is not supported");
  d.keyword("overflow", values[0] ?? "", { visible: "visible", hidden: "hidden", clip: "hidden", scroll: "scroll", auto: "scroll" });
};
// CSS `object-fit` (`object-cover`, `object-contain`, `object-fill`, `object-none`, `object-scale-down`) maps to
// React Native `resizeMode` on `<native-image>` and `contentFit` on `<ExpoImage>`.
handlers["object-fit"] = (d, text) =>
  void d.keyword("resizeMode", text, { cover: "cover", contain: "contain", fill: "stretch", none: "center", "scale-down": "center" });
handlers.opacity = (d, text) => void d.number("opacity", text, { percent: true });
handlers["flex-direction"] = (d, text) => void d.keyword("flexDirection", text, same("row", "row-reverse", "column", "column-reverse"));
handlers["flex-wrap"] = (d, text) => void d.keyword("flexWrap", text, same("wrap", "nowrap", "wrap-reverse"));
handlers["flex-grow"] = (d, text) => void d.number("flexGrow", text);
handlers["flex-shrink"] = (d, text) => void d.number("flexShrink", text);
handlers["flex-basis"] = (d, text) => void d.length("flexBasis", text, { percent: true, keywords: { auto: "auto" } });
handlers.flex = (d, text) => {
  const word = text.trim().toLowerCase();
  const presets: Record<string, [number, number, string]> = { none: [0, 0, "auto"], auto: [1, 1, "auto"], initial: [0, 1, "auto"] };
  const preset = own(presets, word);
  if (preset !== undefined) {
    d.set("flexGrow", preset[0]);
    d.set("flexShrink", preset[1]);
    d.set("flexBasis", preset[2]);
    return;
  }
  // `flex: <grow> [<shrink>] [<basis>]`: numbers first, then the basis; a lone length or percentage is a basis (`flex: 50%`), and the basis defaults to 0.
  const parts = splitTop(text, " ");
  const isFactor = (part: string) => /^[+-]?(\d+\.?\d*|\.\d+)$/.test(part) || /^calc\(\s*[\d.\s*/+-]+\)$/.test(part);
  const factors: string[] = [];
  while (parts.length > 0 && factors.length < 2 && isFactor(parts[0] as string)) factors.push(parts.shift() as string);
  if (parts.length > 1) return d.fail(`${text} is not a flex shorthand`);
  d.number("flexGrow", factors[0] ?? "1");
  d.number("flexShrink", factors[1] ?? "1");
  if (parts[0] === undefined) return d.set("flexBasis", 0);
  d.length("flexBasis", parts[0], { percent: true, keywords: { auto: "auto" } });
  // `flex: 1` is basis `0%`, which in React Native's own `flex: 1` is a basis of 0.
  if (d.out.style.flexBasis === "0%") d.set("flexBasis", 0);
};

handlers["align-items"] = (d, text) => void d.keyword("alignItems", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", baseline: "baseline" });
handlers["align-self"] = (d, text) => void d.keyword("alignSelf", text, { auto: "auto", "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", baseline: "baseline" });
handlers["align-content"] = (d, text) => {
  d.keyword("alignContent", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
};
handlers["justify-content"] = (d, text) => {
  d.keyword("justifyContent", text, { "flex-start": "flex-start", start: "flex-start", normal: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
};
// CSS Grid subset: single-column `grid gap-*`, equal-column `grid-cols-1..24`, `col-span-*` / `col-span-full`, and `place-items` / `place-content`.
const PLACE_ITEM_MAP: Record<string, string> = { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", baseline: "baseline" };
const PLACE_CONTENT_MAP: Record<string, string> = { "flex-start": "flex-start", start: "flex-start", normal: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" };
handlers["place-items"] = (d, text) => {
  const parts = splitTop(text.toLowerCase(), " ");
  if (parts.length < 1 || parts.length > 2) return d.fail(`place-items: ${text} has no React Native equivalent`);
  const align = own(PLACE_ITEM_MAP, parts[0] as string);
  const justify = parts[1] !== undefined ? own(PLACE_ITEM_MAP, parts[1]) : align;
  if (align === undefined || justify === undefined) return d.fail(`place-items: ${text} has no React Native equivalent`);
  d.set("alignItems", align);
};
handlers["place-content"] = (d, text) => {
  const parts = splitTop(text.toLowerCase(), " ");
  if (parts.length < 1 || parts.length > 2) return d.fail(`place-content: ${text} has no React Native equivalent`);
  const align = own(PLACE_CONTENT_MAP, parts[0] as string);
  const justify = parts[1] !== undefined ? own(PLACE_CONTENT_MAP, parts[1]) : align;
  if (align === undefined || justify === undefined) return d.fail(`place-content: ${text} has no React Native equivalent`);
  d.set("alignContent", align);
  d.set("justifyContent", justify === "stretch" ? "flex-start" : justify);
};
handlers["grid-template-columns"] = (d, text) => {
  const normalized = text.trim().toLowerCase();
  if (normalized === "none") return d.set("gridCols", null);
  const rep = /^repeat\(\s*(\d+)\s*,\s*(?:minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)|1fr)\s*\)$/.exec(normalized);
  if (rep !== null) {
    const count = Number(rep[1]);
    if (count >= 1 && count <= 24) return d.set("gridCols", count);
  }
  const tracks = splitTop(normalized, " ");
  if (tracks.length >= 1 && tracks.length <= 24 && tracks.every((t) => t === "1fr" || /^minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)$/.test(t))) {
    return d.set("gridCols", tracks.length);
  }
  return d.fail(`grid-template-columns: ${text} is not supported (only equal-column repeat(N, minmax(0, 1fr)) or 1fr tracks)`);
};
handlers["grid-column"] = (d, text) => {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (normalized === "auto") return d.set("gridColSpan", null);
  if (normalized === "1 / -1") return d.set("gridColSpan", -1);
  const span = /^span (\d+)(?: \/ span \1)?$/.exec(normalized);
  if (span !== null) {
    const count = Number(span[1]);
    if (count >= 1 && count <= 24) return d.set("gridColSpan", count);
  }
  return d.fail(`grid-column: ${text} is not supported (only span N and 1 / -1)`);
};
handlers.gap = (d, text) => {
  const values = pair(splitTop(text, " "));
  if (values === null) return d.fail(`${text} is not one or two values`);
  d.length("rowGap", values[0]);
  d.length("columnGap", values[1]);
};
handlers["row-gap"] = (d, text) => void d.length("rowGap", text);
handlers["column-gap"] = (d, text) => void d.length("columnGap", text);
handlers["aspect-ratio"] = (d, text) => {
  if (text.trim() === "auto") return d.set("aspectRatio", null);
  const [a, b, extra] = text.split("/");
  if (extra !== undefined || a?.trim() === "auto") return d.fail(`${text} has no React Native equivalent`);
  const ratio = (part: string) => {
    const q = d.quantity(part);
    const n = q === null ? null : toNumber(q);
    return n === null || "error" in n ? null : n.value;
  };
  const numerator = ratio(a ?? "");
  const denominator = b === undefined ? 1 : ratio(b);
  if (numerator === null || denominator === null || denominator === 0) return d.fail(`${text} is not a ratio`);
  d.set("aspectRatio", numerator / denominator);
};

// Text.
handlers["font-size"] = (d, text) => void d.length("fontSize", text);
handlers["font-weight"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "normal") return d.set("fontWeight", "400");
  if (word === "bold") return d.set("fontWeight", "700");
  const q = d.quantity(text);
  const n = q === null ? null : toNumber(q);
  if (n === null || "error" in n) return d.fail(`font-weight ${text} is not a number`);
  d.set("fontWeight", String(n.value));
};
handlers["font-style"] = (d, text) => void d.keyword("fontStyle", text, { normal: "normal", italic: "italic", oblique: "italic" });
const FONT_ALIASES: Record<string, string> = {
  "ui-monospace": "monospace",
  monospace: "monospace",
  "ui-serif": "serif",
  serif: "serif",
  "ui-sans-serif": "System",
  "sans-serif": "System",
  "ui-rounded": "System",
  "system-ui": "System",
  "-apple-system": "System",
  blinkmacsystemfont: "System",
};
const GENERIC_FONTS = new Set([
  "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "ui-rounded",
  "-apple-system", "blinkmacsystemfont", "emoji", "math", "fangsong",
]);

handlers["font-family"] = (d, text) => {
  const parts = splitTop(text, ",")
    .map((p) => p.replace(/^["']|["']$/g, "").trim())
    .filter((p) => p !== "");
  const first = parts[0];
  if (first === undefined) return d.fail("empty font-family");
  // Generic/system-first stacks (`font-sans`, `font-mono`, `font-serif`) collapse to the single native alias.
  const aliased = own(FONT_ALIASES, first.toLowerCase());
  if (aliased !== undefined) {
    d.set("fontFamily", aliased);
    return;
  }
  // Custom font stack: preserve ordered non-generic fallback fonts (`"Inter", "IBM Plex Sans Arabic", sans-serif` -> `"Inter, IBM Plex Sans Arabic"`).
  const custom: string[] = [];
  for (const part of parts) {
    if (GENERIC_FONTS.has(part.toLowerCase())) continue;
    if (!custom.includes(part)) custom.push(part);
  }
  d.set("fontFamily", custom.length > 1 ? custom.join(", ") : (custom[0] ?? first));
};
handlers["line-height"] = (d, text) => {
  // `normal` is the font's own spacing: React Native's default, so the key is taken away.
  if (text.trim().toLowerCase() === "normal") return d.set("lineHeight", null);
  const q = d.quantity(text);
  if (q === null) return;
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  // A factor of the font size (`1.5`, `1.5em`, `150%`) is resolved at run time against the merged fontSize; a length is dp.
  if (dims.length === 1 && dims[0] === "") d.setRelative("lineHeight", clean(q[""] as number));
  else if (dims.length === 1 && dims[0] === "em") d.setRelative("lineHeight", clean(q.em as number));
  else if (dims.length === 1 && dims[0] === "%") d.setRelative("lineHeight", clean((q["%"] as number) / 100));
  else d.length("lineHeight", text);
};
handlers["letter-spacing"] = (d, text) => {
  if (text.trim().toLowerCase() === "normal") return d.set("letterSpacing", 0);
  const q = d.quantity(text);
  if (q === null) return;
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.length === 1 && dims[0] === "em") d.setRelative("letterSpacing", clean(q.em as number));
  else d.length("letterSpacing", text);
};
handlers["text-align"] = (d, text) => void d.keyword("textAlign", text, { left: "left", right: "right", center: "center", justify: "justify", start: "auto" });
handlers["text-transform"] = (d, text) => void d.keyword("textTransform", text, same("none", "uppercase", "lowercase", "capitalize"));
const decorationLine: Handler = (d, text) => {
  const words = splitTop(text.toLowerCase(), " ");
  if (words.some((word) => !["underline", "line-through", "none"].includes(word))) return d.fail(`${text} is not supported (underline, line-through and none are)`);
  d.set("textDecorationLine", words.join(" "));
};
handlers["text-decoration-line"] = decorationLine;
handlers["text-decoration"] = (d, text) => {
  if (splitTop(text, " ").length > 1) return d.fail("only the decoration line is supported in text-decoration");
  decorationLine(d, text);
};
// Single-line truncation (`truncate`: `white-space: nowrap; text-overflow: ellipsis`) and multi-line clamping (`line-clamp-N`: `-webkit-line-clamp: N`).
// Peeled off by `fabric/host.ts` onto `RCTText`'s `numberOfLines` / `ellipsizeMode` props.
handlers["white-space"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "nowrap") d.set("numberOfLines", 1);
  else if (word === "normal") d.set("numberOfLines", null);
  else d.fail(`white-space: ${text} has no React Native equivalent`);
};
handlers["text-overflow"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "ellipsis") d.set("ellipsizeMode", "tail");
  else if (word === "clip") d.set("ellipsizeMode", "clip");
  else d.fail(`text-overflow: ${text} has no React Native equivalent`);
};
handlers["-webkit-line-clamp"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "none" || word === "unset") return d.set("numberOfLines", null);
  const n = Number(word);
  if (!Number.isInteger(n) || n < 1) return d.fail(`-webkit-line-clamp: ${text} is not a positive integer`);
  d.set("numberOfLines", n);
  d.set("ellipsizeMode", "tail");
};
handlers["-webkit-box-orient"] = (d, text) => {
  // Tailwind's `line-clamp-*` emits `-webkit-box-orient: vertical` and `line-clamp-none` emits `horizontal` (both no-ops alongside `-webkit-line-clamp`).
  const word = text.trim().toLowerCase();
  if (word !== "vertical" && word !== "horizontal") d.fail(`-webkit-box-orient: ${text} is not supported`);
};

// Visibility, pointer events, iOS continuous corners, outlines, and SVG fill/stroke.
handlers.visibility = (d, text) => void d.keyword("visibility", text, same("visible", "hidden", "collapse"));
handlers["pointer-events"] = (d, text) => void d.keyword("pointerEvents", text, same("auto", "none", "box-none", "box-only"));
handlers["border-curve"] = (d, text) => void d.keyword("borderCurve", text, same("circular", "continuous"));
handlers["-rn-border-curve"] = handlers["border-curve"];
handlers["corner-shape"] = (d, text) => void d.keyword("borderCurve", text, { squircle: "continuous", round: "circular" });

const OUTLINE_WIDTH_KEYWORDS: Record<string, number> = { thin: 1, medium: 2, thick: 4 };
handlers["outline-width"] = (d, text) => void d.length("outlineWidth", text, { keywords: OUTLINE_WIDTH_KEYWORDS });
handlers["outline-style"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "none") {
    d.set("outlineStyle", null);
    d.set("outlineWidth", 0);
    return;
  }
  d.keyword("outlineStyle", word, same("solid", "dashed", "dotted"));
};
handlers["outline-color"] = (d, text) => void d.color(["outlineColor"], text, { allowCurrentColor: true });
handlers["outline-offset"] = (d, text) => void d.length("outlineOffset", text);
handlers.outline = (d, text) => {
  const trimmed = text.trim().toLowerCase();
  if (trimmed === "none" || trimmed === "0") {
    d.set("outlineWidth", 0);
    d.set("outlineStyle", null);
    return;
  }
  for (const token of splitTop(text, " ")) {
    const lower = token.toLowerCase();
    if (lower === "none") {
      d.set("outlineStyle", null);
      d.set("outlineWidth", 0);
    } else if (lower === "solid" || lower === "dashed" || lower === "dotted") {
      d.set("outlineStyle", lower);
    } else if (Object.hasOwn(OUTLINE_WIDTH_KEYWORDS, lower)) {
      d.set("outlineWidth", OUTLINE_WIDTH_KEYWORDS[lower] as number);
    } else {
      const evaluated = evaluate(token, d.env.remPx);
      if ("q" in evaluated) {
        const len = toLength(evaluated.q, { percent: false });
        if ("value" in len) d.set("outlineWidth", len.value);
        else if ("dynamic" in len) d.setDynamic("outlineWidth", len.dynamic);
        else return d.fail(len.error);
      } else {
        const col = convertColor(token, { allowCurrentColor: true });
        if ("error" in col) return d.fail(`outline: ${col.error}`);
        d.set("outlineColor", col.color);
      }
    }
  }
};

handlers["--tw-ring-color"] = (d, text) => void d.color(["ring:color"], text, { allowCurrentColor: true });
handlers["--tw-ring-inset"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "inset") d.set("ring:inset", "inset");
  else if (word === "" || word === "none") d.set("ring:inset", null);
  else d.fail(`--tw-ring-inset: ${text} is not supported`);
};
handlers["--tw-ring-offset-width"] = (d, text) => void d.length("ring:offsetWidth", text);
handlers["--tw-ring-offset-color"] = (d, text) => void d.color(["ring:offsetColor"], text, { allowCurrentColor: true });
handlers["--tw-drop-shadow-color"] = (d, text) => void d.color(["filter:dropShadowColor"], text);

handlers.fill = (d, text) => {
  if (text.trim().toLowerCase() === "none") return d.set("fill", "none");
  d.color(["fill"], text, { allowCurrentColor: true });
};
handlers.stroke = (d, text) => {
  if (text.trim().toLowerCase() === "none") return d.set("stroke", "none");
  d.color(["stroke"], text, { allowCurrentColor: true });
};
handlers["stroke-width"] = (d, text) => {
  const evaluated = evaluate(text, d.env.remPx);
  if ("error" in evaluated) return d.fail(evaluated.error);
  const num = toNumber(evaluated.q);
  if ("value" in num) return d.set("strokeWidth", num.value);
  const len = toLength(evaluated.q, { percent: false });
  if ("error" in len) return d.fail(len.error);
  if ("dynamic" in len) d.setDynamic("strokeWidth", len.dynamic);
  else d.set("strokeWidth", len.value);
};

// --- Transitions & Animations (wired to Reanimated's CSS transition/animation layer) -----------------------------------------

const PREDEFINED_EASINGS = new Set(["linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"]);
const STEP_MODIFIERS = new Set(["jump-start", "jump-end", "jump-none", "jump-both", "start", "end"]);

function parseTimeMs(text: string): string | null {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)?$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "" && n !== 0) return null;
  const ms = unit === "s" ? clean(n * 1000) : clean(n);
  return `${ms}ms`;
}

function parseTimingFunction(text: string): string | CssEasingSpec | null {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  if (PREDEFINED_EASINGS.has(lower)) return lower;
  const cb = /^cubic-bezier\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (cb) {
    const nums = splitTop(cb[1] as string, ",").map((p) => Number(p.trim()));
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
    const [x1, y1, x2, y2] = nums as [number, number, number, number];
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return null;
    return { __easing: "cubicBezier", x1, y1, x2, y2 };
  }
  const st = /^steps\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (st) {
    const parts = splitTop(st[1] as string, ",").map((p) => p.trim());
    if (parts.length < 1 || parts.length > 2) return null;
    const stepsNumber = Number(parts[0]);
    const modifier = (parts[1] ?? "jump-end").toLowerCase();
    if (!Number.isInteger(stepsNumber) || stepsNumber <= 0 || !STEP_MODIFIERS.has(modifier)) return null;
    return { __easing: "steps", stepsNumber, modifier: modifier as Extract<CssEasingSpec, { __easing: "steps" }>["modifier"] };
  }
  const lin = /^linear\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (lin) {
    const points: (number | readonly [number, string])[] = [];
    for (const part of splitTop(lin[1] as string, ",")) {
      const toks = splitTop(part.trim(), " ");
      const y = Number(toks[0]);
      if (!Number.isFinite(y)) return null;
      if (toks.length === 1) points.push(y);
      else if (toks.length === 2 && /%$/.test(toks[1] as string)) points.push([y, toks[1] as string]);
      else return null;
    }
    return points.length > 0 ? { __easing: "linear", points } : null;
  }
  return null;
}

const TRANSITION_PROP_MAP: Record<string, readonly string[]> = {
  all: ["all"],
  none: ["none"],
  opacity: ["opacity"],
  color: ["color"],
  "background-color": ["backgroundColor"],
  "box-shadow": ["boxShadow"],
  filter: ["filter"],
  transform: ["transform"],
  translate: ["transform"],
  scale: ["transform"],
  rotate: ["transform"],
  width: ["width"],
  height: ["height"],
  "min-width": ["minWidth"],
  "max-width": ["maxWidth"],
  "min-height": ["minHeight"],
  "max-height": ["maxHeight"],
  top: ["top"],
  right: ["right"],
  bottom: ["bottom"],
  left: ["left"],
  inset: ["top", "right", "bottom", "left"],
  "border-color": ["borderColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor", "borderStartColor", "borderEndColor"],
  "border-top-color": ["borderTopColor"],
  "border-right-color": ["borderRightColor"],
  "border-bottom-color": ["borderBottomColor"],
  "border-left-color": ["borderLeftColor"],
  "border-width": ["borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"],
  "border-radius": ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"],
  "outline-color": ["outlineColor"],
  "outline-width": ["outlineWidth"],
  "outline-offset": ["outlineOffset"],
  padding: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  margin: ["marginTop", "marginRight", "marginBottom", "marginLeft"],
  gap: ["rowGap", "columnGap"],
  "font-size": ["fontSize"],
  "letter-spacing": ["letterSpacing"],
  "line-height": ["lineHeight"],
  flex: ["flexGrow", "flexShrink", "flexBasis"],
  "flex-grow": ["flexGrow"],
  "flex-shrink": ["flexShrink"],
  "flex-basis": ["flexBasis"],
  "z-index": ["zIndex"],
};

function mapTransitionProps(list: string): string[] {
  const out: string[] = [];
  for (const part of splitTop(list, ",")) {
    const key = part.trim().toLowerCase();
    if (key === "") continue;
    const mapped = own(TRANSITION_PROP_MAP, key);
    if (mapped !== undefined) {
      for (const rnKey of mapped) if (!out.includes(rnKey)) out.push(rnKey);
    }
  }
  return out;
}

handlers["transition-property"] = (d, text) => {
  const mapped = mapTransitionProps(text);
  if (mapped.length === 0) return d.fail(`transition-property: ${text} has no supported React Native properties`);
  d.set("transitionProperty", mapped.length === 1 ? (mapped[0] as string) : mapped);
};
handlers["transition-duration"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p): p is string => p !== null);
  if (parsed.length === 0) return d.fail(`transition-duration: ${text} is not a valid time`);
  d.set("transitionDuration", parsed.length === 1 ? (parsed[0] as string) : parsed);
};
handlers["transition-delay"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p): p is string => p !== null);
  if (parsed.length === 0) return d.fail(`transition-delay: ${text} is not a valid time`);
  d.set("transitionDelay", parsed.length === 1 ? (parsed[0] as string) : parsed);
};
handlers["transition-timing-function"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimingFunction(p));
  if (parsed.length === 0 || parsed.some((p) => p === null)) return d.fail(`transition-timing-function: ${text} is not supported`);
  d.set("transitionTimingFunction", parsed.length === 1 ? (parsed[0] as string | CssEasingSpec) : (parsed as (string | CssEasingSpec)[]));
};
handlers["transition-behavior"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => v !== "normal" && v !== "allow-discrete")) return d.fail(`transition-behavior: ${text} is not supported`);
  d.set("transitionBehavior", vals.length === 1 ? (vals[0] as string) : vals);
};
handlers.transition = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    d.set("transitionProperty", "none");
    return;
  }
  const props: string[] = [];
  const durations: string[] = [];
  const timings: (string | CssEasingSpec)[] = [];
  const delays: string[] = [];
  for (const item of splitTop(text, ",")) {
    let propList: readonly string[] = ["all"];
    let dur: string | undefined;
    let del: string | undefined;
    let timing: string | CssEasingSpec | undefined;
    let unknownProp = false;
    for (const token of splitTop(item, " ")) {
      const time = parseTimeMs(token);
      if (time !== null) {
        if (dur === undefined) dur = time;
        else if (del === undefined) del = time;
        continue;
      }
      const ease = parseTimingFunction(token);
      if (ease !== null) {
        timing = ease;
        continue;
      }
      const lower = token.toLowerCase();
      if (lower === "normal" || lower === "allow-discrete") continue;
      const mapped = own(TRANSITION_PROP_MAP, lower);
      if (mapped !== undefined) propList = mapped;
      else unknownProp = true;
    }
    if (unknownProp && propList[0] === "all") continue;
    for (const rnProp of propList) {
      props.push(rnProp);
      durations.push(dur ?? "0ms");
      timings.push(timing ?? "ease");
      delays.push(del ?? "0ms");
    }
  }
  if (props.length === 0) return d.fail(`transition: ${text} has no supported React Native properties`);
  d.set("transitionProperty", props.length === 1 ? (props[0] as string) : props);
  d.set("transitionDuration", durations.length === 1 ? (durations[0] as string) : durations);
  d.set("transitionTimingFunction", timings.length === 1 ? (timings[0] as string | CssEasingSpec) : timings);
  if (delays.some((del) => del !== "0ms")) d.set("transitionDelay", delays.length === 1 ? (delays[0] as string) : delays);
};

const ANIMATION_DIRECTIONS = new Set(["normal", "reverse", "alternate", "alternate-reverse"]);
const ANIMATION_FILL_MODES = new Set(["none", "forwards", "backwards", "both"]);
const ANIMATION_PLAY_STATES = new Set(["running", "paused"]);

function keyframeRef(d: Declaration, name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.toLowerCase() === "none") return "none";
  if (d.env.hasKeyframe && !d.env.hasKeyframe(trimmed)) return null;
  return `@kf:${trimmed}`;
}

handlers["animation-name"] = (d, text) => {
  const names = splitTop(text, ",").map((p) => keyframeRef(d, p));
  if (names.length === 0 || names.some((n) => n === null)) return d.fail(`animation-name: @keyframes ${text} is not defined`);
  d.set("animationName", names.length === 1 ? (names[0] as string) : (names as string[]));
};
handlers["animation-duration"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p): p is string => p !== null);
  if (parsed.length === 0) return d.fail(`animation-duration: ${text} is not a valid time`);
  d.set("animationDuration", parsed.length === 1 ? (parsed[0] as string) : parsed);
};
handlers["animation-delay"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p): p is string => p !== null);
  if (parsed.length === 0) return d.fail(`animation-delay: ${text} is not a valid time`);
  d.set("animationDelay", parsed.length === 1 ? (parsed[0] as string) : parsed);
};
handlers["animation-timing-function"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimingFunction(p));
  if (parsed.length === 0 || parsed.some((p) => p === null)) return d.fail(`animation-timing-function: ${text} is not supported`);
  d.set("animationTimingFunction", parsed.length === 1 ? (parsed[0] as string | CssEasingSpec) : (parsed as (string | CssEasingSpec)[]));
};
handlers["animation-iteration-count"] = (d, text) => {
  const parsed: (number | string)[] = [];
  for (const part of splitTop(text, ",")) {
    const lower = part.trim().toLowerCase();
    if (lower === "infinite") parsed.push("infinite");
    else {
      const n = Number(lower);
      if (!Number.isFinite(n) || n < 0) return d.fail(`animation-iteration-count: ${part} is invalid`);
      parsed.push(n);
    }
  }
  d.set("animationIterationCount", parsed.length === 1 ? (parsed[0] as number | string) : parsed);
};
handlers["animation-direction"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_DIRECTIONS.has(v))) return d.fail(`animation-direction: ${text} is not supported`);
  d.set("animationDirection", vals.length === 1 ? (vals[0] as string) : vals);
};
handlers["animation-fill-mode"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_FILL_MODES.has(v))) return d.fail(`animation-fill-mode: ${text} is not supported`);
  d.set("animationFillMode", vals.length === 1 ? (vals[0] as string) : vals);
};
handlers["animation-play-state"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_PLAY_STATES.has(v))) return d.fail(`animation-play-state: ${text} is not supported`);
  d.set("animationPlayState", vals.length === 1 ? (vals[0] as string) : vals);
};
handlers.animation = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    d.set("animationName", "none");
    return;
  }
  const names: string[] = [];
  const durations: string[] = [];
  const timings: (string | CssEasingSpec)[] = [];
  const delays: string[] = [];
  const iterations: (number | string)[] = [];
  const directions: string[] = [];
  const fillModes: string[] = [];
  const playStates: string[] = [];

  for (const item of splitTop(text, ",")) {
    let name: string | undefined;
    let dur: string | undefined;
    let del: string | undefined;
    let timing: string | CssEasingSpec | undefined;
    let iter: number | string | undefined;
    let dir: string | undefined;
    let fill: string | undefined;
    let play: string | undefined;
    for (const token of splitTop(item, " ")) {
      const time = parseTimeMs(token);
      if (time !== null) {
        if (dur === undefined) dur = time;
        else if (del === undefined) del = time;
        continue;
      }
      const ease = parseTimingFunction(token);
      if (ease !== null) {
        timing = ease;
        continue;
      }
      const lower = token.toLowerCase();
      if (lower === "infinite") { iter = "infinite"; continue; }
      if (/^(?:\d+\.?\d*|\.\d+)$/.test(lower)) { iter = Number(lower); continue; }
      if (ANIMATION_DIRECTIONS.has(lower)) { dir = lower; continue; }
      if (ANIMATION_FILL_MODES.has(lower)) { fill = lower; continue; }
      if (ANIMATION_PLAY_STATES.has(lower)) { play = lower; continue; }
      name = token;
    }
    if (name === undefined) return d.fail(`animation: missing keyframe name in ${item}`);
    const ref = keyframeRef(d, name);
    if (ref === null) return d.fail(`animation: @keyframes ${name} is not defined`);
    names.push(ref);
    durations.push(dur ?? "0ms");
    timings.push(timing ?? "ease");
    delays.push(del ?? "0ms");
    iterations.push(iter ?? 1);
    directions.push(dir ?? "normal");
    fillModes.push(fill ?? "none");
    playStates.push(play ?? "running");
  }
  d.set("animationName", names.length === 1 ? (names[0] as string) : names);
  d.set("animationDuration", durations.length === 1 ? (durations[0] as string) : durations);
  d.set("animationTimingFunction", timings.length === 1 ? (timings[0] as string | CssEasingSpec) : timings);
  if (delays.some((v) => v !== "0ms")) d.set("animationDelay", delays.length === 1 ? (delays[0] as string) : delays);
  if (iterations.some((v) => v !== 1)) d.set("animationIterationCount", iterations.length === 1 ? (iterations[0] as number | string) : iterations);
  if (directions.some((v) => v !== "normal")) d.set("animationDirection", directions.length === 1 ? (directions[0] as string) : directions);
  if (fillModes.some((v) => v !== "none")) d.set("animationFillMode", fillModes.length === 1 ? (fillModes[0] as string) : fillModes);
  if (playStates.some((v) => v !== "running")) d.set("animationPlayState", playStates.length === 1 ? (playStates[0] as string) : playStates);
};

// Transforms: the individual properties, as the `transform:*` keys the runtime composes.
/** A transform component: its length, from a `var(--tw-translate-x)` that is still the default `0` meaning "this class does not set it". */
function components(d: Declaration, text: string): (string | null)[] | null {
  const out: (string | null)[] = [];
  for (const part of splitTop(text, " ")) {
    const name = soleVar(part);
    if (name !== null && d.env.lookup(name)?.source === "default") {
      out.push(null);
      continue;
    }
    const resolved = substituteVars(part, d.env.lookup);
    if ("error" in resolved) {
      d.fail(resolved.error);
      return null;
    }
    out.push(resolved.text);
  }
  return out;
}

const rawHandlers: Record<string, Handler> = {
  translate(d, text) {
    if (text.trim() === "none") {
      d.set("transform:translateX", null);
      d.set("transform:translateY", null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const [x, y, z] = resolved;
    for (const [key, part] of [["transform:translateX", x], ["transform:translateY", y]] as const) {
      if (part === null || part === undefined) continue;
      const q = d.quantity(part);
      if (q === null) continue;
      if ((q["%"] ?? 0) !== 0) {
        d.fail("a percentage translation depends on the element's own size, which a style cannot express");
        continue;
      }
      const length = toLength(q, { percent: false });
      if ("error" in length) d.fail(`${part}: ${length.error}`);
      else if ("dynamic" in length) d.setDynamic(key, length.dynamic);
      else d.set(key, length.value);
    }
    if (z !== null && z !== undefined && z !== "0" && z !== "0px") d.fail("translateZ has no React Native equivalent");
  },
  scale(d, text) {
    if (text.trim() === "none") {
      d.set("transform:scaleX", null);
      d.set("transform:scaleY", null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const [x, y] = resolved;
    const factor = (part: string): number | null => {
      const q = d.quantity(part);
      const n = q === null ? null : toNumber(q, { percent: true });
      if (n === null || "error" in n) {
        d.fail(`${part} is not a scale factor`);
        return null;
      }
      return n.value;
    };
    // One value scales both axes; Tailwind's `scale-x-*` leaves the other at its default, which this class does not set.
    if (x !== null && x !== undefined) {
      const value = factor(x);
      if (value !== null) {
        d.set("transform:scaleX", value);
        if (resolved.length === 1) d.set("transform:scaleY", value);
      }
    }
    if (y !== null && y !== undefined) {
      const value = factor(y);
      if (value !== null) d.set("transform:scaleY", value);
    }
  },
  rotate(d, text) {
    if (text.trim() === "none") {
      for (const key of ["transform:rotate", "transform:rotateX", "transform:rotateY"]) d.set(key, null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const words = resolved.filter((part): part is string => part !== null).join(" ").split(/\s+/);
    const axis = /^[xyz]$/i.test(words[0] ?? "") ? (words.shift() as string).toLowerCase() : "z";
    const q = d.quantity(words.join(" "));
    if (q === null) return;
    const angle = toAngle(q);
    if ("error" in angle) return d.fail(`${words.join(" ")} is not an angle`);
    d.set(axis === "x" ? "transform:rotateX" : axis === "y" ? "transform:rotateY" : "transform:rotate", angle.value);
  },
  "box-shadow"(d, rawText) {
    // Tailwind v4 `ring-*` utilities write `--tw-ring-shadow` as a local custom property and reference it inside `box-shadow`.
    // Extract ring slots separately so `ring-2 ring-blue-500/40 ring-inset shadow-md` compose cleanly in `css/runtime.ts`.
    const ringDef = d.env.lookup("--tw-ring-shadow");
    if (ringDef?.source === "own") {
      const resolvedRing = substituteVars(ringDef.value, d.env.lookup);
      if (!("error" in resolvedRing)) {
        const tokens = splitTop(resolvedRing.text.trim(), " ");
        let inset = false;
        let colorText: string | undefined;
        const lengths: number[] = [];
        for (const token of tokens) {
          if (token.toLowerCase() === "inset") { inset = true; continue; }
          const q = evaluate(token, d.env.remPx);
          if ("q" in q) {
            const len = toLength(q.q, { percent: false });
            if ("value" in len && typeof len.value === "number") lengths.push(len.value);
          } else {
            colorText = token;
          }
        }
        const spread = lengths[3] ?? 0;
        if (spread <= 0) {
          d.set("ring:width", null);
        } else {
          d.set("ring:width", spread);
          if (inset) d.set("ring:inset", "inset");
          if (colorText !== undefined && colorText.toLowerCase() !== "currentcolor") {
            const c = convertColor(colorText, { allowCurrentColor: true });
            if ("color" in c) d.set("ring:color", c.color);
          }
        }
        // Only fall through to parse `box-shadow` if this same rule also sets `--tw-shadow`.
        if (d.env.lookup("--tw-shadow")?.source !== "own") return;
      }
    }
    const resolved = substituteVars(rawText, d.env.lookup);
    if ("error" in resolved) return d.fail(resolved.error);
    const text = resolved.text.trim();
    if (text.toLowerCase() === "none") return d.set("boxShadow", null);
    const layers: string[] = [];
    for (const layer of splitTop(text, ",")) {
      if (layer === "") continue;
      const tokens = splitTop(layer, " ");
      let inset = false;
      let colorText: string | undefined;
      const lengths: number[] = [];
      for (const token of tokens) {
        if (token.toLowerCase() === "inset") {
          inset = true;
          continue;
        }
        const q = evaluate(token, d.env.remPx);
        if ("q" in q) {
          const length = toLength(q.q, { percent: false });
          if ("error" in length || "dynamic" in length) return d.fail(`box-shadow length ${token} cannot be resolved at build time`);
          lengths.push(length.value as number);
        } else colorText = token;
      }
      if (lengths.length < 2 || lengths.length > 4) return d.fail(`box-shadow layer ${layer} needs two to four lengths`);
      if (colorText === undefined) return d.fail("a box-shadow layer without a color takes the text color (currentColor), which is not supported");
      const color = convertColor(colorText, { allowCurrentColor: true });
      if ("error" in color) return d.fail(`box-shadow color: ${color.error}`);
      if (color.color !== "currentColor" && colorAlpha(color.color) === 0) continue;
      const [x, y, blur = 0, spread = 0] = lengths as [number, number, number?, number?];
      layers.push(`${inset ? "inset " : ""}${x}px ${y}px ${blur}px ${spread}px ${color.color}`);
    }
    // Every layer transparent (`shadow-none` is `0 0 #0000` all the way) is no shadow: the key is taken away.
    d.set("boxShadow", layers.length > 0 ? layers.join(", ") : null);
  },
  filter(d, rawText) {
    // Tailwind v4 filter utilities (`blur-*`, `grayscale`, `brightness-*`, `drop-shadow-*`, etc.) emit
    // `filter: var(--tw-blur, ) var(--tw-brightness, ) ...` while declaring only their own `--tw-*` variable.
    // Store each filter primitive in its own composable `filter:*` slot so multi-utility chains compose cleanly in `css/runtime.ts`.
    if (rawText.includes("var(--tw-blur")) {
      let handledOwn = false;
      for (const [cssVar, slot] of TW_FILTER_SCALAR_SLOTS) {
        const def = d.env.lookup(cssVar);
        if (def?.source !== "own") continue;
        handledOwn = true;
        const resolved = substituteVars(def.value, d.env.lookup);
        if ("error" in resolved) return d.fail(resolved.error);
        const text = resolved.text.trim();
        if (text === "") {
          d.set(slot, null);
          continue;
        }
        const parsed = parseFilterList(d, text);
        if (parsed === null || parsed.length === 0) return d.fail(`filter ${text} is not supported`);
        const first = parsed[0] as FilterEntry;
        const val = Object.values(first)[0];
        if (typeof val !== "number" && typeof val !== "string") return d.fail(`filter ${text} is not supported`);
        d.set(slot, val);
      }
      const dsSizeDef = d.env.lookup("--tw-drop-shadow-size");
      const dsDef = d.env.lookup("--tw-drop-shadow");
      const preferred = dsSizeDef?.source === "own" ? dsSizeDef : dsDef?.source === "own" ? dsDef : undefined;
      if (preferred) {
        handledOwn = true;
        const resolved = substituteVars(preferred.value, d.env.lookup);
        if ("error" in resolved) return d.fail(resolved.error);
        const text = resolved.text.trim();
        if (text === "") {
          d.set("filter:dropShadow", null);
        } else {
          const parsed = parseFilterList(d, text);
          if (parsed === null || parsed.length === 0) return d.fail(`filter ${text} is not supported`);
          const shadows: DropShadowFilter[] = [];
          for (const entry of parsed) {
            if ("dropShadow" in entry) shadows.push(entry.dropShadow);
          }
          d.set("filter:dropShadow", shadows.length > 0 ? shadows : null);
        }
      }
      // Bare `.filter` utility sets no own `--tw-*` custom property: keep as a clean no-op instead of failing "empty value".
      if (handledOwn || rawText.trim().startsWith("var(--tw-")) return;
    }
    const resolved = substituteVars(rawText, d.env.lookup);
    if ("error" in resolved) return d.fail(resolved.error);
    const text = resolved.text.trim();
    if (text === "" || text.toLowerCase() === "none") {
      for (const key of FILTER_KEYS) d.set(key, null);
      d.set("filter", null);
      return;
    }
    const parsed = parseFilterList(d, text);
    if (parsed === null || parsed.length === 0) return d.fail(`filter ${text} is not supported`);
    d.set("filter", parsed);
  },
};

const TW_FILTER_SCALAR_SLOTS = [
  ["--tw-blur", "filter:blur"],
  ["--tw-brightness", "filter:brightness"],
  ["--tw-contrast", "filter:contrast"],
  ["--tw-grayscale", "filter:grayscale"],
  ["--tw-hue-rotate", "filter:hueRotate"],
  ["--tw-invert", "filter:invert"],
  ["--tw-opacity", "filter:opacity"],
  ["--tw-saturate", "filter:saturate"],
  ["--tw-sepia", "filter:sepia"],
] as const;

/** Parses a CSS `filter` function list (handling nested parens like `calc(...)` and `rgb(...)`) into RN `FilterEntry[]`. */
function parseFilterList(d: Declaration, text: string): FilterEntry[] | null {
  const list: FilterEntry[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i] as string)) i++;
    if (i >= n) break;
    const nameStart = i;
    while (i < n && /[a-z0-9-]/i.test(text[i] as string)) i++;
    const fn = text.slice(nameStart, i).toLowerCase();
    if (!fn || text[i] !== "(") return null;
    let depth = 0;
    const argStart = i + 1;
    for (; i < n; i++) {
      const ch = text[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return null;
    const rawArg = text.slice(argStart, i).trim();
    i++; // consume ')'

    const entry = parseSingleFilter(d, fn, rawArg);
    if (entry === null) return null;
    list.push(entry);
  }
  return list;
}

function parseFilterAmount(d: Declaration, rawArg: string): number | null {
  if (rawArg === "") return 1;
  const q = evaluate(rawArg, d.env.remPx);
  if ("error" in q) return null;
  const n = toNumber(q.q, { percent: true });
  if (!("value" in n) || n.value < 0) return null;
  return n.value;
}

function parseAngleDegrees(d: Declaration, rawArg: string): number | null {
  if (rawArg === "") return 0;
  const q = evaluate(rawArg, d.env.remPx);
  if ("error" in q) return null;
  const a = toAngle(q.q);
  if (!("value" in a)) return null;
  const deg = Number(a.value.slice(0, -3));
  return Number.isFinite(deg) ? deg : null;
}

function parseSingleFilter(d: Declaration, fn: string, rawArg: string): FilterEntry | null {
  switch (fn) {
    case "blur": {
      if (rawArg === "") return { blur: 0 };
      const q = evaluate(rawArg, d.env.remPx);
      if ("error" in q) return null;
      const len = toLength(q.q, { percent: false });
      if (!("value" in len) || typeof len.value !== "number" || len.value < 0) return null;
      return { blur: len.value };
    }
    case "brightness": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { brightness: v };
    }
    case "contrast": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { contrast: v };
    }
    case "grayscale": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { grayscale: Math.min(1, v) };
    }
    case "hue-rotate": {
      const deg = parseAngleDegrees(d, rawArg);
      // React Native's `processFilter.js` rejects numeric non-zero hueRotate values; emit `<deg>deg` string.
      return deg === null ? null : { hueRotate: `${deg}deg` };
    }
    case "invert": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { invert: Math.min(1, v) };
    }
    case "opacity": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { opacity: Math.min(1, v) };
    }
    case "saturate": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { saturate: v };
    }
    case "sepia": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { sepia: Math.min(1, v) };
    }
    case "drop-shadow": {
      const tokens = splitTop(rawArg, " ");
      const lengths: number[] = [];
      let colorText: string | undefined;
      for (const token of tokens) {
        if (token === "") continue;
        const q = evaluate(token, d.env.remPx);
        if ("q" in q) {
          const len = toLength(q.q, { percent: false });
          if (!("value" in len) || typeof len.value !== "number") return null;
          lengths.push(len.value);
        } else {
          if (colorText !== undefined) return null;
          colorText = token;
        }
      }
      if (lengths.length < 2 || lengths.length > 3) return null;
      const offsetX = lengths[0] as number;
      const offsetY = lengths[1] as number;
      const stdDev = lengths[2];
      if (stdDev !== undefined && stdDev < 0) return null;
      let color: string | undefined;
      if (colorText !== undefined) {
        const c = convertColor(colorText);
        if ("error" in c) return null;
        color = c.color;
      }
      const shadow: DropShadowFilter = {
        offsetX,
        offsetY,
        ...(stdDev !== undefined ? { standardDeviation: stdDev } : {}),
        ...(color !== undefined ? { color } : {}),
      };
      return { dropShadow: shadow };
    }
    default:
      return null;
  }
}

function parseTransformList(d: Declaration, text: string): Record<string, string | number>[] | null {
  const list: Record<string, string | number>[] = [];
  const fnRe = /([a-z][a-z0-9]*)\(\s*([^)]*)\s*\)/gi;
  let lastEnd = 0;
  let match: RegExpExecArray | null;
  while ((match = fnRe.exec(text)) !== null) {
    if (text.slice(lastEnd, match.index).trim() !== "") return null;
    lastEnd = match.index + match[0].length;
    const fn = (match[1] as string).toLowerCase();
    const args = splitTop(match[2] as string, ",");
    const readLen = (raw: string, allowPercent: boolean): number | string | null => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const len = toLength(q.q, { percent: allowPercent });
      return "value" in len ? len.value : null;
    };
    const readAng = (raw: string): string | null => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const ang = toAngle(q.q);
      return "value" in ang ? ang.value : null;
    };
    const readNum = (raw: string): number | null => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const num = toNumber(q.q, { percent: true });
      return "value" in num ? num.value : null;
    };
    if (fn === "rotate" || fn === "rotatez" || fn === "rotatex" || fn === "rotatey") {
      if (args.length !== 1) return null;
      const a = readAng(args[0] as string);
      if (a === null) return null;
      list.push({ [fn === "rotatex" ? "rotateX" : fn === "rotatey" ? "rotateY" : "rotate"]: a });
    } else if (fn === "scale") {
      if (args.length < 1 || args.length > 2) return null;
      const sx = readNum(args[0] as string);
      const sy = args[1] !== undefined ? readNum(args[1]) : sx;
      if (sx === null || sy === null) return null;
      if (sx === sy) list.push({ scale: sx });
      else { list.push({ scaleX: sx }); list.push({ scaleY: sy }); }
    } else if (fn === "scalex" || fn === "scaley") {
      if (args.length !== 1) return null;
      const s = readNum(args[0] as string);
      if (s === null) return null;
      list.push({ [fn === "scalex" ? "scaleX" : "scaleY"]: s });
    } else if (fn === "translatex" || fn === "translatey") {
      if (args.length !== 1) return null;
      const v = readLen(args[0] as string, true);
      if (v === null) return null;
      list.push({ [fn === "translatex" ? "translateX" : "translateY"]: v });
    } else if (fn === "translate" || fn === "translate3d") {
      if (args.length < 1 || args.length > 3) return null;
      const x = readLen(args[0] as string, true);
      if (x === null) return null;
      list.push({ translateX: x });
      if (args[1] !== undefined) {
        const y = readLen(args[1], true);
        if (y === null) return null;
        list.push({ translateY: y });
      }
    } else if (fn === "skewx" || fn === "skewy") {
      if (args.length !== 1) return null;
      const a = readAng(args[0] as string);
      if (a === null) return null;
      list.push({ [fn === "skewx" ? "skewX" : "skewY"]: a });
    } else {
      return null;
    }
  }
  if (lastEnd === 0 || text.slice(lastEnd).trim() !== "") return null;
  return list;
}

handlers.transform = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    if (d.env.inKeyframe) {
      d.set("transform", []);
    } else {
      for (const key of TRANSFORM_KEYS) d.set(key, null);
      d.set("transform", null);
    }
    return;
  }
  const parsed = parseTransformList(d, text);
  if (parsed === null) return d.fail(`transform: ${text} is not supported (the translate, rotate and scale properties are)`);
  d.set("transform", parsed);
};

function parseOriginAxis(d: Declaration, token: string, axis: "x" | "y"): number | string | null {
  const word = token.trim().toLowerCase();
  if (word === "center") return "50%";
  if (axis === "x") {
    if (word === "left") return 0;
    if (word === "right") return "100%";
  } else {
    if (word === "top") return 0;
    if (word === "bottom") return "100%";
  }
  if (/^[a-z][a-z-]*$/i.test(word)) return null;
  const len = evaluateLength(token, d.env.remPx, { percent: true });
  if ("error" in len || "dynamic" in len) return null;
  return len.value;
}

function parseOriginZ(d: Declaration, token: string): number | null {
  const word = token.trim().toLowerCase();
  if (/^[a-z][a-z-]*$/i.test(word)) return null;
  const len = evaluateLength(token, d.env.remPx, { percent: false });
  if ("error" in len || "dynamic" in len || typeof len.value !== "number") return null;
  return len.value;
}

// Emits React Native's canonical 3-element `[x, y, z]` tuple so `view-configs.ts` `arrayOr(processTransformOrigin)` skips runtime parsing.
handlers["transform-origin"] = (d, text) => {
  const tokens = splitTop(text.trim(), " ");
  if (tokens.length < 1 || tokens.length > 3) return d.fail(`transform-origin: ${text} is not valid`);
  if (tokens.length === 1) {
    const word = (tokens[0] as string).toLowerCase();
    if (word === "top") return d.set("transformOrigin", ["50%", 0, 0]);
    if (word === "bottom") return d.set("transformOrigin", ["50%", "100%", 0]);
    if (word === "left") return d.set("transformOrigin", [0, "50%", 0]);
    if (word === "right") return d.set("transformOrigin", ["100%", "50%", 0]);
    if (word === "center") return d.set("transformOrigin", ["50%", "50%", 0]);
    const x = parseOriginAxis(d, tokens[0] as string, "x");
    if (x === null) return d.fail(`transform-origin: ${text} is not supported`);
    return d.set("transformOrigin", [x, "50%", 0]);
  }
  let rawX = tokens[0] as string;
  let rawY = tokens[1] as string;
  const first = rawX.toLowerCase();
  const second = rawY.toLowerCase();
  const firstV = first === "top" || first === "bottom";
  const secondH = second === "left" || second === "right";
  if (firstV && (secondH || second === "center")) {
    rawX = tokens[1] as string;
    rawY = tokens[0] as string;
  } else if (firstV || secondH) {
    return d.fail(`transform-origin: ${text} is not valid`);
  }
  const x = parseOriginAxis(d, rawX, "x");
  const y = parseOriginAxis(d, rawY, "y");
  const z = tokens[2] !== undefined ? parseOriginZ(d, tokens[2]) : 0;
  if (x === null || y === null || z === null) return d.fail(`transform-origin: ${text} is not supported`);
  d.set("transformOrigin", [x, y, z]);
};

const GLOBAL_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

/** Properties whose Tailwind v4 `@property` initial-value (e.g. `outline-style: var(--tw-outline-style)` → `solid`) is meaningful and should not be skipped. */
const KEEP_DEFAULT_VAR_PROPS = new Set(["outline-style"]);

/**
 * Converts one declaration into `out`, or reports why it cannot be: its value is resolved against `env` first (`var()` with its
 * fallbacks), except for the transform properties and box-shadow, which inspect local variables directly.
 */
export function convertDeclaration(property: string, value: string, env: Env, out: Result, report: Report): void {
  const raw = own(rawHandlers, property);
  const handler = raw ?? own(handlers, property);
  const declaration = new Declaration(property, env, out, report);
  if (handler === undefined) {
    declaration.fail(`no React Native style for ${property}`);
    return;
  }
  if (raw !== undefined) {
    raw(declaration, value);
    return;
  }
  // A value that is only a variable still at its default (`border-style: var(--tw-border-style)`) is Tailwind's slot for another class: this one sets nothing.
  const sole = soleVar(value);
  if (sole !== null && !KEEP_DEFAULT_VAR_PROPS.has(property) && env.lookup(sole)?.source === "default") return;
  const resolved = substituteVars(value, env.lookup);
  if ("error" in resolved) {
    declaration.fail(resolved.error);
    return;
  }
  const text = resolved.text.trim();
  if (GLOBAL_KEYWORDS.has(text.toLowerCase()) && !(property === "-webkit-line-clamp" && text.toLowerCase() === "unset")) {
    declaration.fail(`${text} has no meaning in a class table`);
  } else if (text === "") declaration.fail("empty value");
  else handler(declaration, text);
}

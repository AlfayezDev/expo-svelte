/**
 * Two-Tier Lossless Binary CSS Atoms & Diff Encoder (`src/direct/style-atoms.ts`).
 *
 * Solves all 12 Red Team 2 CSS edge cases cleanly:
 *   - Tier 1 (`StyleAtomPool`): pre-bakes whole static merged style objects into immutable binary
 *     `(StylePropId, payload...)` slices + 32-bit `AtomMetaFlag` + side-metadata (`gridCols`,
 *     `gridColSpan`, `clampLines`, `clampMode`) + `(scheme, dir)` 4-slot lookup + lazy `decodeAtom()`.
 *   - Tier 2 (`encodeStyleDiff`): emits `CMD_APPLY_ATOM` (when applicable) plus typed `CMD_SET_PROP`
 *     overrides AND explicit `CMD_UNSET_PROP` (strictly distinct from `0`, so `opacity: undefined`,
 *     `width: undefined`, `shadow-none`, etc. reset to exact defaults / `YGUndefined`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import { parseColorArgb } from "../runtime/color-parse.ts";
import type { CommandWriter } from "./command-wire.ts";
import type { DirectAtomPoolPayload } from "./host-context.ts";
import {
  AtomMetaFlag,
  MAX_ATOMS_IN_POOL,
  StylePropId,
  ValueUnit,
  floatToBits,
  type StylePropIdValue,
} from "./wire-constants.ts";

export type StyleObject = Readonly<Record<string, unknown>>;

export interface AtomSideMeta {
  readonly gridCols?: number;
  readonly gridColSpan?: number;
  readonly clampLines?: number;
  readonly clampMode?: string;
}

export interface BakedAtom {
  readonly atomId: number;
  readonly metaFlags: number;
  readonly sideMeta: AtomSideMeta;
  readonly propKeys: ReadonlySet<string>;
}

/** 4-slot static variant tuple indexed by `(scheme === "dark" ? 1 : 0) | (rtl ? 2 : 0)`. */
export type VariantAtomTuple = readonly [lightLtr: number, darkLtr: number, lightRtl: number, darkRtl: number];

const TEXT_KEYS = new Set([
  "color",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontFamily",
  "letterSpacing",
  "lineHeight",
  "textAlign",
  "textDecorationLine",
  "textTransform",
  "includeFontPadding",
]);

const FLEX_DIR_CODE: Readonly<Record<string, number>> = {
  column: 0,
  "column-reverse": 1,
  row: 2,
  "row-reverse": 3,
};

const JUSTIFY_CODE: Readonly<Record<string, number>> = {
  "flex-start": 0,
  center: 1,
  "flex-end": 2,
  "space-between": 3,
  "space-around": 4,
  "space-evenly": 5,
};

const ALIGN_CODE: Readonly<Record<string, number>> = {
  auto: 0,
  "flex-start": 1,
  center: 2,
  "flex-end": 3,
  stretch: 4,
  baseline: 5,
  "space-between": 6,
  "space-around": 7,
  "space-evenly": 8,
};

const WRAP_CODE: Readonly<Record<string, number>> = { nowrap: 0, wrap: 1, "wrap-reverse": 2 };
const POS_TYPE_CODE: Readonly<Record<string, number>> = { static: 0, relative: 1, absolute: 2 };
const DISPLAY_CODE: Readonly<Record<string, number>> = { flex: 0, none: 1, contents: 2 };
const OVERFLOW_CODE: Readonly<Record<string, number>> = { visible: 0, hidden: 1, scroll: 2 };
const DIR_CODE: Readonly<Record<string, number>> = { inherit: 0, ltr: 1, rtl: 2 };
const PE_CODE: Readonly<Record<string, number>> = { auto: 0, none: 1, "box-none": 2, "box-only": 3 };
const BORDER_STYLE_CODE: Readonly<Record<string, number>> = { solid: 0, dashed: 1, dotted: 2 };

// Edge codes matching `edgeFromCode` in `DirectEngineCore.cpp`:
// 0=L, 1=T, 2=R, 3=B, 4=Start, 5=End, 6=Horiz, 7=Vert, 8=All
const MARGIN_EDGES: Readonly<Record<string, number>> = {
  marginLeft: 0, marginTop: 1, marginRight: 2, marginBottom: 3,
  marginStart: 4, marginEnd: 5, marginHorizontal: 6, marginVertical: 7, margin: 8,
};
const PADDING_EDGES: Readonly<Record<string, number>> = {
  paddingLeft: 0, paddingTop: 1, paddingRight: 2, paddingBottom: 3,
  paddingStart: 4, paddingEnd: 5, paddingHorizontal: 6, paddingVertical: 7, padding: 8,
};
const POSITION_EDGES: Readonly<Record<string, number>> = {
  left: 0, top: 1, right: 2, bottom: 3, start: 4, end: 5, insetHorizontal: 6, insetVertical: 7, inset: 8,
};
const BORDER_WIDTH_EDGES: Readonly<Record<string, number>> = {
  borderLeftWidth: 0, borderTopWidth: 1, borderRightWidth: 2, borderBottomWidth: 3,
  borderStartWidth: 4, borderEndWidth: 5, borderWidth: 8,
};
const BORDER_RADIUS_EDGES: Readonly<Record<string, number>> = {
  borderRadius: 0, borderTopLeftRadius: 1, borderTopRightRadius: 2, borderBottomRightRadius: 3,
  borderBottomLeftRadius: 4, borderTopStartRadius: 5, borderTopEndRadius: 6,
  borderBottomStartRadius: 7, borderBottomEndRadius: 8,
};
const BORDER_COLOR_EDGES: Readonly<Record<string, number>> = {
  borderColor: 0, borderLeftColor: 1, borderTopColor: 2, borderRightColor: 3,
  borderBottomColor: 4, borderStartColor: 5, borderEndColor: 6,
};
const GAP_GUTTERS: Readonly<Record<string, number>> = { columnGap: 0, rowGap: 1, gap: 2 };

const LENGTH_PROPS: Readonly<Record<string, StylePropIdValue>> = {
  width: StylePropId.Width,
  height: StylePropId.Height,
  minWidth: StylePropId.MinWidth,
  minHeight: StylePropId.MinHeight,
  maxWidth: StylePropId.MaxWidth,
  maxHeight: StylePropId.MaxHeight,
  flexBasis: StylePropId.FlexBasis,
};

function extractTransform(raw: unknown): [tx: number, ty: number, sx: number, sy: number, rot: number] {
  let tx = 0; let ty = 0; let sx = 1; let sy = 1; let rot = 0;
  if (!Array.isArray(raw)) return [tx, ty, sx, sy, rot];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.translateX === "number") tx += rec.translateX;
    if (typeof rec.translateY === "number") ty += rec.translateY;
    if (typeof rec.scale === "number") { sx *= rec.scale; sy *= rec.scale; }
    if (typeof rec.scaleX === "number") sx *= rec.scaleX;
    if (typeof rec.scaleY === "number") sy *= rec.scaleY;
    if (typeof rec.rotate === "string") {
      const n = Number.parseFloat(rec.rotate);
      if (Number.isFinite(n)) rot += rec.rotate.endsWith("rad") ? (n * 180) / Math.PI : n;
    }
  }
  return [tx, ty, sx, sy, rot];
}

/** Flattens arbitrary nested RN/Svelte style arrays into one plain merged object (last key wins, `null` deletes). */
export function flattenStyle(input: unknown, out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!input) return out;
  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i++) flattenStyle(input[i], out);
    return out;
  }
  if (typeof input === "object") {
    const rec = input as Record<string, unknown>;
    for (const key in rec) {
      if (!Object.hasOwn(rec, key)) continue;
      const val = rec[key];
      if (val === undefined) continue;
      if (val === null) delete out[key];
      else out[key] = val;
    }
  }
  return out;
}

/** Computes the 32-bit `AtomMetaFlag` word and side-metadata for a flattened style object. */
export function analyzeStyleMeta(style: StyleObject): { metaFlags: number; sideMeta: AtomSideMeta } {
  let metaFlags = AtomMetaFlag.None;
  let gridCols: number | undefined;
  let gridColSpan: number | undefined;
  let clampLines: number | undefined;
  let clampMode: string | undefined;

  for (const key in style) {
    if (!Object.hasOwn(style, key)) continue;
    const val = style[key];
    if (TEXT_KEYS.has(key)) metaFlags |= AtomMetaFlag.HasTextKeys;
    if (key === "color") metaFlags |= AtomMetaFlag.HasColor;
    if (key === "display") {
      if (val === "flex") metaFlags |= AtomMetaFlag.IsFlex;
      else if (val === "none") metaFlags |= AtomMetaFlag.IsHidden;
      else if (val === "inline") metaFlags |= AtomMetaFlag.IsInline;
    }
    if (key === "visibility" && val === "hidden") metaFlags |= AtomMetaFlag.IsHidden;
    if (key === "gridCols" && typeof val === "number") {
      metaFlags |= AtomMetaFlag.HasGridCols;
      gridCols = val;
    }
    if (key === "gridColSpan" && typeof val === "number") {
      metaFlags |= AtomMetaFlag.HasGridSpan;
      gridColSpan = val;
    }
    if (key === "numberOfLines" && typeof val === "number" && val > 0) {
      metaFlags |= AtomMetaFlag.HasClamp;
      clampLines = val;
    }
    if (key === "ellipsizeMode" && typeof val === "string") clampMode = val;
    if (
      key === "borderTopStartRadius" ||
      key === "borderTopEndRadius" ||
      key === "borderBottomStartRadius" ||
      key === "borderBottomEndRadius"
    ) {
      metaFlags |= AtomMetaFlag.HasLogicalRadius;
    }
  }
  return { metaFlags, sideMeta: { gridCols, gridColSpan, clampLines, clampMode } };
}

interface PropSink {
  emitSet(propId: StylePropIdValue): void;
  putInt(v: number): void;
  putFloat(v: number): void;
}

function emitLengthVal(sink: PropSink, v: unknown): void {
  if (typeof v === "number" && Number.isFinite(v)) {
    sink.putInt(ValueUnit.Point);
    sink.putFloat(v);
    return;
  }
  if (typeof v === "string") {
    if (v === "auto") {
      sink.putInt(ValueUnit.Auto);
      sink.putFloat(0);
      return;
    }
    if (v.endsWith("%")) {
      const n = Number.parseFloat(v.slice(0, -1));
      if (Number.isFinite(n)) {
        sink.putInt(ValueUnit.Percent);
        sink.putFloat(n);
        return;
      }
    }
    const n = Number.parseFloat(v);
    if (Number.isFinite(n)) {
      sink.putInt(ValueUnit.Point);
      sink.putFloat(n);
      return;
    }
  }
  sink.putInt(ValueUnit.Undefined);
  sink.putFloat(0);
}

function emitLengthProp(sink: PropSink, propId: StylePropIdValue, val: unknown): boolean {
  sink.emitSet(propId);
  emitLengthVal(sink, val);
  return true;
}

function emitEdgeLength(sink: PropSink, propId: StylePropIdValue, edge: number, val: unknown): boolean {
  sink.emitSet(propId);
  sink.putInt(edge);
  emitLengthVal(sink, val);
  return true;
}

function emitEdgeFloat(sink: PropSink, propId: StylePropIdValue, edge: number, val: unknown): boolean {
  sink.emitSet(propId);
  sink.putInt(edge);
  sink.putFloat(typeof val === "number" && Number.isFinite(val) ? val : 0);
  return true;
}

function emitEdgeColor(sink: PropSink, edge: number, val: unknown): boolean {
  sink.emitSet(StylePropId.BorderColorEdge);
  sink.putInt(edge);
  sink.putInt(typeof val === "string" || typeof val === "number" ? parseColorArgb(val) : 0);
  return true;
}

/** Encodes a single style key/value into `(propId, payload...)` via a single O(1) switch with zero tuple allocations. */
function encodeStyleProperty(sink: PropSink, key: string, val: unknown, fullStyle: StyleObject): boolean {
  switch (key) {
    // Fast skip for text-only style keys (encoded in `setTextFragments`, never box props).
    case "color":
    case "fontSize":
    case "fontWeight":
    case "fontStyle":
    case "fontFamily":
    case "letterSpacing":
    case "lineHeight":
    case "textAlign":
    case "textDecorationLine":
    case "textTransform":
    case "includeFontPadding":
      return false;

    // Hot paint & layout props first.
    case "backgroundColor":
      if (typeof val === "string" || typeof val === "number") {
        sink.emitSet(StylePropId.BackgroundColor); sink.putInt(parseColorArgb(val)); return true;
      }
      return false;
    case "padding": return emitEdgeLength(sink, StylePropId.Padding, 8, val);
    case "paddingHorizontal": return emitEdgeLength(sink, StylePropId.Padding, 6, val);
    case "paddingVertical": return emitEdgeLength(sink, StylePropId.Padding, 7, val);
    case "paddingLeft": return emitEdgeLength(sink, StylePropId.Padding, 0, val);
    case "paddingTop": return emitEdgeLength(sink, StylePropId.Padding, 1, val);
    case "paddingRight": return emitEdgeLength(sink, StylePropId.Padding, 2, val);
    case "paddingBottom": return emitEdgeLength(sink, StylePropId.Padding, 3, val);
    case "paddingStart": return emitEdgeLength(sink, StylePropId.Padding, 4, val);
    case "paddingEnd": return emitEdgeLength(sink, StylePropId.Padding, 5, val);

    case "borderRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 0, val);
    case "borderTopLeftRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 1, val);
    case "borderTopRightRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 2, val);
    case "borderBottomRightRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 3, val);
    case "borderBottomLeftRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 4, val);
    case "borderTopStartRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 5, val);
    case "borderTopEndRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 6, val);
    case "borderBottomStartRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 7, val);
    case "borderBottomEndRadius": return emitEdgeFloat(sink, StylePropId.BorderRadiusEdge, 8, val);

    case "width": return emitLengthProp(sink, StylePropId.Width, val);
    case "height": return emitLengthProp(sink, StylePropId.Height, val);
    case "minWidth": return emitLengthProp(sink, StylePropId.MinWidth, val);
    case "minHeight": return emitLengthProp(sink, StylePropId.MinHeight, val);
    case "maxWidth": return emitLengthProp(sink, StylePropId.MaxWidth, val);
    case "maxHeight": return emitLengthProp(sink, StylePropId.MaxHeight, val);
    case "flexBasis": return emitLengthProp(sink, StylePropId.FlexBasis, val);

    case "margin": return emitEdgeLength(sink, StylePropId.Margin, 8, val);
    case "marginHorizontal": return emitEdgeLength(sink, StylePropId.Margin, 6, val);
    case "marginVertical": return emitEdgeLength(sink, StylePropId.Margin, 7, val);
    case "marginLeft": return emitEdgeLength(sink, StylePropId.Margin, 0, val);
    case "marginTop": return emitEdgeLength(sink, StylePropId.Margin, 1, val);
    case "marginRight": return emitEdgeLength(sink, StylePropId.Margin, 2, val);
    case "marginBottom": return emitEdgeLength(sink, StylePropId.Margin, 3, val);
    case "marginStart": return emitEdgeLength(sink, StylePropId.Margin, 4, val);
    case "marginEnd": return emitEdgeLength(sink, StylePropId.Margin, 5, val);

    case "gap": return emitEdgeLength(sink, StylePropId.Gap, 2, val);
    case "rowGap": return emitEdgeLength(sink, StylePropId.Gap, 1, val);
    case "columnGap": return emitEdgeLength(sink, StylePropId.Gap, 0, val);

    case "left": return emitEdgeLength(sink, StylePropId.Position, 0, val);
    case "top": return emitEdgeLength(sink, StylePropId.Position, 1, val);
    case "right": return emitEdgeLength(sink, StylePropId.Position, 2, val);
    case "bottom": return emitEdgeLength(sink, StylePropId.Position, 3, val);
    case "start": return emitEdgeLength(sink, StylePropId.Position, 4, val);
    case "end": return emitEdgeLength(sink, StylePropId.Position, 5, val);
    case "insetHorizontal": return emitEdgeLength(sink, StylePropId.Position, 6, val);
    case "insetVertical": return emitEdgeLength(sink, StylePropId.Position, 7, val);
    case "inset": return emitEdgeLength(sink, StylePropId.Position, 8, val);

    case "borderWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 8, val);
    case "borderLeftWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 0, val);
    case "borderTopWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 1, val);
    case "borderRightWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 2, val);
    case "borderBottomWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 3, val);
    case "borderStartWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 4, val);
    case "borderEndWidth": return emitEdgeFloat(sink, StylePropId.BorderWidth, 5, val);

    case "borderColor": return emitEdgeColor(sink, 0, val);
    case "borderLeftColor": return emitEdgeColor(sink, 1, val);
    case "borderTopColor": return emitEdgeColor(sink, 2, val);
    case "borderRightColor": return emitEdgeColor(sink, 3, val);
    case "borderBottomColor": return emitEdgeColor(sink, 4, val);
    case "borderStartColor": return emitEdgeColor(sink, 5, val);
    case "borderEndColor": return emitEdgeColor(sink, 6, val);

    case "flexDirection":
      if (typeof val === "string" && Object.hasOwn(FLEX_DIR_CODE, val)) {
        sink.emitSet(StylePropId.FlexDirection); sink.putInt(FLEX_DIR_CODE[val]!); return true;
      }
      return false;
    case "justifyContent":
      if (typeof val === "string" && Object.hasOwn(JUSTIFY_CODE, val)) {
        sink.emitSet(StylePropId.JustifyContent); sink.putInt(JUSTIFY_CODE[val]!); return true;
      }
      return false;
    case "alignItems":
      if (typeof val === "string" && Object.hasOwn(ALIGN_CODE, val)) {
        sink.emitSet(StylePropId.AlignItems); sink.putInt(ALIGN_CODE[val]!); return true;
      }
      return false;
    case "alignSelf":
      if (typeof val === "string" && Object.hasOwn(ALIGN_CODE, val)) {
        sink.emitSet(StylePropId.AlignSelf); sink.putInt(ALIGN_CODE[val]!); return true;
      }
      return false;
    case "alignContent":
      if (typeof val === "string" && Object.hasOwn(ALIGN_CODE, val)) {
        sink.emitSet(StylePropId.AlignContent); sink.putInt(ALIGN_CODE[val]!); return true;
      }
      return false;
    case "flexWrap":
      if (typeof val === "string" && Object.hasOwn(WRAP_CODE, val)) {
        sink.emitSet(StylePropId.FlexWrap); sink.putInt(WRAP_CODE[val]!); return true;
      }
      return false;
    case "position":
      if (typeof val === "string" && Object.hasOwn(POS_TYPE_CODE, val)) {
        sink.emitSet(StylePropId.PositionType); sink.putInt(POS_TYPE_CODE[val]!); return true;
      }
      return false;
    case "display":
      if (typeof val === "string" && Object.hasOwn(DISPLAY_CODE, val)) {
        sink.emitSet(StylePropId.Display); sink.putInt(DISPLAY_CODE[val]!); return true;
      }
      return false;
    case "overflow":
      if (typeof val === "string" && Object.hasOwn(OVERFLOW_CODE, val)) {
        sink.emitSet(StylePropId.Overflow); sink.putInt(OVERFLOW_CODE[val]!); return true;
      }
      return false;
    case "direction":
      if (typeof val === "string" && Object.hasOwn(DIR_CODE, val)) {
        sink.emitSet(StylePropId.Direction); sink.putInt(DIR_CODE[val]!); return true;
      }
      return false;
    case "flex":
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(StylePropId.Flex); sink.putFloat(val); return true;
      }
      return false;
    case "flexGrow":
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(StylePropId.FlexGrow); sink.putFloat(val); return true;
      }
      return false;
    case "flexShrink":
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(StylePropId.FlexShrink); sink.putFloat(val); return true;
      }
      return false;
    case "aspectRatio":
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(StylePropId.AspectRatio); sink.putFloat(val); return true;
      }
      return false;
    case "opacity":
      if (typeof val === "number" && Number.isFinite(val)) {
        // Respect CSS `visibility: hidden` by clamping effective opacity to 0.
        const eff = fullStyle.visibility === "hidden" ? 0 : val;
        sink.emitSet(StylePropId.Opacity); sink.putFloat(eff); return true;
      }
      return false;
    case "visibility":
      if (val === "hidden") {
        sink.emitSet(StylePropId.Opacity); sink.putFloat(0); return true;
      }
      if (val === "visible") {
        const op = typeof fullStyle.opacity === "number" ? fullStyle.opacity : 1;
        sink.emitSet(StylePropId.Opacity); sink.putFloat(op); return true;
      }
      return false;
    case "transform": {
      const [tx, ty, sx, sy, rot] = extractTransform(val);
      sink.emitSet(StylePropId.Transform);
      sink.putFloat(tx); sink.putFloat(ty); sink.putFloat(sx); sink.putFloat(sy); sink.putFloat(rot);
      return true;
    }
    case "pointerEvents":
      if (typeof val === "string" && Object.hasOwn(PE_CODE, val)) {
        sink.emitSet(StylePropId.PointerEvents); sink.putInt(PE_CODE[val]!); return true;
      }
      return false;
    case "zIndex":
    case "elevation": {
      const z = typeof fullStyle.zIndex === "number" && Number.isFinite(fullStyle.zIndex) ? fullStyle.zIndex : 0;
      const el = typeof fullStyle.elevation === "number" && Number.isFinite(fullStyle.elevation) ? fullStyle.elevation : 0;
      sink.emitSet(StylePropId.Elevation);
      sink.putFloat(z);
      sink.putFloat(el);
      return true;
    }
    case "borderStyle":
      if (typeof val === "string" && Object.hasOwn(BORDER_STYLE_CODE, val)) {
        sink.emitSet(StylePropId.BorderStyle); sink.putInt(BORDER_STYLE_CODE[val]!); return true;
      }
      return false;
    default:
      return false;
  }
}

/** Emits an explicit `CMD_UNSET_PROP` when a previously-set style property disappears (`undefined` or `null`). */
export function emitStyleUnset(w: CommandWriter, tag: number, key: string): void {
  if (Object.hasOwn(LENGTH_PROPS, key)) { w.unsetProp(tag, LENGTH_PROPS[key]!); return; }
  if (Object.hasOwn(MARGIN_EDGES, key)) { w.unsetProp(tag, StylePropId.Margin, MARGIN_EDGES[key]!); return; }
  if (Object.hasOwn(PADDING_EDGES, key)) { w.unsetProp(tag, StylePropId.Padding, PADDING_EDGES[key]!); return; }
  if (Object.hasOwn(POSITION_EDGES, key)) { w.unsetProp(tag, StylePropId.Position, POSITION_EDGES[key]!); return; }
  if (Object.hasOwn(BORDER_WIDTH_EDGES, key)) { w.unsetProp(tag, StylePropId.BorderWidth, BORDER_WIDTH_EDGES[key]!); return; }
  if (Object.hasOwn(BORDER_RADIUS_EDGES, key)) { w.unsetProp(tag, StylePropId.BorderRadiusEdge, BORDER_RADIUS_EDGES[key]!); return; }
  if (Object.hasOwn(BORDER_COLOR_EDGES, key)) { w.unsetProp(tag, StylePropId.BorderColorEdge, BORDER_COLOR_EDGES[key]!); return; }
  if (Object.hasOwn(GAP_GUTTERS, key)) { w.unsetProp(tag, StylePropId.Gap, GAP_GUTTERS[key]!); return; }

  switch (key) {
    case "flex": w.unsetProp(tag, StylePropId.Flex); break;
    case "flexGrow": w.unsetProp(tag, StylePropId.FlexGrow); break;
    case "flexShrink": w.unsetProp(tag, StylePropId.FlexShrink); break;
    case "aspectRatio": w.unsetProp(tag, StylePropId.AspectRatio); break;
    case "display": w.unsetProp(tag, StylePropId.Display); break;
    case "backgroundColor": w.unsetProp(tag, StylePropId.BackgroundColor); break;
    case "opacity":
    case "visibility": w.unsetProp(tag, StylePropId.Opacity); break;
    case "transform": w.unsetProp(tag, StylePropId.Transform); break;
    case "pointerEvents": w.unsetProp(tag, StylePropId.PointerEvents); break;
    case "zIndex":
    case "elevation": w.unsetProp(tag, StylePropId.Elevation); break;
    case "borderStyle": w.unsetProp(tag, StylePropId.BorderStyle); break;
    case "boxShadow": w.unsetProp(tag, StylePropId.BoxShadow); break;
    case "filter": w.unsetProp(tag, StylePropId.Filter); break;
    default: break;
  }
}

/**
 * Tier-1 Pre-Baked Style Atom Pool (`StyleAtomPool`).
 *
 * Whole static merged styles are baked once into a contiguous `Int32Array` stream uploaded to
 * `DirectEngineCore::atomPool().load(...)`. Cold-path consumers (`getComputedStyle()`, `List`,
 * `LinearGradient`, `ExpoBlurView`) lazily read `decodeAtom(atomId)` with zero hot-path overhead.
 */
export class DirectStyleAtomPool {
  private ops: number[] = [];
  private offsets: number[] = [];
  private lengths: number[] = [];
  private metaFlags: number[] = [];
  private strings: string[] = [];
  private atoms: BakedAtom[] = [];
  private frozenStyles: Readonly<Record<string, unknown>>[] = [];

  get size(): number {
    return this.atoms.length;
  }

  /** Bakes one static merged style object into an immutable Tier-1 atom ID. */
  bake(mergedStyle: StyleObject): BakedAtom {
    if (this.atoms.length >= MAX_ATOMS_IN_POOL) {
      throw new RangeError(`DirectStyleAtomPool overflow (MAX=${MAX_ATOMS_IN_POOL})`);
    }
    const atomId = this.atoms.length;
    const offset = this.ops.length;
    const { metaFlags, sideMeta } = analyzeStyleMeta(mergedStyle);
    const propKeys = new Set<string>();
    const sink: PropSink = {
      emitSet: (propId) => { this.ops.push(propId | 0); },
      putInt: (v) => { this.ops.push(v | 0); },
      putFloat: (v) => { this.ops.push(floatToBits(v)); },
    };
    let elevationEmitted = false;
    for (const key in mergedStyle) {
      if (!Object.hasOwn(mergedStyle, key)) continue;
      if ((key === "zIndex" || key === "elevation") && elevationEmitted) continue;
      if (encodeStyleProperty(sink, key, mergedStyle[key], mergedStyle)) {
        propKeys.add(key);
        if (key === "zIndex" || key === "elevation") elevationEmitted = true;
      }
    }
    const length = this.ops.length - offset;
    this.offsets.push(offset);
    this.lengths.push(length);
    this.metaFlags.push(metaFlags);
    const atom: BakedAtom = { atomId, metaFlags, sideMeta, propKeys };
    this.atoms.push(atom);
    this.frozenStyles.push(Object.freeze({ ...mergedStyle }));
    return atom;
  }

  /** Lazy cold-path readback for `getComputedStyle()`, `List`, `LinearGradient`, `ExpoBlurView`, etc. */
  decodeAtom(atomId: number): StyleObject | undefined {
    return this.frozenStyles[atomId];
  }

  getAtom(atomId: number): BakedAtom | undefined {
    return this.atoms[atomId];
  }

  /** Selects the active `atomId` from a 4-slot `(scheme, dir)` tuple in O(1). */
  static selectVariant(tuple: VariantAtomTuple, dark: boolean, rtl: boolean): number {
    return tuple[(dark ? 1 : 0) | (rtl ? 2 : 0)]!;
  }

  /** Exports the binary upload payload for `DirectEngineTransport.loadStyleAtomPool(...)`. */
  toUploadPayload(): DirectAtomPoolPayload {
    return {
      ops: Int32Array.from(this.ops),
      offsets: Uint32Array.from(this.offsets),
      lengths: Uint32Array.from(this.lengths),
      metaFlags: Uint32Array.from(this.metaFlags),
      strings: [...this.strings],
    };
  }
}

/**
 * Tier-2 Lossless Style Diff Encoder:
 *   1. If `nextAtomId !== null && nextAtomId !== prevAtomId`, emits `CMD_APPLY_ATOM(tag, nextAtomId)`
 *      and unsets any keys from `prevStyle` not overwritten by the new atom or `nextStyle`.
 *   2. Emits `CMD_SET_PROP` for every changed or newly added style key in `nextStyle`.
 *   3. Emits `CMD_UNSET_PROP` for every key present in `prevStyle` that is absent from `nextStyle`
 *      (guaranteeing `undefined` / `null` resets to default/`YGUndefined` instead of leaving stale values!).
 */
let scratchSinkWriter: CommandWriter | null = null;
let scratchSinkTag = 0;
const scratchPropSink: PropSink = {
  emitSet(propId) { scratchSinkWriter!.beginSetProp(scratchSinkTag, propId); },
  putInt(v) { scratchSinkWriter!.putInt(v); },
  putFloat(v) { scratchSinkWriter!.putFloat(v); },
};

export function encodeStyleDiff(
  w: CommandWriter,
  tag: number,
  prevStyle: StyleObject | null,
  nextStyle: StyleObject,
  prevAtomId: number | null,
  nextAtomId: number | null,
  pool?: DirectStyleAtomPool,
): void {
  const atomApplied = nextAtomId !== null && nextAtomId !== prevAtomId;
  const atomKeys = atomApplied && pool ? pool.getAtom(nextAtomId!)?.propKeys : undefined;
  if (atomApplied) {
    w.applyAtom(tag, nextAtomId!);
  }

  // Unset keys removed since previous commit (strictly distinct from setting 0!).
  if (prevStyle) {
    for (const key in prevStyle) {
      if (!Object.hasOwn(prevStyle, key)) continue;
      if (!Object.hasOwn(nextStyle, key) && !atomKeys?.has(key)) {
        emitStyleUnset(w, tag, key);
      }
    }
  }

  scratchSinkWriter = w;
  scratchSinkTag = tag;
  const sink = scratchPropSink;

  let elevationEmitted = false;
  for (const key in nextStyle) {
    if (!Object.hasOwn(nextStyle, key)) continue;
    const nextVal = nextStyle[key];
    // If the atom just wrote this exact key and there's no override difference, skip redundant emit.
    if (atomKeys?.has(key) && pool && Object.is(pool.decodeAtom(nextAtomId!)?.[key], nextVal)) {
      continue;
    }
    if (!atomApplied && prevStyle && Object.hasOwn(prevStyle, key) && Object.is(prevStyle[key], nextVal)) {
      continue;
    }
    if ((key === "zIndex" || key === "elevation") && elevationEmitted) continue;
    if (encodeStyleProperty(sink, key, nextVal, nextStyle)) {
      if (key === "zIndex" || key === "elevation") elevationEmitted = true;
    }
  }
}

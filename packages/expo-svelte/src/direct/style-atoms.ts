/**
 * Two-tier lossless binary CSS atoms and diff encoder:
 *   - Tier 1 (`StyleAtomPool`): pre-bakes static merged styles into immutable binary
 *     `(StylePropId, payload...)` slices + 32-bit `AtomMetaFlag` + side-metadata + lazy `decodeAtom()`.
 *   - Tier 2 (`encodeStyleDiff`): emits `CMD_APPLY_ATOM` plus typed `CMD_SET_PROP` overrides
 *     and explicit `CMD_UNSET_PROP` (distinct from `0`, so `undefined` resets to defaults / `YGUndefined`).
 *
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import { parseColorArgb } from "../runtime/color-parse.ts";
import { flattenStyle as flattenStyleBase } from "../runtime/flatten-style.ts";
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

type StyleSpecKind = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
interface StyleSpec {
  readonly kind: StyleSpecKind;
  readonly propId: StylePropIdValue;
  readonly edge: number;
  readonly enumMap?: Readonly<Record<string, number>>;
}

// Unified single-source style specification table (drives both `encodeStyleProperty` and `emitStyleUnset` with 0 drift).
const STYLE_SPECS: Record<string, StyleSpec> = Object.create(null);

function regSpec(key: string, kind: StyleSpecKind, propId: StylePropIdValue, edge = -1, enumMap?: Readonly<Record<string, number>>): void {
  STYLE_SPECS[key] = { kind, propId, edge, enumMap };
}
function regEdges(kind: StyleSpecKind, propId: StylePropIdValue, edges: Readonly<Record<string, number>>): void {
  for (const k in edges) regSpec(k, kind, propId, edges[k]!);
}

regEdges(1, StylePropId.Margin, {
  marginLeft: 0, marginTop: 1, marginRight: 2, marginBottom: 3,
  marginStart: 4, marginEnd: 5, marginHorizontal: 6, marginVertical: 7, margin: 8,
});
regEdges(1, StylePropId.Padding, {
  paddingLeft: 0, paddingTop: 1, paddingRight: 2, paddingBottom: 3,
  paddingStart: 4, paddingEnd: 5, paddingHorizontal: 6, paddingVertical: 7, padding: 8,
});
regEdges(1, StylePropId.Position, {
  left: 0, top: 1, right: 2, bottom: 3, start: 4, end: 5, insetHorizontal: 6, insetVertical: 7, inset: 8,
});
regEdges(1, StylePropId.Gap, { columnGap: 0, rowGap: 1, gap: 2 });
regEdges(2, StylePropId.BorderWidth, {
  borderLeftWidth: 0, borderTopWidth: 1, borderRightWidth: 2, borderBottomWidth: 3,
  borderStartWidth: 4, borderEndWidth: 5, borderWidth: 8,
});
regEdges(3, StylePropId.BorderRadiusEdge, {
  borderRadius: 0, borderTopLeftRadius: 1, borderTopRightRadius: 2, borderBottomRightRadius: 3,
  borderBottomLeftRadius: 4, borderTopStartRadius: 5, borderTopEndRadius: 6,
  borderBottomStartRadius: 7, borderBottomEndRadius: 8,
});
regEdges(4, StylePropId.BorderColorEdge, {
  borderColor: 0, borderLeftColor: 1, borderTopColor: 2, borderRightColor: 3,
  borderBottomColor: 4, borderStartColor: 5, borderEndColor: 6,
});
for (const [k, id] of [
  ["width", StylePropId.Width], ["height", StylePropId.Height],
  ["minWidth", StylePropId.MinWidth], ["minHeight", StylePropId.MinHeight],
  ["maxWidth", StylePropId.MaxWidth], ["maxHeight", StylePropId.MaxHeight],
  ["flexBasis", StylePropId.FlexBasis],
] as const) regSpec(k, 0, id);
for (const [k, id, map] of [
  ["flexDirection", StylePropId.FlexDirection, FLEX_DIR_CODE],
  ["justifyContent", StylePropId.JustifyContent, JUSTIFY_CODE],
  ["alignItems", StylePropId.AlignItems, ALIGN_CODE],
  ["alignSelf", StylePropId.AlignSelf, ALIGN_CODE],
  ["alignContent", StylePropId.AlignContent, ALIGN_CODE],
  ["flexWrap", StylePropId.FlexWrap, WRAP_CODE],
  ["position", StylePropId.PositionType, POS_TYPE_CODE],
  ["display", StylePropId.Display, DISPLAY_CODE],
  ["overflow", StylePropId.Overflow, OVERFLOW_CODE],
  ["direction", StylePropId.Direction, DIR_CODE],
  ["pointerEvents", StylePropId.PointerEvents, PE_CODE],
  ["borderStyle", StylePropId.BorderStyle, BORDER_STYLE_CODE],
] as const) regSpec(k, 5, id, -1, map);
for (const [k, id] of [
  ["flex", StylePropId.Flex], ["flexGrow", StylePropId.FlexGrow],
  ["flexShrink", StylePropId.FlexShrink], ["aspectRatio", StylePropId.AspectRatio],
] as const) regSpec(k, 6, id);
for (const [k, id] of [
  ["backgroundColor", StylePropId.BackgroundColor], ["opacity", StylePropId.Opacity],
  ["visibility", StylePropId.Opacity], ["transform", StylePropId.Transform],
  ["transformOrigin", StylePropId.TransformOrigin], ["boxShadow", StylePropId.BoxShadow],
  ["filter", StylePropId.Filter], ["backgroundImage", StylePropId.LinearGradient],
  ["zIndex", StylePropId.Elevation], ["elevation", StylePropId.Elevation],
] as const) regSpec(k, 7, id);

function parseAngleRad(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return 0;
  const s = raw.trim().toLowerCase();
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return 0;
  if (s.endsWith("rad")) return n;
  if (s.endsWith("turn")) return n * Math.PI * 2;
  if (s.endsWith("grad")) return (n * Math.PI) / 200;
  return (n * Math.PI) / 180;
}

function extractTransform(raw: unknown): [tx: number, ty: number, sx: number, sy: number, rot: number] {
  let a = 1; let b = 0; let c = 0; let d = 1; let tx = 0; let ty = 0;
  if (!Array.isArray(raw)) return [0, 0, 1, 1, 0];
  if (raw.length === 16 && typeof raw[0] === "number") {
    const m = raw as number[];
    const sx = Math.hypot(m[0]!, m[1]!);
    const sy = Math.hypot(m[4]!, m[5]!);
    const rot = (Math.atan2(m[1]!, m[0]!) * 180) / Math.PI;
    return [m[12]!, m[13]!, sx, sy, rot];
  }
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    let a2 = 1; let b2 = 0; let c2 = 0; let d2 = 1; let tx2 = 0; let ty2 = 0;
    if (typeof rec.translateX === "number" && Number.isFinite(rec.translateX)) {
      tx2 = rec.translateX;
    } else if (typeof rec.translateY === "number" && Number.isFinite(rec.translateY)) {
      ty2 = rec.translateY;
    } else if (typeof rec.scale === "number" && Number.isFinite(rec.scale)) {
      a2 = rec.scale; d2 = rec.scale;
    } else if (typeof rec.scaleX === "number" && Number.isFinite(rec.scaleX)) {
      a2 = rec.scaleX;
    } else if (typeof rec.scaleY === "number" && Number.isFinite(rec.scaleY)) {
      d2 = rec.scaleY;
    } else if (rec.rotate !== undefined || rec.rotateZ !== undefined) {
      const rad = parseAngleRad(rec.rotate !== undefined ? rec.rotate : rec.rotateZ);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      a2 = cos; b2 = sin; c2 = -sin; d2 = cos;
    } else if (Array.isArray(rec.matrix) && rec.matrix.length === 16) {
      const m = rec.matrix as number[];
      a2 = m[0] ?? 1; b2 = m[1] ?? 0; c2 = m[4] ?? 0; d2 = m[5] ?? 1; tx2 = m[12] ?? 0; ty2 = m[13] ?? 0;
    } else {
      continue;
    }
    const na = a2 * a + b2 * c;
    const nb = a2 * b + b2 * d;
    const nc = c2 * a + d2 * c;
    const nd = c2 * b + d2 * d;
    const ntx = tx2 * a + ty2 * c + tx;
    const nty = tx2 * b + ty2 * d + ty;
    a = na; b = nb; c = nc; d = nd; tx = ntx; ty = nty;
  }
  const det = a * d - b * c;
  const sx = Math.hypot(a, b);
  const sy = (det < 0 ? -1 : 1) * Math.hypot(c, d);
  const rot = (Math.atan2(b, a) * 180) / Math.PI;
  return [
    Number.isFinite(tx) ? tx : 0,
    Number.isFinite(ty) ? ty : 0,
    Number.isFinite(sx) ? sx : 1,
    Number.isFinite(sy) ? sy : 1,
    Number.isFinite(rot) ? rot : 0,
  ];
}

function parseOriginAxis(part: unknown, isY: boolean): [unit: number, value: number] {
  if (typeof part === "number" && Number.isFinite(part)) return [1, part];
  if (typeof part !== "string") return [0, 0];
  const s = part.trim().toLowerCase();
  if (s === "center") return [2, 50];
  if (!isY && s === "left") return [2, 0];
  if (!isY && s === "right") return [2, 100];
  if (isY && s === "top") return [2, 0];
  if (isY && s === "bottom") return [2, 100];
  if (s.endsWith("%")) {
    const n = Number.parseFloat(s.slice(0, -1));
    if (Number.isFinite(n)) return [2, n];
  }
  const n = Number.parseFloat(s);
  if (Number.isFinite(n)) return [1, n];
  return [0, 0];
}

function parseTransformOriginAxes(val: unknown): [xu: number, xv: number, yu: number, yv: number] {
  let xPart: unknown;
  let yPart: unknown;
  if (Array.isArray(val)) {
    xPart = val[0];
    yPart = val[1];
  } else if (typeof val === "string") {
    const parts = val.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) {
      const p0 = parts[0]!.toLowerCase();
      if (p0 === "top" || p0 === "bottom") {
        xPart = "50%";
        yPart = p0;
      } else {
        xPart = parts[0];
        yPart = "50%";
      }
    } else if (parts.length >= 2) {
      const p0 = parts[0]!.toLowerCase();
      const p1 = parts[1]!.toLowerCase();
      if (p0 === "top" || p0 === "bottom" || p1 === "left" || p1 === "right") {
        xPart = parts[1];
        yPart = parts[0];
      } else {
        xPart = parts[0];
        yPart = parts[1];
      }
    }
  }
  const [xu, xv] = parseOriginAxis(xPart, false);
  const [yu, yv] = parseOriginAxis(yPart, true);
  return [xu, xv, yu, yv];
}

export function normalizeTransformOriginForNative(val: unknown): [number | string, number | string, number] | null {
  if (val === null || val === undefined) return null;
  const [xu, xv, yu, yv] = parseTransformOriginAxes(val);
  const fmt = (u: number, v: number): number | string => (u === 2 ? `${v}%` : u === 1 ? v : "50%");
  return [fmt(xu, xv), fmt(yu, yv), 0];
}

export interface ParsedShadow {
  offsetX: number;
  offsetY: number;
  blurRadius: number;
  spreadDistance: number;
  color: number;
  inset: boolean;
}

function parsePxNum(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const n = Number.parseFloat(raw);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function splitTopLevel(s: string, bySpaces: boolean): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (i === s.length || (depth === 0 && (bySpaces ? (ch === " " || ch === "\t" || ch === "\n") : ch === ","))) {
      const part = bySpaces ? s.slice(start, i) : s.slice(start, i).trim();
      if (part.length > 0) out.push(part);
      start = i + 1;
    }
  }
  return out;
}

const splitTopLevelCommas = (s: string) => splitTopLevel(s, false);
const splitTopLevelSpaces = (s: string) => splitTopLevel(s, true);

function isCurrentColorKeyword(v: unknown): boolean {
  return typeof v === "string" && v.length === 12 && v.toLowerCase() === "currentcolor";
}

function resolveColorOrCurrent(raw: unknown, currentColorArgb: number): number {
  if (isCurrentColorKeyword(raw)) return currentColorArgb;
  if (typeof raw === "string" || typeof raw === "number") return parseColorArgb(raw);
  return 0xff000000 | 0;
}

export function parseBoxShadows(raw: unknown, currentColorArgb = 0xff000000 | 0): ParsedShadow[] {
  if (!raw || raw === "none") return [];
  if (typeof raw === "string") {
    const layers: ParsedShadow[] = [];
    for (const part of splitTopLevelCommas(raw)) {
      if (layers.length >= 32) break;
      const tokens = splitTopLevelSpaces(part);
      const lengths: number[] = [];
      let inset = false;
      let color = 0xff000000 | 0;
      for (const tok of tokens) {
        const lower = tok.toLowerCase();
        if (lower === "inset") { inset = true; continue; }
        if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:px)?$/i.test(tok)) {
          lengths.push(Number.parseFloat(tok));
          continue;
        }
        color = lower === "currentcolor" ? currentColorArgb : parseColorArgb(tok);
      }
      if (lengths.length >= 2) {
        layers.push({
          offsetX: lengths[0] ?? 0,
          offsetY: lengths[1] ?? 0,
          blurRadius: lengths[2] ?? 0,
          spreadDistance: lengths[3] ?? 0,
          color,
          inset,
        });
      }
    }
    return layers;
  }
  const list = Array.isArray(raw) ? raw : [raw];
  const layers: ParsedShadow[] = [];
  for (let i = 0; i < list.length && layers.length < 32; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    layers.push({
      offsetX: parsePxNum(rec.offsetX),
      offsetY: parsePxNum(rec.offsetY),
      blurRadius: parsePxNum(rec.blurRadius),
      spreadDistance: parsePxNum(rec.spreadDistance),
      color: rec.color !== undefined ? resolveColorOrCurrent(rec.color, currentColorArgb) : (0xff000000 | 0),
      inset: rec.inset === true || rec.inset === 1,
    });
  }
  return layers;
}

interface ParsedLinearGradient {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  stops: Array<{ color: number; position: number }>;
}

const MAX_GRADIENT_STOPS = 16;

function directionEndpoints(dirRaw: string): [number, number, number, number] | null {
  const s = dirRaw.trim().toLowerCase().replace(/\s+/g, " ");
  if (s === "to top") return [0.5, 1, 0.5, 0];
  if (s === "to bottom") return [0.5, 0, 0.5, 1];
  if (s === "to right") return [0, 0.5, 1, 0.5];
  if (s === "to left") return [1, 0.5, 0, 0.5];
  if (s === "to top right" || s === "to right top") return [0, 1, 1, 0];
  if (s === "to bottom right" || s === "to right bottom") return [0, 0, 1, 1];
  if (s === "to bottom left" || s === "to left bottom") return [1, 0, 0, 1];
  if (s === "to top left" || s === "to left top") return [1, 1, 0, 0];
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)$/.test(s)) {
    const rad = parseAngleRad(s);
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const len = Math.abs(dx) + Math.abs(dy);
    const hx = 0.5 * dx * len;
    const hy = 0.5 * dy * len;
    return [0.5 - hx, 0.5 - hy, 0.5 + hx, 0.5 + hy];
  }
  return null;
}

function parseStopPosition(token: string): number | null {
  const s = token.trim();
  if (s.endsWith("%")) {
    const n = Number.parseFloat(s.slice(0, -1));
    if (Number.isFinite(n)) return Math.max(0, Math.min(1, n / 100));
    return null;
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) {
    const n = Number.parseFloat(s);
    if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
  }
  return null;
}

function finalizeGradientStops(
  rawStops: Array<{ color: number; position: number | null }>,
): Array<{ color: number; position: number }> {
  const count = Math.min(rawStops.length, MAX_GRADIENT_STOPS);
  if (count < 2) return [];
  const positions = new Array<number | null>(count);
  for (let i = 0; i < count; i++) positions[i] = rawStops[i]!.position;
  if (positions[0] === null) positions[0] = 0;
  if (positions[count - 1] === null) positions[count - 1] = 1;
  // Distribute runs of unspecified positions linearly between enclosing specified stops.
  let i = 0;
  while (i < count) {
    if (positions[i] !== null) { i++; continue; }
    let j = i;
    while (j < count && positions[j] === null) j++;
    const startVal = positions[i - 1] ?? 0;
    const endVal = positions[j] ?? 1;
    const steps = j - (i - 1);
    for (let k = i; k < j; k++) {
      positions[k] = startVal + ((endVal - startVal) * (k - (i - 1))) / steps;
    }
    i = j;
  }
  const out: Array<{ color: number; position: number }> = [];
  let floor = 0;
  for (let k = 0; k < count; k++) {
    const p = Math.max(floor, Math.min(1, positions[k] ?? 0));
    floor = p;
    out.push({ color: rawStops[k]!.color, position: p });
  }
  return out;
}

/** Parses CSS `linear-gradient(...)` string or RN structured `[{ type: "linear-gradient", ... }]`. */
function parseLinearGradient(raw: unknown, currentColorArgb: number): ParsedLinearGradient | null {
  if (!raw || raw === "none") return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const match = /^linear-gradient\s*\(([\s\S]*)\)$/i.exec(trimmed);
    if (!match) return null;
    const args = splitTopLevelCommas(match[1]!);
    if (args.length < 2) return null;
    let x0 = 0.5; let y0 = 0; let x1 = 0.5; let y1 = 1;
    let stopStart = 0;
    const dir = directionEndpoints(args[0]!);
    if (dir) {
      [x0, y0, x1, y1] = dir;
      stopStart = 1;
    }
    const rawStops: Array<{ color: number; position: number | null }> = [];
    for (let i = stopStart; i < args.length && rawStops.length < MAX_GRADIENT_STOPS; i++) {
      const tokens = splitTopLevelSpaces(args[i]!);
      if (tokens.length === 0) continue;
      const colorTok = tokens[0]!;
      const color = colorTok.toLowerCase() === "currentcolor" ? currentColorArgb : parseColorArgb(colorTok);
      if (tokens.length === 1) {
        rawStops.push({ color, position: null });
      } else {
        for (let t = 1; t < tokens.length && rawStops.length < MAX_GRADIENT_STOPS; t++) {
          const pos = parseStopPosition(tokens[t]!);
          rawStops.push({ color, position: pos });
        }
      }
    }
    const stops = finalizeGradientStops(rawStops);
    return stops.length >= 2 ? { x0, y0, x1, y1, stops } : null;
  }
  // React Native 0.76+ structured `backgroundImage: [{ type: "linear-gradient", direction, colorStops }]`
  const entry = Array.isArray(raw) ? raw[0] : raw;
  if (entry && typeof entry === "object") {
    const rec = entry as Record<string, unknown>;
    if (rec.type === "linear-gradient" && Array.isArray(rec.colorStops)) {
      let x0 = 0.5; let y0 = 0; let x1 = 0.5; let y1 = 1;
      if (typeof rec.direction === "string") {
        const dir = directionEndpoints(rec.direction);
        if (dir) [x0, y0, x1, y1] = dir;
      } else if (typeof rec.direction === "number" && Number.isFinite(rec.direction)) {
        const dir = directionEndpoints(`${rec.direction}deg`);
        if (dir) [x0, y0, x1, y1] = dir;
      }
      const rawStops: Array<{ color: number; position: number | null }> = [];
      for (const s of rec.colorStops as Array<Record<string, unknown>>) {
        if (!s || typeof s !== "object") continue;
        const color = resolveColorOrCurrent(s.color, currentColorArgb);
        const posArr = Array.isArray(s.positions) ? s.positions : s.position !== undefined ? [s.position] : [];
        if (posArr.length === 0) {
          rawStops.push({ color, position: null });
        } else {
          for (const p of posArr) {
            const parsed = typeof p === "number" ? Math.max(0, Math.min(1, p)) : typeof p === "string" ? parseStopPosition(p) : null;
            rawStops.push({ color, position: parsed });
          }
        }
      }
      const stops = finalizeGradientStops(rawStops);
      return stops.length >= 2 ? { x0, y0, x1, y1, stops } : null;
    }
  }
  return null;
}

const FILTER_OP_CODE: Readonly<Record<string, number>> = {
  blur: 0,
  brightness: 1,
  contrast: 2,
  grayscale: 3,
  hueRotate: 4,
  invert: 5,
  opacity: 6,
  saturate: 7,
  sepia: 8,
  dropShadow: 9,
};

function parseFilters(raw: unknown, currentColorArgb: number): Array<{ op: number; a: number; b: number; c: number; color: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ op: number; a: number; b: number; c: number; color: number }> = [];
  for (let i = 0; i < raw.length && out.length < 32; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    for (const k in rec) {
      if (!Object.hasOwn(rec, k) || !Object.hasOwn(FILTER_OP_CODE, k)) continue;
      const op = FILTER_OP_CODE[k]!;
      const v = rec[k];
      if (op === 9 && v && typeof v === "object") {
        const ds = v as Record<string, unknown>;
        out.push({
          op,
          a: parsePxNum(ds.offsetX),
          b: parsePxNum(ds.offsetY),
          c: parsePxNum(ds.standardDeviation ?? ds.blurRadius),
          color: ds.color !== undefined ? resolveColorOrCurrent(ds.color, currentColorArgb) : (0xff000000 | 0),
        });
      } else if (typeof v === "number" && Number.isFinite(v)) {
        out.push({ op, a: v, b: 0, c: 0, color: 0 });
      } else if (typeof v === "string") {
        const num = Number.parseFloat(v);
        if (Number.isFinite(num)) {
          const scaled = v.endsWith("%") ? num / 100 : v.endsWith("rad") ? (num * 180) / Math.PI : num;
          out.push({ op, a: scaled, b: 0, c: 0, color: 0 });
        }
      }
    }
  }
  return out;
}

/** Flattens arbitrary nested RN/Svelte style arrays into one plain merged object (last key wins, `null` deletes). */
export function flattenStyle(input: unknown, out: Record<string, unknown> = {}): Record<string, unknown> {
  return flattenStyleBase(input, out, true);
}

/** Computes the 32-bit `AtomMetaFlag` word and side-metadata for a flattened style object. */
function analyzeStyleMeta(style: StyleObject): { metaFlags: number; sideMeta: AtomSideMeta } {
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
  if (typeof val !== "number" || !Number.isFinite(val)) return false;
  sink.emitSet(propId);
  sink.putInt(edge);
  sink.putFloat(val);
  return true;
}

function emitBorderRadius(sink: PropSink, edge: number, val: unknown): boolean {
  if (typeof val === "number" && Number.isFinite(val)) {
    sink.emitSet(StylePropId.BorderRadiusEdge);
    sink.putInt(edge);
    sink.putFloat(val);
    return true;
  }
  if (typeof val === "string" && val.endsWith("%")) {
    const pct = Number.parseFloat(val.slice(0, -1));
    if (Number.isFinite(pct)) {
      sink.emitSet(StylePropId.BorderRadiusPercent);
      sink.putInt(edge);
      sink.putFloat(pct);
      return true;
    }
  }
  return false;
}

function emitEdgeColor(sink: PropSink, edge: number, val: unknown, currentColorArgb: number): boolean {
  if (val === undefined || val === null) return false;
  sink.emitSet(StylePropId.BorderColorEdge);
  sink.putInt(edge);
  sink.putInt(isCurrentColorKeyword(val) ? currentColorArgb : typeof val === "string" || typeof val === "number" ? parseColorArgb(val) : 0);
  return true;
}

/** Encodes a single style key/value into `(propId, payload...)` via `STYLE_SPECS` (O(1), 0 allocations). */
function encodeStyleProperty(sink: PropSink, key: string, val: unknown, fullStyle: StyleObject, currentColorArgb = 0xff000000 | 0): boolean {
  const spec = STYLE_SPECS[key];
  if (spec === undefined) return false;
  switch (spec.kind) {
    case 0: return emitLengthProp(sink, spec.propId, val);
    case 1: return emitEdgeLength(sink, spec.propId, spec.edge, val);
    case 2: return emitEdgeFloat(sink, spec.propId, spec.edge, val);
    case 3: return emitBorderRadius(sink, spec.edge, val);
    case 4: return emitEdgeColor(sink, spec.edge, val, currentColorArgb);
    case 5: {
      const enumMap = spec.enumMap;
      if (enumMap && typeof val === "string" && Object.hasOwn(enumMap, val)) {
        sink.emitSet(spec.propId); sink.putInt(enumMap[val]!); return true;
      }
      return false;
    }
    case 6:
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(spec.propId); sink.putFloat(val); return true;
      }
      return false;
    case 7:
      break;
  }
  switch (key) {
    case "backgroundColor":
      if (typeof val === "string" || typeof val === "number") {
        sink.emitSet(StylePropId.BackgroundColor);
        sink.putInt(isCurrentColorKeyword(val) ? currentColorArgb : parseColorArgb(val));
        return true;
      }
      return false;
    case "opacity":
      if (typeof val === "number" && Number.isFinite(val)) {
        sink.emitSet(StylePropId.Opacity); sink.putFloat(fullStyle.visibility === "hidden" ? 0 : val); return true;
      }
      return false;
    case "visibility":
      if (val === "hidden") { sink.emitSet(StylePropId.Opacity); sink.putFloat(0); return true; }
      if (val === "visible") {
        sink.emitSet(StylePropId.Opacity);
        sink.putFloat(typeof fullStyle.opacity === "number" ? fullStyle.opacity : 1);
        return true;
      }
      return false;
    case "transform": {
      const [tx, ty, sx, sy, rot] = extractTransform(val);
      sink.emitSet(StylePropId.Transform);
      sink.putFloat(tx); sink.putFloat(ty); sink.putFloat(sx); sink.putFloat(sy); sink.putFloat(rot);
      return true;
    }
    case "transformOrigin": {
      const [xu, xv, yu, yv] = parseTransformOriginAxes(val);
      sink.emitSet(StylePropId.TransformOrigin);
      sink.putInt(xu); sink.putFloat(xv); sink.putInt(yu); sink.putFloat(yv);
      return true;
    }
    case "boxShadow": {
      const layers = parseBoxShadows(val, currentColorArgb);
      sink.emitSet(StylePropId.BoxShadow);
      sink.putInt(layers.length);
      for (let i = 0; i < layers.length; i++) {
        const s = layers[i]!;
        sink.putFloat(s.offsetX); sink.putFloat(s.offsetY); sink.putFloat(s.blurRadius);
        sink.putFloat(s.spreadDistance); sink.putInt(s.color); sink.putInt(s.inset ? 1 : 0);
      }
      return true;
    }
    case "filter": {
      const items = parseFilters(val, currentColorArgb);
      sink.emitSet(StylePropId.Filter);
      sink.putInt(items.length);
      for (let i = 0; i < items.length; i++) {
        const f = items[i]!;
        sink.putInt(f.op); sink.putFloat(f.a); sink.putFloat(f.b); sink.putFloat(f.c); sink.putInt(f.color);
      }
      return true;
    }
    case "backgroundImage": {
      const grad = parseLinearGradient(val, currentColorArgb);
      sink.emitSet(StylePropId.LinearGradient);
      if (!grad) { sink.putInt(0); return true; }
      sink.putInt(grad.stops.length);
      sink.putFloat(grad.x0); sink.putFloat(grad.y0); sink.putFloat(grad.x1); sink.putFloat(grad.y1);
      for (let i = 0; i < grad.stops.length; i++) {
        const s = grad.stops[i]!;
        sink.putInt(s.color); sink.putFloat(s.position);
      }
      return true;
    }
    case "zIndex":
    case "elevation": {
      const z = typeof fullStyle.zIndex === "number" && Number.isFinite(fullStyle.zIndex) ? fullStyle.zIndex : 0;
      const el = typeof fullStyle.elevation === "number" && Number.isFinite(fullStyle.elevation) ? fullStyle.elevation : 0;
      sink.emitSet(StylePropId.Elevation); sink.putFloat(z); sink.putFloat(el);
      return true;
    }
    default:
      return false;
  }
}

/** Emits an explicit `CMD_UNSET_PROP` when a previously-set style property disappears (`undefined` or `null`). */
function emitStyleUnset(w: CommandWriter, tag: number, key: string): void {
  const spec = STYLE_SPECS[key];
  if (spec === undefined) return;
  if (spec.edge >= 0) w.unsetProp(tag, spec.propId, spec.edge);
  else w.unsetProp(tag, spec.propId);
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
  private atoms: BakedAtom[] = [];
  private frozenStyles: Readonly<Record<string, unknown>>[] = [];

  get size(): number {
    return this.atoms.length;
  }

  get opCount(): number {
    return this.ops.length;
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
      strings: [],
    };
  }
}

/**
 * Tier-2 Lossless Style Diff Encoder:
 *   1. If `nextAtomId !== null && nextAtomId !== prevAtomId`, emits `CMD_APPLY_ATOM(tag, nextAtomId)`
 *      and unsets any keys from `prevStyle` not overwritten by the new atom or `nextStyle`.
 *   2. Emits `CMD_SET_PROP` for every changed or newly added style key in `nextStyle`.
 *   3. Emits `CMD_UNSET_PROP` for every key present in `prevStyle` that is absent from `nextStyle`
 *      so `undefined` / `null` resets to default / `YGUndefined`.
 */
let scratchSinkWriter: CommandWriter | null = null;
let scratchSinkTag = 0;
const scratchPropSink: PropSink = {
  emitSet(propId) { scratchSinkWriter!.beginSetProp(scratchSinkTag, propId); },
  putInt(v) { scratchSinkWriter!.putInt(v); },
  putFloat(v) { scratchSinkWriter!.putFloat(v); },
};

function isDefinedStyleVal(v: unknown): boolean {
  return v !== undefined && v !== null;
}

function valueContainsCurrentColor(v: unknown): boolean {
  if (typeof v === "string") {
    return v.length >= 12 && v.toLowerCase().includes("currentcolor");
  }
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (valueContainsCurrentColor(v[i])) return true;
    }
    return false;
  }
  if (v && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    for (const k in rec) {
      if (Object.hasOwn(rec, k) && valueContainsCurrentColor(rec[k])) return true;
    }
  }
  return false;
}

function isCurrentColorValue(key: string, v: unknown): boolean {
  if (isCurrentColorKeyword(v)) return true;
  if (key === "boxShadow" || key === "backgroundImage" || key === "filter") {
    return valueContainsCurrentColor(v);
  }
  return false;
}

/** True if `style` references CSS `currentColor` on any visual prop so theme/color inheritance triggers a refresh. */
export function styleUsesCurrentColor(style: StyleObject): boolean {
  for (const key in style) {
    if (!Object.hasOwn(style, key)) continue;
    if (isCurrentColorValue(key, style[key])) return true;
  }
  return false;
}

export function encodeStyleDiff(
  w: CommandWriter,
  tag: number,
  prevStyle: StyleObject | null,
  nextStyle: StyleObject,
  prevAtomId: number | null,
  nextAtomId: number | null,
  pool?: DirectStyleAtomPool,
  currentColorArgb = 0xff000000 | 0,
  currentColorChanged = false,
): void {
  const appliedAtomId = nextAtomId !== null && nextAtomId !== prevAtomId ? nextAtomId : null;
  const atomKeys = appliedAtomId !== null && pool ? pool.getAtom(appliedAtomId)?.propKeys : undefined;
  if (appliedAtomId !== null) {
    w.applyAtom(tag, appliedAtomId);
  }

  // Unset keys removed OR explicitly transitioned to `undefined`/`null` on single-object fast-path styles.
  // Coupled pairs (`opacity`/`visibility` -> Opacity, `zIndex`/`elevation` -> Elevation) share one
  // wire prop ID: if a removed key's sibling still holds a defined value in `nextStyle` (or the applied atom),
  // skip unsetting and force-re-emit the surviving sibling so it isn't clobbered.
  let forceEmitOpacity = false;
  let forceEmitElevation = false;
  if (prevStyle) {
    for (const key in prevStyle) {
      if (!Object.hasOwn(prevStyle, key)) continue;
      if (!isDefinedStyleVal(prevStyle[key])) continue;
      const hasNext = Object.hasOwn(nextStyle, key) && isDefinedStyleVal(nextStyle[key]);
      if (!hasNext && !atomKeys?.has(key)) {
        if (key === "visibility" && ((Object.hasOwn(nextStyle, "opacity") && isDefinedStyleVal(nextStyle.opacity)) || atomKeys?.has("opacity"))) {
          forceEmitOpacity = true;
          continue;
        }
        if (key === "opacity" && ((Object.hasOwn(nextStyle, "visibility") && isDefinedStyleVal(nextStyle.visibility)) || atomKeys?.has("visibility"))) {
          forceEmitOpacity = true;
          continue;
        }
        if (key === "zIndex" && ((Object.hasOwn(nextStyle, "elevation") && isDefinedStyleVal(nextStyle.elevation)) || atomKeys?.has("elevation"))) {
          forceEmitElevation = true;
          continue;
        }
        if (key === "elevation" && ((Object.hasOwn(nextStyle, "zIndex") && isDefinedStyleVal(nextStyle.zIndex)) || atomKeys?.has("zIndex"))) {
          forceEmitElevation = true;
          continue;
        }
        emitStyleUnset(w, tag, key);
      }
    }
  }
  // If an applied atom defines a key that an inline override explicitly nulled out (deleted by flattenStyle),
  // unset it immediately after `applyAtom` so the atom's default does not stick on native.
  if (atomKeys) {
    for (const key of atomKeys) {
      if (Object.hasOwn(nextStyle, key) && isDefinedStyleVal(nextStyle[key])) continue;
      if (key === "visibility" && Object.hasOwn(nextStyle, "opacity") && isDefinedStyleVal(nextStyle.opacity)) {
        forceEmitOpacity = true;
        continue;
      }
      if (key === "opacity" && Object.hasOwn(nextStyle, "visibility") && isDefinedStyleVal(nextStyle.visibility)) {
        forceEmitOpacity = true;
        continue;
      }
      if (key === "zIndex" && Object.hasOwn(nextStyle, "elevation") && isDefinedStyleVal(nextStyle.elevation)) {
        forceEmitElevation = true;
        continue;
      }
      if (key === "elevation" && Object.hasOwn(nextStyle, "zIndex") && isDefinedStyleVal(nextStyle.zIndex)) {
        forceEmitElevation = true;
        continue;
      }
      emitStyleUnset(w, tag, key);
    }
  }

  scratchSinkWriter = w;
  scratchSinkTag = tag;
  try {
    let elevationEmitted = false;
    for (const key in nextStyle) {
      if (!Object.hasOwn(nextStyle, key)) continue;
      const nextVal = nextStyle[key];
      if (!isDefinedStyleVal(nextVal)) continue;
      const usesCurrentColor = isCurrentColorValue(key, nextVal);
      const forceSibling =
        (forceEmitOpacity && (key === "opacity" || key === "visibility")) ||
        (forceEmitElevation && (key === "zIndex" || key === "elevation")) ||
        (usesCurrentColor && (currentColorChanged || (appliedAtomId !== null && currentColorArgb !== (0xff000000 | 0))));
      // If the atom just wrote this exact key and there's no override difference, skip redundant emit.
      if (!forceSibling && appliedAtomId !== null && atomKeys?.has(key) && pool && Object.is(pool.decodeAtom(appliedAtomId)?.[key], nextVal)) {
        continue;
      }
      if (!forceSibling && appliedAtomId === null && prevStyle && Object.hasOwn(prevStyle, key) && Object.is(prevStyle[key], nextVal)) {
        continue;
      }
      if ((key === "zIndex" || key === "elevation") && elevationEmitted) continue;
      if (encodeStyleProperty(scratchPropSink, key, nextVal, nextStyle, currentColorArgb)) {
        if (key === "zIndex" || key === "elevation") elevationEmitted = true;
      }
    }
  } finally {
    scratchSinkWriter = null;
  }
}

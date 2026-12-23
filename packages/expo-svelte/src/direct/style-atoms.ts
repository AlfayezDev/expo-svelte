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

function splitTopLevelCommas(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (i === s.length || (depth === 0 && ch === ",")) {
      const part = s.slice(start, i).trim();
      if (part.length > 0) out.push(part);
      start = i + 1;
    }
  }
  return out;
}

function splitTopLevelSpaces(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    const ch = s[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (i === s.length || (depth === 0 && (ch === " " || ch === "\t" || ch === "\n"))) {
      if (i > start) out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  return out;
}

function resolveColorOrCurrent(raw: unknown, currentColorArgb: number): number {
  if (raw === "currentColor") return currentColorArgb;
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
  sink.putInt(val === "currentColor" ? currentColorArgb : typeof val === "string" || typeof val === "number" ? parseColorArgb(val) : 0);
  return true;
}

/** Encodes a single style key/value into `(propId, payload...)` via a single O(1) switch with zero tuple allocations. */
function encodeStyleProperty(sink: PropSink, key: string, val: unknown, fullStyle: StyleObject, currentColorArgb = 0xff000000 | 0): boolean {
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

    case "borderRadius": return emitBorderRadius(sink, 0, val);
    case "borderTopLeftRadius": return emitBorderRadius(sink, 1, val);
    case "borderTopRightRadius": return emitBorderRadius(sink, 2, val);
    case "borderBottomRightRadius": return emitBorderRadius(sink, 3, val);
    case "borderBottomLeftRadius": return emitBorderRadius(sink, 4, val);
    case "borderTopStartRadius": return emitBorderRadius(sink, 5, val);
    case "borderTopEndRadius": return emitBorderRadius(sink, 6, val);
    case "borderBottomStartRadius": return emitBorderRadius(sink, 7, val);
    case "borderBottomEndRadius": return emitBorderRadius(sink, 8, val);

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

    case "borderColor": return emitEdgeColor(sink, 0, val, currentColorArgb);
    case "borderLeftColor": return emitEdgeColor(sink, 1, val, currentColorArgb);
    case "borderTopColor": return emitEdgeColor(sink, 2, val, currentColorArgb);
    case "borderRightColor": return emitEdgeColor(sink, 3, val, currentColorArgb);
    case "borderBottomColor": return emitEdgeColor(sink, 4, val, currentColorArgb);
    case "borderStartColor": return emitEdgeColor(sink, 5, val, currentColorArgb);
    case "borderEndColor": return emitEdgeColor(sink, 6, val, currentColorArgb);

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
        sink.putFloat(s.offsetX);
        sink.putFloat(s.offsetY);
        sink.putFloat(s.blurRadius);
        sink.putFloat(s.spreadDistance);
        sink.putInt(s.color);
        sink.putInt(s.inset ? 1 : 0);
      }
      return true;
    }
    case "filter": {
      const items = parseFilters(val, currentColorArgb);
      sink.emitSet(StylePropId.Filter);
      sink.putInt(items.length);
      for (let i = 0; i < items.length; i++) {
        const f = items[i]!;
        sink.putInt(f.op);
        sink.putFloat(f.a);
        sink.putFloat(f.b);
        sink.putFloat(f.c);
        sink.putInt(f.color);
      }
      return true;
    }
    case "backgroundImage": {
      const grad = parseLinearGradient(val, currentColorArgb);
      sink.emitSet(StylePropId.LinearGradient);
      if (!grad) {
        sink.putInt(0);
        return true;
      }
      sink.putInt(grad.stops.length);
      sink.putFloat(grad.x0);
      sink.putFloat(grad.y0);
      sink.putFloat(grad.x1);
      sink.putFloat(grad.y1);
      for (let i = 0; i < grad.stops.length; i++) {
        const s = grad.stops[i]!;
        sink.putInt(s.color);
        sink.putFloat(s.position);
      }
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
function emitStyleUnset(w: CommandWriter, tag: number, key: string): void {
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
    case "flexDirection": w.unsetProp(tag, StylePropId.FlexDirection); break;
    case "justifyContent": w.unsetProp(tag, StylePropId.JustifyContent); break;
    case "alignItems": w.unsetProp(tag, StylePropId.AlignItems); break;
    case "alignSelf": w.unsetProp(tag, StylePropId.AlignSelf); break;
    case "alignContent": w.unsetProp(tag, StylePropId.AlignContent); break;
    case "flexWrap": w.unsetProp(tag, StylePropId.FlexWrap); break;
    case "position": w.unsetProp(tag, StylePropId.PositionType); break;
    case "overflow": w.unsetProp(tag, StylePropId.Overflow); break;
    case "direction": w.unsetProp(tag, StylePropId.Direction); break;
    case "backgroundColor": w.unsetProp(tag, StylePropId.BackgroundColor); break;
    case "opacity":
    case "visibility": w.unsetProp(tag, StylePropId.Opacity); break;
    case "transform": w.unsetProp(tag, StylePropId.Transform); break;
    case "transformOrigin": w.unsetProp(tag, StylePropId.TransformOrigin); break;
    case "pointerEvents": w.unsetProp(tag, StylePropId.PointerEvents); break;
    case "zIndex":
    case "elevation": w.unsetProp(tag, StylePropId.Elevation); break;
    case "borderStyle": w.unsetProp(tag, StylePropId.BorderStyle); break;
    case "boxShadow": w.unsetProp(tag, StylePropId.BoxShadow); break;
    case "filter": w.unsetProp(tag, StylePropId.Filter); break;
    case "backgroundImage": w.unsetProp(tag, StylePropId.LinearGradient); break;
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

function isCurrentColorValue(key: string, v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (v.length === 12 && v.toLowerCase() === "currentcolor") return true;
  if ((key === "boxShadow" || key === "backgroundImage" || key === "filter") && v.toLowerCase().includes("currentcolor")) {
    return true;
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
  const atomApplied = nextAtomId !== null && nextAtomId !== prevAtomId;
  const atomKeys = atomApplied && pool ? pool.getAtom(nextAtomId!)?.propKeys : undefined;
  if (atomApplied) {
    w.applyAtom(tag, nextAtomId!);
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
        const hasNextOpacity = (Object.hasOwn(nextStyle, "opacity") && isDefinedStyleVal(nextStyle.opacity)) || Boolean(atomKeys?.has("opacity"));
        const hasNextVisibility = (Object.hasOwn(nextStyle, "visibility") && isDefinedStyleVal(nextStyle.visibility)) || Boolean(atomKeys?.has("visibility"));
        const hasNextZIndex = (Object.hasOwn(nextStyle, "zIndex") && isDefinedStyleVal(nextStyle.zIndex)) || Boolean(atomKeys?.has("zIndex"));
        const hasNextElevation = (Object.hasOwn(nextStyle, "elevation") && isDefinedStyleVal(nextStyle.elevation)) || Boolean(atomKeys?.has("elevation"));
        if (key === "visibility" && hasNextOpacity) {
          forceEmitOpacity = true;
          continue;
        }
        if (key === "opacity" && hasNextVisibility) {
          forceEmitOpacity = true;
          continue;
        }
        if (key === "zIndex" && hasNextElevation) {
          forceEmitElevation = true;
          continue;
        }
        if (key === "elevation" && hasNextZIndex) {
          forceEmitElevation = true;
          continue;
        }
        emitStyleUnset(w, tag, key);
      }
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
        (usesCurrentColor && (currentColorChanged || (atomApplied && currentColorArgb !== (0xff000000 | 0))));
      // If the atom just wrote this exact key and there's no override difference, skip redundant emit.
      if (!forceSibling && atomKeys?.has(key) && pool && Object.is(pool.decodeAtom(nextAtomId!)?.[key], nextVal)) {
        continue;
      }
      if (!forceSibling && !atomApplied && prevStyle && Object.hasOwn(prevStyle, key) && Object.is(prevStyle[key], nextVal)) {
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

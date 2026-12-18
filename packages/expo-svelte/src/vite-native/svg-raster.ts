/**
 * Opt-in build-time monochrome SVG icon rasterizer & barrel import rewriter.
 *
 * For `.svelte` components inside configured `rasterizeSvgPackages` (e.g. `["@lucide/svelte"]`) whose
 * geometry is static and monochrome, rasterizes a `@3x` (default `72×72` = `24dp @3x`)
 * white-on-transparent RGBA PNG cached by content hash under `<cacheDir>/icons/<hash>@3x.png` and emits
 * a `<RasterIcon>` wrapper rendering `<native-image tintColor>` instead of `RNSVG` Fabric views,
 * with automatic synchronous fallback to `react-native-svg` for custom `strokeWidth`, multi-color fills,
 * animated SVG props, or children snippets.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { svelteCompiler } from "../svelte-compiler.ts";
import { isObjectPropertyNode, parseAstSync, readKeyName, readNumericLiteral, readStringLiteral, walkAst, type AstNode } from "./oxc.ts";

export type IconNodeTuple = readonly [string, Readonly<Record<string, string | number>>];

export type StaticMonochromeIcon = {
  readonly name?: string;
  readonly viewBox: readonly [number, number, number, number];
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly defaultFill: string;
  readonly defaultStroke: string;
  readonly defaultStrokeWidth: number;
  readonly defaultStrokeLinecap: "butt" | "round" | "square";
  readonly defaultStrokeLinejoin: "miter" | "round" | "bevel";
  readonly nodes: readonly IconNodeTuple[];
  /** True when extracted from `@lucide/svelte` v1's `<script module> export const __iconData = ...`. */
  readonly lucideDataExport?: boolean;
};

const SUPPORTED_PRIMITIVES = new Set(["path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
const IGNORED_META_TAGS = new Set(["title", "desc", "metadata"]);
const UNSUPPORTED_PRESENTATION_ATTRS = new Set([
  "style", "stroke-dasharray", "stroke-dashoffset", "clip-path", "mask", "filter", "vector-effect",
]);
const DEFAULT_ICON_PIXEL_SIZE = 72;
const MIN_ICON_PIXEL_SIZE = 24;
const MAX_ICON_PIXEL_SIZE = 256;
const SUPERSAMPLE = 4;
const MAX_FLATTEN_STEPS = 256;

function clampPixelSize(size: number | undefined): number {
  return Math.max(MIN_ICON_PIXEL_SIZE, Math.min(MAX_ICON_PIXEL_SIZE, Math.round(size ?? DEFAULT_ICON_PIXEL_SIZE)));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Encodes a `width × height` alpha buffer (`0..1` per pixel) into a white-RGB RGBA PNG suitable for native `tintColor`. */
export function encodeAlphaPng(width: number, height: number, alpha: Float32Array): Uint8Array {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // PNG filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const a = Math.max(0, Math.min(255, Math.round(alpha[y * width + x] * 255)));
      const p = rowOff + 1 + x * 4;
      if (a > 0) {
        raw[p] = 255;
        raw[p + 1] = 255;
        raw[p + 2] = 255;
        raw[p + 3] = a;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

type Mat2D = readonly [number, number, number, number, number, number];
const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(a: Mat2D, b: Mat2D): Mat2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMat(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseSvgTransform(raw: string | number | undefined): Mat2D | null {
  if (raw === undefined) return IDENTITY;
  const text = String(raw).trim();
  if (!text) return IDENTITY;
  let cur: Mat2D = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (text.slice(lastIndex, match.index).trim() !== "") return null;
    lastIndex = re.lastIndex;
    const fn = match[1].toLowerCase();
    const nums = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    let m: Mat2D;
    if (fn === "translate" && (nums.length === 1 || nums.length === 2)) {
      m = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === "scale" && (nums.length === 1 || nums.length === 2)) {
      m = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === "rotate" && (nums.length === 1 || nums.length === 3)) {
      const rad = (nums[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length === 3) {
        const cx = nums[1];
        const cy = nums[2];
        m = mulMat(mulMat([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
      } else {
        m = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewx" && nums.length === 1) {
      m = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (fn === "skewy" && nums.length === 1) {
      m = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    } else if (fn === "matrix" && nums.length === 6) {
      m = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else {
      return null;
    }
    cur = mulMat(cur, m);
  }
  if (text.slice(lastIndex).trim() !== "") return null;
  return cur;
}

type Subpath = { points: Array<[number, number]>; closed: boolean };

function parseNumberTokens(text: string): number[] {
  const out: number[] = [];
  const re = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(Number(m[0]));
  return out;
}

function flattenCubic(
  pts: Array<[number, number]>,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number,
  tol: number,
): void {
  const chord = Math.hypot(x3 - x0, y3 - y0);
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, (net - chord + net * 0.25) / tol)) * 3)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
    pts.push([x, y]);
  }
}

function flattenQuad(
  pts: Array<[number, number]>,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
  tol: number,
): void {
  const net = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(Math.sqrt(Math.max(1, net / tol)) * 2)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2]);
  }
}

/** SVG 1.1 F.6.5/F.6.6 elliptical arc center parameterization flattened to polyline points. */
function flattenArc(
  pts: Array<[number, number]>,
  x1: number, y1: number, rxIn: number, ryIn: number, xAxisRotDeg: number,
  largeArc: number, sweep: number, x2: number, y2: number,
  tol: number,
): void {
  if (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9) return;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    pts.push([x2, y2]);
    return;
  }
  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const sign = largeArc === sweep ? -1 : 1;
  const coef = den < 1e-12 ? 0 : sign * Math.sqrt(num / den);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cos = Math.max(-1, Math.min(1, len < 1e-12 ? 1 : dot / len));
    const ang = Math.acos(cos);
    return ux * vy - uy * vx < 0 ? -ang : ang;
  };

  const vx = (x1p - cxp) / rx;
  const vy = (y1p - cyp) / ry;
  const theta1 = vecAngle(1, 0, vx, vy);
  let dTheta = vecAngle(vx, vy, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (sweep === 0 && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweep === 1 && dTheta < 0) dTheta += Math.PI * 2;

  const arcLen = Math.abs(dTheta) * Math.max(rx, ry);
  const steps = Math.max(2, Math.min(MAX_FLATTEN_STEPS, Math.ceil(arcLen / Math.max(tol * 2, 0.15))));
  for (let i = 1; i <= steps; i++) {
    const theta = theta1 + (dTheta * i) / steps;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const x = cosPhi * rx * cosT - sinPhi * ry * sinT + cx;
    const y = sinPhi * rx * cosT + cosPhi * ry * sinT + cy;
    pts.push([x, y]);
  }
}

/** Parses an SVG `d` path string into flattened subpaths (handles compact flags, implicit commands, and curves/arcs). */
export function parseSvgPath(d: string, tol = 0.08): Subpath[] | null {
  const subpaths: Subpath[] = [];
  let cur: Subpath | null = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let prevCmd = "";

  const len = d.length;
  let pos = 0;

  const skipSep = (): void => {
    while (pos < len) {
      const ch = d.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 44) pos++;
      else break;
    }
  };

  const readNumber = (): number | null => {
    skipSep();
    if (pos >= len) return null;
    const start = pos;
    let ch = d.charCodeAt(pos);
    if (ch === 43 || ch === 45) pos++;
    let hasDigits = false;
    while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
      hasDigits = true;
      pos++;
    }
    if (pos < len && d.charCodeAt(pos) === 46) {
      pos++;
      while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
        hasDigits = true;
        pos++;
      }
    }
    if (!hasDigits) {
      pos = start;
      return null;
    }
    if (pos < len) {
      ch = d.charCodeAt(pos);
      if (ch === 101 || ch === 69) {
        const expStart = pos;
        pos++;
        if (pos < len && (d.charCodeAt(pos) === 43 || d.charCodeAt(pos) === 45)) pos++;
        let expDigits = false;
        while (pos < len && d.charCodeAt(pos) >= 48 && d.charCodeAt(pos) <= 57) {
          expDigits = true;
          pos++;
        }
        if (!expDigits) pos = expStart;
      }
    }
    const val = Number(d.slice(start, pos));
    return Number.isFinite(val) ? val : null;
  };

  const readFlag = (): number | null => {
    skipSep();
    if (pos >= len) return null;
    const ch = d.charCodeAt(pos);
    if (ch === 48 || ch === 49) {
      pos++;
      return ch - 48;
    }
    return null;
  };

  const isCommandChar = (ch: number): boolean => (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);

  let cmd = "";
  let guard = 0;
  while (pos < len && guard++ < 65536) {
    skipSep();
    if (pos >= len) break;
    const ch = d.charCodeAt(pos);
    if (isCommandChar(ch)) {
      cmd = d[pos];
      pos++;
    } else if (!cmd) {
      return null;
    }

    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;

    if (upper === "Z") {
      if (cur) {
        cur.closed = true;
        cx = sx;
        cy = sy;
      }
      prevCmd = cmd;
      cmd = "";
      continue;
    }

    if (upper === "M") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      sx = cx;
      sy = cy;
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
      prevCmd = cmd;
      cmd = rel ? "l" : "L";
      continue;
    }

    if (!cur) {
      cur = { points: [[cx, cy]], closed: false };
      subpaths.push(cur);
    }

    if (upper === "L") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "H") {
      const x = readNumber();
      if (x === null) return null;
      cx = rel ? cx + x : x;
      cur.points.push([cx, cy]);
    } else if (upper === "V") {
      const y = readNumber();
      if (y === null) return null;
      cy = rel ? cy + y : y;
      cur.points.push([cx, cy]);
    } else if (upper === "C") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "S") {
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x2 === null || y2 === null || x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "C" || prevUp === "S" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "C" || prevUp === "S" ? 2 * cy - lastCtrlY : cy;
      const ax2 = rel ? cx + x2 : x2;
      const ay2 = rel ? cy + y2 : y2;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenCubic(cur.points, cx, cy, ax1, ay1, ax2, ay2, ax, ay, tol);
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
    } else if (upper === "Q") {
      const x1 = readNumber();
      const y1 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x === null || y === null) return null;
      const ax1 = rel ? cx + x1 : x1;
      const ay1 = rel ? cy + y1 : y1;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "T") {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) return null;
      const prevUp = prevCmd.toUpperCase();
      const ax1 = prevUp === "Q" || prevUp === "T" ? 2 * cx - lastCtrlX : cx;
      const ay1 = prevUp === "Q" || prevUp === "T" ? 2 * cy - lastCtrlY : cy;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenQuad(cur.points, cx, cy, ax1, ay1, ax, ay, tol);
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
    } else if (upper === "A") {
      const rx = readNumber();
      const ry = readNumber();
      const rot = readNumber();
      const large = readFlag();
      const sweep = readFlag();
      const x = readNumber();
      const y = readNumber();
      if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) return null;
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      flattenArc(cur.points, cx, cy, rx, ry, rot, large, sweep, ax, ay, tol);
      cx = ax;
      cy = ay;
    } else {
      return null;
    }
    prevCmd = cmd;
  }
  if (pos < len) return null;
  return subpaths;
}

type Segment = {
  ax: number; ay: number; bx: number; by: number;
  dx: number; dy: number; lenSq: number; len: number;
  minX: number; maxX: number; minY: number; maxY: number;
  openStart: boolean; openEnd: boolean;
};

function buildSegments(subpaths: readonly Subpath[], halfStroke: number): Segment[] {
  const segs: Segment[] = [];
  for (const sp of subpaths) {
    const pts = sp.points;
    if (pts.length === 0) continue;
    if (pts.length === 1) {
      const [x, y] = pts[0];
      segs.push({
        ax: x, ay: y, bx: x, by: y, dx: 0, dy: 0, lenSq: 0, len: 0,
        minX: x - halfStroke, maxX: x + halfStroke, minY: y - halfStroke, maxY: y + halfStroke,
        openStart: !sp.closed, openEnd: !sp.closed,
      });
      continue;
    }
    const count = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len < 1e-9 && count > 1) continue;
      segs.push({
        ax, ay, bx, by, dx, dy, lenSq, len,
        minX: Math.min(ax, bx) - halfStroke,
        maxX: Math.max(ax, bx) + halfStroke,
        minY: Math.min(ay, by) - halfStroke,
        maxY: Math.max(ay, by) + halfStroke,
        openStart: !sp.closed && i === 0,
        openEnd: !sp.closed && i === count - 1,
      });
    }
  }
  return segs;
}

function pointHitsStroke(px: number, py: number, segs: readonly Segment[], halfStroke: number, halfSq: number, linecap: "butt" | "round" | "square"): boolean {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (px < s.minX || px > s.maxX || py < s.minY || py > s.maxY) continue;
    if (s.lenSq < 1e-12) {
      const ex = px - s.ax;
      const ey = py - s.ay;
      if (linecap === "round") {
        if (ex * ex + ey * ey <= halfSq) return true;
      } else if (linecap === "square") {
        if (Math.abs(ex) <= halfStroke && Math.abs(ey) <= halfStroke) return true;
      }
      continue;
    }
    const vx = px - s.ax;
    const vy = py - s.ay;
    const proj = vx * s.dx + vy * s.dy;
    const t = proj / s.lenSq;
    if (t >= 0 && t <= 1) {
      const cx = s.ax + t * s.dx - px;
      const cy = s.ay + t * s.dy - py;
      if (cx * cx + cy * cy <= halfSq) return true;
      continue;
    }
    const isStart = t < 0;
    const isOpen = isStart ? s.openStart : s.openEnd;
    if (!isOpen || linecap === "round") {
      const ex = isStart ? px - s.ax : px - s.bx;
      const ey = isStart ? py - s.ay : py - s.by;
      if (ex * ex + ey * ey <= halfSq) return true;
    } else if (linecap === "square") {
      const along = proj / s.len;
      const perp = Math.abs(vx * s.dy - vy * s.dx) / s.len;
      if (perp <= halfStroke && along >= -halfStroke && along <= s.len + halfStroke) return true;
    }
  }
  return false;
}

function pointInSubpaths(px: number, py: number, subpaths: readonly Subpath[], evenOdd: boolean): boolean {
  let winding = 0;
  let crossings = 0;
  for (let s = 0; s < subpaths.length; s++) {
    const pts = subpaths[s].points;
    const n = pts.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      if (evenOdd) {
        if ((y1 > py) !== (y2 > py)) {
          const xInt = x1 + ((py - y1) * (x2 - x1)) / (y2 - y1);
          if (px < xInt) crossings++;
        }
      } else {
        if (y1 <= py) {
          if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) winding++;
        } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
          winding--;
        }
      }
    }
  }
  return evenOdd ? (crossings & 1) === 1 : winding !== 0;
}

function ellipseSubpath(cx: number, cy: number, rx: number, ry: number): Subpath {
  const steps = Math.max(24, Math.min(128, Math.ceil(Math.PI * (rx + ry) * 3)));
  const points: Array<[number, number]> = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { points, closed: true };
}

function rectSubpath(x: number, y: number, w: number, h: number, rxIn: number, ryIn: number): Subpath {
  const rx = Math.max(0, Math.min(w / 2, rxIn));
  const ry = Math.max(0, Math.min(h / 2, ryIn));
  if (rx <= 1e-6 && ry <= 1e-6) {
    return { points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true };
  }
  const points: Array<[number, number]> = [];
  const corners: ReadonlyArray<[number, number, number, number]> = [
    [x + w - rx, y + ry, -Math.PI / 2, 0],
    [x + w - rx, y + h - ry, 0, Math.PI / 2],
    [x + rx, y + h - ry, Math.PI / 2, Math.PI],
    [x + rx, y + ry, Math.PI, Math.PI * 1.5],
  ];
  const cornerSteps = 8;
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= cornerSteps; i++) {
      const a = a0 + ((a1 - a0) * i) / cornerSteps;
      points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  }
  return { points, closed: true };
}

function nodeToSubpaths(tag: string, attrs: Readonly<Record<string, string | number>>): Subpath[] | null {
  const num = (k: string, def = 0): number | null => {
    const v = attrs[k];
    if (v === undefined) return def;
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  let subpaths: Subpath[] | null;
  if (tag === "path") {
    const d = attrs.d;
    if (typeof d !== "string") return null;
    subpaths = parseSvgPath(d);
  } else if (tag === "circle") {
    const cx = num("cx");
    const cy = num("cy");
    const r = num("r", 0);
    if (cx === null || cy === null || r === null || r < 0) return null;
    subpaths = r === 0 ? [{ points: [[cx, cy]], closed: false }] : [ellipseSubpath(cx, cy, r, r)];
  } else if (tag === "ellipse") {
    const cx = num("cx");
    const cy = num("cy");
    const rx = num("rx", 0);
    const ry = num("ry", 0);
    if (cx === null || cy === null || rx === null || ry === null || rx < 0 || ry < 0) return null;
    if (rx === 0 || ry === 0) return [];
    subpaths = [ellipseSubpath(cx, cy, rx, ry)];
  } else if (tag === "rect") {
    const x = num("x");
    const y = num("y");
    const w = num("width", 0);
    const h = num("height", 0);
    if (x === null || y === null || w === null || h === null || w < 0 || h < 0) return null;
    if (w === 0 || h === 0) return [];
    const rxRaw = attrs.rx !== undefined ? num("rx", 0) : attrs.ry !== undefined ? num("ry", 0) : 0;
    const ryRaw = attrs.ry !== undefined ? num("ry", 0) : rxRaw;
    if (rxRaw === null || ryRaw === null || rxRaw < 0 || ryRaw < 0) return null;
    subpaths = [rectSubpath(x, y, w, h, rxRaw, ryRaw)];
  } else if (tag === "line") {
    const x1 = num("x1");
    const y1 = num("y1");
    const x2 = num("x2");
    const y2 = num("y2");
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    subpaths = [{ points: [[x1, y1], [x2, y2]], closed: false }];
  } else if (tag === "polyline" || tag === "polygon") {
    const raw = attrs.points;
    if (typeof raw !== "string") return null;
    const nums = parseNumberTokens(raw);
    if (nums.length < 2 || nums.length % 2 !== 0) return null;
    const points: Array<[number, number]> = [];
    for (let i = 0; i < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
    subpaths = [{ points, closed: tag === "polygon" }];
  } else {
    return null;
  }
  if (!subpaths) return null;
  const mat = parseSvgTransform(attrs.transform);
  if (!mat) return null;
  if (mat !== IDENTITY) {
    for (const sp of subpaths) {
      for (let i = 0; i < sp.points.length; i++) {
        const [x, y] = sp.points[i];
        sp.points[i] = applyMat(mat, x, y);
      }
    }
  }
  return subpaths;
}

function isValidUnitOpacity(raw: string | number | undefined): boolean {
  if (raw === undefined) return true;
  if (typeof raw === "string" && raw.trim() === "") return false;
  const n = Number(raw);
  return Number.isFinite(n);
}

/** Rasterizes a `StaticMonochromeIcon` into a 4×4 supersampled white-RGB RGBA PNG buffer. */
export function rasterizeMonochromeIcon(icon: StaticMonochromeIcon, targetPixelSize = DEFAULT_ICON_PIXEL_SIZE): { png: Uint8Array; pixelWidth: number; pixelHeight: number } {
  const maxPx = clampPixelSize(targetPixelSize);
  const [vbX, vbY, vbW, vbH] = icon.viewBox;
  const safeW = vbW > 0 ? vbW : 24;
  const safeH = vbH > 0 ? vbH : 24;
  const pixelWidth = safeW >= safeH ? maxPx : Math.max(3, Math.round((maxPx * safeW) / safeH));
  const pixelHeight = safeH >= safeW ? maxPx : Math.max(3, Math.round((maxPx * safeH) / safeW));
  const scaleX = safeW / pixelWidth;
  const scaleY = safeH / pixelHeight;
  const alpha = new Float32Array(pixelWidth * pixelHeight);

  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);
  const subOffsets: number[] = [];
  for (let s = 0; s < SUPERSAMPLE; s++) subOffsets.push((s + 0.5) / SUPERSAMPLE);

  for (const [tag, attrs] of icon.nodes) {
    const subpaths = nodeToSubpaths(tag, attrs);
    if (!subpaths || subpaths.length === 0) continue;

    const fillRaw = String(attrs.fill ?? icon.defaultFill).trim().toLowerCase();
    const strokeRaw = String(attrs.stroke ?? icon.defaultStroke).trim().toLowerCase();
    const hasFill = fillRaw !== "none" && fillRaw !== "transparent";
    const strokeWidth = attrs["stroke-width"] !== undefined ? Number(attrs["stroke-width"]) : icon.defaultStrokeWidth;
    const hasStroke = strokeRaw !== "none" && strokeRaw !== "transparent" && Number.isFinite(strokeWidth) && strokeWidth > 0;
    if (!hasFill && !hasStroke) continue;

    const baseOpacity = attrs.opacity !== undefined ? Number(attrs.opacity) : 1;
    const fillOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["fill-opacity"] !== undefined ? Number(attrs["fill-opacity"]) : 1)));
    const strokeOpacity = Math.max(0, Math.min(1, baseOpacity * (attrs["stroke-opacity"] !== undefined ? Number(attrs["stroke-opacity"]) : 1)));
    const evenOdd = String(attrs["fill-rule"] ?? "").trim().toLowerCase() === "evenodd";
    const linecap = normalizeLinecap(attrs["stroke-linecap"] ?? icon.defaultStrokeLinecap);
    const halfStroke = hasStroke ? strokeWidth / 2 : 0;
    const halfSq = halfStroke * halfStroke;
    const segs = hasStroke ? buildSegments(subpaths, halfStroke) : [];

    // Compute viewBox bounding box of primitive to skip empty pixels cheaply.
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const sp of subpaths) {
      for (const [px, py] of sp.points) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    const pad = halfStroke + Math.max(scaleX, scaleY);
    const x0 = Math.max(0, Math.floor((minX - pad - vbX) / scaleX));
    const x1 = Math.min(pixelWidth - 1, Math.ceil((maxX + pad - vbX) / scaleX));
    const y0 = Math.max(0, Math.floor((minY - pad - vbY) / scaleY));
    const y1 = Math.min(pixelHeight - 1, Math.ceil((maxY + pad - vbY) / scaleY));

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        let fillHits = 0;
        let strokeHits = 0;
        for (let sy = 0; sy < SUPERSAMPLE; sy++) {
          const vy = vbY + (py + subOffsets[sy]) * scaleY;
          for (let sx = 0; sx < SUPERSAMPLE; sx++) {
            const vx = vbX + (px + subOffsets[sx]) * scaleX;
            if (hasFill && pointInSubpaths(vx, vy, subpaths, evenOdd)) fillHits++;
            if (hasStroke && pointHitsStroke(vx, vy, segs, halfStroke, halfSq, linecap)) strokeHits++;
          }
        }
        const idx = py * pixelWidth + px;
        let dst = alpha[idx];
        if (fillHits > 0) {
          const srcA = fillHits * invSamples * fillOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        if (strokeHits > 0) {
          const srcA = strokeHits * invSamples * strokeOpacity;
          dst = srcA + dst * (1 - srcA);
        }
        alpha[idx] = dst;
      }
    }
  }

  return { png: encodeAlphaPng(pixelWidth, pixelHeight, alpha), pixelWidth, pixelHeight };
}

function isMonochromePaint(value: string | number | undefined, seenColor: { value?: string }): boolean {
  if (value === undefined) return true;
  const norm = String(value).trim().toLowerCase();
  if (norm === "" || norm === "none" || norm === "transparent" || norm === "currentcolor" || norm === "inherit") return true;
  if (norm.startsWith("url(")) return false;
  if (seenColor.value === undefined) {
    seenColor.value = norm;
    return true;
  }
  return seenColor.value === norm;
}

function parseViewBox(raw: string | undefined): readonly [number, number, number, number] | null {
  if (!raw) return null;
  const nums = parseNumberTokens(raw);
  if (nums.length !== 4 || nums[2] <= 0 || nums[3] <= 0) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function normalizeLinecap(raw: unknown): "butt" | "round" | "square" {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "butt" || s === "square" ? s : "round";
}

function normalizeLinejoin(raw: unknown): "miter" | "round" | "bevel" {
  const s = String(raw ?? "round").trim().toLowerCase();
  return s === "miter" || s === "bevel" ? s : "round";
}

type LucideExtracted = {
  readonly name?: string;
  readonly size: number;
  readonly viewBox?: readonly [number, number, number, number];
  readonly nodes: readonly IconNodeTuple[];
  readonly lucideDataExport: boolean;
};

function readStaticLiteral(node: AstNode | null | undefined): string | number | null {
  const str = readStringLiteral(node);
  if (str !== null) return str;
  const num = readNumericLiteral(node);
  if (num !== null) return num;
  if (node && node.type === "UnaryExpression" && node.operator === "-") {
    const argNum = readNumericLiteral(node.argument as AstNode | undefined);
    if (argNum !== null) return -argNum;
  }
  return null;
}

function unwrapTsExpr(node: AstNode | null | undefined): AstNode | null | undefined {
  let cur = node;
  while (cur && (cur.type === "TSAsExpression" || cur.type === "TSSatisfiesExpression" || cur.type === "TSNonNullExpression" || cur.type === "ParenthesizedExpression")) {
    cur = cur.expression as AstNode | undefined;
  }
  return cur;
}

function parseStaticIconNodeArray(arrayNode: AstNode | null | undefined, seenColor: { value?: string }): IconNodeTuple[] | null {
  const unwrapped = unwrapTsExpr(arrayNode);
  if (!unwrapped || unwrapped.type !== "ArrayExpression" || !Array.isArray(unwrapped.elements)) return null;
  const tuples: IconNodeTuple[] = [];
  for (const el of unwrapped.elements as (AstNode | null)[]) {
    if (!el || el.type !== "ArrayExpression" || !Array.isArray(el.elements) || el.elements.length !== 2) return null;
    const tag = readStringLiteral(el.elements[0] as AstNode | undefined);
    const attrsNode = unwrapTsExpr(el.elements[1] as AstNode | undefined);
    if (tag === null || !SUPPORTED_PRIMITIVES.has(tag)) return null;
    if (!attrsNode || attrsNode.type !== "ObjectExpression" || !Array.isArray(attrsNode.properties)) return null;
    const attrs: Record<string, string | number> = {};
    for (const prop of attrsNode.properties as AstNode[]) {
      if (!isObjectPropertyNode(prop) || prop.computed) return null;
      const key = readKeyName(prop.key as AstNode | undefined);
      const val = readStaticLiteral(prop.value as AstNode | undefined);
      if (key === null || val === null) return null;
      if (UNSUPPORTED_PRESENTATION_ATTRS.has(key)) return null;
      if ((key === "opacity" || key === "fill-opacity" || key === "stroke-opacity") && !isValidUnitOpacity(val)) return null;
      if ((key === "fill" || key === "stroke") && !isMonochromePaint(val, seenColor)) return null;
      if (key === "transform" && parseSvgTransform(val) === null) return null;
      attrs[key] = val;
    }
    tuples.push([tag, attrs]);
  }
  return tuples.length > 0 ? tuples : null;
}

/**
 * Evaluates static AST literals for both `@lucide/svelte` v0.x/v1.30 (`const iconNode = [[tag, { ... }], ...]`)
 * and `@lucide/svelte` v1.x (`export const __iconData = { name, size, node: [[tag, { ... }], ...] }`).
 */
function extractStaticLucideFromScripts(code: string): LucideExtracted | null {
  const scriptRe = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g;
  let match: RegExpExecArray | null;
  let found: LucideExtracted | null = null;
  const seenColor: { value?: string } = {};

  while ((match = scriptRe.exec(code)) !== null) {
    const parsed = parseAstSync(match[1], "icon.ts", { lang: "ts", sourceType: "module" });
    if (!parsed) continue;
    const body = Array.isArray(parsed.program.body) ? (parsed.program.body as AstNode[]) : [];
    for (const stmt of body) {
      const declStmt = stmt.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode | undefined) : stmt;
      if (!declStmt || declStmt.type !== "VariableDeclaration" || !Array.isArray(declStmt.declarations)) continue;
      for (const decl of declStmt.declarations as AstNode[]) {
        const id = decl.id as AstNode | undefined;
        const init = unwrapTsExpr(decl.init as AstNode | undefined);
        if (!id || id.type !== "Identifier" || !init) continue;

        if (id.name === "__iconData" && init.type === "ObjectExpression" && Array.isArray(init.properties)) {
          let name: string | undefined;
          let size = 24;
          let viewBox: readonly [number, number, number, number] | undefined;
          let nodes: IconNodeTuple[] | null = null;
          for (const prop of init.properties as AstNode[]) {
            if (!isObjectPropertyNode(prop) || prop.computed) continue;
            const key = readKeyName(prop.key as AstNode | undefined);
            if (key === "node") {
              nodes = parseStaticIconNodeArray(prop.value as AstNode | undefined, seenColor);
              if (!nodes) return null;
            } else if (key === "name") {
              const s = readStringLiteral(prop.value as AstNode | undefined);
              if (s !== null) name = s;
            } else if (key === "size") {
              const n = readNumericLiteral(prop.value as AstNode | undefined);
              if (n !== null && n > 0) size = n;
            } else if (key === "viewBox") {
              const vb = parseViewBox(readStringLiteral(prop.value as AstNode | undefined) ?? undefined);
              if (vb) viewBox = vb;
            }
          }
          if (nodes) {
            return { name, size, viewBox, nodes, lucideDataExport: true };
          }
        } else if ((id.name === "iconNode" || id.name === "__iconNode") && init.type === "ArrayExpression") {
          const nodes = parseStaticIconNodeArray(init, seenColor);
          if (!nodes) return null;
          found = { size: 24, nodes, lucideDataExport: false };
        }
      }
    }
  }
  return found;
}

type SvelteAstNode = {
  type: string;
  name?: string;
  data?: unknown;
  attributes?: readonly SvelteAstNode[];
  value?: boolean | SvelteAstNode | readonly SvelteAstNode[];
  fragment?: { nodes?: readonly SvelteAstNode[] };
};

function isIgnorableSvelteNode(node: SvelteAstNode): boolean {
  return node.type === "Comment" || (node.type === "Text" && String(node.data ?? "").trim() === "");
}

function staticTextAttr(attr: SvelteAstNode): string | null {
  if (attr.type !== "Attribute") return null;
  if (attr.value === true) return "";
  if (Array.isArray(attr.value)) {
    if (attr.value.length === 0) return "";
    if (attr.value.length === 1 && attr.value[0]?.type === "Text") return String(attr.value[0].data);
    return null;
  }
  if (attr.value && typeof attr.value === "object" && "type" in attr.value && attr.value.type === "Text") return String(attr.value.data);
  return null;
}

/**
 * Inspects a `.svelte` icon component source and returns a `StaticMonochromeIcon` descriptor if and only if
 * the component is static monochrome SVG geometry; returns `null` for dynamic, multi-color, gradient,
 * filtered, or unsupported components so they fall through to `react-native-svg`.
 */
export function extractStaticMonochromeIcon(code: string, filename: string): StaticMonochromeIcon | null {
  // `@lucide/svelte` v0.x/v1.30 (`iconNode={iconNode}`) and v1.x (`export const __iconData = { name, size, node }` + `icon={__iconData}`).
  if ((code.includes("__iconData") || code.includes("iconNode")) && /<Icon\b/.test(code) && !code.includes("<svg")) {
    const lucide = extractStaticLucideFromScripts(code);
    if (!lucide) return null;
    for (const [tag, attrs] of lucide.nodes) {
      if (nodeToSubpaths(tag, attrs) === null) return null;
    }
    const nameMatch = /<Icon\b[^>]*\bname=["']([^"']+)["']/.exec(code);
    const viewBox = lucide.viewBox ?? ([0, 0, lucide.size, lucide.size] as const);
    return {
      name: lucide.name ?? nameMatch?.[1],
      viewBox,
      defaultWidth: lucide.size,
      defaultHeight: lucide.size,
      defaultFill: "none",
      defaultStroke: "currentColor",
      defaultStrokeWidth: 2,
      defaultStrokeLinecap: "round",
      defaultStrokeLinejoin: "round",
      nodes: lucide.nodes,
      lucideDataExport: lucide.lucideDataExport,
    };
  }

  // Inline static monochrome `<svg viewBox="...">...</svg>` component
  if (!code.includes("<svg") || code.includes("<style")) return null;
  let ast: SvelteAstNode;
  try {
    ast = svelteCompiler().parse(code, { filename, modern: true }) as SvelteAstNode;
  } catch {
    return null;
  }
  const topNodes = (ast.fragment?.nodes ?? []).filter((n) => !isIgnorableSvelteNode(n));
  if (topNodes.length !== 1 || topNodes[0]?.type !== "RegularElement" || topNodes[0]?.name !== "svg") return null;
  const svgEl = topNodes[0];
  const rootAttrs: Record<string, string> = {};
  for (const attr of svgEl.attributes ?? []) {
    if (attr.type === "SpreadAttribute" || !attr.name) continue;
    const text = staticTextAttr(attr);
    if (text === null) continue; // dynamic width/size/class/color on root `<svg>` are handled by `<RasterIcon>`
    if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return null;
    rootAttrs[attr.name] = text;
  }
  const viewBox = parseViewBox(rootAttrs.viewBox);
  if (!viewBox) return null;

  const seenColor: { value?: string } = {};
  const defaultFill = rootAttrs.fill ?? "currentColor";
  const defaultStroke = rootAttrs.stroke ?? "none";
  if (!isMonochromePaint(defaultFill, seenColor) || !isMonochromePaint(defaultStroke, seenColor)) return null;
  const defaultStrokeWidth = rootAttrs["stroke-width"] !== undefined ? Number(rootAttrs["stroke-width"]) : (defaultStroke !== "none" ? 2 : 0);
  if (!Number.isFinite(defaultStrokeWidth)) return null;
  const defaultStrokeLinecap = normalizeLinecap(rootAttrs["stroke-linecap"] ?? "butt");
  const defaultStrokeLinejoin = normalizeLinejoin(rootAttrs["stroke-linejoin"] ?? "miter");
  const defaultWidth = Number(rootAttrs.width) > 0 ? Number(rootAttrs.width) : viewBox[2];
  const defaultHeight = Number(rootAttrs.height) > 0 ? Number(rootAttrs.height) : viewBox[3];

  const nodes: IconNodeTuple[] = [];
  const walk = (children: readonly SvelteAstNode[], inherited: Readonly<Record<string, string>>): boolean => {
    for (const child of children) {
      if (child.type === "Comment") continue;
      if (child.type === "Text") {
        if (String(child.data).trim() !== "") return false;
        continue;
      }
      if (child.type !== "RegularElement") return false; // `{#if}`, `{#each}`, `<svelte:element>`, etc. stay on SVG
      const tag = String(child.name);
      if (IGNORED_META_TAGS.has(tag)) continue;
      const attrs: Record<string, string> = { ...inherited };
      for (const attr of child.attributes ?? []) {
        const val = staticTextAttr(attr);
        if (val === null || !attr.name) return false;
        if (UNSUPPORTED_PRESENTATION_ATTRS.has(attr.name)) return false;
        if ((attr.name === "opacity" || attr.name === "fill-opacity" || attr.name === "stroke-opacity") && !isValidUnitOpacity(val)) return false;
        if ((attr.name === "fill" || attr.name === "stroke") && !isMonochromePaint(val, seenColor)) return false;
        if (attr.name === "transform") {
          if (parseSvgTransform(val) === null) return false;
          attrs.transform = inherited.transform ? `${inherited.transform} ${val}` : val;
        } else {
          attrs[attr.name] = val;
        }
      }
      if (tag === "g") {
        if (!walk(child.fragment?.nodes ?? [], attrs)) return false;
        continue;
      }
      if (!SUPPORTED_PRIMITIVES.has(tag)) return false;
      if ((child.fragment?.nodes ?? []).some((n) => !isIgnorableSvelteNode(n))) {
        return false;
      }
      if (nodeToSubpaths(tag, attrs) === null) return false;
      nodes.push([tag, attrs]);
    }
    return true;
  };

  if (!walk(svgEl.fragment?.nodes ?? [], {}) || nodes.length === 0) return null;
  return {
    viewBox,
    defaultWidth,
    defaultHeight,
    defaultFill,
    defaultStroke,
    defaultStrokeWidth,
    defaultStrokeLinecap,
    defaultStrokeLinejoin,
    nodes,
  };
}

export type RasterizedIconResult = {
  /** Generated `.svelte` wrapper importing `<RasterIcon>` and the cached `@3x.png` asset. */
  readonly code: string;
  /** Absolute path to the cached `@3x.png` file on disk. */
  readonly assetPath: string;
  /** Deterministic content hash key. */
  readonly hash: string;
  /** Whether the PNG was already cached on disk. */
  readonly cacheHit: boolean;
};

/**
 * Attempts to rasterize a `.svelte` icon module into a cached `@3x.png` asset and returns the replacement
 * `<RasterIcon>` Svelte wrapper component, or `null` if the module is not a static monochrome icon.
 */
export function tryRasterizeIconComponent(
  code: string,
  filename: string,
  options: { cacheDir: string; pixelSize?: number; resetCache?: boolean },
): RasterizedIconResult | null {
  const icon = extractStaticMonochromeIcon(code, filename);
  if (!icon) return null;

  const pixelSize = clampPixelSize(options.pixelSize);
  const digestInput = JSON.stringify({
    v: 1,
    pixelSize,
    viewBox: icon.viewBox,
    defaultFill: icon.defaultFill,
    defaultStroke: icon.defaultStroke,
    defaultStrokeWidth: icon.defaultStrokeWidth,
    defaultStrokeLinecap: icon.defaultStrokeLinecap,
    defaultStrokeLinejoin: icon.defaultStrokeLinejoin,
    nodes: icon.nodes,
  });
  const hash = createHash("sha256").update(digestInput).digest("hex").slice(0, 16);
  const iconsDir = join(options.cacheDir, "icons");
  const assetPath = join(iconsDir, `icon_${hash}@3x.png`);

  let cacheHit = false;
  if (!options.resetCache && existsSync(assetPath)) {
    cacheHit = true;
  } else {
    mkdirSync(iconsDir, { recursive: true });
    const { png } = rasterizeMonochromeIcon(icon, pixelSize);
    writeFileSync(assetPath, png);
  }

  const viewBoxStr = icon.viewBox.join(" ");
  const moduleScript = icon.lucideDataExport
    ? [
        `<script module lang="ts">`,
        `  export const __iconData = ${JSON.stringify({ ...(icon.name ? { name: icon.name } : {}), size: icon.defaultWidth, node: icon.nodes })};`,
        `  export const __iconNode = __iconData.node;`,
        `</script>`,
      ]
    : [];
  const generated = [
    ...moduleScript,
    `<script lang="ts">`,
    `  import { RasterIcon } from "expo-svelte/core";`,
    `  import asset from ${JSON.stringify(assetPath)};`,
    `  let props = $props();`,
    `  const iconNode = ${icon.lucideDataExport ? "__iconData.node" : JSON.stringify(icon.nodes)};`,
    `</script>`,
    `<RasterIcon`,
    `  {asset}`,
    `  {iconNode}`,
    ...(icon.name ? [`  name=${JSON.stringify(icon.name)}`] : []),
    `  viewBox=${JSON.stringify(viewBoxStr)}`,
    `  defaultWidth={${icon.defaultWidth}}`,
    `  defaultHeight={${icon.defaultHeight}}`,
    `  defaultFill=${JSON.stringify(icon.defaultFill)}`,
    `  defaultStroke=${JSON.stringify(icon.defaultStroke)}`,
    `  defaultStrokeWidth={${icon.defaultStrokeWidth}}`,
    `  defaultStrokeLinecap=${JSON.stringify(icon.defaultStrokeLinecap)}`,
    `  defaultStrokeLinejoin=${JSON.stringify(icon.defaultStrokeLinejoin)}`,
    `  {...props}`,
    `/>`,
    ``,
  ].join("\n");

  return { code: generated, assetPath, hash, cacheHit };
}

const LUCIDE_NON_ICON_EXPORTS = new Set([
  "Icon",
  "icons",
  "defaultAttributes",
  "getLucideContext",
  "setLucideContext",
]);

const lucideMapCache = new Map<string, ReadonlyMap<string, string> | null>();

function loadLucideExportMap(projectRoot: string): ReadonlyMap<string, string> | null {
  const cached = lucideMapCache.get(projectRoot);
  if (cached !== undefined) return cached;
  let pkgDist: string | undefined;
  try {
    const req = createRequire(join(projectRoot, "package.json"));
    const mainEntry = req.resolve("@lucide/svelte");
    pkgDist = dirname(mainEntry);
  } catch {
    lucideMapCache.set(projectRoot, null);
    return null;
  }
  const map = new Map<string, string>();
  const exportRe = /export\s*\{[\s\S]*?\bdefault\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*['"](?:\.\.?\/icons\/|\.\/)([a-z0-9-]+)\.(?:svelte|js)['"]/g;
  for (const rel of ["icons/index.js", "aliases/aliases.js", "aliases/prefixed.js", "aliases/suffixed.js"]) {
    const file = join(pkgDist, rel);
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, "utf8");
      exportRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = exportRe.exec(content)) !== null) {
        map.set(m[1], m[2]);
      }
    } catch { /* ignore unreadable index */ }
  }
  const result = map.size > 0 ? map : null;
  lucideMapCache.set(projectRoot, result);
  return result;
}

function fallbackLucideSlug(name: string): string | null {
  if (LUCIDE_NON_ICON_EXPORTS.has(name) || !/^[A-Z]/.test(name)) return null;
  let stem = name;
  if (stem.startsWith("Lucide") && stem.length > 6 && /^[A-Z]/.test(stem[6])) stem = stem.slice(6);
  if (stem.endsWith("Icon") && stem.length > 4) stem = stem.slice(0, -4);
  return stem
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-zA-Z])(\d)/g, (full, a: string, d: string, offset: number, str: string) =>
      a === "x" && offset > 0 && /\d/.test(str[offset - 1]) ? full : `${a}-${d}`)
    .toLowerCase();
}

/**
 * Rewrites named barrel imports from `"@lucide/svelte"` or `"@lucide/svelte/icons"` (e.g.
 * `import { Check, ChevronRight as CR } from "@lucide/svelte"`) into direct subpath imports
 * (`import Check from "@lucide/svelte/icons/check"`) so Vite/Rolldown and `NativeDevBundler`
 * never crawl ~1,763 unused icon exports. Non-icon exports (`Icon`, `setLucideContext`, etc.)
 * stay on the barrel untouched.
 */
export function rewriteLucideBarrelImports(
  code: string,
  id: string,
  projectRoot: string,
  explicitMap?: ReadonlyMap<string, string> | null,
): string | null {
  if (!code.includes("@lucide/svelte")) return null;
  const parsed = parseAstSync(code, id, { sourceType: "module", projectRoot });
  if (!parsed) return null;

  const iconMap = explicitMap !== undefined ? explicitMap : loadLucideExportMap(projectRoot);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  walkAst(parsed.program, (node) => {
    if (node.type !== "ImportDeclaration") return;
    const src = readStringLiteral(node.source as AstNode | undefined);
    if (src !== "@lucide/svelte" && src !== "@lucide/svelte/icons") return;
    const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
    if (node.importKind === "type" || specifiers.length === 0 || node.start == null || node.end == null) return;

    const rewrittenLines: string[] = [];
    const remainingSpecs: string[] = [];
    for (const spec of specifiers) {
      if (spec.type !== "ImportSpecifier") return; // namespace/default import stays untouched
      if (spec.importKind === "type") {
        const imported = readKeyName(spec.imported as AstNode | undefined);
        const localNode = spec.local as AstNode | undefined;
        const local = localNode && typeof localNode.name === "string" ? localNode.name : null;
        if (!imported || !local) return;
        remainingSpecs.push(imported === local ? `type ${local}` : `type ${imported} as ${local}`);
        continue;
      }
      const imported = readKeyName(spec.imported as AstNode | undefined);
      const localNode = spec.local as AstNode | undefined;
      const local = localNode && typeof localNode.name === "string" ? localNode.name : null;
      if (!imported || !local) return;
      const slug = iconMap ? iconMap.get(imported) ?? null : fallbackLucideSlug(imported);
      if (slug) {
        rewrittenLines.push(`import ${local} from ${JSON.stringify(`@lucide/svelte/icons/${slug}`)};`);
      } else {
        remainingSpecs.push(imported === local ? local : `${imported} as ${local}`);
      }
    }
    if (rewrittenLines.length === 0) return;
    if (remainingSpecs.length > 0) {
      rewrittenLines.push(`import { ${remainingSpecs.join(", ")} } from ${JSON.stringify(src)};`);
    }
    replacements.push({ start: node.start, end: node.end, text: rewrittenLines.join("\n") });
  });

  if (replacements.length === 0) return null;
  replacements.sort((a, b) => b.start - a.start);
  let out = code;
  for (const rep of replacements) {
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }
  return out;
}

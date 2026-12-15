/**
 * Typed int32 visual wire encoder matching `AnimatedWire.kt` and `AnimatedBridge.h`.
 *
 * Powers two zero-clone UI-thread paths on Android `SvelteEngine`:
 * 1. `flushVisualBatch(buf, count)`: paint-only JS style updates bypass Fabric shadow-node cloning and Yoga.
 * 2. `setInteractiveState(tag, active, focus, focusActive, disabled)`: frame-0 UI-thread `active:`/`focus:` visual deltas.
 *
 * Strictly fail-closed: any prop outside the exact 2D visual allowlist (layout keys, per-side border colours,
 * 3D/percentage transforms, shadow changes, etc.) returns `null` so the caller falls back cleanly to Fabric.
 */

export const VISUAL_BUFFER_INTS = 4096;

export const REC_BACKGROUND = 1;    // 1 int: signed ARGB
export const REC_OPACITY = 2;       // 1 float-bits
export const REC_RADIUS = 3;        // 4 float-bits (dp): tl, tr, br, bl
export const REC_BORDER_COLOR = 5;  // 1 int: signed ARGB (uniform border colour)
export const REC_TRANSFORM = 6;     // 5 float-bits: tx, ty (dp), sx, sy, rotation (deg)
export const REC_ELEVATION = 9;     // 2 float-bits: zIndex, elevation (dp); NaN = unchanged
export const REC_TEXT_COLOR = 28;   // 1 int: signed ARGB (EngineInput textColor)

/** Worst-case ints written for one view: tag + count + bg(2) + op(2) + radius(5) + border(2) + transform(6) + stacking(3) + text(2). */
export const MAX_VIEW_INTS = 24;

const SIDE_BORDER_COLOR_KEYS = [
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "borderStartColor",
  "borderEndColor",
] as const;

const F32 = new Float32Array(1);
const I32 = new Int32Array(F32.buffer);
const NAN_BITS = floatBits(Number.NaN);

export function floatBits(value: number): number {
  F32[0] = value;
  return I32[0] as number;
}

export function bitsToFloat(bits: number): number {
  I32[0] = bits;
  return F32[0] as number;
}

function parseAngleRad(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.endsWith("deg")) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? (v * Math.PI) / 180 : null;
  }
  if (s.endsWith("rad")) {
    const v = Number(s.slice(0, -3));
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

/**
 * Decomposes a React Native `transform` value into `(tx, ty, sx, sy, rotDeg)` matching `AnimatedBridge.h`'s
 * `ViewUpdate::compose` (`op * current`). Writes 5 floats into `out` and returns `true`, or returns `false`
 * when any op is 3D, percentage, skewed/sheared, or reflected (falling back to Fabric).
 */
const transformScratch = new Float32Array(5);
export function decomposeTransform2D(value: unknown, out: Float32Array): boolean {
  if (value === null || value === undefined) {
    out[0] = 0; out[1] = 0; out[2] = 1; out[3] = 1; out[4] = 0;
    return true;
  }
  if (!Array.isArray(value)) return false;
  // Raw 16-element 4x4 matrix (same row-major layout as PropsEncoder.cpp / AnimatedProps.kt).
  if (value.length === 16 && typeof value[0] === "number") {
    const m = value as number[];
    // Reject any 3D/perspective entries outside the 2D affine plane.
    if (
      m[2] !== 0 || m[3] !== 0 || m[6] !== 0 || m[7] !== 0 ||
      m[8] !== 0 || m[9] !== 0 || m[10] !== 1 || m[11] !== 0 ||
      m[14] !== 0 || m[15] !== 1
    ) return false;
    return finalizeAffine(m[0] as number, m[1] as number, m[4] as number, m[5] as number, m[12] as number, m[13] as number, out);
  }

  let a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0;
  for (let i = 0; i < value.length; i++) {
    const op = value[i];
    if (op === null || typeof op !== "object" || Array.isArray(op)) return false;
    const rec = op as Record<string, unknown>;
    let keys = 0;
    let opKey = "";
    let opVal: unknown;
    for (const k in rec) {
      if (rec[k] !== undefined) {
        keys++;
        opKey = k;
        opVal = rec[k];
      }
    }
    if (keys !== 1) return false;
    let a2 = 1, b2 = 0, c2 = 0, d2 = 1, tx2 = 0, ty2 = 0;
    switch (opKey) {
      case "translateX":
        if (typeof opVal !== "number" || !Number.isFinite(opVal)) return false;
        tx2 = opVal;
        break;
      case "translateY":
        if (typeof opVal !== "number" || !Number.isFinite(opVal)) return false;
        ty2 = opVal;
        break;
      case "scale":
        if (typeof opVal !== "number" || !Number.isFinite(opVal)) return false;
        a2 = opVal; d2 = opVal;
        break;
      case "scaleX":
        if (typeof opVal !== "number" || !Number.isFinite(opVal)) return false;
        a2 = opVal;
        break;
      case "scaleY":
        if (typeof opVal !== "number" || !Number.isFinite(opVal)) return false;
        d2 = opVal;
        break;
      case "rotate":
      case "rotateZ": {
        const rad = parseAngleRad(opVal);
        if (rad === null) return false;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        a2 = cos; b2 = sin; c2 = -sin; d2 = cos;
        break;
      }
      case "matrix": {
        if (!Array.isArray(opVal) || opVal.length !== 16) return false;
        const m = opVal as number[];
        if (
          m[2] !== 0 || m[3] !== 0 || m[6] !== 0 || m[7] !== 0 ||
          m[8] !== 0 || m[9] !== 0 || m[10] !== 1 || m[11] !== 0 ||
          m[14] !== 0 || m[15] !== 1
        ) return false;
        a2 = m[0] as number; b2 = m[1] as number; c2 = m[4] as number; d2 = m[5] as number;
        tx2 = m[12] as number; ty2 = m[13] as number;
        break;
      }
      default:
        return false;
    }
    const na = a2 * a + b2 * c;
    const nb = a2 * b + b2 * d;
    const nc = c2 * a + d2 * c;
    const nd = c2 * b + d2 * d;
    const ntx = tx2 * a + ty2 * c + tx;
    const nty = tx2 * b + ty2 * d + ty;
    a = na; b = nb; c = nc; d = nd; tx = ntx; ty = nty;
  }
  return finalizeAffine(a, b, c, d, tx, ty, out);
}

function finalizeAffine(a: number, b: number, c: number, d: number, tx: number, ty: number, out: Float32Array): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d) || !Number.isFinite(tx) || !Number.isFinite(ty)) {
    return false;
  }
  const det = a * d - b * c;
  // Negative determinant = reflection/flip (e.g., scaleX: -1); reject so Fabric/Matrix handles signed scales cleanly.
  if (det < 0) return false;
  // Non-orthogonal shear (e.g., scale + rotate + scale skew); reject to stay lossless.
  if (Math.abs(a * c + b * d) > 1e-3) return false;
  out[0] = tx;
  out[1] = ty;
  out[2] = Math.hypot(a, b);
  out[3] = Math.hypot(c, d);
  out[4] = (Math.atan2(b, a) * 180) / Math.PI;
  return true;
}

function hasPerSideBorderColor(flat: Record<string, unknown>): boolean {
  for (let i = 0; i < SIDE_BORDER_COLOR_KEYS.length; i++) {
    const v = flat[SIDE_BORDER_COLOR_KEYS[i] as string];
    if (v !== undefined && v !== null) return true;
  }
  return false;
}

function cornerRadius(after: Record<string, unknown>, key: string): number | null {
  const specific = after[key];
  if (typeof specific === "number") return Number.isFinite(specific) ? specific : null;
  if (specific !== undefined && specific !== null) return null; // percentage string or unsupported
  const base = after.borderRadius;
  if (typeof base === "number") return Number.isFinite(base) ? base : null;
  if (base !== undefined && base !== null) return null;
  return 0;
}

const DEFAULT_INPUT_TEXT_COLOR = 0xff000000 | 0;

/**
 * Encodes all keys of `payload` into `AnimatedWire` records starting at `dst[at]`.
 * Returns `{ records, nextAt }` on success, or `null` if ANY key in `payload` is outside the visual allowlist
 * (guaranteed zero partial writes when returning `null` — the caller can safely fall back to Fabric).
 */
export function encodeVisualRecords(
  payload: Record<string, unknown>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  viewName: string,
  dst: Int32Array,
  at: number,
): { records: number; nextAt: number } | null {
  let hasBg = false;
  let bg = 0;
  let hasOpacity = false;
  let opacity = 1;
  let hasRadius = false;
  let hasBorderColor = false;
  let borderColor = 0;
  let hasTransform = false;
  let hasZ = false;
  let zIndex = Number.NaN;
  let hasElevation = false;
  let elevation = Number.NaN;
  let hasTextColor = false;
  let textColor = DEFAULT_INPUT_TEXT_COLOR;

  for (const key in payload) {
    const val = payload[key];
    switch (key) {
      case "backgroundColor":
        if (val === null) bg = 0;
        else if (typeof val === "number") bg = val | 0;
        else return null;
        hasBg = true;
        break;
      case "opacity":
        if (val === null) opacity = 1;
        else if (typeof val === "number" && Number.isFinite(val)) opacity = val;
        else return null;
        hasOpacity = true;
        break;
      case "borderRadius":
      case "borderTopLeftRadius":
      case "borderTopRightRadius":
      case "borderBottomRightRadius":
      case "borderBottomLeftRadius":
        if (val !== null && (typeof val !== "number" || !Number.isFinite(val))) return null;
        hasRadius = true;
        break;
      case "borderColor":
        if (hasPerSideBorderColor(before) || hasPerSideBorderColor(after)) return null;
        if (val === null) borderColor = 0;
        else if (typeof val === "number") borderColor = val | 0;
        else return null;
        hasBorderColor = true;
        break;
      case "transform":
        if (!decomposeTransform2D(val, transformScratch)) return null;
        hasTransform = true;
        break;
      case "zIndex":
        if (val === null) zIndex = 0;
        else if (typeof val === "number" && Number.isFinite(val)) zIndex = val;
        else return null;
        hasZ = true;
        break;
      case "elevation":
        if (val === null) elevation = 0;
        else if (typeof val === "number" && Number.isFinite(val)) elevation = val;
        else return null;
        hasElevation = true;
        break;
      case "color":
        if (viewName !== "AndroidTextInput") return null;
        if (val === null) textColor = DEFAULT_INPUT_TEXT_COLOR;
        else if (typeof val === "number") textColor = val | 0;
        else return null;
        hasTextColor = true;
        break;
      default:
        return null;
    }
  }

  let tl = 0, tr = 0, br = 0, bl = 0;
  if (hasRadius) {
    // Reject if logical radius keys exist on the node (need RTL resolution in Fabric).
    if (
      after.borderTopStartRadius !== undefined || after.borderTopEndRadius !== undefined ||
      after.borderBottomStartRadius !== undefined || after.borderBottomEndRadius !== undefined ||
      after.borderStartStartRadius !== undefined || after.borderStartEndRadius !== undefined ||
      after.borderEndStartRadius !== undefined || after.borderEndEndRadius !== undefined
    ) return null;
    const r0 = cornerRadius(after, "borderTopLeftRadius");
    const r1 = cornerRadius(after, "borderTopRightRadius");
    const r2 = cornerRadius(after, "borderBottomRightRadius");
    const r3 = cornerRadius(after, "borderBottomLeftRadius");
    if (r0 === null || r1 === null || r2 === null || r3 === null) return null;
    tl = r0; tr = r1; br = r2; bl = r3;
  }

  let cursor = at;
  let records = 0;
  if (hasBg) {
    dst[cursor++] = REC_BACKGROUND;
    dst[cursor++] = bg;
    records++;
  }
  if (hasOpacity) {
    dst[cursor++] = REC_OPACITY;
    dst[cursor++] = floatBits(opacity);
    records++;
  }
  if (hasRadius) {
    dst[cursor++] = REC_RADIUS;
    dst[cursor++] = floatBits(tl);
    dst[cursor++] = floatBits(tr);
    dst[cursor++] = floatBits(br);
    dst[cursor++] = floatBits(bl);
    records++;
  }
  if (hasBorderColor) {
    dst[cursor++] = REC_BORDER_COLOR;
    dst[cursor++] = borderColor;
    records++;
  }
  if (hasTransform) {
    dst[cursor++] = REC_TRANSFORM;
    dst[cursor++] = floatBits(transformScratch[0] as number);
    dst[cursor++] = floatBits(transformScratch[1] as number);
    dst[cursor++] = floatBits(transformScratch[2] as number);
    dst[cursor++] = floatBits(transformScratch[3] as number);
    dst[cursor++] = floatBits(transformScratch[4] as number);
    records++;
  }
  if (hasZ || hasElevation) {
    dst[cursor++] = REC_ELEVATION;
    dst[cursor++] = hasZ ? floatBits(zIndex) : NAN_BITS;
    dst[cursor++] = hasElevation ? floatBits(elevation) : NAN_BITS;
    records++;
  }
  if (hasTextColor) {
    dst[cursor++] = REC_TEXT_COLOR;
    dst[cursor++] = textColor;
    records++;
  }
  return { records, nextAt: cursor };
}

/**
 * Reusable zero-allocation batch buffer for `SvelteEngine.flushVisualBatch(buf, count)`.
 * Layout: `[viewCount, tag, recordCount, records..., ...]`, matching `AnimatedWire.kt`.
 */
export class VisualBatchWriter {
  readonly buf = new Int32Array(VISUAL_BUFFER_INTS);
  viewCount = 0;
  cursor = 1;

  reset(): void {
    this.viewCount = 0;
    this.cursor = 1;
  }

  /**
   * Attempts to append one view's paint-only diff. Automatically flushes via `onOverflow` if the buffer is full.
   * Returns `true` when encoded (or empty no-op), `false` when the diff contains non-visual props (Fabric fallback).
   */
  tryAppend(
    tag: number,
    payload: Record<string, unknown>,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    viewName: string,
    onOverflow: (buf: Int32Array, count: number) => void,
  ): boolean {
    if (this.cursor + MAX_VIEW_INTS > VISUAL_BUFFER_INTS) {
      this.flushTo(onOverflow);
    }
    const encoded = encodeVisualRecords(payload, before, after, viewName, this.buf, this.cursor + 2);
    if (encoded === null) return false;
    if (encoded.records === 0) return true;
    this.buf[this.cursor] = tag | 0;
    this.buf[this.cursor + 1] = encoded.records;
    this.cursor = encoded.nextAt;
    this.viewCount++;
    return true;
  }

  flushTo(sink: (buf: Int32Array, count: number) => void): void {
    if (this.viewCount === 0) return;
    this.buf[0] = this.viewCount;
    sink(this.buf, this.cursor);
    this.reset();
  }
}

const deltaScratch = new Int32Array(MAX_VIEW_INTS);

/** Shared empty valid delta `[0]` (`recordCount = 0`) indicating a state style is native-owned even when it matches idle on the current render. */
export const NOOP_VISUAL_DELTA = new Int32Array([0]);

/**
 * Encodes one interactive state delta (`[recordCount, id, payload...]`) for `SvelteEngine.setInteractiveState`.
 * Returns `NOOP_VISUAL_DELTA` when `payload` is null/empty, a compact `Int32Array` when pure-visual, or `null`
 * when any changed key requires Fabric layout/props.
 */
export function encodeInteractiveDelta(
  payload: Record<string, unknown> | null,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  viewName: string,
): Int32Array | null {
  if (payload === null) return NOOP_VISUAL_DELTA;
  const encoded = encodeVisualRecords(payload, before, after, viewName, deltaScratch, 1);
  if (encoded === null) return null;
  if (encoded.records === 0) return NOOP_VISUAL_DELTA;
  deltaScratch[0] = encoded.records;
  return deltaScratch.slice(0, encoded.nextAt);
}

export function int32ArraysEqual(a: Int32Array | null, b: Int32Array | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

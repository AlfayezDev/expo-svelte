/**
 * Zero-allocation, zero-regex CSS hex/rgb/rgba color parser (`parseColorRgba` / `parseColorArgb`).
 * Pure leaf module with zero `react-native` or native dependencies so `renderer.ts`, `native-props.ts`,
 * `ui-state-core.ts`, and `view-configs.ts` can share exact color parsing without pulling Fabric shims.
 */

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;

/** Scans one decimal number `[-+]?\d*\.?\d+` starting at `pos`; returns next index or `-1` on mismatch. Writes parsed float into `scanNum`. */
let scanNum = 0;
function scanDecimal(s: string, pos: number, end: number): number {
  let i = pos;
  let sign = 1;
  if (i < end) {
    const c = s.charCodeAt(i);
    if (c === 45) { sign = -1; i++; }
    else if (c === 43) i++;
  }
  let intPart = 0;
  let digits = 0;
  while (i < end) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) break;
    intPart = intPart * 10 + d;
    digits++;
    i++;
  }
  let fracPart = 0;
  let fracScale = 1;
  if (i < end && s.charCodeAt(i) === 46) {
    i++;
    while (i < end) {
      const d = s.charCodeAt(i) - 48;
      if (d < 0 || d > 9) break;
      fracPart = fracPart * 10 + d;
      fracScale *= 10;
      digits++;
      i++;
    }
  }
  if (digits === 0) return -1;
  scanNum = sign * (intPart + fracPart / fracScale);
  return i;
}

const clampChannel = (n: number): number => {
  const t = n | 0;
  return t < 0 ? 0 : t > 255 ? 255 : t;
};
const clampAlpha = (n: number): number => (n < 0 ? 0 : n > 1 ? 255 : Math.round(n * 255));

/** `0xRRGGBBAA` for the colour spellings the app uses (hex, comma-separated `rgb()`/`rgba()`) without regex or substring allocations. */
export function parseColorRgba(color: string): number | undefined {
  const len = color.length;
  if (len < 4) return undefined;
  const c0 = color.charCodeAt(0);
  if (c0 === 35) {
    if (len === 7) {
      const r1 = hexNibble(color.charCodeAt(1)); const r2 = hexNibble(color.charCodeAt(2));
      const g1 = hexNibble(color.charCodeAt(3)); const g2 = hexNibble(color.charCodeAt(4));
      const b1 = hexNibble(color.charCodeAt(5)); const b2 = hexNibble(color.charCodeAt(6));
      if ((r1 | r2 | g1 | g2 | b1 | b2) < 0) return undefined;
      return (((r1 << 28) | (r2 << 24) | (g1 << 20) | (g2 << 16) | (b1 << 12) | (b2 << 8) | 0xff) >>> 0);
    }
    if (len === 9) {
      const r1 = hexNibble(color.charCodeAt(1)); const r2 = hexNibble(color.charCodeAt(2));
      const g1 = hexNibble(color.charCodeAt(3)); const g2 = hexNibble(color.charCodeAt(4));
      const b1 = hexNibble(color.charCodeAt(5)); const b2 = hexNibble(color.charCodeAt(6));
      const a1 = hexNibble(color.charCodeAt(7)); const a2 = hexNibble(color.charCodeAt(8));
      if ((r1 | r2 | g1 | g2 | b1 | b2 | a1 | a2) < 0) return undefined;
      return (((r1 << 28) | (r2 << 24) | (g1 << 20) | (g2 << 16) | (b1 << 12) | (b2 << 8) | (a1 << 4) | a2) >>> 0);
    }
    if (len === 4) {
      const r = hexNibble(color.charCodeAt(1)); const g = hexNibble(color.charCodeAt(2)); const b = hexNibble(color.charCodeAt(3));
      if ((r | g | b) < 0) return undefined;
      return (((r * 0x11) << 24) | ((g * 0x11) << 16) | ((b * 0x11) << 8) | 0xff) >>> 0;
    }
    if (len === 5) {
      const r = hexNibble(color.charCodeAt(1)); const g = hexNibble(color.charCodeAt(2));
      const b = hexNibble(color.charCodeAt(3)); const a = hexNibble(color.charCodeAt(4));
      if ((r | g | b | a) < 0) return undefined;
      return (((r * 0x11) << 24) | ((g * 0x11) << 16) | ((b * 0x11) << 8) | (a * 0x11)) >>> 0;
    }
    return undefined;
  }
  if (len >= 10 && c0 === 114 && color.charCodeAt(1) === 103 && color.charCodeAt(2) === 98 && color.charCodeAt(len - 1) === 41) {
    let i = color.charCodeAt(3) === 40 ? 4 : color.charCodeAt(3) === 97 && color.charCodeAt(4) === 40 ? 5 : -1;
    if (i < 0) return undefined;
    const end = len - 1;
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    i = scanDecimal(color, i, end);
    if (i < 0) return undefined;
    const r = clampChannel(scanNum);
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    if (i >= end || color.charCodeAt(i) !== 44) return undefined;
    i++;
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    i = scanDecimal(color, i, end);
    if (i < 0) return undefined;
    const g = clampChannel(scanNum);
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    if (i >= end || color.charCodeAt(i) !== 44) return undefined;
    i++;
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    i = scanDecimal(color, i, end);
    if (i < 0) return undefined;
    const b = clampChannel(scanNum);
    while (i < end && isSpace(color.charCodeAt(i))) i++;
    let a = 255;
    if (i < end) {
      if (color.charCodeAt(i) !== 44) return undefined;
      i++;
      while (i < end && isSpace(color.charCodeAt(i))) i++;
      i = scanDecimal(color, i, end);
      if (i < 0) return undefined;
      a = clampAlpha(scanNum);
      while (i < end && isSpace(color.charCodeAt(i))) i++;
    }
    if (i !== end) return undefined;
    return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
  }
  return undefined;
}

/** Parses a CSS hex/rgb/rgba/transparent color string or numeric ARGB int into a signed 32-bit ARGB int (0 on unknown). */
export function parseColorArgb(color: string | number): number {
  if (typeof color === "number") return color | 0;
  const known = parseColorRgba(color);
  if (known === undefined) return 0;
  return (((known << 24) | (known >>> 8)) >>> 0) | 0;
}

/**
 * Pure Unicode BiDi helpers for HTML `dir="auto" | "ltr" | "rtl"` lowering on iOS and Android (`#160`).
 *
 * - Fast ASCII path: Latin letters (`< 0x0590`) return `"ltr"` at index 0 with zero allocations.
 * - Properly skips nested BiDi isolate scopes (`LRI`/`RLI`/`FSI` ... `PDI`) per UAX #9 rule P2/P3.
 * - Android isolation: wraps inline spans carrying `dir` in `LRI`/`RLI`/`FSI` + `PDI`, and prefixes
 *   paragraph runs with `LRM`/`RLM` whenever Android's `FIRSTSTRONG_LTR` heuristic would disagree.
 */

export type HtmlDir = "ltr" | "rtl" | "auto";

export const LRM = "\u200E";
export const RLM = "\u200F";
export const LRI = "\u2066";
export const RLI = "\u2067";
export const FSI = "\u2068";
export const PDI = "\u2069";

export function normalizeHtmlDir(raw: unknown): HtmlDir | undefined {
  if (typeof raw !== "string") return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "ltr" || lower === "rtl" || lower === "auto") return lower;
  return undefined;
}

function isStrongRtl(cp: number): boolean {
  if (cp === 0x200f) return true;
  if (cp >= 0x0590 && cp <= 0x08ff) {
    // Exclude Arabic-Indic digits (0660..0669) and Extended Arabic-Indic digits (06F0..06F9) which are AN/EN, not strong R/AL.
    if ((cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06f0 && cp <= 0x06f9)) return false;
    // Exclude combining marks (0591..05BD, 064B..065F, 0670, 06D6..06ED).
    if ((cp >= 0x0591 && cp <= 0x05bd) || (cp >= 0x064b && cp <= 0x065f) || cp === 0x0670 || (cp >= 0x06d6 && cp <= 0x06ed)) return false;
    return true;
  }
  if ((cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfefc)) return true;
  if ((cp >= 0x10800 && cp <= 0x10fff) || (cp >= 0x1e800 && cp <= 0x1efff)) return true;
  return false;
}

function isStrongLtr(cp: number): boolean {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return true;
  if (cp === 0x200e) return true;
  if (cp >= 0x00c0 && cp <= 0x024f) return cp !== 0x00d7 && cp !== 0x00f7;
  if (cp >= 0x0250 && cp <= 0x02af) return true;
  if (cp >= 0x0370 && cp <= 0x058f) return true;
  if (cp >= 0x0900 && cp <= 0x1fff) return true;
  if (cp >= 0x2c00 && cp <= 0x2dff) return true;
  if (cp >= 0x3040 && cp <= 0x30ff) return true;
  if (cp >= 0x3400 && cp <= 0x9fff) return true;
  if (cp >= 0xac00 && cp <= 0xd7af) return true;
  if (cp >= 0xf900 && cp <= 0xfaff) return true;
  if ((cp >= 0xff21 && cp <= 0xff3a) || (cp >= 0xff41 && cp <= 0xff5a)) return true;
  return false;
}

/**
 * Returns the direction of the first strong Unicode BiDi character (L vs R/AL) in `text`,
 * skipping neutral punctuation/digits and nested isolate blocks (`LRI`/`RLI`/`FSI` ... `PDI`).
 */
export function detectFirstStrongDir(text: string): "ltr" | "rtl" | null {
  let isolateDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Fast ASCII path (handles Latin text, identifiers, emails at index 0).
    if (code < 0x0590) {
      if (isolateDepth === 0 && ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a))) return "ltr";
      if (isolateDepth === 0 && code >= 0x00c0 && isStrongLtr(code)) return "ltr";
      continue;
    }
    if (code === 0x2066 || code === 0x2067 || code === 0x2068) {
      isolateDepth++;
      continue;
    }
    if (code === 0x2069) {
      if (isolateDepth > 0) isolateDepth--;
      continue;
    }
    if (isolateDepth > 0) continue;
    let cp = code;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (isStrongRtl(cp)) return "rtl";
    if (isStrongLtr(cp)) return "ltr";
  }
  return null;
}

/** Returns the Android paragraph BiDi prefix (`LRM` or `RLM`) needed when `FIRSTSTRONG_LTR` would disagree with `resolvedDir`, else `undefined`. */
export function paragraphBidiPrefix(text: string, resolvedDir: "ltr" | "rtl"): string | undefined {
  if (text.length === 0) return undefined;
  const mark = resolvedDir === "rtl" ? RLM : LRM;
  if (text.charCodeAt(0) === mark.charCodeAt(0)) return undefined;
  const detected = detectFirstStrongDir(text);
  return detected === resolvedDir ? undefined : mark;
}

/** Returns the Android inline BiDi isolate prefix (`LRI`, `RLI`, or `FSI`) for a nested inline span with `dir`. */
export function inlineBidiPrefix(dir: HtmlDir): string {
  return dir === "ltr" ? LRI : dir === "rtl" ? RLI : FSI;
}

/** Wraps an inline text string with BiDi isolate marks (`LRI`/`RLI`/`FSI` + `PDI`) for Android inline spans. */
export function wrapInlineBidi(text: string, dir: HtmlDir): string {
  if (text.length === 0) return text;
  return `${inlineBidiPrefix(dir)}${text}${PDI}`;
}

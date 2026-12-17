/**
 * Multi-font CSS `font-family` fallback stack resolution (`#160`):
 *
 * - Single-font strings (`"Inter"`, `"System"`, `"monospace"`) return untouched on a single `includes(",")` check (0 allocs).
 * - Multi-font stacks (`"Inter, IBM Plex Sans Arabic"`) fast-skip pure Latin/ASCII text (`ch <= 0x024F`) to the primary font.
 * - For non-Latin scripts (Arabic, Hebrew, CJK, Hangul, Devanagari, Cyrillic, Greek, Thai), selects the first font in the
 *   stack whose `@font-face` `unicode-range` covers the character, else a script-matching family name in the stack, else the
 *   first declared fallback family.
 */

type UnicodeRange = readonly [number, number];

const parsedStacks = new Map<string, readonly string[]>();
const MAX_STACK_CACHE = 128;

const fontRanges = new Map<string, readonly UnicodeRange[]>();

/** Parses a CSS `unicode-range` descriptor (`U+0600-06FF, U+0750-077F, U+200?`) into numeric `[start, end]` pairs. */
export function parseUnicodeRange(spec: string): UnicodeRange[] {
  const out: UnicodeRange[] = [];
  for (const part of spec.split(",")) {
    const trimmed = part.trim().toUpperCase();
    if (!trimmed.startsWith("U+")) continue;
    const body = trimmed.slice(2);
    if (body.includes("?")) {
      const start = Number.parseInt(body.replaceAll("?", "0"), 16);
      const end = Number.parseInt(body.replaceAll("?", "F"), 16);
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end) out.push([start, end]);
    } else if (body.includes("-")) {
      const [lo, hi] = body.split("-");
      const start = Number.parseInt(lo ?? "", 16);
      const end = Number.parseInt(hi ?? "", 16);
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end) out.push([start, end]);
    } else {
      const cp = Number.parseInt(body, 16);
      if (Number.isFinite(cp)) out.push([cp, cp]);
    }
  }
  return out;
}

/** Registers `@font-face` `unicode-range` metadata (called from `css/runtime.ts:setClassTable`). */
export function setFontRanges(ranges: Readonly<Record<string, string>> | undefined): void {
  fontRanges.clear();
  if (ranges === undefined) return;
  for (const [family, spec] of Object.entries(ranges)) {
    const parsed = parseUnicodeRange(spec);
    if (parsed.length > 0) fontRanges.set(family.trim().toLowerCase(), parsed);
  }
}

function coversCodePoint(family: string, cp: number): boolean {
  const ranges = fontRanges.get(family.toLowerCase());
  if (ranges === undefined) return false;
  for (let i = 0; i < ranges.length; i++) {
    const [lo, hi] = ranges[i]!;
    if (cp >= lo && cp <= hi) return true;
  }
  return false;
}

function splitFontStack(stack: string): readonly string[] {
  const cached = parsedStacks.get(stack);
  if (cached !== undefined) return cached;
  if (parsedStacks.size >= MAX_STACK_CACHE) parsedStacks.clear();
  const families = stack
    .split(",")
    .map((part) => part.trim().replace(/^["']|["']$/g, "").trim())
    .filter((part) => part !== "");
  parsedStacks.set(stack, families);
  return families;
}

type ScriptTag = "arabic" | "hebrew" | "cjk" | "hangul" | "devanagari" | "cyrillic" | "greek" | "thai" | "other";

function scriptOfCodePoint(cp: number): ScriptTag {
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0x0870 && cp <= 0x08ff) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfefc)) return "arabic";
  if ((cp >= 0x0590 && cp <= 0x05ff) || (cp >= 0xfb1d && cp <= 0xfb4f)) return "hebrew";
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff)) return "cjk";
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0xac00 && cp <= 0xd7af)) return "hangul";
  if (cp >= 0x0900 && cp <= 0x097f) return "devanagari";
  if (cp >= 0x0400 && cp <= 0x052f) return "cyrillic";
  if (cp >= 0x0370 && cp <= 0x03ff) return "greek";
  if (cp >= 0x0e00 && cp <= 0x0e7f) return "thai";
  return "other";
}

const SCRIPT_HINTS: Record<ScriptTag, RegExp | null> = {
  arabic: /arabic|arab|cairo|tajawal|amiri|almarai|changa|readex|vazirmatn|naskh|kufi|ruqaa|scheherazade/i,
  hebrew: /hebrew|heebo|frank|david|assistant|varela/i,
  cjk: /cjk|sc\b|tc\b|jp\b|hans|hant|hiragino|pingfang|yahei|meiryo|yu\s*gothic|noto\s*sans\s*(?:jp|sc|tc)/i,
  hangul: /kr\b|korean|hangul|pretendard|nanum|malgun|apple\s*sd/i,
  devanagari: /devanagari|hindi|mukta|hind\b|tiro/i,
  cyrillic: /cyrillic/i,
  greek: /greek/i,
  thai: /thai|sarabun|kanit|prompt/i,
  other: null,
};

/**
 * Selects the single React Native `fontFamily` name for `text` from a CSS font stack (`"Inter, IBM Plex Sans Arabic"`).
 * Zero-cost for single-font strings and pure Latin/ASCII strings.
 */
export function resolveFontForText(fontFamily: string, text: string): string {
  if (!fontFamily.includes(",")) return fontFamily;
  const families = splitFontStack(fontFamily);
  const primary = families[0];
  if (primary === undefined) return fontFamily;
  if (families.length === 1 || text.length === 0) return primary;

  // Fast skip: find the first non-Latin letter/symbol (> 0x024F, ignoring common punctuation/spaces 0x2000..0x206F).
  let firstNonLatin = -1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x024f || (code >= 0x2000 && code <= 0x206f)) continue;
    firstNonLatin = code;
    break;
  }
  if (firstNonLatin < 0) return primary;

  // 1. Exact `@font-face` `unicode-range` match in declared stack order.
  if (fontRanges.size > 0) {
    for (let i = 0; i < families.length; i++) {
      const fam = families[i]!;
      if (coversCodePoint(fam, firstNonLatin)) return fam;
    }
  }

  // 2. Script-name hint match among declared stack entries (checks fallbacks first so primary Latin doesn't steal).
  const script = scriptOfCodePoint(firstNonLatin);
  const hint = SCRIPT_HINTS[script];
  if (hint !== null) {
    for (let i = 0; i < families.length; i++) {
      const fam = families[i]!;
      if (hint.test(fam)) return fam;
    }
  }

  // 3. Fallback to the first declared fallback family for non-Latin text when primary has no covering range.
  return families[1] ?? primary;
}

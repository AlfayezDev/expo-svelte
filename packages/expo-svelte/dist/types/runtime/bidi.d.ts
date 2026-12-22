/**
 * Pure Unicode UAX #9 BiDi helpers (`src/runtime/bidi.ts`).
 * Shared by both `src/direct/` and `src/fabric/` with zero React Native or Fabric imports.
 */
export type HtmlDir = "ltr" | "rtl" | "auto";
export declare const LRM = "\u200E";
export declare const RLM = "\u200F";
export declare const LRI = "\u2066";
export declare const RLI = "\u2067";
export declare const FSI = "\u2068";
export declare const PDI = "\u2069";
export declare function normalizeHtmlDir(raw: unknown): HtmlDir | undefined;
export declare function detectFirstStrongDir(text: string): "ltr" | "rtl" | null;
export declare function paragraphBidiPrefix(text: string, resolvedDir: "ltr" | "rtl"): string | undefined;
export declare function inlineBidiPrefix(dir: HtmlDir): string;
export declare function wrapInlineBidi(text: string, dir: HtmlDir): string;

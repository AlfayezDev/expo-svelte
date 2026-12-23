/**
 * CSS colors to React Native color strings: `#rrggbb`, or `rgba(r, g, b, a)` when not opaque.
 * Implementation lives in `src/runtime/color-convert.ts` so runtime inline styles share it
 * without bundling the stylesheet AST parser (`src/css/parse.ts`).
 */
export { type ColorResult, colorAlpha, convertColor } from "../runtime/color-convert.ts";

/**
 * CSS colors to React Native color strings: `#rrggbb`, or `rgba(r, g, b, a)` when not opaque.
 * Implementation lives in `src/color-convert.ts` so runtime inline styles share it
 * without bundling the stylesheet AST parser (`src/css/parse.ts`) and without `dist/node`
 * reaching into `src/runtime/*`.
 */
export { type ColorResult, colorAlpha, convertColor } from "../color-convert.ts";

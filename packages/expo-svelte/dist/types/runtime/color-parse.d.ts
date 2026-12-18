/**
 * Pure zero-allocation CSS hex/rgb/rgba color parser (`src/runtime/color-parse.ts`).
 * Shared by both `src/direct/` and `src/fabric/` with zero React Native or Fabric imports.
 */
/** `0xRRGGBBAA` for hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`, and core named colors. */
export declare function parseColorRgba(color: string): number | undefined;
/** Parses a CSS color string or numeric ARGB int into a signed 32-bit `0xAARRGGBB` int (0 on unknown). */
export declare function parseColorArgb(color: string | number): number;

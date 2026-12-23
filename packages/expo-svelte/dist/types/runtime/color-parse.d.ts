/** `0xRRGGBBAA` for any color a stylesheet takes; undefined for what is not one. */
export declare function parseColorRgba(color: string): number | undefined;
/** Parses a CSS color string or numeric ARGB int into a signed 32-bit `0xAARRGGBB` int (0 on unknown). */
export declare function parseColorArgb(color: string | number): number;

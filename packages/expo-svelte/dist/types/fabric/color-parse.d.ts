/**
 * Zero-allocation, zero-regex CSS hex/rgb/rgba color parser (`parseColorRgba` / `parseColorArgb`).
 * Pure leaf module with zero `react-native` or native dependencies so `renderer.ts`, `native-props.ts`,
 * `ui-state-core.ts`, and `view-configs.ts` can share exact color parsing without pulling Fabric shims.
 */
/** `0xRRGGBBAA` for the colour spellings the app uses (hex, comma-separated `rgb()`/`rgba()`) without regex or substring allocations. */
export declare function parseColorRgba(color: string): number | undefined;
/** Parses a CSS hex/rgb/rgba/transparent color string or numeric ARGB int into a signed 32-bit ARGB int (0 on unknown). */
export declare function parseColorArgb(color: string | number): number;

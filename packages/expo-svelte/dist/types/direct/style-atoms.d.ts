/**
 * Two-Tier Lossless Binary CSS Atoms & Diff Encoder (`src/direct/style-atoms.ts`).
 *
 * Solves all 12 Red Team 2 CSS edge cases cleanly:
 *   - Tier 1 (`StyleAtomPool`): pre-bakes whole static merged style objects into immutable binary
 *     `(StylePropId, payload...)` slices + 32-bit `AtomMetaFlag` + side-metadata (`gridCols`,
 *     `gridColSpan`, `clampLines`, `clampMode`) + `(scheme, dir)` 4-slot lookup + lazy `decodeAtom()`.
 *   - Tier 2 (`encodeStyleDiff`): emits `CMD_APPLY_ATOM` (when applicable) plus typed `CMD_SET_PROP`
 *     overrides AND explicit `CMD_UNSET_PROP` (strictly distinct from `0`, so `opacity: undefined`,
 *     `width: undefined`, `shadow-none`, etc. reset to exact defaults / `YGUndefined`).
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
import type { CommandWriter } from "./command-wire.js";
import type { DirectAtomPoolPayload } from "./host-context.js";
export type StyleObject = Readonly<Record<string, unknown>>;
export interface AtomSideMeta {
    readonly gridCols?: number;
    readonly gridColSpan?: number;
    readonly clampLines?: number;
    readonly clampMode?: string;
}
export interface BakedAtom {
    readonly atomId: number;
    readonly metaFlags: number;
    readonly sideMeta: AtomSideMeta;
    readonly propKeys: ReadonlySet<string>;
}
/** 4-slot static variant tuple indexed by `(scheme === "dark" ? 1 : 0) | (rtl ? 2 : 0)`. */
export type VariantAtomTuple = readonly [lightLtr: number, darkLtr: number, lightRtl: number, darkRtl: number];
/** Flattens arbitrary nested RN/Svelte style arrays into one plain merged object (last key wins, `null` deletes). */
export declare function flattenStyle(input: unknown, out?: Record<string, unknown>): Record<string, unknown>;
/** Computes the 32-bit `AtomMetaFlag` word and side-metadata for a flattened style object. */
export declare function analyzeStyleMeta(style: StyleObject): {
    metaFlags: number;
    sideMeta: AtomSideMeta;
};
/** Emits an explicit `CMD_UNSET_PROP` when a previously-set style property disappears (`undefined` or `null`). */
export declare function emitStyleUnset(w: CommandWriter, tag: number, key: string): void;
/**
 * Tier-1 Pre-Baked Style Atom Pool (`StyleAtomPool`).
 *
 * Whole static merged styles are baked once into a contiguous `Int32Array` stream uploaded to
 * `DirectEngineCore::atomPool().load(...)`. Cold-path consumers (`getComputedStyle()`, `List`,
 * `LinearGradient`, `ExpoBlurView`) lazily read `decodeAtom(atomId)` with zero hot-path overhead.
 */
export declare class DirectStyleAtomPool {
    private ops;
    private offsets;
    private lengths;
    private metaFlags;
    private strings;
    private atoms;
    private frozenStyles;
    get size(): number;
    /** Bakes one static merged style object into an immutable Tier-1 atom ID. */
    bake(mergedStyle: StyleObject): BakedAtom;
    /** Lazy cold-path readback for `getComputedStyle()`, `List`, `LinearGradient`, `ExpoBlurView`, etc. */
    decodeAtom(atomId: number): StyleObject | undefined;
    getAtom(atomId: number): BakedAtom | undefined;
    /** Selects the active `atomId` from a 4-slot `(scheme, dir)` tuple in O(1). */
    static selectVariant(tuple: VariantAtomTuple, dark: boolean, rtl: boolean): number;
    /** Exports the binary upload payload for `DirectEngineTransport.loadStyleAtomPool(...)`. */
    toUploadPayload(): DirectAtomPoolPayload;
}
export declare function encodeStyleDiff(w: CommandWriter, tag: number, prevStyle: StyleObject | null, nextStyle: StyleObject, prevAtomId: number | null, nextAtomId: number | null, pool?: DirectStyleAtomPool, currentColorArgb?: number): void;

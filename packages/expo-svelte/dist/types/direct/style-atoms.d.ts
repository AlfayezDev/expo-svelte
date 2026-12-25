/**
 * Two-tier lossless binary CSS atoms and diff encoder:
 *   - Tier 1 (`StyleAtomPool`): pre-bakes static merged styles into immutable binary
 *     `(StylePropId, payload...)` slices + 32-bit `AtomMetaFlag` + side-metadata + lazy `decodeAtom()`.
 *   - Tier 2 (`encodeStyleDiff`): emits `CMD_APPLY_ATOM` plus typed `CMD_SET_PROP` overrides
 *     and explicit `CMD_UNSET_PROP` (distinct from `0`, so `undefined` resets to defaults / `YGUndefined`).
 *
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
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
export declare function normalizeTransformOriginForNative(val: unknown): [number | string, number | string, number] | null;
export interface ParsedShadow {
    offsetX: number;
    offsetY: number;
    blurRadius: number;
    spreadDistance: number;
    color: number;
    inset: boolean;
}
export declare function isCurrentColorKeyword(v: unknown): boolean;
export declare function parseBoxShadows(raw: unknown, currentColorArgb?: number): ParsedShadow[];
/** Flattens arbitrary nested RN/Svelte style arrays into one plain merged object (last key wins, `null` deletes). */
export declare function flattenStyle(input: unknown, out?: Record<string, unknown>): Record<string, unknown>;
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
    private atoms;
    private frozenStyles;
    get size(): number;
    get opCount(): number;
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
/** True if `style` references CSS `currentColor` on any visual prop so theme/color inheritance triggers a refresh. */
export declare function styleUsesCurrentColor(style: StyleObject): boolean;
export declare function encodeStyleDiff(w: CommandWriter, tag: number, prevStyle: StyleObject | null, nextStyle: StyleObject, prevAtomId: number | null, nextAtomId: number | null, pool?: DirectStyleAtomPool, currentColorArgb?: number, currentColorChanged?: boolean): void;

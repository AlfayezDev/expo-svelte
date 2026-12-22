/**
 * Packed binary command writer for `DirectHost -> DirectEngineCore`.
 * Encodes commands into a growable `Int32Array` + interned `string[]` table with static capacity bounds.
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */
import { type KindValue, type StylePropIdValue } from "./wire-constants.js";
export interface EncodedTextFragment {
    readonly text: string;
    readonly fontSizeDp: number;
    readonly color: number;
    readonly fontWeight: number;
    readonly italic: boolean;
    readonly fontFamily?: string;
    readonly letterSpacingDp: number;
    readonly lineHeightDp: number;
    readonly allowFontScaling: boolean;
    readonly maxFontSizeMultiplier: number;
    readonly flags: number;
    readonly transform: number;
    readonly targetTag: number;
    readonly isLink: boolean;
    readonly backgroundColor?: number;
    readonly opacity?: number;
    readonly shadowDxDp?: number;
    readonly shadowDyDp?: number;
    readonly shadowRadiusDp?: number;
    readonly shadowColor?: number;
    readonly fontVariant?: number;
}
export interface EncodedParagraphSpec {
    readonly alignment: number;
    readonly maxLines: number;
    readonly ellipsize: number;
    readonly breakStrategy: number;
    readonly includeFontPadding: boolean;
    readonly hyphenation: number;
    readonly adjustsFontSizeToFit: boolean;
    readonly minimumFontSizePx: number;
    readonly textAlignVertical: number;
    readonly baseWritingDirection: number;
    readonly fragments: readonly EncodedTextFragment[];
}
export interface CommandBatchSlice {
    readonly cmds: Int32Array;
    readonly cmdCount: number;
    readonly strings: readonly string[];
}
export declare class CommandWriter {
    private buf;
    private len;
    private strings;
    private stringMap;
    constructor(initialCapacity?: number);
    reset(): void;
    get length(): number;
    get stringCount(): number;
    private ensure;
    putInt(v: number): void;
    putFloat(v: number): void;
    addString(s: string | undefined | null): number;
    createSurface(surfaceId: number, widthDp: number, heightDp: number, density: number, fontScale: number, rtl: boolean): void;
    destroySurface(surfaceId: number): void;
    setSurfaceConfig(surfaceId: number, widthDp: number, heightDp: number, density: number, fontScale: number, rtl: boolean): void;
    createNode(surfaceId: number, tag: number, fullGen: number, kind: KindValue): void;
    deleteNode(tag: number, fullGen: number): void;
    setChildren(parentOrSurfaceId: number, childTags: readonly number[]): void;
    applyAtom(tag: number, atomId: number): void;
    beginSetProp(tag: number, propId: StylePropIdValue): void;
    unsetProp(tag: number, propId: StylePropIdValue, edgeOrGutter?: number): void;
    setTextFragments(tag: number, spec: EncodedParagraphSpec): void;
    /** Zero-allocation fast path for single-fragment plain text. */
    setTextSingleFragment(tag: number, alignment: number, maxLines: number, ellipsize: number, includeFontPadding: boolean, adjustsFontSizeToFit: boolean, minimumFontSizePx: number, baseWritingDirection: number, text: string, fontSizeDp: number, color: number, fontWeight: number, italic: boolean, fontFamily: string | undefined, letterSpacingDp: number, lineHeightDp: number, allowFontScaling: boolean, maxFontSizeMultiplier: number, flags: number, transform: number, targetTag: number): void;
    setModalSize(tag: number, widthDp: number, heightDp: number): void;
    reclaimSlots(slots: readonly number[]): void;
    commit(surfaceId: number, txSeq: number): void;
    snapshot(): CommandBatchSlice;
}

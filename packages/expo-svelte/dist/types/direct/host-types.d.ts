/** Shared types, wire enum tables, and pure style/text/grid helpers for `DirectHost`. */
import type { NativeNode } from "../renderer.js";
import type { HtmlDir } from "../runtime/bidi.js";
import type { EncodedTextFragment } from "./command-wire.js";
import type { DirectRect } from "./host-context.js";
import type { StyleObject } from "./style-atoms.js";
import { type KindValue } from "./wire-constants.js";
export interface DirectHostHandle {
    readonly tag: number;
    readonly _nativeTag: number;
    readonly __nativeTag: number;
    readonly node: NativeNode;
    measure(cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void): void;
    measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void;
    measureLayout(relativeTo: unknown, onSuccess: (x: number, y: number, w: number, h: number) => void, onFail?: () => void): void;
    getBoundingClientRect(): DirectRect;
    unstable_getBoundingClientRect(): DirectRect;
    dispatchCommand(name: string, args?: readonly unknown[]): void;
    position(): number[];
    scrollTo(options?: {
        x?: number;
        y?: number;
        animated?: boolean;
    } | number, deprecatedY?: number, deprecatedAnimated?: boolean): void;
    scrollToEnd(options?: {
        animated?: boolean;
    }): void;
    focus(): void;
    blur(): void;
    isFocused(): boolean;
    setSelection(start: number, end: number): void;
    setNativeProps(props: Record<string, unknown>): void;
    /** Runs `fn(tag)` immediately if committed on C++ Core, or right after the next surface commit. */
    onTagReady(fn: (tag: number) => void): () => void;
}
export type DirectResizeListener = (rect: DirectRect) => void;
export interface DirectSurfaceConfig {
    widthDp: number;
    heightDp: number;
    density: number;
    fontScale: number;
    rtl: boolean;
}
/** What a fragment can have besides its font and colour. A background and an opacity are only ever a nested text's: any other text's are its view's. */
export type TextExtras = Pick<EncodedTextFragment, "backgroundColor" | "opacity" | "shadowColor" | "shadowDxDp" | "shadowDyDp" | "shadowRadiusDp" | "fontVariant">;
export interface TextInheritedStyle {
    color: number;
    hasExplicitColor: boolean;
    fontSizeDp: number;
    fontWeight: number;
    italic: boolean;
    fontFamily: string | undefined;
    letterSpacingDp: number;
    lineHeightDp: number;
    lineHeightFactor: number | undefined;
    letterSpacingEm: number | undefined;
    allowFontScaling: boolean;
    maxFontSizeMultiplier: number;
    textAlign: number;
    textTransform: number;
    textFlags: number;
    extras: TextExtras | undefined;
    dir: HtmlDir | undefined;
}
export interface NodeRecord {
    readonly node: NativeNode;
    readonly surfaceId: number;
    readonly kind: KindValue;
    readonly slot: number;
    readonly gen: number;
    readonly tag: number;
    committedOnCore: boolean;
    propsDirty: boolean;
    childrenDirty: boolean;
    textDirty: boolean;
    subtreeDirty: boolean;
    usesDefaultInk: boolean;
    hasLayoutHandler: boolean;
    atomId: number | null;
    prevStyle: StyleObject | null;
    prevViewFlags: number;
    prevA11yState: number;
    prevA11yMode: number;
    prevClearMask: number;
    prevCurrentColor: number;
    usesCurrentColorStyle: boolean;
    prevChildTags: number[];
    prevChildRecords: NodeRecord[];
    lastBaseInherited: TextInheritedStyle | null;
    lastDerivedInherited: TextInheritedStyle | null;
    clampLines: number | undefined;
    clampMode: string | undefined;
    gridCtx: GridContext | null;
    gridWidth: number;
    implicitRunTags: Array<{
        slot: number;
        gen: number;
        tag: number;
        committed: boolean;
    }>;
    inlineSpanTags: number[] | null;
    inlineSpanNodes: NativeNode[] | null;
    scrollContent: {
        slot: number;
        gen: number;
        tag: number;
        committed: boolean;
        prevStyle: StyleObject | null;
        prevChildTags: number[];
    } | null;
    foreignViewName: string | null;
    foreignMounted: boolean;
    inputEventCount: number;
    inputLastText: string | undefined;
    prevInputAttrs: Readonly<Record<string, unknown>> | null;
    focused: boolean;
    activeRefRaw: unknown;
    activeRef: ((handle: DirectHostHandle | null) => void) | null;
    handle: DirectHostHandle | null;
    lastRect: DirectRect | null;
    lastLayoutRect: DirectRect | null;
    lastAttrs: Readonly<Record<string, unknown>> | null;
    isHtmlFlex: boolean | undefined;
}
export interface SurfaceRecord {
    readonly surfaceId: number;
    readonly rootNode: NativeNode;
    config: DirectSurfaceConfig;
    dirty: boolean;
    configDirty: boolean;
    createdOnCore: boolean;
    firstCommitSent: boolean;
    nodes: Set<NodeRecord>;
}
export declare const NAV_TAG_NAMES: Set<string>;
export declare const TRANSPARENT_TAGS: Set<string>;
export declare const KIND_BY_TAG: Readonly<Record<string, KindValue>>;
export declare const EMPTY_ATTRS: Readonly<Record<string, unknown>>;
export declare const EMPTY_STYLE: StyleObject;
export declare const FRAGMENT_ROOT_STYLE: StyleObject;
export declare const SCROLL_DEFAULT_VERT_STYLE: StyleObject;
export declare const SCROLL_DEFAULT_HORIZ_STYLE: StyleObject;
export declare const PROGRESS_DEFAULT_SM_STYLE: StyleObject;
export declare const PROGRESS_DEFAULT_LG_STYLE: StyleObject;
export declare const EMPTY_CLAMP: {
    clampLines?: number;
    clampMode?: string;
};
export declare const TEXT_ALIGN_CODE: Readonly<Record<string, number>>;
export declare const INPUT_TEXT_ALIGN_CODE: Readonly<Record<string, number>>;
export declare const ELLIPSIZE_CODE: Readonly<Record<string, number>>;
export declare const RESIZE_MODE_CODE: Readonly<Record<string, number>>;
export declare const IMAGE_CACHE_POLICY_CODE: Readonly<Record<string, number>>;
export declare const TEXT_TRANSFORM_CODE: Readonly<Record<string, number>>;
export declare const KEYBOARD_TYPE_CODE: Readonly<Record<string, number>>;
export declare const AUTO_CAPITALIZE_CODE: Readonly<Record<string, number>>;
export declare const RETURN_KEY_CODE: Readonly<Record<string, number>>;
export declare const SUBMIT_BEHAVIOR_CODE: Readonly<Record<string, number>>;
export declare const IMPORTANT_FOR_AUTOFILL_CODE: Readonly<Record<string, number>>;
export declare const TEXT_ALIGN_VERTICAL_CODE: Readonly<Record<string, number>>;
export declare const WRITING_DIR_CODE: Readonly<Record<string, number>>;
export declare const SNAP_ALIGN_CODE: Readonly<Record<string, number>>;
export declare const KEYBOARD_DISMISS_CODE: Readonly<Record<string, number>>;
export declare const OVERSCROLL_CODE: Readonly<Record<string, number>>;
export declare const LIVE_REGION_CODE: Readonly<Record<string, number>>;
export declare const IMPORTANT_A11Y_CODE: Readonly<Record<string, number>>;
export declare const ARIA_ROLES_MAP: Readonly<Record<string, number>>;
export declare function parseFontWeight(raw: unknown): number;
/** The bit of a fragment's `flags` that says it has a background; 1 is an underline, 2 a line through. */
export declare const TEXT_HAS_BACKGROUND = 4;
/** The text shadow and the font variant of a style over the ones it inherits; `base` when it has neither. */
export declare function deriveTextExtras(base: TextExtras | undefined, style: StyleObject): TextExtras | undefined;
/** Resolves CSS multi-font fallback stack (`"Inter, ReadexPro, sans-serif"`) for a fragment's text script. */
export declare function resolveFontFamilyForText(fontFamily: string | undefined, text: string): string | undefined;
export declare function isTransparentNode(node: NativeNode): boolean;
export declare function resolveKindForElement(node: NativeNode): KindValue;
export declare function collectPlainText(node: NativeNode): string;
export interface GridContext {
    readonly cols: number;
    readonly colGap: number;
    readonly innerWidth: number;
}
export declare function resolveHorizontalPadding(style: StyleObject): number;
export declare function gridItemStyleFor(grid: GridContext, childStyle: StyleObject): StyleObject;
export declare function sameTextInherited(a: TextInheritedStyle | null, b: TextInheritedStyle): boolean;
export declare function sameIntArray(a: readonly number[], b: readonly number[]): boolean;
export declare function sameShallowExceptKey(a: Readonly<Record<string, unknown>> | null, b: Readonly<Record<string, unknown>>, skipKey: string): boolean;
export declare function sameStyleShallow(a: StyleObject | null, b: StyleObject): boolean;
export declare function argbToCssHex(argb: number): string;
export declare function kindToHostViewName(kind: KindValue): string;
/** Default native styles for HTML elements lowered with `nativeBase="..."`. */
export declare function resolveNativeBaseStyle(token: string, density: number): StyleObject | null;
/** Converts CSS-string `node.dom.inline` writes (Svelte transitions / `animate:` / `element.inert`) to RN style values. */
export declare function parseDomInlineStyle(inline: Readonly<Record<string, string>>): StyleObject | null;
export declare const HANDLE_PROTOTYPE: object;

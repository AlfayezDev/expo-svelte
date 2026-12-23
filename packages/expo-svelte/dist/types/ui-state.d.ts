import { type UiStyleEntry, type UiStyleSpec, type UiTargetRef } from "./ui-state-core.js";
export { UI_SIGNAL_BRAND, argbToCssRgba, blendArgb, evalUiInterpolate, evalUiInterpolateColor, extractUiStyle, hasUiSignal, interpolate, interpolateColor, isUiSignal, keyboardHeight, scrollX, scrollY, uiState, type ExtractedUiStyle, type UiAnimEasing, type UiAnimateOptions, type UiAnySignal, type UiAxis, type UiColorSignalValue, type UiDriveColorKey, type UiDriveKey, type UiDriveScalarKey, type UiExtrapolate, type UiInterpolatedColor, type UiInterpolatedNumber, type UiKeyboardSignal, type UiNumericSignalValue, type UiNumericSource, type UiScrollSignal, type UiSignalStyle, type UiStateListener, type UiStateSignal, type UiStyleEntry, type UiStyleProp, type UiStyleSpec, type UiTargetRef, type UiTransformOp, } from "./ui-state-core.js";
export type UiDriveAttachment = {
    readonly native: boolean;
    readonly resolvedAll: boolean;
    dispose(): void;
};
/**
 * Attaches extracted UI-thread signal entries onto `targetTag` via `MotionGraphCore`.
 * Works identically across Android and iOS with zero legacy visual batches.
 */
export declare function attachUiEntries(targetTag: number, entries: readonly UiStyleEntry[]): UiDriveAttachment;
/** Attaches declarative UI-thread styles onto a mounted view handle or numeric tag. */
export declare function attachUiDrive(target: UiTargetRef, spec: UiStyleSpec): UiDriveAttachment;
type UiDriveNode = {
    setProp?(key: string, value: unknown): void;
    removeProp?(key: string): void;
    tag?: number;
    hostState?: {
        tag?: number;
    };
    onTagReady?: (fn: (tag: number) => void) => () => void;
};
/** Svelte action (`use:uiDrive={{ opacity: interpolate(y, [0, 100], [1, 0]) }}`) for declarative UI-thread motion. */
export declare function uiDrive(node: UiDriveNode, spec: UiStyleSpec | undefined): {
    update(next: UiStyleSpec | undefined): void;
    destroy(): void;
};

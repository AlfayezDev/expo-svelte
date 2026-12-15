import { type UiStyleEntry, type UiStyleSpec, type UiTargetRef } from "./ui-state-core.js";
export { UI_SIGNAL_BRAND, argbToCssRgba, blendArgb, evalUiInterpolate, evalUiInterpolateColor, extractUiStyle, hasUiSignal, interpolate, interpolateColor, isUiSignal, keyboardHeight, scrollX, scrollY, uiState, type ExtractedUiStyle, type UiAnimEasing, type UiAnimateOptions, type UiAnySignal, type UiAxis, type UiColorSignalValue, type UiDriveColorKey, type UiDriveKey, type UiDriveScalarKey, type UiEnhancedStyle, type UiExtrapolate, type UiInterpolatedColor, type UiInterpolatedNumber, type UiKeyboardSignal, type UiNumericSignalValue, type UiNumericSource, type UiScrollSignal, type UiStateListener, type UiStateSignal, type UiStyleEntry, type UiStyleProp, type UiStyleSpec, type UiTargetRef, type UiTransformOp, } from "./ui-state-core.js";
export type UiDriveAttachment = {
    readonly native: boolean;
    readonly resolvedAll: boolean;
    dispose(): void;
};
/**
 * Attaches extracted UI-thread signal entries onto a native view tag (`targetTag`).
 * Routes scroll signals to `ScrollDrive`, keyboard signals to `KeyboardDrive`, and `uiState` signals
 * to `VisualBatchWriter` + `EngineAnimator`. Returns a handle that unbinds cleanly on dispose.
 */
export declare function attachUiEntries(targetTag: number, entries: readonly UiStyleEntry[]): UiDriveAttachment;
/** Imperative helper to attach a `UiStyleSpec` to a `HostHandle` or numeric tag. */
export declare function attachUiDrive(target: UiTargetRef, spec: UiStyleSpec): UiDriveAttachment;
/**
 * `use:uiDrive={{ opacity: interpolate(sy, [0, 120], [1, 0]) }}`: Svelte action attaching
 * UI-thread visual drivers to a lowered primitive (`<View use:uiDrive={...}>`) or host tag.
 */
export declare function uiDrive(node: object, value: UiStyleSpec | undefined): {
    update(next: UiStyleSpec | undefined): void;
    destroy(): void;
};

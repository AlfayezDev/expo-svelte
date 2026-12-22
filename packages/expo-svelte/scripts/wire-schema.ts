/**
 * Single canonical schema for Direct Svelte Engine wire opcodes, view kinds,
 * property IDs, state-machine values, handle bit layout, and static capacities.
 *
 * Verified across 5 target files in 4 languages by `scripts/gen-wire.ts --check`:
 *   1. `src/direct/wire-constants.ts` (TypeScript)
 *   2. `native/svelte-core/core/WireConstants.h` (C++20)
 *   3. `native/svelte-core/core/DirectEngineCore.h` (C++20 StylePropId + ValueUnit)
 *   4. `native/svelte-core/android/src/main/java/expo/modules/svelteengine/core/DirectHandle.kt` (Kotlin)
 *   5. `native/svelte-core/ios/direct/DirectWireConstants.swift` (Swift)
 */

export interface WireEntry {
  readonly name: string;
  readonly value: number;
  readonly cppName?: string;
  readonly ktName?: string;
  readonly swiftName?: string;
}

export const WIRE_KINDS: readonly WireEntry[] = [
  { name: "Skip", value: 0, cppName: "kSkip", ktName: "KIND_SKIP", swiftName: "skip" },
  { name: "View", value: 1, cppName: "kView", ktName: "KIND_VIEW", swiftName: "view" },
  { name: "Text", value: 2, cppName: "kText", ktName: "KIND_TEXT", swiftName: "text" },
  // 3 intentionally unassigned (rejected by NodeArena)
  { name: "Scroll", value: 4, cppName: "kScroll", ktName: "KIND_SCROLL", swiftName: "scroll" },
  { name: "Input", value: 5, cppName: "kInput", ktName: "KIND_INPUT", swiftName: "input" },
  { name: "Switch", value: 6, cppName: "kSwitch", ktName: "KIND_SWITCH", swiftName: "switchControl" },
  { name: "Progress", value: 7, cppName: "kProgress", ktName: "KIND_PROGRESS", swiftName: "progress" },
  { name: "Image", value: 8, cppName: "kImage", ktName: "KIND_IMAGE", swiftName: "image" },
  { name: "Modal", value: 9, cppName: "kModal", ktName: "KIND_MODAL", swiftName: "modal" },
  { name: "Stack", value: 10, cppName: "kStack", ktName: "KIND_STACK", swiftName: "stack" },
  { name: "Screen", value: 11, cppName: "kScreen", ktName: "KIND_SCREEN", swiftName: "screen" },
  { name: "Header", value: 12, cppName: "kHeader", ktName: "KIND_HEADER", swiftName: "header" },
  { name: "HeaderSlot", value: 13, cppName: "kHeaderSlot", ktName: "KIND_HEADER_SLOT", swiftName: "headerSlot" },
  { name: "Tabs", value: 14, cppName: "kTabs", ktName: "KIND_TABS", swiftName: "tabs" },
  { name: "Tab", value: 15, cppName: "kTab", ktName: "KIND_TAB", swiftName: "tab" },
  { name: "TabIcon", value: 16, cppName: "kTabIcon", ktName: "KIND_TAB_ICON", swiftName: "tabIcon" },
  { name: "Toolbar", value: 17, cppName: "kToolbar", ktName: "KIND_TOOLBAR", swiftName: "toolbar" },
  { name: "ToolbarItem", value: 18, cppName: "kToolbarItem", ktName: "KIND_TOOLBAR_ITEM", swiftName: "toolbarItem" },
  { name: "Foreign", value: 19, cppName: "kForeign", ktName: "KIND_FOREIGN", swiftName: "foreign" },
  { name: "List", value: 20, cppName: "kList", ktName: "KIND_LIST", swiftName: "list" },
  { name: "SwipeRow", value: 21, cppName: "kSwipeRow", ktName: "KIND_SWIPE_ROW", swiftName: "swipeRow" },
  { name: "Blur", value: 22, cppName: "kBlur", ktName: "KIND_BLUR", swiftName: "blur" },
];

export const WIRE_MOUNT_OPS: readonly WireEntry[] = [
  { name: "Create", value: 1, cppName: "kOpCreate", ktName: "OP_CREATE", swiftName: "create" },
  { name: "Delete", value: 2, cppName: "kOpDelete", ktName: "OP_DELETE", swiftName: "delete" },
  { name: "Insert", value: 3, cppName: "kOpInsert", ktName: "OP_INSERT", swiftName: "insert" },
  { name: "Remove", value: 4, cppName: "kOpRemove", ktName: "OP_REMOVE", swiftName: "remove" },
  { name: "UpdateProps", value: 5, cppName: "kOpUpdateProps", ktName: "OP_UPDATE_PROPS", swiftName: "updateProps" },
  { name: "UpdateLayout", value: 6, cppName: "kOpUpdateLayout", ktName: "OP_UPDATE_LAYOUT", swiftName: "updateLayout" },
  { name: "UpdateState", value: 7, cppName: "kOpUpdateState", ktName: "OP_UPDATE_STATE", swiftName: "updateState" },
  { name: "End", value: 9, cppName: "kOpEnd", ktName: "OP_END", swiftName: "end" },
];

export const WIRE_CMD_OPS: readonly WireEntry[] = [
  { name: "CreateSurface", value: 1, cppName: "kCmdCreateSurface" },
  { name: "DestroySurface", value: 2, cppName: "kCmdDestroySurface" },
  { name: "SetSurfaceConfig", value: 3, cppName: "kCmdSetSurfaceConfig" },
  { name: "CreateNode", value: 4, cppName: "kCmdCreateNode" },
  { name: "DeleteNode", value: 5, cppName: "kCmdDeleteNode" },
  { name: "SetChildren", value: 6, cppName: "kCmdSetChildren" },
  { name: "ApplyAtom", value: 7, cppName: "kCmdApplyAtom" },
  { name: "SetProp", value: 8, cppName: "kCmdSetProp" },
  { name: "UnsetProp", value: 9, cppName: "kCmdUnsetProp" },
  { name: "SetTextFragments", value: 10, cppName: "kCmdSetTextFragments" },
  { name: "SetNavRecord", value: 11, cppName: "kCmdSetNavRecord" },
  { name: "SetModalSize", value: 12, cppName: "kCmdSetModalSize" },
  { name: "ReclaimSlots", value: 13, cppName: "kCmdReclaimSlots" },
  { name: "Commit", value: 14, cppName: "kCmdCommit" },
];

export const WIRE_STYLE_PROPS: readonly WireEntry[] = [
  // Paint / common
  { name: "BackgroundColor", value: 1, cppName: "kPropBackgroundColor" },
  { name: "Opacity", value: 2, cppName: "kPropOpacity" },
  { name: "BorderRadiusEdge", value: 3, cppName: "kPropBorderRadiusEdge" },
  { name: "BorderRadiusPercent", value: 4, cppName: "kPropBorderRadiusPercent" },
  { name: "BorderColorEdge", value: 5, cppName: "kPropBorderColorEdge" },
  { name: "Transform", value: 6, cppName: "kPropTransform" },
  { name: "PointerEvents", value: 8, cppName: "kPropPointerEvents" },
  { name: "Elevation", value: 9, cppName: "kPropElevation" },
  { name: "TestId", value: 10, cppName: "kPropTestId" },
  { name: "AccessibilityLabel", value: 11, cppName: "kPropAccessibilityLabel" },
  { name: "Accessible", value: 12, cppName: "kPropAccessible" },
  { name: "AccessibilityRole", value: 13, cppName: "kPropAccessibilityRole" },
  { name: "HitSlop", value: 14, cppName: "kPropHitSlop" },
  { name: "ViewFlags", value: 15, cppName: "kPropViewFlags" },
  { name: "A11yState", value: 16, cppName: "kPropA11yState" },
  { name: "A11yValue", value: 17, cppName: "kPropA11yValue" },
  { name: "A11yHint", value: 18, cppName: "kPropA11yHint" },
  { name: "A11yActions", value: 19, cppName: "kPropA11yActions" },
  { name: "A11yMode", value: 25, cppName: "kPropA11yMode" },
  { name: "A11yRole", value: 26, cppName: "kPropA11yRole" },
  { name: "BoxShadow", value: 140, cppName: "kPropBoxShadow" },
  { name: "BorderStyle", value: 141, cppName: "kPropBorderStyle" },
  { name: "TransformOrigin", value: 142, cppName: "kPropTransformOrigin" },
  { name: "Filter", value: 143, cppName: "kPropFilter" },
  { name: "LinearGradient", value: 144, cppName: "kPropLinearGradient" },
  // Scroll
  { name: "ScrollHorizontal", value: 30, cppName: "kPropScrollHorizontal" },
  { name: "ScrollIndicator", value: 31, cppName: "kPropScrollIndicator" },
  { name: "ScrollEnabled", value: 32, cppName: "kPropScrollEnabled" },
  { name: "ScrollThrottle", value: 33, cppName: "kPropScrollThrottle" },
  { name: "ScrollContentOffset", value: 34, cppName: "kPropScrollContentOffset" },
  { name: "ScrollSnap", value: 35, cppName: "kPropScrollSnap" },
  { name: "ScrollSnapOffsets", value: 36, cppName: "kPropScrollSnapOffsets" },
  { name: "ScrollDeceleration", value: 37, cppName: "kPropScrollDeceleration" },
  { name: "ScrollKeyboardDismiss", value: 38, cppName: "kPropScrollKeyboardDismiss" },
  { name: "ScrollOverScroll", value: 39, cppName: "kPropScrollOverScroll" },
  // View-kind specific
  { name: "InputTextStyle", value: 40, cppName: "kPropInputTextStyle" },
  { name: "InputTextProp", value: 41, cppName: "kPropInputTextProp" },
  { name: "InputPlaceholder", value: 42, cppName: "kPropInputPlaceholder" },
  { name: "InputBehavior", value: 43, cppName: "kPropInputBehavior" },
  { name: "InputKeyboard", value: 44, cppName: "kPropInputKeyboard" },
  { name: "InputReturnKey", value: 45, cppName: "kPropInputReturnKey" },
  { name: "InputColors", value: 46, cppName: "kPropInputColors" },
  { name: "InputFocusFlags", value: 47, cppName: "kPropInputFocusFlags" },
  { name: "InputSelection", value: 49, cppName: "kPropInputSelection" },
  { name: "InputAutofill", value: 50, cppName: "kPropInputAutofill" },
  { name: "InputEvents", value: 51, cppName: "kPropInputEvents" },
  { name: "InputAlignment", value: 52, cppName: "kPropInputAlignment" },
  { name: "SwitchValue", value: 60, cppName: "kPropSwitchValue" },
  { name: "SwitchEnabled", value: 61, cppName: "kPropSwitchEnabled" },
  { name: "SwitchThumb", value: 62, cppName: "kPropSwitchThumb" },
  { name: "SwitchTrackFalse", value: 63, cppName: "kPropSwitchTrackFalse" },
  { name: "SwitchTrackTrue", value: 64, cppName: "kPropSwitchTrackTrue" },
  { name: "SwitchTrackTint", value: 65, cppName: "kPropSwitchTrackTint" },
  { name: "SpinnerStyle", value: 70, cppName: "kPropSpinnerStyle" },
  { name: "SpinnerAnimating", value: 71, cppName: "kPropSpinnerAnimating" },
  { name: "SpinnerColor", value: 72, cppName: "kPropSpinnerColor" },
  { name: "SpinnerProgress", value: 73, cppName: "kPropSpinnerProgress" },
  { name: "ImageSource", value: 80, cppName: "kPropImageSource" },
  { name: "ImageResizeMode", value: 81, cppName: "kPropImageResizeMode" },
  { name: "ImageTint", value: 82, cppName: "kPropImageTint" },
  { name: "ImageHeaders", value: 83, cppName: "kPropImageHeaders" },
  { name: "ImageOptions", value: 84, cppName: "kPropImageOptions" },
  { name: "ListConfig", value: 87, cppName: "kPropListConfig" },
  { name: "ListItem", value: 88, cppName: "kPropListItem" },
  { name: "SwipeConfig", value: 89, cppName: "kPropSwipeConfig" },
  { name: "SwipeRole", value: 90, cppName: "kPropSwipeRole" },
  { name: "BlurConfig", value: 91, cppName: "kPropBlurConfig" },
  { name: "ModalProps", value: 100, cppName: "kPropModalProps" },
  // Yoga layout
  { name: "Width", value: 1000, cppName: "kStyleWidth" },
  { name: "Height", value: 1001, cppName: "kStyleHeight" },
  { name: "MinWidth", value: 1002, cppName: "kStyleMinWidth" },
  { name: "MinHeight", value: 1003, cppName: "kStyleMinHeight" },
  { name: "MaxWidth", value: 1004, cppName: "kStyleMaxWidth" },
  { name: "MaxHeight", value: 1005, cppName: "kStyleMaxHeight" },
  { name: "FlexBasis", value: 1006, cppName: "kStyleFlexBasis" },
  { name: "FlexDirection", value: 1010, cppName: "kStyleFlexDirection" },
  { name: "JustifyContent", value: 1011, cppName: "kStyleJustifyContent" },
  { name: "AlignItems", value: 1012, cppName: "kStyleAlignItems" },
  { name: "AlignSelf", value: 1013, cppName: "kStyleAlignSelf" },
  { name: "AlignContent", value: 1014, cppName: "kStyleAlignContent" },
  { name: "FlexWrap", value: 1015, cppName: "kStyleFlexWrap" },
  { name: "PositionType", value: 1016, cppName: "kStylePositionType" },
  { name: "Display", value: 1017, cppName: "kStyleDisplay" },
  { name: "Overflow", value: 1018, cppName: "kStyleOverflow" },
  { name: "Direction", value: 1019, cppName: "kStyleDirection" },
  { name: "Flex", value: 1020, cppName: "kStyleFlex" },
  { name: "FlexGrow", value: 1021, cppName: "kStyleFlexGrow" },
  { name: "FlexShrink", value: 1022, cppName: "kStyleFlexShrink" },
  { name: "AspectRatio", value: 1023, cppName: "kStyleAspectRatio" },
  { name: "Margin", value: 1030, cppName: "kStyleMargin" },
  { name: "Padding", value: 1031, cppName: "kStylePadding" },
  { name: "Position", value: 1032, cppName: "kStylePosition" },
  { name: "BorderWidth", value: 1033, cppName: "kStyleBorderWidth" },
  { name: "Gap", value: 1034, cppName: "kStyleGap" },
];

export const WIRE_VALUE_UNITS: readonly WireEntry[] = [
  { name: "Undefined", value: 0, cppName: "kUnitUndefined" },
  { name: "Point", value: 1, cppName: "kUnitPoint" },
  { name: "Percent", value: 2, cppName: "kUnitPercent" },
  { name: "Auto", value: 3, cppName: "kUnitAuto" },
];

export const WIRE_SLOT_STATES: readonly WireEntry[] = [
  { name: "Free", value: 0, cppName: "Free", ktName: "STATE_FREE" },
  { name: "Allocated", value: 1, cppName: "Allocated", ktName: "STATE_ALLOCATED" },
  { name: "Live", value: 2, cppName: "Live", ktName: "STATE_LIVE" },
  { name: "Exiting", value: 3, cppName: "Exiting", ktName: "STATE_EXITING" },
  { name: "PendingReclaim", value: 4, cppName: "PendingReclaim" },
];

export const WIRE_CORE_STATUS: readonly WireEntry[] = [
  { name: "Ok", value: 0, cppName: "Ok" },
  { name: "SurfaceNotFound", value: 1, cppName: "SurfaceNotFound" },
  { name: "SurfaceLimitReached", value: 2, cppName: "SurfaceCapacityExceeded" },
  { name: "StaleGeneration", value: 3, cppName: "StaleGeneration" },
  { name: "InvalidStateTransition", value: 4, cppName: "InvalidStateTransition" },
  { name: "ArenaFull", value: 5, cppName: "ArenaFull" },
  { name: "DepthLimitExceeded", value: 6, cppName: "DepthLimitExceeded" },
  { name: "CapacityExceeded", value: 7, cppName: "CapacityExceeded" },
  { name: "TruncatedCommand", value: 8, cppName: "TruncatedCommand" },
  { name: "InvalidOpcode", value: 9, cppName: "InvalidOpcode" },
  { name: "InvalidKind", value: 10, cppName: "InvalidKind" },
  { name: "LayoutException", value: 11, cppName: "LayoutException" },
];

export const WIRE_MOTION_PROPS: readonly WireEntry[] = [
  { name: "opacity", value: 1, cppName: "kPropOpacity", ktName: "PROP_OPACITY", swiftName: "opacity" },
  { name: "translateX", value: 2, cppName: "kPropTx", ktName: "PROP_TX", swiftName: "tx" },
  { name: "translateY", value: 3, cppName: "kPropTy", ktName: "PROP_TY", swiftName: "ty" },
  { name: "scaleX", value: 4, cppName: "kPropSx", ktName: "PROP_SX", swiftName: "sx" },
  { name: "scaleY", value: 5, cppName: "kPropSy", ktName: "PROP_SY", swiftName: "sy" },
  { name: "scale", value: 6, cppName: "kPropScale", ktName: "PROP_SCALE", swiftName: "uniform" },
  { name: "rotate", value: 7, cppName: "kPropRot", ktName: "PROP_ROT", swiftName: "rotDeg" },
  { name: "backgroundColor", value: 8, cppName: "kPropBgColor", ktName: "PROP_BG_COLOR", swiftName: "bgColor" },
  { name: "borderColor", value: 9, cppName: "kPropBorderColor", ktName: "PROP_BORDER_COLOR", swiftName: "borderColor" },
  { name: "borderRadius", value: 10, cppName: "kPropBorderRadius", ktName: "PROP_BORDER_RADIUS", swiftName: "borderRadius" },
  { name: "zIndex", value: 11, cppName: "kPropZIndex", ktName: "PROP_Z_INDEX", swiftName: "zIndex" },
  { name: "width", value: 12, cppName: "kPropWidth", ktName: "PROP_WIDTH", swiftName: "width" },
  { name: "height", value: 13, cppName: "kPropHeight", ktName: "PROP_HEIGHT", swiftName: "height" },
  { name: "top", value: 14, cppName: "kPropTop", ktName: "PROP_TOP", swiftName: "top" },
  { name: "originX", value: 15, cppName: "kPropOriginX", ktName: "PROP_ORIGIN_X", swiftName: "originX" },
  { name: "originY", value: 16, cppName: "kPropOriginY", ktName: "PROP_ORIGIN_Y", swiftName: "originY" },
  { name: "left", value: 17, cppName: "kPropLeft", ktName: "PROP_LEFT", swiftName: "left" },
  { name: "pointerEvents", value: 18, cppName: "kPropPointerEvents", ktName: "PROP_POINTER_EVENTS", swiftName: "pointerEvents" },
  { name: "textColor", value: 19, cppName: "kPropTextColor", ktName: "PROP_TEXT_COLOR", swiftName: "textColor" },
];

export const WIRE_HANDLE_CONSTANTS = {
  DIRECT_TAG_PREFIX: 0x40000000,
  DIRECT_TAG_PREFIX_MASK: 0xe0000000,
  SLOT_SHIFT: 1,
  SLOT_MASK: 0xffff,
  GEN_LOW_SHIFT: 17,
  GEN_LOW_MASK: 0xfff,
  GEN_LOW_MODULUS: 4095,
  DIRECT_TAG_MIN: 0x40020000,
  DIRECT_TAG_MAX: 0x5ffffffe,
  INITIAL_SLOT_CAPACITY: 256,
  MAX_SLOTS: 65536,
  MAX_COMMAND_INTS_PER_BATCH: 1 << 20,
  MAX_STRINGS_PER_BATCH: 65536,
  MAX_ATOMS_IN_POOL: 65536,
  MAX_TEXT_FRAGMENTS_PER_NODE: 4096,
} as const;

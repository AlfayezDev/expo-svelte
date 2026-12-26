/**
 * Canonical schema for Direct Svelte Engine wire opcodes, view kinds,
 * property IDs, state-machine values, handle bit layout, and static capacities.
 * Verified across TS, C++20, Kotlin, and Swift by `scripts/gen-wire.ts --check`.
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
  { name: "DirectPlugin", value: 23, cppName: "kDirectPlugin", ktName: "KIND_DIRECT_PLUGIN", swiftName: "directPlugin" },
  { name: "Canvas", value: 24, cppName: "kCanvas", ktName: "KIND_CANVAS", swiftName: "canvas" },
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
  { name: "SetVisibility", value: 10, cppName: "kOpSetVisibility", ktName: "OP_SET_VISIBILITY", swiftName: "setVisibility" },
];

export const WIRE_VISIBILITY_STATES: readonly WireEntry[] = [
  { name: "Visible", value: 0, cppName: "kVisVisible", ktName: "VIS_VISIBLE", swiftName: "visible" },
  { name: "Offscreen", value: 1, cppName: "kVisOffscreen", ktName: "VIS_OFFSCREEN", swiftName: "offscreen" },
  { name: "Occluded", value: 2, cppName: "kVisOccluded", ktName: "VIS_OCCLUDED", swiftName: "occluded" },
  { name: "Background", value: 3, cppName: "kVisBackground", ktName: "VIS_BACKGROUND", swiftName: "background" },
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
  { name: "SetVisibility", value: 15, cppName: "kCmdSetVisibility" },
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
  { name: "PluginProps", value: 92, cppName: "kPropPluginProps" },
  { name: "CanvasCommands", value: 93, cppName: "kPropCanvasCommands" },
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
  { name: "canvasScrubX", value: 20, cppName: "kPropCanvasScrubX", ktName: "PROP_CANVAS_SCRUB_X", swiftName: "canvasScrubX" },
  { name: "canvasProgress", value: 21, cppName: "kPropCanvasProgress", ktName: "PROP_CANVAS_PROGRESS", swiftName: "canvasProgress" },
];

export const WIRE_MOTION_CMDS: readonly WireEntry[] = [
  { name: "MOTION_CMD_CREATE_VALUE", value: 1, cppName: "kCmdCreateValue" },
  { name: "MOTION_CMD_SET_VALUE", value: 2, cppName: "kCmdSetValue" },
  { name: "MOTION_CMD_TIMING", value: 3, cppName: "kCmdTiming" },
  { name: "MOTION_CMD_SPRING", value: 4, cppName: "kCmdSpring" },
  { name: "MOTION_CMD_CANCEL", value: 5, cppName: "kCmdCancel" },
  { name: "MOTION_CMD_RELEASE_NODE", value: 6, cppName: "kCmdReleaseNode" },
  { name: "MOTION_CMD_DERIVE", value: 7, cppName: "kCmdDerive" },
  { name: "MOTION_CMD_BIND_PROP", value: 8, cppName: "kCmdBindProp" },
  { name: "MOTION_CMD_UNBIND_PROP", value: 9, cppName: "kCmdUnbindProp" },
  { name: "MOTION_CMD_UNBIND_TAG", value: 10, cppName: "kCmdUnbindTag" },
  { name: "MOTION_CMD_BIND_SCROLL", value: 11, cppName: "kCmdBindScroll" },
  { name: "MOTION_CMD_BIND_KEYBOARD", value: 12, cppName: "kCmdBindKeyboard" },
  { name: "MOTION_CMD_SEQUENCE_STEP", value: 13, cppName: "kCmdSequenceStep" },
  { name: "MOTION_CMD_DECAY", value: 14, cppName: "kCmdDecay" },
  { name: "MOTION_CMD_SET_NODE_OWNER", value: 15, cppName: "kCmdSetNodeOwner" },
  { name: "MOTION_CMD_KEYFRAME_TRACK", value: 16, cppName: "kCmdKeyframeTrack" },
  { name: "MOTION_CMD_CANCEL_TRACK", value: 17, cppName: "kCmdCancelTrack" },
  { name: "MOTION_CMD_ARM_FLIP", value: 18, cppName: "kCmdArmFlip" },
  { name: "MOTION_CMD_UNBIND_KEYBOARD", value: 19, cppName: "kCmdUnbindKeyboard" },
  { name: "MOTION_CMD_UNBIND_PROP_RESTORE", value: 20, cppName: "kCmdUnbindPropRestore" },
  { name: "MOTION_CMD_BIND_TEXT_FORMAT", value: 21, cppName: "kCmdBindTextFormat" },
  { name: "MOTION_CMD_UNBIND_TEXT_FORMAT", value: 22, cppName: "kCmdUnbindTextFormat" },
  { name: "MOTION_CMD_SET_TAG_VISIBILITY", value: 23, cppName: "kCmdSetTagVisibility" },
];

export const WIRE_MOTION_OPS: readonly WireEntry[] = [
  { name: "MOTION_OP_INTERP", value: 1, cppName: "kOpInterp" },
  { name: "MOTION_OP_ADD", value: 2, cppName: "kOpAdd" },
  { name: "MOTION_OP_SUB", value: 3, cppName: "kOpSub" },
  { name: "MOTION_OP_MUL", value: 4, cppName: "kOpMul" },
  { name: "MOTION_OP_DIV", value: 5, cppName: "kOpDiv" },
  { name: "MOTION_OP_MIN", value: 6, cppName: "kOpMin" },
  { name: "MOTION_OP_MAX", value: 7, cppName: "kOpMax" },
  { name: "MOTION_OP_CLAMP", value: 8, cppName: "kOpClamp" },
  { name: "MOTION_OP_AFFINE", value: 9, cppName: "kOpAffine" },
  { name: "MOTION_OP_STEP", value: 10, cppName: "kOpStep" },
  { name: "MOTION_OP_ABS", value: 11, cppName: "kOpAbs" },
  { name: "MOTION_OP_SCROLL_STICKY", value: 12, cppName: "kOpScrollSticky" },
  { name: "MOTION_OP_SCROLL_HIDE", value: 13, cppName: "kOpScrollHide" },
  { name: "MOTION_OP_SCROLL_THRESHOLD", value: 14, cppName: "kOpScrollThreshold" },
];

export const WIRE_MOTION_EASE: readonly WireEntry[] = [
  { name: "MOTION_EASE_LINEAR", value: 0, cppName: "kEaseLinear" },
  { name: "MOTION_EASE_CUBIC_OUT", value: 1, cppName: "kEaseCubicOut" },
  { name: "MOTION_EASE_CUBIC_IN_OUT", value: 2, cppName: "kEaseCubicInOut" },
  { name: "MOTION_EASE_QUAD_OUT", value: 3, cppName: "kEaseQuadOut" },
  { name: "MOTION_EASE_BEZIER", value: 4, cppName: "kEaseBezier" },
];

export const WIRE_MOTION_EXTRAP: readonly WireEntry[] = [
  { name: "MOTION_EXTRAP_CLAMP", value: 0, cppName: "kExtrapClamp" },
  { name: "MOTION_EXTRAP_EXTEND", value: 1, cppName: "kExtrapExtend" },
  { name: "MOTION_EXTRAP_IDENTITY", value: 2, cppName: "kExtrapIdentity" },
  { name: "MOTION_EXTRAP_DUAL_FLAG", value: 0x100, cppName: "kExtrapDualFlag" },
];

export const WIRE_MOTION_TRACK_MASK: readonly WireEntry[] = [
  { name: "MOTION_TRACK_OPACITY", value: 1 << 0, cppName: "kTrackOpacity" },
  { name: "MOTION_TRACK_TRANSFORM", value: 1 << 1, cppName: "kTrackTransform" },
  { name: "MOTION_TRACK_BG", value: 1 << 2, cppName: "kTrackBg" },
  { name: "MOTION_TRACK_RADIUS", value: 1 << 3, cppName: "kTrackRadius" },
  { name: "MOTION_TRACK_BORDER_COLOR", value: 1 << 4, cppName: "kTrackBorderColor" },
];

export const WIRE_MOTION_FILL: readonly WireEntry[] = [
  { name: "MOTION_FILL_NONE", value: 0, cppName: "kFillNone" },
  { name: "MOTION_FILL_FORWARDS", value: 1, cppName: "kFillForwards" },
  { name: "MOTION_FILL_BACKWARDS", value: 2, cppName: "kFillBackwards" },
  { name: "MOTION_FILL_BOTH", value: 3, cppName: "kFillBoth" },
];

export const WIRE_GESTURE_CMDS: readonly WireEntry[] = [
  { name: "GCMD_UPSERT_PAN", value: 1, cppName: "kCmdUpsertPan" },
  { name: "GCMD_UPSERT_TAP", value: 2, cppName: "kCmdUpsertTap" },
  { name: "GCMD_UPSERT_LONG_PRESS", value: 3, cppName: "kCmdUpsertLongPress" },
  { name: "GCMD_UPSERT_PINCH", value: 4, cppName: "kCmdUpsertPinch" },
  { name: "GCMD_SET_ENABLED", value: 5, cppName: "kCmdSetEnabled" },
  { name: "GCMD_DETACH", value: 6, cppName: "kCmdDetach" },
  { name: "GCMD_UPSERT_ROTATION", value: 7, cppName: "kCmdUpsertRotation" },
];

export const WIRE_GESTURE_TYPES: readonly WireEntry[] = [
  { name: "Pan", value: 1, cppName: "kTypePan", ktName: "TYPE_PAN" },
  { name: "Tap", value: 2, cppName: "kTypeTap", ktName: "TYPE_TAP" },
  { name: "LongPress", value: 3, cppName: "kTypeLongPress", ktName: "TYPE_LONG_PRESS" },
  { name: "Pinch", value: 4, cppName: "kTypePinch", ktName: "TYPE_PINCH" },
  { name: "Rotation", value: 5, cppName: "kTypeRotation", ktName: "TYPE_ROTATION" },
];

export const WIRE_GESTURE_PHASES: readonly WireEntry[] = [
  { name: "GESTURE_PHASE_ACTIVE", value: 1, cppName: "kPhaseActive", ktName: "PHASE_ACTIVE" },
  { name: "GESTURE_PHASE_UPDATE", value: 2, cppName: "kPhaseUpdate", ktName: "PHASE_UPDATE" },
  { name: "GESTURE_PHASE_END", value: 3, cppName: "kPhaseEnd", ktName: "PHASE_END" },
  { name: "GESTURE_PHASE_CANCEL", value: 4, cppName: "kPhaseCancel", ktName: "PHASE_CANCEL" },
  { name: "GESTURE_PHASE_BEGIN", value: 5, cppName: "kPhaseBegin", ktName: "PHASE_BEGIN" },
];

export const WIRE_GESTURE_FLAGS: readonly WireEntry[] = [
  { name: "FLAG_ENABLED", value: 1 << 0, cppName: "kFlagEnabled", ktName: "FLAG_ENABLED" },
  { name: "FLAG_ONLY_WHEN_SCROLL_TOP", value: 1 << 1, cppName: "kFlagOnlyWhenScrollTop", ktName: "FLAG_ONLY_WHEN_SCROLL_TOP" },
  { name: "FLAG_EMIT_UPDATES", value: 1 << 2, cppName: "kFlagEmitUpdates", ktName: "FLAG_EMIT_UPDATES" },
  { name: "FLAG_EDGE_LEFT", value: 1 << 3, cppName: "kFlagEdgeLeft", ktName: "FLAG_EDGE_LEFT" },
  { name: "FLAG_EDGE_RIGHT", value: 1 << 4, cppName: "kFlagEdgeRight", ktName: "FLAG_EDGE_RIGHT" },
  { name: "FLAG_SIMULTANEOUS_WITH_NATIVE", value: 1 << 5, cppName: "kFlagSimultaneousWithNative", ktName: "FLAG_SIMULTANEOUS_WITH_NATIVE" },
];

export const WIRE_GESTURE_DRIVE_MODES: readonly WireEntry[] = [
  { name: "DRIVE_ABSOLUTE", value: 0, cppName: "kDriveAbsolute" },
  { name: "DRIVE_ADD_START", value: 1, cppName: "kDriveAddStart" },
  { name: "DRIVE_RUBBER", value: 2, cppName: "kDriveRubber" },
];

export const WIRE_LIST_ROLES: readonly WireEntry[] = [
  { name: "Row", value: 0, cppName: "kRoleRow", ktName: "ROLE_ROW" },
  { name: "Header", value: 1, cppName: "kRoleHeader", ktName: "ROLE_HEADER" },
  { name: "Footer", value: 2, cppName: "kRoleFooter", ktName: "ROLE_FOOTER" },
  { name: "Empty", value: 3, cppName: "kRoleEmpty", ktName: "ROLE_EMPTY" },
];

export const WIRE_LIST_FLAGS: readonly WireEntry[] = [
  { name: "Horizontal", value: 1 << 0, cppName: "kFlagHorizontal", ktName: "FLAG_HORIZONTAL" },
  { name: "AlignToEnd", value: 1 << 1, cppName: "kFlagAlignToEnd", ktName: "FLAG_ALIGN_TO_END" },
  { name: "MaintainVisible", value: 1 << 2, cppName: "kFlagMaintainVisible", ktName: "FLAG_MAINTAIN_VISIBLE" },
  { name: "ShowsIndicator", value: 1 << 3, cppName: "kFlagShowsIndicator", ktName: "FLAG_SHOWS_INDICATOR" },
  { name: "ScrollEnabled", value: 1 << 4, cppName: "kFlagScrollEnabled", ktName: "FLAG_SCROLL_ENABLED" },
  { name: "KeyboardDismiss", value: 1 << 5, cppName: "kFlagKeyboardDismiss", ktName: "FLAG_KEYBOARD_DISMISS" },
  { name: "OverscrollNever", value: 1 << 6, cppName: "kFlagOverscrollNever", ktName: "FLAG_OVERSCROLL_NEVER" },
];

export const WIRE_LIST_EDGE_CLAMP: readonly WireEntry[] = [
  { name: "None", value: 0, cppName: "kEdgeClampNone", ktName: "EDGE_CLAMP_NONE" },
  { name: "TopMounted", value: 1, cppName: "kEdgeClampTopMounted", ktName: "EDGE_CLAMP_TOP_MOUNTED" },
  { name: "BottomMounted", value: 2, cppName: "kEdgeClampBottomMounted", ktName: "EDGE_CLAMP_BOTTOM_MOUNTED" },
];

export const WIRE_SWIPE_MODES: readonly WireEntry[] = [
  { name: "Tray", value: 0, cppName: "kModeTray", ktName: "MODE_TRAY" },
  { name: "Pull", value: 1, cppName: "kModePull", ktName: "MODE_PULL" },
];

export const WIRE_SWIPE_ROLES: readonly WireEntry[] = [
  { name: "Content", value: 0, cppName: "kRoleContent", ktName: "ROLE_CONTENT" },
  { name: "LeftTray", value: 1, cppName: "kRoleLeftTray", ktName: "ROLE_LEFT_TRAY" },
  { name: "RightTray", value: 2, cppName: "kRoleRightTray", ktName: "ROLE_RIGHT_TRAY" },
  { name: "PullBadge", value: 3, cppName: "kRolePullBadge", ktName: "ROLE_PULL_BADGE" },
];

export const WIRE_SWIPE_INTERCEPT: readonly WireEntry[] = [
  { name: "Wait", value: 0, cppName: "kInterceptWait", ktName: "INTERCEPT_WAIT" },
  { name: "Claim", value: 1, cppName: "kInterceptClaim", ktName: "INTERCEPT_CLAIM" },
  { name: "Reject", value: 2, cppName: "kInterceptReject", ktName: "INTERCEPT_REJECT" },
];

export const WIRE_SWIPE_EVENTS: readonly WireEntry[] = [
  { name: "DragStart", value: 0, cppName: "kEventDragStart", ktName: "EVENT_DRAG_START" },
  { name: "OpenLeft", value: 1, cppName: "kEventOpenLeft", ktName: "EVENT_OPEN_LEFT" },
  { name: "OpenRight", value: 2, cppName: "kEventOpenRight", ktName: "EVENT_OPEN_RIGHT" },
  { name: "Closed", value: 3, cppName: "kEventClosed", ktName: "EVENT_CLOSED" },
  { name: "ArmLeft", value: 4, cppName: "kEventArmLeft", ktName: "EVENT_ARM_LEFT" },
  { name: "ArmRight", value: 5, cppName: "kEventArmRight", ktName: "EVENT_ARM_RIGHT" },
  { name: "Disarm", value: 6, cppName: "kEventDisarm", ktName: "EVENT_DISARM" },
  { name: "ActionLeft", value: 7, cppName: "kEventActionLeft", ktName: "EVENT_ACTION_LEFT" },
  { name: "ActionRight", value: 8, cppName: "kEventActionRight", ktName: "EVENT_ACTION_RIGHT" },
  { name: "DragEnd", value: 9, cppName: "kEventDragEnd", ktName: "EVENT_DRAG_END" },
];

export const WIRE_EVENT_KINDS: readonly WireEntry[] = [
  { name: "Scroll", value: 0, cppName: "Scroll" },
  { name: "ScrollBeginDrag", value: 1, cppName: "ScrollBeginDrag" },
  { name: "ScrollEndDrag", value: 2, cppName: "ScrollEndDrag" },
  { name: "MomentumScrollBegin", value: 3, cppName: "MomentumScrollBegin" },
  { name: "MomentumScrollEnd", value: 4, cppName: "MomentumScrollEnd" },
  { name: "TouchStart", value: 5, cppName: "TouchStart" },
  { name: "TouchMove", value: 6, cppName: "TouchMove" },
  { name: "TouchEnd", value: 7, cppName: "TouchEnd" },
  { name: "TouchCancel", value: 8, cppName: "TouchCancel" },
  { name: "Click", value: 9, cppName: "Click" },
  { name: "InputChange", value: 10, cppName: "InputChange" },
  { name: "InputFocus", value: 11, cppName: "InputFocus" },
  { name: "InputBlur", value: 12, cppName: "InputBlur" },
  { name: "InputEndEditing", value: 13, cppName: "InputEndEditing" },
  { name: "InputSubmitEditing", value: 14, cppName: "InputSubmitEditing" },
  { name: "InputKeyPress", value: 15, cppName: "InputKeyPress" },
  { name: "InputSelectionChange", value: 16, cppName: "InputSelectionChange" },
  { name: "InputContentSizeChange", value: 17, cppName: "InputContentSizeChange" },
  { name: "InputScroll", value: 18, cppName: "InputScroll" },
  { name: "SwitchChange", value: 19, cppName: "SwitchChange" },
  { name: "ImageLoadStart", value: 20, cppName: "ImageLoadStart" },
  { name: "ImageLoad", value: 21, cppName: "ImageLoad" },
  { name: "ImageError", value: 22, cppName: "ImageError" },
  { name: "ImageLoadEnd", value: 23, cppName: "ImageLoadEnd" },
  { name: "ModalRequestClose", value: 24, cppName: "ModalRequestClose" },
  { name: "ModalShow", value: 25, cppName: "ModalShow" },
  { name: "ModalDismiss", value: 26, cppName: "ModalDismiss" },
  { name: "ModalSize", value: 27, cppName: "ModalSize" },
  { name: "AccessibilityAction", value: 28, cppName: "AccessibilityAction" },
  { name: "NavDismissed", value: 29, cppName: "NavDismissed" },
  { name: "NavExited", value: 30, cppName: "NavExited" },
  { name: "NavAppear", value: 31, cppName: "NavAppear" },
  { name: "NavDisappear", value: 32, cppName: "NavDisappear" },
  { name: "NavCancel", value: 33, cppName: "NavCancel" },
  { name: "NavDetentChange", value: 34, cppName: "NavDetentChange" },
  { name: "NavMetrics", value: 35, cppName: "NavMetrics" },
  { name: "NavSelect", value: 36, cppName: "NavSelect" },
  { name: "NavPress", value: 37, cppName: "NavPress" },
  { name: "SurfaceConfig", value: 38, cppName: "SurfaceConfig" },
  { name: "SwipeEvent", value: 39, cppName: "SwipeEvent" },
  { name: "ListRange", value: 40, cppName: "ListRange" },
  { name: "MotionFinish", value: 41, cppName: "MotionFinish" },
  { name: "GestureEvent", value: 42, cppName: "GestureEvent" },
  { name: "GestureUpdate", value: 43, cppName: "GestureUpdate" },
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

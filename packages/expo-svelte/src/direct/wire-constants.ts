/**
 * Canonical Direct Svelte Engine wire, handle, state-machine, and capacity constants.
 * Mirrors `native/svelte-core/core/WireConstants.h` and `DirectEngineCore.h` bit-for-bit.
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

export const Kind = {
  Skip: 0,
  View: 1,
  Text: 2,
  Scroll: 4,
  Input: 5,
  Switch: 6,
  Progress: 7,
  Image: 8,
  Modal: 9,
  Stack: 10,
  Screen: 11,
  Header: 12,
  HeaderSlot: 13,
  Tabs: 14,
  Tab: 15,
  TabIcon: 16,
  Toolbar: 17,
  ToolbarItem: 18,
  Foreign: 19,
  List: 20,
  SwipeRow: 21,
  Blur: 22,
  DirectPlugin: 23,
  Canvas: 24,
} as const;
export type KindValue = (typeof Kind)[keyof typeof Kind];

export const CmdOp = {
  CreateSurface: 1,
  DestroySurface: 2,
  SetSurfaceConfig: 3,
  CreateNode: 4,
  DeleteNode: 5,
  SetChildren: 6,
  ApplyAtom: 7,
  SetProp: 8,
  UnsetProp: 9,
  SetTextFragments: 10,
  SetNavRecord: 11,
  SetModalSize: 12,
  ReclaimSlots: 13,
  Commit: 14,
  SetVisibility: 15,
} as const;

export const VisibilityState = {
  Visible: 0,
  Offscreen: 1,
  Occluded: 2,
  Background: 3,
} as const;
export type VisibilityStateValue = (typeof VisibilityState)[keyof typeof VisibilityState];

export const StylePropId = {
  // Paint / common
  BackgroundColor: 1,
  Opacity: 2,
  BorderRadiusEdge: 3,
  BorderRadiusPercent: 4,
  BorderColorEdge: 5,
  Transform: 6,
  PointerEvents: 8,
  Elevation: 9,
  TestId: 10,
  AccessibilityLabel: 11,
  Accessible: 12,
  AccessibilityRole: 13,
  HitSlop: 14,
  ViewFlags: 15,
  A11yState: 16,
  A11yValue: 17,
  A11yHint: 18,
  A11yActions: 19,
  A11yMode: 25,
  A11yRole: 26,
  BoxShadow: 140,
  BorderStyle: 141,
  TransformOrigin: 142,
  Filter: 143,
  LinearGradient: 144,

  // Scroll
  ScrollHorizontal: 30,
  ScrollIndicator: 31,
  ScrollEnabled: 32,
  ScrollThrottle: 33,
  ScrollContentOffset: 34,
  ScrollSnap: 35,
  ScrollSnapOffsets: 36,
  ScrollDeceleration: 37,
  ScrollKeyboardDismiss: 38,
  ScrollOverScroll: 39,

  // View-kind specific
  InputTextStyle: 40,
  InputTextProp: 41,
  InputPlaceholder: 42,
  InputBehavior: 43,
  InputKeyboard: 44,
  InputReturnKey: 45,
  InputColors: 46,
  InputFocusFlags: 47,
  InputSelection: 49,
  InputAutofill: 50,
  InputEvents: 51,
  InputAlignment: 52,
  SwitchValue: 60,
  SwitchEnabled: 61,
  SwitchThumb: 62,
  SwitchTrackFalse: 63,
  SwitchTrackTrue: 64,
  SwitchTrackTint: 65,
  SpinnerStyle: 70,
  SpinnerAnimating: 71,
  SpinnerColor: 72,
  SpinnerProgress: 73,
  ImageSource: 80,
  ImageResizeMode: 81,
  ImageTint: 82,
  ImageHeaders: 83,
  ImageOptions: 84,
  ListConfig: 87,
  ListItem: 88,
  SwipeConfig: 89,
  SwipeRole: 90,
  BlurConfig: 91,
  PluginProps: 92,
  CanvasCommands: 93,
  ModalProps: 100,

  // Yoga layout
  Width: 1000,
  Height: 1001,
  MinWidth: 1002,
  MinHeight: 1003,
  MaxWidth: 1004,
  MaxHeight: 1005,
  FlexBasis: 1006,
  FlexDirection: 1010,
  JustifyContent: 1011,
  AlignItems: 1012,
  AlignSelf: 1013,
  AlignContent: 1014,
  FlexWrap: 1015,
  PositionType: 1016,
  Display: 1017,
  Overflow: 1018,
  Direction: 1019,
  Flex: 1020,
  FlexGrow: 1021,
  FlexShrink: 1022,
  AspectRatio: 1023,
  Margin: 1030,
  Padding: 1031,
  Position: 1032,
  BorderWidth: 1033,
  Gap: 1034,
} as const;
export type StylePropIdValue = (typeof StylePropId)[keyof typeof StylePropId];

export const ValueUnit = {
  Undefined: 0,
  Point: 1,
  Percent: 2,
  Auto: 3,
} as const;

export const AtomMetaFlag = {
  None: 0,
  HasTextKeys: 1 << 0,
  HasColor: 1 << 1,
  IsFlex: 1 << 2,
  IsInline: 1 << 3,
  IsHidden: 1 << 4,
  HasGridCols: 1 << 5,
  HasGridSpan: 1 << 6,
  HasClamp: 1 << 7,
  HasLogicalRadius: 1 << 8,
} as const;

export const SlotState = {
  Free: 0,
  Allocated: 1,
  Live: 2,
  Exiting: 3,
  PendingReclaim: 4,
} as const;

export const CoreStatus = {
  Ok: 0,
  SurfaceNotFound: 1,
  SurfaceLimitReached: 2,
  StaleGeneration: 3,
  InvalidStateTransition: 4,
  ArenaFull: 5,
  DepthLimitExceeded: 6,
  CapacityExceeded: 7,
  TruncatedCommand: 8,
  InvalidOpcode: 9,
  InvalidKind: 10,
  LayoutException: 11,
} as const;
export type CoreStatusValue = (typeof CoreStatus)[keyof typeof CoreStatus];

// Bit-packed 32-bit handle layout matching `WireConstants.h` (`[0x40020000..0x5FFFFFFE]`).
const DIRECT_TAG_PREFIX = 0x40000000;
const DIRECT_TAG_PREFIX_MASK = 0xe0000000;
const SLOT_SHIFT = 1;
const SLOT_MASK = 0xffff;
const GEN_LOW_SHIFT = 17;
const GEN_LOW_MASK = 0xfff;
const GEN_LOW_MODULUS = 4095;

export const INITIAL_SLOT_CAPACITY = 256;
export const MAX_SLOTS = 65536;
export const MAX_COMMAND_INTS_PER_BATCH = 1 << 20;
export const MAX_STRINGS_PER_BATCH = 65536;
export const MAX_ATOMS_IN_POOL = 65536;
export const MAX_TEXT_FRAGMENTS_PER_NODE = 4096;

function genLowOf(fullGen: number): number {
  return fullGen === 0 ? 0 : (((fullGen - 1) % GEN_LOW_MODULUS) + 1);
}

export function packDirectTag(slot: number, fullGen: number): number {
  const gLow = genLowOf(fullGen);
  return (DIRECT_TAG_PREFIX | ((gLow & GEN_LOW_MASK) << GEN_LOW_SHIFT) | ((slot & SLOT_MASK) << SLOT_SHIFT)) | 0;
}

export function isDirectTag(tag: number): boolean {
  const u = tag >>> 0;
  if ((u & DIRECT_TAG_PREFIX_MASK) !== DIRECT_TAG_PREFIX) return false;
  if ((u & 1) !== 0) return false;
  return ((u >>> GEN_LOW_SHIFT) & GEN_LOW_MASK) !== 0;
}

export function slotOf(tag: number): number {
  return (tag >>> SLOT_SHIFT) & SLOT_MASK;
}

// IEEE-754 float32 <-> int32 bit reinterpretation (zero allocations).
const _f32Buf = new ArrayBuffer(4);
const _f32 = new Float32Array(_f32Buf);
const _i32 = new Int32Array(_f32Buf);

export function floatToBits(v: number): number {
  _f32[0] = v;
  return _i32[0]!;
}

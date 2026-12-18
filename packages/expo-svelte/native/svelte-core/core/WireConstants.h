#pragma once

// Canonical wire, handle, state-machine, and static capacity constants shared across:
//   1. Platform-neutral C++20 DirectEngineCore (`native/svelte-core/core/`)
//   2. Android JNI/JSI bridge and Kotlin `MountingManagerCore`
//   3. Future iOS `UIView` `MountingManager`
//   4. TypeScript `DirectHost` command encoder and single-seed E2E DST
//
// ZERO React Native, Folly, JSI, JNI, or Android headers may ever be included here.

#include <cstddef>
#include <cstdint>

namespace expo::sveltecore {

// -----------------------------------------------------------------------------
// View kinds (matches Android `MountingManager.kt` and `navigation.ts` NAV_KINDS)
// -----------------------------------------------------------------------------
enum Kind : int32_t {
  kSkip = 0,
  kView = 1,
  kText = 2,
  kScroll = 4,
  kInput = 5,
  kSwitch = 6,
  kProgress = 7,
  kImage = 8,
  kModal = 9,
  kStack = 10,
  kScreen = 11,
  kHeader = 12,
  kHeaderSlot = 13,
  kTabs = 14,
  kTab = 15,
  kTabIcon = 16,
  kToolbar = 17,
  kToolbarItem = 18,
  kForeign = 19,
};

constexpr int32_t kMaxKind = kForeign;

inline constexpr bool isNavKind(Kind kind) noexcept {
  return kind >= kStack && kind <= kToolbarItem;
}

inline constexpr bool isViewKind(Kind kind) noexcept {
  return kind >= kInput && kind <= kModal;
}

inline constexpr bool kindHasState(Kind kind) noexcept {
  return kind == kText || kind == kInput;
}

// -----------------------------------------------------------------------------
// Outbound mounting opcodes (DirectEngineCore -> MountingManagerCore)
// Matches existing `OP_*` constants in `MountingManager.kt` and `PropsEncoder.h`.
// -----------------------------------------------------------------------------
enum MountOp : int32_t {
  kOpCreate = 1,
  kOpDelete = 2,
  kOpInsert = 3,
  kOpRemove = 4,
  kOpUpdateProps = 5,
  kOpUpdateLayout = 6,
  kOpUpdateState = 7,
  kOpEnd = 9,
};

// -----------------------------------------------------------------------------
// Inbound command opcodes (JS DirectHost -> DirectEngineCore)
// -----------------------------------------------------------------------------
enum CmdOp : int32_t {
  kCmdCreateSurface = 1,
  kCmdDestroySurface = 2,
  kCmdSetSurfaceConfig = 3,
  kCmdCreateNode = 4,
  kCmdDeleteNode = 5,
  kCmdSetChildren = 6,
  kCmdApplyAtom = 7,
  kCmdSetProp = 8,
  kCmdUnsetProp = 9,
  kCmdSetTextFragments = 10,
  kCmdSetNavRecord = 11,
  kCmdSetModalSize = 12,
  kCmdReclaimSlots = 13,
  kCmdCommit = 14,
};

// -----------------------------------------------------------------------------
// Wire property record IDs (DirectEngineCore -> MountingManagerCore `Props.decode`)
// -----------------------------------------------------------------------------
enum PropRecordId : int32_t {
  kRecBackgroundColor = 1,
  kRecOpacity = 2,
  kRecBorderRadius = 3,
  kRecBorderWidth = 4,
  kRecBorderColor = 5,
  kRecTransform = 6,
  kRecOverflow = 7,
  kRecPointerEvents = 8,
  kRecElevation = 9,
  kRecTestId = 10,
  kRecAccessibilityLabel = 11,
  kRecAccessible = 12,
  kRecAccessibilityRole = 13,
  kRecHitSlop = 14,
  kRecViewFlags = 15,
  kRecA11yState = 16,
  kRecA11yValue = 17,
  kRecA11yHint = 18,
  kRecA11yActions = 19,
  kRecParagraph = 20,
  kRecFragment = 21,
  kRecPreparedLayout = 22,
  kRecParagraphExtra = 23,
  kRecFragmentExtra = 24,
  kRecA11yMode = 25,
  kRecA11yRole = 26,
  kRecFragmentTarget = 27,
  kRecHorizontal = 30,
  kRecShowsScrollIndicator = 31,
  kRecScrollEnabled = 32,
  kRecScrollEventThrottle = 33,
  kRecScrollContentOffset = 34,
  kRecScrollSnap = 35,
  kRecScrollSnapOffsets = 36,
  kRecScrollDecelerationRate = 37,
  kRecScrollKeyboardDismiss = 38,
  kRecScrollOverScroll = 39,
  // Navigation records (PropsEncoderNavRecords.h)
  kRecNavScreen = 110,
  kRecNavHeader = 120,
  kRecNavHeaderSearch = 121,
  kRecNavSheet = 122,
  kRecNavTabs = 123,
  kRecNavTab = 124,
  kRecNavSystemBars = 125,
  kRecNavHeaderSlot = 126,
  kRecNavToolbarSlot = 127,
  kRecNavToolbar = 128,
  kRecNavToolbarItem = 129,
  // Box style records (StyleWire.h)
  kRecBoxShadow = 140,
  kRecBorderSides = 141,
  kRecTransformOrigin = 142,
  kRecFilter = 143,
};

// -----------------------------------------------------------------------------
// Generational SoA NodeArena bit-packed 32-bit handle / Android View.id layout
//
// Bit 31      : 0 (strictly positive signed int32_t)
// Bits 30..29 : 0b10 (0x40000000..0x5FFFFFFE)
// Bits 28..17 : 12-bit genLow in [1..4095] (0 is invalid)
// Bits 16..1  : 16-bit slot index in [0..65535]
// Bit 0       : 0 (always even stride)
//
// Strictly disjoint from:
//   - React Native Fabric tags (2, 4, 6, ...)
//   - React Native surfaceId (1, 11, 21, ...)
//   - Android View.generateViewId() (1..0x00FFFFFF)
//   - GestureRules.INTERNAL_ID_BASE (0x70000000..0x7DFFFFFF)
//   - GestureRules.ROOT_ID (0x7E000000)
//   - Android AAPT resource IDs (0x7F000000+)
// -----------------------------------------------------------------------------
constexpr uint32_t kDirectTagPrefix = 0x40000000u;
constexpr uint32_t kDirectTagPrefixMask = 0xE0000000u;  // bits 31..29 must be 0b010
constexpr uint32_t kSlotShift = 1u;
constexpr uint32_t kSlotMask = 0xFFFFu;
constexpr uint32_t kGenLowShift = 17u;
constexpr uint32_t kGenLowMask = 0xFFFu;
constexpr uint32_t kGenLowModulus = 4095u;  // maps monotonic gen >= 1 into [1..4095]

constexpr uint32_t kDirectTagMin = kDirectTagPrefix | (1u << kGenLowShift) | (0u << kSlotShift);
constexpr uint32_t kDirectTagMax = kDirectTagPrefix | (kGenLowMask << kGenLowShift) | (kSlotMask << kSlotShift);
constexpr uint32_t kGestureInternalIdBase = 0x70000000u;
constexpr uint32_t kGestureRootId = 0x7E000000u;
constexpr uint32_t kAndroidGeneratedViewIdMax = 0x00FFFFFFu;

static_assert(kDirectTagMin == 0x40020000u, "Direct tag min mismatch");
static_assert(kDirectTagMax == 0x5FFFFFFEu, "Direct tag max mismatch");
static_assert((kDirectTagMin & 1u) == 0u && (kDirectTagMax & 1u) == 0u, "Direct tags must be even");
static_assert((kDirectTagMax & 0x80000000u) == 0u, "Direct tags must be strictly positive signed int32_t");
static_assert(kDirectTagMin > kAndroidGeneratedViewIdMax, "Direct tags must not overlap View.generateViewId()");
static_assert(kDirectTagMax < kGestureInternalIdBase, "Direct tags must stay below GestureRules.INTERNAL_ID_BASE");
static_assert(kGestureInternalIdBase < kGestureRootId, "GestureRules bounds must remain ordered");

inline constexpr uint32_t genLowOf(uint32_t fullGen) noexcept {
  return fullGen == 0u ? 0u : (((fullGen - 1u) % kGenLowModulus) + 1u);
}

inline constexpr int32_t packDirectTag(uint16_t slot, uint32_t fullGen) noexcept {
  const uint32_t gLow = genLowOf(fullGen);
  return static_cast<int32_t>(kDirectTagPrefix | ((gLow & kGenLowMask) << kGenLowShift) |
                              ((static_cast<uint32_t>(slot) & kSlotMask) << kSlotShift));
}

inline constexpr bool isDirectTag(int32_t tag) noexcept {
  const uint32_t u = static_cast<uint32_t>(tag);
  return (u & kDirectTagPrefixMask) == kDirectTagPrefix && (u & 1u) == 0u &&
         ((u >> kGenLowShift) & kGenLowMask) != 0u;
}

inline constexpr uint16_t slotOfTag(int32_t tag) noexcept {
  return static_cast<uint16_t>((static_cast<uint32_t>(tag) >> kSlotShift) & kSlotMask);
}

inline constexpr uint32_t genLowOfTag(int32_t tag) noexcept {
  return (static_cast<uint32_t>(tag) >> kGenLowShift) & kGenLowMask;
}

static_assert(isDirectTag(packDirectTag(0, 1)), "packDirectTag(0, 1) must be valid");
static_assert(slotOfTag(packDirectTag(0, 1)) == 0, "slot roundtrip failed for 0");
static_assert(genLowOfTag(packDirectTag(0, 1)) == 1, "genLow roundtrip failed for 1");
static_assert(isDirectTag(packDirectTag(65535, 4095)), "packDirectTag(65535, 4095) must be valid");
static_assert(slotOfTag(packDirectTag(65535, 4095)) == 65535, "slot roundtrip failed for 65535");
static_assert(genLowOfTag(packDirectTag(65535, 4095)) == 4095, "genLow roundtrip failed for 4095");
static_assert(genLowOfTag(packDirectTag(42, 4096)) == 1, "genLow wrap must skip 0");
static_assert(!isDirectTag(0) && !isDirectTag(2) && !isDirectTag(1) && !isDirectTag(-1), "Non-direct tags must be rejected");
static_assert(!isDirectTag(static_cast<int32_t>(kGestureInternalIdBase)), "INTERNAL_ID_BASE must not look like direct tag");
static_assert(!isDirectTag(static_cast<int32_t>(kGestureRootId)), "ROOT_ID must not look like direct tag");

// -----------------------------------------------------------------------------
// Explicit 5-State Slot Lifetime Machine & Auxiliary Subsystem Bitmask
// -----------------------------------------------------------------------------
enum class SlotState : uint8_t {
  Free = 0,
  Allocated = 1,
  Live = 2,
  Exiting = 3,
  PendingReclaim = 4,
};

enum AuxBit : uint16_t {
  kAuxNone = 0,
  kAuxAnim = 1u << 0,
  kAuxScrollDrive = 1u << 1,
  kAuxKbDrive = 1u << 2,
  kAuxInteractive = 1u << 3,
  kAuxForeign = 1u << 4,
  kAuxTouchActive = 1u << 5,
  kAuxDirtyText = 1u << 6,
  kAuxModalRoot = 1u << 7,
  kAuxTextSpec = 1u << 8,
  kAuxNavSpec = 1u << 9,
  kAuxScrollState = 1u << 10,
};

// -----------------------------------------------------------------------------
// TigerStyle Static Upper Bounds (Power-of-Two / Explicit Hard Caps)
// -----------------------------------------------------------------------------
constexpr uint32_t kInitialSlotCapacity = 256u;
constexpr uint32_t kMaxSlots = 65536u;
constexpr uint32_t kNoSlot = 0xFFFFFFFFu;
constexpr uint32_t kMaxSurfaces = 16u;
constexpr uint32_t kMaxTreeDepth = 256u;
constexpr uint32_t kMaxCommandIntsPerBatch = 1u << 20;  // 1,048,576 ints (~4 MiB)
constexpr uint32_t kMaxStringsPerBatch = 65536u;
constexpr uint32_t kMaxAtomsInPool = 65536u;
constexpr uint32_t kMaxTextFragmentsPerNode = 4096u;
constexpr uint32_t kMaxHoldDepth = 64u;

static_assert((kInitialSlotCapacity & (kInitialSlotCapacity - 1u)) == 0u, "Initial slot capacity must be power of two");
static_assert((kMaxSlots & (kMaxSlots - 1u)) == 0u && kMaxSlots <= 65536u, "Max slots must fit uint16_t");
static_assert((kMaxSurfaces & (kMaxSurfaces - 1u)) == 0u, "Max surfaces must be power of two");

// -----------------------------------------------------------------------------
// Closed, [[nodiscard]] Outcome Status (No Assumed Success)
// -----------------------------------------------------------------------------
enum class [[nodiscard]] CoreStatus : uint8_t {
  Ok = 0,
  SurfaceNotFound = 1,
  SurfaceCapacityExceeded = 2,
  StaleGeneration = 3,
  InvalidStateTransition = 4,
  ArenaFull = 5,
  DepthLimitExceeded = 6,
  CapacityExceeded = 7,
  TruncatedCommand = 8,
  InvalidOpcode = 9,
  InvalidKind = 10,
  LayoutException = 11,
};

}  // namespace expo::sveltecore

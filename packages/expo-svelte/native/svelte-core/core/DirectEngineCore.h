#pragma once

// Platform-neutral C++20 Direct Svelte Engine Core (`DirectEngineCore.h`).
// No React Native Fabric, Folly, JSI, JNI, or Android headers.

#include "CoreA11yWire.h"
#include "CoreStyleWire.h"
#include "NavBinaryWire.h"
#include "NodeArena.h"
#include "SlabPool.h"
#include "StyleAtomPool.h"
#include "TextMeasurer.h"
#include "WireConstants.h"
#include "rules/GestureArenaCore.h"
#include "rules/MotionGraphCore.h"

#include <yoga/Yoga.h>

#include <cstdint>
#include <cstring>
#include <mutex>
#include <optional>
#include <string>
#include <type_traits>
#include <vector>

namespace expo::sveltecore {

// Inbound style / prop property IDs (`CMD_SET_PROP`, `CMD_UNSET_PROP`, `StyleAtomPool`)
enum StylePropId : int32_t {
  // Paint / common props (mirroring PropRecordId where applicable)
  kPropBackgroundColor = 1,
  kPropOpacity = 2,
  kPropBorderRadiusEdge = 3,   // edge(0=all,1=tl,2=tr,3=br,4=bl,5=ts,6=te,7=bs,8=be), valueFloatDp
  kPropBorderRadiusPercent = 4,// edge(0=all,1=tl,2=tr,3=br,4=bl,5=ts,6=te,7=bs,8=be), valueFloatPct (0..100)
  kPropBorderColorEdge = 5,    // edge(0=all,1=L,2=T,3=R,4=B,5=Start,6=End), argbInt
  kPropTransform = 6,          // txDp, tyDp, sx, sy, rotDeg (5 float-bits)
  kPropPointerEvents = 8,      // 0 auto, 1 none, 2 box-none, 3 box-only
  kPropElevation = 9,          // zIndexFloat, elevationDpFloat
  kPropTestId = 10,            // strIdx
  kPropAccessibilityLabel = 11,// strIdx
  kPropAccessible = 12,        // 0/1
  kPropAccessibilityRole = 13, // strIdx
  kPropHitSlop = 14,           // L, T, R, B float dp
  kPropViewFlags = 15,         // bitmask (1 offscreenAlpha, 2 hwTex, 4 clickable)
  kPropA11yState = 16,         // bitmask (disabled|selected|busy|checked|expanded)
  kPropA11yValue = 17,         // mask, optional min, max, now, textStrIdx
  kPropA11yHint = 18,          // strIdx
  kPropA11yActions = 19,       // count, then (nameStrIdx, labelStrIdx|-1) * count
  kPropA11yMode = 25,          // liveRegion | (important << 2)
  kPropA11yRole = 26,          // roleOrdinal
  kPropBorderStyle = 141,      // 0 solid, 1 dashed, 2 dotted
  kPropTransformOrigin = 142,  // xUnit, xFloat, yUnit, yFloat
  kPropBoxShadow = 140,        // count, then 6 ints/floats per layer
  kPropFilter = 143,           // count, then 5 ints/floats per item
  kPropLinearGradient = 144,   // count (0 or 2..16), x0, y0, x1, y1, then (colorArgb, posFloat) * count

  // Scroll props (30..39)
  kPropScrollHorizontal = 30,
  kPropScrollIndicator = 31,
  kPropScrollEnabled = 32,
  kPropScrollThrottle = 33,
  kPropScrollContentOffset = 34,  // xDp, yDp
  kPropScrollSnap = 35,           // paging, intervalDp, align, disableMom, snapStart, snapEnd
  kPropScrollSnapOffsets = 36,    // count, then offsetDpFloat * count
  kPropScrollDeceleration = 37,   // float
  kPropScrollKeyboardDismiss = 38,
  kPropScrollOverScroll = 39,

  // View-kind props (40..100)
  kPropInputTextStyle = 40,       // fontSizeDp, hasColor, color, weight, italic, familyStrIdx, letterSpacingDp, lineHeightDp, align, allowScale, maxScale
  kPropInputTextProp = 41,        // textStrIdx, eventCount
  kPropInputPlaceholder = 42,     // placeholderStrIdx, hasColor, color
  kPropInputBehavior = 43,        // secure, multiline, editable, maxLen, includeFontPadding
  kPropInputKeyboard = 44,        // keyboardCode, autoCapitalizeCode, autoCorrectCode
  kPropInputReturnKey = 45,       // returnKeyCode, submitBehavior
  kPropInputColors = 46,          // hasSel, selArgb, hasCur, curArgb
  kPropInputFocusFlags = 47,      // autoFocus, selectOnFocus, caretHidden
  kPropInputSelection = 49,       // code, start, end
  kPropInputAutofill = 50,        // autoCompleteStrIdx, importantCode, softInputCode
  kPropInputEvents = 51,          // contentSizeCode, scrollCode
  kPropInputAlignment = 52,       // alignVertical, writingDir
  kPropSwitchValue = 60,
  kPropSwitchEnabled = 61,
  kPropSwitchThumb = 62,          // hasColor, argb
  kPropSwitchTrackFalse = 63,     // hasColor, argb
  kPropSwitchTrackTrue = 64,      // hasColor, argb
  kPropSwitchTrackTint = 65,      // hasColor, argb
  kPropSpinnerStyle = 70,
  kPropSpinnerAnimating = 71,
  kPropSpinnerColor = 72,         // hasColor, argb
  kPropSpinnerProgress = 73,      // indeterminate, progressFloat
  kPropImageSource = 80,          // uriStrIdx, widthDp, heightDp, scale
  kPropImageResizeMode = 81,
  kPropImageTint = 82,            // hasColor, argb
  kPropImageHeaders = 83,         // count, then (keyStrIdx, valStrIdx) * count
  kPropImageOptions = 84,         // cacheKeyStrIdx, recyclingKeyStrIdx, cachePolicy, decodeFormat, transitionMs
  kPropListConfig = 87,           // totalCount, estimatedItemDp, flags, padStartDp, padEndDp, overscan, initialIndex
  kPropListItem = 88,             // role, itemIndex, itemKeyStrIdx
  kPropSwipeConfig = 89,          // mode, enabled, leftW, rightW, arm, hyst, pullDir, linEnd, maxPull, pullArm, pullDisarm, reduceMotion, resetKeyStrIdx
  kPropSwipeRole = 90,            // role (0=content, 1=leftTray, 2=rightTray, 3=pullBadge)
  kPropBlurConfig = 91,           // intensityFloat (0..100), tintStrIdx
  kPropPluginProps = 92,          // typeStrIdx, intCount, int32[], floatCount, floatBits[], strCount, strIdx[]
  kPropCanvasCommands = 93,       // intCount, opInt32[], floatCount, floatBits[]
  kPropModalProps = 100,          // anim, transparent, statusBarTrans, navBarTrans, hwAccel, visible

  // Yoga layout props (1000..1050)
  kStyleWidth = 1000,             // unit(0 undef, 1 pt, 2 pct, 3 auto), valFloat
  kStyleHeight = 1001,
  kStyleMinWidth = 1002,
  kStyleMinHeight = 1003,
  kStyleMaxWidth = 1004,
  kStyleMaxHeight = 1005,
  kStyleFlexBasis = 1006,
  kStyleFlexDirection = 1010,     // 0 col, 1 col-rev, 2 row, 3 row-rev
  kStyleJustifyContent = 1011,    // 0 start, 1 center, 2 end, 3 space-between, 4 space-around, 5 space-evenly
  kStyleAlignItems = 1012,        // 0 auto, 1 flex-start, 2 center, 3 flex-end, 4 stretch, 5 baseline, 6 space-between, 7 space-around, 8 space-evenly
  kStyleAlignSelf = 1013,
  kStyleAlignContent = 1014,
  kStyleFlexWrap = 1015,          // 0 nowrap, 1 wrap, 2 wrap-reverse
  kStylePositionType = 1016,      // 0 static, 1 relative, 2 absolute
  kStyleDisplay = 1017,           // 0 flex, 1 none, 2 contents
  kStyleOverflow = 1018,          // 0 visible, 1 hidden, 2 scroll
  kStyleDirection = 1019,         // 0 inherit, 1 ltr, 2 rtl
  kStyleFlex = 1020,              // float
  kStyleFlexGrow = 1021,          // float
  kStyleFlexShrink = 1022,        // float
  kStyleAspectRatio = 1023,       // float
  kStyleMargin = 1030,            // edge(0..8), unit(0..3), valFloat
  kStylePadding = 1031,           // edge(0..8), unit(0..2), valFloat
  kStylePosition = 1032,          // edge(0..8), unit(0..2), valFloat
  kStyleBorderWidth = 1033,       // edge(0..8), valFloatDp
  kStyleGap = 1034,               // gutter(0 col, 1 row, 2 all), unit(0..2), valFloat
};

enum ValueUnit : int32_t {
  kUnitUndefined = 0,
  kUnitPoint = 1,
  kUnitPercent = 2,
  kUnitAuto = 3,
};

struct LayoutRect {
  float x = 0.f;
  float y = 0.f;
  float width = 0.f;
  float height = 0.f;
};

struct ForeignFrameUpdate {
  int32_t slotTag = 0;
  int32_t widthPx = 0;
  int32_t heightPx = 0;
  float widthDp = 0.f;
  float heightDp = 0.f;
};

struct AnimatedLayoutOp {
  int32_t propId = 0;
  int32_t edge = 0;
  int32_t unit = 0;
  float val = 0.f;
};

// Per-commit and cumulative observability counters (`DirectEngineCore::lastCommitTelemetry()`).
// Timing fields (`*Us`) are excluded from `stateDigest64()` so deterministic simulation remains bit-exact.
struct CommitTelemetry {
  uint64_t commitSeq = 0;
  uint64_t totalCommits = 0;
  uint32_t liveSlots = 0;
  uint32_t visitedSlots = 0;
  uint32_t dirtySlots = 0;
  uint32_t layoutRootsRun = 0;
  uint32_t layoutBoundariesHit = 0;
  uint32_t textMeasures = 0;
  uint32_t paintOnlyTextUpdates = 0;
  uint32_t lazyCulledSlots = 0;
  uint32_t emittedOps = 0;
  uint32_t decodeUs = 0;
  uint32_t yogaUs = 0;
  uint32_t diffUs = 0;
  uint32_t totalCommitUs = 0;
  uint32_t maxCommitUs = 0;
  uint32_t maxYogaUs = 0;
  uint64_t totalVisitedSlots = 0;
  uint64_t totalLayoutRootsRun = 0;
  uint64_t totalTextMeasures = 0;
  uint64_t totalPaintOnlyTextUpdates = 0;
};
static_assert(std::is_trivially_copyable_v<CommitTelemetry>, "CommitTelemetry must be POD / trivially copyable");

// Platform-neutral outbound transaction matching `MountingManager.onTransaction(surfaceId, ops, strings, objects)`.
struct OutBatch {
  int32_t surfaceId = 0;
  uint64_t txSeq = 0;
  std::vector<int32_t> ops;
  std::vector<std::string> strings;
  std::vector<int32_t> preparedObjects;  // Platform handle IDs (e.g. BuiltText index)
  std::vector<ForeignFrameUpdate> foreignFrames;

  void clear() {
    ops.clear();
    strings.clear();
    preparedObjects.clear();
    foreignFrames.clear();
  }
  void putInt(int32_t v) { ops.push_back(v); }
  void putFloat(float f) {
    int32_t bits = 0;
    std::memcpy(&bits, &f, sizeof(bits));
    ops.push_back(bits);
  }
  int32_t addString(const std::string &s) {
    strings.push_back(s);
    return static_cast<int32_t>(strings.size() - 1);
  }
  int32_t addPreparedObject(int32_t handleId) {
    preparedObjects.push_back(handleId);
    return static_cast<int32_t>(preparedObjects.size() - 1);
  }
};

struct ScrollState {
  bool horizontal = false;
  bool showsIndicator = true;
  bool scrollEnabled = true;
  float eventThrottle = 0.f;
  float contentOffsetX = 0.f;
  float contentOffsetY = 0.f;
  bool pagingEnabled = false;
  float snapToInterval = 0.f;
  int32_t snapToAlignment = 0;
  bool disableIntervalMomentum = false;
  bool snapToStart = true;
  bool snapToEnd = true;
  std::vector<float> snapToOffsets;
  float decelerationRate = 0.998f;
  int32_t keyboardDismissMode = 0;
  int32_t overScrollMode = 0;

  void resetForReuse() noexcept {
    horizontal = false;
    showsIndicator = true;
    scrollEnabled = true;
    eventThrottle = 0.f;
    contentOffsetX = 0.f;
    contentOffsetY = 0.f;
    pagingEnabled = false;
    snapToInterval = 0.f;
    snapToAlignment = 0;
    disableIntervalMomentum = false;
    snapToStart = true;
    snapToEnd = true;
    snapToOffsets.clear();
    decelerationRate = 0.998f;
    keyboardDismissMode = 0;
    overScrollMode = 0;
  }
};

struct InputState {
  float fontSizeDp = 14.f;
  bool hasColor = false;
  int32_t color = 0;
  int32_t fontWeight = 0;
  bool italic = false;
  std::string fontFamily;
  float letterSpacingDp = 0.f;
  float lineHeightDp = 0.f;
  int32_t textAlign = 0;
  bool allowFontScaling = true;
  float maxFontSizeMultiplier = std::numeric_limits<float>::quiet_NaN();
  std::string text;
  int32_t mostRecentEventCount = 0;
  std::string placeholder;
  bool hasPlaceholderColor = false;
  int32_t placeholderColor = 0;
  bool secure = false;
  bool multiline = false;
  bool editable = true;
  int32_t maxLength = -1;
  bool includeFontPadding = true;
  int32_t keyboardType = 0;
  int32_t autoCapitalize = 3;
  int32_t autoCorrect = -1;
  int32_t returnKeyType = 0;
  int32_t submitBehavior = 0;
  bool hasSelectionColor = false;
  int32_t selectionColor = 0;
  bool hasCursorColor = false;
  int32_t cursorColor = 0;
  bool autoFocus = false;
  bool selectTextOnFocus = false;
  bool caretHidden = false;
  int32_t selectionCode = -1;
  int32_t selectionStart = -1;
  int32_t selectionEnd = -1;
  std::string autoComplete;
  int32_t importantForAutofill = 0;
  int32_t showSoftInputOnFocus = -1;
  int32_t onContentSizeChangeCode = -1;
  int32_t onScrollCode = -1;
  int32_t textAlignVertical = 0;
  int32_t writingDirection = 0;

  void resetForReuse() noexcept {
    fontSizeDp = 14.f;
    hasColor = false;
    color = 0;
    fontWeight = 0;
    italic = false;
    fontFamily.clear();
    letterSpacingDp = 0.f;
    lineHeightDp = 0.f;
    textAlign = 0;
    allowFontScaling = true;
    maxFontSizeMultiplier = std::numeric_limits<float>::quiet_NaN();
    text.clear();
    mostRecentEventCount = 0;
    placeholder.clear();
    hasPlaceholderColor = false;
    placeholderColor = 0;
    secure = false;
    multiline = false;
    editable = true;
    maxLength = -1;
    includeFontPadding = true;
    keyboardType = 0;
    autoCapitalize = 3;
    autoCorrect = -1;
    returnKeyType = 0;
    submitBehavior = 0;
    hasSelectionColor = false;
    selectionColor = 0;
    hasCursorColor = false;
    cursorColor = 0;
    autoFocus = false;
    selectTextOnFocus = false;
    caretHidden = false;
    selectionCode = -1;
    selectionStart = -1;
    selectionEnd = -1;
    autoComplete.clear();
    importantForAutofill = 0;
    showSoftInputOnFocus = -1;
    onContentSizeChangeCode = -1;
    onScrollCode = -1;
    textAlignVertical = 0;
    writingDirection = 0;
  }
};

struct SwitchState {
  bool value = false;
  bool enabled = true;
  bool hasThumb = false;
  int32_t thumbColor = 0;
  bool hasTrackFalse = false;
  int32_t trackFalse = 0;
  bool hasTrackTrue = false;
  int32_t trackTrue = 0;
  bool hasTrackTint = false;
  int32_t trackTint = 0;
};

struct SpinnerState {
  int32_t styleCode = 0;
  bool animating = true;
  bool hasColor = false;
  int32_t color = 0;
  bool indeterminate = true;
  float progress = 0.f;
};

struct ImageState {
  std::string uri;
  float widthDp = 0.f;
  float heightDp = 0.f;
  float scale = 1.f;
  int32_t resizeMode = 0;
  bool hasTint = false;
  int32_t tintColor = 0;
  std::vector<std::pair<std::string, std::string>> headers;
  std::string cacheKey;
  std::string recyclingKey;
  int32_t cachePolicy = 0;   // 0=memory-disk, 1=memory, 2=disk, 3=none
  int32_t decodeFormat = 0;  // 0=argb8888, 1=rgb565
  int32_t transitionMs = 0;

  void resetForReuse() noexcept {
    uri.clear();
    widthDp = 0.f;
    heightDp = 0.f;
    scale = 1.f;
    resizeMode = 0;
    hasTint = false;
    tintColor = 0;
    headers.clear();
    cacheKey.clear();
    recyclingKey.clear();
    cachePolicy = 0;
    decodeFormat = 0;
    transitionMs = 0;
  }
};

struct ModalState {
  int32_t animationType = 0;
  bool transparent = false;
  bool statusBarTranslucent = false;
  bool navigationBarTranslucent = false;
  bool hardwareAccelerated = false;
  bool visible = true;
  float widthDp = 0.f;
  float heightDp = 0.f;
};

struct ListState {
  int32_t totalCount = 0;
  float estimatedItemDp = 96.f;
  int32_t flags = (1 << 3) | (1 << 4);  // FLAG_SHOWS_INDICATOR | FLAG_SCROLL_ENABLED
  float padStartDp = 0.f;
  float padEndDp = 0.f;
  int32_t overscan = 6;
  int32_t initialIndex = -1;
};

struct SwipeState {
  int32_t mode = 0;          // 0=tray, 1=pull
  bool enabled = true;
  float leftWidthDp = 0.f;
  float rightWidthDp = 0.f;
  float armDp = 0.f;
  float hysteresisDp = 12.f;
  int32_t pullDir = -1;      // -1=left, +1=right
  float linearEndDp = 56.f;
  float maxPullDp = 76.f;
  float pullArmDp = 50.f;
  float pullDisarmDp = 42.f;
  bool reduceMotion = false;
  std::string resetKey;

  void resetForReuse() noexcept {
    mode = 0;
    enabled = true;
    leftWidthDp = 0.f;
    rightWidthDp = 0.f;
    armDp = 0.f;
    hysteresisDp = 12.f;
    pullDir = -1;
    linearEndDp = 56.f;
    maxPullDp = 76.f;
    pullArmDp = 50.f;
    pullDisarmDp = 42.f;
    reduceMotion = false;
    resetKey.clear();
  }
};

struct BlurState {
  float intensity = 50.f;
  std::string tint;

  void resetForReuse() noexcept {
    intensity = 50.f;
    tint.clear();
  }
};

constexpr uint32_t kMaxPluginInts = 64u;
constexpr uint32_t kMaxPluginFloats = 64u;
constexpr uint32_t kMaxPluginStrings = 32u;
constexpr uint32_t kMaxCanvasInts = 4096u;
constexpr uint32_t kMaxCanvasFloats = 8192u;

struct PluginState {
  std::string pluginType;
  std::vector<int32_t> ints;
  std::vector<float> floats;
  std::vector<std::string> strings;

  void resetForReuse() noexcept {
    pluginType.clear();
    ints.clear();
    floats.clear();
    strings.clear();
  }
};

struct CanvasState {
  std::vector<int32_t> ops;
  std::vector<float> floats;

  void resetForReuse() noexcept {
    ops.clear();
    if (ops.capacity() > 512u) ops.shrink_to_fit();
    floats.clear();
    if (floats.capacity() > 1024u) floats.shrink_to_fit();
  }
};

struct EdgePropsAux {
  std::optional<float> radiusTL, radiusTR, radiusBR, radiusBL;
  std::optional<float> radiusTS, radiusTE, radiusBS, radiusBE;
  std::optional<float> borderAll, borderL, borderT, borderR, borderB, borderStart, borderEnd;
  std::optional<int32_t> borderColorAll, borderColorL, borderColorT, borderColorR, borderColorB, borderColorStart, borderColorEnd;
};

struct DecorAux {
  expo::svelteengine::stylewire::Origin transformOrigin{};
  std::vector<expo::svelteengine::stylewire::Shadow> shadows;
  std::vector<expo::svelteengine::stylewire::FilterItem> filters;
  bool hasLinearGradient = false;
  expo::svelteengine::stylewire::LinearGradient linearGradient{};

  void resetForReuse() noexcept {
    transformOrigin = expo::svelteengine::stylewire::Origin{};
    shadows.clear();
    filters.clear();
    hasLinearGradient = false;
    linearGradient = expo::svelteengine::stylewire::LinearGradient{};
  }
};

struct A11yAux {
  std::string testId;
  std::string accessibilityLabel;
  std::string accessibilityRole;
  std::string listItemKey;
  a11y::Fields a11y{};

  void resetForReuse() noexcept {
    testId.clear();
    accessibilityLabel.clear();
    accessibilityRole.clear();
    listItemKey.clear();
    a11y.state.reset();
    a11y.value.mask = 0u;
    a11y.value.min = 0;
    a11y.value.max = 0;
    a11y.value.now = 0;
    a11y.value.text.clear();
    a11y.hint.clear();
    a11y.actions.clear();
    a11y.liveRegion = a11y::LiveRegion::None;
    a11y.important = a11y::Important::Auto;
    a11y.viewIsModal = false;
    a11y.roleOrdinal = -1;
  }
};

struct TextAux {
  ParagraphSpec spec{};

  void resetForReuse() noexcept {
    spec.alignment = 0;
    spec.maxLines = 0;
    spec.ellipsize = 0;
    spec.breakStrategy = 1;
    spec.includeFontPadding = true;
    spec.hyphenation = 0;
    spec.adjustsFontSizeToFit = false;
    spec.minimumFontSizePx = std::numeric_limits<float>::quiet_NaN();
    spec.textAlignVertical = 0;
    spec.baseWritingDirection = -1;
    spec.fragments.clear();
  }
};

// Compact 80-byte trivially-destructible per-slot base properties (Tier 2).
// All rare per-edge, decor, accessibility, and kind-specific states live in companion `SlabPool<T>`s.
struct NodeProps {
  static constexpr uint8_t kFlagClipsToBounds = 1u << 0;
  static constexpr uint8_t kFlagAccessible = 1u << 1;
  static constexpr uint8_t kFlagHasExplicitWidth = 1u << 2;
  static constexpr uint8_t kFlagHasExplicitHeight = 1u << 3;
  static constexpr uint8_t kFlagPropsTouched = 1u << 4;
  static constexpr uint8_t kFlagHasListItem = 1u << 5;
  static constexpr uint8_t kFlagAccessibleFalse = 1u << 6;

  int32_t backgroundColor = 0;
  float opacity = 1.f;
  float radiusAll = 0.f;
  float txDp = 0.f;
  float tyDp = 0.f;
  float sx = 1.f;
  float sy = 1.f;
  float rotDeg = 0.f;
  float zIndex = 0.f;
  float elevationDp = 0.f;
  float hitSlopL = 0.f;
  float hitSlopT = 0.f;
  float hitSlopR = 0.f;
  float hitSlopB = 0.f;
  int32_t viewFlags = 0;
  int32_t listItemIndex = -1;
  uint16_t radiusPercentMask = 0u;
  uint16_t kindSlab = kNoSlab;
  uint16_t edgeSlab = kNoSlab;
  uint16_t decorSlab = kNoSlab;
  uint16_t a11ySlab = kNoSlab;
  uint8_t pointerEvents = 0u;
  uint8_t borderStyle = 0u;
  uint8_t listRole = 0u;
  uint8_t swipeRole = 0u;
  uint8_t flags = 0u;

  bool clipsToBounds() const noexcept { return (flags & kFlagClipsToBounds) != 0u; }
  void setClipsToBounds(bool v) noexcept { flags = v ? (flags | kFlagClipsToBounds) : (flags & ~kFlagClipsToBounds); }
  uint8_t accessibleMode() const noexcept {
    if ((flags & kFlagAccessible) != 0u) return 1u;
    if ((flags & kFlagAccessibleFalse) != 0u) return 2u;
    return 0u;
  }
  void setAccessibleMode(uint8_t mode) noexcept {
    flags &= static_cast<uint8_t>(~(kFlagAccessible | kFlagAccessibleFalse));
    if (mode == 1u) flags |= kFlagAccessible;
    else if (mode == 2u) flags |= kFlagAccessibleFalse;
  }
  bool hasExplicitWidth() const noexcept { return (flags & kFlagHasExplicitWidth) != 0u; }
  void setHasExplicitWidth(bool v) noexcept { flags = v ? (flags | kFlagHasExplicitWidth) : (flags & ~kFlagHasExplicitWidth); }
  bool hasExplicitHeight() const noexcept { return (flags & kFlagHasExplicitHeight) != 0u; }
  void setHasExplicitHeight(bool v) noexcept { flags = v ? (flags | kFlagHasExplicitHeight) : (flags & ~kFlagHasExplicitHeight); }
  bool propsTouched() const noexcept { return (flags & kFlagPropsTouched) != 0u; }
  void setPropsTouched(bool v) noexcept { flags = v ? (flags | kFlagPropsTouched) : (flags & ~kFlagPropsTouched); }
  bool hasListItem() const noexcept { return (flags & kFlagHasListItem) != 0u; }
  void setHasListItem(bool v) noexcept { flags = v ? (flags | kFlagHasListItem) : (flags & ~kFlagHasListItem); }
};

static_assert(std::is_trivially_destructible_v<NodeProps>, "NodeProps must be trivially destructible");
static_assert(std::is_trivially_copyable_v<NodeProps>, "NodeProps must be trivially copyable");
static_assert(sizeof(NodeProps) <= 96, "NodeProps must stay compact (<= 96 B)");

struct CommittedLayout {
  bool valid = false;
  int32_t xPxBits = 0;
  int32_t yPxBits = 0;
  int32_t wPxBits = 0;
  int32_t hPxBits = 0;
  int32_t padLPxBits = 0;
  int32_t padTPxBits = 0;
  int32_t padRPxBits = 0;
  int32_t padBPxBits = 0;
  int32_t displayNone = 0;
  int32_t rtl = 0;
  int32_t rtlScrollContent = 0;

  bool operator==(const CommittedLayout &o) const noexcept {
    return valid == o.valid && xPxBits == o.xPxBits && yPxBits == o.yPxBits && wPxBits == o.wPxBits &&
           hPxBits == o.hPxBits && padLPxBits == o.padLPxBits && padTPxBits == o.padTPxBits &&
           padRPxBits == o.padRPxBits && padBPxBits == o.padBPxBits && displayNone == o.displayNone && rtl == o.rtl &&
           rtlScrollContent == o.rtlScrollContent;
  }
  bool operator!=(const CommittedLayout &o) const noexcept { return !(*this == o); }
  /** The last int of `OP_UPDATE_LAYOUT`: bit 0 `display: none`, bit 1 the content of a right-to-left horizontal scroll view. */
  int32_t wireFlags() const noexcept { return displayNone | (rtlScrollContent << 1); }
};

class DirectEngineCore {
 public:
  explicit DirectEngineCore(HostMeasurer *measurer = nullptr);
  ~DirectEngineCore();

  DirectEngineCore(const DirectEngineCore &) = delete;
  DirectEngineCore &operator=(const DirectEngineCore &) = delete;

  // Test/runtime observability
  const NodeArena &arena() const noexcept { return arena_; }
  uint32_t yogaAllocatedCount() const noexcept { return yogaAllocatedCount_; }
  StyleAtomPool &atomPool() noexcept { return atomPool_; }
  const CommitTelemetry &lastCommitTelemetry() const noexcept { return telemetry_; }
  void resetTelemetry() noexcept {
    telemetry_ = CommitTelemetry{};
    pendingDecodeUs_ = 0u;
    commitTextMeasures_ = 0u;
    std::lock_guard<std::mutex> lock(scrollMutex_);
    publishedMotionTelemetry_ = motion::MotionTelemetry{};
    hasPublishedMotionTelemetry_ = false;
  }
  // Thread-safe (L0 `scrollMutex_`) telemetry snapshot published by UI-thread MotionGraph hosts
  // (Android `SvelteRulesJni.cpp` / iOS `SvelteRulesBridge.mm`) so JS `getTelemetry()` sees real data.
  void publishMotionTelemetry(const motion::MotionTelemetry &mt) noexcept {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    publishedMotionTelemetry_ = mt;
    hasPublishedMotionTelemetry_ = true;
  }
  bool readMotionTelemetry(motion::MotionTelemetry &out) const noexcept {
    if (motionCore_ != nullptr) {
      out = motionCore_->telemetry();
      return true;
    }
    std::lock_guard<std::mutex> lock(scrollMutex_);
    if (!hasPublishedMotionTelemetry_) return false;
    out = publishedMotionTelemetry_;
    return true;
  }
  // Owner-cascading rule engine hooks (Tier 2 lifetime teardown on `reclaimSlots` / `destroySurface`).
  void attachMotionCore(motion::GraphState *motion) noexcept { motionCore_ = motion; }
  void attachGestureCore(gesture::SpecStore *gesture) noexcept { gestureCore_ = gesture; }
  uint32_t liveKindSlabCount() const noexcept {
    return scrollPool_.liveCount() + inputPool_.liveCount() + switchPool_.liveCount() +
           spinnerPool_.liveCount() + imagePool_.liveCount() + modalPool_.liveCount() +
           listPool_.liveCount() + swipePool_.liveCount() + blurPool_.liveCount() +
           pluginPool_.liveCount() + canvasPool_.liveCount();
  }
  uint32_t liveAuxSlabCount() const noexcept {
    return edgePool_.liveCount() + decorPool_.liveCount() + a11yPool_.liveCount() +
           textPool_.liveCount() + navPool_.liveCount() + overridePool_.liveCount();
  }
  // Android emits physical pixels (`true`); iOS UIKit operates in points (`false`) while Yoga still snaps to Retina scale.
  void setEmitPixels(bool emitPixels) noexcept { emitPixels_ = emitPixels; }
  bool emitPixels() const noexcept { return emitPixels_; }

  // Surface management
  [[nodiscard]] CoreStatus createSurface(
      int32_t surfaceId,
      float widthDp,
      float heightDp,
      float density,
      float fontScale,
      bool rtl);
  [[nodiscard]] CoreStatus setSurfaceConfig(
      int32_t surfaceId,
      float widthDp,
      float heightDp,
      float density,
      float fontScale,
      bool rtl);
  [[nodiscard]] CoreStatus destroySurface(int32_t surfaceId, OutBatch *outBatch = nullptr);
  // Resets the entire core (all surfaces, arena slots/generations, Yoga nodes, pools, overrides)
  // for a fresh JS runtime install / HMR / expo-updates reload so JS slot 0 / gen 1 stays in lockstep.
  void resetAll() noexcept;

  // Direct API (used by both command decoder and C++ tests/benchmarks)
  [[nodiscard]] AllocResult createNode(int32_t surfaceId, Kind kind);
  [[nodiscard]] CoreStatus createNodeAt(int32_t surfaceId, int32_t tag, uint32_t fullGen, Kind kind);
  [[nodiscard]] CoreStatus deleteNode(int32_t tag, uint32_t fullGen = 0);
  [[nodiscard]] CoreStatus setChildren(int32_t parentTag, const int32_t *childTags, uint32_t count);
  [[nodiscard]] CoreStatus setSurfaceRoot(int32_t surfaceId, int32_t rootTag);
  [[nodiscard]] CoreStatus applyAtom(int32_t tag, uint32_t atomId);
  [[nodiscard]] CoreStatus setTextParagraph(int32_t tag, ParagraphSpec spec);
  [[nodiscard]] CoreStatus setNavSpec(int32_t tag, nav::NavSpec spec);
  [[nodiscard]] CoreStatus setModalSize(int32_t tag, float widthDp, float heightDp);
  [[nodiscard]] CoreStatus setNodeVisibility(int32_t tag, uint8_t vis);
  [[nodiscard]] CoreStatus setSurfaceVisibility(int32_t surfaceId, uint8_t vis);
  uint8_t nodeVisibility(int32_t tag) const noexcept;
  void drainImmediateReclaimedSlots(std::vector<uint16_t> &out) noexcept;
  [[nodiscard]] CoreStatus reclaimSlots(const uint16_t *slots, uint32_t count);
  // Best-effort reclaim for native-confirmed slots: skips any non-PendingReclaim slot instead of
  // aborting early, and appends ONLY the actually reclaimed slots to `reclaimedOut` so JS stays synced.
  uint32_t reclaimSlotsFiltering(
      const uint16_t *slots,
      uint32_t count,
      std::vector<uint16_t> &reclaimedOut) noexcept;

  // Execute a packed typed command buffer (`CMD_*`) from JS DirectHost.
  [[nodiscard]] CoreStatus execCommands(
      const int32_t *cmds,
      uint32_t cmdCount,
      const std::string *strings,
      uint32_t stringCount,
      OutBatch *outBatch = nullptr);

  // Run standalone Yoga layout + iterative topological diff -> emit `OP_CREATE..OP_END`.
  [[nodiscard]] CoreStatus commit(int32_t surfaceId, uint64_t txSeq, OutBatch &outBatch);

  // UI-thread Reanimated / CSS layout animation overrides: applies animated Yoga props, runs standalone
  // `YGNodeCalculateLayout`, diffs committed frames, and outputs 10-int frames `[tag, x..displayNone]`
  // for synchronous UI-thread placement in the same Choreographer frame.
  [[nodiscard]] CoreStatus applyAnimatedLayout(
      int32_t tag,
      const AnimatedLayoutOp *ops,
      uint32_t count,
      std::vector<int32_t> &outLayoutOps);
  [[nodiscard]] CoreStatus clearAnimatedLayout(int32_t tag, std::vector<int32_t> &outLayoutOps);

  // Thread-safe leaf-locked scroll offset update (Main thread -> leaf lock level 0).
  void updateScrollOffset(int32_t tag, float offsetXDp, float offsetYDp) noexcept;

  // Thread-safe leaf-locked `EngineList` child placement update (Main thread -> leaf lock level 0)
  // so synchronous `getBoundingClientRect` / `Pressability.measureRegion` reads live viewport coordinates.
  void updateListItemOffsets(const int32_t *tags, const float *xDp, const float *yDp, uint32_t count) noexcept;

  // Thread-safe leaf-locked UI-thread animated transform override (Reanimated UI runtime -> leaf lock level 0).
  // Keeps `getBoundingClientRect` and `Pressability.measureRegion` aligned with live UI-thread transforms
  // (e.g. ConversationSliderHost / MorphTray slides whose initial committed `props_.txDp/tyDp` is offscreen).
  void setAnimatedTransform(int32_t tag, float txDp, float tyDp, float sx, float sy) noexcept;
  void clearAnimatedTransform(int32_t tag) noexcept;

  // Synchronous JS-thread layout readback.
  bool getBoundingClientRect(int32_t tag, bool includeTransform, LayoutRect &outRect) const noexcept;
  bool getLayoutFrame(int32_t tag, LayoutRect &outRect) const noexcept;

  // Deterministic 64-bit FNV-1a digest over arena state + exact IEEE-754 layout float bits.
  uint64_t stateDigest64() const noexcept;

  // Full TigerStyle invariant check across NodeArena + Yoga node counts.
  void assertInvariants() const;

  // Test-only mutation hook for anti-theatre DST verification (`0` = production behavior).
  void setDstMutant(uint32_t mutantId) noexcept { dstMutant_ = mutantId; }

 private:
  struct SlotAux {
    bool propsDirty = true;
    bool stateDirty = false;
    bool childrenDirty = false;
    bool modalLayoutDirty = false;
    bool inDirtyList = false;
    bool layoutMutated = false;
    bool boundaryOriginValid = false;
    bool createdOnWire = false;
    bool insertedOnWire = false;
    bool pendingDeleteOnWire = false;
    bool visibilityDirty = false;
    bool hasCulledChildren = false;
    uint8_t visibility = kVisVisible;
    uint32_t emittedMask = 0;
    uint32_t committedParent = kNoSlot;
    std::vector<uint16_t> committedChildren;
    CommittedLayout committedLayout{};
    float boundaryLeftDp = 0.f;
    float boundaryTopDp = 0.f;
    int32_t lastPreparedHandle = -1;
    uint16_t textSlab = kNoSlab;
    uint16_t navSlab = kNoSlab;
    uint16_t overrideSlab = kNoSlab;
  };

  static constexpr uint32_t kMaxBoundaryDirtySlots = 16u;

  struct SurfaceDirtyState {
    bool structuralDirty = true;
    bool layoutDirty = true;
    bool fullLayoutDirty = true;
    uint32_t committedRootSlot = kNoSlot;
    std::vector<uint16_t> dirtySlots;
    std::vector<uint16_t> layoutDirtySlots;
    std::vector<uint16_t> preparedTextSlots;
    uint32_t pendingPaintOnlyTextUpdates = 0u;

    void clearForCommit() noexcept {
      structuralDirty = false;
      layoutDirty = false;
      fullLayoutDirty = false;
      dirtySlots.clear();
      layoutDirtySlots.clear();
      preparedTextSlots.clear();
      pendingPaintOnlyTextUpdates = 0u;
    }

    void resetAll() noexcept {
      clearForCommit();
      committedRootSlot = kNoSlot;
      structuralDirty = true;
      layoutDirty = true;
      fullLayoutDirty = true;
    }
  };

  struct AnimatedLayoutOverride {
    AnimatedLayoutOp op{};
    int32_t baseUnit = kUnitUndefined;
    float baseVal = 0.f;
  };

  struct OverrideBucket {
    std::vector<AnimatedLayoutOverride> ops;
    void resetForReuse() noexcept { ops.clear(); }
  };

  template <typename T>
  T &ensureSlab(uint16_t &idx, SlabPool<T> &pool) {
    if (idx == kNoSlab) idx = pool.alloc();
    assert(idx != kNoSlab);
    return pool.at(idx);
  }

  template <Kind K, typename T>
  T &ensureKindSlab(uint16_t slot, SlabPool<T> &pool) {
    assert(arena_.kindOf(slot) == K);
    return ensureSlab(props_[slot].kindSlab, pool);
  }

  EdgePropsAux &ensureEdgeAux(uint16_t slot) { return ensureSlab(props_[slot].edgeSlab, edgePool_); }
  DecorAux &ensureDecorAux(uint16_t slot) { return ensureSlab(props_[slot].decorSlab, decorPool_); }
  A11yAux &ensureA11yAux(uint16_t slot) { return ensureSlab(props_[slot].a11ySlab, a11yPool_); }
  ScrollState &ensureScrollState(uint16_t slot) { return ensureKindSlab<kScroll>(slot, scrollPool_); }
  InputState &ensureInputState(uint16_t slot) { return ensureKindSlab<kInput>(slot, inputPool_); }
  SwitchState &ensureSwitchState(uint16_t slot) { return ensureKindSlab<kSwitch>(slot, switchPool_); }
  SpinnerState &ensureSpinnerState(uint16_t slot) { return ensureKindSlab<kProgress>(slot, spinnerPool_); }
  ImageState &ensureImageState(uint16_t slot) { return ensureKindSlab<kImage>(slot, imagePool_); }
  ModalState &ensureModalState(uint16_t slot) { return ensureKindSlab<kModal>(slot, modalPool_); }
  ListState &ensureListState(uint16_t slot) { return ensureKindSlab<kList>(slot, listPool_); }
  SwipeState &ensureSwipeState(uint16_t slot) { return ensureKindSlab<kSwipeRow>(slot, swipePool_); }
  BlurState &ensureBlurState(uint16_t slot) { return ensureKindSlab<kBlur>(slot, blurPool_); }
  PluginState &ensurePluginState(uint16_t slot) { return ensureKindSlab<kDirectPlugin>(slot, pluginPool_); }
  CanvasState &ensureCanvasState(uint16_t slot) { return ensureKindSlab<kCanvas>(slot, canvasPool_); }
  OverrideBucket &ensureOverrideBucket(uint16_t slot) { return ensureSlab(aux_[slot].overrideSlab, overridePool_); }
  void releaseSlotSlabs(uint16_t slot, Kind prevKind) noexcept;
  void cascadeReclaimTag(int32_t tag, bool inDestroySurface) noexcept;

  void ensureParallelCapacity(uint32_t cap);
  void initSlotStorage(uint16_t slot, Kind kind);
  void releaseSlotYogaAndAux(uint16_t slot, bool preserveCommittedChildren = false);
  YGNodeRef allocYgNode();
  void freeYgNode(YGNodeRef node);
  void drainYgNodePool();
  CoreStatus applyPropStream(
      uint16_t slot,
      const int32_t *ops,
      uint32_t opCount,
      const std::string *strings,
      uint32_t stringCount,
      bool isUnset);
  CoreStatus applySingleProp(
      uint16_t slot,
      int32_t propId,
      const int32_t *ops,
      uint32_t &cursor,
      uint32_t end,
      const std::string *strings,
      uint32_t stringCount,
      bool rtl);
  CoreStatus unsetSingleProp(uint16_t slot, int32_t propId, const int32_t *ops, uint32_t &cursor, uint32_t end);
  void syncYogaChildrenForSlot(uint16_t slot);
  void syncYogaBordersForRtl(uint16_t slot, bool rtl);
  void markSubtreeDirectionDirty(uint16_t rootSlot, bool surfaceRtl);
  bool resolveNodeRtl(uint16_t slot, bool surfaceRtl) const noexcept;
  bool isRtlScrollContent(uint16_t slot) const noexcept;
  float layoutLeftDp(uint16_t slot) const noexcept;
  float layoutTopDp(uint16_t slot) const noexcept;
  void enqueueDirtySlot(uint16_t slot);
  void markSurfaceStructuralDirty(uint8_t surfIdx) noexcept;
  void markSlotLayoutDirty(uint16_t slot);
  void recordPreparedTextSlot(uint16_t slot);
  void resetPreparedTextHandles(uint8_t surfIdxU8) noexcept;
  bool hasDirtyModalOnSurface(const SurfaceSlot *surf, bool configDirty) const noexcept;
  bool isSlotOrAncestorDisplayNone(uint16_t slot) const noexcept;
  bool isFixedBoxText(uint16_t slot) const noexcept;
  bool isDisplayNone(uint16_t slot) const noexcept;
  bool isRelayoutBoundary(uint16_t slot, uint16_t rootSlot, float scale) const noexcept;
  uint32_t findRelayoutBoundary(uint16_t slot, uint16_t rootSlot, float scale) const noexcept;
  void encodePropsForSlot(OutBatch &out, uint16_t slot, float scale, bool rtl, bool includeTextFragments = false, float fontScale = 1.f);
  void encodeStateForSlot(OutBatch &out, uint16_t slot, float scale, float fontScale, bool rtl) const;
  void ensurePreparedTextForSlot(uint16_t slot);
  CommittedLayout computeCommittedLayout(uint16_t slot, float scale) const noexcept;
  void encodeLayoutOp(OutBatch &out, int32_t tag, const CommittedLayout &lm) const;

  static YGSize yogaMeasureTrampoline(
      YGNodeConstRef node,
      float width,
      YGMeasureMode widthMode,
      float height,
      YGMeasureMode heightMode);

  void applyYogaAnimatedOp(YGNodeRef yg, const AnimatedLayoutOp &op) noexcept;
  void snapshotYogaBaseOp(YGNodeRef yg, int32_t propId, int32_t edge, int32_t &outUnit, float &outVal) const noexcept;
  void restoreAnimatedLayoutBase(uint16_t slot) noexcept;
  void reapplyAnimatedLayoutOverrides(uint16_t slot) noexcept;
  CoreStatus runAnimatedLayoutPass(uint16_t changedSlot, std::vector<int32_t> &outLayoutOps);

  DeterministicHostMeasurer defaultMeasurer_{};
  HostMeasurer *measurer_ = nullptr;
  YGConfigRef ygConfig_ = nullptr;
  NodeArena arena_{};
  StyleAtomPool atomPool_{};
  motion::GraphState *motionCore_ = nullptr;
  gesture::SpecStore *gestureCore_ = nullptr;

  std::vector<YGNodeRef> ygNodes_;
  std::vector<YGNodeRef> modalRootYg_;
  std::vector<YGNodeRef> ygNodePool_;
  std::vector<NodeProps> props_;
  std::vector<SlotAux> aux_;

  // Tier-2 companion slab pools (indexed by uint16_t handles on `NodeProps` / `SlotAux`).
  SlabPool<EdgePropsAux> edgePool_;
  SlabPool<DecorAux> decorPool_;
  SlabPool<A11yAux> a11yPool_;
  SlabPool<TextAux> textPool_;
  SlabPool<nav::NavSpec> navPool_;
  SlabPool<OverrideBucket> overridePool_;
  SlabPool<ScrollState> scrollPool_;
  SlabPool<InputState> inputPool_;
  SlabPool<SwitchState> switchPool_;
  SlabPool<SpinnerState> spinnerPool_;
  SlabPool<ImageState> imagePool_;
  SlabPool<ModalState> modalPool_;
  SlabPool<ListState> listPool_;
  SlabPool<SwipeState> swipePool_;
  SlabPool<BlurState> blurPool_;
  SlabPool<PluginState> pluginPool_;
  SlabPool<CanvasState> canvasPool_;
  struct PendingDelete {
    int32_t surfaceId = 0;
    uint16_t slot = 0;
  };
  std::vector<PendingDelete> pendingDeleteQueue_;
  std::vector<uint16_t> immediateReclaimedSlots_;
  uint32_t yogaAllocatedCount_ = 0;

  // Reusable scratch buffers for `commit()`.
  struct DfsFrame {
    uint16_t slot = 0;
    uint32_t depth = 0;
    bool underDisplayNone = false;
  };
  std::vector<uint16_t> scratchOrdered_;
  std::vector<DfsFrame> scratchStack_;
  std::vector<uint16_t> scratchKids_;
  std::vector<uint16_t> scratchNextChildren_;
  std::vector<uint16_t> scratchSurfaceDeletes_;
  std::vector<uint16_t> scratchNewChildren_;
  std::vector<int32_t> scratchSlotToNextIdx_;
  std::vector<uint8_t> scratchKeepOld_;

  // Surface config currently active during `YGNodeCalculateLayout` (JS thread only).
  bool emitPixels_ = true;
  float activeDensity_ = 1.f;
  float lastPointScaleFactor_ = 1.f;
  float activeFontScale_ = 1.f;
  bool activeRtl_ = false;
  bool surfaceLayoutConfigDirty_[kMaxSurfaces] = {};
  SurfaceDirtyState surfaceDirty_[kMaxSurfaces]{};
  uint32_t activeModalCount_ = 0;

  inline float wireScale() const noexcept { return emitPixels_ ? activeDensity_ : 1.f; }

  // Leaf-locked UI-thread overrides (lock level 0: never acquires any other lock or calls JNI).
  mutable std::mutex scrollMutex_;
  // Tag-matched UI-thread scroll offsets (`scrollOffsetTag_[slot] == tag` when valid, `0` when cleared).
  std::vector<int32_t> scrollOffsetTag_;
  std::vector<float> scrollOffsetX_;
  std::vector<float> scrollOffsetY_;
  // Tag-matched UI-thread animated transforms (`animTransformTag_[slot] == tag` when active, `0` when cleared).
  std::vector<int32_t> animTransformTag_;
  std::vector<float> animTxDp_;
  std::vector<float> animTyDp_;
  std::vector<float> animSx_;
  std::vector<float> animSy_;
  // Tag-matched UI-thread `EngineList` placed child positions (dp relative to `EngineList` origin).
  std::vector<int32_t> listPlacedTag_;
  std::vector<float> listPlacedXDp_;
  std::vector<float> listPlacedYDp_;

  CommitTelemetry telemetry_{};
  motion::MotionTelemetry publishedMotionTelemetry_{};
  bool hasPublishedMotionTelemetry_ = false;
  uint32_t pendingDecodeUs_ = 0u;
  uint32_t commitTextMeasures_ = 0u;
  uint32_t dstMutant_ = 0;
};

}  // namespace expo::sveltecore

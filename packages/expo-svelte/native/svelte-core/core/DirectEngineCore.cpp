#include "DirectEngineCore.h"

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstring>
#include <exception>
#include <limits>
#include <type_traits>

namespace expo::sveltecore {

namespace {

inline float bitsToFloat(int32_t bits) noexcept {
  float f = 0.f;
  std::memcpy(&f, &bits, sizeof(f));
  return f;
}

inline int32_t floatToBits(float f) noexcept {
  int32_t bits = 0;
  std::memcpy(&bits, &f, sizeof(bits));
  return bits;
}

inline float sanitizeFloat(float v) noexcept {
  return std::isfinite(v) ? v : 0.f;
}

inline int32_t canonicalFloatBits(float f) noexcept {
  if (std::isnan(f)) return 0x7FC00000;
  if (f == 0.f) return 0;  // normalize -0.0f -> +0.0f
  return floatToBits(f);
}

inline uint64_t fnv1aMix(uint64_t h, uint64_t v) noexcept {
  for (int i = 0; i < 8; ++i) {
    h ^= (v >> (i * 8)) & 0xFFu;
    h *= 0x00000100000001B3ULL;
  }
  return h;
}

inline YGEdge edgeFromCode(int32_t code) noexcept {
  switch (code) {
    case 0: return YGEdgeLeft;
    case 1: return YGEdgeTop;
    case 2: return YGEdgeRight;
    case 3: return YGEdgeBottom;
    case 4: return YGEdgeStart;
    case 5: return YGEdgeEnd;
    case 6: return YGEdgeHorizontal;
    case 7: return YGEdgeVertical;
    default: return YGEdgeAll;
  }
}

inline YGGutter gutterFromCode(int32_t code) noexcept {
  switch (code) {
    case 0: return YGGutterColumn;
    case 1: return YGGutterRow;
    default: return YGGutterAll;
  }
}

// Explicit wire-code -> Yoga enum mappers (immune to Yoga 2.x vs 3.x enum ordinal shifts such as YGJustifyAuto=0).
inline YGFlexDirection flexDirFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGFlexDirectionColumnReverse;
    case 2: return YGFlexDirectionRow;
    case 3: return YGFlexDirectionRowReverse;
    default: return YGFlexDirectionColumn;
  }
}

inline YGJustify justifyFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGJustifyCenter;
    case 2: return YGJustifyFlexEnd;
    case 3: return YGJustifySpaceBetween;
    case 4: return YGJustifySpaceAround;
    case 5: return YGJustifySpaceEvenly;
    default: return YGJustifyFlexStart;
  }
}

inline YGAlign alignFromCode(int32_t code) noexcept {
  switch (code) {
    case 0: return YGAlignAuto;
    case 1: return YGAlignFlexStart;
    case 2: return YGAlignCenter;
    case 3: return YGAlignFlexEnd;
    case 4: return YGAlignStretch;
    case 5: return YGAlignBaseline;
    case 6: return YGAlignSpaceBetween;
    case 7: return YGAlignSpaceAround;
    case 8: return YGAlignSpaceEvenly;
    default: return YGAlignAuto;
  }
}

inline YGWrap wrapFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGWrapWrap;
    case 2: return YGWrapWrapReverse;
    default: return YGWrapNoWrap;
  }
}

inline YGPositionType positionTypeFromCode(int32_t code) noexcept {
  switch (code) {
    case 0: return YGPositionTypeStatic;
    case 2: return YGPositionTypeAbsolute;
    default: return YGPositionTypeRelative;
  }
}

inline YGDisplay displayFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGDisplayNone;
    case 2: return YGDisplayContents;
    default: return YGDisplayFlex;
  }
}

inline int32_t wireCodeFromDisplay(YGDisplay d) noexcept {
  switch (d) {
    case YGDisplayNone: return 1;
    case YGDisplayContents: return 2;
    default: return 0;
  }
}

inline YGOverflow overflowFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGOverflowHidden;
    case 2: return YGOverflowScroll;
    default: return YGOverflowVisible;
  }
}

inline YGDirection directionFromCode(int32_t code) noexcept {
  switch (code) {
    case 1: return YGDirectionLTR;
    case 2: return YGDirectionRTL;
    default: return YGDirectionInherit;
  }
}

inline MeasureMode measureModeFromYg(YGMeasureMode mode) noexcept {
  switch (mode) {
    case YGMeasureModeExactly: return MeasureMode::Exactly;
    case YGMeasureModeAtMost: return MeasureMode::AtMost;
    default: return MeasureMode::Undefined;
  }
}

struct Records {
  OutBatch &batch;
  size_t countSlot;
  int32_t count = 0;

  explicit Records(OutBatch &b) : batch(b), countSlot(b.ops.size()) { b.putInt(0); }
  void begin(int32_t id) {
    batch.putInt(id);
    ++count;
  }
  void putInt(int32_t v) { batch.putInt(v); }
  void putFloat(float v) { batch.putFloat(v); }
  int32_t addString(const std::string &s) { return batch.addString(s); }
  void finish() { batch.ops[countSlot] = count; }
};

struct NavSinkAdapter {
  OutBatch &batch;
  void putInt(int32_t v) { batch.putInt(v); }
  void putFloat(float v) { batch.putFloat(v); }
  int32_t addString(const std::string &s) { return batch.addString(s); }
};

inline void optColorToBatch(OutBatch &b, bool set, int32_t argb) {
  b.putInt(set ? 1 : 0);
  b.putInt(set ? argb : 0);
}

inline float resolveEdgeFloat(
    const std::optional<float> &all,
    const std::optional<float> &phys,
    const std::optional<float> &logical) noexcept {
  if (logical.has_value()) return *logical;
  if (phys.has_value()) return *phys;
  if (all.has_value()) return *all;
  return 0.f;
}

inline void resolveBorderWidths(const EdgePropsAux *e, bool rtl, float out[4]) noexcept {
  if (!e) {
    out[0] = out[1] = out[2] = out[3] = 0.f;
    return;
  }
  auto l = e->borderL;
  auto r = e->borderR;
  auto st = e->borderStart;
  auto en = e->borderEnd;
  if (rtl) {
    expo::svelteengine::stylewire::turnLeftAndRight(l, r, st, en);
  }
  out[0] = resolveEdgeFloat(e->borderAll, l, rtl ? en : st);
  out[1] = e->borderT.value_or(e->borderAll.value_or(0.f));
  out[2] = resolveEdgeFloat(e->borderAll, r, rtl ? st : en);
  out[3] = e->borderB.value_or(e->borderAll.value_or(0.f));
}

inline void resolveBorderRadii(
    const NodeProps &p,
    const EdgePropsAux *e,
    bool rtl,
    float widthDp,
    float heightDp,
    float out[4]) noexcept {
  const float pctRef = (widthDp > 0.f && heightDp > 0.f)
      ? std::min(widthDp, heightDp)
      : (widthDp > 0.f ? widthDp : (heightDp > 0.f ? heightDp : 0.f));
  const float allDp = (p.radiusPercentMask & 1u) ? (p.radiusAll * 0.01f * pctRef) : p.radiusAll;
  if (!e) {
    out[0] = out[1] = out[2] = out[3] = allDp;
    return;
  }
  auto eval = [&](const std::optional<float> &opt, uint32_t bit) -> std::optional<float> {
    if (!opt.has_value()) return std::nullopt;
    const float v = *opt;
    return (p.radiusPercentMask & (1u << bit)) ? (v * 0.01f * pctRef) : v;
  };
  auto tl = eval(e->radiusTL, 1);
  auto tr = eval(e->radiusTR, 2);
  auto br = eval(e->radiusBR, 3);
  auto bl = eval(e->radiusBL, 4);
  auto ts = eval(e->radiusTS, 5);
  auto te = eval(e->radiusTE, 6);
  auto bs = eval(e->radiusBS, 7);
  auto be = eval(e->radiusBE, 8);
  if (rtl) {
    expo::svelteengine::stylewire::turnLeftAndRight(tl, tr, ts, te);
    expo::svelteengine::stylewire::turnLeftAndRight(bl, br, bs, be);
  }
  out[0] = (rtl ? te : ts).value_or(tl.value_or(allDp));
  out[1] = (rtl ? ts : te).value_or(tr.value_or(allDp));
  out[2] = (rtl ? bs : be).value_or(br.value_or(allDp));
  out[3] = (rtl ? be : bs).value_or(bl.value_or(allDp));
}

inline expo::svelteengine::stylewire::Sides resolveBorderSides(
    const NodeProps &p,
    const EdgePropsAux *e,
    bool rtl) noexcept {
  expo::svelteengine::stylewire::Sides sides;
  sides.style = p.borderStyle;
  if (!e) return sides;
  auto l = e->borderColorL;
  auto r = e->borderColorR;
  auto st = e->borderColorStart;
  auto en = e->borderColorEnd;
  if (rtl) {
    expo::svelteengine::stylewire::turnLeftAndRight(l, r, st, en);
  }
  const std::optional<int32_t> resolved[4] = {
      (rtl ? en : st).has_value() ? (rtl ? en : st) : (l.has_value() ? l : e->borderColorAll),
      e->borderColorT.has_value() ? e->borderColorT : e->borderColorAll,
      (rtl ? st : en).has_value() ? (rtl ? st : en) : (r.has_value() ? r : e->borderColorAll),
      e->borderColorB.has_value() ? e->borderColorB : e->borderColorAll,
  };
  for (int i = 0; i < 4; ++i) {
    sides.set[i] = resolved[i].has_value();
    sides.color[i] = sides.set[i] ? *resolved[i] : 0;
  }
  return sides;
}

inline bool readInt(const int32_t *cmds, uint32_t &cursor, uint32_t end, int32_t &out) noexcept {
  if (cursor >= end) return false;
  out = cmds[cursor++];
  return true;
}

inline bool readFloat(const int32_t *cmds, uint32_t &cursor, uint32_t end, float &out) noexcept {
  int32_t bits = 0;
  if (!readInt(cmds, cursor, end, bits)) return false;
  out = bitsToFloat(bits);
  return true;
}

inline bool readStringIdx(
    const int32_t *cmds,
    uint32_t &cursor,
    uint32_t end,
    const std::string *strings,
    uint32_t stringCount,
    bool &hasStr,
    std::string &out) {
  int32_t idx = -1;
  if (!readInt(cmds, cursor, end, idx)) return false;
  if (idx < 0) {
    hasStr = false;
    out.clear();
    return true;
  }
  if (static_cast<uint32_t>(idx) >= stringCount) return false;
  hasStr = true;
  out = strings[idx];
  return true;
}

inline bool readStringIdx(
    const int32_t *cmds,
    uint32_t &cursor,
    uint32_t end,
    const std::string *strings,
    uint32_t stringCount,
    std::string &out) {
  bool unused = false;
  return readStringIdx(cmds, cursor, end, strings, stringCount, unused, out);
}

void encodeTextRecords(
    Records &r,
    const ParagraphSpec &ts,
    int32_t slotTag,
    int32_t lastPreparedHandle,
    int32_t paraRtl,
    float scale,
    float fontScale,
    bool includeFragments) {
  OutBatch &out = r.batch;
  r.begin(kRecParagraph);
  out.putInt(ts.alignment);
  out.putInt(ts.maxLines);
  out.putInt(ts.ellipsize);
  const bool hasExtra = ts.breakStrategy != 1 || !ts.includeFontPadding || ts.hyphenation != 0 ||
      ts.adjustsFontSizeToFit || !std::isnan(ts.minimumFontSizePx) || ts.textAlignVertical != 0 || paraRtl != 0;
  if (hasExtra) {
    r.begin(kRecParagraphExtra);
    out.putInt(ts.breakStrategy);
    out.putInt(ts.includeFontPadding ? 1 : 0);
    out.putInt(ts.hyphenation);
    out.putInt(ts.adjustsFontSizeToFit ? 1 : 0);
    out.putFloat(ts.minimumFontSizePx);
    out.putInt(ts.textAlignVertical);
    out.putInt(paraRtl);
  }
  if (!includeFragments) return;
  for (const auto &f : ts.fragments) {
    const float mult = DeterministicHostMeasurer::effectiveFontScale(
        fontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
    r.begin(kRecFragment);
    out.putInt(out.addString(f.text));
    out.putFloat(sanitizeFloat(f.fontSizeDp * mult * scale));
    out.putInt(f.color);
    out.putInt(f.fontWeight);
    out.putInt(f.italic ? 1 : 0);
    out.putInt(f.fontFamily.empty() ? -1 : out.addString(f.fontFamily));
    out.putFloat(sanitizeFloat(f.letterSpacingDp * mult * scale));
    out.putFloat(sanitizeFloat(f.lineHeightDp * mult * scale));
    const bool hasFragExtra = f.flags != 0 || f.transform != 0 || f.backgroundColor != 0 ||
        !std::isnan(f.opacity) || f.shadowDxDp != 0.f || f.shadowDyDp != 0.f ||
        f.shadowRadiusDp != 0.f || f.shadowColor != 0 || f.fontVariant != 0;
    if (hasFragExtra) {
      r.begin(kRecFragmentExtra);
      out.putInt(f.flags);
      out.putInt(f.transform);
      out.putInt(f.backgroundColor);
      out.putFloat(f.opacity);
      out.putFloat(sanitizeFloat(f.shadowDxDp * scale));
      out.putFloat(sanitizeFloat(f.shadowDyDp * scale));
      out.putFloat(sanitizeFloat(f.shadowRadiusDp * scale));
      out.putInt(f.shadowColor);
      out.putInt(f.fontVariant);
    }
    a11y::encodeFragmentTarget(r, f.targetTag != 0 ? f.targetTag : slotTag, f.isLink);
  }
  if (lastPreparedHandle >= 0) {
    r.begin(kRecPreparedLayout);
    out.putInt(out.addPreparedObject(lastPreparedHandle));
  }
}

void appendForeignFrame(OutBatch &out, int32_t tag, const CommittedLayout &lm, float wScale, float density) {
  const float xWire = bitsToFloat(lm.xPxBits);
  const float yWire = bitsToFloat(lm.yPxBits);
  const float wWire = bitsToFloat(lm.wPxBits);
  const float hWire = bitsToFloat(lm.hPxBits);
  const float safeDensity = density > 0.f ? density : 1.f;
  if (wScale > 0.f && std::abs(wScale - safeDensity) < 1e-4f) {
    const int32_t rw = static_cast<int32_t>(std::floor(xWire + wWire + 0.5f) - std::floor(xWire + 0.5f));
    const int32_t rh = static_cast<int32_t>(std::floor(yWire + hWire + 0.5f) - std::floor(yWire + 0.5f));
    out.foreignFrames.push_back({tag, rw, rh, rw / safeDensity, rh / safeDensity});
  } else {
    const int32_t rw = static_cast<int32_t>(std::floor((xWire + wWire) * safeDensity + 0.5f) - std::floor(xWire * safeDensity + 0.5f));
    const int32_t rh = static_cast<int32_t>(std::floor((yWire + hWire) * safeDensity + 0.5f) - std::floor(yWire * safeDensity + 0.5f));
    out.foreignFrames.push_back({tag, rw, rh, wWire, hWire});
  }
}

}  // namespace

DirectEngineCore::DirectEngineCore(HostMeasurer *measurer)
    : measurer_(measurer ? measurer : &defaultMeasurer_) {
  ygConfig_ = YGConfigNew();
  assert(ygConfig_ != nullptr);
  // Store `this` once on YGConfig so every YGNode packs `slot + 1` in its context pointer (0 heap allocs).
  YGConfigSetContext(ygConfig_, this);
  // Match React Native classic Yoga behavior on Android.
  YGConfigSetErrata(ygConfig_, YGErrataClassic);
  YGConfigSetPointScaleFactor(ygConfig_, 1.0f);
  ensureParallelCapacity(arena_.capacity());
}

DirectEngineCore::~DirectEngineCore() {
  for (uint32_t s = 0; s < ygNodes_.size(); ++s) {
    if (ygNodes_[s] != nullptr) {
      YGNodeRemoveAllChildren(ygNodes_[s]);
    }
    if (modalRootYg_[s] != nullptr) {
      YGNodeRemoveAllChildren(modalRootYg_[s]);
    }
  }
  for (uint32_t s = 0; s < ygNodes_.size(); ++s) {
    if (ygNodes_[s] != nullptr) {
      YGNodeFree(ygNodes_[s]);
      ygNodes_[s] = nullptr;
      --yogaAllocatedCount_;
    }
    if (modalRootYg_[s] != nullptr) {
      YGNodeFree(modalRootYg_[s]);
      modalRootYg_[s] = nullptr;
      --yogaAllocatedCount_;
    }
  }
  assert(yogaAllocatedCount_ == 0 || dstMutant_ == 10);
  drainYgNodePool();
  if (ygConfig_ != nullptr) {
    YGConfigFree(ygConfig_);
    ygConfig_ = nullptr;
  }
}

YGNodeRef DirectEngineCore::allocYgNode() {
  YGNodeRef node = nullptr;
  if (!ygNodePool_.empty()) {
    node = ygNodePool_.back();
    ygNodePool_.pop_back();
    YGNodeReset(node);
  } else {
    node = YGNodeNewWithConfig(ygConfig_);
  }
  assert(node != nullptr);
  ++yogaAllocatedCount_;
  return node;
}

void DirectEngineCore::freeYgNode(YGNodeRef node) {
  if (!node) return;
  if (dstMutant_ == 10) return;  // Intentional leak mutant #10
  --yogaAllocatedCount_;
  constexpr size_t kMaxPooledYgNodes = 512;
  if (ygNodePool_.size() < kMaxPooledYgNodes) {
    YGNodeReset(node);
    ygNodePool_.push_back(node);
  } else {
    YGNodeFree(node);
  }
}

void DirectEngineCore::drainYgNodePool() {
  for (YGNodeRef n : ygNodePool_) {
    if (n) YGNodeFree(n);
  }
  ygNodePool_.clear();
}

EdgePropsAux &DirectEngineCore::ensureEdgeAux(uint16_t slot) {
  auto &idx = props_[slot].edgeSlab;
  if (idx == kNoSlab) idx = edgePool_.alloc();
  assert(idx != kNoSlab);
  return edgePool_.at(idx);
}

DecorAux &DirectEngineCore::ensureDecorAux(uint16_t slot) {
  auto &idx = props_[slot].decorSlab;
  if (idx == kNoSlab) idx = decorPool_.alloc();
  assert(idx != kNoSlab);
  return decorPool_.at(idx);
}

A11yAux &DirectEngineCore::ensureA11yAux(uint16_t slot) {
  auto &idx = props_[slot].a11ySlab;
  if (idx == kNoSlab) idx = a11yPool_.alloc();
  assert(idx != kNoSlab);
  return a11yPool_.at(idx);
}

ScrollState &DirectEngineCore::ensureScrollState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kScroll);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = scrollPool_.alloc();
  assert(idx != kNoSlab);
  return scrollPool_.at(idx);
}

InputState &DirectEngineCore::ensureInputState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kInput);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = inputPool_.alloc();
  assert(idx != kNoSlab);
  return inputPool_.at(idx);
}

SwitchState &DirectEngineCore::ensureSwitchState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kSwitch);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = switchPool_.alloc();
  assert(idx != kNoSlab);
  return switchPool_.at(idx);
}

SpinnerState &DirectEngineCore::ensureSpinnerState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kProgress);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = spinnerPool_.alloc();
  assert(idx != kNoSlab);
  return spinnerPool_.at(idx);
}

ImageState &DirectEngineCore::ensureImageState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kImage);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = imagePool_.alloc();
  assert(idx != kNoSlab);
  return imagePool_.at(idx);
}

ModalState &DirectEngineCore::ensureModalState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kModal);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = modalPool_.alloc();
  assert(idx != kNoSlab);
  return modalPool_.at(idx);
}

ListState &DirectEngineCore::ensureListState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kList);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = listPool_.alloc();
  assert(idx != kNoSlab);
  return listPool_.at(idx);
}

SwipeState &DirectEngineCore::ensureSwipeState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kSwipeRow);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = swipePool_.alloc();
  assert(idx != kNoSlab);
  return swipePool_.at(idx);
}

BlurState &DirectEngineCore::ensureBlurState(uint16_t slot) {
  assert(arena_.kindOf(slot) == kBlur);
  auto &idx = props_[slot].kindSlab;
  if (idx == kNoSlab) idx = blurPool_.alloc();
  assert(idx != kNoSlab);
  return blurPool_.at(idx);
}

DirectEngineCore::OverrideBucket &DirectEngineCore::ensureOverrideBucket(uint16_t slot) {
  auto &idx = aux_[slot].overrideSlab;
  if (idx == kNoSlab) idx = overridePool_.alloc();
  assert(idx != kNoSlab);
  return overridePool_.at(idx);
}

void DirectEngineCore::releaseSlotSlabs(uint16_t slot, Kind prevKind) noexcept {
  auto &p = props_[slot];
  auto &a = aux_[slot];
  const bool skipResetM20 = (dstMutant_ == 20);
  if (p.edgeSlab != kNoSlab) edgePool_.release(p.edgeSlab);
  if (p.decorSlab != kNoSlab) decorPool_.release(p.decorSlab, skipResetM20);
  if (p.a11ySlab != kNoSlab) a11yPool_.release(p.a11ySlab);
  if (p.kindSlab != kNoSlab) {
    switch (prevKind) {
      case kScroll: scrollPool_.release(p.kindSlab); break;
      case kInput: inputPool_.release(p.kindSlab); break;
      case kSwitch: switchPool_.release(p.kindSlab); break;
      case kProgress: spinnerPool_.release(p.kindSlab); break;
      case kImage: imagePool_.release(p.kindSlab); break;
      case kModal: modalPool_.release(p.kindSlab); break;
      case kList: listPool_.release(p.kindSlab, skipResetM20); break;
      case kSwipeRow: swipePool_.release(p.kindSlab); break;
      case kBlur: blurPool_.release(p.kindSlab); break;
      default:
        assert(false && "Unexpected kindSlab on non-kind slot");
        p.kindSlab = kNoSlab;
        break;
    }
  }
  if (a.textSlab != kNoSlab) textPool_.release(a.textSlab);
  if (a.navSlab != kNoSlab) navPool_.release(a.navSlab);
  if (a.overrideSlab != kNoSlab) overridePool_.release(a.overrideSlab);
}

void DirectEngineCore::cascadeReclaimTag(int32_t tag, bool inDestroySurface) noexcept {
  if (tag == 0) return;
  if (motionCore_ != nullptr) {
    motionCore_->releaseOwnedByTag(tag);
  }
  if (gestureCore_ != nullptr && !(inDestroySurface && dstMutant_ == 22)) {
    gestureCore_->detachTag(tag);
  }
}

void DirectEngineCore::ensureParallelCapacity(uint32_t cap) {
  if (ygNodes_.size() >= cap) return;
  ygNodes_.resize(cap, nullptr);
  modalRootYg_.resize(cap, nullptr);
  props_.resize(cap);
  aux_.resize(cap);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  scrollOffsetTag_.resize(cap, 0);
  scrollOffsetX_.resize(cap, 0.f);
  scrollOffsetY_.resize(cap, 0.f);
  animTransformTag_.resize(cap, 0);
  animTxDp_.resize(cap, 0.f);
  animTyDp_.resize(cap, 0.f);
  animSx_.resize(cap, 1.f);
  animSy_.resize(cap, 1.f);
  listPlacedTag_.resize(cap, 0);
  listPlacedXDp_.resize(cap, 0.f);
  listPlacedYDp_.resize(cap, 0.f);
}

void DirectEngineCore::initSlotStorage(uint16_t slot, Kind kind) {
  ensureParallelCapacity(arena_.capacity());
  assert(ygNodes_[slot] == nullptr);
  assert(modalRootYg_[slot] == nullptr);
  assert(props_[slot].kindSlab == kNoSlab);
  assert(props_[slot].edgeSlab == kNoSlab);
  assert(props_[slot].decorSlab == kNoSlab);
  assert(props_[slot].a11ySlab == kNoSlab);
  assert(aux_[slot].textSlab == kNoSlab);
  assert(aux_[slot].navSlab == kNoSlab);
  assert(aux_[slot].overrideSlab == kNoSlab);

  props_[slot] = NodeProps{};
  auto &a = aux_[slot];
  a.propsDirty = true;
  a.stateDirty = kindHasState(kind);
  a.childrenDirty = false;
  a.createdOnWire = false;
  a.insertedOnWire = false;
  a.pendingDeleteOnWire = false;
  a.emittedMask = 0;
  a.committedParent = kNoSlot;
  a.committedChildren.clear();
  a.committedLayout = CommittedLayout{};
  a.lastPreparedHandle = -1;
  {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    if (slot < scrollOffsetTag_.size()) scrollOffsetTag_[slot] = 0;
    if (slot < animTransformTag_.size()) animTransformTag_[slot] = 0;
    if (slot < listPlacedTag_.size()) listPlacedTag_[slot] = 0;
  }

  YGNodeRef node = allocYgNode();
  ygNodes_[slot] = node;
  // Pointer-packed slot index (`slot + 1` so slot 0 is non-null); `this` lives on `ygConfig_`.
  YGNodeSetContext(node, reinterpret_cast<void *>(static_cast<uintptr_t>(slot) + 1u));

  if (kind == kText || kind == kInput || kind == kSwitch || kind == kProgress || kind == kImage || kind == kForeign) {
    YGNodeSetMeasureFunc(node, &DirectEngineCore::yogaMeasureTrampoline);
  }
  if (kind == kImage) {
    YGNodeSetMinContentWidth(node, 0.f);
    YGNodeSetMinContentHeight(node, 0.f);
  }
  if (kind == kScroll) {
    YGNodeStyleSetOverflow(node, YGOverflowScroll);
    YGNodeSetMinContentWidth(node, 0.f);
    YGNodeSetMinContentHeight(node, 0.f);
    std::lock_guard<std::mutex> lock(scrollMutex_);
    scrollOffsetTag_[slot] = 0;
    scrollOffsetX_[slot] = 0.f;
    scrollOffsetY_[slot] = 0.f;
  }
  if (kind == kList) {
    YGNodeStyleSetOverflow(node, YGOverflowHidden);
    YGNodeSetMinContentWidth(node, 0.f);
    YGNodeSetMinContentHeight(node, 0.f);
    std::lock_guard<std::mutex> lock(scrollMutex_);
    scrollOffsetTag_[slot] = 0;
    scrollOffsetX_[slot] = 0.f;
    scrollOffsetY_[slot] = 0.f;
  }
  if (kind == kModal) {
    // Modal placeholder sits at 0x0 in main tree; its children live in a detached modal Yoga root.
    YGNodeStyleSetWidth(node, 0.f);
    YGNodeStyleSetHeight(node, 0.f);
    YGNodeRef modalRoot = allocYgNode();
    modalRootYg_[slot] = modalRoot;
    ++activeModalCount_;
    arena_.setAuxBit(slot, kAuxModalRoot);
  }
  if (kind == kForeign) {
    arena_.setAuxBit(slot, kAuxForeign);
  }
}

void DirectEngineCore::releaseSlotYogaAndAux(uint16_t slot, bool preserveCommittedChildren) {
  if (ygNodes_[slot] != nullptr) {
    if (YGNodeRef parentYg = YGNodeGetParent(ygNodes_[slot])) {
      YGNodeRemoveChild(parentYg, ygNodes_[slot]);
    }
    YGNodeRemoveAllChildren(ygNodes_[slot]);
    freeYgNode(ygNodes_[slot]);
    ygNodes_[slot] = nullptr;
  }
  if (modalRootYg_[slot] != nullptr) {
    YGNodeRemoveAllChildren(modalRootYg_[slot]);
    freeYgNode(modalRootYg_[slot]);
    modalRootYg_[slot] = nullptr;
    assert(activeModalCount_ > 0);
    --activeModalCount_;
  }
  releaseSlotSlabs(slot, arena_.kindOf(slot));
  {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    if (slot < scrollOffsetTag_.size()) scrollOffsetTag_[slot] = 0;
    if (slot < animTransformTag_.size()) animTransformTag_[slot] = 0;
    if (slot < listPlacedTag_.size()) listPlacedTag_[slot] = 0;
  }
  props_[slot] = NodeProps{};
  if (!preserveCommittedChildren) {
    aux_[slot].committedChildren.clear();
  }
  aux_[slot].committedParent = kNoSlot;
  aux_[slot].committedLayout = CommittedLayout{};
  aux_[slot].createdOnWire = false;
  aux_[slot].insertedOnWire = false;
  aux_[slot].pendingDeleteOnWire = false;
  aux_[slot].lastPreparedHandle = -1;
}

YGSize DirectEngineCore::yogaMeasureTrampoline(
    YGNodeConstRef node,
    float width,
    YGMeasureMode widthMode,
    float height,
    YGMeasureMode heightMode) {
  const uintptr_t packedSlot = reinterpret_cast<uintptr_t>(YGNodeGetContext(node));
  if (packedSlot == 0u) return YGSize{0.f, 0.f};
  const YGConfigConstRef cfg = YGNodeGetConfig(const_cast<YGNodeRef>(node));
  auto *corePtr = static_cast<DirectEngineCore *>(cfg ? YGConfigGetContext(cfg) : nullptr);
  if (!corePtr) return YGSize{0.f, 0.f};
  DirectEngineCore &core = *corePtr;
  const uint16_t slot = static_cast<uint16_t>(packedSlot - 1u);
  const Kind kind = core.arena_.kindOf(slot);
  const MeasureMode wm = measureModeFromYg(widthMode);
  const MeasureMode hm = measureModeFromYg(heightMode);
  MeasureResult res{};

  switch (kind) {
    case kText: {
      const uint16_t tsIdx = core.aux_[slot].textSlab;
      if (tsIdx != kNoSlab) {
        const bool nodeRtl = core.resolveNodeRtl(slot, core.activeRtl_);
        res = core.measurer_->measureText(
            core.textPool_.at(tsIdx).spec, width, wm, height, hm, core.activeDensity_, core.activeFontScale_, nodeRtl);
        core.aux_[slot].lastPreparedHandle = res.preparedObjectIndex;
      }
      break;
    }
    case kInput: {
      static const InputState kDefaultInput{};
      const uint16_t kIdx = core.props_[slot].kindSlab;
      const InputState &inp = kIdx != kNoSlab ? core.inputPool_.at(kIdx) : kDefaultInput;
      InputMeasureSpec req;
      req.text = inp.text;
      req.placeholder = inp.placeholder;
      req.fontSizeDp = inp.fontSizeDp;
      req.lineHeightDp = inp.lineHeightDp;
      req.multiline = inp.multiline;
      req.allowFontScaling = inp.allowFontScaling;
      req.maxFontSizeMultiplier = inp.maxFontSizeMultiplier;
      req.includeFontPadding = inp.includeFontPadding;
      res = core.measurer_->measureInput(req, width, wm, height, hm, core.activeDensity_, core.activeFontScale_);
      break;
    }
    case kSwitch:
      res = core.measurer_->measureIntrinsicView(kSwitch, 0, core.activeDensity_);
      break;
    case kProgress: {
      const uint16_t kIdx = core.props_[slot].kindSlab;
      const int32_t styleCode = kIdx != kNoSlab ? core.spinnerPool_.at(kIdx).styleCode : 0;
      res = core.measurer_->measureIntrinsicView(kProgress, styleCode, core.activeDensity_);
      break;
    }
    case kImage: {
      const uint16_t kIdx = core.props_[slot].kindSlab;
      const float imgW = kIdx != kNoSlab ? core.imagePool_.at(kIdx).widthDp : 0.f;
      const float imgH = kIdx != kNoSlab ? core.imagePool_.at(kIdx).heightDp : 0.f;
      res.widthDp = wm == MeasureMode::Exactly ? width : imgW;
      res.heightDp = hm == MeasureMode::Exactly ? height : imgH;
      break;
    }
    case kForeign: {
      const auto &p = core.props_[slot];
      if (p.hasExplicitWidth() && p.hasExplicitHeight()) {
        res.widthDp = wm == MeasureMode::Undefined ? 0.f : width;
        res.heightDp = hm == MeasureMode::Undefined ? 0.f : height;
      } else {
        res = core.measurer_->measureForeign(core.arena_.tagOf(slot), width, wm, height, hm);
      }
      break;
    }
    default:
      break;
  }
  return YGSize{sanitizeFloat(res.widthDp), sanitizeFloat(res.heightDp)};
}

CoreStatus DirectEngineCore::createSurface(
    int32_t surfaceId,
    float widthDp,
    float heightDp,
    float density,
    float fontScale,
    bool rtl) {
  uint32_t idx = 0;
  const CoreStatus st = arena_.createSurface(surfaceId, widthDp, heightDp, density, fontScale, rtl, idx);
  if (st == CoreStatus::Ok && idx < kMaxSurfaces) surfaceLayoutConfigDirty_[idx] = true;
  return st;
}

CoreStatus DirectEngineCore::setSurfaceConfig(
    int32_t surfaceId,
    float widthDp,
    float heightDp,
    float density,
    float fontScale,
    bool rtl) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));
  const bool densityChanged = density > 0.f && surf->density != density;
  const bool fontScaleChanged = fontScale > 0.f && surf->fontScale != fontScale;
  const bool rtlChanged = surf->rtl != rtl;
  surf->widthDp = widthDp;
  surf->heightDp = heightDp;
  if (density > 0.f) surf->density = density;
  if (fontScale > 0.f) surf->fontScale = fontScale;
  surf->rtl = rtl;
  surfaceLayoutConfigDirty_[idx] = true;

  // Broadcast config invalidations across all surface nodes so Yoga re-measures leaf text/inputs
  // and re-encodes RTL borders and colors.
  uint32_t hops = 0;
  for (uint32_t s = surf->headSlot; s != kNoSlot && hops < arena_.capacity(); s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
    const uint16_t slot = static_cast<uint16_t>(s);
    const Kind k = arena_.kindOf(slot);
    if (densityChanged || rtlChanged) {
      aux_[slot].propsDirty = true;
      if (k == kText) aux_[slot].stateDirty = true;
    }
    if (fontScaleChanged) {
      // Dynamic Type / fontScale transitions must re-emit prepared text layouts and input props
      // so persistent mounted chrome never retains stale scaled CoreText/StaticLayout glyphs.
      if (k == kText) aux_[slot].stateDirty = true;
      else if (k == kInput) aux_[slot].propsDirty = true;
    }
    if ((densityChanged || fontScaleChanged) && dstMutant_ != 8) {
      if (ygNodes_[slot] != nullptr && YGNodeHasMeasureFunc(ygNodes_[slot])) {
        YGNodeMarkDirty(ygNodes_[slot]);
      }
    }
    if (rtlChanged && dstMutant_ != 4 && ygNodes_[slot] != nullptr) {
      syncYogaBordersForRtl(slot, rtl);
      if (YGNodeHasMeasureFunc(ygNodes_[slot])) YGNodeMarkDirty(ygNodes_[slot]);
    }
  }
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::destroySurface(int32_t surfaceId, OutBatch *outBatch) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));
  if (outBatch) {
    outBatch->clear();
    outBatch->surfaceId = surfaceId;
  }

  auto &toTearDown = scratchOrdered_;
  toTearDown.clear();
  uint32_t hops = 0;
  for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity(); s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
    toTearDown.push_back(static_cast<uint16_t>(s));
  }
  // Detach the committed root child from the surface host strictly BEFORE emitting kOpDelete
  // (SPEC.md: REMOVE for the root of a deleted subtree, then DELETE for every node). Without
  // this OP_REMOVE, Android's persistent EngineRoot retains the dead view hierarchy across
  // Activity finish/relaunch and stacks it above the new surface, swallowing all touches.
  if (outBatch && surf->rootSlot != kNoSlot) {
    const uint16_t rootSlot = static_cast<uint16_t>(surf->rootSlot);
    if (aux_[rootSlot].insertedOnWire && aux_[rootSlot].createdOnWire) {
      outBatch->putInt(kOpRemove);
      outBatch->putInt(surfaceId);
      outBatch->putInt(arena_.tagOf(rootSlot));
      outBatch->putInt(0);
      aux_[rootSlot].insertedOnWire = false;
    }
  }

  for (uint16_t slot : toTearDown) {
    const int32_t tag = arena_.tagOf(slot);
    const bool emitDel = aux_[slot].createdOnWire;
    if (outBatch && emitDel) {
      outBatch->putInt(kOpDelete);
      outBatch->putInt(tag);
    }
    releaseSlotYogaAndAux(slot);
    cascadeReclaimTag(tag, /*inDestroySurface=*/true);
    const CoreStatus st = arena_.transitionToPendingReclaim(slot);
    assert(st == CoreStatus::Ok);
    (void)st;
    if (!outBatch || !emitDel) {
      const CoreStatus r = arena_.reclaimSlot(slot);
      assert(r == CoreStatus::Ok);
      (void)r;
    }
  }
  // Drain any already-pending deletes belonging to this surface so slots never strand in PendingReclaim
  // and live views on the surface are cleaned up when `outBatch` is emitted.
  {
    scratchRemainingDeletes_.clear();
    for (const auto &pd : pendingDeleteQueue_) {
      if (pd.surfaceId == surfaceId) {
        const int32_t tag = arena_.tagOf(pd.slot);
        const bool pendingOnWire = aux_[pd.slot].pendingDeleteOnWire;
        aux_[pd.slot].committedChildren.clear();
        aux_[pd.slot].pendingDeleteOnWire = false;
        cascadeReclaimTag(tag, /*inDestroySurface=*/true);
        if (outBatch && pendingOnWire) {
          outBatch->putInt(kOpDelete);
          outBatch->putInt(tag);
        } else if (arena_.stateOf(pd.slot) == SlotState::PendingReclaim) {
          const CoreStatus r = arena_.reclaimSlot(pd.slot);
          assert(r == CoreStatus::Ok);
          (void)r;
        }
      } else {
        scratchRemainingDeletes_.push_back(pd);
      }
    }
    pendingDeleteQueue_.swap(scratchRemainingDeletes_);
  }
  if (outBatch) outBatch->putInt(kOpEnd);
  arena_.deactivateSurface(static_cast<uint32_t>(idx));
  surfaceLayoutConfigDirty_[idx] = false;
  if (arena_.liveCount() == 0) drainYgNodePool();
  return CoreStatus::Ok;
}

void DirectEngineCore::resetAll() noexcept {
  const uint32_t cap = arena_.capacity();
  // Pass 1: detach all Yoga children before freeing so no node holds a dangling parent/child ref.
  for (uint32_t s = 0; s < cap; ++s) {
    if (s < ygNodes_.size() && ygNodes_[s] != nullptr) {
      YGNodeRemoveAllChildren(ygNodes_[s]);
    }
    if (s < modalRootYg_.size() && modalRootYg_[s] != nullptr) {
      YGNodeRemoveAllChildren(modalRootYg_[s]);
    }
  }
  // Pass 2: free Yoga nodes and wipe per-slot storage.
  for (uint32_t s = 0; s < cap; ++s) {
    if (s < ygNodes_.size() && ygNodes_[s] != nullptr) {
      freeYgNode(ygNodes_[s]);
      ygNodes_[s] = nullptr;
    }
    if (s < modalRootYg_.size() && modalRootYg_[s] != nullptr) {
      freeYgNode(modalRootYg_[s]);
      modalRootYg_[s] = nullptr;
    }
    if (s < aux_.size()) {
      aux_[s] = SlotAux{};
    }
    if (s < props_.size()) {
      props_[s] = NodeProps{};
    }
  }
  edgePool_.resetAll();
  decorPool_.resetAll();
  a11yPool_.resetAll();
  textPool_.resetAll();
  navPool_.resetAll();
  overridePool_.resetAll();
  scrollPool_.resetAll();
  inputPool_.resetAll();
  switchPool_.resetAll();
  spinnerPool_.resetAll();
  imagePool_.resetAll();
  modalPool_.resetAll();
  listPool_.resetAll();
  swipePool_.resetAll();
  blurPool_.resetAll();
  if (motionCore_ != nullptr) motionCore_->clear();
  if (gestureCore_ != nullptr) gestureCore_->clear();
  {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    for (int32_t &t : scrollOffsetTag_) t = 0;
    for (int32_t &t : animTransformTag_) t = 0;
    for (int32_t &t : listPlacedTag_) t = 0;
  }
  pendingDeleteQueue_.clear();
  atomPool_.clear();
  for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
    surfaceLayoutConfigDirty_[i] = false;
  }
  activeModalCount_ = 0;
  arena_.resetAll();
  drainYgNodePool();
  assertInvariants();
}

AllocResult DirectEngineCore::createNode(int32_t surfaceId, Kind kind) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return {CoreStatus::SurfaceNotFound, {}};
  AllocResult res = arena_.allocateSlot(static_cast<uint8_t>(idx), kind);
  if (res.status != CoreStatus::Ok) return res;
  initSlotStorage(res.handle.slot, kind);
  return res;
}

CoreStatus DirectEngineCore::createNodeAt(int32_t surfaceId, int32_t tag, uint32_t fullGen, Kind kind) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  const CoreStatus st = arena_.createAtHandle(static_cast<uint8_t>(idx), tag, fullGen, kind);
  if (st != CoreStatus::Ok) return st;
  initSlotStorage(slotOfTag(tag), kind);
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::deleteNode(int32_t tag, uint32_t fullGen) {
  uint16_t slot = 0;
  const bool ok = fullGen == 0 ? arena_.resolveTag(tag, slot) : arena_.resolveHandle(tag, fullGen, slot);
  if (!ok) return CoreStatus::StaleGeneration;

  // If this node was the surface root, clear `rootSlot`.
  const uint8_t surfIdx = arena_.surfaceIdxOf(slot);
  int32_t ownerSid = -1;
  if (auto *surf = arena_.surfaceAt(surfIdx)) {
    ownerSid = surf->surfaceId;
    if (surf->rootSlot == slot) surf->rootSlot = kNoSlot;
  }

  // Mark old parent's children dirty so `OP_REMOVE` is emitted strictly before `OP_DELETE`.
  const uint32_t oldParent = arena_.parentOf(slot);
  if (oldParent != kNoSlot && oldParent < aux_.size()) {
    aux_[oldParent].childrenDirty = true;
  }
  const uint32_t committedParent = aux_[slot].committedParent;
  if (committedParent != kNoSlot && committedParent < aux_.size()) {
    aux_[committedParent].childrenDirty = true;
  }

  const bool wasCreatedOnWire = aux_[slot].createdOnWire;
  // Preserve `committedChildren` until `commit(ownerSid)` emits `OP_REMOVE(this, child)`
  // BEFORE any `OP_INSERT` (reparented children) and BEFORE `OP_DELETE(this)`.
  releaseSlotYogaAndAux(slot, /*preserveCommittedChildren=*/wasCreatedOnWire);
  const CoreStatus st = arena_.transitionToPendingReclaim(slot);
  if (st != CoreStatus::Ok) return st;

  if (wasCreatedOnWire) {
    aux_[slot].pendingDeleteOnWire = true;
    pendingDeleteQueue_.push_back({ownerSid, slot});
    // Mutant M21: prematurely release owned MotionNode while view may still be EXITING.
    if (dstMutant_ == 21 && motionCore_ != nullptr) {
      motionCore_->releaseOwnedByTag(tag);
    }
  } else {
    // Deleted before ever committed to native: safe to cascade & immediately return to FIFO freeList.
    cascadeReclaimTag(tag, /*inDestroySurface=*/false);
    const CoreStatus r = arena_.reclaimSlot(slot);
    assert(r == CoreStatus::Ok);
    (void)r;
  }
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setSurfaceRoot(int32_t surfaceId, int32_t rootTag) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));
  if (rootTag == 0) {
    surf->rootSlot = kNoSlot;
    return CoreStatus::Ok;
  }
  uint16_t slot = 0;
  if (!arena_.resolveTag(rootTag, slot)) return CoreStatus::StaleGeneration;
  if (arena_.surfaceIdxOf(slot) != static_cast<uint8_t>(idx)) return CoreStatus::InvalidStateTransition;
  surf->rootSlot = slot;
  const CoreStatus st = arena_.transitionToLive(slot);
  if (st != CoreStatus::Ok) return st;
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setChildren(int32_t parentTag, const int32_t *childTags, uint32_t count) {
  uint16_t parentSlot = 0;
  if (!arena_.resolveTag(parentTag, parentSlot)) return CoreStatus::StaleGeneration;
  if (count > kMaxSlots) return CoreStatus::CapacityExceeded;

  // Validate all incoming child tags first (fail-closed, zero partial tree corruption).
  scratchNewChildren_.clear();
  scratchNewChildren_.reserve(count);
  for (uint32_t i = 0; i < count; ++i) {
    uint16_t childSlot = 0;
    if (!arena_.resolveTag(childTags[i], childSlot)) return CoreStatus::StaleGeneration;
    if (childSlot == parentSlot) return CoreStatus::InvalidStateTransition;
    scratchNewChildren_.push_back(childSlot);
  }

  // O(1) single head-to-tail or tail-to-head list-scroll rotation avoids unlinking all N children.
  if (count >= 2 && arena_.childCountOf(parentSlot) == count) {
    const uint32_t oldFirst = arena_.firstChildOf(parentSlot);
    if (oldFirst == scratchNewChildren_[count - 1]) {
      bool match = true;
      uint32_t cur = arena_.nextSiblingOf(static_cast<uint16_t>(oldFirst));
      for (uint32_t i = 0; i + 1 < count; ++i) {
        if (cur != scratchNewChildren_[i]) { match = false; break; }
        cur = arena_.nextSiblingOf(static_cast<uint16_t>(cur));
      }
      if (match && cur == kNoSlot) {
        const uint16_t moved = static_cast<uint16_t>(oldFirst);
        const CoreStatus st = arena_.appendChild(parentSlot, moved);
        if (st != CoreStatus::Ok) return st;
        aux_[parentSlot].childrenDirty = true;
        syncYogaChildrenForSlot(parentSlot);
        return CoreStatus::Ok;
      }
    } else if (oldFirst == scratchNewChildren_[1]) {
      bool match = true;
      uint32_t cur = oldFirst;
      for (uint32_t i = 1; i < count; ++i) {
        if (cur != scratchNewChildren_[i]) { match = false; break; }
        cur = arena_.nextSiblingOf(static_cast<uint16_t>(cur));
      }
      if (match && cur == scratchNewChildren_[0] && arena_.nextSiblingOf(static_cast<uint16_t>(cur)) == kNoSlot) {
        const uint16_t moved = static_cast<uint16_t>(cur);
        const CoreStatus st = arena_.prependChild(parentSlot, moved);
        if (st != CoreStatus::Ok) return st;
        aux_[parentSlot].childrenDirty = true;
        syncYogaChildrenForSlot(parentSlot);
        return CoreStatus::Ok;
      }
    }
  }

  // Detach existing logical children of `parentSlot`.
  uint32_t cur = arena_.firstChildOf(parentSlot);
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= arena_.capacity()) {
    const uint32_t next = arena_.nextSiblingOf(static_cast<uint16_t>(cur));
    arena_.unlinkFromParent(static_cast<uint16_t>(cur));
    cur = next;
    ++hops;
  }

  // Attach new children in exact order (marking any previous parent dirty for move/reparent).
  for (uint16_t childSlot : scratchNewChildren_) {
    const uint32_t prevParent = arena_.parentOf(childSlot);
    if (prevParent != kNoSlot && prevParent != parentSlot && prevParent < aux_.size()) {
      aux_[prevParent].childrenDirty = true;
    }
    const CoreStatus st = arena_.appendChild(parentSlot, childSlot);
    if (st != CoreStatus::Ok) return st;
    if (arena_.stateOf(childSlot) == SlotState::Allocated) {
      const CoreStatus liveSt = arena_.transitionToLive(childSlot);
      if (liveSt != CoreStatus::Ok) return liveSt;
    }
  }
  aux_[parentSlot].childrenDirty = true;
  syncYogaChildrenForSlot(parentSlot);
  return CoreStatus::Ok;
}

void DirectEngineCore::syncYogaChildrenForSlot(uint16_t slot) {
  YGNodeRef container = arena_.kindOf(slot) == kModal ? modalRootYg_[slot] : ygNodes_[slot];
  if (!container) return;
  // Leaf-measured nodes cannot own Yoga children (Yoga asserts on measure func with children).
  if (YGNodeHasMeasureFunc(container)) return;

  // Single head-to-tail or tail-to-head list scroll rotation avoids tearing down all N Yoga children.
  const size_t oldN = YGNodeGetChildCount(container);
  scratchKids_.clear();
  for (uint32_t ch = arena_.firstChildOf(slot); ch != kNoSlot && scratchKids_.size() < arena_.capacity();
       ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
    if (ygNodes_[ch]) scratchKids_.push_back(static_cast<uint16_t>(ch));
  }
  const size_t newN = scratchKids_.size();
  if (oldN >= 2 && oldN == newN) {
    if (YGNodeGetChild(container, 0) == ygNodes_[scratchKids_[newN - 1]]) {
      bool match = true;
      for (size_t i = 0; i + 1 < newN; ++i) {
        if (YGNodeGetChild(container, i + 1) != ygNodes_[scratchKids_[i]]) { match = false; break; }
      }
      if (match) {
        YGNodeRef moved = ygNodes_[scratchKids_[newN - 1]];
        YGNodeRemoveChild(container, moved);
        YGNodeInsertChild(container, moved, newN - 1);
        return;
      }
    } else if (YGNodeGetChild(container, oldN - 1) == ygNodes_[scratchKids_[0]]) {
      bool match = true;
      for (size_t i = 1; i < newN; ++i) {
        if (YGNodeGetChild(container, i - 1) != ygNodes_[scratchKids_[i]]) { match = false; break; }
      }
      if (match) {
        YGNodeRef moved = ygNodes_[scratchKids_[0]];
        YGNodeRemoveChild(container, moved);
        YGNodeInsertChild(container, moved, 0);
        return;
      }
    }
  }

  YGNodeRemoveAllChildren(container);
  for (size_t i = 0; i < newN; ++i) {
    YGNodeRef childYg = ygNodes_[scratchKids_[i]];
    if (YGNodeRef oldP = YGNodeGetParent(childYg)) {
      YGNodeRemoveChild(oldP, childYg);
    }
    YGNodeInsertChild(container, childYg, i);
  }
}

void DirectEngineCore::syncYogaBordersForRtl(uint16_t slot, bool rtl) {
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return;
  float widths[4] = {};
  const EdgePropsAux *e = props_[slot].edgeSlab != kNoSlab ? &edgePool_.at(props_[slot].edgeSlab) : nullptr;
  resolveBorderWidths(e, rtl, widths);
  YGNodeStyleSetBorder(yg, YGEdgeLeft, widths[0]);
  YGNodeStyleSetBorder(yg, YGEdgeTop, widths[1]);
  YGNodeStyleSetBorder(yg, YGEdgeRight, widths[2]);
  YGNodeStyleSetBorder(yg, YGEdgeBottom, widths[3]);
}

CoreStatus DirectEngineCore::applyAtom(int32_t tag, uint32_t atomId) {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (!atomPool_.hasAtom(atomId)) return CoreStatus::InvalidOpcode;
  const AtomSpan &span = atomPool_.spanOf(atomId);
  const auto &strings = atomPool_.strings();
  return applyPropStream(
      slot,
      atomPool_.opsData() + span.offset,
      span.length,
      strings.data(),
      static_cast<uint32_t>(strings.size()),
      false);
}

CoreStatus DirectEngineCore::setTextParagraph(int32_t tag, ParagraphSpec spec) {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (arena_.kindOf(slot) != kText) return CoreStatus::InvalidKind;
  if (spec.fragments.size() > kMaxTextFragmentsPerNode) return CoreStatus::CapacityExceeded;

  bool paraPropsChanged = aux_[slot].textSlab == kNoSlab;
  if (!paraPropsChanged) {
    const ParagraphSpec &prev = textPool_.at(aux_[slot].textSlab).spec;
    paraPropsChanged =
        prev.alignment != spec.alignment ||
        prev.maxLines != spec.maxLines ||
        prev.ellipsize != spec.ellipsize ||
        prev.breakStrategy != spec.breakStrategy ||
        prev.includeFontPadding != spec.includeFontPadding ||
        prev.hyphenation != spec.hyphenation ||
        prev.adjustsFontSizeToFit != spec.adjustsFontSizeToFit ||
        floatToBits(prev.minimumFontSizePx) != floatToBits(spec.minimumFontSizePx) ||
        prev.textAlignVertical != spec.textAlignVertical ||
        prev.baseWritingDirection != spec.baseWritingDirection;
  }

  if (aux_[slot].textSlab == kNoSlab) aux_[slot].textSlab = textPool_.alloc();
  assert(aux_[slot].textSlab != kNoSlab);
  textPool_.at(aux_[slot].textSlab).spec = std::move(spec);
  arena_.setAuxBit(slot, kAuxTextSpec);
  aux_[slot].stateDirty = true;
  if (paraPropsChanged) {
    aux_[slot].propsDirty = true;
  }
  if (ygNodes_[slot] != nullptr && YGNodeHasMeasureFunc(ygNodes_[slot])) {
    YGNodeMarkDirty(ygNodes_[slot]);
  }
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setNavSpec(int32_t tag, nav::NavSpec spec) {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (!isNavKind(arena_.kindOf(slot))) return CoreStatus::InvalidKind;
  spec.kind = arena_.kindOf(slot);
  if (aux_[slot].navSlab == kNoSlab) aux_[slot].navSlab = navPool_.alloc();
  assert(aux_[slot].navSlab != kNoSlab);
  navPool_.at(aux_[slot].navSlab) = std::move(spec);
  arena_.setAuxBit(slot, kAuxNavSpec);
  aux_[slot].propsDirty = true;
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setModalSize(int32_t tag, float widthDp, float heightDp) {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (arena_.kindOf(slot) != kModal) return CoreStatus::InvalidKind;
  const float w = sanitizeFloat(widthDp);
  const float h = sanitizeFloat(heightDp);
  auto &ms = ensureModalState(slot);
  if (ms.widthDp != w || ms.heightDp != h) {
    ms.widthDp = w;
    ms.heightDp = h;
    aux_[slot].modalLayoutDirty = true;
  }
  props_[slot].setPropsTouched(true);
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::reclaimSlots(const uint16_t *slots, uint32_t count) {
  if (count > kMaxSlots) return CoreStatus::CapacityExceeded;
  for (uint32_t i = 0; i < count; ++i) {
    const uint16_t s = slots[i];
    const int32_t tag = s < arena_.capacity() ? arena_.tagOf(s) : 0;
    const CoreStatus st = arena_.reclaimSlot(s);
    if (st != CoreStatus::Ok) return st;
    cascadeReclaimTag(tag, /*inDestroySurface=*/false);
  }
  return CoreStatus::Ok;
}

uint32_t DirectEngineCore::reclaimSlotsFiltering(
    const uint16_t *slots,
    uint32_t count,
    std::vector<uint16_t> &reclaimedOut) noexcept {
  reclaimedOut.clear();
  if (!slots || count == 0u || count > kMaxSlots) return 0u;
  reclaimedOut.reserve(count);
  for (uint32_t i = 0u; i < count; ++i) {
    const uint16_t s = slots[i];
    const int32_t tag = s < arena_.capacity() ? arena_.tagOf(s) : 0;
    if (arena_.reclaimSlot(s) == CoreStatus::Ok) {
      cascadeReclaimTag(tag, /*inDestroySurface=*/false);
      reclaimedOut.push_back(s);
    }
  }
  return static_cast<uint32_t>(reclaimedOut.size());
}

CoreStatus DirectEngineCore::applyPropStream(
    uint16_t slot,
    const int32_t *ops,
    uint32_t opCount,
    const std::string *strings,
    uint32_t stringCount,
    bool isUnset) {
  const auto *surf = arena_.surfaceAt(arena_.surfaceIdxOf(slot));
  const bool rtl = surf ? surf->rtl : false;
  const bool hasAnimOv = aux_[slot].overrideSlab != kNoSlab && !overridePool_.at(aux_[slot].overrideSlab).ops.empty();
  if (hasAnimOv) restoreAnimatedLayoutBase(slot);
  uint32_t cursor = 0;
  CoreStatus res = CoreStatus::Ok;
  while (cursor < opCount) {
    int32_t propId = 0;
    if (!readInt(ops, cursor, opCount, propId)) { res = CoreStatus::TruncatedCommand; break; }
    res = isUnset
        ? unsetSingleProp(slot, propId, ops, cursor, opCount)
        : applySingleProp(slot, propId, ops, cursor, opCount, strings, stringCount, rtl);
    if (res != CoreStatus::Ok) break;
  }
  if (hasAnimOv) reapplyAnimatedLayoutOverrides(slot);
  return res;
}

CoreStatus DirectEngineCore::applySingleProp(
    uint16_t slot,
    int32_t propId,
    const int32_t *ops,
    uint32_t &cursor,
    uint32_t end,
    const std::string *strings,
    uint32_t stringCount,
    bool rtl) {
  YGNodeRef yg = ygNodes_[slot];
  NodeProps &p = props_[slot];
  const Kind kind = arena_.kindOf(slot);
  p.setPropsTouched(true);

  auto applyLength = [&](auto setPt, auto setPct, auto setAuto, uint8_t explicitBit) -> CoreStatus {
    int32_t unit = 0;
    float val = 0.f;
    if (!readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
    if (explicitBit != 0u) {
      const bool isExp = (unit == kUnitPoint || unit == kUnitPercent);
      p.flags = isExp ? (p.flags | explicitBit) : (p.flags & ~explicitBit);
    }
    if (!yg) return CoreStatus::Ok;
    if (unit == kUnitPoint) setPt(yg, val);
    else if (unit == kUnitPercent) setPct(yg, val);
    else if (unit == kUnitAuto) setAuto(yg);
    else setPt(yg, YGUndefined);
    return CoreStatus::Ok;
  };

  auto applyBoundLength = [&](auto setPt, auto setPct) -> CoreStatus {
    int32_t unit = 0; float val = 0.f;
    if (!readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
    if (yg) {
      if (unit == kUnitPoint) setPt(yg, val);
      else if (unit == kUnitPercent) setPct(yg, val);
      else setPt(yg, YGUndefined);
    }
    return CoreStatus::Ok;
  };

  switch (propId) {
    // Yoga layout props
    case kStyleWidth:
      return applyLength(YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent, YGNodeStyleSetWidthAuto, NodeProps::kFlagHasExplicitWidth);
    case kStyleHeight:
      return applyLength(YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent, YGNodeStyleSetHeightAuto, NodeProps::kFlagHasExplicitHeight);
    case kStyleMinWidth:
      return applyBoundLength(YGNodeStyleSetMinWidth, YGNodeStyleSetMinWidthPercent);
    case kStyleMinHeight:
      return applyBoundLength(YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent);
    case kStyleMaxWidth:
      return applyBoundLength(YGNodeStyleSetMaxWidth, YGNodeStyleSetMaxWidthPercent);
    case kStyleMaxHeight:
      return applyBoundLength(YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent);
    case kStyleFlexBasis:
      return applyLength(YGNodeStyleSetFlexBasis, YGNodeStyleSetFlexBasisPercent, YGNodeStyleSetFlexBasisAuto, 0u);
    case kStyleFlexDirection: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetFlexDirection(yg, flexDirFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleJustifyContent: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetJustifyContent(yg, justifyFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleAlignItems: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetAlignItems(yg, alignFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleAlignSelf: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetAlignSelf(yg, alignFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleAlignContent: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetAlignContent(yg, alignFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleFlexWrap: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetFlexWrap(yg, wrapFromCode(v));
      return CoreStatus::Ok;
    }
    case kStylePositionType: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetPositionType(yg, positionTypeFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleDisplay: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetDisplay(yg, displayFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleOverflow: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.setClipsToBounds(v == 1 || v == 2);
      aux_[slot].propsDirty = true;
      if (yg) YGNodeStyleSetOverflow(yg, overflowFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleDirection: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetDirection(yg, directionFromCode(v));
      return CoreStatus::Ok;
    }
    case kStyleFlex: {
      float v = 0.f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetFlex(yg, v);
      return CoreStatus::Ok;
    }
    case kStyleFlexGrow: {
      float v = 0.f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetFlexGrow(yg, v);
      return CoreStatus::Ok;
    }
    case kStyleFlexShrink: {
      float v = 0.f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetFlexShrink(yg, v);
      return CoreStatus::Ok;
    }
    case kStyleAspectRatio: {
      float v = 0.f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetAspectRatio(yg, v);
      return CoreStatus::Ok;
    }
    case kStyleMargin: {
      int32_t edge = 0, unit = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val))
        return CoreStatus::TruncatedCommand;
      if (yg) {
        const YGEdge e = edgeFromCode(edge);
        if (unit == kUnitPoint) YGNodeStyleSetMargin(yg, e, val);
        else if (unit == kUnitPercent) YGNodeStyleSetMarginPercent(yg, e, val);
        else if (unit == kUnitAuto) YGNodeStyleSetMarginAuto(yg, e);
        else YGNodeStyleSetMargin(yg, e, YGUndefined);
      }
      return CoreStatus::Ok;
    }
    case kStylePadding: {
      int32_t edge = 0, unit = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val))
        return CoreStatus::TruncatedCommand;
      if (yg) {
        const YGEdge e = edgeFromCode(edge);
        if (unit == kUnitPoint) YGNodeStyleSetPadding(yg, e, val);
        else if (unit == kUnitPercent) YGNodeStyleSetPaddingPercent(yg, e, val);
        else YGNodeStyleSetPadding(yg, e, YGUndefined);
      }
      return CoreStatus::Ok;
    }
    case kStylePosition: {
      int32_t edge = 0, unit = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val))
        return CoreStatus::TruncatedCommand;
      if (yg) {
        const YGEdge e = edgeFromCode(edge);
        if (unit == kUnitPoint) YGNodeStyleSetPosition(yg, e, val);
        else if (unit == kUnitPercent) YGNodeStyleSetPositionPercent(yg, e, val);
        else YGNodeStyleSetPosition(yg, e, YGUndefined);
      }
      return CoreStatus::Ok;
    }
    case kStyleBorderWidth: {
      int32_t edge = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
      auto &e = ensureEdgeAux(slot);
      switch (edge) {
        case 0: e.borderL = val; break;
        case 1: e.borderT = val; break;
        case 2: e.borderR = val; break;
        case 3: e.borderB = val; break;
        case 4: e.borderStart = val; break;
        case 5: e.borderEnd = val; break;
        default: e.borderAll = val; break;
      }
      syncYogaBordersForRtl(slot, rtl);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kStyleGap: {
      int32_t gutter = 0, unit = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, gutter) || !readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val))
        return CoreStatus::TruncatedCommand;
      if (yg) {
        const YGGutter g = gutterFromCode(gutter);
        if (unit == kUnitPoint) YGNodeStyleSetGap(yg, g, val);
        else if (unit == kUnitPercent) YGNodeStyleSetGapPercent(yg, g, val);
        else YGNodeStyleSetGap(yg, g, YGUndefined);
      }
      return CoreStatus::Ok;
    }

    // Common paint props
    case kPropBackgroundColor: {
      if (!readInt(ops, cursor, end, p.backgroundColor)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropOpacity: {
      if (!readFloat(ops, cursor, end, p.opacity)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderRadiusEdge:
    case kPropBorderRadiusPercent: {
      int32_t edge = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
      const bool isPct = (propId == kPropBorderRadiusPercent);
      const uint32_t bit = (edge >= 1 && edge <= 8) ? static_cast<uint32_t>(edge) : 0u;
      if (isPct) p.radiusPercentMask = static_cast<uint16_t>(p.radiusPercentMask | (1u << bit));
      else p.radiusPercentMask = static_cast<uint16_t>(p.radiusPercentMask & ~(1u << bit));
      if (edge >= 1 && edge <= 8) {
        auto &e = ensureEdgeAux(slot);
        switch (edge) {
          case 1: e.radiusTL = val; break;
          case 2: e.radiusTR = val; break;
          case 3: e.radiusBR = val; break;
          case 4: e.radiusBL = val; break;
          case 5: e.radiusTS = val; break;
          case 6: e.radiusTE = val; break;
          case 7: e.radiusBS = val; break;
          case 8: e.radiusBE = val; break;
        }
      } else {
        p.radiusAll = val;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderColorEdge: {
      int32_t edge = 0, argb = 0;
      if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, argb)) return CoreStatus::TruncatedCommand;
      auto &e = ensureEdgeAux(slot);
      switch (edge) {
        case 1: e.borderColorL = argb; break;
        case 2: e.borderColorT = argb; break;
        case 3: e.borderColorR = argb; break;
        case 4: e.borderColorB = argb; break;
        case 5: e.borderColorStart = argb; break;
        case 6: e.borderColorEnd = argb; break;
        default: e.borderColorAll = argb; break;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderStyle: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.borderStyle = static_cast<uint8_t>(v < 0 ? 0 : (v > 2 ? 2 : v));
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTransform: {
      if (!readFloat(ops, cursor, end, p.txDp) || !readFloat(ops, cursor, end, p.tyDp) ||
          !readFloat(ops, cursor, end, p.sx) || !readFloat(ops, cursor, end, p.sy) ||
          !readFloat(ops, cursor, end, p.rotDeg))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTransformOrigin: {
      auto &d = ensureDecorAux(slot);
      if (!readInt(ops, cursor, end, d.transformOrigin.xUnit) || !readFloat(ops, cursor, end, d.transformOrigin.x) ||
          !readInt(ops, cursor, end, d.transformOrigin.yUnit) || !readFloat(ops, cursor, end, d.transformOrigin.y))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropPointerEvents: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.pointerEvents = static_cast<uint8_t>(v < 0 ? 0 : (v > 3 ? 0 : v));
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropElevation: {
      if (!readFloat(ops, cursor, end, p.zIndex) || !readFloat(ops, cursor, end, p.elevationDp))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTestId: {
      auto &ax = ensureA11yAux(slot);
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ax.testId)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropAccessibilityLabel: {
      auto &ax = ensureA11yAux(slot);
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ax.accessibilityLabel))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropAccessible: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.setAccessible(v != 0);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropAccessibilityRole: {
      auto &ax = ensureA11yAux(slot);
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ax.accessibilityRole))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropHitSlop: {
      if (!readFloat(ops, cursor, end, p.hitSlopL) || !readFloat(ops, cursor, end, p.hitSlopT) ||
          !readFloat(ops, cursor, end, p.hitSlopR) || !readFloat(ops, cursor, end, p.hitSlopB))
        return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropViewFlags: {
      if (!readInt(ops, cursor, end, p.viewFlags)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yState: {
      int32_t bits = 0;
      if (!readInt(ops, cursor, end, bits)) return CoreStatus::TruncatedCommand;
      a11y::State st{};
      st.disabled = (bits & a11y::kDisabled) != 0;
      st.selected = (bits & a11y::kSelected) != 0;
      st.busy = (bits & a11y::kBusy) != 0;
      st.checked = static_cast<a11y::CheckedState>((bits >> a11y::kCheckedShift) & 3);
      st.expanded = static_cast<a11y::ExpandedState>((bits >> a11y::kExpandedShift) & 3);
      ensureA11yAux(slot).a11y.state = st;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yHint: {
      auto &ax = ensureA11yAux(slot);
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ax.a11y.hint)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yValue: {
      int32_t rawMask = 0;
      if (!readInt(ops, cursor, end, rawMask)) return CoreStatus::TruncatedCommand;
      const uint32_t mask = static_cast<uint32_t>(rawMask) & (a11y::kValueMin | a11y::kValueMax | a11y::kValueNow | a11y::kValueText);
      a11y::Value v{};
      v.mask = mask;
      if ((mask & a11y::kValueMin) && !readInt(ops, cursor, end, v.min)) return CoreStatus::TruncatedCommand;
      if ((mask & a11y::kValueMax) && !readInt(ops, cursor, end, v.max)) return CoreStatus::TruncatedCommand;
      if ((mask & a11y::kValueNow) && !readInt(ops, cursor, end, v.now)) return CoreStatus::TruncatedCommand;
      if ((mask & a11y::kValueText) && !readStringIdx(ops, cursor, end, strings, stringCount, v.text)) return CoreStatus::TruncatedCommand;
      ensureA11yAux(slot).a11y.value = std::move(v);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yActions: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > a11y::kMaxActions) return CoreStatus::TruncatedCommand;
      auto &ax = ensureA11yAux(slot);
      ax.a11y.actions.clear();
      ax.a11y.actions.reserve(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        a11y::Action act{};
        int32_t labelIdx = -1;
        if (!readStringIdx(ops, cursor, end, strings, stringCount, act.name) ||
            !readInt(ops, cursor, end, labelIdx))
          return CoreStatus::TruncatedCommand;
        if (labelIdx >= 0) {
          if (static_cast<uint32_t>(labelIdx) >= stringCount) return CoreStatus::TruncatedCommand;
          act.hasLabel = true;
          act.label = strings[static_cast<uint32_t>(labelIdx)];
        }
        ax.a11y.actions.push_back(std::move(act));
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yMode: {
      int32_t mode = 0;
      if (!readInt(ops, cursor, end, mode)) return CoreStatus::TruncatedCommand;
      auto &ax = ensureA11yAux(slot);
      ax.a11y.liveRegion = static_cast<a11y::LiveRegion>(mode & 3);
      ax.a11y.important = static_cast<a11y::Important>((mode >> 2) & 3);
      ax.a11y.viewIsModal = ((mode >> 4) & 1) != 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yRole: {
      auto &ax = ensureA11yAux(slot);
      if (!readInt(ops, cursor, end, ax.a11y.roleOrdinal)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBoxShadow: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > 32) return CoreStatus::TruncatedCommand;
      auto &d = ensureDecorAux(slot);
      d.shadows.resize(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        int32_t inset = 0;
        if (!readFloat(ops, cursor, end, d.shadows[i].offsetX) ||
            !readFloat(ops, cursor, end, d.shadows[i].offsetY) ||
            !readFloat(ops, cursor, end, d.shadows[i].blurRadius) ||
            !readFloat(ops, cursor, end, d.shadows[i].spreadDistance) ||
            !readInt(ops, cursor, end, d.shadows[i].color) ||
            !readInt(ops, cursor, end, inset))
          return CoreStatus::TruncatedCommand;
        d.shadows[i].inset = inset != 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropFilter: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > 32) return CoreStatus::TruncatedCommand;
      auto &d = ensureDecorAux(slot);
      d.filters.resize(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        if (!readInt(ops, cursor, end, d.filters[i].op) ||
            !readFloat(ops, cursor, end, d.filters[i].a) ||
            !readFloat(ops, cursor, end, d.filters[i].b) ||
            !readFloat(ops, cursor, end, d.filters[i].c) ||
            !readInt(ops, cursor, end, d.filters[i].color))
          return CoreStatus::TruncatedCommand;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropLinearGradient: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > expo::svelteengine::stylewire::kMaxGradientStops) {
        return CoreStatus::TruncatedCommand;
      }
      if (n < 2) {
        // Explicit empty/cleared gradient (count == 0 skips geometry payload; count == 1 invalid).
        if (n == 1) return CoreStatus::TruncatedCommand;
        if (p.decorSlab != kNoSlab) decorPool_.at(p.decorSlab).hasLinearGradient = false;
        aux_[slot].propsDirty = true;
        return CoreStatus::Ok;
      }
      expo::svelteengine::stylewire::LinearGradient g{};
      g.count = n;
      if (!readFloat(ops, cursor, end, g.x0) || !readFloat(ops, cursor, end, g.y0) ||
          !readFloat(ops, cursor, end, g.x1) || !readFloat(ops, cursor, end, g.y1)) {
        return CoreStatus::TruncatedCommand;
      }
      g.x0 = sanitizeFloat(g.x0);
      g.y0 = sanitizeFloat(g.y0);
      g.x1 = sanitizeFloat(g.x1);
      g.y1 = sanitizeFloat(g.y1);
      for (int32_t i = 0; i < n; ++i) {
        if (!readInt(ops, cursor, end, g.stops[i].color) || !readFloat(ops, cursor, end, g.stops[i].position)) {
          return CoreStatus::TruncatedCommand;
        }
        float pos = sanitizeFloat(g.stops[i].position);
        if (pos < 0.f) pos = 0.f;
        if (pos > 1.f) pos = 1.f;
        g.stops[i].position = pos;
      }
      auto &d = ensureDecorAux(slot);
      d.linearGradient = g;
      d.hasLinearGradient = true;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }

    // Scroll props
    case kPropScrollHorizontal: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).horizontal = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollIndicator: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).showsIndicator = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollEnabled: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).scrollEnabled = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollThrottle: {
      float v = 0.f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).eventThrottle = v; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollContentOffset: {
      float ox = 0.f, oy = 0.f;
      if (!readFloat(ops, cursor, end, ox) || !readFloat(ops, cursor, end, oy))
        return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &sc = ensureScrollState(slot);
        sc.contentOffsetX = ox;
        sc.contentOffsetY = oy;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropScrollSnap: {
      int32_t paging = 0, align = 0, disMom = 0, sStart = 1, sEnd = 1;
      float interval = 0.f;
      if (!readInt(ops, cursor, end, paging) || !readFloat(ops, cursor, end, interval) ||
          !readInt(ops, cursor, end, align) || !readInt(ops, cursor, end, disMom) ||
          !readInt(ops, cursor, end, sStart) || !readInt(ops, cursor, end, sEnd))
        return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &sc = ensureScrollState(slot);
        sc.pagingEnabled = paging != 0;
        sc.snapToInterval = interval;
        sc.snapToAlignment = align;
        sc.disableIntervalMomentum = disMom != 0;
        sc.snapToStart = sStart != 0;
        sc.snapToEnd = sEnd != 0;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropScrollSnapOffsets: {
      int32_t count = 0;
      if (!readInt(ops, cursor, end, count) || count < 0 || count > 256) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &sc = ensureScrollState(slot);
        sc.snapToOffsets.resize(static_cast<size_t>(count));
        for (int32_t i = 0; i < count; ++i) {
          if (!readFloat(ops, cursor, end, sc.snapToOffsets[static_cast<size_t>(i)]))
            return CoreStatus::TruncatedCommand;
        }
        aux_[slot].propsDirty = true;
      } else {
        for (int32_t i = 0; i < count; ++i) {
          float sink = 0.f;
          if (!readFloat(ops, cursor, end, sink)) return CoreStatus::TruncatedCommand;
        }
      }
      return CoreStatus::Ok;
    }
    case kPropScrollDeceleration: {
      float v = 0.998f;
      if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).decelerationRate = v; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollKeyboardDismiss: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).keyboardDismissMode = v; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropScrollOverScroll: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) { ensureScrollState(slot).overScrollMode = v; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }

    // View-kind props (Input, Switch, Spinner, Image, Modal)
    case kPropInputTextProp: {
      std::string txt; int32_t ec = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, txt) || !readInt(ops, cursor, end, ec))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.text = std::move(txt);
        inp.mostRecentEventCount = ec;
        aux_[slot].propsDirty = true;
        aux_[slot].stateDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropInputTextStyle: {
      int32_t hasColor = 0, color = 0, fw = 0, italic = 0, align = 0, allowScale = 1;
      float fs = 14.f, ls = 0.f, lh = 0.f, maxMult = std::numeric_limits<float>::quiet_NaN();
      std::string fam;
      if (!readFloat(ops, cursor, end, fs) ||
          !readInt(ops, cursor, end, hasColor) || !readInt(ops, cursor, end, color) ||
          !readInt(ops, cursor, end, fw) || !readInt(ops, cursor, end, italic) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, fam) ||
          !readFloat(ops, cursor, end, ls) ||
          !readFloat(ops, cursor, end, lh) ||
          !readInt(ops, cursor, end, align) ||
          !readInt(ops, cursor, end, allowScale) ||
          !readFloat(ops, cursor, end, maxMult))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.fontSizeDp = fs;
        inp.hasColor = hasColor != 0;
        inp.color = color;
        inp.fontWeight = fw;
        inp.italic = italic != 0;
        inp.fontFamily = std::move(fam);
        inp.letterSpacingDp = ls;
        inp.lineHeightDp = lh;
        inp.textAlign = align;
        inp.allowFontScaling = allowScale != 0;
        inp.maxFontSizeMultiplier = maxMult;
        aux_[slot].propsDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropInputPlaceholder: {
      std::string ph; int32_t hasColor = 0, color = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ph) ||
          !readInt(ops, cursor, end, hasColor) || !readInt(ops, cursor, end, color))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.placeholder = std::move(ph);
        inp.hasPlaceholderColor = hasColor != 0;
        inp.placeholderColor = color;
        aux_[slot].propsDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropInputBehavior: {
      int32_t sec = 0, multi = 0, edit = 1, maxLen = -1, pad = 1;
      if (!readInt(ops, cursor, end, sec) || !readInt(ops, cursor, end, multi) ||
          !readInt(ops, cursor, end, edit) || !readInt(ops, cursor, end, maxLen) ||
          !readInt(ops, cursor, end, pad))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.secure = sec != 0;
        inp.multiline = multi != 0;
        inp.editable = edit != 0;
        inp.maxLength = maxLen;
        inp.includeFontPadding = pad != 0;
        aux_[slot].propsDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropInputKeyboard: {
      int32_t kb = 0, ac = 3, cor = -1;
      if (!readInt(ops, cursor, end, kb) || !readInt(ops, cursor, end, ac) || !readInt(ops, cursor, end, cor))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.keyboardType = kb;
        inp.autoCapitalize = ac;
        inp.autoCorrect = cor;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputReturnKey: {
      int32_t rk = 0, sb = 0;
      if (!readInt(ops, cursor, end, rk) || !readInt(ops, cursor, end, sb))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.returnKeyType = rk;
        inp.submitBehavior = sb;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputColors: {
      int32_t hasSel = 0, selC = 0, hasCur = 0, curC = 0;
      if (!readInt(ops, cursor, end, hasSel) || !readInt(ops, cursor, end, selC) ||
          !readInt(ops, cursor, end, hasCur) || !readInt(ops, cursor, end, curC))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.hasSelectionColor = hasSel != 0;
        inp.selectionColor = selC;
        inp.hasCursorColor = hasCur != 0;
        inp.cursorColor = curC;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputFocusFlags: {
      int32_t af = 0, sof = 0, ch = 0;
      if (!readInt(ops, cursor, end, af) || !readInt(ops, cursor, end, sof) || !readInt(ops, cursor, end, ch))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.autoFocus = af != 0;
        inp.selectTextOnFocus = sof != 0;
        inp.caretHidden = ch != 0;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputSelection: {
      int32_t sc = -1, ss = -1, se = -1;
      if (!readInt(ops, cursor, end, sc) || !readInt(ops, cursor, end, ss) || !readInt(ops, cursor, end, se))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.selectionCode = sc;
        inp.selectionStart = ss;
        inp.selectionEnd = se;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputAutofill: {
      std::string ac; int32_t imp = 0, soft = -1;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ac) ||
          !readInt(ops, cursor, end, imp) || !readInt(ops, cursor, end, soft))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.autoComplete = std::move(ac);
        inp.importantForAutofill = imp;
        inp.showSoftInputOnFocus = soft;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputEvents: {
      int32_t csc = -1, scc = -1;
      if (!readInt(ops, cursor, end, csc) || !readInt(ops, cursor, end, scc))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.onContentSizeChangeCode = csc;
        inp.onScrollCode = scc;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputAlignment: {
      int32_t tav = 0, wd = 0;
      if (!readInt(ops, cursor, end, tav) || !readInt(ops, cursor, end, wd))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.textAlignVertical = tav;
        inp.writingDirection = wd;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropSwitchValue: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { ensureSwitchState(slot).value = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSwitchEnabled: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { ensureSwitchState(slot).enabled = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSwitchThumb: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { auto &s = ensureSwitchState(slot); s.hasThumb = has != 0; s.thumbColor = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSwitchTrackFalse: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { auto &s = ensureSwitchState(slot); s.hasTrackFalse = has != 0; s.trackFalse = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSwitchTrackTrue: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { auto &s = ensureSwitchState(slot); s.hasTrackTrue = has != 0; s.trackTrue = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSwitchTrackTint: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c)) return CoreStatus::TruncatedCommand;
      if (kind == kSwitch) { auto &s = ensureSwitchState(slot); s.hasTrackTint = has != 0; s.trackTint = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSpinnerStyle: {
      int32_t sc = 0;
      if (!readInt(ops, cursor, end, sc)) return CoreStatus::TruncatedCommand;
      if (kind == kProgress) {
        ensureSpinnerState(slot).styleCode = sc;
        aux_[slot].propsDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropSpinnerAnimating: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (kind == kProgress) { ensureSpinnerState(slot).animating = v != 0; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSpinnerColor: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c)) return CoreStatus::TruncatedCommand;
      if (kind == kProgress) { auto &sp = ensureSpinnerState(slot); sp.hasColor = has != 0; sp.color = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropSpinnerProgress: {
      int32_t indet = 1; float prog = 0.f;
      if (!readInt(ops, cursor, end, indet) || !readFloat(ops, cursor, end, prog)) return CoreStatus::TruncatedCommand;
      if (kind == kProgress) { auto &sp = ensureSpinnerState(slot); sp.indeterminate = indet != 0; sp.progress = prog; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropImageSource: {
      std::string uri; float w = 0.f, h = 0.f, sc = 1.f;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, uri) ||
          !readFloat(ops, cursor, end, w) || !readFloat(ops, cursor, end, h) || !readFloat(ops, cursor, end, sc))
        return CoreStatus::TruncatedCommand;
      if (kind == kImage) {
        auto &im = ensureImageState(slot);
        im.uri = std::move(uri);
        im.widthDp = w;
        im.heightDp = h;
        im.scale = sc;
        aux_[slot].propsDirty = true;
        if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
      }
      return CoreStatus::Ok;
    }
    case kPropImageResizeMode: {
      int32_t rm = 0;
      if (!readInt(ops, cursor, end, rm)) return CoreStatus::TruncatedCommand;
      if (kind == kImage) { ensureImageState(slot).resizeMode = rm; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropImageTint: {
      int32_t has = 0, c = 0;
      if (!readInt(ops, cursor, end, has) || !readInt(ops, cursor, end, c))
        return CoreStatus::TruncatedCommand;
      if (kind == kImage) { auto &im = ensureImageState(slot); im.hasTint = has != 0; im.tintColor = c; aux_[slot].propsDirty = true; }
      return CoreStatus::Ok;
    }
    case kPropImageHeaders: {
      int32_t count = 0;
      if (!readInt(ops, cursor, end, count) || count < 0 || count > 64) return CoreStatus::TruncatedCommand;
      if (kind == kImage) {
        auto &im = ensureImageState(slot);
        im.headers.clear();
        im.headers.reserve(static_cast<size_t>(count));
        for (int32_t i = 0; i < count; ++i) {
          std::string k, v;
          if (!readStringIdx(ops, cursor, end, strings, stringCount, k) ||
              !readStringIdx(ops, cursor, end, strings, stringCount, v))
            return CoreStatus::TruncatedCommand;
          im.headers.emplace_back(std::move(k), std::move(v));
        }
        aux_[slot].propsDirty = true;
      } else {
        for (int32_t i = 0; i < count; ++i) {
          std::string k, v;
          if (!readStringIdx(ops, cursor, end, strings, stringCount, k) ||
              !readStringIdx(ops, cursor, end, strings, stringCount, v))
            return CoreStatus::TruncatedCommand;
        }
      }
      return CoreStatus::Ok;
    }
    case kPropImageOptions: {
      std::string ck, rk;
      int32_t policy = 0, format = 0, transMs = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ck) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, rk) ||
          !readInt(ops, cursor, end, policy) ||
          !readInt(ops, cursor, end, format) ||
          !readInt(ops, cursor, end, transMs)) {
        return CoreStatus::TruncatedCommand;
      }
      if (kind == kImage) {
        auto &im = ensureImageState(slot);
        im.cacheKey = std::move(ck);
        im.recyclingKey = std::move(rk);
        im.cachePolicy = (policy >= 0 && policy <= 3) ? policy : 0;
        im.decodeFormat = (format == 1) ? 1 : 0;
        im.transitionMs = transMs > 0 ? (transMs > 10000 ? 10000 : transMs) : 0;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropListConfig: {
      int32_t totalCount = 0, flags = 0, overscan = 6, initialIndex = -1;
      float estDp = 96.f, padStartDp = 0.f, padEndDp = 0.f;
      if (!readInt(ops, cursor, end, totalCount) ||
          !readFloat(ops, cursor, end, estDp) ||
          !readInt(ops, cursor, end, flags) ||
          !readFloat(ops, cursor, end, padStartDp) ||
          !readFloat(ops, cursor, end, padEndDp) ||
          !readInt(ops, cursor, end, overscan) ||
          !readInt(ops, cursor, end, initialIndex)) {
        return CoreStatus::TruncatedCommand;
      }
      if (kind == kList) {
        auto &ls = ensureListState(slot);
        ls.totalCount = totalCount > 0 ? totalCount : 0;
        ls.estimatedItemDp = (std::isfinite(estDp) && estDp >= 1.f) ? estDp : 96.f;
        ls.flags = flags;
        ls.padStartDp = std::isfinite(padStartDp) ? padStartDp : 0.f;
        ls.padEndDp = std::isfinite(padEndDp) ? padEndDp : 0.f;
        ls.overscan = overscan < 2 ? 2 : (overscan > 64 ? 64 : overscan);
        ls.initialIndex = initialIndex;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropListItem: {
      int32_t role = 0, itemIdx = -1;
      std::string key;
      if (!readInt(ops, cursor, end, role) ||
          !readInt(ops, cursor, end, itemIdx) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, key)) {
        return CoreStatus::TruncatedCommand;
      }
      p.setHasListItem(true);
      p.listRole = static_cast<uint8_t>((role >= 0 && role <= 3) ? role : 0);
      p.listItemIndex = itemIdx;
      if (!key.empty() || p.a11ySlab != kNoSlab) {
        ensureA11yAux(slot).listItemKey = std::move(key);
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropSwipeConfig: {
      int32_t mode = 0, enabled = 1, pullDir = -1, reduceMotion = 0;
      float leftW = 0.f, rightW = 0.f, arm = 0.f, hyst = 12.f;
      float linEnd = 56.f, maxPull = 76.f, pullArm = 50.f, pullDisarm = 42.f;
      std::string resetKey;
      if (!readInt(ops, cursor, end, mode) ||
          !readInt(ops, cursor, end, enabled) ||
          !readFloat(ops, cursor, end, leftW) ||
          !readFloat(ops, cursor, end, rightW) ||
          !readFloat(ops, cursor, end, arm) ||
          !readFloat(ops, cursor, end, hyst) ||
          !readInt(ops, cursor, end, pullDir) ||
          !readFloat(ops, cursor, end, linEnd) ||
          !readFloat(ops, cursor, end, maxPull) ||
          !readFloat(ops, cursor, end, pullArm) ||
          !readFloat(ops, cursor, end, pullDisarm) ||
          !readInt(ops, cursor, end, reduceMotion) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, resetKey)) {
        return CoreStatus::TruncatedCommand;
      }
      if (kind == kSwipeRow) {
        auto &sw = ensureSwipeState(slot);
        sw.mode = mode == 1 ? 1 : 0;
        sw.enabled = enabled != 0;
        sw.leftWidthDp = std::isfinite(leftW) && leftW > 0.f ? leftW : 0.f;
        sw.rightWidthDp = std::isfinite(rightW) && rightW > 0.f ? rightW : 0.f;
        sw.armDp = std::isfinite(arm) && arm > 0.f ? arm : 0.f;
        sw.hysteresisDp = std::isfinite(hyst) && hyst >= 0.f ? hyst : 12.f;
        sw.pullDir = pullDir >= 0 ? 1 : -1;
        sw.linearEndDp = std::isfinite(linEnd) && linEnd > 0.f ? linEnd : 56.f;
        sw.maxPullDp = std::isfinite(maxPull) && maxPull > 0.f ? maxPull : 76.f;
        sw.pullArmDp = std::isfinite(pullArm) && pullArm > 0.f ? pullArm : 50.f;
        sw.pullDisarmDp = std::isfinite(pullDisarm) && pullDisarm >= 0.f ? pullDisarm : 42.f;
        sw.reduceMotion = reduceMotion != 0;
        sw.resetKey = std::move(resetKey);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropSwipeRole: {
      int32_t role = 0;
      if (!readInt(ops, cursor, end, role)) return CoreStatus::TruncatedCommand;
      p.swipeRole = static_cast<uint8_t>((role >= 0 && role <= 3) ? role : 0);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBlurConfig: {
      float intensity = 50.f;
      std::string tint;
      if (!readFloat(ops, cursor, end, intensity) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, tint))
        return CoreStatus::TruncatedCommand;
      if (!std::isfinite(intensity)) intensity = 50.f;
      if (intensity < 0.f) intensity = 0.f;
      if (intensity > 100.f) intensity = 100.f;
      if (kind == kBlur) {
        auto &bl = ensureBlurState(slot);
        bl.intensity = intensity;
        bl.tint = std::move(tint);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropModalProps: {
      int32_t anim = 0, tr = 0, sb = 0, nb = 0, hw = 0, vis = 1;
      if (!readInt(ops, cursor, end, anim) || !readInt(ops, cursor, end, tr) ||
          !readInt(ops, cursor, end, sb) || !readInt(ops, cursor, end, nb) ||
          !readInt(ops, cursor, end, hw) || !readInt(ops, cursor, end, vis))
        return CoreStatus::TruncatedCommand;
      if (kind == kModal) {
        auto &m = ensureModalState(slot);
        m.animationType = anim;
        m.transparent = tr != 0;
        m.statusBarTranslucent = sb != 0;
        m.navigationBarTranslucent = nb != 0;
        m.hardwareAccelerated = hw != 0;
        m.visible = vis != 0;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    default:
      return CoreStatus::InvalidOpcode;
  }
}

CoreStatus DirectEngineCore::unsetSingleProp(
    uint16_t slot,
    int32_t propId,
    const int32_t *ops,
    uint32_t &cursor,
    uint32_t end) {
  YGNodeRef yg = ygNodes_[slot];
  NodeProps &p = props_[slot];
  p.setPropsTouched(true);
  const auto *surf = arena_.surfaceAt(arena_.surfaceIdxOf(slot));
  const bool rtl = surf ? surf->rtl : false;

  switch (propId) {
    case kStyleWidth:
      p.setHasExplicitWidth(false);
      if (yg) YGNodeStyleSetWidth(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleHeight:
      p.setHasExplicitHeight(false);
      if (yg) YGNodeStyleSetHeight(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleMinWidth:
      if (yg) YGNodeStyleSetMinWidth(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleMinHeight:
      if (yg) YGNodeStyleSetMinHeight(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleMaxWidth:
      if (yg) YGNodeStyleSetMaxWidth(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleMaxHeight:
      if (yg) YGNodeStyleSetMaxHeight(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleFlexBasis:
      if (yg) YGNodeStyleSetFlexBasisAuto(yg);
      return CoreStatus::Ok;
    case kStyleFlex:
      if (yg) YGNodeStyleSetFlex(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleFlexGrow:
      if (yg) YGNodeStyleSetFlexGrow(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleFlexShrink:
      if (yg) YGNodeStyleSetFlexShrink(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleAspectRatio:
      if (yg) YGNodeStyleSetAspectRatio(yg, YGUndefined);
      return CoreStatus::Ok;
    case kStyleDisplay:
      if (yg) YGNodeStyleSetDisplay(yg, YGDisplayFlex);
      return CoreStatus::Ok;
    case kStyleFlexDirection:
      if (yg) YGNodeStyleSetFlexDirection(yg, YGFlexDirectionColumn);
      return CoreStatus::Ok;
    case kStyleJustifyContent:
      if (yg) YGNodeStyleSetJustifyContent(yg, YGJustifyFlexStart);
      return CoreStatus::Ok;
    case kStyleAlignItems:
      if (yg) YGNodeStyleSetAlignItems(yg, YGAlignStretch);
      return CoreStatus::Ok;
    case kStyleAlignSelf:
      if (yg) YGNodeStyleSetAlignSelf(yg, YGAlignAuto);
      return CoreStatus::Ok;
    case kStyleAlignContent:
      if (yg) YGNodeStyleSetAlignContent(yg, YGAlignFlexStart);
      return CoreStatus::Ok;
    case kStyleFlexWrap:
      if (yg) YGNodeStyleSetFlexWrap(yg, YGWrapNoWrap);
      return CoreStatus::Ok;
    case kStylePositionType:
      if (yg) YGNodeStyleSetPositionType(yg, YGPositionTypeRelative);
      return CoreStatus::Ok;
    case kStyleOverflow: {
      const Kind kind = arena_.kindOf(slot);
      if (kind == kScroll) {
        p.setClipsToBounds(true);
        if (yg) YGNodeStyleSetOverflow(yg, YGOverflowScroll);
      } else if (kind == kList) {
        p.setClipsToBounds(true);
        if (yg) YGNodeStyleSetOverflow(yg, YGOverflowHidden);
      } else {
        p.setClipsToBounds(false);
        if (yg) YGNodeStyleSetOverflow(yg, YGOverflowVisible);
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kStyleDirection:
      if (yg) YGNodeStyleSetDirection(yg, YGDirectionInherit);
      return CoreStatus::Ok;
    case kStyleMargin: {
      int32_t edge = 8;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetMargin(yg, edgeFromCode(edge), YGUndefined);
      return CoreStatus::Ok;
    }
    case kStylePadding: {
      int32_t edge = 8;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetPadding(yg, edgeFromCode(edge), YGUndefined);
      return CoreStatus::Ok;
    }
    case kStylePosition: {
      int32_t edge = 8;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetPosition(yg, edgeFromCode(edge), YGUndefined);
      return CoreStatus::Ok;
    }
    case kStyleBorderWidth: {
      int32_t edge = 8;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (p.edgeSlab != kNoSlab) {
        auto &e = edgePool_.at(p.edgeSlab);
        switch (edge) {
          case 0: e.borderL.reset(); break;
          case 1: e.borderT.reset(); break;
          case 2: e.borderR.reset(); break;
          case 3: e.borderB.reset(); break;
          case 4: e.borderStart.reset(); break;
          case 5: e.borderEnd.reset(); break;
          default: e.borderAll.reset(); break;
        }
      }
      syncYogaBordersForRtl(slot, rtl);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kStyleGap: {
      int32_t gutter = 2;
      if (!readInt(ops, cursor, end, gutter)) return CoreStatus::TruncatedCommand;
      if (yg) YGNodeStyleSetGap(yg, gutterFromCode(gutter), YGUndefined);
      return CoreStatus::Ok;
    }
    case kPropBackgroundColor:
      p.backgroundColor = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropOpacity:
      p.opacity = 1.f;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropBorderRadiusEdge:
    case kPropBorderRadiusPercent: {
      int32_t edge = 0;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      const uint32_t bit = (edge >= 1 && edge <= 8) ? static_cast<uint32_t>(edge) : 0u;
      p.radiusPercentMask = static_cast<uint16_t>(p.radiusPercentMask & ~(1u << bit));
      if (edge >= 1 && edge <= 8) {
        if (p.edgeSlab != kNoSlab) {
          auto &e = edgePool_.at(p.edgeSlab);
          switch (edge) {
            case 1: e.radiusTL.reset(); break;
            case 2: e.radiusTR.reset(); break;
            case 3: e.radiusBR.reset(); break;
            case 4: e.radiusBL.reset(); break;
            case 5: e.radiusTS.reset(); break;
            case 6: e.radiusTE.reset(); break;
            case 7: e.radiusBS.reset(); break;
            case 8: e.radiusBE.reset(); break;
          }
        }
      } else {
        p.radiusAll = 0.f;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderColorEdge: {
      int32_t edge = 0;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (p.edgeSlab != kNoSlab) {
        auto &e = edgePool_.at(p.edgeSlab);
        switch (edge) {
          case 1: e.borderColorL.reset(); break;
          case 2: e.borderColorT.reset(); break;
          case 3: e.borderColorR.reset(); break;
          case 4: e.borderColorB.reset(); break;
          case 5: e.borderColorStart.reset(); break;
          case 6: e.borderColorEnd.reset(); break;
          default: e.borderColorAll.reset(); break;
        }
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderStyle:
      p.borderStyle = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropTransform:
      p.txDp = 0.f; p.tyDp = 0.f; p.sx = 1.f; p.sy = 1.f; p.rotDeg = 0.f;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropTransformOrigin:
      if (p.decorSlab != kNoSlab) decorPool_.at(p.decorSlab).transformOrigin = {};
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropBoxShadow:
      if (p.decorSlab != kNoSlab) decorPool_.at(p.decorSlab).shadows.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropFilter:
      if (p.decorSlab != kNoSlab) decorPool_.at(p.decorSlab).filters.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropLinearGradient:
      if (p.decorSlab != kNoSlab) decorPool_.at(p.decorSlab).hasLinearGradient = false;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropElevation:
      p.zIndex = 0.f; p.elevationDp = 0.f;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropPointerEvents:
      p.pointerEvents = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropListItem:
      p.setHasListItem(false);
      p.listRole = 0;
      p.listItemIndex = -1;
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).listItemKey.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSwipeRole:
      p.swipeRole = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropBlurConfig:
      if (arena_.kindOf(slot) == kBlur && p.kindSlab != kNoSlab) blurPool_.at(p.kindSlab).resetForReuse();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropA11yValue:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).a11y.value = a11y::Value{};
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropA11yActions:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).a11y.actions.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollSnapOffsets:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) scrollPool_.at(p.kindSlab).snapToOffsets.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    default:
      return CoreStatus::InvalidOpcode;
  }
}

CoreStatus DirectEngineCore::execCommands(
    const int32_t *cmds,
    uint32_t cmdCount,
    const std::string *strings,
    uint32_t stringCount,
    OutBatch *outBatch) {
  if (cmdCount > kMaxCommandIntsPerBatch || stringCount > kMaxStringsPerBatch) {
    return CoreStatus::CapacityExceeded;
  }
  uint32_t cursor = 0;
  while (cursor < cmdCount) {
    int32_t op = 0;
    if (!readInt(cmds, cursor, cmdCount, op)) return CoreStatus::TruncatedCommand;
    switch (op) {
      case kCmdCreateSurface: {
        int32_t sid = 0, rtl = 0; float w = 0.f, h = 0.f, d = 1.f, fs = 1.f;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readFloat(cmds, cursor, cmdCount, w) ||
            !readFloat(cmds, cursor, cmdCount, h) || !readFloat(cmds, cursor, cmdCount, d) ||
            !readFloat(cmds, cursor, cmdCount, fs) || !readInt(cmds, cursor, cmdCount, rtl))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = createSurface(sid, w, h, d, fs, rtl != 0);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdDestroySurface: {
        int32_t sid = 0;
        if (!readInt(cmds, cursor, cmdCount, sid)) return CoreStatus::TruncatedCommand;
        const CoreStatus st = destroySurface(sid, outBatch);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetSurfaceConfig: {
        int32_t sid = 0, rtl = 0; float w = 0.f, h = 0.f, d = 1.f, fs = 1.f;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readFloat(cmds, cursor, cmdCount, w) ||
            !readFloat(cmds, cursor, cmdCount, h) || !readFloat(cmds, cursor, cmdCount, d) ||
            !readFloat(cmds, cursor, cmdCount, fs) || !readInt(cmds, cursor, cmdCount, rtl))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = setSurfaceConfig(sid, w, h, d, fs, rtl != 0);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdCreateNode: {
        int32_t sid = 0, tag = 0, gen = 0, kind = 0;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readInt(cmds, cursor, cmdCount, tag) ||
            !readInt(cmds, cursor, cmdCount, gen) || !readInt(cmds, cursor, cmdCount, kind))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = createNodeAt(sid, tag, static_cast<uint32_t>(gen), static_cast<Kind>(kind));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdDeleteNode: {
        int32_t tag = 0, gen = 0;
        if (!readInt(cmds, cursor, cmdCount, tag) || !readInt(cmds, cursor, cmdCount, gen))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = deleteNode(tag, static_cast<uint32_t>(gen));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetChildren: {
        int32_t parentOrSid = 0, count = 0;
        if (!readInt(cmds, cursor, cmdCount, parentOrSid) || !readInt(cmds, cursor, cmdCount, count) || count < 0)
          return CoreStatus::TruncatedCommand;
        if (cursor + static_cast<uint32_t>(count) > cmdCount) return CoreStatus::TruncatedCommand;
        if (!isDirectTag(parentOrSid)) {
          // Surface root assignment: 0 or 1 root tag.
          const int32_t rootTag = count > 0 ? cmds[cursor] : 0;
          cursor += static_cast<uint32_t>(count);
          const CoreStatus st = setSurfaceRoot(parentOrSid, rootTag);
          if (st != CoreStatus::Ok) return st;
        } else {
          const int32_t *children = cmds + cursor;
          cursor += static_cast<uint32_t>(count);
          const CoreStatus st = setChildren(parentOrSid, children, static_cast<uint32_t>(count));
          if (st != CoreStatus::Ok) return st;
        }
        break;
      }
      case kCmdApplyAtom: {
        int32_t tag = 0, atomId = 0;
        if (!readInt(cmds, cursor, cmdCount, tag) || !readInt(cmds, cursor, cmdCount, atomId) || atomId < 0)
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = applyAtom(tag, static_cast<uint32_t>(atomId));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetProp:
      case kCmdUnsetProp: {
        int32_t tag = 0, propId = 0;
        if (!readInt(cmds, cursor, cmdCount, tag) || !readInt(cmds, cursor, cmdCount, propId))
          return CoreStatus::TruncatedCommand;
        uint16_t slot = 0;
        if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
        const auto *surf = arena_.surfaceAt(arena_.surfaceIdxOf(slot));
        const bool rtl = surf ? surf->rtl : false;
        const bool hasAnimOv = aux_[slot].overrideSlab != kNoSlab && !overridePool_.at(aux_[slot].overrideSlab).ops.empty();
        if (hasAnimOv) restoreAnimatedLayoutBase(slot);
        const CoreStatus st = (op == kCmdUnsetProp)
            ? unsetSingleProp(slot, propId, cmds, cursor, cmdCount)
            : applySingleProp(slot, propId, cmds, cursor, cmdCount, strings, stringCount, rtl);
        if (hasAnimOv) reapplyAnimatedLayoutOverrides(slot);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetTextFragments: {
        int32_t tag = 0, align = 0, maxLines = 0, ellipsize = 0, brk = 1, incPad = 1, hyph = 0, fit = 0, vAlign = 0, baseDir = -1, fragCount = 0;
        float minFontPx = std::numeric_limits<float>::quiet_NaN();
        if (!readInt(cmds, cursor, cmdCount, tag) || !readInt(cmds, cursor, cmdCount, align) ||
            !readInt(cmds, cursor, cmdCount, maxLines) || !readInt(cmds, cursor, cmdCount, ellipsize) ||
            !readInt(cmds, cursor, cmdCount, brk) || !readInt(cmds, cursor, cmdCount, incPad) ||
            !readInt(cmds, cursor, cmdCount, hyph) || !readInt(cmds, cursor, cmdCount, fit) ||
            !readFloat(cmds, cursor, cmdCount, minFontPx) || !readInt(cmds, cursor, cmdCount, vAlign) ||
            !readInt(cmds, cursor, cmdCount, baseDir) || !readInt(cmds, cursor, cmdCount, fragCount) ||
            fragCount < 0 || static_cast<uint32_t>(fragCount) > kMaxTextFragmentsPerNode)
          return CoreStatus::TruncatedCommand;
        ParagraphSpec spec;
        spec.alignment = align;
        spec.maxLines = maxLines;
        spec.ellipsize = ellipsize;
        spec.breakStrategy = brk;
        spec.includeFontPadding = incPad != 0;
        spec.hyphenation = hyph;
        spec.adjustsFontSizeToFit = fit != 0;
        spec.minimumFontSizePx = minFontPx;
        spec.textAlignVertical = vAlign;
        spec.baseWritingDirection = baseDir;
        spec.fragments.resize(static_cast<size_t>(fragCount));
        constexpr int32_t kFragHasExtraBit = 1 << 30;
        for (int32_t i = 0; i < fragCount; ++i) {
          auto &f = spec.fragments[static_cast<size_t>(i)];
          int32_t italic = 0, allowScale = 1, isLink = 0, rawFlags = 0;
          if (!readStringIdx(cmds, cursor, cmdCount, strings, stringCount, f.text) ||
              !readFloat(cmds, cursor, cmdCount, f.fontSizeDp) ||
              !readInt(cmds, cursor, cmdCount, f.color) ||
              !readInt(cmds, cursor, cmdCount, f.fontWeight) ||
              !readInt(cmds, cursor, cmdCount, italic) ||
              !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, f.fontFamily) ||
              !readFloat(cmds, cursor, cmdCount, f.letterSpacingDp) ||
              !readFloat(cmds, cursor, cmdCount, f.lineHeightDp) ||
              !readInt(cmds, cursor, cmdCount, allowScale) ||
              !readFloat(cmds, cursor, cmdCount, f.maxFontSizeMultiplier) ||
              !readInt(cmds, cursor, cmdCount, rawFlags) ||
              !readInt(cmds, cursor, cmdCount, f.transform) ||
              !readInt(cmds, cursor, cmdCount, f.targetTag) ||
              !readInt(cmds, cursor, cmdCount, isLink))
            return CoreStatus::TruncatedCommand;
          f.flags = rawFlags & ~kFragHasExtraBit;
          f.italic = italic != 0;
          f.allowFontScaling = allowScale != 0;
          f.isLink = isLink != 0;
          if ((rawFlags & kFragHasExtraBit) != 0) {
            if (!readInt(cmds, cursor, cmdCount, f.backgroundColor) ||
                !readFloat(cmds, cursor, cmdCount, f.opacity) ||
                !readFloat(cmds, cursor, cmdCount, f.shadowDxDp) ||
                !readFloat(cmds, cursor, cmdCount, f.shadowDyDp) ||
                !readFloat(cmds, cursor, cmdCount, f.shadowRadiusDp) ||
                !readInt(cmds, cursor, cmdCount, f.shadowColor) ||
                !readInt(cmds, cursor, cmdCount, f.fontVariant))
              return CoreStatus::TruncatedCommand;
          }
        }
        const CoreStatus st = setTextParagraph(tag, std::move(spec));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetNavRecord: {
        int32_t tag = 0, navKind = 0;
        if (!readInt(cmds, cursor, cmdCount, tag) || !readInt(cmds, cursor, cmdCount, navKind)) {
          return CoreStatus::TruncatedCommand;
        }
        nav::NavSpec spec;
        spec.kind = static_cast<Kind>(navKind);
        auto readOptColor = [&](nav::OptColor &c) -> bool {
          int32_t has = 0;
          if (!readInt(cmds, cursor, cmdCount, has) || !readInt(cmds, cursor, cmdCount, c.argb)) return false;
          c.set = has != 0;
          return true;
        };
        switch (spec.kind) {
          case kScreen: {
            auto &sc = spec.screen;
            int32_t hasBars = 0;
            if (!readInt(cmds, cursor, cmdCount, sc.activityState) ||
                !readInt(cmds, cursor, cmdCount, sc.presentation) ||
                !readInt(cmds, cursor, cmdCount, sc.gestureEnabled) ||
                !readInt(cmds, cursor, cmdCount, sc.animation) ||
                !readInt(cmds, cursor, cmdCount, sc.nativeBack) ||
                !readInt(cmds, cursor, cmdCount, sc.detentCount) ||
                sc.detentCount < 0 || sc.detentCount > nav::kMaxSheetDetents) {
              return CoreStatus::TruncatedCommand;
            }
            for (int32_t d = 0; d < sc.detentCount; ++d) {
              if (!readFloat(cmds, cursor, cmdCount, sc.detents[d])) return CoreStatus::TruncatedCommand;
            }
            if (!readInt(cmds, cursor, cmdCount, sc.initialDetent) ||
                !readInt(cmds, cursor, cmdCount, sc.grabber) ||
                !readInt(cmds, cursor, cmdCount, sc.dismissible) ||
                !readInt(cmds, cursor, cmdCount, sc.noBackdrop) ||
                !readInt(cmds, cursor, cmdCount, hasBars)) {
              return CoreStatus::TruncatedCommand;
            }
            sc.hasSystemBars = hasBars != 0;
            if (sc.hasSystemBars) {
              if (!readInt(cmds, cursor, cmdCount, sc.statusBarStyle) ||
                  !readInt(cmds, cursor, cmdCount, sc.statusBarHidden) ||
                  !readOptColor(sc.navBarColor) ||
                  !readInt(cmds, cursor, cmdCount, sc.navBarStyle)) {
                return CoreStatus::TruncatedCommand;
              }
            }
            break;
          }
          case kHeader: {
            auto &h = spec.header;
            if (!readInt(cmds, cursor, cmdCount, h.flags) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, h.hasTitle, h.title) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, h.hasSubtitle, h.subtitle) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, h.hasBackTitle, h.backTitle) ||
                !readOptColor(h.tintColor) || !readOptColor(h.bgColor) ||
                !readInt(cmds, cursor, cmdCount, h.slotMask)) {
              return CoreStatus::TruncatedCommand;
            }
            break;
          }
          case kHeaderSlot: {
            auto &sl = spec.slot;
            int32_t isSearch = 0;
            if (!readInt(cmds, cursor, cmdCount, sl.slotCode) ||
                !readInt(cmds, cursor, cmdCount, isSearch) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, sl.hasPlaceholder, sl.placeholder) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, sl.hasValue, sl.value) ||
                !readInt(cmds, cursor, cmdCount, sl.eventCount)) {
              return CoreStatus::TruncatedCommand;
            }
            sl.isSearch = isSearch != 0;
            break;
          }
          case kTabs: {
            auto &t = spec.tabs;
            if (!readInt(cmds, cursor, cmdCount, t.selectedIndex) ||
                !readInt(cmds, cursor, cmdCount, t.selectCount) ||
                !readOptColor(t.tintColor) || !readOptColor(t.inactiveTintColor) ||
                !readOptColor(t.bgColor) || !readInt(cmds, cursor, cmdCount, t.hideLabels)) {
              return CoreStatus::TruncatedCommand;
            }
            break;
          }
          case kTab: {
            auto &tb = spec.tab;
            int32_t hasBadge = 0;
            if (!readStringIdx(cmds, cursor, cmdCount, strings, stringCount, tb.hasKey, tb.key) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, tb.hasTitle, tb.title) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, tb.hasIcon, tb.icon) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, tb.hasSelectedIcon, tb.selectedIcon) ||
                !readInt(cmds, cursor, cmdCount, tb.iconIsView) ||
                !readInt(cmds, cursor, cmdCount, hasBadge) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, tb.badge) ||
                !readInt(cmds, cursor, cmdCount, tb.disabled)) {
              return CoreStatus::TruncatedCommand;
            }
            tb.hasBadge = hasBadge != 0;
            break;
          }
          case kToolbar: {
            auto &bar = spec.toolbar;
            if (!readInt(cmds, cursor, cmdCount, bar.flags) ||
                !readOptColor(bar.tintColor) || !readOptColor(bar.bgColor) ||
                !readInt(cmds, cursor, cmdCount, bar.slotMask)) {
              return CoreStatus::TruncatedCommand;
            }
            break;
          }
          case kToolbarItem: {
            auto &it = spec.toolbarItem;
            int32_t hasBadge = 0;
            if (!readStringIdx(cmds, cursor, cmdCount, strings, stringCount, it.hasKey, it.key) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, it.hasTitle, it.title) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, it.hasIcon, it.icon) ||
                !readInt(cmds, cursor, cmdCount, it.iconIsView) ||
                !readInt(cmds, cursor, cmdCount, hasBadge) ||
                !readStringIdx(cmds, cursor, cmdCount, strings, stringCount, it.badge) ||
                !readInt(cmds, cursor, cmdCount, it.disabled) ||
                !readInt(cmds, cursor, cmdCount, it.spacer)) {
              return CoreStatus::TruncatedCommand;
            }
            it.hasBadge = hasBadge != 0;
            break;
          }
          default:
            return CoreStatus::InvalidKind;
        }
        const CoreStatus st = setNavSpec(tag, std::move(spec));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdSetModalSize: {
        int32_t tag = 0; float w = 0.f, h = 0.f;
        if (!readInt(cmds, cursor, cmdCount, tag) || !readFloat(cmds, cursor, cmdCount, w) ||
            !readFloat(cmds, cursor, cmdCount, h))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = setModalSize(tag, w, h);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdReclaimSlots: {
        int32_t count = 0;
        if (!readInt(cmds, cursor, cmdCount, count) || count < 0 ||
            cursor + static_cast<uint32_t>(count) > cmdCount)
          return CoreStatus::TruncatedCommand;
        for (int32_t i = 0; i < count; ++i) {
          const uint16_t s = static_cast<uint16_t>(cmds[cursor++]);
          const int32_t tag = s < arena_.capacity() ? arena_.tagOf(s) : 0;
          const CoreStatus st = arena_.reclaimSlot(s);
          if (st != CoreStatus::Ok) return st;
          cascadeReclaimTag(tag, /*inDestroySurface=*/false);
        }
        break;
      }
      case kCmdCommit: {
        int32_t sid = 0, txLo = 0, txHi = 0;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readInt(cmds, cursor, cmdCount, txLo) ||
            !readInt(cmds, cursor, cmdCount, txHi))
          return CoreStatus::TruncatedCommand;
        if (outBatch) {
          const uint64_t txSeq = (static_cast<uint64_t>(static_cast<uint32_t>(txHi)) << 32) |
                                 static_cast<uint32_t>(txLo);
          const CoreStatus st = commit(sid, txSeq, *outBatch);
          if (st != CoreStatus::Ok) return st;
        }
        break;
      }
      default:
        return CoreStatus::InvalidOpcode;
    }
  }
  return CoreStatus::Ok;
}

CommittedLayout DirectEngineCore::computeCommittedLayout(uint16_t slot, float scale) const noexcept {
  CommittedLayout lm;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return lm;
  lm.valid = true;
  const float xPx = sanitizeFloat(YGNodeLayoutGetLeft(yg) * scale);
  const float yPx = sanitizeFloat(YGNodeLayoutGetTop(yg) * scale);
  const float wPx = sanitizeFloat(YGNodeLayoutGetWidth(yg) * scale);
  const float hPx = sanitizeFloat(YGNodeLayoutGetHeight(yg) * scale);
  // contentInsets must include both padding and border per edge to match platform layout semantics.
  const float padLPx = sanitizeFloat((YGNodeLayoutGetPadding(yg, YGEdgeLeft) + YGNodeLayoutGetBorder(yg, YGEdgeLeft)) * scale);
  const float padTPx = sanitizeFloat((YGNodeLayoutGetPadding(yg, YGEdgeTop) + YGNodeLayoutGetBorder(yg, YGEdgeTop)) * scale);
  const float padRPx = sanitizeFloat((YGNodeLayoutGetPadding(yg, YGEdgeRight) + YGNodeLayoutGetBorder(yg, YGEdgeRight)) * scale);
  const float padBPx = sanitizeFloat((YGNodeLayoutGetPadding(yg, YGEdgeBottom) + YGNodeLayoutGetBorder(yg, YGEdgeBottom)) * scale);
  lm.xPxBits = canonicalFloatBits(xPx);
  lm.yPxBits = canonicalFloatBits(yPx);
  lm.wPxBits = canonicalFloatBits(wPx);
  lm.hPxBits = canonicalFloatBits(hPx);
  lm.padLPxBits = canonicalFloatBits(padLPx);
  lm.padTPxBits = canonicalFloatBits(padTPx);
  lm.padRPxBits = canonicalFloatBits(padRPx);
  lm.padBPxBits = canonicalFloatBits(padBPx);
  lm.displayNone = YGNodeStyleGetDisplay(yg) == YGDisplayNone ? 1 : 0;
  lm.rtl = YGNodeLayoutGetDirection(yg) == YGDirectionRTL ? 1 : 0;
  return lm;
}

void DirectEngineCore::encodeLayoutOp(OutBatch &out, int32_t tag, const CommittedLayout &lm) const {
  out.putInt(kOpUpdateLayout);
  out.putInt(tag);
  out.putInt(lm.xPxBits);
  out.putInt(lm.yPxBits);
  out.putInt(lm.wPxBits);
  out.putInt(lm.hPxBits);
  out.putInt(lm.padLPxBits);
  out.putInt(lm.padTPxBits);
  out.putInt(lm.padRPxBits);
  out.putInt(lm.padBPxBits);
  out.putInt(lm.displayNone);
}

bool DirectEngineCore::resolveNodeRtl(uint16_t slot, bool surfaceRtl) const noexcept {
  YGNodeRef yg = ygNodes_[slot];
  if (yg) {
    const YGDirection layoutDir = YGNodeLayoutGetDirection(yg);
    if (layoutDir == YGDirectionRTL) return true;
    if (layoutDir == YGDirectionLTR) return false;
  }
  uint32_t cur = slot;
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    YGNodeRef curYg = ygNodes_[static_cast<uint16_t>(cur)];
    if (curYg) {
      const YGDirection styleDir = YGNodeStyleGetDirection(curYg);
      if (styleDir == YGDirectionRTL) return true;
      if (styleDir == YGDirectionLTR) return false;
    }
    cur = arena_.parentOf(static_cast<uint16_t>(cur));
    ++hops;
  }
  return surfaceRtl;
}

void DirectEngineCore::encodePropsForSlot(
    OutBatch &out,
    uint16_t slot,
    float scale,
    bool rtl,
    bool includeTextFragments,
    float fontScale) {
  Records r(out);
  const NodeProps &p = props_[slot];
  const Kind kind = arena_.kindOf(slot);
  uint32_t &emitted = aux_[slot].emittedMask;

  // Untouched default view with no previously emitted props emits 0 records (1 int total).
  if (!p.propsTouched() && emitted == 0u && kind == kView) {
    r.finish();
    return;
  }

  const EdgePropsAux *e = p.edgeSlab != kNoSlab ? &edgePool_.at(p.edgeSlab) : nullptr;
  const DecorAux *d = p.decorSlab != kNoSlab ? &decorPool_.at(p.decorSlab) : nullptr;
  const A11yAux *ax = p.a11ySlab != kNoSlab ? &a11yPool_.at(p.a11ySlab) : nullptr;

  constexpr uint32_t kEmitBg = 1u << 0;
  constexpr uint32_t kEmitOpacity = 1u << 1;
  constexpr uint32_t kEmitRadius = 1u << 2;
  constexpr uint32_t kEmitBorderW = 1u << 3;
  constexpr uint32_t kEmitBorderC = 1u << 4;
  constexpr uint32_t kEmitTransform = 1u << 5;
  constexpr uint32_t kEmitOverflow = 1u << 6;
  constexpr uint32_t kEmitPointerEvents = 1u << 7;
  constexpr uint32_t kEmitElevation = 1u << 8;

  if (p.backgroundColor != 0 || (emitted & kEmitBg)) {
    r.begin(kRecBackgroundColor);
    out.putInt(p.backgroundColor);
    if (p.backgroundColor != 0) emitted |= kEmitBg;
    else emitted &= ~kEmitBg;
  }

  if (p.opacity != 1.f || (emitted & kEmitOpacity)) {
    r.begin(kRecOpacity);
    out.putFloat(sanitizeFloat(p.opacity));
    if (p.opacity != 1.f) emitted |= kEmitOpacity;
    else emitted &= ~kEmitOpacity;
  }

  const bool hasRad = p.radiusAll != 0.f || (e && (e->radiusTL.has_value() || e->radiusTR.has_value() ||
      e->radiusBR.has_value() || e->radiusBL.has_value() || e->radiusTS.has_value() ||
      e->radiusTE.has_value() || e->radiusBS.has_value() || e->radiusBE.has_value()));
  if (hasRad || (emitted & kEmitRadius)) {
    YGNodeRef yg = ygNodes_[slot];
    const float wDp = yg ? sanitizeFloat(YGNodeLayoutGetWidth(yg)) : 0.f;
    const float hDp = yg ? sanitizeFloat(YGNodeLayoutGetHeight(yg)) : 0.f;
    float radii[4] = {};
    resolveBorderRadii(p, e, rtl, wDp, hDp, radii);
    r.begin(kRecBorderRadius);
    for (int i = 0; i < 4; ++i) out.putFloat(sanitizeFloat(radii[i] * scale));
    if (hasRad) emitted |= kEmitRadius;
    else emitted &= ~kEmitRadius;
  }

  const bool hasBW = e && (e->borderAll.has_value() || e->borderL.has_value() || e->borderT.has_value() ||
      e->borderR.has_value() || e->borderB.has_value() || e->borderStart.has_value() || e->borderEnd.has_value());
  if (hasBW || (emitted & kEmitBorderW)) {
    float widths[4] = {};
    resolveBorderWidths(e, rtl, widths);
    r.begin(kRecBorderWidth);
    for (int i = 0; i < 4; ++i) out.putFloat(sanitizeFloat(widths[i] * scale));
    if (hasBW) emitted |= kEmitBorderW;
    else emitted &= ~kEmitBorderW;
  }

  const bool hasBC = p.borderStyle != 0 || (e && (e->borderColorAll.has_value() || e->borderColorL.has_value() ||
      e->borderColorT.has_value() || e->borderColorR.has_value() || e->borderColorB.has_value() ||
      e->borderColorStart.has_value() || e->borderColorEnd.has_value()));
  if (hasBC || (emitted & kEmitBorderC)) {
    const auto sides = resolveBorderSides(p, e, rtl);
    r.begin(kRecBorderColor);
    out.putInt(expo::svelteengine::stylewire::uniformColor(sides));
    expo::svelteengine::stylewire::encodeSides(r, sides);
    if (hasBC) emitted |= kEmitBorderC;
    else emitted &= ~kEmitBorderC;
  }

  const bool hasTx = p.txDp != 0.f || p.tyDp != 0.f || p.sx != 1.f || p.sy != 1.f || p.rotDeg != 0.f;
  if (hasTx || (emitted & kEmitTransform)) {
    r.begin(kRecTransform);
    out.putFloat(sanitizeFloat(p.txDp * scale));
    out.putFloat(sanitizeFloat(p.tyDp * scale));
    out.putFloat(p.sx);
    out.putFloat(p.sy);
    out.putFloat(sanitizeFloat(p.rotDeg));
    if (hasTx) emitted |= kEmitTransform;
    else emitted &= ~kEmitTransform;
  }

  if (d) {
    if (d->transformOrigin.xUnit != 0 || d->transformOrigin.yUnit != 0) {
      expo::svelteengine::stylewire::Origin scaledOrigin = d->transformOrigin;
      if (scaledOrigin.xUnit == 1) scaledOrigin.x = sanitizeFloat(scaledOrigin.x * scale);
      if (scaledOrigin.yUnit == 1) scaledOrigin.y = sanitizeFloat(scaledOrigin.y * scale);
      expo::svelteengine::stylewire::encodeOrigin(r, scaledOrigin);
    }
    if (!d->shadows.empty()) {
      expo::svelteengine::stylewire::encodeShadows(r, d->shadows.data(), static_cast<int32_t>(d->shadows.size()));
    }
    if (!d->filters.empty()) {
      expo::svelteengine::stylewire::encodeFilters(r, d->filters.data(), static_cast<int32_t>(d->filters.size()));
    }
    if (d->hasLinearGradient) {
      expo::svelteengine::stylewire::encodeLinearGradient(r, d->linearGradient);
    }
  }

  if (p.clipsToBounds() || (emitted & kEmitOverflow)) {
    r.begin(kRecOverflow);
    out.putInt(p.clipsToBounds() ? 1 : 0);
    if (p.clipsToBounds()) emitted |= kEmitOverflow;
    else emitted &= ~kEmitOverflow;
  }

  if (p.pointerEvents != 0 || (emitted & kEmitPointerEvents)) {
    r.begin(kRecPointerEvents);
    out.putInt(p.pointerEvents);
    if (p.pointerEvents != 0) emitted |= kEmitPointerEvents;
    else emitted &= ~kEmitPointerEvents;
  }

  if (p.zIndex != 0.f || p.elevationDp != 0.f || (emitted & kEmitElevation)) {
    r.begin(kRecElevation);
    out.putFloat(sanitizeFloat(p.zIndex));
    out.putFloat(sanitizeFloat(p.elevationDp * scale));
    if (p.zIndex != 0.f || p.elevationDp != 0.f) emitted |= kEmitElevation;
    else emitted &= ~kEmitElevation;
  }
  if (p.hitSlopL != 0.f || p.hitSlopT != 0.f || p.hitSlopR != 0.f || p.hitSlopB != 0.f) {
    r.begin(kRecHitSlop);
    out.putFloat(sanitizeFloat(p.hitSlopL * scale));
    out.putFloat(sanitizeFloat(p.hitSlopT * scale));
    out.putFloat(sanitizeFloat(p.hitSlopR * scale));
    out.putFloat(sanitizeFloat(p.hitSlopB * scale));
  }
  if (p.accessible()) {
    r.begin(kRecAccessible);
    out.putInt(1);
  }
  if (p.viewFlags != 0) {
    r.begin(kRecViewFlags);
    out.putInt(p.viewFlags);
  }
  if (ax) {
    if (!ax->accessibilityRole.empty()) {
      r.begin(kRecAccessibilityRole);
      out.putInt(out.addString(ax->accessibilityRole));
    }
    a11y::encode(r, ax->a11y);
    if (!ax->testId.empty()) {
      r.begin(kRecTestId);
      out.putInt(out.addString(ax->testId));
    }
    if (!ax->accessibilityLabel.empty()) {
      r.begin(kRecAccessibilityLabel);
      out.putInt(out.addString(ax->accessibilityLabel));
    }
  }
  if (p.hasListItem()) {
    r.begin(kPropListItem);
    out.putInt(p.listRole);
    out.putInt(p.listItemIndex);
    const bool hasKey = ax && !ax->listItemKey.empty();
    out.putInt(hasKey ? out.addString(ax->listItemKey) : -1);
  }
  if (p.swipeRole != 0) {
    r.begin(kPropSwipeRole);
    out.putInt(p.swipeRole);
  }

  if (kind == kText && aux_[slot].textSlab != kNoSlab) {
    const auto &ts = textPool_.at(aux_[slot].textSlab).spec;
    const int32_t paraRtl =
        ts.baseWritingDirection >= 0 ? ts.baseWritingDirection : (resolveNodeRtl(slot, rtl) ? 1 : 0);
    encodeTextRecords(
        r, ts, arena_.tagOf(slot), aux_[slot].lastPreparedHandle, paraRtl, scale, fontScale, includeTextFragments);
  } else if (kind == kScroll) {
    static const ScrollState kDefaultScroll{};
    const auto &sc = p.kindSlab != kNoSlab ? scrollPool_.at(p.kindSlab) : kDefaultScroll;
    r.begin(kRecHorizontal);
    out.putInt(sc.horizontal ? 1 : 0);
    r.begin(kRecShowsScrollIndicator);
    out.putInt(sc.showsIndicator ? 1 : 0);
    r.begin(kRecScrollEnabled);
    out.putInt(sc.scrollEnabled ? 1 : 0);
    r.begin(kRecScrollEventThrottle);
    out.putFloat(sanitizeFloat(sc.eventThrottle));
    if (sc.contentOffsetX != 0.f || sc.contentOffsetY != 0.f) {
      r.begin(kRecScrollContentOffset);
      out.putFloat(sanitizeFloat(sc.contentOffsetX * scale));
      out.putFloat(sanitizeFloat(sc.contentOffsetY * scale));
    }
    r.begin(kRecScrollSnap);
    out.putInt(sc.pagingEnabled ? 1 : 0);
    out.putFloat(sanitizeFloat(sc.snapToInterval * scale));
    out.putInt(sc.snapToAlignment);
    out.putInt(sc.disableIntervalMomentum ? 1 : 0);
    out.putInt(sc.snapToStart ? 1 : 0);
    out.putInt(sc.snapToEnd ? 1 : 0);
    if (!sc.snapToOffsets.empty()) {
      r.begin(kRecScrollSnapOffsets);
      out.putInt(static_cast<int32_t>(sc.snapToOffsets.size()));
      for (float off : sc.snapToOffsets) out.putFloat(sanitizeFloat(off * scale));
    }
    r.begin(kRecScrollDecelerationRate);
    out.putFloat(sanitizeFloat(sc.decelerationRate));
    r.begin(kRecScrollKeyboardDismiss);
    out.putInt(sc.keyboardDismissMode);
    r.begin(kRecScrollOverScroll);
    out.putInt(sc.overScrollMode);
  } else if (kind == kInput) {
    static const InputState kDefaultInput{};
    const auto &in = p.kindSlab != kNoSlab ? inputPool_.at(p.kindSlab) : kDefaultInput;
    r.begin(kPropInputTextStyle);
    out.putFloat(sanitizeFloat(in.fontSizeDp * scale));
    optColorToBatch(out, in.hasColor, in.color);
    out.putInt(in.fontWeight);
    out.putInt(in.italic ? 1 : 0);
    out.putInt(in.fontFamily.empty() ? -1 : out.addString(in.fontFamily));
    out.putFloat(sanitizeFloat(in.letterSpacingDp * scale));
    out.putFloat(sanitizeFloat(in.lineHeightDp * scale));
    out.putInt(in.textAlign);
    out.putInt(in.allowFontScaling ? 1 : 0);
    out.putFloat(in.maxFontSizeMultiplier);
    r.begin(kPropInputTextProp);
    out.putInt(out.addString(in.text));
    out.putInt(in.mostRecentEventCount);
    r.begin(kPropInputPlaceholder);
    out.putInt(in.placeholder.empty() ? -1 : out.addString(in.placeholder));
    optColorToBatch(out, in.hasPlaceholderColor, in.placeholderColor);
    r.begin(kPropInputBehavior);
    out.putInt(in.secure ? 1 : 0);
    out.putInt(in.multiline ? 1 : 0);
    out.putInt(in.editable ? 1 : 0);
    out.putInt(in.maxLength);
    out.putInt(in.includeFontPadding ? 1 : 0);
    r.begin(kPropInputKeyboard);
    out.putInt(in.keyboardType);
    out.putInt(in.autoCapitalize);
    out.putInt(in.autoCorrect);
    r.begin(kPropInputReturnKey);
    out.putInt(in.returnKeyType);
    out.putInt(in.submitBehavior);
    r.begin(kPropInputColors);
    optColorToBatch(out, in.hasSelectionColor, in.selectionColor);
    optColorToBatch(out, in.hasCursorColor, in.cursorColor);
    r.begin(kPropInputFocusFlags);
    out.putInt(in.autoFocus ? 1 : 0);
    out.putInt(in.selectTextOnFocus ? 1 : 0);
    out.putInt(in.caretHidden ? 1 : 0);
    r.begin(kPropInputSelection);
    out.putInt(in.selectionCode);
    out.putInt(in.selectionStart);
    out.putInt(in.selectionEnd);
    r.begin(kPropInputAutofill);
    out.putInt(in.autoComplete.empty() ? -1 : out.addString(in.autoComplete));
    out.putInt(in.importantForAutofill);
    out.putInt(in.showSoftInputOnFocus);
    r.begin(kPropInputEvents);
    out.putInt(in.onContentSizeChangeCode);
    out.putInt(in.onScrollCode);
    if (in.textAlignVertical != 0 || in.writingDirection != 0) {
      r.begin(kPropInputAlignment);
      out.putInt(in.textAlignVertical);
      out.putInt(in.writingDirection);
    }
  } else if (kind == kSwitch) {
    static const SwitchState kDefaultSwitch{};
    const auto &sw = p.kindSlab != kNoSlab ? switchPool_.at(p.kindSlab) : kDefaultSwitch;
    r.begin(kPropSwitchValue); out.putInt(sw.value ? 1 : 0);
    r.begin(kPropSwitchEnabled); out.putInt(sw.enabled ? 1 : 0);
    r.begin(kPropSwitchThumb); optColorToBatch(out, sw.hasThumb, sw.thumbColor);
    r.begin(kPropSwitchTrackFalse); optColorToBatch(out, sw.hasTrackFalse, sw.trackFalse);
    r.begin(kPropSwitchTrackTrue); optColorToBatch(out, sw.hasTrackTrue, sw.trackTrue);
    r.begin(kPropSwitchTrackTint); optColorToBatch(out, sw.hasTrackTint, sw.trackTint);
  } else if (kind == kProgress) {
    static const SpinnerState kDefaultSpinner{};
    const auto &sp = p.kindSlab != kNoSlab ? spinnerPool_.at(p.kindSlab) : kDefaultSpinner;
    r.begin(kPropSpinnerStyle); out.putInt(sp.styleCode);
    r.begin(kPropSpinnerAnimating); out.putInt(sp.animating ? 1 : 0);
    r.begin(kPropSpinnerColor); optColorToBatch(out, sp.hasColor, sp.color);
    r.begin(kPropSpinnerProgress); out.putInt(sp.indeterminate ? 1 : 0); out.putFloat(sp.progress);
  } else if (kind == kImage) {
    static const ImageState kDefaultImage{};
    const auto &im = p.kindSlab != kNoSlab ? imagePool_.at(p.kindSlab) : kDefaultImage;
    r.begin(kPropImageSource);
    out.putInt(im.uri.empty() ? -1 : out.addString(im.uri));
    out.putFloat(im.widthDp);
    out.putFloat(im.heightDp);
    out.putFloat(im.scale);
    r.begin(kPropImageResizeMode); out.putInt(im.resizeMode);
    r.begin(kPropImageTint); optColorToBatch(out, im.hasTint, im.tintColor);
    if (!im.headers.empty()) {
      r.begin(kPropImageHeaders);
      out.putInt(static_cast<int32_t>(im.headers.size()));
      for (const auto &kv : im.headers) {
        out.putInt(out.addString(kv.first));
        out.putInt(out.addString(kv.second));
      }
    }
    if (!im.cacheKey.empty() || !im.recyclingKey.empty() || im.cachePolicy != 0 ||
        im.decodeFormat != 0 || im.transitionMs != 0) {
      r.begin(kPropImageOptions);
      out.putInt(im.cacheKey.empty() ? -1 : out.addString(im.cacheKey));
      out.putInt(im.recyclingKey.empty() ? -1 : out.addString(im.recyclingKey));
      out.putInt(im.cachePolicy);
      out.putInt(im.decodeFormat);
      out.putInt(im.transitionMs);
    }
  } else if (kind == kModal) {
    static const ModalState kDefaultModal{};
    const auto &m = p.kindSlab != kNoSlab ? modalPool_.at(p.kindSlab) : kDefaultModal;
    r.begin(kPropModalProps);
    out.putInt(m.animationType);
    out.putInt(m.transparent ? 1 : 0);
    out.putInt(m.statusBarTranslucent ? 1 : 0);
    out.putInt(m.navigationBarTranslucent ? 1 : 0);
    out.putInt(m.hardwareAccelerated ? 1 : 0);
    out.putInt(m.visible ? 1 : 0);
  } else if (kind == kList) {
    static const ListState kDefaultList{};
    const auto &ls = p.kindSlab != kNoSlab ? listPool_.at(p.kindSlab) : kDefaultList;
    r.begin(kPropListConfig);
    out.putInt(ls.totalCount);
    out.putFloat(sanitizeFloat(ls.estimatedItemDp * scale));
    out.putInt(ls.flags);
    out.putFloat(sanitizeFloat(ls.padStartDp * scale));
    out.putFloat(sanitizeFloat(ls.padEndDp * scale));
    out.putInt(ls.overscan);
    out.putInt(ls.initialIndex);
  } else if (kind == kSwipeRow) {
    static const SwipeState kDefaultSwipe{};
    const auto &sw = p.kindSlab != kNoSlab ? swipePool_.at(p.kindSlab) : kDefaultSwipe;
    r.begin(kPropSwipeConfig);
    out.putInt(sw.mode);
    out.putInt(sw.enabled ? 1 : 0);
    out.putFloat(sanitizeFloat(sw.leftWidthDp * scale));
    out.putFloat(sanitizeFloat(sw.rightWidthDp * scale));
    out.putFloat(sanitizeFloat(sw.armDp * scale));
    out.putFloat(sanitizeFloat(sw.hysteresisDp * scale));
    out.putInt(sw.pullDir);
    out.putFloat(sanitizeFloat(sw.linearEndDp * scale));
    out.putFloat(sanitizeFloat(sw.maxPullDp * scale));
    out.putFloat(sanitizeFloat(sw.pullArmDp * scale));
    out.putFloat(sanitizeFloat(sw.pullDisarmDp * scale));
    out.putInt(sw.reduceMotion ? 1 : 0);
    out.putInt(sw.resetKey.empty() ? -1 : out.addString(sw.resetKey));
  } else if (kind == kBlur) {
    static const BlurState kDefaultBlur{};
    const auto &bl = p.kindSlab != kNoSlab ? blurPool_.at(p.kindSlab) : kDefaultBlur;
    r.begin(kPropBlurConfig);
    out.putFloat(sanitizeFloat(bl.intensity));
    out.putInt(bl.tint.empty() ? -1 : out.addString(bl.tint));
  } else if (isNavKind(kind) && aux_[slot].navSlab != kNoSlab) {
    NavSinkAdapter sink{out};
    const auto &ns = navPool_.at(aux_[slot].navSlab);
    if (dstMutant_ == 5 && kind == kScreen) {
      // Mutant #5: skew activityState/initialDetent clamp parity across NavBinaryWire.
      nav::NavSpec skewed = ns;
      skewed.screen.activityState = (skewed.screen.activityState + 1) % 3;
      r.count += nav::encodeNavRecords(sink, skewed);
    } else {
      r.count += nav::encodeNavRecords(sink, ns);
    }
  }
  r.finish();
}

void DirectEngineCore::ensurePreparedTextForSlot(uint16_t slot) {
  if (!measurer_ || measurer_ == &defaultMeasurer_ || arena_.kindOf(slot) != kText ||
      aux_[slot].textSlab == kNoSlab || aux_[slot].lastPreparedHandle >= 0) {
    return;
  }
  YGNodeRef yg = ygNodes_[slot];
  float wDp = std::numeric_limits<float>::quiet_NaN();
  MeasureMode wMode = MeasureMode::Undefined;
  if (yg) {
    const float boxW = YGNodeLayoutGetWidth(yg);
    if (std::isfinite(boxW) && boxW > 0.f) {
      const float insetH = YGNodeLayoutGetPadding(yg, YGEdgeLeft) + YGNodeLayoutGetBorder(yg, YGEdgeLeft) +
          YGNodeLayoutGetPadding(yg, YGEdgeRight) + YGNodeLayoutGetBorder(yg, YGEdgeRight);
      wDp = std::max(0.f, boxW - insetH);
      wMode = MeasureMode::AtMost;
    }
  }
  const bool nodeRtl = resolveNodeRtl(slot, activeRtl_);
  const MeasureResult mr = measurer_->measureText(
      textPool_.at(aux_[slot].textSlab).spec,
      wDp,
      wMode,
      std::numeric_limits<float>::quiet_NaN(),
      MeasureMode::Undefined,
      activeDensity_,
      activeFontScale_,
      nodeRtl);
  aux_[slot].lastPreparedHandle = mr.preparedObjectIndex;
}

void DirectEngineCore::encodeStateForSlot(OutBatch &out, uint16_t slot, float scale, float fontScale, bool rtl) const {
  Records r(out);
  const Kind kind = arena_.kindOf(slot);
  if (kind == kText && aux_[slot].textSlab != kNoSlab) {
    const auto &ts = textPool_.at(aux_[slot].textSlab).spec;
    const int32_t paraRtl =
        ts.baseWritingDirection >= 0 ? ts.baseWritingDirection : (resolveNodeRtl(slot, rtl) ? 1 : 0);
    encodeTextRecords(
        r, ts, arena_.tagOf(slot), aux_[slot].lastPreparedHandle, paraRtl, scale, fontScale, true);
  } else if (kind == kInput) {
    static const InputState kDefaultInput{};
    const auto &inp = props_[slot].kindSlab != kNoSlab ? inputPool_.at(props_[slot].kindSlab) : kDefaultInput;
    r.begin(kRecInputState);
    out.putInt(out.addString(inp.text));
    out.putInt(inp.mostRecentEventCount);
  }
  r.finish();
}

CoreStatus DirectEngineCore::commit(int32_t surfaceId, uint64_t txSeq, OutBatch &outBatch) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  const auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));

  outBatch.clear();
  outBatch.surfaceId = surfaceId;
  outBatch.txSeq = txSeq;

  activeDensity_ = surf->density;
  activeFontScale_ = surf->fontScale;
  activeRtl_ = surf->rtl;

  // Clear any prepared-text handles left over from prior commits before Yoga runs measure callbacks,
  // so a text node not re-measured in this batch (e.g. edited under `display:none`) never references
  // an unrelated node's prepared layout index.
  {
    uint32_t hops = 0;
    for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
         s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
      aux_[static_cast<uint16_t>(s)].lastPreparedHandle = -1;
    }
  }

  // Run standalone Yoga layout only when Yoga is dirty or surface config changed.
  const bool configDirty = surfaceLayoutConfigDirty_[idx];
  bool ranLayout = false;
  try {
    if (lastPointScaleFactor_ != activeDensity_) {
      YGConfigSetPointScaleFactor(ygConfig_, activeDensity_);
      lastPointScaleFactor_ = activeDensity_;
    }
    const YGDirection dir = (activeRtl_ && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;
    if (surf->rootSlot != kNoSlot && ygNodes_[surf->rootSlot] != nullptr) {
      YGNodeRef rootYg = ygNodes_[surf->rootSlot];
      if (configDirty || YGNodeIsDirty(rootYg) || !aux_[surf->rootSlot].committedLayout.valid) {
        YGNodeCalculateLayout(rootYg, surf->widthDp, surf->heightDp, dir);
        ranLayout = true;
      }
    }
    // Calculate layout for detached Modal Yoga roots on this surface.
    if (activeModalCount_ > 0) {
      uint32_t hops = 0;
      for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
           s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
        const uint16_t slot = static_cast<uint16_t>(s);
        if (arena_.kindOf(slot) == kModal && modalRootYg_[slot] != nullptr) {
          if (configDirty || aux_[slot].modalLayoutDirty || YGNodeIsDirty(modalRootYg_[slot])) {
            const uint16_t kIdx = props_[slot].kindSlab;
            const float modalW = kIdx != kNoSlab ? modalPool_.at(kIdx).widthDp : 0.f;
            const float modalH = kIdx != kNoSlab ? modalPool_.at(kIdx).heightDp : 0.f;
            const float mw = modalW > 0.f ? modalW : surf->widthDp;
            const float mh = modalH > 0.f ? modalH : surf->heightDp;
            YGNodeCalculateLayout(modalRootYg_[slot], mw, mh, dir);
            aux_[slot].modalLayoutDirty = false;
            ranLayout = true;
          }
        }
      }
    }
    surfaceLayoutConfigDirty_[idx] = false;
  } catch (const std::exception &) {
    return CoreStatus::LayoutException;
  }

  // Collect live slots on this surface using reusable scratch buffers.
  auto &ordered = scratchOrdered_;
  ordered.clear();
  if (surf->rootSlot != kNoSlot) {
    auto &stack = scratchStack_;
    stack.clear();
    stack.push_back({static_cast<uint16_t>(surf->rootSlot), 0});
    while (!stack.empty()) {
      const DfsFrame f = stack.back();
      stack.pop_back();
      if (f.depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
      ordered.push_back(f.slot);
      // Push children in reverse using reusable `scratchKids_` so pop visits in exact sibling order.
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(f.slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], f.depth + 1});
      }
      scratchKids_.resize(mark);
    }
  }

  // Partition pending deletes strictly by `surfaceId` (multi-surface isolation, zero allocations).
  auto &surfaceDeletes = scratchSurfaceDeletes_;
  surfaceDeletes.clear();
  if (!pendingDeleteQueue_.empty()) {
    scratchRemainingDeletes_.clear();
    for (const auto &pd : pendingDeleteQueue_) {
      if (pd.surfaceId == surfaceId) {
        surfaceDeletes.push_back(pd.slot);
      } else {
        scratchRemainingDeletes_.push_back(pd);
      }
    }
    pendingDeleteQueue_.swap(scratchRemainingDeletes_);
  }

  // Optional mutant #3: deliberately emit DELETE before REMOVE to prove DST catches ordering bugs.
  auto emitPendingDeletes = [&]() {
    for (uint16_t slot : surfaceDeletes) {
      outBatch.putInt(kOpDelete);
      outBatch.putInt(arena_.tagOf(slot));
      aux_[slot].pendingDeleteOnWire = false;
      aux_[slot].committedChildren.clear();
    }
  };
  if (dstMutant_ == 3) emitPendingDeletes();

  // Emit OP_CREATE for newly created slots (fuses kText fragments into OP_CREATE to avoid a second OP_UPDATE_STATE).
  const float wScale = wireScale();
  for (uint16_t slot : ordered) {
    if (!aux_[slot].createdOnWire) {
      const int32_t tag = arena_.tagOf(slot);
      const Kind kind = arena_.kindOf(slot);
      outBatch.putInt(kOpCreate);
      outBatch.putInt(tag);
      outBatch.putInt(kind);
      const bool fuseText = (kind == kText && aux_[slot].textSlab != kNoSlab);
      if (fuseText) ensurePreparedTextForSlot(slot);
      encodePropsForSlot(outBatch, slot, wScale, activeRtl_, fuseText, activeFontScale_);
      aux_[slot].createdOnWire = true;
      aux_[slot].propsDirty = false;
      if (fuseText) {
        aux_[slot].stateDirty = false;
        aux_[slot].lastPreparedHandle = -1;
      }
    }
  }

  // Emit all OP_REMOVEs before any OP_INSERT or OP_DELETE so views are never double-parented.
  // Detach committed children of parents being deleted in this commit.
  for (uint16_t delSlot : surfaceDeletes) {
    auto &a = aux_[delSlot];
    if (a.committedChildren.empty()) continue;
    const int32_t parentTag = arena_.tagOf(delSlot);
    for (size_t i = a.committedChildren.size(); i > 0; --i) {
      const uint16_t oldCh = a.committedChildren[i - 1];
      outBatch.putInt(kOpRemove);
      outBatch.putInt(parentTag);
      outBatch.putInt(arena_.tagOf(oldCh));
      outBatch.putInt(static_cast<int32_t>(i - 1));
      if (aux_[oldCh].committedParent == delSlot) {
        aux_[oldCh].committedParent = kNoSlot;
        aux_[oldCh].insertedOnWire = false;
      }
    }
    a.committedChildren.clear();
  }

  // Minimal diff on dirty live parents (single-rotation O(1) path for list scroll, general diff otherwise).
  for (uint16_t slot : ordered) {
    auto &a = aux_[slot];
    if (!a.childrenDirty && !a.committedChildren.empty()) {
      bool anyDeleted = false;
      for (uint16_t oldCh : a.committedChildren) {
        if (arena_.stateOf(oldCh) == SlotState::PendingReclaim || arena_.stateOf(oldCh) == SlotState::Free) {
          anyDeleted = true;
          break;
        }
      }
      if (!anyDeleted) continue;
      a.childrenDirty = true;
    }
    if (!a.childrenDirty) continue;

    auto &nextChildren = scratchNextChildren_;
    nextChildren.clear();
    for (uint32_t ch = arena_.firstChildOf(slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
      nextChildren.push_back(static_cast<uint16_t>(ch));
    }
    if (nextChildren == a.committedChildren) {
      a.childrenDirty = false;
      continue;
    }

    const int32_t parentTag = arena_.tagOf(slot);
    const size_t oldN = a.committedChildren.size();
    const size_t newN = nextChildren.size();

    // Head-to-tail scroll recycle `[0, 1..N-1] -> [1..N-1, 0]` (emits 1 REMOVE + 1 INSERT).
    if (oldN >= 2 && oldN == newN && a.committedChildren[0] == nextChildren[newN - 1]) {
      bool isRot = true;
      for (size_t k = 0; k + 1 < newN; ++k) {
        if (a.committedChildren[k + 1] != nextChildren[k]) { isRot = false; break; }
      }
      if (isRot) {
        const uint16_t moved = a.committedChildren[0];
        outBatch.putInt(kOpRemove);
        outBatch.putInt(parentTag);
        outBatch.putInt(arena_.tagOf(moved));
        outBatch.putInt(0);
        aux_[moved].committedParent = kNoSlot;
        aux_[moved].insertedOnWire = false;
        a.committedChildren.erase(a.committedChildren.begin());
        continue;
      }
    }
    // Fast path: tail-to-head scroll recycle `[0..N-2, N-1] -> [N-1, 0..N-2]`.
    if (oldN >= 2 && oldN == newN && a.committedChildren[oldN - 1] == nextChildren[0]) {
      bool isRot = true;
      for (size_t k = 1; k < newN; ++k) {
        if (a.committedChildren[k - 1] != nextChildren[k]) { isRot = false; break; }
      }
      if (isRot) {
        const uint16_t moved = a.committedChildren[oldN - 1];
        outBatch.putInt(kOpRemove);
        outBatch.putInt(parentTag);
        outBatch.putInt(arena_.tagOf(moved));
        outBatch.putInt(static_cast<int32_t>(oldN - 1));
        aux_[moved].committedParent = kNoSlot;
        aux_[moved].insertedOnWire = false;
        a.committedChildren.pop_back();
        continue;
      }
    }

    // General O(oldN + newN) minimal surviving-children diff: keep surviving children whose
    // target order is strictly increasing attached on Kotlin to avoid redundant removeView/addView.
    if (scratchSlotToNextIdx_.size() < aux_.size()) {
      scratchSlotToNextIdx_.assign(aux_.size(), -1);
    }
    for (size_t j = 0; j < newN; ++j) {
      scratchSlotToNextIdx_[nextChildren[j]] = static_cast<int32_t>(j);
    }
    scratchKeepOld_.assign(oldN, 0);
    int32_t lastTarget = -1;
    for (size_t i = 0; i < oldN; ++i) {
      const uint16_t oldCh = a.committedChildren[i];
      const int32_t target = (oldCh < scratchSlotToNextIdx_.size()) ? scratchSlotToNextIdx_[oldCh] : -1;
      if (target > lastTarget && aux_[oldCh].committedParent == slot && aux_[oldCh].insertedOnWire) {
        scratchKeepOld_[i] = 1;
        lastTarget = target;
      }
    }
    for (size_t j = 0; j < newN; ++j) {
      scratchSlotToNextIdx_[nextChildren[j]] = -1;
    }
    for (size_t i = oldN; i > 0; --i) {
      if (scratchKeepOld_[i - 1] != 0) continue;
      const uint16_t oldCh = a.committedChildren[i - 1];
      outBatch.putInt(kOpRemove);
      outBatch.putInt(parentTag);
      outBatch.putInt(arena_.tagOf(oldCh));
      outBatch.putInt(static_cast<int32_t>(i - 1));
      if (aux_[oldCh].committedParent == slot) {
        aux_[oldCh].committedParent = kNoSlot;
        aux_[oldCh].insertedOnWire = false;
      }
    }
    size_t writePos = 0;
    for (size_t i = 0; i < oldN; ++i) {
      if (scratchKeepOld_[i] != 0) {
        a.committedChildren[writePos++] = a.committedChildren[i];
      }
    }
    a.committedChildren.resize(writePos);
  }

  // Safety net: detach any child about to be inserted that still has a `committedParent` != `slot`.
  for (uint16_t slot : ordered) {
    if (!aux_[slot].childrenDirty) continue;
    for (uint32_t ch32 = arena_.firstChildOf(slot); ch32 != kNoSlot;
         ch32 = arena_.nextSiblingOf(static_cast<uint16_t>(ch32))) {
      const uint16_t ch = static_cast<uint16_t>(ch32);
      const uint32_t oldP32 = aux_[ch].committedParent;
      if (oldP32 != kNoSlot && oldP32 != slot && oldP32 < aux_.size()) {
        const uint16_t oldP = static_cast<uint16_t>(oldP32);
        auto &oldKids = aux_[oldP].committedChildren;
        int32_t oldIdx = -1;
        for (size_t k = 0; k < oldKids.size(); ++k) {
          if (oldKids[k] == ch) {
            oldIdx = static_cast<int32_t>(k);
            oldKids.erase(oldKids.begin() + static_cast<ptrdiff_t>(k));
            break;
          }
        }
        outBatch.putInt(kOpRemove);
        outBatch.putInt(arena_.tagOf(oldP));
        outBatch.putInt(arena_.tagOf(ch));
        outBatch.putInt(oldIdx >= 0 ? oldIdx : 0);
        aux_[ch].committedParent = kNoSlot;
        aux_[ch].insertedOnWire = false;
      }
    }
  }

  // Emit root OP_INSERT and unattached child OP_INSERTs.
  if (surf->rootSlot != kNoSlot) {
    const uint16_t rootSlot = static_cast<uint16_t>(surf->rootSlot);
    if (!aux_[rootSlot].insertedOnWire) {
      const int32_t rootTag = arena_.tagOf(rootSlot);
      const Kind kind = arena_.kindOf(rootSlot);
      outBatch.putInt(kOpInsert);
      outBatch.putInt(surfaceId);
      outBatch.putInt(rootTag);
      outBatch.putInt(0);
      if (aux_[rootSlot].propsDirty) {
        outBatch.putInt(kOpUpdateProps);
        outBatch.putInt(rootTag);
        outBatch.putInt(kind);
        encodePropsForSlot(outBatch, rootSlot, wScale, activeRtl_);
      }
      if (kindHasState(kind) && aux_[rootSlot].stateDirty) {
        if (kind == kText) ensurePreparedTextForSlot(rootSlot);
        outBatch.putInt(kOpUpdateState);
        outBatch.putInt(rootTag);
        outBatch.putInt(kind);
        encodeStateForSlot(outBatch, rootSlot, wScale, activeFontScale_, activeRtl_);
        aux_[rootSlot].lastPreparedHandle = -1;
      }
      const CommittedLayout lm = computeCommittedLayout(rootSlot, wScale);
      encodeLayoutOp(outBatch, rootTag, lm);
      if (ygNodes_[rootSlot]) YGNodeSetHasNewLayout(ygNodes_[rootSlot], false);
      aux_[rootSlot].committedLayout = lm;
      aux_[rootSlot].insertedOnWire = true;
      aux_[rootSlot].propsDirty = false;
      aux_[rootSlot].stateDirty = false;
    }
  }

  for (uint16_t slot : ordered) {
    auto &a = aux_[slot];
    if (!a.childrenDirty) continue;
    auto &nextChildren = scratchNextChildren_;
    nextChildren.clear();
    for (uint32_t ch = arena_.firstChildOf(slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
      nextChildren.push_back(static_cast<uint16_t>(ch));
    }
    const int32_t parentTag = arena_.tagOf(slot);
    for (size_t i = 0; i < nextChildren.size(); ++i) {
      const uint16_t ch = nextChildren[i];
      if (aux_[ch].committedParent == slot && aux_[ch].insertedOnWire) continue;
      const int32_t chTag = arena_.tagOf(ch);
      const Kind chKind = arena_.kindOf(ch);
      outBatch.putInt(kOpInsert);
      outBatch.putInt(parentTag);
      outBatch.putInt(chTag);
      outBatch.putInt(static_cast<int32_t>(i));

      if (aux_[ch].propsDirty) {
        outBatch.putInt(kOpUpdateProps);
        outBatch.putInt(chTag);
        outBatch.putInt(chKind);
        encodePropsForSlot(outBatch, ch, wScale, activeRtl_);
        aux_[ch].propsDirty = false;
      }

      if (kindHasState(chKind) && (aux_[ch].stateDirty || (chKind != kText && !aux_[ch].committedLayout.valid))) {
        if (chKind == kText) ensurePreparedTextForSlot(ch);
        outBatch.putInt(kOpUpdateState);
        outBatch.putInt(chTag);
        outBatch.putInt(chKind);
        encodeStateForSlot(outBatch, ch, wScale, activeFontScale_, activeRtl_);
        aux_[ch].stateDirty = false;
        aux_[ch].lastPreparedHandle = -1;
      }
      const CommittedLayout lm = computeCommittedLayout(ch, wScale);
      encodeLayoutOp(outBatch, chTag, lm);
      if (ygNodes_[ch]) YGNodeSetHasNewLayout(ygNodes_[ch], false);
      aux_[ch].committedLayout = lm;
      aux_[ch].insertedOnWire = true;
      aux_[ch].committedParent = slot;

      if (chKind == kForeign) {
        appendForeignFrame(outBatch, chTag, lm, wScale, activeDensity_);
      }
    }
    a.committedChildren.assign(nextChildren.begin(), nextChildren.end());
    a.childrenDirty = false;
  }

  // Emit differential OP_UPDATE_PROPS / OP_UPDATE_STATE / OP_UPDATE_LAYOUT for changed nodes.
  for (uint16_t slot : ordered) {
    auto &a = aux_[slot];
    const int32_t tag = arena_.tagOf(slot);
    const Kind kind = arena_.kindOf(slot);
    if (a.propsDirty) {
      outBatch.putInt(kOpUpdateProps);
      outBatch.putInt(tag);
      outBatch.putInt(kind);
      encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
      a.propsDirty = false;
    }
    if (a.stateDirty && kindHasState(kind)) {
      if (kind == kText) ensurePreparedTextForSlot(slot);
      outBatch.putInt(kOpUpdateState);
      outBatch.putInt(tag);
      outBatch.putInt(kind);
      encodeStateForSlot(outBatch, slot, wScale, activeFontScale_, activeRtl_);
      a.stateDirty = false;
      a.lastPreparedHandle = -1;
    }
    if (ranLayout || !a.committedLayout.valid || configDirty) {
      YGNodeRef yg = ygNodes_[slot];
      if (!yg || YGNodeGetHasNewLayout(yg) || !a.committedLayout.valid || configDirty) {
        const CommittedLayout lm = computeCommittedLayout(slot, wScale);
        if (yg) YGNodeSetHasNewLayout(yg, false);
        if (lm != a.committedLayout) {
          const bool sizeChanged = (lm.wPxBits != a.committedLayout.wPxBits || lm.hPxBits != a.committedLayout.hPxBits);
          encodeLayoutOp(outBatch, tag, lm);
          a.committedLayout = lm;
          if (sizeChanged && props_[slot].radiusPercentMask != 0) {
            outBatch.putInt(kOpUpdateProps);
            outBatch.putInt(tag);
            outBatch.putInt(kind);
            encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
          }
          if (kind == kForeign) {
            appendForeignFrame(outBatch, tag, lm, wScale, activeDensity_);
          }
        }
      }
    }
  }

  // Emit OP_DELETE strictly after all OP_REMOVEs.
  if (dstMutant_ != 3) emitPendingDeletes();

  outBatch.putInt(kOpEnd);
  return CoreStatus::Ok;
}

template <typename T>
static inline void unpackYgVal(const T &v, int32_t &unitOut, float &valOut) noexcept {
  if constexpr (std::is_same_v<T, YGValue>) {
    if (v.unit == YGUnitPoint) {
      unitOut = kUnitPoint;
      valOut = v.value;
    } else if (v.unit == YGUnitPercent) {
      unitOut = kUnitPercent;
      valOut = v.value;
    } else if (v.unit == YGUnitAuto) {
      unitOut = kUnitAuto;
      valOut = 0.f;
    } else {
      unitOut = kUnitUndefined;
      valOut = 0.f;
    }
  } else {
    const float f = static_cast<float>(v);
    if (std::isnan(f)) {
      unitOut = kUnitUndefined;
      valOut = 0.f;
    } else {
      unitOut = kUnitPoint;
      valOut = f;
    }
  }
}

void DirectEngineCore::snapshotYogaBaseOp(
    YGNodeRef yg, int32_t propId, int32_t edge, int32_t &outUnit, float &outVal) const noexcept {
  outUnit = kUnitUndefined;
  outVal = 0.f;
  if (!yg) return;
  switch (propId) {
    case kStyleWidth: unpackYgVal(YGNodeStyleGetWidth(yg), outUnit, outVal); break;
    case kStyleHeight: unpackYgVal(YGNodeStyleGetHeight(yg), outUnit, outVal); break;
    case kStyleMinWidth: unpackYgVal(YGNodeStyleGetMinWidth(yg), outUnit, outVal); break;
    case kStyleMinHeight: unpackYgVal(YGNodeStyleGetMinHeight(yg), outUnit, outVal); break;
    case kStyleMaxWidth: unpackYgVal(YGNodeStyleGetMaxWidth(yg), outUnit, outVal); break;
    case kStyleMaxHeight: unpackYgVal(YGNodeStyleGetMaxHeight(yg), outUnit, outVal); break;
    case kStyleFlexBasis: unpackYgVal(YGNodeStyleGetFlexBasis(yg), outUnit, outVal); break;
    case kStyleMargin: unpackYgVal(YGNodeStyleGetMargin(yg, edgeFromCode(edge)), outUnit, outVal); break;
    case kStylePadding: unpackYgVal(YGNodeStyleGetPadding(yg, edgeFromCode(edge)), outUnit, outVal); break;
    case kStylePosition: unpackYgVal(YGNodeStyleGetPosition(yg, edgeFromCode(edge)), outUnit, outVal); break;
    case kStyleGap: unpackYgVal(YGNodeStyleGetGap(yg, gutterFromCode(edge)), outUnit, outVal); break;
    case kStyleFlex: unpackYgVal(YGNodeStyleGetFlex(yg), outUnit, outVal); break;
    case kStyleFlexGrow: unpackYgVal(YGNodeStyleGetFlexGrow(yg), outUnit, outVal); break;
    case kStyleFlexShrink: unpackYgVal(YGNodeStyleGetFlexShrink(yg), outUnit, outVal); break;
    case kStyleAspectRatio: unpackYgVal(YGNodeStyleGetAspectRatio(yg), outUnit, outVal); break;
    case kStyleDisplay:
      outUnit = kUnitPoint;
      outVal = static_cast<float>(wireCodeFromDisplay(YGNodeStyleGetDisplay(yg)));
      break;
    default: break;
  }
}

void DirectEngineCore::applyYogaAnimatedOp(YGNodeRef yg, const AnimatedLayoutOp &op) noexcept {
  if (!yg) return;
  const int32_t u = op.unit;
  const float v = op.val;
  switch (op.propId) {
    case kStyleWidth:
      if (u == kUnitPoint) YGNodeStyleSetWidth(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetWidthPercent(yg, v);
      else if (u == kUnitAuto) YGNodeStyleSetWidthAuto(yg);
      else YGNodeStyleSetWidth(yg, YGUndefined);
      break;
    case kStyleHeight:
      if (u == kUnitPoint) YGNodeStyleSetHeight(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetHeightPercent(yg, v);
      else if (u == kUnitAuto) YGNodeStyleSetHeightAuto(yg);
      else YGNodeStyleSetHeight(yg, YGUndefined);
      break;
    case kStyleMinWidth:
      if (u == kUnitPoint) YGNodeStyleSetMinWidth(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetMinWidthPercent(yg, v);
      else YGNodeStyleSetMinWidth(yg, YGUndefined);
      break;
    case kStyleMinHeight:
      if (u == kUnitPoint) YGNodeStyleSetMinHeight(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetMinHeightPercent(yg, v);
      else YGNodeStyleSetMinHeight(yg, YGUndefined);
      break;
    case kStyleMaxWidth:
      if (u == kUnitPoint) YGNodeStyleSetMaxWidth(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetMaxWidthPercent(yg, v);
      else YGNodeStyleSetMaxWidth(yg, YGUndefined);
      break;
    case kStyleMaxHeight:
      if (u == kUnitPoint) YGNodeStyleSetMaxHeight(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetMaxHeightPercent(yg, v);
      else YGNodeStyleSetMaxHeight(yg, YGUndefined);
      break;
    case kStyleFlexBasis:
      if (u == kUnitPoint) YGNodeStyleSetFlexBasis(yg, v);
      else if (u == kUnitPercent) YGNodeStyleSetFlexBasisPercent(yg, v);
      else if (u == kUnitAuto) YGNodeStyleSetFlexBasisAuto(yg);
      else YGNodeStyleSetFlexBasis(yg, YGUndefined);
      break;
    case kStyleMargin: {
      const YGEdge e = edgeFromCode(op.edge);
      if (u == kUnitPoint) YGNodeStyleSetMargin(yg, e, v);
      else if (u == kUnitPercent) YGNodeStyleSetMarginPercent(yg, e, v);
      else if (u == kUnitAuto) YGNodeStyleSetMarginAuto(yg, e);
      else YGNodeStyleSetMargin(yg, e, YGUndefined);
      break;
    }
    case kStylePadding: {
      const YGEdge e = edgeFromCode(op.edge);
      if (u == kUnitPoint) YGNodeStyleSetPadding(yg, e, v);
      else if (u == kUnitPercent) YGNodeStyleSetPaddingPercent(yg, e, v);
      else YGNodeStyleSetPadding(yg, e, YGUndefined);
      break;
    }
    case kStylePosition: {
      const YGEdge e = edgeFromCode(op.edge);
      if (u == kUnitPoint) YGNodeStyleSetPosition(yg, e, v);
      else if (u == kUnitPercent) YGNodeStyleSetPositionPercent(yg, e, v);
      else YGNodeStyleSetPosition(yg, e, YGUndefined);
      break;
    }
    case kStyleGap: {
      const YGGutter g = gutterFromCode(op.edge);
      if (u == kUnitPoint) YGNodeStyleSetGap(yg, g, v);
      else if (u == kUnitPercent) YGNodeStyleSetGapPercent(yg, g, v);
      else YGNodeStyleSetGap(yg, g, YGUndefined);
      break;
    }
    case kStyleFlex:
      YGNodeStyleSetFlex(yg, u == kUnitPoint ? v : YGUndefined);
      break;
    case kStyleFlexGrow:
      YGNodeStyleSetFlexGrow(yg, u == kUnitPoint ? v : YGUndefined);
      break;
    case kStyleFlexShrink:
      YGNodeStyleSetFlexShrink(yg, u == kUnitPoint ? v : YGUndefined);
      break;
    case kStyleAspectRatio:
      YGNodeStyleSetAspectRatio(yg, u == kUnitPoint ? v : YGUndefined);
      break;
    case kStyleDisplay: {
      YGNodeStyleSetDisplay(yg, displayFromCode(static_cast<int32_t>(v)));
      break;
    }
    default: break;
  }
}

void DirectEngineCore::restoreAnimatedLayoutBase(uint16_t slot) noexcept {
  YGNodeRef yg = ygNodes_[slot];
  if (!yg || aux_[slot].overrideSlab == kNoSlab) return;
  for (const auto &entry : overridePool_.at(aux_[slot].overrideSlab).ops) {
    AnimatedLayoutOp baseOp{entry.op.propId, entry.op.edge, entry.baseUnit, entry.baseVal};
    applyYogaAnimatedOp(yg, baseOp);
  }
}

void DirectEngineCore::reapplyAnimatedLayoutOverrides(uint16_t slot) noexcept {
  YGNodeRef yg = ygNodes_[slot];
  if (!yg || aux_[slot].overrideSlab == kNoSlab) return;
  auto &list = overridePool_.at(aux_[slot].overrideSlab).ops;
  for (auto &entry : list) {
    // Capture the freshly committed JS base style before re-imposing the active animated override.
    snapshotYogaBaseOp(yg, entry.op.propId, entry.op.edge, entry.baseUnit, entry.baseVal);
    applyYogaAnimatedOp(yg, entry.op);
  }
}

CoreStatus DirectEngineCore::runAnimatedLayoutPass(uint16_t changedSlot, std::vector<int32_t> &outLayoutOps) {
  outLayoutOps.clear();
  const auto *surf = arena_.surfaceAt(arena_.surfaceIdxOf(changedSlot));
  if (!surf || surf->rootSlot == kNoSlot) return CoreStatus::Ok;
  activeDensity_ = surf->density;
  activeFontScale_ = surf->fontScale;
  activeRtl_ = surf->rtl;

  // Clear any prepared-text handles left over from prior commits before Yoga runs measure callbacks,
  // so a text node not re-measured in this batch (e.g. edited under `display:none`) never references
  // an unrelated node's prepared layout index.
  {
    uint32_t hops = 0;
    for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
         s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
      aux_[static_cast<uint16_t>(s)].lastPreparedHandle = -1;
    }
  }

  // Walk upward to see if `changedSlot` lives inside a detached modal Yoga root.
  uint32_t modalAncestor = kNoSlot;
  uint32_t cur = changedSlot;
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (arena_.kindOf(s) == kModal && modalRootYg_[s] != nullptr) {
      modalAncestor = s;
      break;
    }
    cur = arena_.parentOf(s);
    ++hops;
  }

  try {
    if (lastPointScaleFactor_ != activeDensity_) {
      YGConfigSetPointScaleFactor(ygConfig_, activeDensity_);
      lastPointScaleFactor_ = activeDensity_;
    }
    const YGDirection dir = (activeRtl_ && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;
    uint16_t walkRoot = static_cast<uint16_t>(surf->rootSlot);
    if (modalAncestor != kNoSlot) {
      const uint16_t ms = static_cast<uint16_t>(modalAncestor);
      const uint16_t kIdx = props_[ms].kindSlab;
      const float modalW = kIdx != kNoSlab ? modalPool_.at(kIdx).widthDp : 0.f;
      const float modalH = kIdx != kNoSlab ? modalPool_.at(kIdx).heightDp : 0.f;
      const float mw = modalW > 0.f ? modalW : surf->widthDp;
      const float mh = modalH > 0.f ? modalH : surf->heightDp;
      YGNodeCalculateLayout(modalRootYg_[ms], mw, mh, dir);
      walkRoot = ms;
    } else if (ygNodes_[walkRoot] != nullptr) {
      YGNodeCalculateLayout(ygNodes_[walkRoot], surf->widthDp, surf->heightDp, dir);
    }

    auto &stack = scratchStack_;
    stack.clear();
    stack.push_back({walkRoot, 0});
    while (!stack.empty()) {
      const DfsFrame f = stack.back();
      stack.pop_back();
      if (f.depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
      const uint16_t s = f.slot;
      YGNodeRef yg = ygNodes_[s];
      if (aux_[s].createdOnWire && (!yg || YGNodeGetHasNewLayout(yg))) {
        const CommittedLayout lm = computeCommittedLayout(s, wireScale());
        if (yg) YGNodeSetHasNewLayout(yg, false);
        if (lm != aux_[s].committedLayout) {
          aux_[s].committedLayout = lm;
          outLayoutOps.push_back(arena_.tagOf(s));
          outLayoutOps.push_back(lm.xPxBits);
          outLayoutOps.push_back(lm.yPxBits);
          outLayoutOps.push_back(lm.wPxBits);
          outLayoutOps.push_back(lm.hPxBits);
          outLayoutOps.push_back(lm.padLPxBits);
          outLayoutOps.push_back(lm.padTPxBits);
          outLayoutOps.push_back(lm.padRPxBits);
          outLayoutOps.push_back(lm.padBPxBits);
          outLayoutOps.push_back(lm.displayNone);
        }
      }
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(s); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], f.depth + 1});
      }
      scratchKids_.resize(mark);
    }
  } catch (const std::exception &) {
    return CoreStatus::LayoutException;
  }
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::applyAnimatedLayout(
    int32_t tag,
    const AnimatedLayoutOp *ops,
    uint32_t count,
    std::vector<int32_t> &outLayoutOps) {
  outLayoutOps.clear();
  if (!ops || count == 0) return CoreStatus::Ok;
  if (count > 64) return CoreStatus::CapacityExceeded;
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return CoreStatus::Ok;

  auto &list = ensureOverrideBucket(slot).ops;
  for (uint32_t i = 0; i < count; ++i) {
    const AnimatedLayoutOp &op = ops[i];
    bool found = false;
    for (auto &entry : list) {
      if (entry.op.propId == op.propId && entry.op.edge == op.edge) {
        entry.op = op;
        found = true;
        break;
      }
    }
    if (!found && list.size() < 32) {
      AnimatedLayoutOverride ov{};
      ov.op = op;
      snapshotYogaBaseOp(yg, op.propId, op.edge, ov.baseUnit, ov.baseVal);
      list.push_back(ov);
    }
    applyYogaAnimatedOp(yg, op);
  }
  return runAnimatedLayoutPass(slot, outLayoutOps);
}

CoreStatus DirectEngineCore::clearAnimatedLayout(int32_t tag, std::vector<int32_t> &outLayoutOps) {
  outLayoutOps.clear();
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::Ok;
  if (aux_[slot].overrideSlab == kNoSlab) return CoreStatus::Ok;
  auto &list = overridePool_.at(aux_[slot].overrideSlab).ops;
  if (list.empty()) {
    overridePool_.release(aux_[slot].overrideSlab);
    return CoreStatus::Ok;
  }
  YGNodeRef yg = ygNodes_[slot];
  if (yg) {
    for (const auto &entry : list) {
      AnimatedLayoutOp restore{entry.op.propId, entry.op.edge, entry.baseUnit, entry.baseVal};
      applyYogaAnimatedOp(yg, restore);
    }
  }
  overridePool_.release(aux_[slot].overrideSlab);
  return runAnimatedLayoutPass(slot, outLayoutOps);
}

void DirectEngineCore::updateScrollOffset(int32_t tag, float offsetXDp, float offsetYDp) noexcept {
  if (!isDirectTag(tag)) return;
  const uint16_t slot = slotOfTag(tag);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < scrollOffsetTag_.size()) {
    scrollOffsetTag_[slot] = tag;
    scrollOffsetX_[slot] = sanitizeFloat(offsetXDp);
    scrollOffsetY_[slot] = sanitizeFloat(offsetYDp);
  }
}

void DirectEngineCore::updateListItemOffsets(
    const int32_t *tags,
    const float *xDp,
    const float *yDp,
    uint32_t count) noexcept {
  if (!tags || !xDp || !yDp || count == 0u) return;
  std::lock_guard<std::mutex> lock(scrollMutex_);
  const size_t cap = listPlacedTag_.size();
  for (uint32_t i = 0u; i < count; ++i) {
    const int32_t t = tags[i];
    if (!isDirectTag(t)) continue;
    const uint16_t slot = slotOfTag(t);
    if (slot < cap) {
      listPlacedTag_[slot] = t;
      listPlacedXDp_[slot] = sanitizeFloat(xDp[i]);
      listPlacedYDp_[slot] = sanitizeFloat(yDp[i]);
    }
  }
}

void DirectEngineCore::setAnimatedTransform(int32_t tag, float txDp, float tyDp, float sx, float sy) noexcept {
  if (!isDirectTag(tag)) return;
  const uint16_t slot = slotOfTag(tag);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < animTransformTag_.size()) {
    animTransformTag_[slot] = tag;
    animTxDp_[slot] = sanitizeFloat(txDp);
    animTyDp_[slot] = sanitizeFloat(tyDp);
    animSx_[slot] = sanitizeFloat(sx);
    animSy_[slot] = sanitizeFloat(sy);
  }
}

void DirectEngineCore::clearAnimatedTransform(int32_t tag) noexcept {
  if (!isDirectTag(tag)) return;
  const uint16_t slot = slotOfTag(tag);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < animTransformTag_.size() && animTransformTag_[slot] == tag) {
    animTransformTag_[slot] = 0;
  }
}

bool DirectEngineCore::getLayoutFrame(int32_t tag, LayoutRect &outRect) const noexcept {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return false;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return false;
  outRect.x = sanitizeFloat(YGNodeLayoutGetLeft(yg));
  outRect.y = sanitizeFloat(YGNodeLayoutGetTop(yg));
  outRect.width = sanitizeFloat(YGNodeLayoutGetWidth(yg));
  outRect.height = sanitizeFloat(YGNodeLayoutGetHeight(yg));
  return true;
}

bool DirectEngineCore::getBoundingClientRect(int32_t tag, bool includeTransform, LayoutRect &outRect) const noexcept {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return false;
  YGNodeRef selfYg = ygNodes_[slot];
  if (!selfYg) return false;

  float x = sanitizeFloat(YGNodeLayoutGetLeft(selfYg));
  float y = sanitizeFloat(YGNodeLayoutGetTop(selfYg));
  float w = sanitizeFloat(YGNodeLayoutGetWidth(selfYg));
  float h = sanitizeFloat(YGNodeLayoutGetHeight(selfYg));

  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < listPlacedTag_.size() && listPlacedTag_[slot] == tag) {
    x = listPlacedXDp_[slot];
    y = listPlacedYDp_[slot];
  }
  if (includeTransform) {
    const bool hasAnim = slot < animTransformTag_.size() && animTransformTag_[slot] == tag;
    const auto &p = props_[slot];
    const float tx = hasAnim ? animTxDp_[slot] : p.txDp;
    const float ty = hasAnim ? animTyDp_[slot] : p.tyDp;
    const float sx = hasAnim ? animSx_[slot] : p.sx;
    const float sy = hasAnim ? animSy_[slot] : p.sy;
    const float cx = x + w * 0.5f;
    const float cy = y + h * 0.5f;
    w *= std::abs(sx);
    h *= std::abs(sy);
    x = cx - w * 0.5f + tx;
    y = cy - h * 0.5f + ty;
  }

  uint32_t cur = arena_.parentOf(slot);
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t ps = static_cast<uint16_t>(cur);
    if (arena_.kindOf(ps) == kModal) break;  // Modal children live in their own Dialog window coordinate space.
    if (arena_.kindOf(ps) == kScroll && ps < scrollOffsetTag_.size() &&
        scrollOffsetTag_[ps] == arena_.tagOf(ps)) {
      x -= scrollOffsetX_[ps];
      y -= scrollOffsetY_[ps];
    }
    if (includeTransform) {
      const int32_t pTag = arena_.tagOf(ps);
      const bool hasAnim = ps < animTransformTag_.size() && animTransformTag_[ps] == pTag;
      const float pTx = hasAnim ? animTxDp_[ps] : props_[ps].txDp;
      const float pTy = hasAnim ? animTyDp_[ps] : props_[ps].tyDp;
      const float pSx = hasAnim ? animSx_[ps] : props_[ps].sx;
      const float pSy = hasAnim ? animSy_[ps] : props_[ps].sy;
      if (pSx != 1.f || pSy != 1.f) {
        const float pw = ygNodes_[ps] ? sanitizeFloat(YGNodeLayoutGetWidth(ygNodes_[ps])) : 0.f;
        const float ph = ygNodes_[ps] ? sanitizeFloat(YGNodeLayoutGetHeight(ygNodes_[ps])) : 0.f;
        const float pcx = pw * 0.5f;
        const float pcy = ph * 0.5f;
        const float absSx = std::abs(pSx);
        const float absSy = std::abs(pSy);
        x = pcx + (x - pcx) * pSx - (pSx < 0.f ? w * absSx : 0.f);
        y = pcy + (y - pcy) * pSy - (pSy < 0.f ? h * absSy : 0.f);
        w *= absSx;
        h *= absSy;
      }
      x += pTx;
      y += pTy;
    }
    if (ygNodes_[ps] != nullptr) {
      const int32_t pTag = arena_.tagOf(ps);
      if (ps < listPlacedTag_.size() && listPlacedTag_[ps] == pTag) {
        x += listPlacedXDp_[ps];
        y += listPlacedYDp_[ps];
      } else {
        x += sanitizeFloat(YGNodeLayoutGetLeft(ygNodes_[ps]));
        y += sanitizeFloat(YGNodeLayoutGetTop(ygNodes_[ps]));
      }
    }
    cur = arena_.parentOf(ps);
    ++hops;
  }

  outRect = LayoutRect{x, y, w, h};
  return true;
}

uint64_t DirectEngineCore::stateDigest64() const noexcept {
  uint64_t h = 0xcbf29ce484222325ULL;
  h = fnv1aMix(h, arena_.liveCount());
  h = fnv1aMix(h, arena_.allocatedCount());
  h = fnv1aMix(h, arena_.pendingReclaimCount());
  h = fnv1aMix(h, yogaAllocatedCount_);
  for (uint32_t s = 0; s < arena_.capacity(); ++s) {
    const uint16_t slot = static_cast<uint16_t>(s);
    const SlotState st = arena_.stateOf(slot);
    if (st == SlotState::Free) continue;
    h = fnv1aMix(h, (static_cast<uint64_t>(slot) << 32) | arena_.genOf(slot));
    h = fnv1aMix(h, (static_cast<uint64_t>(st) << 16) | static_cast<uint32_t>(arena_.kindOf(slot)));
    h = fnv1aMix(h, arena_.parentOf(slot));
    const auto &lm = aux_[slot].committedLayout;
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.xPxBits)) << 32) | static_cast<uint32_t>(lm.yPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.wPxBits)) << 32) | static_cast<uint32_t>(lm.hPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.padLPxBits)) << 32) | static_cast<uint32_t>(lm.padTPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.padRPxBits)) << 32) | static_cast<uint32_t>(lm.padBPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(lm.displayNone) << 1) | static_cast<uint64_t>(lm.rtl));
  }
  return h;
}

void DirectEngineCore::assertInvariants() const {
  arena_.assertInvariants();
  edgePool_.assertInvariants();
  decorPool_.assertInvariants();
  a11yPool_.assertInvariants();
  textPool_.assertInvariants();
  navPool_.assertInvariants();
  overridePool_.assertInvariants();
  scrollPool_.assertInvariants();
  inputPool_.assertInvariants();
  switchPool_.assertInvariants();
  spinnerPool_.assertInvariants();
  imagePool_.assertInvariants();
  modalPool_.assertInvariants();
  listPool_.assertInvariants();
  swipePool_.assertInvariants();
  blurPool_.assertInvariants();

  uint32_t expectedYoga = 0;
  uint32_t cEdge = 0, cDecor = 0, cA11y = 0, cText = 0, cNav = 0, cOv = 0;
  uint32_t cScroll = 0, cInput = 0, cSw = 0, cSpin = 0, cImg = 0, cMod = 0, cList = 0, cSwipe = 0, cBlur = 0;
  for (uint32_t s = 0; s < arena_.capacity(); ++s) {
    const uint16_t slot = static_cast<uint16_t>(s);
    const SlotState st = arena_.stateOf(slot);
    const auto &p = props_[slot];
    const auto &a = aux_[slot];
    if (st == SlotState::Allocated || st == SlotState::Live) {
      assert(ygNodes_[slot] != nullptr);
      ++expectedYoga;
      if (arena_.kindOf(slot) == kModal) {
        assert(modalRootYg_[slot] != nullptr);
        ++expectedYoga;
      } else {
        assert(modalRootYg_[slot] == nullptr);
      }
      if (p.edgeSlab != kNoSlab) { assert(edgePool_.isAlive(p.edgeSlab)); ++cEdge; }
      if (p.decorSlab != kNoSlab) { assert(decorPool_.isAlive(p.decorSlab)); ++cDecor; }
      if (p.a11ySlab != kNoSlab) { assert(a11yPool_.isAlive(p.a11ySlab)); ++cA11y; }
      if (a.textSlab != kNoSlab) { assert(textPool_.isAlive(a.textSlab)); ++cText; }
      if (a.navSlab != kNoSlab) { assert(navPool_.isAlive(a.navSlab)); ++cNav; }
      if (a.overrideSlab != kNoSlab) { assert(overridePool_.isAlive(a.overrideSlab)); ++cOv; }
      if (p.kindSlab != kNoSlab) {
        switch (arena_.kindOf(slot)) {
          case kScroll: assert(scrollPool_.isAlive(p.kindSlab)); ++cScroll; break;
          case kInput: assert(inputPool_.isAlive(p.kindSlab)); ++cInput; break;
          case kSwitch: assert(switchPool_.isAlive(p.kindSlab)); ++cSw; break;
          case kProgress: assert(spinnerPool_.isAlive(p.kindSlab)); ++cSpin; break;
          case kImage: assert(imagePool_.isAlive(p.kindSlab)); ++cImg; break;
          case kModal: assert(modalPool_.isAlive(p.kindSlab)); ++cMod; break;
          case kList: assert(listPool_.isAlive(p.kindSlab)); ++cList; break;
          case kSwipeRow: assert(swipePool_.isAlive(p.kindSlab)); ++cSwipe; break;
          case kBlur: assert(blurPool_.isAlive(p.kindSlab)); ++cBlur; break;
          default: assert(false && "Live non-kind slot holds kindSlab"); break;
        }
      }
    } else {
      assert(ygNodes_[slot] == nullptr);
      assert(modalRootYg_[slot] == nullptr);
      assert(p.kindSlab == kNoSlab);
      assert(p.edgeSlab == kNoSlab);
      assert(p.decorSlab == kNoSlab);
      assert(p.a11ySlab == kNoSlab);
      assert(a.textSlab == kNoSlab);
      assert(a.navSlab == kNoSlab);
      assert(a.overrideSlab == kNoSlab);
    }
  }
  assert(expectedYoga == yogaAllocatedCount_);
  assert(cEdge == edgePool_.liveCount());
  assert(cDecor == decorPool_.liveCount());
  assert(cA11y == a11yPool_.liveCount());
  assert(cText == textPool_.liveCount());
  assert(cNav == navPool_.liveCount());
  assert(cOv == overridePool_.liveCount());
  assert(cScroll == scrollPool_.liveCount());
  assert(cInput == inputPool_.liveCount());
  assert(cSw == switchPool_.liveCount());
  assert(cSpin == spinnerPool_.liveCount());
  assert(cImg == imagePool_.liveCount());
  assert(cMod == modalPool_.liveCount());
  assert(cList == listPool_.liveCount());
  assert(cSwipe == swipePool_.liveCount());
  assert(cBlur == blurPool_.liveCount());
  (void)expectedYoga;
  (void)cEdge; (void)cDecor; (void)cA11y; (void)cText; (void)cNav; (void)cOv;
  (void)cScroll; (void)cInput; (void)cSw; (void)cSpin; (void)cImg; (void)cMod;
  (void)cList; (void)cSwipe; (void)cBlur;
}

}  // namespace expo::sveltecore

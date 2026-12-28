#pragma once

// Shared internal wire/Yoga conversion helpers for DirectEngineCore translation units
// (`DirectEngineCore.cpp`, `CoreProps.cpp`, `CoreLayout.cpp`).

#include "DirectEngineCore.h"

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstring>
#include <limits>

namespace expo::sveltecore::detail {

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

inline float clampFinite(float v, float lo, float hi, float fallback = 0.f) noexcept {
  return std::isfinite(v) ? std::clamp(v, lo, hi) : fallback;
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

// Explicit wire-code -> Yoga enum mappers (immune to Yoga 2.x vs 3.x enum ordinal shifts such as YGJustifyAuto=0).
template <typename E, size_t N>
inline constexpr E enumFromCode(int32_t code, const E (&lut)[N], E fallback) noexcept {
  return (code >= 0 && static_cast<size_t>(code) < N) ? lut[code] : fallback;
}

inline YGEdge edgeFromCode(int32_t code) noexcept {
  static constexpr YGEdge kLut[] = {
      YGEdgeLeft, YGEdgeTop, YGEdgeRight, YGEdgeBottom, YGEdgeStart, YGEdgeEnd, YGEdgeHorizontal, YGEdgeVertical};
  return enumFromCode(code, kLut, YGEdgeAll);
}

inline YGGutter gutterFromCode(int32_t code) noexcept {
  static constexpr YGGutter kLut[] = {YGGutterColumn, YGGutterRow};
  return enumFromCode(code, kLut, YGGutterAll);
}

inline YGFlexDirection flexDirFromCode(int32_t code) noexcept {
  static constexpr YGFlexDirection kLut[] = {
      YGFlexDirectionColumn, YGFlexDirectionColumnReverse, YGFlexDirectionRow, YGFlexDirectionRowReverse};
  return enumFromCode(code, kLut, YGFlexDirectionColumn);
}

inline YGJustify justifyFromCode(int32_t code) noexcept {
  static constexpr YGJustify kLut[] = {
      YGJustifyFlexStart, YGJustifyCenter, YGJustifyFlexEnd, YGJustifySpaceBetween, YGJustifySpaceAround, YGJustifySpaceEvenly};
  return enumFromCode(code, kLut, YGJustifyFlexStart);
}

inline YGAlign alignFromCode(int32_t code) noexcept {
  static constexpr YGAlign kLut[] = {
      YGAlignAuto, YGAlignFlexStart, YGAlignCenter, YGAlignFlexEnd, YGAlignStretch,
      YGAlignBaseline, YGAlignSpaceBetween, YGAlignSpaceAround, YGAlignSpaceEvenly};
  return enumFromCode(code, kLut, YGAlignAuto);
}

inline YGWrap wrapFromCode(int32_t code) noexcept {
  static constexpr YGWrap kLut[] = {YGWrapNoWrap, YGWrapWrap, YGWrapWrapReverse};
  return enumFromCode(code, kLut, YGWrapNoWrap);
}

inline YGPositionType positionTypeFromCode(int32_t code) noexcept {
  static constexpr YGPositionType kLut[] = {YGPositionTypeStatic, YGPositionTypeRelative, YGPositionTypeAbsolute};
  return enumFromCode(code, kLut, YGPositionTypeRelative);
}

inline YGDisplay displayFromCode(int32_t code) noexcept {
  static constexpr YGDisplay kLut[] = {YGDisplayFlex, YGDisplayNone, YGDisplayContents};
  return enumFromCode(code, kLut, YGDisplayFlex);
}

inline YGOverflow overflowFromCode(int32_t code) noexcept {
  static constexpr YGOverflow kLut[] = {YGOverflowVisible, YGOverflowHidden, YGOverflowScroll};
  return enumFromCode(code, kLut, YGOverflowVisible);
}

inline YGDirection directionFromCode(int32_t code) noexcept {
  static constexpr YGDirection kLut[] = {YGDirectionInherit, YGDirectionLTR, YGDirectionRTL};
  return enumFromCode(code, kLut, YGDirectionInherit);
}

inline MeasureMode measureModeFromYg(YGMeasureMode mode) noexcept {
  return mode == YGMeasureModeExactly ? MeasureMode::Exactly
                                      : (mode == YGMeasureModeAtMost ? MeasureMode::AtMost : MeasureMode::Undefined);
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

inline void encodeTextRecords(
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
    out.putFloat(std::isnan(ts.minimumFontSizePx) ? ts.minimumFontSizePx : sanitizeFloat(ts.minimumFontSizePx * scale));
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
      out.putFloat(std::isnan(f.opacity) ? f.opacity : clampFinite(f.opacity, 0.f, 1.f, 1.f));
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

inline int32_t safeRoundedSpanPx(double origin, double extent) noexcept {
  if (!std::isfinite(origin) || !std::isfinite(extent)) return 0;
  const double diff = std::floor(origin + extent + 0.5) - std::floor(origin + 0.5);
  if (!std::isfinite(diff)) return 0;
  return static_cast<int32_t>(std::clamp(diff, -1e7, 1e7));
}

inline void appendForeignFrame(OutBatch &out, int32_t tag, const CommittedLayout &lm, float wScale, float density) {
  const float xWire = clampFinite(bitsToFloat(lm.xPxBits), -1e6f, 1e6f, 0.f);
  const float yWire = clampFinite(bitsToFloat(lm.yPxBits), -1e6f, 1e6f, 0.f);
  const float wWire = clampFinite(bitsToFloat(lm.wPxBits), 0.f, 1e6f, 0.f);
  const float hWire = clampFinite(bitsToFloat(lm.hPxBits), 0.f, 1e6f, 0.f);
  const float safeDensity = (std::isfinite(density) && density > 0.f) ? std::clamp(density, 0.1f, 32.f) : 1.f;
  if (std::isfinite(wScale) && wScale > 0.f && std::abs(wScale - safeDensity) < 1e-4f) {
    const int32_t rw = safeRoundedSpanPx(xWire, wWire);
    const int32_t rh = safeRoundedSpanPx(yWire, hWire);
    out.foreignFrames.push_back({tag, rw, rh, static_cast<float>(rw) / safeDensity, static_cast<float>(rh) / safeDensity});
  } else {
    const int32_t rw = safeRoundedSpanPx(static_cast<double>(xWire) * safeDensity, static_cast<double>(wWire) * safeDensity);
    const int32_t rh = safeRoundedSpanPx(static_cast<double>(yWire) * safeDensity, static_cast<double>(hWire) * safeDensity);
    out.foreignFrames.push_back({tag, rw, rh, wWire, hWire});
  }
}

}  // namespace expo::sveltecore::detail

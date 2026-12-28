#include "CoreInternal.h"

#include <chrono>

namespace expo::sveltecore {
using namespace detail;

static inline bool isLayoutStyleProp(int32_t propId) noexcept {
  return (propId >= 1000 && propId != kStyleDisplay && propId != kStyleDirection) ||
         propId == kPropScrollHorizontal ||
         propId == kPropInputTextStyle ||
         propId == kPropInputTextProp ||
         propId == kPropInputPlaceholder ||
         propId == kPropInputBehavior ||
         propId == kPropSpinnerStyle ||
         propId == kPropImageSource ||
         propId == kPropModalProps;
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
  uint32_t cursor = 0;
  CoreStatus res = CoreStatus::Ok;
  bool anyLayoutProp = false;
  while (cursor < opCount) {
    int32_t propId = 0;
    if (!readInt(ops, cursor, opCount, propId)) { res = CoreStatus::TruncatedCommand; break; }
    res = isUnset
        ? unsetSingleProp(slot, propId, ops, cursor, opCount)
        : applySingleProp(slot, propId, ops, cursor, opCount, strings, stringCount, rtl);
    if (res != CoreStatus::Ok) break;
    if (isLayoutStyleProp(propId)) {
      anyLayoutProp = true;
    }
  }
  if (res == CoreStatus::Ok) {
    if (aux_[slot].propsDirty || aux_[slot].stateDirty) {
      enqueueDirtySlot(slot);
    }
    if (anyLayoutProp || (ygNodes_[slot] != nullptr && YGNodeIsDirty(ygNodes_[slot]))) {
      markSlotLayoutDirty(slot);
    }
  }
  return res;
}

namespace {

inline std::optional<float> &borderWidthField(EdgePropsAux &e, int32_t edge) noexcept {
  switch (edge) {
    case 0: return e.borderL;
    case 1: return e.borderT;
    case 2: return e.borderR;
    case 3: return e.borderB;
    case 4: return e.borderStart;
    case 5: return e.borderEnd;
    default: return e.borderAll;
  }
}

inline std::optional<float> &borderRadiusField(EdgePropsAux &e, int32_t edge) noexcept {
  switch (edge) {
    case 1: return e.radiusTL;
    case 2: return e.radiusTR;
    case 3: return e.radiusBR;
    case 4: return e.radiusBL;
    case 5: return e.radiusTS;
    case 6: return e.radiusTE;
    case 7: return e.radiusBS;
    default: return e.radiusBE;
  }
}

inline std::optional<int32_t> &borderColorField(EdgePropsAux &e, int32_t edge) noexcept {
  switch (edge) {
    case 1: return e.borderColorL;
    case 2: return e.borderColorT;
    case 3: return e.borderColorR;
    case 4: return e.borderColorB;
    case 5: return e.borderColorStart;
    case 6: return e.borderColorEnd;
    default: return e.borderColorAll;
  }
}

inline bool readOptColor(const int32_t *ops, uint32_t &cursor, uint32_t end, bool &has, int32_t &argb) noexcept {
  int32_t flag = 0;
  if (!readInt(ops, cursor, end, flag) || !readInt(ops, cursor, end, argb)) return false;
  has = flag != 0;
  return true;
}

inline void putOptString(OutBatch &out, const std::string &s) {
  out.putInt(s.empty() ? -1 : out.addString(s));
}

inline float finiteGt(float v, float lo, float fallback) noexcept {
  return (std::isfinite(v) && v > lo) ? v : fallback;
}

inline float finiteGe(float v, float lo, float fallback) noexcept {
  return (std::isfinite(v) && v >= lo) ? v : fallback;
}

inline bool readSliceBounds(
    const int32_t *ops,
    uint32_t &cursor,
    uint32_t end,
    uint32_t maxCount,
    uint32_t &outStart,
    int32_t &outCount) noexcept {
  if (!readInt(ops, cursor, end, outCount) || outCount < 0 ||
      static_cast<uint32_t>(outCount) > maxCount ||
      cursor + static_cast<uint32_t>(outCount) > end) {
    return false;
  }
  outStart = cursor;
  cursor += static_cast<uint32_t>(outCount);
  return true;
}

inline void copyIntsAndSanitizedFloats(
    const int32_t *ops,
    uint32_t intStart,
    int32_t intCount,
    uint32_t floatStart,
    int32_t floatCount,
    std::vector<int32_t> &dstInts,
    std::vector<float> &dstFloats) {
  dstInts.assign(ops + intStart, ops + intStart + intCount);
  dstFloats.resize(static_cast<size_t>(floatCount));
  for (int32_t k = 0; k < floatCount; ++k) {
    dstFloats[static_cast<size_t>(k)] = sanitizeFloat(bitsToFloat(ops[floatStart + static_cast<uint32_t>(k)]));
  }
}

template <typename T>
inline const T &slabOrDefault(uint16_t slab, const SlabPool<T> &pool) noexcept {
  static const T kDefault{};
  return slab != kNoSlab ? pool.at(slab) : kDefault;
}

}  // namespace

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

  auto markMeasureDirty = [&]() noexcept {
    if (yg && YGNodeHasMeasureFunc(yg)) YGNodeMarkDirty(yg);
  };
  auto applyLength = [&](auto setPt, auto setPct, auto setAuto, uint8_t explicitBit) -> CoreStatus {
    int32_t unit = 0; float val = 0.f;
    if (!readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
    const bool bypassSanitize = (dstMutant_ == 35);
    const bool isFiniteVal = bypassSanitize || std::isfinite(val);
    if (explicitBit != 0u) {
      const bool isExp = isFiniteVal && (unit == kUnitPoint || unit == kUnitPercent);
      p.flags = isExp ? (p.flags | explicitBit) : (p.flags & ~explicitBit);
    }
    if (!yg) return CoreStatus::Ok;
    if (!isFiniteVal && (unit == kUnitPoint || unit == kUnitPercent)) {
      setPt(yg, YGUndefined);
    } else if (unit == kUnitPoint) {
      setPt(yg, bypassSanitize ? val : std::clamp(val, -1e6f, 1e6f));
    } else if (unit == kUnitPercent) {
      setPct(yg, bypassSanitize ? val : std::clamp(val, -1e4f, 1e4f));
    } else if (unit == kUnitAuto) {
      setAuto(yg);
    } else {
      setPt(yg, YGUndefined);
    }
    return CoreStatus::Ok;
  };
  auto applyBoundLength = [&](auto setPt, auto setPct) -> CoreStatus {
    int32_t unit = 0; float val = 0.f;
    if (!readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
    if (yg) {
      const bool bypassSanitize = (dstMutant_ == 35);
      if (!bypassSanitize && !std::isfinite(val) && (unit == kUnitPoint || unit == kUnitPercent)) {
        setPt(yg, YGUndefined);
      } else if (unit == kUnitPoint) {
        setPt(yg, bypassSanitize ? val : std::clamp(val, -1e6f, 1e6f));
      } else if (unit == kUnitPercent) {
        setPct(yg, bypassSanitize ? val : std::clamp(val, -1e4f, 1e4f));
      } else {
        setPt(yg, YGUndefined);
      }
    }
    return CoreStatus::Ok;
  };
  auto applyYgEnum = [&](auto setFn, auto mapFn) -> CoreStatus {
    int32_t v = 0;
    if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
    if (yg) setFn(yg, mapFn(v));
    return CoreStatus::Ok;
  };
  auto applyYgFloat = [&](auto setFn, float lo, float hi, bool requireNonNeg, bool requirePos) -> CoreStatus {
    float v = 0.f;
    if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
    if (yg) {
      if (dstMutant_ == 35) {
        setFn(yg, v);
      } else if (!std::isfinite(v) || (requireNonNeg && v < 0.f) || (requirePos && v <= 0.f)) {
        setFn(yg, YGUndefined);
      } else {
        setFn(yg, std::clamp(v, lo, hi));
      }
    }
    return CoreStatus::Ok;
  };
  auto applyYgEdge = [&](auto mapFn, auto setPt, auto setPct, auto setAuto) -> CoreStatus {
    int32_t edge = 0, unit = 0; float val = 0.f;
    if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, unit) || !readFloat(ops, cursor, end, val))
      return CoreStatus::TruncatedCommand;
    if (yg) {
      const auto e = mapFn(edge);
      const bool bypassSanitize = (dstMutant_ == 35);
      if (!bypassSanitize && !std::isfinite(val) && (unit == kUnitPoint || unit == kUnitPercent)) {
        setPt(yg, e, YGUndefined);
      } else if (unit == kUnitPoint) {
        setPt(yg, e, bypassSanitize ? val : std::clamp(val, -1e6f, 1e6f));
      } else if (unit == kUnitPercent) {
        setPct(yg, e, bypassSanitize ? val : std::clamp(val, -1e4f, 1e4f));
      } else if (unit == kUnitAuto) {
        setAuto(yg, e);
      } else {
        setPt(yg, e, YGUndefined);
      }
    }
    return CoreStatus::Ok;
  };
  auto noAutoEdge = [](YGNodeRef, auto) {};
  auto readA11yStr = [&](std::string A11yAux::*field) -> CoreStatus {
    if (!readStringIdx(ops, cursor, end, strings, stringCount, ensureA11yAux(slot).*field))
      return CoreStatus::TruncatedCommand;
    aux_[slot].propsDirty = true;
    return CoreStatus::Ok;
  };
  auto readKindInt = [&](Kind expect, auto assignFn) -> CoreStatus {
    int32_t v = 0;
    if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
    if (kind == expect) { assignFn(v); aux_[slot].propsDirty = true; }
    return CoreStatus::Ok;
  };
  auto readKindFloat = [&](Kind expect, auto assignFn) -> CoreStatus {
    float v = 0.f;
    if (!readFloat(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
    if (kind == expect) { assignFn(v); aux_[slot].propsDirty = true; }
    return CoreStatus::Ok;
  };
  auto readKindColor = [&](Kind expect, auto assignFn) -> CoreStatus {
    bool has = false; int32_t c = 0;
    if (!readOptColor(ops, cursor, end, has, c)) return CoreStatus::TruncatedCommand;
    if (kind == expect) { assignFn(has, c); aux_[slot].propsDirty = true; }
    return CoreStatus::Ok;
  };

  switch (propId) {
    // Yoga layout props
    case kStyleWidth: return applyLength(YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent, YGNodeStyleSetWidthAuto, NodeProps::kFlagHasExplicitWidth);
    case kStyleHeight: return applyLength(YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent, YGNodeStyleSetHeightAuto, NodeProps::kFlagHasExplicitHeight);
    case kStyleMinWidth: return applyBoundLength(YGNodeStyleSetMinWidth, YGNodeStyleSetMinWidthPercent);
    case kStyleMinHeight: return applyBoundLength(YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent);
    case kStyleMaxWidth: return applyBoundLength(YGNodeStyleSetMaxWidth, YGNodeStyleSetMaxWidthPercent);
    case kStyleMaxHeight: return applyBoundLength(YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent);
    case kStyleFlexBasis: return applyLength(YGNodeStyleSetFlexBasis, YGNodeStyleSetFlexBasisPercent, YGNodeStyleSetFlexBasisAuto, 0u);
    case kStyleFlexDirection: return applyYgEnum(YGNodeStyleSetFlexDirection, flexDirFromCode);
    case kStyleJustifyContent: return applyYgEnum(YGNodeStyleSetJustifyContent, justifyFromCode);
    case kStyleAlignItems: return applyYgEnum(YGNodeStyleSetAlignItems, alignFromCode);
    case kStyleAlignSelf: return applyYgEnum(YGNodeStyleSetAlignSelf, alignFromCode);
    case kStyleAlignContent: return applyYgEnum(YGNodeStyleSetAlignContent, alignFromCode);
    case kStyleFlexWrap: return applyYgEnum(YGNodeStyleSetFlexWrap, wrapFromCode);
    case kStylePositionType: return applyYgEnum(YGNodeStyleSetPositionType, positionTypeFromCode);
    case kStyleDisplay: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      if (yg) {
        const YGDisplay nextDisp = displayFromCode(v);
        if (YGNodeStyleGetDisplay(yg) != nextDisp) {
          YGNodeStyleSetDisplay(yg, nextDisp);
          markSurfaceStructuralDirty(arena_.surfaceIdxOf(slot));
        }
      }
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
      if (yg) {
        const YGDirection nextDir = directionFromCode(v);
        if (YGNodeStyleGetDirection(yg) != nextDir) {
          YGNodeStyleSetDirection(yg, nextDir);
          markSubtreeDirectionDirty(slot, rtl);
        }
      }
      return CoreStatus::Ok;
    }
    case kStyleFlex: return applyYgFloat(YGNodeStyleSetFlex, -1e4f, 1e4f, false, false);
    case kStyleFlexGrow: return applyYgFloat(YGNodeStyleSetFlexGrow, 0.f, 1e4f, true, false);
    case kStyleFlexShrink: return applyYgFloat(YGNodeStyleSetFlexShrink, 0.f, 1e4f, true, false);
    case kStyleAspectRatio: return applyYgFloat(YGNodeStyleSetAspectRatio, 1e-4f, 1e4f, false, true);
    case kStyleMargin: return applyYgEdge(edgeFromCode, YGNodeStyleSetMargin, YGNodeStyleSetMarginPercent, YGNodeStyleSetMarginAuto);
    case kStylePadding: return applyYgEdge(edgeFromCode, YGNodeStyleSetPadding, YGNodeStyleSetPaddingPercent, noAutoEdge);
    case kStylePosition: return applyYgEdge(edgeFromCode, YGNodeStyleSetPosition, YGNodeStyleSetPositionPercent, noAutoEdge);
    case kStyleGap: return applyYgEdge(gutterFromCode, YGNodeStyleSetGap, YGNodeStyleSetGapPercent, noAutoEdge);
    case kStyleBorderWidth: {
      int32_t edge = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
      const float safeBorder = (dstMutant_ == 35) ? val : clampFinite(val, 0.f, 1e4f, 0.f);
      borderWidthField(ensureEdgeAux(slot), edge) = safeBorder;
      syncYogaBordersForRtl(slot, resolveNodeRtl(slot, rtl));
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }

    // Common paint props
    case kPropBackgroundColor:
      if (!readInt(ops, cursor, end, p.backgroundColor)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropOpacity: {
      float op = 1.f;
      if (!readFloat(ops, cursor, end, op)) return CoreStatus::TruncatedCommand;
      p.opacity = clampFinite(op, 0.f, 1.f, 1.f);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderRadiusEdge:
    case kPropBorderRadiusPercent: {
      int32_t edge = 0; float val = 0.f;
      if (!readInt(ops, cursor, end, edge) || !readFloat(ops, cursor, end, val)) return CoreStatus::TruncatedCommand;
      const float safeRadius = clampFinite(val, 0.f, 1e5f, 0.f);
      const uint32_t bit = (edge >= 1 && edge <= 8) ? static_cast<uint32_t>(edge) : 0u;
      p.radiusPercentMask = static_cast<uint16_t>(
          propId == kPropBorderRadiusPercent ? (p.radiusPercentMask | (1u << bit)) : (p.radiusPercentMask & ~(1u << bit)));
      if (bit != 0u) borderRadiusField(ensureEdgeAux(slot), edge) = safeRadius;
      else p.radiusAll = safeRadius;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderColorEdge: {
      int32_t edge = 0, argb = 0;
      if (!readInt(ops, cursor, end, edge) || !readInt(ops, cursor, end, argb)) return CoreStatus::TruncatedCommand;
      borderColorField(ensureEdgeAux(slot), edge) = argb;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropBorderStyle: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.borderStyle = static_cast<uint8_t>(std::clamp(v, 0, 2));
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTransform: {
      float tx = 0.f, ty = 0.f, sx = 1.f, sy = 1.f, rot = 0.f;
      if (!readFloat(ops, cursor, end, tx) || !readFloat(ops, cursor, end, ty) ||
          !readFloat(ops, cursor, end, sx) || !readFloat(ops, cursor, end, sy) ||
          !readFloat(ops, cursor, end, rot))
        return CoreStatus::TruncatedCommand;
      if (dstMutant_ == 35) {
        p.txDp = tx; p.tyDp = ty; p.sx = sx; p.sy = sy; p.rotDeg = rot;
      } else {
        p.txDp = clampFinite(tx, -1e6f, 1e6f, 0.f);
        p.tyDp = clampFinite(ty, -1e6f, 1e6f, 0.f);
        p.sx = clampFinite(sx, -1e4f, 1e4f, 1.f);
        p.sy = clampFinite(sy, -1e4f, 1e4f, 1.f);
        p.rotDeg = clampFinite(rot, -1e6f, 1e6f, 0.f);
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTransformOrigin: {
      auto &d = ensureDecorAux(slot);
      float ox = 0.f, oy = 0.f;
      if (!readInt(ops, cursor, end, d.transformOrigin.xUnit) || !readFloat(ops, cursor, end, ox) ||
          !readInt(ops, cursor, end, d.transformOrigin.yUnit) || !readFloat(ops, cursor, end, oy))
        return CoreStatus::TruncatedCommand;
      d.transformOrigin.x = clampFinite(ox, -1e5f, 1e5f, 0.f);
      d.transformOrigin.y = clampFinite(oy, -1e5f, 1e5f, 0.f);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropPointerEvents: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      p.pointerEvents = static_cast<uint8_t>((v >= 0 && v <= 3) ? v : 0);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropElevation: {
      float z = 0.f, el = 0.f;
      if (!readFloat(ops, cursor, end, z) || !readFloat(ops, cursor, end, el))
        return CoreStatus::TruncatedCommand;
      p.zIndex = clampFinite(z, -1e5f, 1e5f, 0.f);
      p.elevationDp = clampFinite(el, -1e5f, 1e5f, 0.f);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropTestId: return readA11yStr(&A11yAux::testId);
    case kPropAccessibilityLabel: return readA11yStr(&A11yAux::accessibilityLabel);
    case kPropAccessibilityRole: return readA11yStr(&A11yAux::accessibilityRole);
    case kPropAccessible: {
      int32_t v = 0;
      if (!readInt(ops, cursor, end, v)) return CoreStatus::TruncatedCommand;
      // Tri-state: 1 = explicit true, 2 = explicit false (disables VoiceOver on iOS leaf views), 0 = unset.
      p.setAccessibleMode(v == 1 ? 1u : v == 2 ? 2u : 0u);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropHitSlop: {
      float l = 0.f, t = 0.f, r = 0.f, b = 0.f;
      if (!readFloat(ops, cursor, end, l) || !readFloat(ops, cursor, end, t) ||
          !readFloat(ops, cursor, end, r) || !readFloat(ops, cursor, end, b))
        return CoreStatus::TruncatedCommand;
      p.hitSlopL = clampFinite(l, 0.f, 1e5f, 0.f);
      p.hitSlopT = clampFinite(t, 0.f, 1e5f, 0.f);
      p.hitSlopR = clampFinite(r, 0.f, 1e5f, 0.f);
      p.hitSlopB = clampFinite(b, 0.f, 1e5f, 0.f);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropViewFlags:
      if (!readInt(ops, cursor, end, p.viewFlags)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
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
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ensureA11yAux(slot).a11y.hint))
        return CoreStatus::TruncatedCommand;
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
      auto &acts = ensureA11yAux(slot).a11y.actions;
      acts.clear();
      acts.reserve(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        a11y::Action act{};
        if (!readStringIdx(ops, cursor, end, strings, stringCount, act.name) ||
            !readStringIdx(ops, cursor, end, strings, stringCount, act.hasLabel, act.label))
          return CoreStatus::TruncatedCommand;
        acts.push_back(std::move(act));
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yMode: {
      int32_t mode = 0;
      if (!readInt(ops, cursor, end, mode)) return CoreStatus::TruncatedCommand;
      auto &a = ensureA11yAux(slot).a11y;
      a.liveRegion = static_cast<a11y::LiveRegion>(mode & 3);
      a.important = static_cast<a11y::Important>((mode >> 2) & 3);
      a.viewIsModal = ((mode >> 4) & 1) != 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropA11yRole:
      if (!readInt(ops, cursor, end, ensureA11yAux(slot).a11y.roleOrdinal)) return CoreStatus::TruncatedCommand;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropBoxShadow: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > 32) return CoreStatus::TruncatedCommand;
      auto &sh = ensureDecorAux(slot).shadows;
      sh.resize(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        int32_t inset = 0;
        if (!readFloat(ops, cursor, end, sh[i].offsetX) || !readFloat(ops, cursor, end, sh[i].offsetY) ||
            !readFloat(ops, cursor, end, sh[i].blurRadius) || !readFloat(ops, cursor, end, sh[i].spreadDistance) ||
            !readInt(ops, cursor, end, sh[i].color) || !readInt(ops, cursor, end, inset))
          return CoreStatus::TruncatedCommand;
        sh[i].offsetX = clampFinite(sh[i].offsetX, -1e5f, 1e5f, 0.f);
        sh[i].offsetY = clampFinite(sh[i].offsetY, -1e5f, 1e5f, 0.f);
        sh[i].blurRadius = clampFinite(sh[i].blurRadius, 0.f, 1e5f, 0.f);
        sh[i].spreadDistance = clampFinite(sh[i].spreadDistance, -1e5f, 1e5f, 0.f);
        sh[i].inset = inset != 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropFilter: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > 32) return CoreStatus::TruncatedCommand;
      auto &fl = ensureDecorAux(slot).filters;
      fl.resize(static_cast<size_t>(n));
      for (int32_t i = 0; i < n; ++i) {
        if (!readInt(ops, cursor, end, fl[i].op) || !readFloat(ops, cursor, end, fl[i].a) ||
            !readFloat(ops, cursor, end, fl[i].b) || !readFloat(ops, cursor, end, fl[i].c) ||
            !readInt(ops, cursor, end, fl[i].color))
          return CoreStatus::TruncatedCommand;
        fl[i].a = clampFinite(fl[i].a, -1e5f, 1e5f, 0.f);
        fl[i].b = clampFinite(fl[i].b, -1e5f, 1e5f, 0.f);
        fl[i].c = clampFinite(fl[i].c, -1e5f, 1e5f, 0.f);
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropLinearGradient: {
      int32_t n = 0;
      if (!readInt(ops, cursor, end, n) || n < 0 || n > expo::svelteengine::stylewire::kMaxGradientStops)
        return CoreStatus::TruncatedCommand;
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
          !readFloat(ops, cursor, end, g.x1) || !readFloat(ops, cursor, end, g.y1))
        return CoreStatus::TruncatedCommand;
      g.x0 = sanitizeFloat(g.x0); g.y0 = sanitizeFloat(g.y0);
      g.x1 = sanitizeFloat(g.x1); g.y1 = sanitizeFloat(g.y1);
      for (int32_t i = 0; i < n; ++i) {
        if (!readInt(ops, cursor, end, g.stops[i].color) || !readFloat(ops, cursor, end, g.stops[i].position))
          return CoreStatus::TruncatedCommand;
        g.stops[i].position = std::clamp(sanitizeFloat(g.stops[i].position), 0.f, 1.f);
      }
      auto &d = ensureDecorAux(slot);
      d.linearGradient = g;
      d.hasLinearGradient = true;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }

    // Scroll props
    case kPropScrollHorizontal: return readKindInt(kScroll, [&](int32_t v) { ensureScrollState(slot).horizontal = v != 0; });
    case kPropScrollIndicator: return readKindInt(kScroll, [&](int32_t v) { ensureScrollState(slot).showsIndicator = v != 0; });
    case kPropScrollEnabled: return readKindInt(kScroll, [&](int32_t v) { ensureScrollState(slot).scrollEnabled = v != 0; });
    case kPropScrollThrottle: return readKindFloat(kScroll, [&](float v) { ensureScrollState(slot).eventThrottle = clampFinite(v, 0.f, 1e5f, 0.f); });
    case kPropScrollDeceleration: return readKindFloat(kScroll, [&](float v) { ensureScrollState(slot).decelerationRate = clampFinite(v, 0.f, 1.f, 0.998f); });
    case kPropScrollKeyboardDismiss: return readKindInt(kScroll, [&](int32_t v) { ensureScrollState(slot).keyboardDismissMode = v; });
    case kPropScrollOverScroll: return readKindInt(kScroll, [&](int32_t v) { ensureScrollState(slot).overScrollMode = v; });
    case kPropScrollContentOffset: {
      float ox = 0.f, oy = 0.f;
      if (!readFloat(ops, cursor, end, ox) || !readFloat(ops, cursor, end, oy)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &sc = ensureScrollState(slot);
        sc.contentOffsetX = clampFinite(ox, -1e6f, 1e6f, 0.f);
        sc.contentOffsetY = clampFinite(oy, -1e6f, 1e6f, 0.f);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropScrollSnap: {
      int32_t paging = 0, align = 0, disMom = 0, sStart = 1, sEnd = 1; float interval = 0.f;
      if (!readInt(ops, cursor, end, paging) || !readFloat(ops, cursor, end, interval) ||
          !readInt(ops, cursor, end, align) || !readInt(ops, cursor, end, disMom) ||
          !readInt(ops, cursor, end, sStart) || !readInt(ops, cursor, end, sEnd))
        return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &sc = ensureScrollState(slot);
        sc.pagingEnabled = paging != 0; sc.snapToInterval = clampFinite(interval, 0.f, 1e6f, 0.f); sc.snapToAlignment = align;
        sc.disableIntervalMomentum = disMom != 0; sc.snapToStart = sStart != 0; sc.snapToEnd = sEnd != 0;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropScrollSnapOffsets: {
      uint32_t start = 0; int32_t count = 0;
      if (!readSliceBounds(ops, cursor, end, 256u, start, count)) return CoreStatus::TruncatedCommand;
      if (kind == kScroll) {
        auto &dst = ensureScrollState(slot).snapToOffsets;
        dst.resize(static_cast<size_t>(count));
        for (int32_t i = 0; i < count; ++i) dst[static_cast<size_t>(i)] = clampFinite(bitsToFloat(ops[start + static_cast<uint32_t>(i)]), -1e6f, 1e6f, 0.f);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }

    // View-kind props (Input, Switch, Spinner, Image, List, Swipe, Blur, Plugin, Canvas, Modal)
    case kPropInputTextProp: {
      std::string txt; int32_t ec = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, txt) || !readInt(ops, cursor, end, ec))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.text = std::move(txt); inp.mostRecentEventCount = ec;
        aux_[slot].propsDirty = true; aux_[slot].stateDirty = true;
        markMeasureDirty();
      }
      return CoreStatus::Ok;
    }
    case kPropInputTextStyle: {
      bool hasColor = false;
      int32_t color = 0, fw = 0, italic = 0, align = 0, allowScale = 1;
      float fs = 14.f, ls = 0.f, lh = 0.f, maxMult = std::numeric_limits<float>::quiet_NaN();
      std::string fam;
      if (!readFloat(ops, cursor, end, fs) || !readOptColor(ops, cursor, end, hasColor, color) ||
          !readInt(ops, cursor, end, fw) || !readInt(ops, cursor, end, italic) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, fam) ||
          !readFloat(ops, cursor, end, ls) || !readFloat(ops, cursor, end, lh) ||
          !readInt(ops, cursor, end, align) || !readInt(ops, cursor, end, allowScale) ||
          !readFloat(ops, cursor, end, maxMult))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.fontSizeDp = std::clamp(finiteGt(fs, 0.f, 14.f), 0.f, 1e4f);
        inp.hasColor = hasColor; inp.color = color; inp.fontWeight = fw;
        inp.italic = italic != 0; inp.fontFamily = std::move(fam);
        inp.letterSpacingDp = clampFinite(ls, -1e4f, 1e4f, 0.f);
        inp.lineHeightDp = std::clamp(finiteGe(lh, 0.f, 0.f), 0.f, 1e4f);
        inp.textAlign = align; inp.allowFontScaling = allowScale != 0;
        inp.maxFontSizeMultiplier = (std::isfinite(maxMult) && maxMult >= 0.f)
            ? std::clamp(maxMult, 0.f, 100.f)
            : std::numeric_limits<float>::quiet_NaN();
        aux_[slot].propsDirty = true;
        markMeasureDirty();
      }
      return CoreStatus::Ok;
    }
    case kPropInputPlaceholder: {
      std::string ph; bool hasColor = false; int32_t color = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ph) || !readOptColor(ops, cursor, end, hasColor, color))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.placeholder = std::move(ph); inp.hasPlaceholderColor = hasColor; inp.placeholderColor = color;
        aux_[slot].propsDirty = true;
        markMeasureDirty();
      }
      return CoreStatus::Ok;
    }
    case kPropInputBehavior: {
      int32_t sec = 0, multi = 0, edit = 1, maxLen = -1, pad = 1;
      if (!readInt(ops, cursor, end, sec) || !readInt(ops, cursor, end, multi) || !readInt(ops, cursor, end, edit) ||
          !readInt(ops, cursor, end, maxLen) || !readInt(ops, cursor, end, pad))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.secure = sec != 0; inp.multiline = multi != 0; inp.editable = edit != 0;
        inp.maxLength = maxLen; inp.includeFontPadding = pad != 0;
        aux_[slot].propsDirty = true;
        markMeasureDirty();
      }
      return CoreStatus::Ok;
    }
    case kPropInputKeyboard: {
      int32_t kb = 0, ac = 3, cor = -1;
      if (!readInt(ops, cursor, end, kb) || !readInt(ops, cursor, end, ac) || !readInt(ops, cursor, end, cor))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.keyboardType = kb; inp.autoCapitalize = ac; inp.autoCorrect = cor;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputReturnKey: {
      int32_t rk = 0, sb = 0;
      if (!readInt(ops, cursor, end, rk) || !readInt(ops, cursor, end, sb)) return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.returnKeyType = rk; inp.submitBehavior = sb;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputColors: {
      bool hasSel = false, hasCur = false; int32_t selC = 0, curC = 0;
      if (!readOptColor(ops, cursor, end, hasSel, selC) || !readOptColor(ops, cursor, end, hasCur, curC))
        return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.hasSelectionColor = hasSel; inp.selectionColor = selC;
        inp.hasCursorColor = hasCur; inp.cursorColor = curC;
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
        inp.autoFocus = af != 0; inp.selectTextOnFocus = sof != 0; inp.caretHidden = ch != 0;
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
        inp.selectionCode = sc; inp.selectionStart = ss; inp.selectionEnd = se;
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
        inp.autoComplete = std::move(ac); inp.importantForAutofill = imp; inp.showSoftInputOnFocus = soft;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputEvents: {
      int32_t csc = -1, scc = -1;
      if (!readInt(ops, cursor, end, csc) || !readInt(ops, cursor, end, scc)) return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.onContentSizeChangeCode = csc; inp.onScrollCode = scc;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropInputAlignment: {
      int32_t tav = 0, wd = 0;
      if (!readInt(ops, cursor, end, tav) || !readInt(ops, cursor, end, wd)) return CoreStatus::TruncatedCommand;
      if (kind == kInput) {
        auto &inp = ensureInputState(slot);
        inp.textAlignVertical = tav; inp.writingDirection = wd;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropSwitchValue: return readKindInt(kSwitch, [&](int32_t v) { ensureSwitchState(slot).value = v != 0; });
    case kPropSwitchEnabled: return readKindInt(kSwitch, [&](int32_t v) { ensureSwitchState(slot).enabled = v != 0; });
    case kPropSwitchThumb: return readKindColor(kSwitch, [&](bool h, int32_t c) { auto &s = ensureSwitchState(slot); s.hasThumb = h; s.thumbColor = c; });
    case kPropSwitchTrackFalse: return readKindColor(kSwitch, [&](bool h, int32_t c) { auto &s = ensureSwitchState(slot); s.hasTrackFalse = h; s.trackFalse = c; });
    case kPropSwitchTrackTrue: return readKindColor(kSwitch, [&](bool h, int32_t c) { auto &s = ensureSwitchState(slot); s.hasTrackTrue = h; s.trackTrue = c; });
    case kPropSwitchTrackTint: return readKindColor(kSwitch, [&](bool h, int32_t c) { auto &s = ensureSwitchState(slot); s.hasTrackTint = h; s.trackTint = c; });
    case kPropSpinnerStyle: return readKindInt(kProgress, [&](int32_t sc) { ensureSpinnerState(slot).styleCode = sc; markMeasureDirty(); });
    case kPropSpinnerAnimating: return readKindInt(kProgress, [&](int32_t v) { ensureSpinnerState(slot).animating = v != 0; });
    case kPropSpinnerColor: return readKindColor(kProgress, [&](bool h, int32_t c) { auto &sp = ensureSpinnerState(slot); sp.hasColor = h; sp.color = c; });
    case kPropSpinnerProgress: {
      int32_t indet = 1; float prog = 0.f;
      if (!readInt(ops, cursor, end, indet) || !readFloat(ops, cursor, end, prog)) return CoreStatus::TruncatedCommand;
      if (kind == kProgress) {
        auto &sp = ensureSpinnerState(slot);
        sp.indeterminate = indet != 0; sp.progress = clampFinite(prog, 0.f, 1.f, 0.f);
        aux_[slot].propsDirty = true;
      }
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
        im.widthDp = std::clamp(finiteGe(w, 0.f, 0.f), 0.f, 1e5f);
        im.heightDp = std::clamp(finiteGe(h, 0.f, 0.f), 0.f, 1e5f);
        im.scale = std::clamp(finiteGt(sc, 0.f, 1.f), 0.1f, 32.f);
        aux_[slot].propsDirty = true;
        markMeasureDirty();
      }
      return CoreStatus::Ok;
    }
    case kPropImageResizeMode: return readKindInt(kImage, [&](int32_t rm) { ensureImageState(slot).resizeMode = rm; });
    case kPropImageTint: return readKindColor(kImage, [&](bool h, int32_t c) { auto &im = ensureImageState(slot); im.hasTint = h; im.tintColor = c; });
    case kPropImageHeaders: {
      int32_t count = 0;
      if (!readInt(ops, cursor, end, count) || count < 0 || count > 64) return CoreStatus::TruncatedCommand;
      auto *dst = (kind == kImage) ? &ensureImageState(slot).headers : nullptr;
      if (dst) { dst->clear(); dst->reserve(static_cast<size_t>(count)); }
      for (int32_t i = 0; i < count; ++i) {
        std::string k, v;
        if (!readStringIdx(ops, cursor, end, strings, stringCount, k) ||
            !readStringIdx(ops, cursor, end, strings, stringCount, v))
          return CoreStatus::TruncatedCommand;
        if (dst) dst->emplace_back(std::move(k), std::move(v));
      }
      if (dst) aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropImageOptions: {
      std::string ck, rk; int32_t policy = 0, format = 0, transMs = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, ck) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, rk) ||
          !readInt(ops, cursor, end, policy) || !readInt(ops, cursor, end, format) || !readInt(ops, cursor, end, transMs))
        return CoreStatus::TruncatedCommand;
      if (kind == kImage) {
        auto &im = ensureImageState(slot);
        im.cacheKey = std::move(ck); im.recyclingKey = std::move(rk);
        im.cachePolicy = (policy >= 0 && policy <= 3) ? policy : 0;
        im.decodeFormat = (format == 1) ? 1 : 0;
        im.transitionMs = std::clamp(transMs, 0, 10000);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropListConfig: {
      int32_t totalCount = 0, flags = 0, overscan = 6, initialIndex = -1;
      float estDp = 96.f, padStartDp = 0.f, padEndDp = 0.f;
      if (!readInt(ops, cursor, end, totalCount) || !readFloat(ops, cursor, end, estDp) ||
          !readInt(ops, cursor, end, flags) || !readFloat(ops, cursor, end, padStartDp) ||
          !readFloat(ops, cursor, end, padEndDp) || !readInt(ops, cursor, end, overscan) ||
          !readInt(ops, cursor, end, initialIndex))
        return CoreStatus::TruncatedCommand;
      if (kind == kList) {
        auto &ls = ensureListState(slot);
        ls.totalCount = std::max(totalCount, 0);
        ls.estimatedItemDp = std::clamp(finiteGe(estDp, 1.f, 96.f), 1.f, 1e5f);
        ls.flags = flags;
        ls.padStartDp = clampFinite(padStartDp, 0.f, 1e5f, 0.f);
        ls.padEndDp = clampFinite(padEndDp, 0.f, 1e5f, 0.f);
        ls.overscan = std::clamp(overscan, 2, 64);
        ls.initialIndex = initialIndex;
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropListItem: {
      int32_t role = 0, itemIdx = -1; std::string key;
      if (!readInt(ops, cursor, end, role) || !readInt(ops, cursor, end, itemIdx) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, key))
        return CoreStatus::TruncatedCommand;
      p.setHasListItem(true);
      p.listRole = static_cast<uint8_t>((role >= 0 && role <= 3) ? role : 0);
      p.listItemIndex = itemIdx;
      if (!key.empty() || p.a11ySlab != kNoSlab) ensureA11yAux(slot).listItemKey = std::move(key);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    }
    case kPropSwipeConfig: {
      int32_t mode = 0, enabled = 1, pullDir = -1, reduceMotion = 0;
      float leftW = 0.f, rightW = 0.f, arm = 0.f, hyst = 12.f, linEnd = 56.f, maxPull = 76.f, pullArm = 50.f, pullDisarm = 42.f;
      std::string resetKey;
      if (!readInt(ops, cursor, end, mode) || !readInt(ops, cursor, end, enabled) ||
          !readFloat(ops, cursor, end, leftW) || !readFloat(ops, cursor, end, rightW) ||
          !readFloat(ops, cursor, end, arm) || !readFloat(ops, cursor, end, hyst) ||
          !readInt(ops, cursor, end, pullDir) || !readFloat(ops, cursor, end, linEnd) ||
          !readFloat(ops, cursor, end, maxPull) || !readFloat(ops, cursor, end, pullArm) ||
          !readFloat(ops, cursor, end, pullDisarm) || !readInt(ops, cursor, end, reduceMotion) ||
          !readStringIdx(ops, cursor, end, strings, stringCount, resetKey))
        return CoreStatus::TruncatedCommand;
      if (kind == kSwipeRow) {
        auto &sw = ensureSwipeState(slot);
        sw.mode = mode == 1 ? 1 : 0; sw.enabled = enabled != 0;
        sw.leftWidthDp = std::clamp(finiteGt(leftW, 0.f, 0.f), 0.f, 1e5f);
        sw.rightWidthDp = std::clamp(finiteGt(rightW, 0.f, 0.f), 0.f, 1e5f);
        sw.armDp = std::clamp(finiteGt(arm, 0.f, 0.f), 0.f, 1e5f);
        sw.hysteresisDp = std::clamp(finiteGe(hyst, 0.f, 12.f), 0.f, 1e5f);
        sw.pullDir = pullDir >= 0 ? 1 : -1;
        sw.linearEndDp = std::clamp(finiteGt(linEnd, 0.f, 56.f), 0.f, 1e5f);
        sw.maxPullDp = std::clamp(finiteGt(maxPull, 0.f, 76.f), 0.f, 1e5f);
        sw.pullArmDp = std::clamp(finiteGt(pullArm, 0.f, 50.f), 0.f, 1e5f);
        sw.pullDisarmDp = std::clamp(finiteGe(pullDisarm, 0.f, 42.f), 0.f, 1e5f);
        sw.reduceMotion = reduceMotion != 0; sw.resetKey = std::move(resetKey);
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
      float intensity = 50.f; std::string tint;
      if (!readFloat(ops, cursor, end, intensity) || !readStringIdx(ops, cursor, end, strings, stringCount, tint))
        return CoreStatus::TruncatedCommand;
      intensity = std::clamp(std::isfinite(intensity) ? intensity : 50.f, 0.f, 100.f);
      if (kind == kBlur) {
        auto &bl = ensureBlurState(slot);
        bl.intensity = intensity; bl.tint = std::move(tint);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropPluginProps: {
      std::string pluginType;
      uint32_t intStart = 0, floatStart = 0;
      int32_t intCount = 0, floatCount = 0, strCount = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, pluginType) ||
          !readSliceBounds(ops, cursor, end, kMaxPluginInts, intStart, intCount) ||
          !readSliceBounds(ops, cursor, end, kMaxPluginFloats, floatStart, floatCount) ||
          !readInt(ops, cursor, end, strCount) || strCount < 0 ||
          static_cast<uint32_t>(strCount) > kMaxPluginStrings || cursor + static_cast<uint32_t>(strCount) > end)
        return CoreStatus::TruncatedCommand;
      if (kind == kDirectPlugin) {
        auto &pl = ensurePluginState(slot);
        pl.pluginType = std::move(pluginType);
        copyIntsAndSanitizedFloats(ops, intStart, intCount, floatStart, floatCount, pl.ints, pl.floats);
        pl.strings.resize(static_cast<size_t>(strCount));
        for (int32_t k = 0; k < strCount; ++k) {
          if (!readStringIdx(ops, cursor, end, strings, stringCount, pl.strings[static_cast<size_t>(k)]))
            return CoreStatus::TruncatedCommand;
        }
        aux_[slot].propsDirty = true;
      } else {
        cursor += static_cast<uint32_t>(strCount);
      }
      return CoreStatus::Ok;
    }
    case kPropCanvasCommands: {
      uint32_t intStart = 0, floatStart = 0;
      int32_t intCount = 0, floatCount = 0;
      if (!readSliceBounds(ops, cursor, end, kMaxCanvasInts, intStart, intCount) ||
          !readSliceBounds(ops, cursor, end, kMaxCanvasFloats, floatStart, floatCount))
        return CoreStatus::TruncatedCommand;
      if (kind == kCanvas) {
        auto &cv = ensureCanvasState(slot);
        copyIntsAndSanitizedFloats(ops, intStart, intCount, floatStart, floatCount, cv.ops, cv.floats);
        aux_[slot].propsDirty = true;
      }
      return CoreStatus::Ok;
    }
    case kPropModalProps: {
      int32_t anim = 0, tr = 0, sb = 0, nb = 0, hw = 0, vis = 1;
      if (!readInt(ops, cursor, end, anim) || !readInt(ops, cursor, end, tr) || !readInt(ops, cursor, end, sb) ||
          !readInt(ops, cursor, end, nb) || !readInt(ops, cursor, end, hw) || !readInt(ops, cursor, end, vis))
        return CoreStatus::TruncatedCommand;
      if (kind == kModal) {
        auto &m = ensureModalState(slot);
        m.animationType = anim; m.transparent = tr != 0; m.statusBarTranslucent = sb != 0;
        m.navigationBarTranslucent = nb != 0; m.hardwareAccelerated = hw != 0; m.visible = vis != 0;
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
  const Kind kind = arena_.kindOf(slot);
  p.setPropsTouched(true);
  const auto *surf = arena_.surfaceAt(arena_.surfaceIdxOf(slot));
  const bool rtl = surf ? surf->rtl : false;

  auto unsetYgEdge = [&](auto mapFn, auto setFn) -> CoreStatus {
    int32_t code = 0;
    if (!readInt(ops, cursor, end, code)) return CoreStatus::TruncatedCommand;
    if (yg) setFn(yg, mapFn(code), YGUndefined);
    return CoreStatus::Ok;
  };
  auto withKind = [&](Kind expect, auto &pool, auto fn) {
    if (kind == expect && p.kindSlab != kNoSlab) fn(pool.at(p.kindSlab));
  };
  auto withA11y = [&](auto fn) { if (p.a11ySlab != kNoSlab) fn(a11yPool_.at(p.a11ySlab)); };
  auto withDecor = [&](auto fn) { if (p.decorSlab != kNoSlab) fn(decorPool_.at(p.decorSlab)); };

  switch (propId) {
    // Yoga-only unsets (return directly without marking paint propsDirty).
    case kStyleWidth: p.setHasExplicitWidth(false); if (yg) YGNodeStyleSetWidth(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleHeight: p.setHasExplicitHeight(false); if (yg) YGNodeStyleSetHeight(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleMinWidth: if (yg) YGNodeStyleSetMinWidth(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleMinHeight: if (yg) YGNodeStyleSetMinHeight(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleMaxWidth: if (yg) YGNodeStyleSetMaxWidth(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleMaxHeight: if (yg) YGNodeStyleSetMaxHeight(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleFlexBasis: if (yg) YGNodeStyleSetFlexBasisAuto(yg); return CoreStatus::Ok;
    case kStyleFlex: if (yg) YGNodeStyleSetFlex(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleFlexGrow: if (yg) YGNodeStyleSetFlexGrow(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleFlexShrink: if (yg) YGNodeStyleSetFlexShrink(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleAspectRatio: if (yg) YGNodeStyleSetAspectRatio(yg, YGUndefined); return CoreStatus::Ok;
    case kStyleDisplay:
      if (yg && YGNodeStyleGetDisplay(yg) != YGDisplayFlex) {
        YGNodeStyleSetDisplay(yg, YGDisplayFlex);
        markSurfaceStructuralDirty(arena_.surfaceIdxOf(slot));
      }
      return CoreStatus::Ok;
    case kStyleFlexDirection: if (yg) YGNodeStyleSetFlexDirection(yg, YGFlexDirectionColumn); return CoreStatus::Ok;
    case kStyleJustifyContent: if (yg) YGNodeStyleSetJustifyContent(yg, YGJustifyFlexStart); return CoreStatus::Ok;
    case kStyleAlignItems: if (yg) YGNodeStyleSetAlignItems(yg, YGAlignStretch); return CoreStatus::Ok;
    case kStyleAlignSelf: if (yg) YGNodeStyleSetAlignSelf(yg, YGAlignAuto); return CoreStatus::Ok;
    case kStyleAlignContent: if (yg) YGNodeStyleSetAlignContent(yg, YGAlignFlexStart); return CoreStatus::Ok;
    case kStyleFlexWrap: if (yg) YGNodeStyleSetFlexWrap(yg, YGWrapNoWrap); return CoreStatus::Ok;
    case kStylePositionType: if (yg) YGNodeStyleSetPositionType(yg, YGPositionTypeRelative); return CoreStatus::Ok;
    case kStyleDirection:
      if (yg && YGNodeStyleGetDirection(yg) != YGDirectionInherit) {
        YGNodeStyleSetDirection(yg, YGDirectionInherit);
        markSubtreeDirectionDirty(slot, rtl);
      }
      return CoreStatus::Ok;
    case kStyleMargin: return unsetYgEdge(edgeFromCode, YGNodeStyleSetMargin);
    case kStylePadding: return unsetYgEdge(edgeFromCode, YGNodeStyleSetPadding);
    case kStylePosition: return unsetYgEdge(edgeFromCode, YGNodeStyleSetPosition);
    case kStyleGap: return unsetYgEdge(gutterFromCode, YGNodeStyleSetGap);

    // Paint & kind unsets (all break to mark propsDirty = true).
    case kStyleOverflow: {
      const bool clip = (kind == kScroll || kind == kList);
      p.setClipsToBounds(clip);
      if (yg) YGNodeStyleSetOverflow(yg, kind == kScroll ? YGOverflowScroll : (kind == kList ? YGOverflowHidden : YGOverflowVisible));
      break;
    }
    case kStyleBorderWidth: {
      int32_t edge = 8;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (p.edgeSlab != kNoSlab) borderWidthField(edgePool_.at(p.edgeSlab), edge).reset();
      syncYogaBordersForRtl(slot, resolveNodeRtl(slot, rtl));
      break;
    }
    case kPropBackgroundColor: p.backgroundColor = 0; break;
    case kPropOpacity: p.opacity = 1.f; break;
    case kPropBorderRadiusEdge:
    case kPropBorderRadiusPercent: {
      int32_t edge = 0;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      const uint32_t bit = (edge >= 1 && edge <= 8) ? static_cast<uint32_t>(edge) : 0u;
      p.radiusPercentMask = static_cast<uint16_t>(p.radiusPercentMask & ~(1u << bit));
      if (bit != 0u) { if (p.edgeSlab != kNoSlab) borderRadiusField(edgePool_.at(p.edgeSlab), edge).reset(); }
      else p.radiusAll = 0.f;
      break;
    }
    case kPropBorderColorEdge: {
      int32_t edge = 0;
      if (!readInt(ops, cursor, end, edge)) return CoreStatus::TruncatedCommand;
      if (p.edgeSlab != kNoSlab) borderColorField(edgePool_.at(p.edgeSlab), edge).reset();
      break;
    }
    case kPropBorderStyle: p.borderStyle = 0; break;
    case kPropTransform: p.txDp = 0.f; p.tyDp = 0.f; p.sx = 1.f; p.sy = 1.f; p.rotDeg = 0.f; break;
    case kPropTransformOrigin: withDecor([](DecorAux &d) { d.transformOrigin = {}; }); break;
    case kPropBoxShadow: withDecor([](DecorAux &d) { d.shadows.clear(); }); break;
    case kPropFilter: withDecor([](DecorAux &d) { d.filters.clear(); }); break;
    case kPropLinearGradient: withDecor([](DecorAux &d) { d.hasLinearGradient = false; }); break;
    case kPropElevation: p.zIndex = 0.f; p.elevationDp = 0.f; break;
    case kPropPointerEvents: p.pointerEvents = 0; break;
    case kPropListItem:
      p.setHasListItem(false); p.listRole = 0; p.listItemIndex = -1;
      withA11y([](A11yAux &a) { a.listItemKey.clear(); });
      break;
    case kPropSwipeRole: p.swipeRole = 0; break;
    case kPropBlurConfig: withKind(kBlur, blurPool_, [](BlurState &b) { b.resetForReuse(); }); break;
    case kPropPluginProps: withKind(kDirectPlugin, pluginPool_, [](PluginState &pl) { pl.resetForReuse(); }); break;
    case kPropCanvasCommands: withKind(kCanvas, canvasPool_, [](CanvasState &cv) { cv.resetForReuse(); }); break;
    case kPropA11yValue: withA11y([](A11yAux &a) { a.a11y.value = a11y::Value{}; }); break;
    case kPropA11yActions: withA11y([](A11yAux &a) { a.a11y.actions.clear(); }); break;
    case kPropTestId: withA11y([](A11yAux &a) { a.testId.clear(); }); break;
    case kPropAccessibilityLabel: withA11y([](A11yAux &a) { a.accessibilityLabel.clear(); }); break;
    case kPropAccessible: p.setAccessibleMode(0u); break;
    case kPropAccessibilityRole: withA11y([](A11yAux &a) { a.accessibilityRole.clear(); }); break;
    case kPropA11yRole: withA11y([](A11yAux &a) { a.a11y.roleOrdinal = -1; }); break;
    case kPropA11yHint: withA11y([](A11yAux &a) { a.a11y.hint.clear(); }); break;
    case kPropScrollSnapOffsets: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.snapToOffsets.clear(); }); break;
    case kPropScrollThrottle: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.eventThrottle = 0.f; }); break;
    case kPropScrollContentOffset: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.contentOffsetX = 0.f; sc.contentOffsetY = 0.f; }); break;
    case kPropScrollSnap:
      withKind(kScroll, scrollPool_, [](ScrollState &sc) {
        sc.pagingEnabled = false; sc.snapToInterval = 0.f; sc.snapToAlignment = 0;
        sc.disableIntervalMomentum = false; sc.snapToStart = true; sc.snapToEnd = true;
      });
      break;
    case kPropScrollDeceleration: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.decelerationRate = 0.998f; }); break;
    case kPropScrollKeyboardDismiss: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.keyboardDismissMode = 0; }); break;
    case kPropScrollOverScroll: withKind(kScroll, scrollPool_, [](ScrollState &sc) { sc.overScrollMode = 0; }); break;
    case kPropInputColors: withKind(kInput, inputPool_, [](InputState &in) { in.hasSelectionColor = false; in.selectionColor = 0; in.hasCursorColor = false; in.cursorColor = 0; }); break;
    case kPropInputSelection: withKind(kInput, inputPool_, [](InputState &in) { in.selectionCode = -1; in.selectionStart = -1; in.selectionEnd = -1; }); break;
    case kPropInputAutofill: withKind(kInput, inputPool_, [](InputState &in) { in.autoComplete.clear(); in.importantForAutofill = 0; in.showSoftInputOnFocus = -1; }); break;
    case kPropInputAlignment: withKind(kInput, inputPool_, [](InputState &in) { in.textAlignVertical = 0; in.writingDirection = 0; }); break;
    case kPropSwitchThumb: withKind(kSwitch, switchPool_, [](SwitchState &sw) { sw.hasThumb = false; sw.thumbColor = 0; }); break;
    case kPropSwitchTrackFalse: withKind(kSwitch, switchPool_, [](SwitchState &sw) { sw.hasTrackFalse = false; sw.trackFalse = 0; }); break;
    case kPropSwitchTrackTrue: withKind(kSwitch, switchPool_, [](SwitchState &sw) { sw.hasTrackTrue = false; sw.trackTrue = 0; }); break;
    case kPropSwitchTrackTint: withKind(kSwitch, switchPool_, [](SwitchState &sw) { sw.hasTrackTint = false; sw.trackTint = 0; }); break;
    case kPropSpinnerColor: withKind(kProgress, spinnerPool_, [](SpinnerState &sp) { sp.hasColor = false; sp.color = 0; }); break;
    case kPropImageResizeMode: withKind(kImage, imagePool_, [](ImageState &im) { im.resizeMode = 0; }); break;
    default:
      return CoreStatus::InvalidOpcode;
  }
  aux_[slot].propsDirty = true;
  return CoreStatus::Ok;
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
  const auto tDecodeStart = std::chrono::steady_clock::now();
  uint32_t cursor = 0;
  bool batchEmitted = false;
  while (cursor < cmdCount) {
    int32_t op = 0;
    if (!readInt(cmds, cursor, cmdCount, op)) return CoreStatus::TruncatedCommand;
    switch (op) {
      case kCmdCreateSurface:
      case kCmdSetSurfaceConfig: {
        int32_t sid = 0, rtl = 0; float w = 0.f, h = 0.f, d = 1.f, fs = 1.f;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readFloat(cmds, cursor, cmdCount, w) ||
            !readFloat(cmds, cursor, cmdCount, h) || !readFloat(cmds, cursor, cmdCount, d) ||
            !readFloat(cmds, cursor, cmdCount, fs) || !readInt(cmds, cursor, cmdCount, rtl))
          return CoreStatus::TruncatedCommand;
        const CoreStatus st = (op == kCmdCreateSurface)
            ? createSurface(sid, w, h, d, fs, rtl != 0)
            : setSurfaceConfig(sid, w, h, d, fs, rtl != 0);
        if (st != CoreStatus::Ok) return st;
        break;
      }
      case kCmdDestroySurface: {
        int32_t sid = 0;
        if (!readInt(cmds, cursor, cmdCount, sid)) return CoreStatus::TruncatedCommand;
        if (outBatch && batchEmitted) return CoreStatus::InvalidStateTransition;
        const CoreStatus st = destroySurface(sid, outBatch);
        if (st != CoreStatus::Ok) return st;
        if (outBatch) batchEmitted = true;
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
        const CoreStatus st = (op == kCmdUnsetProp)
            ? unsetSingleProp(slot, propId, cmds, cursor, cmdCount)
            : applySingleProp(slot, propId, cmds, cursor, cmdCount, strings, stringCount, rtl);
        if (st != CoreStatus::Ok) return st;
        if (aux_[slot].propsDirty || aux_[slot].stateDirty) {
          enqueueDirtySlot(slot);
        }
        if (isLayoutStyleProp(propId) || (ygNodes_[slot] != nullptr && YGNodeIsDirty(ygNodes_[slot]))) {
          markSlotLayoutDirty(slot);
        }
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
        spec.minimumFontSizePx = (std::isfinite(minFontPx) && minFontPx >= 0.f)
            ? std::clamp(minFontPx, 0.f, 1e4f)
            : std::numeric_limits<float>::quiet_NaN();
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
          f.fontSizeDp = (std::isfinite(f.fontSizeDp) && f.fontSizeDp >= 0.f) ? std::min(f.fontSizeDp, 1e4f) : 14.f;
          f.letterSpacingDp = clampFinite(f.letterSpacingDp, -1e4f, 1e4f, 0.f);
          f.lineHeightDp = (std::isfinite(f.lineHeightDp) && f.lineHeightDp >= 0.f) ? std::min(f.lineHeightDp, 1e4f) : 0.f;
          f.maxFontSizeMultiplier = (std::isfinite(f.maxFontSizeMultiplier) && f.maxFontSizeMultiplier >= 0.f)
              ? std::min(f.maxFontSizeMultiplier, 100.f)
              : std::numeric_limits<float>::quiet_NaN();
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
            f.opacity = std::isfinite(f.opacity) ? std::clamp(f.opacity, 0.f, 1.f) : std::numeric_limits<float>::quiet_NaN();
            f.shadowDxDp = clampFinite(f.shadowDxDp, -1e4f, 1e4f, 0.f);
            f.shadowDyDp = clampFinite(f.shadowDyDp, -1e4f, 1e4f, 0.f);
            f.shadowRadiusDp = clampFinite(f.shadowRadiusDp, 0.f, 1e4f, 0.f);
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
        auto readNavColor = [&](nav::OptColor &c) -> bool {
          return readOptColor(cmds, cursor, cmdCount, c.set, c.argb);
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
              sc.detents[d] = std::isfinite(sc.detents[d]) ? std::clamp(sc.detents[d], -1.f, 1.f) : 0.5f;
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
                  !readNavColor(sc.navBarColor) ||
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
                !readNavColor(h.tintColor) || !readNavColor(h.bgColor) ||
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
                !readNavColor(t.tintColor) || !readNavColor(t.inactiveTintColor) ||
                !readNavColor(t.bgColor) || !readInt(cmds, cursor, cmdCount, t.hideLabels)) {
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
                !readNavColor(bar.tintColor) || !readNavColor(bar.bgColor) ||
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
            static_cast<uint32_t>(count) > cmdCount - cursor ||
            static_cast<uint32_t>(count) > kMaxSlots)
          return CoreStatus::TruncatedCommand;
        for (int32_t i = 0; i < count; ++i) {
          const int32_t rawSlot = cmds[cursor++];
          if (rawSlot < 0 || rawSlot >= static_cast<int32_t>(kMaxSlots)) {
            return CoreStatus::InvalidStateTransition;
          }
          const uint16_t s = static_cast<uint16_t>(rawSlot);
          const CoreStatus st = arena_.reclaimSlot(s);
          if (st != CoreStatus::Ok) return st;
        }
        break;
      }
      case kCmdCommit: {
        int32_t sid = 0, txLo = 0, txHi = 0;
        if (!readInt(cmds, cursor, cmdCount, sid) || !readInt(cmds, cursor, cmdCount, txLo) ||
            !readInt(cmds, cursor, cmdCount, txHi))
          return CoreStatus::TruncatedCommand;
        pendingDecodeUs_ = static_cast<uint32_t>(
            std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - tDecodeStart)
                .count());
        if (outBatch) {
          if (batchEmitted) return CoreStatus::InvalidStateTransition;
          const uint64_t txSeq = (static_cast<uint64_t>(static_cast<uint32_t>(txHi)) << 32) |
                                 static_cast<uint32_t>(txLo);
          const CoreStatus st = commit(sid, txSeq, *outBatch);
          if (st != CoreStatus::Ok) return st;
          batchEmitted = true;
        }
        break;
      }
      case kCmdSetVisibility: {
        int32_t target = 0, vis = 0;
        if (!readInt(cmds, cursor, cmdCount, target) || !readInt(cmds, cursor, cmdCount, vis))
          return CoreStatus::TruncatedCommand;
        if (vis < 0 || vis > static_cast<int32_t>(kVisBackground)) return CoreStatus::InvalidOpcode;
        const CoreStatus st = (arena_.findSurfaceIndex(target) >= 0)
            ? setSurfaceVisibility(target, static_cast<uint8_t>(vis))
            : setNodeVisibility(target, static_cast<uint8_t>(vis));
        if (st != CoreStatus::Ok) return st;
        break;
      }
      default:
        return CoreStatus::InvalidOpcode;
    }
  }
  return CoreStatus::Ok;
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
  const bool nodeRtl = resolveNodeRtl(slot, rtl);

  auto emitTracked = [&](uint32_t bit, bool active, int32_t recId, auto &&body) {
    if (!active && (emitted & bit) == 0u) return;
    r.begin(recId);
    body();
    emitted = active ? (emitted | bit) : (emitted & ~bit);
  };
  auto putScaled = [&](float v) { out.putFloat(sanitizeFloat(v * scale)); };

  emitTracked(1u << 0, p.backgroundColor != 0, kRecBackgroundColor, [&] { out.putInt(p.backgroundColor); });
  emitTracked(1u << 1, p.opacity != 1.f, kRecOpacity, [&] { out.putFloat(sanitizeFloat(p.opacity)); });

  const bool hasRad = p.radiusAll != 0.f || (e && (e->radiusTL || e->radiusTR || e->radiusBR || e->radiusBL ||
      e->radiusTS || e->radiusTE || e->radiusBS || e->radiusBE));
  emitTracked(1u << 2, hasRad, kRecBorderRadius, [&] {
    YGNodeRef yg = ygNodes_[slot];
    const float wDp = yg ? sanitizeFloat(YGNodeLayoutGetWidth(yg)) : 0.f;
    const float hDp = yg ? sanitizeFloat(YGNodeLayoutGetHeight(yg)) : 0.f;
    float radii[4] = {};
    resolveBorderRadii(p, e, nodeRtl, wDp, hDp, radii);
    for (float rv : radii) putScaled(rv);
  });

  const bool hasBW = e && (e->borderAll || e->borderL || e->borderT || e->borderR || e->borderB || e->borderStart || e->borderEnd);
  emitTracked(1u << 3, hasBW, kRecBorderWidth, [&] {
    float widths[4] = {};
    resolveBorderWidths(e, nodeRtl, widths);
    for (float wv : widths) putScaled(wv);
  });

  const bool hasBC = p.borderStyle != 0 || (e && (e->borderColorAll || e->borderColorL || e->borderColorT ||
      e->borderColorR || e->borderColorB || e->borderColorStart || e->borderColorEnd));
  emitTracked(1u << 4, hasBC, kRecBorderColor, [&] {
    const auto sides = resolveBorderSides(p, e, nodeRtl);
    out.putInt(expo::svelteengine::stylewire::uniformColor(sides));
    expo::svelteengine::stylewire::encodeSides(r, sides);
  });

  const bool hasTx = p.txDp != 0.f || p.tyDp != 0.f || p.sx != 1.f || p.sy != 1.f || p.rotDeg != 0.f;
  emitTracked(1u << 5, hasTx, kRecTransform, [&] {
    putScaled(p.txDp); putScaled(p.tyDp);
    out.putFloat(clampFinite(p.sx, -1e4f, 1e4f, 1.f));
    out.putFloat(clampFinite(p.sy, -1e4f, 1e4f, 1.f));
    out.putFloat(sanitizeFloat(p.rotDeg));
  });

  if (d) {
    if (d->transformOrigin.xUnit != 0 || d->transformOrigin.yUnit != 0) {
      auto scaledOrigin = d->transformOrigin;
      if (scaledOrigin.xUnit == 1) scaledOrigin.x = sanitizeFloat(scaledOrigin.x * scale);
      if (scaledOrigin.yUnit == 1) scaledOrigin.y = sanitizeFloat(scaledOrigin.y * scale);
      expo::svelteengine::stylewire::encodeOrigin(r, scaledOrigin);
    }
    if (!d->shadows.empty()) expo::svelteengine::stylewire::encodeShadows(r, d->shadows.data(), static_cast<int32_t>(d->shadows.size()));
    if (!d->filters.empty()) expo::svelteengine::stylewire::encodeFilters(r, d->filters.data(), static_cast<int32_t>(d->filters.size()));
    if (d->hasLinearGradient) expo::svelteengine::stylewire::encodeLinearGradient(r, d->linearGradient);
  }

  emitTracked(1u << 6, p.clipsToBounds(), kRecOverflow, [&] { out.putInt(p.clipsToBounds() ? 1 : 0); });
  emitTracked(1u << 7, p.pointerEvents != 0, kRecPointerEvents, [&] { out.putInt(p.pointerEvents); });
  emitTracked(1u << 8, p.zIndex != 0.f || p.elevationDp != 0.f, kRecElevation, [&] {
    out.putFloat(sanitizeFloat(p.zIndex)); putScaled(p.elevationDp);
  });

  if (p.hitSlopL != 0.f || p.hitSlopT != 0.f || p.hitSlopR != 0.f || p.hitSlopB != 0.f) {
    r.begin(kRecHitSlop);
    putScaled(p.hitSlopL); putScaled(p.hitSlopT); putScaled(p.hitSlopR); putScaled(p.hitSlopB);
  }
  if (p.accessibleMode() != 0u) { r.begin(kRecAccessible); out.putInt(static_cast<int32_t>(p.accessibleMode())); }
  if (p.viewFlags != 0) { r.begin(kRecViewFlags); out.putInt(p.viewFlags); }
  if (ax) {
    if (!ax->accessibilityRole.empty()) { r.begin(kRecAccessibilityRole); out.putInt(out.addString(ax->accessibilityRole)); }
    a11y::encode(r, ax->a11y);
    if (!ax->testId.empty()) { r.begin(kRecTestId); out.putInt(out.addString(ax->testId)); }
    if (!ax->accessibilityLabel.empty()) { r.begin(kRecAccessibilityLabel); out.putInt(out.addString(ax->accessibilityLabel)); }
  }
  if (p.hasListItem()) {
    r.begin(kPropListItem);
    out.putInt(p.listRole); out.putInt(p.listItemIndex);
    out.putInt((ax && !ax->listItemKey.empty()) ? out.addString(ax->listItemKey) : -1);
  }
  if (p.swipeRole != 0) { r.begin(kPropSwipeRole); out.putInt(p.swipeRole); }

  if (kind == kText && aux_[slot].textSlab != kNoSlab) {
    const auto &ts = textPool_.at(aux_[slot].textSlab).spec;
    const int32_t paraRtl = ts.baseWritingDirection >= 0 ? ts.baseWritingDirection : (nodeRtl ? 1 : 0);
    encodeTextRecords(r, ts, arena_.tagOf(slot), aux_[slot].lastPreparedHandle, paraRtl, scale, fontScale, includeTextFragments);
  } else if (kind == kScroll) {
    const auto &sc = slabOrDefault(p.kindSlab, scrollPool_);
    r.begin(kRecHorizontal); out.putInt(sc.horizontal ? 1 : 0);
    r.begin(kRecShowsScrollIndicator); out.putInt(sc.showsIndicator ? 1 : 0);
    r.begin(kRecScrollEnabled); out.putInt(sc.scrollEnabled ? 1 : 0);
    r.begin(kRecScrollEventThrottle); out.putFloat(sanitizeFloat(sc.eventThrottle));
    if (sc.contentOffsetX != 0.f || sc.contentOffsetY != 0.f) {
      r.begin(kRecScrollContentOffset); putScaled(sc.contentOffsetX); putScaled(sc.contentOffsetY);
    }
    r.begin(kRecScrollSnap);
    out.putInt(sc.pagingEnabled ? 1 : 0); putScaled(sc.snapToInterval); out.putInt(sc.snapToAlignment);
    out.putInt(sc.disableIntervalMomentum ? 1 : 0); out.putInt(sc.snapToStart ? 1 : 0); out.putInt(sc.snapToEnd ? 1 : 0);
    if (!sc.snapToOffsets.empty()) {
      r.begin(kRecScrollSnapOffsets);
      out.putInt(static_cast<int32_t>(sc.snapToOffsets.size()));
      for (float off : sc.snapToOffsets) putScaled(off);
    }
    r.begin(kRecScrollDecelerationRate); out.putFloat(sanitizeFloat(sc.decelerationRate));
    r.begin(kRecScrollKeyboardDismiss); out.putInt(sc.keyboardDismissMode);
    r.begin(kRecScrollOverScroll); out.putInt(sc.overScrollMode);
  } else if (kind == kInput) {
    const auto &in = slabOrDefault(p.kindSlab, inputPool_);
    r.begin(kPropInputTextStyle);
    putScaled(in.fontSizeDp); optColorToBatch(out, in.hasColor, in.color); out.putInt(in.fontWeight);
    out.putInt(in.italic ? 1 : 0); putOptString(out, in.fontFamily);
    putScaled(in.letterSpacingDp); putScaled(in.lineHeightDp);
    out.putInt(in.textAlign); out.putInt(in.allowFontScaling ? 1 : 0); out.putFloat(in.maxFontSizeMultiplier);
    r.begin(kPropInputTextProp); out.putInt(out.addString(in.text)); out.putInt(in.mostRecentEventCount);
    r.begin(kPropInputPlaceholder); putOptString(out, in.placeholder); optColorToBatch(out, in.hasPlaceholderColor, in.placeholderColor);
    r.begin(kPropInputBehavior);
    out.putInt(in.secure ? 1 : 0); out.putInt(in.multiline ? 1 : 0); out.putInt(in.editable ? 1 : 0);
    out.putInt(in.maxLength); out.putInt(in.includeFontPadding ? 1 : 0);
    r.begin(kPropInputKeyboard); out.putInt(in.keyboardType); out.putInt(in.autoCapitalize); out.putInt(in.autoCorrect);
    r.begin(kPropInputReturnKey); out.putInt(in.returnKeyType); out.putInt(in.submitBehavior);
    r.begin(kPropInputColors); optColorToBatch(out, in.hasSelectionColor, in.selectionColor); optColorToBatch(out, in.hasCursorColor, in.cursorColor);
    r.begin(kPropInputFocusFlags); out.putInt(in.autoFocus ? 1 : 0); out.putInt(in.selectTextOnFocus ? 1 : 0); out.putInt(in.caretHidden ? 1 : 0);
    r.begin(kPropInputSelection); out.putInt(in.selectionCode); out.putInt(in.selectionStart); out.putInt(in.selectionEnd);
    r.begin(kPropInputAutofill); putOptString(out, in.autoComplete); out.putInt(in.importantForAutofill); out.putInt(in.showSoftInputOnFocus);
    r.begin(kPropInputEvents); out.putInt(in.onContentSizeChangeCode); out.putInt(in.onScrollCode);
    if (in.textAlignVertical != 0 || in.writingDirection != 0) {
      r.begin(kPropInputAlignment); out.putInt(in.textAlignVertical); out.putInt(in.writingDirection);
    }
  } else if (kind == kSwitch) {
    const auto &sw = slabOrDefault(p.kindSlab, switchPool_);
    r.begin(kPropSwitchValue); out.putInt(sw.value ? 1 : 0);
    r.begin(kPropSwitchEnabled); out.putInt(sw.enabled ? 1 : 0);
    r.begin(kPropSwitchThumb); optColorToBatch(out, sw.hasThumb, sw.thumbColor);
    r.begin(kPropSwitchTrackFalse); optColorToBatch(out, sw.hasTrackFalse, sw.trackFalse);
    r.begin(kPropSwitchTrackTrue); optColorToBatch(out, sw.hasTrackTrue, sw.trackTrue);
    r.begin(kPropSwitchTrackTint); optColorToBatch(out, sw.hasTrackTint, sw.trackTint);
  } else if (kind == kProgress) {
    const auto &sp = slabOrDefault(p.kindSlab, spinnerPool_);
    r.begin(kPropSpinnerStyle); out.putInt(sp.styleCode);
    r.begin(kPropSpinnerAnimating); out.putInt(sp.animating ? 1 : 0);
    r.begin(kPropSpinnerColor); optColorToBatch(out, sp.hasColor, sp.color);
    r.begin(kPropSpinnerProgress); out.putInt(sp.indeterminate ? 1 : 0); out.putFloat(clampFinite(sp.progress, 0.f, 1.f, 0.f));
  } else if (kind == kImage) {
    const auto &im = slabOrDefault(p.kindSlab, imagePool_);
    r.begin(kPropImageSource); putOptString(out, im.uri);
    out.putFloat(clampFinite(im.widthDp, 0.f, 1e5f, 0.f));
    out.putFloat(clampFinite(im.heightDp, 0.f, 1e5f, 0.f));
    out.putFloat(clampFinite(im.scale, 0.1f, 32.f, 1.f));
    r.begin(kPropImageResizeMode); out.putInt(im.resizeMode);
    r.begin(kPropImageTint); optColorToBatch(out, im.hasTint, im.tintColor);
    if (!im.headers.empty()) {
      r.begin(kPropImageHeaders);
      out.putInt(static_cast<int32_t>(im.headers.size()));
      for (const auto &kv : im.headers) { out.putInt(out.addString(kv.first)); out.putInt(out.addString(kv.second)); }
    }
    if (!im.cacheKey.empty() || !im.recyclingKey.empty() || im.cachePolicy != 0 || im.decodeFormat != 0 || im.transitionMs != 0) {
      r.begin(kPropImageOptions);
      putOptString(out, im.cacheKey); putOptString(out, im.recyclingKey);
      out.putInt(im.cachePolicy); out.putInt(im.decodeFormat); out.putInt(im.transitionMs);
    }
  } else if (kind == kModal) {
    const auto &m = slabOrDefault(p.kindSlab, modalPool_);
    r.begin(kPropModalProps);
    out.putInt(m.animationType); out.putInt(m.transparent ? 1 : 0); out.putInt(m.statusBarTranslucent ? 1 : 0);
    out.putInt(m.navigationBarTranslucent ? 1 : 0); out.putInt(m.hardwareAccelerated ? 1 : 0); out.putInt(m.visible ? 1 : 0);
  } else if (kind == kList) {
    const auto &ls = slabOrDefault(p.kindSlab, listPool_);
    r.begin(kPropListConfig);
    out.putInt(ls.totalCount); putScaled(ls.estimatedItemDp); out.putInt(ls.flags);
    putScaled(ls.padStartDp); putScaled(ls.padEndDp); out.putInt(ls.overscan); out.putInt(ls.initialIndex);
  } else if (kind == kSwipeRow) {
    const auto &sw = slabOrDefault(p.kindSlab, swipePool_);
    r.begin(kPropSwipeConfig);
    out.putInt(sw.mode); out.putInt(sw.enabled ? 1 : 0);
    putScaled(sw.leftWidthDp); putScaled(sw.rightWidthDp); putScaled(sw.armDp); putScaled(sw.hysteresisDp);
    out.putInt(sw.pullDir);
    putScaled(sw.linearEndDp); putScaled(sw.maxPullDp); putScaled(sw.pullArmDp); putScaled(sw.pullDisarmDp);
    out.putInt(sw.reduceMotion ? 1 : 0); putOptString(out, sw.resetKey);
  } else if (kind == kBlur) {
    const auto &bl = slabOrDefault(p.kindSlab, blurPool_);
    r.begin(kPropBlurConfig); out.putFloat(sanitizeFloat(bl.intensity)); putOptString(out, bl.tint);
  } else if (kind == kDirectPlugin) {
    const auto &pl = slabOrDefault(p.kindSlab, pluginPool_);
    r.begin(kPropPluginProps);
    putOptString(out, pl.pluginType);
    out.putInt(static_cast<int32_t>(pl.ints.size()));
    for (int32_t v : pl.ints) out.putInt(v);
    out.putInt(static_cast<int32_t>(pl.floats.size()));
    for (float fv : pl.floats) out.putFloat(sanitizeFloat(fv));
    out.putInt(static_cast<int32_t>(pl.strings.size()));
    for (const auto &sv : pl.strings) out.putInt(out.addString(sv));
  } else if (kind == kCanvas) {
    const auto &cv = slabOrDefault(p.kindSlab, canvasPool_);
    r.begin(kPropCanvasCommands);
    out.putInt(static_cast<int32_t>(cv.ops.size()));
    for (int32_t v : cv.ops) out.putInt(v);
    out.putInt(static_cast<int32_t>(cv.floats.size()));
    for (float fv : cv.floats) out.putFloat(sanitizeFloat(fv));
  } else if (isNavKind(kind) && aux_[slot].navSlab != kNoSlab) {
    const auto &ns = navPool_.at(aux_[slot].navSlab);
    if (dstMutant_ == 5 && kind == kScreen) {
      // Mutant #5: skew activityState/initialDetent clamp parity across NavBinaryWire.
      nav::NavSpec skewed = ns;
      skewed.screen.activityState = (skewed.screen.activityState + 1) % 3;
      r.count += nav::encodeNavRecords(out, skewed);
    } else {
      r.count += nav::encodeNavRecords(out, ns);
    }
  }
  r.finish();
}

void DirectEngineCore::ensurePreparedTextForSlot(uint16_t slot) {
  // Skip redundant second measurement when Yoga already measured this slot in the current commit
  // (e.g. a C++ `TextMeasureCache` hit returns `preparedObjectIndex == -1` because `TextLayouts.cache`
  // already holds the built layout; re-measuring at Yoga's shrunk `boxW` would miss the cache and fire
  // a redundant JNI + Minikin StaticLayout build). Mutant M34 disables this guard for anti-theatre DST.
  if (measurer_ == &defaultMeasurer_ || arena_.kindOf(slot) != kText ||
      aux_[slot].textSlab == kNoSlab || aux_[slot].lastPreparedHandle >= 0 ||
      (aux_[slot].measuredInCommit && dstMutant_ != 34)) {
    return;
  }
  YGNodeRef yg = ygNodes_[slot];
  float wDp = std::numeric_limits<float>::quiet_NaN();
  MeasureMode wMode = MeasureMode::Undefined;
  float hDp = std::numeric_limits<float>::quiet_NaN();
  MeasureMode hMode = MeasureMode::Undefined;
  const auto &spec = textPool_.at(aux_[slot].textSlab).spec;
  if (yg) {
    const float boxW = YGNodeLayoutGetWidth(yg);
    if (std::isfinite(boxW) && boxW > 0.f) {
      const float insetH = YGNodeLayoutGetPadding(yg, YGEdgeLeft) + YGNodeLayoutGetBorder(yg, YGEdgeLeft) +
          YGNodeLayoutGetPadding(yg, YGEdgeRight) + YGNodeLayoutGetBorder(yg, YGEdgeRight);
      wDp = std::max(0.f, boxW - insetH);
      wMode = MeasureMode::AtMost;
    }
    if (spec.adjustsFontSizeToFit) {
      const float boxH = YGNodeLayoutGetHeight(yg);
      if (std::isfinite(boxH) && boxH > 0.f) {
        const float insetV = YGNodeLayoutGetPadding(yg, YGEdgeTop) + YGNodeLayoutGetBorder(yg, YGEdgeTop) +
            YGNodeLayoutGetPadding(yg, YGEdgeBottom) + YGNodeLayoutGetBorder(yg, YGEdgeBottom);
        hDp = std::max(0.f, boxH - insetV);
        hMode = MeasureMode::AtMost;
      }
    }
  }
  const bool nodeRtl = resolveNodeRtl(slot, activeRtl_);
  const MeasureResult mr = measurer_->measureText(
      spec,
      wDp,
      wMode,
      hDp,
      hMode,
      activeDensity_,
      activeFontScale_,
      nodeRtl);
  aux_[slot].lastPreparedHandle = mr.preparedObjectIndex;
  if (!aux_[slot].measuredInCommit) {
    aux_[slot].measuredInCommit = true;
    recordPreparedTextSlot(slot);
  }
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
    const auto &inp = slabOrDefault(props_[slot].kindSlab, inputPool_);
    r.begin(kRecInputState);
    out.putInt(out.addString(inp.text));
    out.putInt(inp.mostRecentEventCount);
  }
  r.finish();
}


}  // namespace expo::sveltecore

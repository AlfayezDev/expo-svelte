#include "CoreInternal.h"

#include <chrono>

namespace expo::sveltecore {
using namespace detail;

static inline bool isStructuralStyleProp(int32_t propId) noexcept {
  return propId == kStyleDisplay || propId == kStyleDirection;
}

static inline bool isLayoutStyleProp(int32_t propId) noexcept {
  return propId >= 1000 ||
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
  const bool hasAnimOv = aux_[slot].overrideSlab != kNoSlab && !overridePool_.at(aux_[slot].overrideSlab).ops.empty();
  if (hasAnimOv) restoreAnimatedLayoutBase(slot);
  uint32_t cursor = 0;
  CoreStatus res = CoreStatus::Ok;
  bool anyLayoutProp = false;
  bool anyStructuralProp = false;
  while (cursor < opCount) {
    int32_t propId = 0;
    if (!readInt(ops, cursor, opCount, propId)) { res = CoreStatus::TruncatedCommand; break; }
    res = isUnset
        ? unsetSingleProp(slot, propId, ops, cursor, opCount)
        : applySingleProp(slot, propId, ops, cursor, opCount, strings, stringCount, rtl);
    if (res != CoreStatus::Ok) break;
    if (isStructuralStyleProp(propId)) {
      anyStructuralProp = true;
      anyLayoutProp = true;
    } else if (isLayoutStyleProp(propId)) {
      anyLayoutProp = true;
    }
  }
  if (hasAnimOv) reapplyAnimatedLayoutOverrides(slot);
  if (res == CoreStatus::Ok) {
    if (aux_[slot].propsDirty || aux_[slot].stateDirty) {
      enqueueDirtySlot(slot);
    }
    if (anyStructuralProp) {
      markSurfaceStructuralDirty(arena_.surfaceIdxOf(slot));
    } else if (anyLayoutProp || (ygNodes_[slot] != nullptr && YGNodeIsDirty(ygNodes_[slot]))) {
      markSlotLayoutDirty(slot);
    }
  }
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
      if (yg) {
        const YGDirection nextDir = directionFromCode(v);
        if (YGNodeStyleGetDirection(yg) != nextDir) {
          YGNodeStyleSetDirection(yg, nextDir);
          markSubtreeDirectionDirty(slot, rtl);
        }
      }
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
      syncYogaBordersForRtl(slot, resolveNodeRtl(slot, rtl));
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
      // Tri-state: 1 = explicit true, 2 = explicit false (disables VoiceOver on iOS leaf views), 0 = unset.
      p.setAccessibleMode(v == 1 ? 1u : v == 2 ? 2u : 0u);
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
    case kPropPluginProps: {
      std::string pluginType;
      int32_t intCount = 0;
      if (!readStringIdx(ops, cursor, end, strings, stringCount, pluginType) ||
          !readInt(ops, cursor, end, intCount) || intCount < 0 ||
          static_cast<uint32_t>(intCount) > kMaxPluginInts)
        return CoreStatus::TruncatedCommand;
      if (cursor + static_cast<uint32_t>(intCount) > end) return CoreStatus::TruncatedCommand;
      const uint32_t intStart = cursor;
      cursor += static_cast<uint32_t>(intCount);
      int32_t floatCount = 0;
      if (!readInt(ops, cursor, end, floatCount) || floatCount < 0 ||
          static_cast<uint32_t>(floatCount) > kMaxPluginFloats ||
          cursor + static_cast<uint32_t>(floatCount) > end)
        return CoreStatus::TruncatedCommand;
      const uint32_t floatStart = cursor;
      cursor += static_cast<uint32_t>(floatCount);
      int32_t strCount = 0;
      if (!readInt(ops, cursor, end, strCount) || strCount < 0 ||
          static_cast<uint32_t>(strCount) > kMaxPluginStrings ||
          cursor + static_cast<uint32_t>(strCount) > end)
        return CoreStatus::TruncatedCommand;
      if (kind == kDirectPlugin) {
        auto &pl = ensurePluginState(slot);
        pl.pluginType = std::move(pluginType);
        pl.ints.resize(static_cast<size_t>(intCount));
        for (int32_t k = 0; k < intCount; ++k) pl.ints[static_cast<size_t>(k)] = ops[intStart + static_cast<uint32_t>(k)];
        pl.floats.resize(static_cast<size_t>(floatCount));
        for (int32_t k = 0; k < floatCount; ++k) {
          float fv = 0.f;
          std::memcpy(&fv, &ops[floatStart + static_cast<uint32_t>(k)], sizeof(float));
          pl.floats[static_cast<size_t>(k)] = sanitizeFloat(fv);
        }
        pl.strings.resize(static_cast<size_t>(strCount));
        for (int32_t k = 0; k < strCount; ++k) {
          if (!readStringIdx(ops, cursor, end, strings, stringCount, pl.strings[static_cast<size_t>(k)])) {
            return CoreStatus::TruncatedCommand;
          }
        }
        aux_[slot].propsDirty = true;
      } else {
        cursor += static_cast<uint32_t>(strCount);
      }
      return CoreStatus::Ok;
    }
    case kPropCanvasCommands: {
      int32_t intCount = 0;
      if (!readInt(ops, cursor, end, intCount) || intCount < 0 ||
          static_cast<uint32_t>(intCount) > kMaxCanvasInts ||
          cursor + static_cast<uint32_t>(intCount) > end)
        return CoreStatus::TruncatedCommand;
      const uint32_t intStart = cursor;
      cursor += static_cast<uint32_t>(intCount);
      int32_t floatCount = 0;
      if (!readInt(ops, cursor, end, floatCount) || floatCount < 0 ||
          static_cast<uint32_t>(floatCount) > kMaxCanvasFloats ||
          cursor + static_cast<uint32_t>(floatCount) > end)
        return CoreStatus::TruncatedCommand;
      const uint32_t floatStart = cursor;
      cursor += static_cast<uint32_t>(floatCount);
      if (kind == kCanvas) {
        auto &cv = ensureCanvasState(slot);
        cv.ops.resize(static_cast<size_t>(intCount));
        for (int32_t k = 0; k < intCount; ++k) cv.ops[static_cast<size_t>(k)] = ops[intStart + static_cast<uint32_t>(k)];
        cv.floats.resize(static_cast<size_t>(floatCount));
        for (int32_t k = 0; k < floatCount; ++k) {
          float fv = 0.f;
          std::memcpy(&fv, &ops[floatStart + static_cast<uint32_t>(k)], sizeof(float));
          cv.floats[static_cast<size_t>(k)] = sanitizeFloat(fv);
        }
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
      if (yg && YGNodeStyleGetDirection(yg) != YGDirectionInherit) {
        YGNodeStyleSetDirection(yg, YGDirectionInherit);
        markSubtreeDirectionDirty(slot, rtl);
      }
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
      syncYogaBordersForRtl(slot, resolveNodeRtl(slot, rtl));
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
    case kPropPluginProps:
      if (arena_.kindOf(slot) == kDirectPlugin && p.kindSlab != kNoSlab) pluginPool_.at(p.kindSlab).resetForReuse();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropCanvasCommands:
      if (arena_.kindOf(slot) == kCanvas && p.kindSlab != kNoSlab) canvasPool_.at(p.kindSlab).resetForReuse();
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
    case kPropTestId:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).testId.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropAccessibilityLabel:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).accessibilityLabel.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropAccessible:
      p.setAccessibleMode(0u);
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropAccessibilityRole:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).accessibilityRole.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropA11yRole:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).a11y.roleOrdinal = -1;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropA11yHint:
      if (p.a11ySlab != kNoSlab) a11yPool_.at(p.a11ySlab).a11y.hint.clear();
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollThrottle:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) scrollPool_.at(p.kindSlab).eventThrottle = 0.f;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollContentOffset:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) {
        auto &sc = scrollPool_.at(p.kindSlab);
        sc.contentOffsetX = 0.f;
        sc.contentOffsetY = 0.f;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollSnap:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) {
        auto &sc = scrollPool_.at(p.kindSlab);
        sc.pagingEnabled = false;
        sc.snapToInterval = 0.f;
        sc.snapToAlignment = 0;
        sc.disableIntervalMomentum = false;
        sc.snapToStart = true;
        sc.snapToEnd = true;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollDeceleration:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) scrollPool_.at(p.kindSlab).decelerationRate = 0.998f;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollKeyboardDismiss:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) scrollPool_.at(p.kindSlab).keyboardDismissMode = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropScrollOverScroll:
      if (arena_.kindOf(slot) == kScroll && p.kindSlab != kNoSlab) scrollPool_.at(p.kindSlab).overScrollMode = 0;
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropInputColors:
      if (arena_.kindOf(slot) == kInput && p.kindSlab != kNoSlab) {
        auto &in = inputPool_.at(p.kindSlab);
        in.hasSelectionColor = false;
        in.selectionColor = 0;
        in.hasCursorColor = false;
        in.cursorColor = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropInputSelection:
      if (arena_.kindOf(slot) == kInput && p.kindSlab != kNoSlab) {
        auto &in = inputPool_.at(p.kindSlab);
        in.selectionCode = -1;
        in.selectionStart = -1;
        in.selectionEnd = -1;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropInputAutofill:
      if (arena_.kindOf(slot) == kInput && p.kindSlab != kNoSlab) {
        auto &in = inputPool_.at(p.kindSlab);
        in.autoComplete.clear();
        in.importantForAutofill = 0;
        in.showSoftInputOnFocus = -1;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropInputAlignment:
      if (arena_.kindOf(slot) == kInput && p.kindSlab != kNoSlab) {
        auto &in = inputPool_.at(p.kindSlab);
        in.textAlignVertical = 0;
        in.writingDirection = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSwitchThumb:
      if (arena_.kindOf(slot) == kSwitch && p.kindSlab != kNoSlab) {
        auto &sw = switchPool_.at(p.kindSlab);
        sw.hasThumb = false;
        sw.thumbColor = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSwitchTrackFalse:
      if (arena_.kindOf(slot) == kSwitch && p.kindSlab != kNoSlab) {
        auto &sw = switchPool_.at(p.kindSlab);
        sw.hasTrackFalse = false;
        sw.trackFalse = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSwitchTrackTrue:
      if (arena_.kindOf(slot) == kSwitch && p.kindSlab != kNoSlab) {
        auto &sw = switchPool_.at(p.kindSlab);
        sw.hasTrackTrue = false;
        sw.trackTrue = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSwitchTrackTint:
      if (arena_.kindOf(slot) == kSwitch && p.kindSlab != kNoSlab) {
        auto &sw = switchPool_.at(p.kindSlab);
        sw.hasTrackTint = false;
        sw.trackTint = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropSpinnerColor:
      if (arena_.kindOf(slot) == kProgress && p.kindSlab != kNoSlab) {
        auto &sp = spinnerPool_.at(p.kindSlab);
        sp.hasColor = false;
        sp.color = 0;
      }
      aux_[slot].propsDirty = true;
      return CoreStatus::Ok;
    case kPropImageResizeMode:
      if (arena_.kindOf(slot) == kImage && p.kindSlab != kNoSlab) imagePool_.at(p.kindSlab).resizeMode = 0;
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
  const auto tDecodeStart = std::chrono::steady_clock::now();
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
        if (aux_[slot].propsDirty || aux_[slot].stateDirty) {
          enqueueDirtySlot(slot);
        }
        if (isStructuralStyleProp(propId)) {
          markSurfaceStructuralDirty(arena_.surfaceIdxOf(slot));
        } else if (isLayoutStyleProp(propId) || (ygNodes_[slot] != nullptr && YGNodeIsDirty(ygNodes_[slot]))) {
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
            static_cast<uint32_t>(count) > cmdCount - cursor ||
            static_cast<uint32_t>(count) > kMaxSlots)
          return CoreStatus::TruncatedCommand;
        for (int32_t i = 0; i < count; ++i) {
          const int32_t rawSlot = cmds[cursor++];
          if (rawSlot < 0 || rawSlot >= static_cast<int32_t>(kMaxSlots)) {
            return CoreStatus::InvalidStateTransition;
          }
          const uint16_t s = static_cast<uint16_t>(rawSlot);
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
        pendingDecodeUs_ = static_cast<uint32_t>(
            std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - tDecodeStart)
                .count());
        if (outBatch) {
          const uint64_t txSeq = (static_cast<uint64_t>(static_cast<uint32_t>(txHi)) << 32) |
                                 static_cast<uint32_t>(txLo);
          const CoreStatus st = commit(sid, txSeq, *outBatch);
          if (st != CoreStatus::Ok) return st;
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

  const bool nodeRtl = resolveNodeRtl(slot, rtl);
  const bool hasRad = p.radiusAll != 0.f || (e && (e->radiusTL.has_value() || e->radiusTR.has_value() ||
      e->radiusBR.has_value() || e->radiusBL.has_value() || e->radiusTS.has_value() ||
      e->radiusTE.has_value() || e->radiusBS.has_value() || e->radiusBE.has_value()));
  if (hasRad || (emitted & kEmitRadius)) {
    YGNodeRef yg = ygNodes_[slot];
    const float wDp = yg ? sanitizeFloat(YGNodeLayoutGetWidth(yg)) : 0.f;
    const float hDp = yg ? sanitizeFloat(YGNodeLayoutGetHeight(yg)) : 0.f;
    float radii[4] = {};
    resolveBorderRadii(p, e, nodeRtl, wDp, hDp, radii);
    r.begin(kRecBorderRadius);
    for (int i = 0; i < 4; ++i) out.putFloat(sanitizeFloat(radii[i] * scale));
    if (hasRad) emitted |= kEmitRadius;
    else emitted &= ~kEmitRadius;
  }

  const bool hasBW = e && (e->borderAll.has_value() || e->borderL.has_value() || e->borderT.has_value() ||
      e->borderR.has_value() || e->borderB.has_value() || e->borderStart.has_value() || e->borderEnd.has_value());
  if (hasBW || (emitted & kEmitBorderW)) {
    float widths[4] = {};
    resolveBorderWidths(e, nodeRtl, widths);
    r.begin(kRecBorderWidth);
    for (int i = 0; i < 4; ++i) out.putFloat(sanitizeFloat(widths[i] * scale));
    if (hasBW) emitted |= kEmitBorderW;
    else emitted &= ~kEmitBorderW;
  }

  const bool hasBC = p.borderStyle != 0 || (e && (e->borderColorAll.has_value() || e->borderColorL.has_value() ||
      e->borderColorT.has_value() || e->borderColorR.has_value() || e->borderColorB.has_value() ||
      e->borderColorStart.has_value() || e->borderColorEnd.has_value()));
  if (hasBC || (emitted & kEmitBorderC)) {
    const auto sides = resolveBorderSides(p, e, nodeRtl);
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
  if (p.accessibleMode() != 0u) {
    r.begin(kRecAccessible);
    out.putInt(static_cast<int32_t>(p.accessibleMode()));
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
  } else if (kind == kDirectPlugin) {
    static const PluginState kDefaultPlugin{};
    const auto &pl = p.kindSlab != kNoSlab ? pluginPool_.at(p.kindSlab) : kDefaultPlugin;
    r.begin(kPropPluginProps);
    out.putInt(pl.pluginType.empty() ? -1 : out.addString(pl.pluginType));
    out.putInt(static_cast<int32_t>(pl.ints.size()));
    for (int32_t v : pl.ints) out.putInt(v);
    out.putInt(static_cast<int32_t>(pl.floats.size()));
    for (float fv : pl.floats) out.putFloat(sanitizeFloat(fv));
    out.putInt(static_cast<int32_t>(pl.strings.size()));
    for (const auto &sv : pl.strings) out.putInt(out.addString(sv));
  } else if (kind == kCanvas) {
    static const CanvasState kDefaultCanvas{};
    const auto &cv = p.kindSlab != kNoSlab ? canvasPool_.at(p.kindSlab) : kDefaultCanvas;
    r.begin(kPropCanvasCommands);
    out.putInt(static_cast<int32_t>(cv.ops.size()));
    for (int32_t v : cv.ops) out.putInt(v);
    out.putInt(static_cast<int32_t>(cv.floats.size()));
    for (float fv : cv.floats) out.putFloat(sanitizeFloat(fv));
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


}  // namespace expo::sveltecore

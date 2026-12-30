#include "CoreInternal.h"

#include <chrono>
#include <exception>

namespace expo::sveltecore {
using namespace detail;

bool DirectEngineCore::isRtlScrollContent(uint16_t slot) const noexcept {
#if defined(__APPLE__)
  // DirectScrollView does not move its content or its offset in right-to-left yet: measurement stays with what it shows.
  (void)slot;
  return false;
#else
  const uint32_t parent = arena_.parentOf(slot);
  if (parent == kNoSlot || arena_.kindOf(static_cast<uint16_t>(parent)) != kScroll) return false;
  const uint16_t pSlot = static_cast<uint16_t>(parent);
  const uint16_t kIdx = props_[pSlot].kindSlab;
  return kIdx != kNoSlab && scrollPool_.at(kIdx).horizontal && YGNodeLayoutGetDirection(ygNodes_[slot]) == YGDirectionRTL;
#endif
}

/** Yoga's left, but 0 for right-to-left scroll content that overflows to the left (React Native's AndroidHorizontalScrollContentViewShadowNode). */
float DirectEngineCore::layoutLeftDp(uint16_t slot) const noexcept {
  if (aux_[slot].boundaryOriginValid) return aux_[slot].boundaryLeftDp;
  const float left = sanitizeFloat(YGNodeLayoutGetLeft(ygNodes_[slot]));
  return left < 0.f && isRtlScrollContent(slot) ? 0.f : left;
}

float DirectEngineCore::layoutTopDp(uint16_t slot) const noexcept {
  if (aux_[slot].boundaryOriginValid) return aux_[slot].boundaryTopDp;
  return sanitizeFloat(YGNodeLayoutGetTop(ygNodes_[slot]));
}

bool DirectEngineCore::resolveRelayoutBoundary(
    uint16_t slot,
    uint16_t rootSlot,
    float scale,
    float &outAvailW,
    float &outAvailH,
    bool &outIsListItem) const noexcept {
  outAvailW = YGUndefined;
  outAvailH = YGUndefined;
  outIsListItem = false;
  if (slot == rootSlot) return false;
  if (arena_.stateOf(slot) != SlotState::Live) return false;
  const auto &a = aux_[slot];
  if (!a.createdOnWire || !a.committedLayout.valid || a.committedLayout.displayNone != 0 || a.hiddenByAncestor) return false;
  if (a.layoutMutated) return false;
  const Kind k = arena_.kindOf(slot);
  if (k == kModal || k == kText || k == kScroll || k == kList) return false;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg || YGNodeHasMeasureFunc(yg)) return false;

  if (!std::isnan(YGNodeStyleGetAspectRatio(yg))) return false;
  if (YGNodeStyleGetDisplay(yg) != YGDisplayFlex) return false;
  // Zero margins and non-percentage padding guarantee `YGNodeCalculateLayout(B, w, h, dir)`
  // resolves padding identically to full root layout without depending on parent ownerWidth.
  for (int e = 0; e < 9; ++e) {
    const YGValue m = YGNodeStyleGetMargin(yg, static_cast<YGEdge>(e));
    if (m.unit != YGUnitUndefined && !(m.unit == YGUnitPoint && m.value == 0.f)) return false;
    if (YGNodeStyleGetPadding(yg, static_cast<YGEdge>(e)).unit == YGUnitPercent) return false;
  }
  // Baseline alignment depends on descendant text baselines propagating upward to siblings.
  if (YGNodeStyleGetAlignSelf(yg) == YGAlignBaseline) return false;
  const uint32_t parentSlot = arena_.parentOf(slot);
  if (parentSlot != kNoSlot && ygNodes_[parentSlot] != nullptr &&
      YGNodeStyleGetAlignItems(ygNodes_[parentSlot]) == YGAlignBaseline) {
    return false;
  }

  const YGValue w = YGNodeStyleGetWidth(yg);
  const YGValue h = YGNodeStyleGetHeight(yg);
  const YGValue minW = YGNodeStyleGetMinWidth(yg);
  const YGValue maxW = YGNodeStyleGetMaxWidth(yg);
  const YGValue minH = YGNodeStyleGetMinHeight(yg);
  const YGValue maxH = YGNodeStyleGetMaxHeight(yg);
  const float tolWire = emitPixels_ ? 1.0f : (1.0f / std::max(1.0f, activeDensity_));
  const float committedWPx = bitsToFloat(a.committedLayout.wPxBits);
  const float committedHPx = bitsToFloat(a.committedLayout.hPxBits);

  bool matched = false;
  if (w.unit == YGUnitPoint && h.unit == YGUnitPoint &&
      std::isfinite(w.value) && std::isfinite(h.value) && w.value > 0.f && h.value > 0.f &&
      minW.unit == YGUnitUndefined && maxW.unit == YGUnitUndefined &&
      minH.unit == YGUnitUndefined && maxH.unit == YGUnitUndefined) {
    const float expectedWPx = sanitizeFloat(w.value * scale);
    const float expectedHPx = sanitizeFloat(h.value * scale);
    if (std::fabs(committedWPx - expectedWPx) <= tolWire && std::fabs(committedHPx - expectedHPx) <= tolWire) {
      outAvailW = w.value;
      outAvailH = h.value;
      outIsListItem = false;
      matched = true;
    }
  }

  // Variable-height (or variable-width for horizontal) direct child of `kList`: `EngineList` /
  // `DirectListView` owns item placement along the scroll axis via `ListAnchorCore`, so mutating
  // content inside one list item only needs to re-measure that single item with its fixed cross-axis
  // span and emit `OP_UPDATE_LAYOUT` for the item itself (zero full-tree Yoga walk).
  if (!matched && parentSlot != kNoSlot && arena_.kindOf(static_cast<uint16_t>(parentSlot)) == kList) {
    const uint16_t pSlot = static_cast<uint16_t>(parentSlot);
    const auto &pa = aux_[pSlot];
    YGNodeRef pYg = ygNodes_[pSlot];
    if (pa.createdOnWire && pa.committedLayout.valid && pa.committedLayout.displayNone == 0 &&
        !pa.hiddenByAncestor && !pa.layoutMutated && !pa.childrenDirty && pYg != nullptr) {
      const bool listHoriz = (props_[pSlot].kindSlab != kNoSlab) &&
          ((listPool_.at(props_[pSlot].kindSlab).flags & (1 << 0)) != 0);
      const bool isAbs = YGNodeStyleGetPositionType(yg) == YGPositionTypeAbsolute;
      const YGAlign selfAlign = YGNodeStyleGetAlignSelf(yg);
      const YGAlign parentAlign = YGNodeStyleGetAlignItems(pYg);
      const bool stretchesCross = (selfAlign == YGAlignStretch) ||
          (selfAlign == YGAlignAuto && parentAlign == YGAlignStretch);
      if (!listHoriz) {
        const float laidW = sanitizeFloat(YGNodeLayoutGetWidth(yg));
        const bool fixedW = (w.unit == YGUnitPoint && std::isfinite(w.value) && w.value > 0.f &&
                             minW.unit == YGUnitUndefined && maxW.unit == YGUnitUndefined &&
                             std::fabs(committedWPx - sanitizeFloat(w.value * scale)) <= tolWire);
        const bool definiteAutoW = ((w.unit == YGUnitUndefined || w.unit == YGUnitAuto) &&
                                    minW.unit == YGUnitUndefined && maxW.unit == YGUnitUndefined &&
                                    laidW > 0.f && (isAbs || stretchesCross));
        const bool listMainFixed = isAbs ||
            YGNodeStyleGetHeight(pYg).unit == YGUnitPoint ||
            YGNodeStyleGetFlexGrow(pYg) > 0.f ||
            YGNodeStyleGetPositionType(pYg) == YGPositionTypeAbsolute;
        const bool validH =
            (h.unit == YGUnitPoint && std::isfinite(h.value) && h.value > 0.f &&
             minH.unit == YGUnitUndefined && maxH.unit == YGUnitUndefined) ||
            ((h.unit == YGUnitUndefined || h.unit == YGUnitAuto) &&
             minH.unit != YGUnitPercent && maxH.unit != YGUnitPercent);
        if ((fixedW || definiteAutoW) && listMainFixed && validH) {
          outAvailW = fixedW ? w.value : laidW;
          outAvailH = (h.unit == YGUnitPoint) ? h.value : YGUndefined;
          outIsListItem = true;
          matched = true;
        }
      } else {
        const float laidH = sanitizeFloat(YGNodeLayoutGetHeight(yg));
        const bool fixedH = (h.unit == YGUnitPoint && std::isfinite(h.value) && h.value > 0.f &&
                             minH.unit == YGUnitUndefined && maxH.unit == YGUnitUndefined &&
                             std::fabs(committedHPx - sanitizeFloat(h.value * scale)) <= tolWire);
        const bool definiteAutoH = ((h.unit == YGUnitUndefined || h.unit == YGUnitAuto) &&
                                    minH.unit == YGUnitUndefined && maxH.unit == YGUnitUndefined &&
                                    laidH > 0.f && (isAbs || stretchesCross));
        const bool listMainFixed = isAbs ||
            YGNodeStyleGetWidth(pYg).unit == YGUnitPoint ||
            YGNodeStyleGetFlexGrow(pYg) > 0.f ||
            YGNodeStyleGetPositionType(pYg) == YGPositionTypeAbsolute;
        const bool validW =
            (w.unit == YGUnitPoint && std::isfinite(w.value) && w.value > 0.f &&
             minW.unit == YGUnitUndefined && maxW.unit == YGUnitUndefined) ||
            ((w.unit == YGUnitUndefined || w.unit == YGUnitAuto) &&
             minW.unit != YGUnitPercent && maxW.unit != YGUnitPercent);
        if ((fixedH || definiteAutoH) && listMainFixed && validW) {
          outAvailW = (w.unit == YGUnitPoint) ? w.value : YGUndefined;
          outAvailH = fixedH ? h.value : laidH;
          outIsListItem = true;
          matched = true;
        }
      }
    }
  }
  if (!matched) return false;

  // Verify accumulated origin is pixel-grid-aligned so `roundLayoutResultsToPixelGrid(B, 0, 0)` matches root layout bit-for-bit.
  const float d = activeDensity_ > 0.f ? activeDensity_ : 1.f;
  float absX = 0.f, absY = 0.f;
  uint32_t cur = slot;
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (arena_.kindOf(s) == kModal || isDisplayNone(s)) return false;
    if (ygNodes_[s]) {
      absX += layoutLeftDp(s);
      absY += layoutTopDp(s);
    }
    cur = arena_.parentOf(s);
    ++hops;
  }
  const float sx = absX * d;
  const float sy = absY * d;
  if (std::fabs(sx - std::round(sx)) > 1e-3f || std::fabs(sy - std::round(sy)) > 1e-3f) return false;
  return true;
}

bool DirectEngineCore::isRelayoutBoundary(uint16_t slot, uint16_t rootSlot, float scale) const noexcept {
  float availW = YGUndefined;
  float availH = YGUndefined;
  bool isListItem = false;
  return resolveRelayoutBoundary(slot, rootSlot, scale, availW, availH, isListItem);
}

uint32_t DirectEngineCore::findRelayoutBoundary(
    uint16_t slot,
    uint16_t rootSlot,
    float scale,
    float &outAvailW,
    float &outAvailH,
    bool &outIsListItem) const noexcept {
  // When only `slot`'s children changed (`!layoutMutated`, e.g. `setChildren` inside a fixed box
  // or `kList` item wrapper), `slot` itself can serve as the relayout boundary. When `slot`'s own
  // layout styles/text mutated (`layoutMutated`), climb to a strict ancestor so its own mutation
  // cannot alter the boundary's committed box.
  if (!aux_[slot].layoutMutated &&
      resolveRelayoutBoundary(slot, rootSlot, scale, outAvailW, outAvailH, outIsListItem)) {
    return slot;
  }
  uint32_t cur = arena_.parentOf(slot);
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (arena_.kindOf(s) == kModal) return kNoSlot;
    if (resolveRelayoutBoundary(s, rootSlot, scale, outAvailW, outAvailH, outIsListItem)) return s;
    cur = arena_.parentOf(s);
    ++hops;
  }
  return kNoSlot;
}

CommittedLayout DirectEngineCore::computeCommittedLayout(uint16_t slot, float scale) const noexcept {
  CommittedLayout lm;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return lm;
  lm.valid = true;
  const float xPx = sanitizeFloat(layoutLeftDp(slot) * scale);
  const float yPx = sanitizeFloat(layoutTopDp(slot) * scale);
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
  lm.rtlScrollContent = isRtlScrollContent(slot) ? 1 : 0;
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
  out.putInt(lm.wireFlags());
}

bool DirectEngineCore::resolveNodeRtl(uint16_t slot, bool surfaceRtl) const noexcept {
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

void DirectEngineCore::markSubtreeDirectionDirty(uint16_t rootSlot, bool surfaceRtl) {
  auto &stack = scratchStack_;
  stack.clear();
  stack.push_back({rootSlot, 0});
  while (!stack.empty()) {
    const DfsFrame f = stack.back();
    stack.pop_back();
    if (f.depth > kMaxTreeDepth) continue;
    const uint16_t s = f.slot;
    aux_[s].propsDirty = true;
    enqueueDirtySlot(s);
    const bool nodeRtl = resolveNodeRtl(s, surfaceRtl);
    if (props_[s].edgeSlab != kNoSlab) {
      syncYogaBordersForRtl(s, nodeRtl);
    }
    if (arena_.kindOf(s) == kText) {
      aux_[s].stateDirty = true;
      if (ygNodes_[s] && YGNodeHasMeasureFunc(ygNodes_[s])) {
        YGNodeMarkDirty(ygNodes_[s]);
      }
    }
    for (uint32_t ch = arena_.firstChildOf(s); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
      stack.push_back({static_cast<uint16_t>(ch), f.depth + 1});
    }
  }
  markSurfaceStructuralDirty(arena_.surfaceIdxOf(rootSlot));
}


void DirectEngineCore::resetPreparedTextHandles(uint8_t surfIdxU8) noexcept {
  assert(surfIdxU8 < kMaxSurfaces);
  auto &sd = surfaceDirty_[surfIdxU8];
  for (uint16_t ps : sd.preparedTextSlots) {
    if (arena_.surfaceIdxOf(ps) == surfIdxU8) {
      aux_[ps].lastPreparedHandle = -1;
      aux_[ps].measuredInCommit = false;
    }
  }
  sd.preparedTextSlots.clear();
}

bool DirectEngineCore::hasDirtyModalOnSurface(const SurfaceSlot &surf) const noexcept {
  if (activeModalCount_ == 0u) return false;
  uint32_t hops = 0;
  for (uint32_t s = surf.headSlot; s != kNoSlot && hops <= arena_.capacity();
       s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
    const uint16_t slot = static_cast<uint16_t>(s);
    if (arena_.kindOf(slot) == kModal && modalRootYg_[slot] != nullptr) {
      if (aux_[slot].modalLayoutDirty || YGNodeIsDirty(modalRootYg_[slot])) {
        return true;
      }
    }
  }
  return false;
}

bool DirectEngineCore::isSlotOrAncestorDisplayNone(uint16_t slot) const noexcept {
  uint32_t cur = slot;
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (isDisplayNone(s)) return true;
    if (arena_.kindOf(s) == kModal) break;  // Modals render in their own native window, independent of ancestor display:none.
    cur = arena_.parentOf(s);
    ++hops;
  }
  return false;
}

CoreStatus DirectEngineCore::commit(int32_t surfaceId, uint64_t txSeq, OutBatch &outBatch) {
  const auto tCommitStart = std::chrono::steady_clock::now();
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  const auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));

  outBatch.clear();
  outBatch.surfaceId = surfaceId;
  outBatch.txSeq = txSeq;

  activeDensity_ = surf->density;
  activeFontScale_ = surf->fontScale;
  activeRtl_ = surf->rtl;
  commitTextMeasures_ = 0u;
  auto &sd = surfaceDirty_[static_cast<uint32_t>(idx)];
  const uint32_t paintOnlyUpdates = sd.pendingPaintOnlyTextUpdates;
  uint32_t layoutRootsRun = 0u;
  uint32_t layoutBoundariesHit = 0u;
  uint32_t dirtySlots = 0u;

  const uint8_t surfIdxU8 = static_cast<uint8_t>(idx);
  resetPreparedTextHandles(surfIdxU8);

  // Partition pending deletes strictly by `surfaceId` in-place (preserves vector capacity, zero allocations).
  auto &surfaceDeletes = scratchSurfaceDeletes_;
  surfaceDeletes.clear();
  if (!pendingDeleteQueue_.empty()) {
    size_t keep = 0;
    for (size_t i = 0; i < pendingDeleteQueue_.size(); ++i) {
      if (pendingDeleteQueue_[i].surfaceId == surfaceId) {
        surfaceDeletes.push_back(pendingDeleteQueue_[i].slot);
      } else {
        pendingDeleteQueue_[keep++] = pendingDeleteQueue_[i];
      }
    }
    pendingDeleteQueue_.resize(keep);
  }

  const bool configDirty = surfaceLayoutConfigDirty_[idx];
  const float wScale = wireScale();
  const bool rootReady = surf->rootSlot != kNoSlot && ygNodes_[surf->rootSlot] != nullptr &&
                         aux_[surf->rootSlot].committedLayout.valid;

  const bool canUseFastLayout = !configDirty && !sd.structuralDirty && surfaceDeletes.empty() && rootReady;
  const bool dirtyModal = !configDirty && rootReady && hasDirtyModalOnSurface(*surf);

  // O(dirty) paint-only and fixed-box text fast path: touches only mutated slots without running Yoga.
  if (canUseFastLayout && !sd.layoutDirty && !dirtyModal) {
    const auto tYogaEnd = std::chrono::steady_clock::now();
    uint32_t visited = 0u;
    for (uint16_t slot : sd.dirtySlots) {
      if (arena_.surfaceIdxOf(slot) != surfIdxU8) continue;
      auto &a = aux_[slot];
      a.inDirtyList = false;
      if (arena_.stateOf(slot) != SlotState::Live || !a.createdOnWire) continue;
      ++visited;
      const int32_t tag = arena_.tagOf(slot);
      const Kind kind = arena_.kindOf(slot);
      bool mutated = false;
      if (a.propsDirty) {
        outBatch.putInt(kOpUpdateProps);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
        a.propsDirty = false;
        mutated = true;
      }
      if (a.stateDirty && kindHasState(kind)) {
        if (kind == kText) ensurePreparedTextForSlot(slot);
        outBatch.putInt(kOpUpdateState);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodeStateForSlot(outBatch, slot, wScale, activeFontScale_, activeRtl_);
        a.stateDirty = false;
        a.lastPreparedHandle = -1;
        mutated = true;
      }
      if (a.visibilityDirty) {
        outBatch.putInt(kOpSetVisibility);
        outBatch.putInt(tag);
        outBatch.putInt(static_cast<int32_t>(a.visibility));
        a.visibilityDirty = false;
        mutated = true;
      }
      if (mutated) ++dirtySlots;
    }
    for (uint16_t ls : sd.layoutDirtySlots) {
      if (arena_.surfaceIdxOf(ls) == surfIdxU8) {
        aux_[ls].layoutMutated = false;
        aux_[ls].inLayoutDirtyList = false;
      }
    }
    resetPreparedTextHandles(surfIdxU8);
    sd.clearForCommit();
    outBatch.putInt(kOpEnd);

    const auto tCommitEnd = std::chrono::steady_clock::now();
    const auto diffUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tYogaEnd).count());
    const auto totalUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tCommitStart).count());
    telemetry_.commitSeq = txSeq;
    ++telemetry_.totalCommits;
    telemetry_.liveSlots = surf->nodeCount;
    telemetry_.visitedSlots = visited;
    telemetry_.dirtySlots = dirtySlots;
    telemetry_.layoutRootsRun = 0u;
    telemetry_.layoutBoundariesHit = 0u;
    telemetry_.textMeasures = commitTextMeasures_;
    telemetry_.paintOnlyTextUpdates = paintOnlyUpdates;
    telemetry_.lazyCulledSlots = 0u;
    telemetry_.emittedOps = static_cast<uint32_t>(outBatch.ops.size());
    telemetry_.decodeUs = pendingDecodeUs_;
    pendingDecodeUs_ = 0u;
    telemetry_.yogaUs = 0u;
    telemetry_.diffUs = diffUs;
    telemetry_.totalCommitUs = totalUs;
    if (totalUs > telemetry_.maxCommitUs) telemetry_.maxCommitUs = totalUs;
    telemetry_.totalVisitedSlots += visited;
    telemetry_.totalTextMeasures += commitTextMeasures_;
    telemetry_.totalPaintOnlyTextUpdates += paintOnlyUpdates;
    return CoreStatus::Ok;
  }

  // Run standalone Yoga layout only when Yoga is dirty or surface config changed.
  const auto tYogaStart = std::chrono::steady_clock::now();
  bool ranLayout = false;
  uint16_t boundaryRoots[kMaxBoundaryRoots]{};
  float boundaryAvailW[kMaxBoundaryRoots]{};
  float boundaryAvailH[kMaxBoundaryRoots]{};
  bool boundaryIsListItem[kMaxBoundaryRoots]{};
  uint32_t boundaryRootCount = 0u;
  bool usedBoundaryLayout = false;
  try {
    if (lastPointScaleFactor_ != activeDensity_) {
      YGConfigSetPointScaleFactor(ygConfig_, activeDensity_);
      lastPointScaleFactor_ = activeDensity_;
    }
    const YGDirection dir = (activeRtl_ && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;

    // RelayoutBoundary fast path: when every layout-dirty slot sits inside a valid fixed-box
    // boundary or direct `kList` item boundary with pixel-aligned origin and no config/full/modal
    // layout changes, run Yoga only on those boundary subtrees instead of `rootYg` — even when
    // structural mutations (`create`/`delete`/`setChildren`) occurred strictly inside those boundaries.
    if (rootReady && !configDirty && !sd.fullLayoutDirty && !dirtyModal && !sd.layoutDirtySlots.empty()) {
      const uint16_t rootSlot = static_cast<uint16_t>(surf->rootSlot);
      bool allBounded = true;
      for (uint16_t ls : sd.layoutDirtySlots) {
        if (arena_.stateOf(ls) != SlotState::Live ||
            arena_.surfaceIdxOf(ls) != surfIdxU8) {
          continue;
        }
        float bAvailW = YGUndefined;
        float bAvailH = YGUndefined;
        bool bIsListItem = false;
        const uint32_t b = findRelayoutBoundary(ls, rootSlot, wScale, bAvailW, bAvailH, bIsListItem);
        if (b == kNoSlot) {
          allBounded = false;
          break;
        }
        bool dup = false;
        for (uint32_t k = 0; k < boundaryRootCount; ++k) {
          if (boundaryRoots[k] == static_cast<uint16_t>(b)) { dup = true; break; }
        }
        if (!dup) {
          if (boundaryRootCount >= kMaxBoundaryRoots) {
            allBounded = false;
            break;
          }
          boundaryRoots[boundaryRootCount] = static_cast<uint16_t>(b);
          boundaryAvailW[boundaryRootCount] = bAvailW;
          boundaryAvailH[boundaryRootCount] = bAvailH;
          boundaryIsListItem[boundaryRootCount] = bIsListItem;
          ++boundaryRootCount;
        }
      }
      // Deduplicate nested boundaries: if ancestor `A` and descendant `B` are both in `boundaryRoots`,
      // drop `B` so `A`'s Yoga pass computes `B` once with fresh parent-relative origin and zero double DFS.
      if (allBounded && boundaryRootCount > 1u) {
        uint32_t writeIdx = 0u;
        for (uint32_t k = 0u; k < boundaryRootCount; ++k) {
          const uint16_t candidate = boundaryRoots[k];
          bool coveredByAncestor = false;
          uint32_t cur = arena_.parentOf(candidate);
          uint32_t hops = 0u;
          while (cur != kNoSlot && hops <= kMaxTreeDepth) {
            for (uint32_t j = 0u; j < boundaryRootCount; ++j) {
              if (j != k && boundaryRoots[j] == static_cast<uint16_t>(cur)) {
                coveredByAncestor = true;
                break;
              }
            }
            if (coveredByAncestor) break;
            cur = arena_.parentOf(static_cast<uint16_t>(cur));
            ++hops;
          }
          if (!coveredByAncestor) {
            boundaryRoots[writeIdx] = candidate;
            boundaryAvailW[writeIdx] = boundaryAvailW[k];
            boundaryAvailH[writeIdx] = boundaryAvailH[k];
            boundaryIsListItem[writeIdx] = boundaryIsListItem[k];
            ++writeIdx;
          }
        }
        boundaryRootCount = writeIdx;
      }
      if (allBounded && boundaryRootCount > 0u) {
        for (uint32_t k = 0; k < boundaryRootCount; ++k) {
          const uint16_t b = boundaryRoots[k];
          YGNodeRef bYg = ygNodes_[b];
          if (!aux_[b].boundaryOriginValid) {
            aux_[b].boundaryLeftDp = layoutLeftDp(b);
            aux_[b].boundaryTopDp = layoutTopDp(b);
            aux_[b].boundaryOriginValid = true;
          }
          // Clear any saved nested-boundary origins on strict descendants before re-laying out `b`.
          auto &clearStack = scratchStack_;
          clearStack.clear();
          for (uint32_t ch = arena_.firstChildOf(b); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
            clearStack.push_back({static_cast<uint16_t>(ch), 1});
          }
          while (!clearStack.empty()) {
            const DfsFrame cf = clearStack.back();
            clearStack.pop_back();
            if (cf.depth > kMaxTreeDepth) continue;
            aux_[cf.slot].boundaryOriginValid = false;
            for (uint32_t ch = arena_.firstChildOf(cf.slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
              clearStack.push_back({static_cast<uint16_t>(ch), cf.depth + 1});
            }
          }
          const uint32_t p = arena_.parentOf(b);
          const bool parentRtl = (p != kNoSlot) ? resolveNodeRtl(static_cast<uint16_t>(p), activeRtl_) : activeRtl_;
          const YGDirection bDir = (parentRtl && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;
          YGNodeCalculateLayout(bYg, boundaryAvailW[k], boundaryAvailH[k], bDir);
          if (!boundaryIsListItem[k]) {
            YGNodeSetHasNewLayout(bYg, false);
          }
          ranLayout = true;
          ++layoutRootsRun;
          ++layoutBoundariesHit;
        }
        usedBoundaryLayout = true;
      }
    }

    if (!usedBoundaryLayout && surf->rootSlot != kNoSlot && ygNodes_[surf->rootSlot] != nullptr) {
      YGNodeRef rootYg = ygNodes_[surf->rootSlot];
      if (configDirty || sd.layoutDirty || YGNodeIsDirty(rootYg) || !aux_[surf->rootSlot].committedLayout.valid) {
        // Clear any saved boundary origins before full root layout re-establishes true parent-relative Yoga positions.
        uint32_t hops = 0;
        for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
             s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
          aux_[static_cast<uint16_t>(s)].boundaryOriginValid = false;
        }
        YGNodeCalculateLayout(rootYg, surf->widthDp, surf->heightDp, dir);
        ranLayout = true;
        ++layoutRootsRun;
      }
    }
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
            ++layoutRootsRun;
          }
        }
      }
    }
    surfaceLayoutConfigDirty_[idx] = false;
  } catch (const std::exception &) {
    return CoreStatus::LayoutException;
  }
  const auto tYogaEnd = std::chrono::steady_clock::now();

  for (uint16_t ls : sd.layoutDirtySlots) {
    if (arena_.surfaceIdxOf(ls) == surfIdxU8) {
      aux_[ls].layoutMutated = false;
      aux_[ls].inLayoutDirtyList = false;
    }
  }

  // O(subtree + dirty) boundary-only diff fast path: skip full-surface DFS when no structural/delete ops are pending.
  if (usedBoundaryLayout && canUseFastLayout) {
    auto &ordered = scratchOrdered_;
    ordered.clear();
    auto &stack = scratchStack_;
    stack.clear();
    for (uint32_t k = 0; k < boundaryRootCount; ++k) {
      const uint16_t b = boundaryRoots[k];
      if (boundaryIsListItem[k]) {
        // Variable-axis list item boundary: include `b` itself at depth 0 so its updated height/width
        // emits `OP_UPDATE_LAYOUT` to `EngineList`/`DirectListView` while keeping `b`'s saved origin intact.
        stack.push_back({b, 0, false});
      } else {
        const size_t mark = scratchKids_.size();
        for (uint32_t ch = arena_.firstChildOf(b); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
          scratchKids_.push_back(static_cast<uint16_t>(ch));
        }
        for (size_t i = scratchKids_.size(); i > mark; --i) {
          stack.push_back({scratchKids_[i - 1], 1, false});
        }
        scratchKids_.resize(mark);
      }
    }
    while (!stack.empty()) {
      const DfsFrame f = stack.back();
      stack.pop_back();
      if (f.depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
      const bool isModalNode = (arena_.kindOf(f.slot) == kModal);
      const bool hiddenByAnc = (f.underDisplayNone && !isModalNode && dstMutant_ != 36);
      aux_[f.slot].hiddenByAncestor = hiddenByAnc;
      if (hiddenByAnc) aux_[f.slot].deferredHiddenLayout = true;
      // Clear any saved nested-boundary origin on strict descendants whose parent boundary just ran Yoga;
      // preserve `boundaryOriginValid` at depth 0 (`kList` item boundary root itself).
      if (f.depth > 0) aux_[f.slot].boundaryOriginValid = false;
      ordered.push_back(f.slot);
      const bool childUnderHidden = isModalNode ? false : (f.underDisplayNone || isDisplayNone(f.slot));
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(f.slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], f.depth + 1, childUnderHidden});
      }
      scratchKids_.resize(mark);
    }
    // Emit props/state/layout diff for boundary descendants first (skipping uncreated culled nodes),
    // then any remaining dirtySlots outside boundaries.
    for (uint16_t slot : ordered) {
      if (arena_.stateOf(slot) != SlotState::Live || arena_.surfaceIdxOf(slot) != surfIdxU8) continue;
      auto &a = aux_[slot];
      a.inDirtyList = false;
      if (!a.createdOnWire) continue;
      const int32_t tag = arena_.tagOf(slot);
      const Kind kind = arena_.kindOf(slot);
      bool slotMutated = false;
      if (a.propsDirty) {
        outBatch.putInt(kOpUpdateProps);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
        a.propsDirty = false;
        slotMutated = true;
      }
      if (a.stateDirty && kindHasState(kind)) {
        if (kind == kText) ensurePreparedTextForSlot(slot);
        outBatch.putInt(kOpUpdateState);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodeStateForSlot(outBatch, slot, wScale, activeFontScale_, activeRtl_);
        a.stateDirty = false;
        a.lastPreparedHandle = -1;
        slotMutated = true;
      }
      if (a.visibilityDirty) {
        outBatch.putInt(kOpSetVisibility);
        outBatch.putInt(tag);
        outBatch.putInt(static_cast<int32_t>(a.visibility));
        a.visibilityDirty = false;
        slotMutated = true;
      }
      if (!a.hiddenByAncestor) {
        YGNodeRef yg = ygNodes_[slot];
        if (!yg || YGNodeGetHasNewLayout(yg) || !a.committedLayout.valid || a.deferredHiddenLayout) {
          const CommittedLayout lm = computeCommittedLayout(slot, wScale);
          if (yg) YGNodeSetHasNewLayout(yg, false);
          a.deferredHiddenLayout = false;
          if (lm != a.committedLayout) {
            const bool sizeChanged = (lm.wPxBits != a.committedLayout.wPxBits || lm.hPxBits != a.committedLayout.hPxBits);
            encodeLayoutOp(outBatch, tag, lm);
            a.committedLayout = lm;
            slotMutated = true;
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
      if (slotMutated) ++dirtySlots;
    }
    uint32_t extraVisited = 0u;
    for (uint16_t slot : sd.dirtySlots) {
      if (arena_.surfaceIdxOf(slot) != surfIdxU8) continue;
      auto &a = aux_[slot];
      if (!a.inDirtyList) continue;
      a.inDirtyList = false;
      if (arena_.stateOf(slot) != SlotState::Live || !a.createdOnWire) continue;
      ++extraVisited;
      const int32_t tag = arena_.tagOf(slot);
      const Kind kind = arena_.kindOf(slot);
      bool slotMutated = false;
      if (a.propsDirty) {
        outBatch.putInt(kOpUpdateProps);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
        a.propsDirty = false;
        slotMutated = true;
      }
      if (a.stateDirty && kindHasState(kind)) {
        if (kind == kText) ensurePreparedTextForSlot(slot);
        outBatch.putInt(kOpUpdateState);
        outBatch.putInt(tag);
        outBatch.putInt(kind);
        encodeStateForSlot(outBatch, slot, wScale, activeFontScale_, activeRtl_);
        a.stateDirty = false;
        a.lastPreparedHandle = -1;
        slotMutated = true;
      }
      if (a.visibilityDirty) {
        outBatch.putInt(kOpSetVisibility);
        outBatch.putInt(tag);
        outBatch.putInt(static_cast<int32_t>(a.visibility));
        a.visibilityDirty = false;
        slotMutated = true;
      }
      if (slotMutated) ++dirtySlots;
    }
    resetPreparedTextHandles(surfIdxU8);
    sd.clearForCommit();
    outBatch.putInt(kOpEnd);

    const auto tCommitEnd = std::chrono::steady_clock::now();
    const auto yogaUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(tYogaEnd - tYogaStart).count());
    const auto diffUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tYogaEnd).count());
    const auto totalUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tCommitStart).count());
    telemetry_.commitSeq = txSeq;
    ++telemetry_.totalCommits;
    telemetry_.liveSlots = surf->nodeCount;
    telemetry_.visitedSlots = static_cast<uint32_t>(ordered.size()) + extraVisited;
    telemetry_.dirtySlots = dirtySlots;
    telemetry_.layoutRootsRun = layoutRootsRun;
    telemetry_.layoutBoundariesHit = layoutBoundariesHit;
    telemetry_.textMeasures = commitTextMeasures_;
    telemetry_.paintOnlyTextUpdates = paintOnlyUpdates;
    telemetry_.lazyCulledSlots = 0u;
    telemetry_.emittedOps = static_cast<uint32_t>(outBatch.ops.size());
    telemetry_.decodeUs = pendingDecodeUs_;
    pendingDecodeUs_ = 0u;
    telemetry_.yogaUs = yogaUs;
    telemetry_.diffUs = diffUs;
    telemetry_.totalCommitUs = totalUs;
    if (totalUs > telemetry_.maxCommitUs) telemetry_.maxCommitUs = totalUs;
    if (yogaUs > telemetry_.maxYogaUs) telemetry_.maxYogaUs = yogaUs;
    telemetry_.totalVisitedSlots += telemetry_.visitedSlots;
    telemetry_.totalLayoutRootsRun += layoutRootsRun;
    telemetry_.totalLayoutBoundariesHit += layoutBoundariesHit;
    telemetry_.totalTextMeasures += commitTextMeasures_;
    telemetry_.totalPaintOnlyTextUpdates += paintOnlyUpdates;
    return CoreStatus::Ok;
  }

  // Lazily cull unmaterialized descendants under `display: none` containers (Mutant M32 disables culling).
  auto &ordered = scratchOrdered_;
  ordered.clear();
  uint32_t lazyCulled = 0u;
  if (surf->rootSlot != kNoSlot) {
    auto &stack = scratchStack_;
    stack.clear();
    stack.push_back({static_cast<uint16_t>(surf->rootSlot), 0, false});
    while (!stack.empty()) {
      const DfsFrame f = stack.back();
      stack.pop_back();
      if (f.depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
      const bool isModalNode = (arena_.kindOf(f.slot) == kModal);
      // Freeze committed layouts of materialized descendants strictly under a `display: none` ancestor
      // (Mutant M36 disables this freeze): the ancestor itself emits `displayNone=1` (`View.GONE`/`isHidden`),
      // so zeroing and restoring hundreds of child frames wastes wire ops, StaticLayouts, and HWUI DisplayLists.
      const bool hiddenByAnc = (f.underDisplayNone && !isModalNode && dstMutant_ != 36);
      aux_[f.slot].hiddenByAncestor = hiddenByAnc;
      if (hiddenByAnc) aux_[f.slot].deferredHiddenLayout = true;
      if (f.underDisplayNone && !isModalNode && !aux_[f.slot].createdOnWire && dstMutant_ != 32) {
        ++lazyCulled;
      } else {
        ordered.push_back(f.slot);
      }
      const bool childUnderHidden = isModalNode
          ? false
          : (f.underDisplayNone || isDisplayNone(f.slot));
      // Push children in reverse using reusable `scratchKids_` so pop visits in exact sibling order.
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(f.slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], f.depth + 1, childUnderHidden});
      }
      scratchKids_.resize(mark);
    }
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
  // Order live-parent removals and surface-root detach first so a dying screen or subtree detaches from the live window
  // in a single top-level removeView before any remaining descendant removals run.

  // Detach a replaced or cleared surface root before live-parent or deleted-subtree removals.
  if (sd.committedRootSlot != kNoSlot && sd.committedRootSlot != surf->rootSlot) {
    const uint16_t oldRoot = static_cast<uint16_t>(sd.committedRootSlot);
    if (oldRoot < aux_.size() && aux_[oldRoot].insertedOnWire) {
      outBatch.putInt(kOpRemove);
      outBatch.putInt(surfaceId);
      outBatch.putInt(arena_.tagOf(oldRoot));
      outBatch.putInt(0);
      aux_[oldRoot].insertedOnWire = false;
    }
    sd.committedRootSlot = kNoSlot;
  }

  // Wake any parent whose previously-culled children are now revealed (`display: none -> flex`).
  for (uint16_t slot : ordered) {
    if (aux_[slot].hasCulledChildren && (arena_.kindOf(slot) == kModal || !isDisplayNone(slot))) {
      aux_[slot].childrenDirty = true;
      aux_[slot].hasCulledChildren = false;
    }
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
      const uint16_t chSlot = static_cast<uint16_t>(ch);
      if (aux_[chSlot].createdOnWire) {
        nextChildren.push_back(chSlot);
      } else {
        a.hasCulledChildren = true;
      }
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

  // Detach committed children of parents being deleted in this commit.
  // When both parent and child are non-semantic containers being deleted in the same commit (`pendingDeleteOnWire`),
  // skip redundant inner `OP_REMOVE`s (Mutant M37 restores them). Live-parent removal already detached the root of
  // the dying subtree, and `OP_DELETE` handles lifecycle teardown and `ViewPool` detachment on Android and iOS.
  // Always keep `OP_REMOVE` for surviving reparented children and semantic nav/foreign/modal boundaries.
  auto isSemanticBoundaryKind = [](Kind k) noexcept -> bool {
    return k == kStack || k == kScreen || k == kHeader || k == kHeaderSlot ||
           k == kTabs || k == kTab || k == kTabIcon || k == kToolbar || k == kToolbarItem ||
           k == kForeign || k == kModal;
  };
  for (uint16_t delSlot : surfaceDeletes) {
    auto &a = aux_[delSlot];
    if (a.committedChildren.empty()) continue;
    const int32_t parentTag = arena_.tagOf(delSlot);
    const bool semanticParent = isSemanticBoundaryKind(arena_.kindOf(delSlot));
    for (size_t i = a.committedChildren.size(); i > 0; --i) {
      const uint16_t oldCh = a.committedChildren[i - 1];
      const bool childDeleting = aux_[oldCh].pendingDeleteOnWire;
      const bool mustEmitRemove =
          dstMutant_ == 37 || !childDeleting || semanticParent || isSemanticBoundaryKind(arena_.kindOf(oldCh));
      if (mustEmitRemove) {
        outBatch.putInt(kOpRemove);
        outBatch.putInt(parentTag);
        outBatch.putInt(arena_.tagOf(oldCh));
        outBatch.putInt(static_cast<int32_t>(i - 1));
      }
      if (aux_[oldCh].committedParent == delSlot) {
        aux_[oldCh].committedParent = kNoSlot;
        aux_[oldCh].insertedOnWire = false;
      }
    }
    a.committedChildren.clear();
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
    sd.committedRootSlot = rootSlot;
  }

  for (uint16_t slot : ordered) {
    auto &a = aux_[slot];
    if (!a.childrenDirty) continue;
    auto &nextChildren = scratchNextChildren_;
    nextChildren.clear();
    for (uint32_t ch = arena_.firstChildOf(slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
      const uint16_t chSlot = static_cast<uint16_t>(ch);
      if (aux_[chSlot].createdOnWire) {
        nextChildren.push_back(chSlot);
      } else {
        a.hasCulledChildren = true;
      }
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
      if (!aux_[ch].hiddenByAncestor || !aux_[ch].committedLayout.valid) {
        const CommittedLayout lm = computeCommittedLayout(ch, wScale);
        encodeLayoutOp(outBatch, chTag, lm);
        if (ygNodes_[ch]) YGNodeSetHasNewLayout(ygNodes_[ch], false);
        aux_[ch].committedLayout = lm;
        aux_[ch].deferredHiddenLayout = false;
        if (chKind == kForeign) {
          appendForeignFrame(outBatch, chTag, lm, wScale, activeDensity_);
        }
      }
      aux_[ch].insertedOnWire = true;
      aux_[ch].committedParent = slot;
    }
    a.committedChildren.assign(nextChildren.begin(), nextChildren.end());
    a.childrenDirty = false;
  }

  for (uint16_t slot : ordered) {
    auto &a = aux_[slot];
    const int32_t tag = arena_.tagOf(slot);
    const Kind kind = arena_.kindOf(slot);
    bool slotMutated = false;
    if (a.propsDirty) {
      outBatch.putInt(kOpUpdateProps);
      outBatch.putInt(tag);
      outBatch.putInt(kind);
      encodePropsForSlot(outBatch, slot, wScale, activeRtl_);
      a.propsDirty = false;
      slotMutated = true;
    }
    if (a.stateDirty && kindHasState(kind)) {
      if (kind == kText) ensurePreparedTextForSlot(slot);
      outBatch.putInt(kOpUpdateState);
      outBatch.putInt(tag);
      outBatch.putInt(kind);
      encodeStateForSlot(outBatch, slot, wScale, activeFontScale_, activeRtl_);
      a.stateDirty = false;
      a.lastPreparedHandle = -1;
      slotMutated = true;
    }
    if (a.visibilityDirty) {
      outBatch.putInt(kOpSetVisibility);
      outBatch.putInt(tag);
      outBatch.putInt(static_cast<int32_t>(a.visibility));
      a.visibilityDirty = false;
      slotMutated = true;
    }
    if (!a.hiddenByAncestor && (ranLayout || !a.committedLayout.valid || configDirty || a.deferredHiddenLayout)) {
      YGNodeRef yg = ygNodes_[slot];
      if (!yg || YGNodeGetHasNewLayout(yg) || !a.committedLayout.valid || configDirty || a.deferredHiddenLayout) {
        const CommittedLayout lm = computeCommittedLayout(slot, wScale);
        if (yg) YGNodeSetHasNewLayout(yg, false);
        a.deferredHiddenLayout = false;
        if (lm != a.committedLayout) {
          const bool sizeChanged = (lm.wPxBits != a.committedLayout.wPxBits || lm.hPxBits != a.committedLayout.hPxBits);
          encodeLayoutOp(outBatch, tag, lm);
          a.committedLayout = lm;
          slotMutated = true;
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
    if (slotMutated) ++dirtySlots;
  }

  for (uint16_t ds : sd.dirtySlots) {
    if (arena_.surfaceIdxOf(ds) == surfIdxU8) aux_[ds].inDirtyList = false;
  }
  resetPreparedTextHandles(surfIdxU8);
  sd.clearForCommit();

  // Emit OP_DELETE strictly after all OP_REMOVEs.
  if (dstMutant_ != 3) emitPendingDeletes();

  outBatch.putInt(kOpEnd);

  const auto tCommitEnd = std::chrono::steady_clock::now();
  const auto yogaUs = static_cast<uint32_t>(
      std::chrono::duration_cast<std::chrono::microseconds>(tYogaEnd - tYogaStart).count());
  const auto diffUs = static_cast<uint32_t>(
      std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tYogaEnd).count());
  const auto totalUs = static_cast<uint32_t>(
      std::chrono::duration_cast<std::chrono::microseconds>(tCommitEnd - tCommitStart).count());
  telemetry_.commitSeq = txSeq;
  ++telemetry_.totalCommits;
  telemetry_.liveSlots = surf->nodeCount;
  telemetry_.visitedSlots = static_cast<uint32_t>(ordered.size());
  telemetry_.dirtySlots = dirtySlots + static_cast<uint32_t>(surfaceDeletes.size());
  telemetry_.layoutRootsRun = layoutRootsRun;
  telemetry_.layoutBoundariesHit = layoutBoundariesHit;
  telemetry_.textMeasures = commitTextMeasures_;
  telemetry_.paintOnlyTextUpdates = paintOnlyUpdates;
  telemetry_.lazyCulledSlots = lazyCulled;
  telemetry_.emittedOps = static_cast<uint32_t>(outBatch.ops.size());
  telemetry_.decodeUs = pendingDecodeUs_;
  pendingDecodeUs_ = 0u;
  telemetry_.yogaUs = yogaUs;
  telemetry_.diffUs = diffUs;
  telemetry_.totalCommitUs = totalUs;
  if (totalUs > telemetry_.maxCommitUs) telemetry_.maxCommitUs = totalUs;
  if (yogaUs > telemetry_.maxYogaUs) telemetry_.maxYogaUs = yogaUs;
  telemetry_.totalVisitedSlots += telemetry_.visitedSlots;
  telemetry_.totalLayoutRootsRun += layoutRootsRun;
  telemetry_.totalLayoutBoundariesHit += layoutBoundariesHit;
  telemetry_.totalTextMeasures += commitTextMeasures_;
  telemetry_.totalPaintOnlyTextUpdates += paintOnlyUpdates;
  return CoreStatus::Ok;
}

void DirectEngineCore::updateScrollOffset(int32_t tag, float offsetXDp, float offsetYDp) noexcept {
  if (!isDirectTag(tag)) return;
  const uint16_t slot = slotOfTag(tag);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < scrollOffsetTag_.size()) {
    scrollOffsetTag_[slot] = tag;
    scrollOffsetX_[slot] = clampFinite(offsetXDp, -1e6f, 1e6f, 0.f);
    scrollOffsetY_[slot] = clampFinite(offsetYDp, -1e6f, 1e6f, 0.f);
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
      listPlacedXDp_[slot] = clampFinite(xDp[i], -1e6f, 1e6f, 0.f);
      listPlacedYDp_[slot] = clampFinite(yDp[i], -1e6f, 1e6f, 0.f);
    }
  }
}

void DirectEngineCore::setAnimatedTransform(int32_t tag, float txDp, float tyDp, float sx, float sy) noexcept {
  if (!isDirectTag(tag)) return;
  const uint16_t slot = slotOfTag(tag);
  std::lock_guard<std::mutex> lock(scrollMutex_);
  if (slot < animTransformTag_.size()) {
    animTransformTag_[slot] = tag;
    animTxDp_[slot] = clampFinite(txDp, -1e6f, 1e6f, 0.f);
    animTyDp_[slot] = clampFinite(tyDp, -1e6f, 1e6f, 0.f);
    animSx_[slot] = clampFinite(sx, -1e4f, 1e4f, 1.f);
    animSy_[slot] = clampFinite(sy, -1e4f, 1e4f, 1.f);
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
  if (isSlotOrAncestorDisplayNone(slot)) {
    outRect = LayoutRect{0.f, 0.f, 0.f, 0.f};
    return true;
  }
  outRect.x = layoutLeftDp(slot);
  outRect.y = layoutTopDp(slot);
  outRect.width = sanitizeFloat(YGNodeLayoutGetWidth(yg));
  outRect.height = sanitizeFloat(YGNodeLayoutGetHeight(yg));
  return true;
}

bool DirectEngineCore::getBoundingClientRect(int32_t tag, bool includeTransform, LayoutRect &outRect) const noexcept {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return false;
  YGNodeRef selfYg = ygNodes_[slot];
  if (!selfYg) return false;
  if (isSlotOrAncestorDisplayNone(slot)) {
    outRect = LayoutRect{0.f, 0.f, 0.f, 0.f};
    return true;
  }

  float x = layoutLeftDp(slot);
  float y = layoutTopDp(slot);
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
    const float tx = clampFinite(hasAnim ? animTxDp_[slot] : p.txDp, -1e6f, 1e6f, 0.f);
    const float ty = clampFinite(hasAnim ? animTyDp_[slot] : p.tyDp, -1e6f, 1e6f, 0.f);
    const float sx = clampFinite(hasAnim ? animSx_[slot] : p.sx, -1e4f, 1e4f, 1.f);
    const float sy = clampFinite(hasAnim ? animSy_[slot] : p.sy, -1e4f, 1e4f, 1.f);
    const float cx = x + w * 0.5f;
    const float cy = y + h * 0.5f;
    w = clampFinite(w * std::abs(sx), 0.f, 1e9f, 0.f);
    h = clampFinite(h * std::abs(sy), 0.f, 1e9f, 0.f);
    x = clampFinite(cx - w * 0.5f + tx, -1e9f, 1e9f, 0.f);
    y = clampFinite(cy - h * 0.5f + ty, -1e9f, 1e9f, 0.f);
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
      const float pTx = clampFinite(hasAnim ? animTxDp_[ps] : props_[ps].txDp, -1e6f, 1e6f, 0.f);
      const float pTy = clampFinite(hasAnim ? animTyDp_[ps] : props_[ps].tyDp, -1e6f, 1e6f, 0.f);
      const float pSx = clampFinite(hasAnim ? animSx_[ps] : props_[ps].sx, -1e4f, 1e4f, 1.f);
      const float pSy = clampFinite(hasAnim ? animSy_[ps] : props_[ps].sy, -1e4f, 1e4f, 1.f);
      if (pSx != 1.f || pSy != 1.f) {
        const float pw = ygNodes_[ps] ? sanitizeFloat(YGNodeLayoutGetWidth(ygNodes_[ps])) : 0.f;
        const float ph = ygNodes_[ps] ? sanitizeFloat(YGNodeLayoutGetHeight(ygNodes_[ps])) : 0.f;
        const float pcx = pw * 0.5f;
        const float pcy = ph * 0.5f;
        const float absSx = std::abs(pSx);
        const float absSy = std::abs(pSy);
        x = clampFinite(pcx + (x - pcx) * pSx - (pSx < 0.f ? w * absSx : 0.f), -1e9f, 1e9f, 0.f);
        y = clampFinite(pcy + (y - pcy) * pSy - (pSy < 0.f ? h * absSy : 0.f), -1e9f, 1e9f, 0.f);
        w = clampFinite(w * absSx, 0.f, 1e9f, 0.f);
        h = clampFinite(h * absSy, 0.f, 1e9f, 0.f);
      }
      x = clampFinite(x + pTx, -1e9f, 1e9f, 0.f);
      y = clampFinite(y + pTy, -1e9f, 1e9f, 0.f);
    }
    if (ygNodes_[ps] != nullptr) {
      const int32_t pTag = arena_.tagOf(ps);
      if (ps < listPlacedTag_.size() && listPlacedTag_[ps] == pTag) {
        x += listPlacedXDp_[ps];
        y += listPlacedYDp_[ps];
      } else {
        x += layoutLeftDp(ps);
        y += layoutTopDp(ps);
      }
    }
    cur = arena_.parentOf(ps);
    ++hops;
  }

  outRect = LayoutRect{sanitizeFloat(x), sanitizeFloat(y), sanitizeFloat(w), sanitizeFloat(h)};
  return true;
}

uint64_t DirectEngineCore::stateDigest64() const noexcept {
  auto fbits = [](float f) noexcept -> uint32_t {
    return static_cast<uint32_t>(canonicalFloatBits(f));
  };
  uint64_t h = 0xcbf29ce484222325ULL;
  h = fnv1aMix(h, arena_.liveCount());
  h = fnv1aMix(h, arena_.allocatedCount());
  h = fnv1aMix(h, arena_.pendingReclaimCount());
  h = fnv1aMix(h, yogaAllocatedCount_);
  h = fnv1aMix(h, (static_cast<uint64_t>(liveKindSlabCount()) << 32) | liveAuxSlabCount());
  h = fnv1aMix(h, (static_cast<uint64_t>(pendingDeleteQueue_.size()) << 32) | immediateReclaimedSlots_.size());
  for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
    const auto *sf = arena_.surfaceAt(i);
    if (!sf || !sf->active) continue;
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(sf->surfaceId)) << 32) | sf->rootSlot);
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(sf->widthDp)) << 32) | fbits(sf->heightDp));
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(sf->density)) << 32) | fbits(sf->fontScale));
    h = fnv1aMix(h, (static_cast<uint64_t>(sf->rtl ? 1u : 0u) << 32) | sf->nodeCount);
  }
  for (uint32_t s = 0; s < arena_.capacity(); ++s) {
    const uint16_t slot = static_cast<uint16_t>(s);
    const SlotState st = arena_.stateOf(slot);
    if (st == SlotState::Free) continue;
    const auto &a = aux_[slot];
    const auto &p = props_[slot];
    h = fnv1aMix(h, (static_cast<uint64_t>(slot) << 32) | arena_.genOf(slot));
    h = fnv1aMix(h, (static_cast<uint64_t>(st) << 16) | static_cast<uint32_t>(arena_.kindOf(slot)));
    h = fnv1aMix(h, (static_cast<uint64_t>(arena_.parentOf(slot)) << 32) | arena_.firstChildOf(slot));
    h = fnv1aMix(h, (static_cast<uint64_t>(arena_.nextSiblingOf(slot)) << 32) | a.committedChildren.size());
    const uint64_t wireBits =
        (static_cast<uint64_t>(a.visibility) << 8) | (a.createdOnWire ? 1ULL : 0ULL) |
        (a.insertedOnWire ? 2ULL : 0ULL) | (a.pendingDeleteOnWire ? 4ULL : 0ULL) |
        (a.hasCulledChildren ? 8ULL : 0ULL) | (a.hiddenByAncestor ? 16ULL : 0ULL) |
        (a.deferredHiddenLayout ? 32ULL : 0ULL) | (static_cast<uint64_t>(a.emittedMask) << 16);
    h = fnv1aMix(h, wireBits);
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(p.backgroundColor)) << 32) | fbits(p.opacity));
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(p.radiusAll)) << 32) | static_cast<uint32_t>(p.pointerEvents));
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(p.txDp)) << 32) | fbits(p.tyDp));
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(p.sx)) << 32) | fbits(p.sy));
    h = fnv1aMix(h, (static_cast<uint64_t>(fbits(p.rotDeg)) << 32) |
                        (static_cast<uint32_t>(p.flags) << 16) | static_cast<uint32_t>(p.kindSlab != kNoSlab ? 1u : 0u));
    const auto &lm = a.committedLayout;
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.xPxBits)) << 32) | static_cast<uint32_t>(lm.yPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.wPxBits)) << 32) | static_cast<uint32_t>(lm.hPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.padLPxBits)) << 32) | static_cast<uint32_t>(lm.padTPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(static_cast<uint32_t>(lm.padRPxBits)) << 32) | static_cast<uint32_t>(lm.padBPxBits));
    h = fnv1aMix(h, (static_cast<uint64_t>(lm.rtlScrollContent) << 2) | (static_cast<uint64_t>(lm.displayNone) << 1) |
                        static_cast<uint64_t>(lm.rtl));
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
  scrollPool_.assertInvariants();
  inputPool_.assertInvariants();
  switchPool_.assertInvariants();
  spinnerPool_.assertInvariants();
  imagePool_.assertInvariants();
  modalPool_.assertInvariants();
  listPool_.assertInvariants();
  swipePool_.assertInvariants();
  blurPool_.assertInvariants();
  pluginPool_.assertInvariants();
  canvasPool_.assertInvariants();

  uint32_t expectedYoga = 0;
  uint32_t cEdge = 0, cDecor = 0, cA11y = 0, cText = 0, cNav = 0;
  uint32_t cScroll = 0, cInput = 0, cSw = 0, cSpin = 0, cImg = 0, cMod = 0, cList = 0, cSwipe = 0, cBlur = 0;
  uint32_t cPlugin = 0, cCanvas = 0;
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
          case kDirectPlugin: assert(pluginPool_.isAlive(p.kindSlab)); ++cPlugin; break;
          case kCanvas: assert(canvasPool_.isAlive(p.kindSlab)); ++cCanvas; break;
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
    }
  }
  assert(expectedYoga == yogaAllocatedCount_);
  assert(cEdge == edgePool_.liveCount());
  assert(cDecor == decorPool_.liveCount());
  assert(cA11y == a11yPool_.liveCount());
  assert(cText == textPool_.liveCount());
  assert(cNav == navPool_.liveCount());
  assert(cScroll == scrollPool_.liveCount());
  assert(cInput == inputPool_.liveCount());
  assert(cSw == switchPool_.liveCount());
  assert(cSpin == spinnerPool_.liveCount());
  assert(cImg == imagePool_.liveCount());
  assert(cMod == modalPool_.liveCount());
  assert(cList == listPool_.liveCount());
  assert(cSwipe == swipePool_.liveCount());
  assert(cBlur == blurPool_.liveCount());
  assert(cPlugin == pluginPool_.liveCount());
  assert(cCanvas == canvasPool_.liveCount());
  (void)expectedYoga;
  (void)cEdge; (void)cDecor; (void)cA11y; (void)cText; (void)cNav;
  (void)cScroll; (void)cInput; (void)cSw; (void)cSpin; (void)cImg; (void)cMod;
  (void)cList; (void)cSwipe; (void)cBlur; (void)cPlugin; (void)cCanvas;
}

}  // namespace expo::sveltecore

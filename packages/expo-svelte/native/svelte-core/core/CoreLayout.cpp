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

bool DirectEngineCore::isRelayoutBoundary(uint16_t slot, uint16_t rootSlot, float scale) const noexcept {
  if (slot == rootSlot) return false;
  if (arena_.stateOf(slot) != SlotState::Live) return false;
  const auto &a = aux_[slot];
  if (!a.createdOnWire || !a.committedLayout.valid || a.committedLayout.displayNone != 0) return false;
  if (a.layoutMutated || a.childrenDirty) return false;
  const Kind k = arena_.kindOf(slot);
  if (k == kModal || k == kText || k == kScroll || k == kList) return false;
  YGNodeRef yg = ygNodes_[slot];
  if (!yg || YGNodeHasMeasureFunc(yg)) return false;

  const YGValue w = YGNodeStyleGetWidth(yg);
  const YGValue h = YGNodeStyleGetHeight(yg);
  if (w.unit != YGUnitPoint || h.unit != YGUnitPoint) return false;
  if (!std::isfinite(w.value) || !std::isfinite(h.value) || w.value <= 0.f || h.value <= 0.f) return false;
  if (YGNodeStyleGetMinWidth(yg).unit != YGUnitUndefined || YGNodeStyleGetMaxWidth(yg).unit != YGUnitUndefined ||
      YGNodeStyleGetMinHeight(yg).unit != YGUnitUndefined || YGNodeStyleGetMaxHeight(yg).unit != YGUnitUndefined) {
    return false;
  }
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
  // Verify committed frame matches explicit Point dimensions within 1 physical pixel on both Android (px) and iOS (pt).
  const float committedWPx = bitsToFloat(a.committedLayout.wPxBits);
  const float committedHPx = bitsToFloat(a.committedLayout.hPxBits);
  const float expectedWPx = sanitizeFloat(w.value * scale);
  const float expectedHPx = sanitizeFloat(h.value * scale);
  const float tolWire = emitPixels_ ? 1.0f : (1.0f / std::max(1.0f, activeDensity_));
  if (std::fabs(committedWPx - expectedWPx) > tolWire || std::fabs(committedHPx - expectedHPx) > tolWire) return false;

  // Verify accumulated origin is pixel-grid-aligned so `roundLayoutResultsToPixelGrid(B, 0, 0)` matches root layout bit-for-bit.
  const float d = activeDensity_ > 0.f ? activeDensity_ : 1.f;
  float absX = 0.f, absY = 0.f;
  uint32_t cur = slot;
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (arena_.kindOf(s) == kModal) return false;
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

uint32_t DirectEngineCore::findRelayoutBoundary(uint16_t slot, uint16_t rootSlot, float scale) const noexcept {
  // Always climb to a STRICT ancestor of `slot` so `slot`'s own mutation cannot alter the boundary's size.
  uint32_t cur = arena_.parentOf(slot);
  uint32_t hops = 0;
  while (cur != kNoSlot && hops <= kMaxTreeDepth) {
    const uint16_t s = static_cast<uint16_t>(cur);
    if (arena_.kindOf(s) == kModal) return kNoSlot;
    if (isRelayoutBoundary(s, rootSlot, scale)) return s;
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
  if (surfIdxU8 >= kMaxSurfaces) return;
  auto &sd = surfaceDirty_[surfIdxU8];
  for (uint16_t ps : sd.preparedTextSlots) {
    if (ps < aux_.size() && arena_.surfaceIdxOf(ps) == surfIdxU8) {
      aux_[ps].lastPreparedHandle = -1;
    }
  }
  sd.preparedTextSlots.clear();
}

bool DirectEngineCore::hasDirtyModalOnSurface(const SurfaceSlot *surf, bool configDirty) const noexcept {
  if (activeModalCount_ == 0u || !surf) return false;
  uint32_t hops = 0;
  for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
       s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
    const uint16_t slot = static_cast<uint16_t>(s);
    if (arena_.kindOf(slot) == kModal && modalRootYg_[slot] != nullptr) {
      if (configDirty || aux_[slot].modalLayoutDirty || YGNodeIsDirty(modalRootYg_[slot])) {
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

  const bool dirtyModal = hasDirtyModalOnSurface(surf, configDirty);

  // O(dirty) paint-only and fixed-box text fast path: touches only mutated slots without running Yoga.
  if (!configDirty && !sd.structuralDirty && !sd.layoutDirty && surfaceDeletes.empty() &&
      rootReady && !dirtyModal) {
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
  uint16_t boundaryRoots[kMaxBoundaryDirtySlots]{};
  uint32_t boundaryRootCount = 0u;
  bool usedBoundaryLayout = false;
  try {
    if (lastPointScaleFactor_ != activeDensity_) {
      YGConfigSetPointScaleFactor(ygConfig_, activeDensity_);
      lastPointScaleFactor_ = activeDensity_;
    }
    const YGDirection dir = (activeRtl_ && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;

    // RelayoutBoundary fast path: when every layout-dirty slot sits inside a valid fixed-box
    // boundary with pixel-aligned origin and no structural/config/modal changes, run Yoga only on
    // those boundary subtrees instead of `rootYg` (avoids full-tree `roundLayoutResultsToPixelGrid`).
    if (!configDirty && !sd.structuralDirty && !sd.fullLayoutDirty && surfaceDeletes.empty() &&
        rootReady && !dirtyModal && !sd.layoutDirtySlots.empty()) {
      const uint16_t rootSlot = static_cast<uint16_t>(surf->rootSlot);
      bool allBounded = true;
      for (uint16_t ls : sd.layoutDirtySlots) {
        if (arena_.stateOf(ls) != SlotState::Live ||
            arena_.surfaceIdxOf(ls) != surfIdxU8) {
          continue;
        }
        const uint32_t b = findRelayoutBoundary(ls, rootSlot, wScale);
        if (b == kNoSlot) {
          allBounded = false;
          break;
        }
        bool dup = false;
        for (uint32_t k = 0; k < boundaryRootCount; ++k) {
          if (boundaryRoots[k] == static_cast<uint16_t>(b)) { dup = true; break; }
        }
        if (!dup) {
          if (boundaryRootCount >= kMaxBoundaryDirtySlots) {
            allBounded = false;
            break;
          }
          boundaryRoots[boundaryRootCount++] = static_cast<uint16_t>(b);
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
            boundaryRoots[writeIdx++] = candidate;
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
          const float bw = YGNodeStyleGetWidth(bYg).value;
          const float bh = YGNodeStyleGetHeight(bYg).value;
          const uint32_t p = arena_.parentOf(b);
          const bool parentRtl = (p != kNoSlot) ? resolveNodeRtl(static_cast<uint16_t>(p), activeRtl_) : activeRtl_;
          const YGDirection bDir = (parentRtl && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;
          YGNodeCalculateLayout(bYg, bw, bh, bDir);
          YGNodeSetHasNewLayout(bYg, false);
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
    if (arena_.surfaceIdxOf(ls) == surfIdxU8) aux_[ls].layoutMutated = false;
  }

  // O(subtree + dirty) boundary-only diff fast path: skip full-surface DFS and structural passes.
  if (usedBoundaryLayout) {
    auto &ordered = scratchOrdered_;
    ordered.clear();
    auto &stack = scratchStack_;
    stack.clear();
    for (uint32_t k = 0; k < boundaryRootCount; ++k) {
      const uint16_t b = boundaryRoots[k];
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(b); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], 1});
      }
      scratchKids_.resize(mark);
    }
    while (!stack.empty()) {
      const DfsFrame f = stack.back();
      stack.pop_back();
      if (f.depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
      // Clear any saved nested-boundary origin on descendants whose parent boundary just ran Yoga.
      aux_[f.slot].boundaryOriginValid = false;
      ordered.push_back(f.slot);
      const size_t mark = scratchKids_.size();
      for (uint32_t ch = arena_.firstChildOf(f.slot); ch != kNoSlot; ch = arena_.nextSiblingOf(static_cast<uint16_t>(ch))) {
        scratchKids_.push_back(static_cast<uint16_t>(ch));
      }
      for (size_t i = scratchKids_.size(); i > mark; --i) {
        stack.push_back({scratchKids_[i - 1], f.depth + 1});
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
      YGNodeRef yg = ygNodes_[slot];
      if (!yg || YGNodeGetHasNewLayout(yg) || !a.committedLayout.valid) {
        const CommittedLayout lm = computeCommittedLayout(slot, wScale);
        if (yg) YGNodeSetHasNewLayout(yg, false);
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

  // Detach a replaced or cleared surface root before emitting new root OP_INSERT.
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
    if (ranLayout || !a.committedLayout.valid || configDirty) {
      YGNodeRef yg = ygNodes_[slot];
      if (!yg || YGNodeGetHasNewLayout(yg) || !a.committedLayout.valid || configDirty) {
        const CommittedLayout lm = computeCommittedLayout(slot, wScale);
        if (yg) YGNodeSetHasNewLayout(yg, false);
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
  telemetry_.totalTextMeasures += commitTextMeasures_;
  telemetry_.totalPaintOnlyTextUpdates += paintOnlyUpdates;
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

  const uint8_t animSurfIdx = arena_.surfaceIdxOf(changedSlot);
  if (animSurfIdx < kMaxSurfaces) {
    auto &asd = surfaceDirty_[animSurfIdx];
    for (uint16_t ps : asd.preparedTextSlots) {
      if (arena_.surfaceIdxOf(ps) == animSurfIdx) aux_[ps].lastPreparedHandle = -1;
    }
    asd.preparedTextSlots.clear();
  }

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

  if (lastPointScaleFactor_ != activeDensity_) {
    YGConfigSetPointScaleFactor(ygConfig_, activeDensity_);
    lastPointScaleFactor_ = activeDensity_;
  }
  const YGDirection dir = (activeRtl_ && dstMutant_ != 4) ? YGDirectionRTL : YGDirectionLTR;
  uint16_t walkRoot = static_cast<uint16_t>(surf->rootSlot);
  try {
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
      uint32_t clrHops = 0;
      for (uint32_t s = surf->headSlot; s != kNoSlot && clrHops <= arena_.capacity();
           s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++clrHops) {
        aux_[static_cast<uint16_t>(s)].boundaryOriginValid = false;
      }
      YGNodeCalculateLayout(ygNodes_[walkRoot], surf->widthDp, surf->heightDp, dir);
    }
  } catch (const std::exception &) {
    return CoreStatus::LayoutException;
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
        const bool sizeChanged = (lm.wPxBits != aux_[s].committedLayout.wPxBits || lm.hPxBits != aux_[s].committedLayout.hPxBits);
        aux_[s].committedLayout = lm;
        if (sizeChanged && props_[s].radiusPercentMask != 0) {
          aux_[s].propsDirty = true;
          enqueueDirtySlot(s);
        }
        outLayoutOps.push_back(arena_.tagOf(s));
        outLayoutOps.push_back(lm.xPxBits);
        outLayoutOps.push_back(lm.yPxBits);
        outLayoutOps.push_back(lm.wPxBits);
        outLayoutOps.push_back(lm.hPxBits);
        outLayoutOps.push_back(lm.padLPxBits);
        outLayoutOps.push_back(lm.padTPxBits);
        outLayoutOps.push_back(lm.padRPxBits);
        outLayoutOps.push_back(lm.padBPxBits);
        outLayoutOps.push_back(lm.wireFlags());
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
    if (!found) {
      if (list.size() >= 32) return CoreStatus::CapacityExceeded;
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
        x += layoutLeftDp(ps);
        y += layoutTopDp(ps);
      }
    }
    cur = arena_.parentOf(ps);
    ++hops;
  }

  outRect = LayoutRect{x, y, w, h};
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
        (a.hasCulledChildren ? 8ULL : 0ULL) | (static_cast<uint64_t>(a.emittedMask) << 16);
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
  pluginPool_.assertInvariants();
  canvasPool_.assertInvariants();

  uint32_t expectedYoga = 0;
  uint32_t cEdge = 0, cDecor = 0, cA11y = 0, cText = 0, cNav = 0, cOv = 0;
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
  assert(cPlugin == pluginPool_.liveCount());
  assert(cCanvas == canvasPool_.liveCount());
  (void)expectedYoga;
  (void)cEdge; (void)cDecor; (void)cA11y; (void)cText; (void)cNav; (void)cOv;
  (void)cScroll; (void)cInput; (void)cSw; (void)cSpin; (void)cImg; (void)cMod;
  (void)cList; (void)cSwipe; (void)cBlur; (void)cPlugin; (void)cCanvas;
}

}  // namespace expo::sveltecore

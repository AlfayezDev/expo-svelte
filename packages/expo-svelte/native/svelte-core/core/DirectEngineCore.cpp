#include "CoreInternal.h"

namespace expo::sveltecore {
using namespace detail;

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
      case kDirectPlugin: pluginPool_.release(p.kindSlab); break;
      case kCanvas: canvasPool_.release(p.kindSlab); break;
      default:
        assert(false && "Unexpected kindSlab on non-kind slot");
        p.kindSlab = kNoSlab;
        break;
    }
  }
  if (a.textSlab != kNoSlab) textPool_.release(a.textSlab);
  if (a.navSlab != kNoSlab) navPool_.release(a.navSlab);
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

  props_[slot] = NodeProps{};
  auto &a = aux_[slot];
  a.propsDirty = true;
  a.stateDirty = kindHasState(kind);
  a.childrenDirty = false;
  a.inDirtyList = false;
  a.inLayoutDirtyList = false;
  a.layoutMutated = false;
  a.boundaryOriginValid = false;
  a.createdOnWire = false;
  a.insertedOnWire = false;
  a.pendingDeleteOnWire = false;
  a.visibilityDirty = false;
  a.hasCulledChildren = false;
  a.hiddenByAncestor = false;
  a.deferredHiddenLayout = false;
  a.measuredInCommit = false;
  a.visibility = kVisVisible;
  a.emittedMask = 0;
  a.committedParent = kNoSlot;
  a.committedChildren.clear();
  a.committedLayout = CommittedLayout{};
  a.boundaryLeftDp = 0.f;
  a.boundaryTopDp = 0.f;
  a.modalLayoutDirty = false;
  a.lastPreparedHandle = -1;
  if (kind == kModal) {
    markSurfaceStructuralDirty(arena_.surfaceIdxOf(slot));
  } else {
    markSurfaceStructureMutated(arena_.surfaceIdxOf(slot));
  }
  {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    scrollOffsetTag_[slot] = 0;
    scrollOffsetX_[slot] = 0.f;
    scrollOffsetY_[slot] = 0.f;
    animTransformTag_[slot] = 0;
    listPlacedTag_[slot] = 0;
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
    props_[slot].setClipsToBounds(true);
    YGNodeStyleSetOverflow(node, YGOverflowScroll);
    YGNodeSetMinContentWidth(node, 0.f);
    YGNodeSetMinContentHeight(node, 0.f);
  }
  if (kind == kList) {
    props_[slot].setClipsToBounds(true);
    YGNodeStyleSetOverflow(node, YGOverflowHidden);
    YGNodeSetMinContentWidth(node, 0.f);
    YGNodeSetMinContentHeight(node, 0.f);
  }
  if (kind == kModal) {
    // Modal placeholder sits at 0x0 in main tree; its children live in a detached modal Yoga root.
    YGNodeStyleSetWidth(node, 0.f);
    YGNodeStyleSetHeight(node, 0.f);
    YGNodeRef modalRoot = allocYgNode();
    modalRootYg_[slot] = modalRoot;
    ++activeModalCount_;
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
    scrollOffsetTag_[slot] = 0;
    animTransformTag_[slot] = 0;
    listPlacedTag_[slot] = 0;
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
  aux_[slot].visibilityDirty = false;
  aux_[slot].hasCulledChildren = false;
  aux_[slot].hiddenByAncestor = false;
  aux_[slot].deferredHiddenLayout = false;
  aux_[slot].measuredInCommit = false;
  aux_[slot].visibility = kVisVisible;
  aux_[slot].inDirtyList = false;
  aux_[slot].inLayoutDirtyList = false;
  aux_[slot].layoutMutated = false;
  aux_[slot].boundaryOriginValid = false;
  aux_[slot].lastPreparedHandle = -1;
}

void DirectEngineCore::enqueueDirtySlot(uint16_t slot) {
  if (dstMutant_ == 30) return;  // Anti-theatre mutant M30: drop dirty-list registration to prove DST catches missed updates.
  const uint8_t sIdx = arena_.surfaceIdxOf(slot);
  if (sIdx >= kMaxSurfaces) return;
  if (!aux_[slot].inDirtyList) {
    aux_[slot].inDirtyList = true;
    surfaceDirty_[sIdx].dirtySlots.push_back(slot);
  }
}

void DirectEngineCore::markSurfaceStructuralDirty(uint8_t surfIdx) noexcept {
  if (surfIdx >= kMaxSurfaces) return;
  auto &sd = surfaceDirty_[surfIdx];
  sd.structuralDirty = true;
  sd.layoutDirty = true;
  sd.fullLayoutDirty = true;
}

void DirectEngineCore::markSurfaceStructureMutated(uint8_t surfIdx) noexcept {
  if (surfIdx >= kMaxSurfaces) return;
  surfaceDirty_[surfIdx].structuralDirty = true;
}

void DirectEngineCore::markSlotLayoutDirty(uint16_t slot) {
  const uint8_t sIdx = arena_.surfaceIdxOf(slot);
  if (sIdx >= kMaxSurfaces) return;
  auto &sd = surfaceDirty_[sIdx];
  sd.layoutDirty = true;
  if (!aux_[slot].inLayoutDirtyList) {
    if (sd.layoutDirtySlots.size() < kMaxBoundaryDirtySlots) {
      aux_[slot].inLayoutDirtyList = true;
      aux_[slot].layoutMutated = true;
      sd.layoutDirtySlots.push_back(slot);
    } else {
      sd.fullLayoutDirty = true;
    }
  } else {
    aux_[slot].layoutMutated = true;
  }
}

void DirectEngineCore::markChildrenLayoutDirty(uint16_t slot) {
  const uint8_t sIdx = arena_.surfaceIdxOf(slot);
  if (sIdx >= kMaxSurfaces) return;
  auto &sd = surfaceDirty_[sIdx];
  sd.layoutDirty = true;
  if (!aux_[slot].inLayoutDirtyList) {
    if (sd.layoutDirtySlots.size() < kMaxBoundaryDirtySlots) {
      aux_[slot].inLayoutDirtyList = true;
      sd.layoutDirtySlots.push_back(slot);
    } else {
      sd.fullLayoutDirty = true;
    }
  }
}

void DirectEngineCore::recordPreparedTextSlot(uint16_t slot) {
  const uint8_t sIdx = arena_.surfaceIdxOf(slot);
  if (sIdx >= kMaxSurfaces) return;
  surfaceDirty_[sIdx].preparedTextSlots.push_back(slot);
}

bool DirectEngineCore::isFixedBoxText(uint16_t slot) const noexcept {
  YGNodeRef yg = ygNodes_[slot];
  if (!yg) return false;
  const YGValue w = YGNodeStyleGetWidth(yg);
  const YGValue h = YGNodeStyleGetHeight(yg);
  if (w.unit != YGUnitPoint || h.unit != YGUnitPoint) return false;
  if (!std::isfinite(w.value) || !std::isfinite(h.value) || w.value < 0.f || h.value < 0.f) return false;
  return true;
}

bool DirectEngineCore::isDisplayNone(uint16_t slot) const noexcept {
  YGNodeRef yg = ygNodes_[slot];
  return yg != nullptr && YGNodeStyleGetDisplay(yg) == YGDisplayNone;
}

CoreStatus DirectEngineCore::setNodeVisibility(int32_t tag, uint8_t vis) {
  if (vis > kVisBackground) return CoreStatus::InvalidOpcode;
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (aux_[slot].visibility == vis) return CoreStatus::Ok;
  aux_[slot].visibility = vis;
  aux_[slot].visibilityDirty = true;
  enqueueDirtySlot(slot);
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setSurfaceVisibility(int32_t surfaceId, uint8_t vis) {
  if (vis > kVisBackground) return CoreStatus::InvalidOpcode;
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  const auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));
  uint32_t hops = 0;
  for (uint32_t s = surf->headSlot; s != kNoSlot && hops <= arena_.capacity();
       s = arena_.surfaceNextOf(static_cast<uint16_t>(s)), ++hops) {
    const uint16_t slot = static_cast<uint16_t>(s);
    if (aux_[slot].visibility != vis) {
      aux_[slot].visibility = vis;
      aux_[slot].visibilityDirty = true;
      enqueueDirtySlot(slot);
    }
  }
  return CoreStatus::Ok;
}

uint8_t DirectEngineCore::nodeVisibility(int32_t tag) const noexcept {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return kVisVisible;
  return aux_[slot].visibility;
}

void DirectEngineCore::drainImmediateReclaimedSlots(std::vector<uint16_t> &out) noexcept {
  if (immediateReclaimedSlots_.empty()) return;
  out.insert(out.end(), immediateReclaimedSlots_.begin(), immediateReclaimedSlots_.end());
  immediateReclaimedSlots_.clear();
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
        ++core.commitTextMeasures_;
        res = core.measurer_->measureText(
            core.textPool_.at(tsIdx).spec, width, wm, height, hm, core.activeDensity_, core.activeFontScale_, nodeRtl);
        if (!core.aux_[slot].measuredInCommit) {
          core.aux_[slot].measuredInCommit = true;
          core.recordPreparedTextSlot(slot);
        }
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
  if (st == CoreStatus::Ok && idx < kMaxSurfaces) {
    surfaceLayoutConfigDirty_[idx] = true;
    surfaceDirty_[idx].resetAll();
  }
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
  const float safeW = std::isfinite(widthDp) ? std::clamp(widthDp, 0.f, 1e6f) : 0.f;
  const float safeH = std::isfinite(heightDp) ? std::clamp(heightDp, 0.f, 1e6f) : 0.f;
  const bool hasDensity = (dstMutant_ == 35) ? (density > 0.f) : (std::isfinite(density) && density > 0.f);
  const float safeDensity = (dstMutant_ == 35) ? density : (hasDensity ? std::clamp(density, 0.1f, 32.f) : surf->density);
  const bool hasFontScale = (dstMutant_ == 35) ? (fontScale > 0.f) : (std::isfinite(fontScale) && fontScale > 0.f);
  const float safeFontScale = (dstMutant_ == 35) ? fontScale : (hasFontScale ? std::clamp(fontScale, 0.1f, 16.f) : surf->fontScale);
  const bool densityChanged = hasDensity && surf->density != safeDensity;
  const bool fontScaleChanged = hasFontScale && surf->fontScale != safeFontScale;
  const bool rtlChanged = surf->rtl != rtl;
  surf->widthDp = (dstMutant_ == 35) ? widthDp : safeW;
  surf->heightDp = (dstMutant_ == 35) ? heightDp : safeH;
  if (hasDensity) surf->density = safeDensity;
  if (hasFontScale) surf->fontScale = safeFontScale;
  surf->rtl = rtl;
  surfaceLayoutConfigDirty_[idx] = true;
  markSurfaceStructuralDirty(static_cast<uint8_t>(idx));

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
      syncYogaBordersForRtl(slot, resolveNodeRtl(slot, rtl));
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
    const CoreStatus st = arena_.transitionToPendingReclaim(slot);
    assert(st == CoreStatus::Ok);
    (void)st;
    if (!outBatch || !emitDel) {
      const CoreStatus r = arena_.reclaimSlot(slot);
      assert(r == CoreStatus::Ok);
      (void)r;
      if (outBatch && immediateReclaimedSlots_.size() < kMaxSlots) {
        immediateReclaimedSlots_.push_back(slot);
      }
    }
  }
  // Drain any already-pending deletes belonging to this surface so slots never strand in PendingReclaim
  // and live views on the surface are cleaned up when `outBatch` is emitted.
  {
    size_t keep = 0;
    for (size_t i = 0; i < pendingDeleteQueue_.size(); ++i) {
      const auto &pd = pendingDeleteQueue_[i];
      if (pd.surfaceId == surfaceId) {
        const int32_t tag = arena_.tagOf(pd.slot);
        const bool pendingOnWire = aux_[pd.slot].pendingDeleteOnWire;
        aux_[pd.slot].committedChildren.clear();
        aux_[pd.slot].pendingDeleteOnWire = false;
        if (outBatch && pendingOnWire) {
          outBatch->putInt(kOpDelete);
          outBatch->putInt(tag);
        } else if (arena_.stateOf(pd.slot) == SlotState::PendingReclaim) {
          const CoreStatus r = arena_.reclaimSlot(pd.slot);
          assert(r == CoreStatus::Ok);
          (void)r;
          if (outBatch && immediateReclaimedSlots_.size() < kMaxSlots) {
            immediateReclaimedSlots_.push_back(pd.slot);
          }
        }
      } else {
        pendingDeleteQueue_[keep++] = pd;
      }
    }
    pendingDeleteQueue_.resize(keep);
  }
  if (outBatch) outBatch->putInt(kOpEnd);
  arena_.deactivateSurface(static_cast<uint32_t>(idx));
  surfaceLayoutConfigDirty_[idx] = false;
  surfaceDirty_[idx].resetAll();
  if (arena_.liveCount() == 0) drainYgNodePool();
  return CoreStatus::Ok;
}

void DirectEngineCore::resetAll() noexcept {
  const uint32_t cap = arena_.capacity();
  // Detach all Yoga children before freeing so no node holds a dangling parent/child ref.
  for (uint32_t s = 0; s < cap; ++s) {
    if (ygNodes_[s] != nullptr) YGNodeRemoveAllChildren(ygNodes_[s]);
    if (modalRootYg_[s] != nullptr) YGNodeRemoveAllChildren(modalRootYg_[s]);
  }
  for (uint32_t s = 0; s < cap; ++s) {
    if (ygNodes_[s] != nullptr) {
      freeYgNode(ygNodes_[s]);
      ygNodes_[s] = nullptr;
    }
    if (modalRootYg_[s] != nullptr) {
      freeYgNode(modalRootYg_[s]);
      modalRootYg_[s] = nullptr;
    }
    aux_[s] = SlotAux{};
    props_[s] = NodeProps{};
  }
  edgePool_.resetAll();
  decorPool_.resetAll();
  a11yPool_.resetAll();
  textPool_.resetAll();
  navPool_.resetAll();
  scrollPool_.resetAll();
  inputPool_.resetAll();
  switchPool_.resetAll();
  spinnerPool_.resetAll();
  imagePool_.resetAll();
  modalPool_.resetAll();
  listPool_.resetAll();
  swipePool_.resetAll();
  blurPool_.resetAll();
  pluginPool_.resetAll();
  canvasPool_.resetAll();
  resetTelemetry();
  {
    std::lock_guard<std::mutex> lock(scrollMutex_);
    for (int32_t &t : scrollOffsetTag_) t = 0;
    for (int32_t &t : animTransformTag_) t = 0;
    for (int32_t &t : listPlacedTag_) t = 0;
  }
  pendingDeleteQueue_.clear();
  immediateReclaimedSlots_.clear();
  atomPool_.clear();
  for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
    surfaceLayoutConfigDirty_[i] = false;
    surfaceDirty_[i].resetAll();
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

  const uint8_t surfIdx = arena_.surfaceIdxOf(slot);
  const bool wasModal = (arena_.kindOf(slot) == kModal);
  bool wasRoot = false;
  markSurfaceStructureMutated(surfIdx);
  int32_t ownerSid = -1;
  if (auto *surf = arena_.surfaceAt(surfIdx)) {
    ownerSid = surf->surfaceId;
    if (surf->rootSlot == slot) {
      surf->rootSlot = kNoSlot;
      wasRoot = true;
    }
  }

  // Mark old/committed parents' children dirty so `OP_REMOVE` is emitted strictly before `OP_DELETE`.
  // Note: `DirectHost` emits `setChildren` (unlinking `slot` so `oldParent == kNoSlot`) BEFORE
  // `deleteNode`, so an already-detached slot whose `committedParent` is live inside a boundary
  // must mark `committedParent` via `markChildrenLayoutDirty` without forcing `fullLayoutDirty`.
  const uint32_t oldParent = arena_.parentOf(slot);
  if (oldParent != kNoSlot && oldParent < aux_.size()) {
    aux_[oldParent].childrenDirty = true;
  }
  const uint32_t committedParent = aux_[slot].committedParent;
  if (committedParent != kNoSlot && committedParent < aux_.size()) {
    aux_[committedParent].childrenDirty = true;
  }

  auto markParentDirtyOrFull = [&](uint32_t p) {
    if (p == kNoSlot) return;
    if (p >= aux_.size() || arena_.stateOf(static_cast<uint16_t>(p)) != SlotState::Live ||
        arena_.kindOf(static_cast<uint16_t>(p)) == kModal) {
      markSurfaceStructuralDirty(surfIdx);
    } else {
      markChildrenLayoutDirty(static_cast<uint16_t>(p));
    }
  };
  if (wasRoot || wasModal) {
    markSurfaceStructuralDirty(surfIdx);
  } else {
    markParentDirtyOrFull(oldParent);
    if (committedParent != oldParent) {
      markParentDirtyOrFull(committedParent);
    }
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
  } else {
    // Deleted before ever committed to native (or lazily culled under `display: none`):
    // safe to immediately return to FIFO freeList and report back to JS SlotAllocator.
    const CoreStatus r = arena_.reclaimSlot(slot);
    assert(r == CoreStatus::Ok);
    (void)r;
    if (immediateReclaimedSlots_.size() < kMaxSlots) {
      immediateReclaimedSlots_.push_back(slot);
    }
  }
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setSurfaceRoot(int32_t surfaceId, int32_t rootTag) {
  const int32_t idx = arena_.findSurfaceIndex(surfaceId);
  if (idx < 0) return CoreStatus::SurfaceNotFound;
  auto *surf = arena_.surfaceAt(static_cast<uint32_t>(idx));
  if (rootTag == 0) {
    if (surf->rootSlot != kNoSlot) {
      surf->rootSlot = kNoSlot;
      markSurfaceStructuralDirty(static_cast<uint8_t>(idx));
    }
    return CoreStatus::Ok;
  }
  uint16_t slot = 0;
  if (!arena_.resolveTag(rootTag, slot)) return CoreStatus::StaleGeneration;
  if (arena_.surfaceIdxOf(slot) != static_cast<uint8_t>(idx)) return CoreStatus::InvalidStateTransition;
  surf->rootSlot = slot;
  markSurfaceStructuralDirty(static_cast<uint8_t>(idx));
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
        markSurfaceStructureMutated(arena_.surfaceIdxOf(parentSlot));
        if (arena_.kindOf(parentSlot) == kModal) {
          aux_[parentSlot].modalLayoutDirty = true;
          markSurfaceStructuralDirty(arena_.surfaceIdxOf(parentSlot));
        } else {
          markChildrenLayoutDirty(parentSlot);
        }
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
        markSurfaceStructureMutated(arena_.surfaceIdxOf(parentSlot));
        if (arena_.kindOf(parentSlot) == kModal) {
          aux_[parentSlot].modalLayoutDirty = true;
          markSurfaceStructuralDirty(arena_.surfaceIdxOf(parentSlot));
        } else {
          markChildrenLayoutDirty(parentSlot);
        }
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
  const uint8_t surfIdx = arena_.surfaceIdxOf(parentSlot);
  for (uint16_t childSlot : scratchNewChildren_) {
    const uint32_t prevParent = arena_.parentOf(childSlot);
    if (prevParent != kNoSlot && prevParent != parentSlot && prevParent < aux_.size()) {
      aux_[prevParent].childrenDirty = true;
      const uint16_t pp = static_cast<uint16_t>(prevParent);
      if (arena_.kindOf(pp) == kModal) {
        aux_[pp].modalLayoutDirty = true;
        markSurfaceStructuralDirty(surfIdx);
      } else {
        markChildrenLayoutDirty(pp);
      }
    }
    const CoreStatus st = arena_.appendChild(parentSlot, childSlot);
    if (st != CoreStatus::Ok) return st;
    if (arena_.stateOf(childSlot) == SlotState::Allocated) {
      const CoreStatus liveSt = arena_.transitionToLive(childSlot);
      if (liveSt != CoreStatus::Ok) return liveSt;
    }
  }
  aux_[parentSlot].childrenDirty = true;
  markSurfaceStructureMutated(surfIdx);
  if (arena_.kindOf(parentSlot) == kModal) {
    aux_[parentSlot].modalLayoutDirty = true;
    markSurfaceStructuralDirty(surfIdx);
  } else {
    markChildrenLayoutDirty(parentSlot);
  }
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

  // O(oldN + newN) minimal surviving-children sync: keep surviving children whose target order
  // is strictly increasing attached in Yoga so multi-row list scrolls never invalidate sibling caches.
  size_t prefix = 0;
  while (prefix < oldN && prefix < newN && YGNodeGetChild(container, prefix) == ygNodes_[scratchKids_[prefix]]) {
    ++prefix;
  }
  if (prefix == oldN && prefix == newN) return;

  if (scratchSlotToNextIdx_.size() < aux_.size()) {
    scratchSlotToNextIdx_.assign(aux_.size(), -1);
  }
  for (size_t j = prefix; j < newN; ++j) {
    scratchSlotToNextIdx_[scratchKids_[j]] = static_cast<int32_t>(j);
  }
  scratchKeepOld_.assign(oldN, 0);
  for (size_t i = 0; i < prefix; ++i) scratchKeepOld_[i] = 1;
  int32_t lastTarget = static_cast<int32_t>(prefix) - 1;
  for (size_t i = prefix; i < oldN; ++i) {
    YGNodeRef oldYg = YGNodeGetChild(container, i);
    const uintptr_t packed = reinterpret_cast<uintptr_t>(YGNodeGetContext(oldYg));
    if (packed > 0u) {
      const uint32_t oldSlot = static_cast<uint32_t>(packed - 1u);
      const int32_t target = (oldSlot < scratchSlotToNextIdx_.size()) ? scratchSlotToNextIdx_[oldSlot] : -1;
      if (target > lastTarget) {
        scratchKeepOld_[i] = 1;
        lastTarget = target;
      }
    }
  }
  for (size_t j = prefix; j < newN; ++j) {
    scratchSlotToNextIdx_[scratchKids_[j]] = -1;
  }

  for (size_t i = oldN; i > prefix; --i) {
    if (!scratchKeepOld_[i - 1]) {
      YGNodeRef removed = YGNodeGetChild(container, i - 1);
      YGNodeRemoveChild(container, removed);
    }
  }
  for (size_t i = prefix; i < newN; ++i) {
    YGNodeRef childYg = ygNodes_[scratchKids_[i]];
    if (i < YGNodeGetChildCount(container) && YGNodeGetChild(container, i) == childYg) {
      continue;
    }
    if (YGNodeRef oldP = YGNodeGetParent(childYg)) {
      YGNodeRemoveChild(oldP, childYg);
    }
    YGNodeInsertChild(container, childYg, i);
  }
  assert(YGNodeGetChildCount(container) == newN);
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
  bool metricsUnchanged = false;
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
    // Pure color/background/opacity/shadow/link changes (e.g. Dark<->Light flips, optimistic like tint)
    // cannot alter glyph shaping or line breaks, so skip YGNodeMarkDirty and full-tree Yoga layout.
    if (!paraPropsChanged && prev.fragments.size() == spec.fragments.size()) {
      metricsUnchanged = true;
      for (size_t i = 0; i < prev.fragments.size(); ++i) {
        const auto &a = prev.fragments[i];
        const auto &b = spec.fragments[i];
        if (a.text != b.text ||
            floatToBits(a.fontSizeDp) != floatToBits(b.fontSizeDp) ||
            a.fontWeight != b.fontWeight ||
            a.italic != b.italic ||
            a.fontFamily != b.fontFamily ||
            floatToBits(a.letterSpacingDp) != floatToBits(b.letterSpacingDp) ||
            floatToBits(a.lineHeightDp) != floatToBits(b.lineHeightDp) ||
            a.allowFontScaling != b.allowFontScaling ||
            floatToBits(a.maxFontSizeMultiplier) != floatToBits(b.maxFontSizeMultiplier) ||
            a.flags != b.flags ||
            a.transform != b.transform ||
            a.fontVariant != b.fontVariant) {
          metricsUnchanged = false;
          break;
        }
      }
    }
  }

  if (aux_[slot].textSlab == kNoSlab) aux_[slot].textSlab = textPool_.alloc();
  assert(aux_[slot].textSlab != kNoSlab);
  const bool paintOnly =
      dstMutant_ != 31 &&
      !paraPropsChanged &&
      !spec.adjustsFontSizeToFit &&
      aux_[slot].createdOnWire &&
      aux_[slot].committedLayout.valid &&
      aux_[slot].committedLayout.displayNone == 0 &&
      !aux_[slot].hiddenByAncestor &&
      (isFixedBoxText(slot) || metricsUnchanged);
  textPool_.at(aux_[slot].textSlab).spec = std::move(spec);
  aux_[slot].lastPreparedHandle = -1;
  aux_[slot].stateDirty = true;
  if (paraPropsChanged) {
    aux_[slot].propsDirty = true;
  }
  enqueueDirtySlot(slot);
  if (paintOnly) {
    const uint8_t sIdx = arena_.surfaceIdxOf(slot);
    if (sIdx < kMaxSurfaces) ++surfaceDirty_[sIdx].pendingPaintOnlyTextUpdates;
  } else if (ygNodes_[slot] != nullptr && YGNodeHasMeasureFunc(ygNodes_[slot])) {
    YGNodeMarkDirty(ygNodes_[slot]);
    markSlotLayoutDirty(slot);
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
  aux_[slot].propsDirty = true;
  enqueueDirtySlot(slot);
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::setModalSize(int32_t tag, float widthDp, float heightDp) {
  uint16_t slot = 0;
  if (!arena_.resolveTag(tag, slot)) return CoreStatus::StaleGeneration;
  if (arena_.kindOf(slot) != kModal) return CoreStatus::InvalidKind;
  const float w = (std::isfinite(widthDp) && widthDp >= 0.f) ? std::clamp(widthDp, 0.f, 1e6f) : 0.f;
  const float h = (std::isfinite(heightDp) && heightDp >= 0.f) ? std::clamp(heightDp, 0.f, 1e6f) : 0.f;
  auto &ms = ensureModalState(slot);
  if (ms.widthDp != w || ms.heightDp != h) {
    ms.widthDp = w;
    ms.heightDp = h;
    aux_[slot].modalLayoutDirty = true;
    const uint8_t sIdx = arena_.surfaceIdxOf(slot);
    if (sIdx < kMaxSurfaces) {
      surfaceDirty_[sIdx].layoutDirty = true;
      surfaceDirty_[sIdx].fullLayoutDirty = true;
    }
  }
  props_[slot].setPropsTouched(true);
  return CoreStatus::Ok;
}

CoreStatus DirectEngineCore::reclaimSlots(const uint16_t *slots, uint32_t count) {
  if (count > kMaxSlots) return CoreStatus::CapacityExceeded;
  for (uint32_t i = 0; i < count; ++i) {
    const CoreStatus st = arena_.reclaimSlot(slots[i]);
    if (st != CoreStatus::Ok) return st;
  }
  return CoreStatus::Ok;
}

uint32_t DirectEngineCore::reclaimSlotsFiltering(
    const uint16_t *slots,
    uint32_t count,
    std::vector<uint16_t> &reclaimedOut) noexcept {
  if (!slots || count == 0u || count > kMaxSlots) return 0u;
  const size_t baseLen = reclaimedOut.size();
  reclaimedOut.reserve(baseLen + count);
  uint32_t added = 0u;
  for (uint32_t i = 0u; i < count; ++i) {
    const uint16_t s = slots[i];
    if (arena_.reclaimSlot(s) == CoreStatus::Ok) {
      reclaimedOut.push_back(s);
      ++added;
    }
  }
  return added;
}


}  // namespace expo::sveltecore

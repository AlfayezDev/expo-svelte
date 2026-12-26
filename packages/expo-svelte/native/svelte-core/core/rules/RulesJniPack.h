#pragma once

// Platform-neutral packed flat-array ABI helpers (`core/rules/RulesJniPack.h`) shared by
// Android `SvelteRulesJni.cpp` and Linux ASan+UBSan+LSan VOPR (`rules_core_vopr.cpp`).
//
// Keeps JNI/Android/JSI headers out so packed offsets and strides can be pinned here and
// regression-tested by Mutant M25 against drift between Kotlin JNI adapters and C++20 rule cores.

#include "rules/GestureArenaCore.h"
#include "rules/ListAnchorCore.h"
#include "rules/MotionGraphCore.h"
#include "rules/SwipeRowCore.h"

#include <algorithm>
#include <cstdint>

namespace expo::sveltecore::jni_pack {

// MotionGraphCore packed strides
constexpr int32_t kMotionWriteStrideInts = 3;      // [targetTag, propCode, colorArgb]
constexpr int32_t kMotionFinishStrideInts = 3;     // [id, seq, finishedFlag]
constexpr int32_t kMotionScrollLinkStrideInts = 4; // [scrollTag, valueId, axis, clampFlag]
constexpr int32_t kMotionBatchMetaInts = 5;        // [needsEval, remScrollCount, unboundCount, addedScrollCount, kbChanged]

// ListAnchorCore packed strides
constexpr int32_t kListMountedStrideInts = 3;      // [slotIndex, role, itemIndex]
constexpr int32_t kListSummaryInts = 7;            // [placedCount, firstVis, lastVis, reqStart, reqEnd, isAtEnd, edgeClamp]
constexpr int32_t kListSummaryFloats = 3;          // [scrollOffset, contentExtent, consumedDelta]

// SwipeRowCore packed strides
constexpr int32_t kSwipeReleaseInts = 2;           // [nextLatchedSide, actionSide]
constexpr int32_t kSwipeSpringFloats = 2;          // [pos, vel]
constexpr int32_t kSwipeBadgeFloats = 4;           // [opacity, scale, nudge, rotationDeg]

// GestureArenaCore packed strides
constexpr int32_t kGestureMetaInts = 16;           // [gestureId, tag, type, flags, maxPointers, driveTxId, driveTxMode, driveTyId, driveTyMode, armMotionId, numberOfTaps, durationMs, pinchScaleId, pinchFocalXId, pinchFocalYId, rotationValueId]
constexpr int32_t kGestureMetaFloats = 5;          // [maxDistDp, armThreshold, disarmThreshold, pinchMinScale, pinchMaxScale]
constexpr int32_t kGesturePanDriveInts = 4;        // [driveTxId, driveTyId, nextArmed, armMotionId]
constexpr int32_t kGesturePanDriveFloats = 2;      // [txVal, tyVal]
constexpr int32_t kGesturePanBitTx = 1 << 0;
constexpr int32_t kGesturePanBitTy = 1 << 1;
constexpr int32_t kGesturePanBitArmChanged = 1 << 2;

// Packs a `list::LayoutResult` into flat JNI out-buffers (`dstMutant == 25` simulates field-offset drift).
inline int32_t packListLayoutResult(
    const list::LayoutResult &res,
    int32_t outSummaryInts[kListSummaryInts],
    float outSummaryFloats[kListSummaryFloats],
    int32_t *outPlacedSlots,
    float *outPlacedStarts,
    int32_t placedCap,
    int32_t dstMutant = 0) noexcept {
  const int32_t copyN = std::min<int32_t>(res.placedCount, std::max<int32_t>(0, placedCap));
  for (int32_t i = 0; i < copyN; ++i) {
    outPlacedSlots[i] = res.placed[i].slotIndex;
    outPlacedStarts[i] = res.placed[i].start;
  }
  outSummaryInts[0] = copyN;
  outSummaryInts[1] = res.firstVisibleIndex;
  outSummaryInts[2] = res.lastVisibleIndex;
  // Mutant M25 swaps `reqStart` and `reqEnd` in the packed summary buffer.
  if (dstMutant == 25) {
    outSummaryInts[3] = res.reqEnd;
    outSummaryInts[4] = res.reqStart;
  } else {
    outSummaryInts[3] = res.reqStart;
    outSummaryInts[4] = res.reqEnd;
  }
  outSummaryInts[5] = res.isAtEnd ? 1 : 0;
  outSummaryInts[6] = res.edgeClamp;
  outSummaryFloats[0] = res.scrollOffset;
  outSummaryFloats[1] = res.contentExtent;
  outSummaryFloats[2] = res.consumedDelta;
  return copyN;
}

inline void packGestureSpecMeta(
    const gesture::GestureSpec &s,
    int32_t outInts[kGestureMetaInts],
    float outFloats[kGestureMetaFloats]) noexcept {
  outInts[0] = s.gestureId;
  outInts[1] = s.tag;
  outInts[2] = s.type;
  outInts[3] = s.flags;
  outInts[4] = s.maxPointers;
  outInts[5] = s.driveTxId;
  outInts[6] = s.driveTxMode;
  outInts[7] = s.driveTyId;
  outInts[8] = s.driveTyMode;
  outInts[9] = s.armMotionId;
  outInts[10] = s.numberOfTaps;
  outInts[11] = s.durationMs;
  outInts[12] = s.pinchScaleId;
  outInts[13] = s.pinchFocalXId;
  outInts[14] = s.pinchFocalYId;
  outInts[15] = s.rotationValueId;
  outFloats[0] = s.maxDistDp;
  outFloats[1] = s.armThreshold;
  outFloats[2] = s.disarmThreshold;
  outFloats[3] = s.pinchMinScale;
  outFloats[4] = s.pinchMaxScale;
}

inline int32_t evalGesturePanDrivePacked(
    const gesture::GestureSpec &s,
    float startTxVal,
    float startTyVal,
    float dxDp,
    float dyDp,
    float startDxDp,
    float startDyDp,
    int32_t prevArmed,
    int32_t outInts[kGesturePanDriveInts],
    float outFloats[kGesturePanDriveFloats]) noexcept {
  int32_t bits = 0;
  float armInput = 0.f;
  outInts[0] = s.driveTxId;
  outInts[1] = s.driveTyId;
  outInts[2] = prevArmed;
  outInts[3] = s.armMotionId;
  outFloats[0] = 0.f;
  outFloats[1] = 0.f;

  if (s.driveTxId > 0) {
    const float effDx = (s.driveTxMode == gesture::kDriveAddStart) ? (dxDp - startDxDp) : dxDp;
    const float v = gesture::mapPanDrive(
        startTxVal, effDx, s.driveTxMode, s.txScale, s.txMin, s.txMax, s.rubberLinearEndDp, s.rubberFactor);
    outFloats[0] = v;
    bits |= kGesturePanBitTx;
    const float mag = std::fabs(v);
    if (mag > armInput) armInput = mag;
  }
  if (s.driveTyId > 0) {
    const float effDy = (s.driveTyMode == gesture::kDriveAddStart) ? (dyDp - startDyDp) : dyDp;
    const float v = gesture::mapPanDrive(
        startTyVal, effDy, s.driveTyMode, s.tyScale, s.tyMin, s.tyMax, s.rubberLinearEndDp, s.rubberFactor);
    outFloats[1] = v;
    bits |= kGesturePanBitTy;
    const float mag = std::fabs(v);
    if (mag > armInput) armInput = mag;
  }
  if (s.armThreshold > 0.f) {
    const int32_t nextArmed = gesture::updateArmHysteresis(armInput, prevArmed, s.armThreshold, s.disarmThreshold);
    outInts[2] = nextArmed;
    if (nextArmed != prevArmed) bits |= kGesturePanBitArmChanged;
  }
  return bits;
}

inline float packSwipeRelease(
    const swipe::ReleaseOutcome &r,
    int32_t outInts[kSwipeReleaseInts]) noexcept {
  outInts[0] = r.nextLatchedSide;
  outInts[1] = r.actionSide;
  return r.target;
}

inline bool packSwipeSpring(
    const swipe::SpringStep &s,
    float outFloats[kSwipeSpringFloats]) noexcept {
  outFloats[0] = s.pos;
  outFloats[1] = s.vel;
  return s.settled;
}

inline void packSwipePullBadge(
    const swipe::PullBadgeVisual &v,
    float outFloats[kSwipeBadgeFloats]) noexcept {
  outFloats[0] = v.opacity;
  outFloats[1] = v.scale;
  outFloats[2] = v.nudge;
  outFloats[3] = v.rotationDeg;
}

} // namespace expo::sveltecore::jni_pack

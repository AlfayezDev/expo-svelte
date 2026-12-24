#include "SvelteRulesJni.h"
#include "DirectEngineJsi.h"

#include <fbjni/fbjni.h>

#include <algorithm>
#include <cstdint>
#include <vector>

#include "rules/RulesJniPack.h"

using namespace facebook;
using namespace facebook::jni;
using namespace expo::sveltecore;

static_assert(sizeof(jint) == sizeof(int32_t), "jint must match int32_t");
static_assert(sizeof(jfloat) == sizeof(float), "jfloat must match float");
static_assert(sizeof(jlong) == sizeof(int64_t), "jlong must match int64_t");

namespace expo::svelteengine {

namespace {

constexpr size_t kStackBatchCap = 512;

// ============================================================================
// 1. MotionGraphCore JNI (`expo.modules.svelteengine.MotionGraphCoreJni`)
// ============================================================================

struct MotionJniHandle {
  motion::GraphState graph;
  std::vector<jint> writeInts;
  std::vector<jfloat> writeFloats;
  std::vector<jint> finishInts;
  std::vector<jfloat> finishFloats;
};

inline MotionJniHandle *fromMotionHandle(jlong handle) noexcept {
  return reinterpret_cast<MotionJniHandle *>(static_cast<uintptr_t>(handle));
}

inline void appendTagWrites(MotionJniHandle &h, int32_t tag, int32_t capWrites) {
  auto pushWrite = [&](int32_t propCode, float fVal, int32_t colorArgb) {
    if (static_cast<int32_t>(h.writeFloats.size()) >= capWrites) return;
    h.writeInts.push_back(tag);
    h.writeInts.push_back(propCode);
    h.writeInts.push_back(colorArgb);
    h.writeFloats.push_back(fVal);
  };

  for (int32_t bi = 0; bi < h.graph.bindingCount; ++bi) {
    const auto &b = h.graph.bindings[bi];
    if (!b.active || b.targetTag != tag) continue;
    if (motion::isColorProp(b.propCode)) {
      pushWrite(b.propCode, 0.f, h.graph.evaluateBindingColor(b));
    } else {
      pushWrite(b.propCode, h.graph.evaluateBindingFloat(b), 0);
    }
  }

  motion::TrackSample ts{};
  h.graph.evaluateTagTracks(tag, ts);
  if ((ts.writtenMask & motion::kTrackOpacity) != 0) pushWrite(motion::kPropOpacity, ts.opacity, 0);
  if ((ts.writtenMask & motion::kTrackTransform) != 0) {
    pushWrite(motion::kPropTx, ts.txDp, 0);
    pushWrite(motion::kPropTy, ts.tyDp, 0);
    pushWrite(motion::kPropSx, ts.sx, 0);
    pushWrite(motion::kPropSy, ts.sy, 0);
    pushWrite(motion::kPropRot, ts.rotDeg, 0);
  }
  if ((ts.writtenMask & motion::kTrackBg) != 0) pushWrite(motion::kPropBgColor, 0.f, ts.bg);
  if ((ts.writtenMask & motion::kTrackRadius) != 0) pushWrite(motion::kPropBorderRadius, ts.radiusDp, 0);
  if ((ts.writtenMask & motion::kTrackBorderColor) != 0) pushWrite(motion::kPropBorderColor, 0.f, ts.borderColor);
}

jlong motionCreate(jni::alias_ref<jclass>) {
  auto *h = new MotionJniHandle();
  h->writeInts.reserve(256 * jni_pack::kMotionWriteStrideInts);
  h->writeFloats.reserve(256);
  h->finishInts.reserve(64 * jni_pack::kMotionFinishStrideInts);
  h->finishFloats.reserve(64);
  return static_cast<jlong>(reinterpret_cast<uintptr_t>(h));
}

void motionDestroy(jni::alias_ref<jclass>, jlong handle) {
  delete fromMotionHandle(handle);
}

jint motionApplyBatch(
    jni::alias_ref<jclass>,
    jlong handle,
    jni::alias_ref<jintArray> intsArr,
    jni::alias_ref<jfloatArray> floatsArr,
    jfloat kbHeightDp,
    jfloat kbProgress,
    jni::alias_ref<jintArray> outMeta,
    jni::alias_ref<jintArray> outScrollInts,
    jni::alias_ref<jfloatArray> outScrollFloats,
    jni::alias_ref<jintArray> outRemovedScrollVals,
    jni::alias_ref<jintArray> outUnboundTags) {
  auto *h = fromMotionHandle(handle);
  if (!h || !intsArr) return 0;
  const size_t iLen = intsArr->size();
  const size_t fLen = floatsArr ? floatsArr->size() : 0;
  if (iLen == 0) return h->graph.totalActiveWorkCount();

  jint stackInts[kStackBatchCap];
  jfloat stackFloats[kStackBatchCap];
  std::vector<jint> heapInts;
  std::vector<jfloat> heapFloats;
  const jint *iPtr = nullptr;
  if (iLen <= kStackBatchCap) {
    intsArr->getRegion(0, iLen, stackInts);
    iPtr = stackInts;
  } else {
    heapInts.resize(iLen);
    intsArr->getRegion(0, iLen, heapInts.data());
    iPtr = heapInts.data();
  }
  const jfloat *fPtr = nullptr;
  if (fLen > 0) {
    if (fLen <= kStackBatchCap) {
      floatsArr->getRegion(0, fLen, stackFloats);
      fPtr = stackFloats;
    } else {
      heapFloats.resize(fLen);
      floatsArr->getRegion(0, fLen, heapFloats.data());
      fPtr = heapFloats.data();
    }
  }

  const motion::BatchEffects fx = h->graph.applyBatch(
      reinterpret_cast<const int32_t *>(iPtr),
      static_cast<uint32_t>(iLen),
      reinterpret_cast<const float *>(fPtr),
      static_cast<uint32_t>(fLen),
      kbHeightDp,
      kbProgress);

  const int32_t remCount = outRemovedScrollVals
      ? std::min<int32_t>(fx.removedScrollValueCount, static_cast<int32_t>(outRemovedScrollVals->size()))
      : 0;
  if (remCount > 0) outRemovedScrollVals->setRegion(0, static_cast<size_t>(remCount), fx.removedScrollValues);

  const int32_t unbCount = outUnboundTags
      ? std::min<int32_t>(fx.unboundTagCount, static_cast<int32_t>(outUnboundTags->size()))
      : 0;
  if (unbCount > 0) outUnboundTags->setRegion(0, static_cast<size_t>(unbCount), fx.unboundTags);

  int32_t linkCap = 0;
  if (outScrollInts && outScrollFloats) {
    linkCap = std::min<int32_t>(
        static_cast<int32_t>(outScrollInts->size() / jni_pack::kMotionScrollLinkStrideInts),
        static_cast<int32_t>(outScrollFloats->size()));
  }
  const int32_t linkCount = std::min<int32_t>(fx.addedScrollCount, std::min<int32_t>(linkCap, motion::kMaxScrollLinks));
  if (linkCount > 0) {
    jint linkInts[motion::kMaxScrollLinks * jni_pack::kMotionScrollLinkStrideInts];
    jfloat linkFloats[motion::kMaxScrollLinks];
    for (int32_t i = 0; i < linkCount; ++i) {
      const auto &lnk = fx.addedScrollLinks[i];
      linkInts[i * jni_pack::kMotionScrollLinkStrideInts + 0] = lnk.scrollTag;
      linkInts[i * jni_pack::kMotionScrollLinkStrideInts + 1] = lnk.valueId;
      linkInts[i * jni_pack::kMotionScrollLinkStrideInts + 2] = lnk.axis;
      linkInts[i * jni_pack::kMotionScrollLinkStrideInts + 3] = lnk.clamp ? 1 : 0;
      linkFloats[i] = lnk.maxDp;
    }
    outScrollInts->setRegion(0, static_cast<size_t>(linkCount * jni_pack::kMotionScrollLinkStrideInts), linkInts);
    outScrollFloats->setRegion(0, static_cast<size_t>(linkCount), linkFloats);
  }

  if (outMeta && outMeta->size() >= static_cast<size_t>(jni_pack::kMotionBatchMetaInts)) {
    const jint meta[jni_pack::kMotionBatchMetaInts] = {
        fx.needsEval ? 1 : 0, remCount, unbCount, linkCount, fx.keyboardLinksChanged ? 1 : 0,
    };
    outMeta->setRegion(0, jni_pack::kMotionBatchMetaInts, meta);
  }
  publishDirectMotionTelemetry(h->graph.telemetry());
  return h->graph.runnableWorkCount();
}

jint motionStep(jni::alias_ref<jclass>, jlong handle, jfloat dtSec) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  (void)h->graph.step(dtSec);
  publishDirectMotionTelemetry(h->graph.telemetry());
  return h->graph.runnableWorkCount();
}

void motionEvaluateGraph(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  if (h) h->graph.evaluateGraph();
}

jboolean motionSetValue(jni::alias_ref<jclass>, jlong handle, jint id, jfloat value) {
  auto *h = fromMotionHandle(handle);
  return (h && h->graph.setValueIfLive(id, value)) ? JNI_TRUE : JNI_FALSE;
}

jfloat motionReadValue(jni::alias_ref<jclass>, jlong handle, jint id) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0.f;
  return h->graph.readValue(id);
}

jboolean motionOnKeyboardFrame(jni::alias_ref<jclass>, jlong handle, jfloat heightDp, jfloat progress) {
  auto *h = fromMotionHandle(handle);
  if (!h || h->graph.keyboardLinkCount <= 0) return JNI_FALSE;
  bool dirty = false;
  for (int32_t i = 0; i < h->graph.keyboardLinkCount; ++i) {
    const auto &lnk = h->graph.keyboardLinks[i];
    if (lnk.heightId > 0 && h->graph.setValueIfLive(lnk.heightId, heightDp)) dirty = true;
    if (lnk.progressId > 0 && h->graph.setValueIfLive(lnk.progressId, progress)) dirty = true;
  }
  if (dirty) h->graph.evaluateGraph();
  return dirty ? JNI_TRUE : JNI_FALSE;
}

jboolean motionOnLayoutChanged(
    jni::alias_ref<jclass>, jlong handle, jint tag,
    jfloat oldL, jfloat oldT, jfloat oldW, jfloat oldH,
    jfloat newL, jfloat newT, jfloat newW, jfloat newH,
    jfloat curTxPx, jfloat curTyPx, jfloat curSx, jfloat curSy, jfloat density) {
  auto *h = fromMotionHandle(handle);
  if (!h) return JNI_FALSE;
  return h->graph.onLayoutChanged(
             tag, oldL, oldT, oldW, oldH, newL, newT, newW, newH, curTxPx, curTyPx, curSx, curSy, density)
      ? JNI_TRUE : JNI_FALSE;
}

void motionViewDeleted(jni::alias_ref<jclass>, jlong handle, jint tag) {
  auto *h = fromMotionHandle(handle);
  if (h) (void)h->graph.releaseOwnedByTag(tag);
}

void motionClear(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  if (h) {
    h->graph.clear();
    publishDirectMotionTelemetry(h->graph.telemetry());
  }
}

jboolean motionHasActiveWork(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  return (h && h->graph.hasRunnableWork()) ? JNI_TRUE : JNI_FALSE;
}

jboolean motionSetTagVisibility(jni::alias_ref<jclass>, jlong handle, jint tag, jint visibility) {
  auto *h = fromMotionHandle(handle);
  if (!h) return JNI_FALSE;
  const uint8_t vis = static_cast<uint8_t>(visibility < 0 ? 0 : (visibility > 3 ? 3 : visibility));
  const bool runnable = h->graph.setTagVisibility(tag, vis);
  publishDirectMotionTelemetry(h->graph.telemetry());
  return runnable ? JNI_TRUE : JNI_FALSE;
}

jboolean motionHasFlipArms(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  return (h && h->graph.flipArmCount > 0) ? JNI_TRUE : JNI_FALSE;
}

jboolean motionHasTargetBindings(jni::alias_ref<jclass>, jlong handle, jint tag) {
  auto *h = fromMotionHandle(handle);
  if (!h || tag <= 0) return JNI_FALSE;
  for (int32_t i = 0; i < h->graph.bindingCount; ++i) {
    if (h->graph.bindings[i].active && h->graph.bindings[i].targetTag == tag) return JNI_TRUE;
  }
  for (int32_t i = 0; i < h->graph.trackCount; ++i) {
    if (h->graph.tracks[i].active && h->graph.tracks[i].targetTag == tag) return JNI_TRUE;
  }
  if (h->graph.hasTextBindingsForTag(tag)) return JNI_TRUE;
  return JNI_FALSE;
}

jint motionDrainDirtyTextWrites(
    jni::alias_ref<jclass>,
    jlong handle,
    jni::alias_ref<jintArray> outTags,
    jni::alias_ref<jintArray> outLens,
    jni::alias_ref<jbyteArray> outBytes) {
  auto *h = fromMotionHandle(handle);
  if (!h || !outTags || !outLens || !outBytes) return 0;
  const int32_t cap = std::min<int32_t>(
      std::min<int32_t>(static_cast<int32_t>(outTags->size()), static_cast<int32_t>(outLens->size())),
      std::min<int32_t>(motion::kMaxTextBindings, static_cast<int32_t>(outBytes->size() / motion::kMaxFormattedTextBytes)));
  if (cap <= 0) return 0;
  motion::DirtyTextWrite stackWrites[64]{};
  const int32_t effCap = std::min<int32_t>(cap, 64);
  const int32_t n = h->graph.collectDirtyTextWrites(stackWrites, effCap);
  if (n <= 0) return 0;
  jint tags[64]{};
  jint lens[64]{};
  int32_t totalBytes = 0;
  for (int32_t i = 0; i < n; ++i) {
    tags[i] = stackWrites[i].targetTag;
    lens[i] = static_cast<jint>(stackWrites[i].len);
    totalBytes += stackWrites[i].len;
  }
  outTags->setRegion(0, static_cast<size_t>(n), tags);
  outLens->setRegion(0, static_cast<size_t>(n), lens);
  if (totalBytes > 0) {
    jbyte buf[64 * motion::kMaxFormattedTextBytes]{};
    int32_t off = 0;
    for (int32_t i = 0; i < n; ++i) {
      if (stackWrites[i].len > 0u) {
        std::memcpy(buf + off, stackWrites[i].utf8, stackWrites[i].len);
        off += stackWrites[i].len;
      }
    }
    outBytes->setRegion(0, static_cast<size_t>(off), buf);
  }
  return n;
}

jint motionCollectTagTextWrites(
    jni::alias_ref<jclass>,
    jlong handle,
    jint tag,
    jni::alias_ref<jintArray> outLens,
    jni::alias_ref<jbyteArray> outBytes) {
  auto *h = fromMotionHandle(handle);
  if (!h || tag <= 0 || !outLens || !outBytes) return 0;
  motion::DirtyTextWrite w{};
  const int32_t n = h->graph.collectTagTextWrites(tag, &w, 1);
  if (n <= 0) return 0;
  const jint len = static_cast<jint>(w.len);
  outLens->setRegion(0, 1, &len);
  if (w.len > 0u && static_cast<size_t>(w.len) <= outBytes->size()) {
    outBytes->setRegion(0, static_cast<size_t>(w.len), reinterpret_cast<const jbyte *>(w.utf8));
  }
  return 1;
}

jint motionDrainRestoredTags(jni::alias_ref<jclass>, jlong handle, jni::alias_ref<jintArray> outTags) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  const int32_t n = h->graph.collectRestoredTags();
  if (n <= 0 || !outTags) return 0;
  const int32_t copyN = std::min<int32_t>(n, static_cast<int32_t>(outTags->size()));
  if (copyN > 0) outTags->setRegion(0, static_cast<size_t>(copyN), h->graph.restoredTags);
  return copyN;
}

jint motionDrainDirtyWrites(
    jni::alias_ref<jclass>, jlong handle,
    jni::alias_ref<jintArray> outInts, jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h || !outInts || !outFloats) return 0;
  const int32_t capWrites = std::min<int32_t>(
      static_cast<int32_t>(outInts->size() / jni_pack::kMotionWriteStrideInts),
      static_cast<int32_t>(outFloats->size()));
  if (capWrites <= 0) return 0;
  const int32_t nTags = h->graph.collectDirtyTags();
  if (nTags <= 0) return 0;
  h->writeInts.clear();
  h->writeFloats.clear();
  for (int32_t ti = 0; ti < nTags; ++ti) appendTagWrites(*h, h->graph.dirtyTags[ti], capWrites);
  const int32_t count = static_cast<int32_t>(h->writeFloats.size());
  if (count > 0) {
    outInts->setRegion(0, static_cast<size_t>(count * jni_pack::kMotionWriteStrideInts), h->writeInts.data());
    outFloats->setRegion(0, static_cast<size_t>(count), h->writeFloats.data());
  }
  return count;
}

jint motionCollectTagWrites(
    jni::alias_ref<jclass>, jlong handle, jint tag,
    jni::alias_ref<jintArray> outInts, jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h || tag <= 0 || !outInts || !outFloats) return 0;
  const int32_t capWrites = std::min<int32_t>(
      static_cast<int32_t>(outInts->size() / jni_pack::kMotionWriteStrideInts),
      static_cast<int32_t>(outFloats->size()));
  if (capWrites <= 0) return 0;
  h->writeInts.clear();
  h->writeFloats.clear();
  appendTagWrites(*h, tag, capWrites);
  const int32_t count = static_cast<int32_t>(h->writeFloats.size());
  if (count > 0) {
    outInts->setRegion(0, static_cast<size_t>(count * jni_pack::kMotionWriteStrideInts), h->writeInts.data());
    outFloats->setRegion(0, static_cast<size_t>(count), h->writeFloats.data());
  }
  return count;
}

jint motionDrainFinishes(
    jni::alias_ref<jclass>, jlong handle,
    jni::alias_ref<jintArray> outInts, jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  const int32_t n = h->graph.finishCount;
  if (n <= 0) return 0;
  int32_t copyN = 0;
  if (outInts && outFloats) {
    const int32_t cap = std::min<int32_t>(
        static_cast<int32_t>(outInts->size() / jni_pack::kMotionFinishStrideInts),
        static_cast<int32_t>(outFloats->size()));
    copyN = std::min<int32_t>(n, cap);
    if (copyN > 0) {
      h->finishInts.clear();
      h->finishFloats.clear();
      for (int32_t i = 0; i < copyN; ++i) {
        const auto &f = h->graph.finishes[i];
        h->finishInts.push_back(f.id);
        h->finishInts.push_back(f.seq);
        h->finishInts.push_back(f.finished ? 1 : 0);
        h->finishFloats.push_back(f.value);
      }
      outInts->setRegion(0, static_cast<size_t>(copyN * jni_pack::kMotionFinishStrideInts), h->finishInts.data());
      outFloats->setRegion(0, static_cast<size_t>(copyN), h->finishFloats.data());
    }
  }
  if (copyN >= n) {
    h->graph.clearFinishes();
  } else if (copyN > 0) {
    const int32_t rem = n - copyN;
    for (int32_t i = 0; i < rem; ++i) h->graph.finishes[i] = h->graph.finishes[copyN + i];
    h->graph.finishCount = rem;
  }
  return copyN;
}

// ============================================================================
// 2. ListAnchorCore JNI (`expo.modules.svelteengine.ListAnchorCoreJni`)
// ============================================================================

struct ListAnchorJniHandle {
  list::AnchorState state;
  std::vector<list::MountedItem> mounted;
  std::vector<jint> inInts;
  std::vector<jlong> inHashes;
  std::vector<jfloat> inSizes;
  std::vector<jint> outSlots;
  std::vector<jfloat> outStarts;
};

inline ListAnchorJniHandle *fromListHandle(jlong handle) noexcept {
  return reinterpret_cast<ListAnchorJniHandle *>(static_cast<uintptr_t>(handle));
}

jlong listCreate(jni::alias_ref<jclass>) {
  auto *h = new ListAnchorJniHandle();
  h->mounted.reserve(64);
  h->outSlots.reserve(64);
  h->outStarts.reserve(64);
  return static_cast<jlong>(reinterpret_cast<uintptr_t>(h));
}

void listDestroy(jni::alias_ref<jclass>, jlong handle) {
  delete fromListHandle(handle);
}

void listConfigure(
    jni::alias_ref<jclass>,
    jlong handle,
    jint totalCount,
    jfloat estimatedItemPx,
    jfloat padStartPx,
    jfloat padEndPx,
    jint overscan,
    jboolean alignToEnd,
    jboolean resetEmpty,
    jboolean setPinnedToEnd,
    jboolean pinnedToEnd,
    jboolean setPendingJump,
    jint pendingJumpIndex,
    jfloat pendingJumpAlign) {
  auto *h = fromListHandle(handle);
  if (!h) return;
  h->state.totalCount = totalCount;
  h->state.estimatedItem = std::max(1.f, estimatedItemPx);
  h->state.updatePadStart(padStartPx);
  h->state.padEnd = padEndPx;
  h->state.overscan = overscan;
  h->state.alignToEnd = (alignToEnd == JNI_TRUE);
  if (setPinnedToEnd == JNI_TRUE) h->state.pinnedToEnd = (pinnedToEnd == JNI_TRUE);
  if (setPendingJump == JNI_TRUE) {
    h->state.pendingJumpIndex = pendingJumpIndex;
    h->state.pendingJumpAlign = pendingJumpAlign;
  }
  if (resetEmpty == JNI_TRUE) h->state.resetForEmpty();
}

void listSetKeyboardInset(jni::alias_ref<jclass>, jlong handle, jfloat px) {
  auto *h = fromListHandle(handle);
  if (h) h->state.keyboardInset = std::max(0.f, px);
}

void listSetPendingJump(jni::alias_ref<jclass>, jlong handle, jint index, jfloat align, jboolean pinnedToEnd) {
  auto *h = fromListHandle(handle);
  if (!h) return;
  h->state.pendingJumpIndex = index;
  h->state.pendingJumpAlign = align;
  h->state.pinnedToEnd = (pinnedToEnd == JNI_TRUE);
}

jint listGetAnchorIndex(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromListHandle(handle);
  return h ? h->state.anchorIndex : 0;
}

jint listLayout(
    jni::alias_ref<jclass>,
    jlong handle,
    jfloat viewportPx,
    jfloat scrollDeltaPx,
    jfloat velocityPxPerSec,
    jfloat density,
    jint mountedCount,
    jni::alias_ref<jintArray> mountedInts,
    jni::alias_ref<jlongArray> mountedKeyHashes,
    jni::alias_ref<jfloatArray> mountedSizes,
    jni::alias_ref<jintArray> outSummaryInts,
    jni::alias_ref<jfloatArray> outSummaryFloats,
    jni::alias_ref<jintArray> outPlacedSlots,
    jni::alias_ref<jfloatArray> outPlacedStarts) {
  auto *h = fromListHandle(handle);
  if (!h || !outSummaryInts || !outSummaryFloats || !outPlacedSlots || !outPlacedStarts) return 0;

  const int32_t safeCount = std::max<int32_t>(0, std::min<int32_t>(mountedCount, static_cast<int32_t>(list::kMaxMountedRows)));
  h->mounted.resize(static_cast<size_t>(safeCount));
  if (safeCount > 0 && mountedInts && mountedKeyHashes && mountedSizes) {
    const size_t n = static_cast<size_t>(safeCount);
    h->inInts.resize(n * jni_pack::kListMountedStrideInts);
    h->inHashes.resize(n);
    h->inSizes.resize(n);
    mountedInts->getRegion(0, n * jni_pack::kListMountedStrideInts, h->inInts.data());
    mountedKeyHashes->getRegion(0, n, h->inHashes.data());
    mountedSizes->getRegion(0, n, h->inSizes.data());
    for (size_t i = 0; i < n; ++i) {
      h->mounted[i] = list::MountedItem{
          h->inInts[i * jni_pack::kListMountedStrideInts + 0],
          h->inInts[i * jni_pack::kListMountedStrideInts + 1],
          h->inInts[i * jni_pack::kListMountedStrideInts + 2],
          static_cast<uint64_t>(h->inHashes[i]),
          h->inSizes[i],
      };
    }
  }

  const list::LayoutResult res = h->state.layout(
      viewportPx,
      h->mounted.empty() ? nullptr : h->mounted.data(),
      safeCount,
      scrollDeltaPx,
      velocityPxPerSec,
      std::max(1.f, density));

  const int32_t placedCap = std::min<int32_t>(
      static_cast<int32_t>(outPlacedSlots->size()),
      static_cast<int32_t>(outPlacedStarts->size()));
  const int32_t copyN = std::min<int32_t>(res.placedCount, std::max<int32_t>(0, placedCap));
  h->outSlots.resize(static_cast<size_t>(std::max<int32_t>(1, copyN)));
  h->outStarts.resize(static_cast<size_t>(std::max<int32_t>(1, copyN)));

  jint sumInts[jni_pack::kListSummaryInts]{};
  jfloat sumFloats[jni_pack::kListSummaryFloats]{};
  const int32_t packed = jni_pack::packListLayoutResult(
      res, sumInts, sumFloats, h->outSlots.data(), h->outStarts.data(), copyN);

  if (outSummaryInts->size() >= static_cast<size_t>(jni_pack::kListSummaryInts)) {
    outSummaryInts->setRegion(0, jni_pack::kListSummaryInts, sumInts);
  }
  if (outSummaryFloats->size() >= static_cast<size_t>(jni_pack::kListSummaryFloats)) {
    outSummaryFloats->setRegion(0, jni_pack::kListSummaryFloats, sumFloats);
  }
  if (packed > 0) {
    outPlacedSlots->setRegion(0, static_cast<size_t>(packed), h->outSlots.data());
    outPlacedStarts->setRegion(0, static_cast<size_t>(packed), h->outStarts.data());
  }
  return packed;
}

// ============================================================================
// 3. SwipeRowCore JNI (`expo.modules.svelteengine.SwipeRowCoreJni`)
// ============================================================================

jint swipeShouldIntercept(
    jni::alias_ref<jclass>,
    jfloat dx, jfloat dy, jfloat touchSlop, jfloat failVertical, jfloat failOpposite,
    jboolean enabled, jint mode, jfloat leftWidth, jfloat rightWidth, jint latchedSide, jint pullDir) {
  return swipe::shouldIntercept(
      dx, dy, touchSlop, failVertical, failOpposite, enabled == JNI_TRUE, mode, leftWidth, rightWidth, latchedSide, pullDir);
}

jfloat swipeDragOffset(
    jni::alias_ref<jclass>,
    jfloat start, jfloat dx, jint mode, jfloat leftWidth, jfloat rightWidth,
    jfloat maxDrag, jint pullDir, jfloat linearEnd, jfloat maxPull, jfloat density) {
  return swipe::dragOffset(start, dx, mode, leftWidth, rightWidth, maxDrag, pullDir, linearEnd, maxPull, density);
}

jint swipeUpdateArmState(
    jni::alias_ref<jclass>,
    jfloat offset, jint prevArmed, jint mode, jfloat leftWidth, jfloat rightWidth,
    jfloat arm, jfloat hysteresis, jint pullDir, jfloat pullArm, jfloat pullDisarm) {
  return swipe::updateArmState(offset, prevArmed, mode, leftWidth, rightWidth, arm, hysteresis, pullDir, pullArm, pullDisarm);
}

jfloat swipeResolveRelease(
    jni::alias_ref<jclass>,
    jfloat offset, jfloat velPxPerSec, jfloat density, jint mode, jfloat leftWidth, jfloat rightWidth,
    jint armedSide, jint pullDir, jboolean cancelled, jni::alias_ref<jintArray> outInts) {
  const auto r = swipe::resolveRelease(
      offset, velPxPerSec, density, mode, leftWidth, rightWidth, armedSide, pullDir, cancelled == JNI_TRUE);
  jint buf[jni_pack::kSwipeReleaseInts]{};
  const float target = jni_pack::packSwipeRelease(r, buf);
  if (outInts && outInts->size() >= static_cast<size_t>(jni_pack::kSwipeReleaseInts)) {
    outInts->setRegion(0, jni_pack::kSwipeReleaseInts, buf);
  }
  return target;
}

jboolean swipeStepSpring(
    jni::alias_ref<jclass>,
    jfloat pos, jfloat vel, jfloat target, jfloat dtSec, jfloat stiffness, jfloat damping,
    jni::alias_ref<jfloatArray> outFloats) {
  const auto s = swipe::stepSpring(pos, vel, target, dtSec, stiffness, damping);
  jfloat buf[jni_pack::kSwipeSpringFloats]{};
  const bool settled = jni_pack::packSwipeSpring(s, buf);
  if (outFloats && outFloats->size() >= static_cast<size_t>(jni_pack::kSwipeSpringFloats)) {
    outFloats->setRegion(0, jni_pack::kSwipeSpringFloats, buf);
  }
  return settled ? JNI_TRUE : JNI_FALSE;
}

void swipePullBadgeVisual(
    jni::alias_ref<jclass>,
    jfloat offset, jint pullDir, jfloat pullArm, jfloat maxPull, jfloat density,
    jboolean reduceMotion, jfloat armedPopScale, jni::alias_ref<jfloatArray> outFloats) {
  const auto v = swipe::pullBadgeVisual(offset, pullDir, pullArm, maxPull, density, reduceMotion == JNI_TRUE, armedPopScale);
  jfloat buf[jni_pack::kSwipeBadgeFloats]{};
  jni_pack::packSwipePullBadge(v, buf);
  if (outFloats && outFloats->size() >= static_cast<size_t>(jni_pack::kSwipeBadgeFloats)) {
    outFloats->setRegion(0, jni_pack::kSwipeBadgeFloats, buf);
  }
}

jfloat swipeTrayAlpha(jni::alias_ref<jclass>, jfloat absOffset, jfloat trayWidth) {
  return swipe::trayAlpha(absOffset, trayWidth);
}

jfloat swipeStepPopScale(jni::alias_ref<jclass>, jfloat current, jfloat dtSec) {
  return swipe::stepPopScale(current, dtSec);
}

// ============================================================================
// 4. GestureArenaCore JNI (`expo.modules.svelteengine.GestureArenaCoreJni`)
// ============================================================================

inline gesture::SpecStore *fromGestureHandle(jlong handle) noexcept {
  return reinterpret_cast<gesture::SpecStore *>(static_cast<uintptr_t>(handle));
}

jlong gestureCreate(jni::alias_ref<jclass>) {
  return static_cast<jlong>(reinterpret_cast<uintptr_t>(new gesture::SpecStore()));
}

void gestureDestroy(jni::alias_ref<jclass>, jlong handle) {
  delete fromGestureHandle(handle);
}

jint gestureApplyBatch(
    jni::alias_ref<jclass>, jlong handle,
    jni::alias_ref<jintArray> intsArr, jni::alias_ref<jfloatArray> floatsArr) {
  auto *store = fromGestureHandle(handle);
  if (!store || !intsArr) return 0;
  const size_t iLen = intsArr->size();
  const size_t fLen = floatsArr ? floatsArr->size() : 0;
  if (iLen == 0) return store->specCount;

  jint stackInts[kStackBatchCap];
  jfloat stackFloats[kStackBatchCap];
  std::vector<jint> heapInts;
  std::vector<jfloat> heapFloats;
  const jint *iPtr = nullptr;
  if (iLen <= kStackBatchCap) {
    intsArr->getRegion(0, iLen, stackInts);
    iPtr = stackInts;
  } else {
    heapInts.resize(iLen);
    intsArr->getRegion(0, iLen, heapInts.data());
    iPtr = heapInts.data();
  }
  const jfloat *fPtr = nullptr;
  if (fLen > 0) {
    if (fLen <= kStackBatchCap) {
      floatsArr->getRegion(0, fLen, stackFloats);
      fPtr = stackFloats;
    } else {
      heapFloats.resize(fLen);
      floatsArr->getRegion(0, fLen, heapFloats.data());
      fPtr = heapFloats.data();
    }
  }

  (void)store->applyBatch(
      reinterpret_cast<const int32_t *>(iPtr), static_cast<uint32_t>(iLen),
      reinterpret_cast<const float *>(fPtr), static_cast<uint32_t>(fLen));
  return store->specCount;
}

jint gestureDetachTag(jni::alias_ref<jclass>, jlong handle, jint tag) {
  auto *store = fromGestureHandle(handle);
  if (!store) return 0;
  (void)store->detachTag(tag);
  return store->specCount;
}

void gestureClear(jni::alias_ref<jclass>, jlong handle) {
  auto *store = fromGestureHandle(handle);
  if (store) store->clear();
}

jint gestureCollectCandidatesForTag(
    jni::alias_ref<jclass>,
    jlong handle,
    jint tag,
    jint pointerCount,
    jfloat localXDp,
    jfloat viewWidthDp,
    jboolean scrollAtTop,
    jni::alias_ref<jintArray> outSpecIds,
    jint outStart,
    jint outCap) {
  auto *store = fromGestureHandle(handle);
  if (!store || !outSpecIds || outStart < 0 || outCap <= outStart) return outStart;
  const int32_t limit = std::min<int32_t>(outCap, static_cast<int32_t>(outSpecIds->size()));
  jint found[16];
  int32_t foundN = 0;
  const int32_t maxAdd = std::min<int32_t>(limit - outStart, 16);
  for (int32_t i = 0; i < store->specCount && foundN < maxAdd; ++i) {
    const auto &s = store->specs[i];
    if (!s.active || !s.enabled() || s.tag != tag) continue;
    if (s.type == gesture::kTypePan &&
        !gesture::canBeginPan(s, pointerCount, localXDp, viewWidthDp, scrollAtTop == JNI_TRUE)) {
      continue;
    }
    found[foundN++] = s.gestureId;
  }
  if (foundN > 0) {
    outSpecIds->setRegion(static_cast<size_t>(outStart), static_cast<size_t>(foundN), found);
  }
  return outStart + foundN;
}

jboolean gestureNeedsScrollTopCheck(jni::alias_ref<jclass>, jlong handle, jint tag) {
  auto *store = fromGestureHandle(handle);
  if (!store) return JNI_FALSE;
  for (int32_t i = 0; i < store->specCount; ++i) {
    const auto &s = store->specs[i];
    if (s.active && s.enabled() && s.tag == tag && s.type == gesture::kTypePan && s.onlyWhenScrollTop()) {
      return JNI_TRUE;
    }
  }
  return JNI_FALSE;
}

jboolean gestureGetSpecMeta(
    jni::alias_ref<jclass>, jlong handle, jint gestureId,
    jni::alias_ref<jintArray> outInts, jni::alias_ref<jfloatArray> outFloats) {
  auto *store = fromGestureHandle(handle);
  if (!store || !outInts || !outFloats) return JNI_FALSE;
  const auto *s = store->findById(gestureId);
  if (!s) return JNI_FALSE;
  jint iBuf[jni_pack::kGestureMetaInts]{};
  jfloat fBuf[jni_pack::kGestureMetaFloats]{};
  jni_pack::packGestureSpecMeta(*s, iBuf, fBuf);
  if (outInts->size() >= static_cast<size_t>(jni_pack::kGestureMetaInts)) {
    outInts->setRegion(0, jni_pack::kGestureMetaInts, iBuf);
  }
  if (outFloats->size() >= static_cast<size_t>(jni_pack::kGestureMetaFloats)) {
    outFloats->setRegion(0, jni_pack::kGestureMetaFloats, fBuf);
  }
  return JNI_TRUE;
}

jint gestureEvaluatePanMove(jni::alias_ref<jclass>, jlong handle, jint gestureId, jfloat dxDp, jfloat dyDp) {
  auto *store = fromGestureHandle(handle);
  if (!store) return gesture::kPanFail;
  const auto *s = store->findById(gestureId);
  if (!s) return gesture::kPanFail;
  return gesture::evaluatePanMove(*s, dxDp, dyDp);
}

jint gestureApplyPanDrive(
    jni::alias_ref<jclass>, jlong handle, jint gestureId,
    jfloat startTxVal, jfloat startTyVal, jfloat dxDp, jfloat dyDp,
    jfloat startDxDp, jfloat startDyDp, jint prevArmed,
    jni::alias_ref<jintArray> outInts, jni::alias_ref<jfloatArray> outFloats) {
  auto *store = fromGestureHandle(handle);
  if (!store || !outInts || !outFloats) return 0;
  const auto *s = store->findById(gestureId);
  if (!s) return 0;
  jint iBuf[jni_pack::kGesturePanDriveInts]{};
  jfloat fBuf[jni_pack::kGesturePanDriveFloats]{};
  const int32_t bits = jni_pack::evalGesturePanDrivePacked(
      *s, startTxVal, startTyVal, dxDp, dyDp, startDxDp, startDyDp, prevArmed, iBuf, fBuf);
  if (outInts->size() >= static_cast<size_t>(jni_pack::kGesturePanDriveInts)) {
    outInts->setRegion(0, jni_pack::kGesturePanDriveInts, iBuf);
  }
  if (outFloats->size() >= static_cast<size_t>(jni_pack::kGesturePanDriveFloats)) {
    outFloats->setRegion(0, jni_pack::kGesturePanDriveFloats, fBuf);
  }
  return bits;
}

jboolean gestureIsValidTap(jni::alias_ref<jclass>, jfloat dxDp, jfloat dyDp, jlong elapsedMs, jfloat maxDistDp, jint maxDurMs) {
  return gesture::isValidTap(dxDp, dyDp, static_cast<int64_t>(elapsedMs), maxDistDp, maxDurMs) ? JNI_TRUE : JNI_FALSE;
}

jboolean gestureIsValidDoubleTap(jni::alias_ref<jclass>, jlong firstUpMs, jlong secondDownMs, jfloat dxDp, jfloat dyDp) {
  return gesture::isValidDoubleTap(static_cast<int64_t>(firstUpMs), static_cast<int64_t>(secondDownMs), dxDp, dyDp)
      ? JNI_TRUE : JNI_FALSE;
}

jfloat gestureClampPinchScale(jni::alias_ref<jclass>, jfloat startScale, jfloat spanRatio, jfloat minScale, jfloat maxScale) {
  return gesture::clampPinchScale(startScale, spanRatio, minScale, maxScale);
}

} // namespace

void registerRulesJniNatives() {
  jni::findClassStatic("expo/modules/svelteengine/MotionGraphCoreJni")
      ->registerNatives({
          makeNativeMethod("create", motionCreate),
          makeNativeMethod("destroy", motionDestroy),
          makeNativeMethod("applyBatch", motionApplyBatch),
          makeNativeMethod("step", motionStep),
          makeNativeMethod("evaluateGraph", motionEvaluateGraph),
          makeNativeMethod("setValue", motionSetValue),
          makeNativeMethod("readValue", motionReadValue),
          makeNativeMethod("onKeyboardFrame", motionOnKeyboardFrame),
          makeNativeMethod("onLayoutChanged", motionOnLayoutChanged),
          makeNativeMethod("viewDeleted", motionViewDeleted),
          makeNativeMethod("clear", motionClear),
          makeNativeMethod("hasActiveWork", motionHasActiveWork),
          makeNativeMethod("setTagVisibility", motionSetTagVisibility),
          makeNativeMethod("hasFlipArms", motionHasFlipArms),
          makeNativeMethod("hasTargetBindings", motionHasTargetBindings),
          makeNativeMethod("drainRestoredTags", motionDrainRestoredTags),
          makeNativeMethod("drainDirtyWrites", motionDrainDirtyWrites),
          makeNativeMethod("collectTagWrites", motionCollectTagWrites),
          makeNativeMethod("drainDirtyTextWrites", motionDrainDirtyTextWrites),
          makeNativeMethod("collectTagTextWrites", motionCollectTagTextWrites),
          makeNativeMethod("drainFinishes", motionDrainFinishes),
      });

  jni::findClassStatic("expo/modules/svelteengine/ListAnchorCoreJni")
      ->registerNatives({
          makeNativeMethod("create", listCreate),
          makeNativeMethod("destroy", listDestroy),
          makeNativeMethod("configure", listConfigure),
          makeNativeMethod("setKeyboardInset", listSetKeyboardInset),
          makeNativeMethod("setPendingJump", listSetPendingJump),
          makeNativeMethod("getAnchorIndex", listGetAnchorIndex),
          makeNativeMethod("layout", listLayout),
      });

  jni::findClassStatic("expo/modules/svelteengine/SwipeRowCoreJni")
      ->registerNatives({
          makeNativeMethod("shouldIntercept", swipeShouldIntercept),
          makeNativeMethod("dragOffset", swipeDragOffset),
          makeNativeMethod("updateArmState", swipeUpdateArmState),
          makeNativeMethod("resolveRelease", swipeResolveRelease),
          makeNativeMethod("stepSpring", swipeStepSpring),
          makeNativeMethod("pullBadgeVisual", swipePullBadgeVisual),
          makeNativeMethod("trayAlpha", swipeTrayAlpha),
          makeNativeMethod("stepPopScale", swipeStepPopScale),
      });

  jni::findClassStatic("expo/modules/svelteengine/GestureArenaCoreJni")
      ->registerNatives({
          makeNativeMethod("create", gestureCreate),
          makeNativeMethod("destroy", gestureDestroy),
          makeNativeMethod("applyBatch", gestureApplyBatch),
          makeNativeMethod("detachTag", gestureDetachTag),
          makeNativeMethod("clear", gestureClear),
          makeNativeMethod("collectCandidatesForTag", gestureCollectCandidatesForTag),
          makeNativeMethod("needsScrollTopCheck", gestureNeedsScrollTopCheck),
          makeNativeMethod("getSpecMeta", gestureGetSpecMeta),
          makeNativeMethod("evaluatePanMove", gestureEvaluatePanMove),
          makeNativeMethod("applyPanDrive", gestureApplyPanDrive),
          makeNativeMethod("isValidTap", gestureIsValidTap),
          makeNativeMethod("isValidDoubleTap", gestureIsValidDoubleTap),
          makeNativeMethod("clampPinchScale", gestureClampPinchScale),
      });
}

} // namespace expo::svelteengine

#include "SvelteRulesJni.h"

#include <fbjni/fbjni.h>

#include <algorithm>
#include <cstdint>
#include <vector>

#include "rules/MotionGraphCore.h"

using namespace facebook;
using namespace facebook::jni;
using namespace expo::sveltecore::motion;

static_assert(sizeof(jint) == sizeof(int32_t), "jint must match int32_t");
static_assert(sizeof(jfloat) == sizeof(float), "jfloat must match float");

namespace expo::svelteengine {

namespace {

constexpr size_t kStackBatchCap = 512;
constexpr int32_t kWriteStrideInts = 3; // [targetTag, propCode, colorArgb]
constexpr int32_t kFinishStrideInts = 3; // [id, seq, finishedFlag]
constexpr int32_t kScrollLinkStrideInts = 4; // [scrollTag, valueId, axis, clampFlag]

// Reusable per-instance scratch inside the heap-allocated MotionGraph handle so
// Choreographer / scroll / keyboard / gesture frames allocate zero JNI/C++ memory.
struct MotionJniHandle {
  GraphState graph;
  std::vector<jint> writeInts;
  std::vector<jfloat> writeFloats;
  std::vector<jint> finishInts;
  std::vector<jfloat> finishFloats;
  std::vector<jint> tagScratch;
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
    if (isColorProp(b.propCode)) {
      pushWrite(b.propCode, 0.f, h.graph.evaluateBindingColor(b));
    } else {
      pushWrite(b.propCode, h.graph.evaluateBindingFloat(b), 0);
    }
  }

  TrackSample ts{};
  h.graph.evaluateTagTracks(tag, ts);
  if ((ts.writtenMask & kTrackOpacity) != 0) {
    pushWrite(kPropOpacity, ts.opacity, 0);
  }
  if ((ts.writtenMask & kTrackTransform) != 0) {
    pushWrite(kPropTx, ts.txDp, 0);
    pushWrite(kPropTy, ts.tyDp, 0);
    pushWrite(kPropSx, ts.sx, 0);
    pushWrite(kPropSy, ts.sy, 0);
    pushWrite(kPropRot, ts.rotDeg, 0);
  }
  if ((ts.writtenMask & kTrackBg) != 0) {
    pushWrite(kPropBgColor, 0.f, ts.bg);
  }
  if ((ts.writtenMask & kTrackRadius) != 0) {
    pushWrite(kPropBorderRadius, ts.radiusDp, 0);
  }
  if ((ts.writtenMask & kTrackBorderColor) != 0) {
    pushWrite(kPropBorderColor, 0.f, ts.borderColor);
  }
}

jlong motionCreate(jni::alias_ref<jclass>) {
  auto *h = new MotionJniHandle();
  h->writeInts.reserve(256 * kWriteStrideInts);
  h->writeFloats.reserve(256);
  h->finishInts.reserve(64 * kFinishStrideInts);
  h->finishFloats.reserve(64);
  h->tagScratch.reserve(64);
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

  const BatchEffects fx = h->graph.applyBatch(
      reinterpret_cast<const int32_t *>(iPtr),
      static_cast<uint32_t>(iLen),
      reinterpret_cast<const float *>(fPtr),
      static_cast<uint32_t>(fLen),
      kbHeightDp,
      kbProgress);

  const int32_t remCount = outRemovedScrollVals
      ? std::min<int32_t>(fx.removedScrollValueCount, static_cast<int32_t>(outRemovedScrollVals->size()))
      : 0;
  if (remCount > 0) {
    outRemovedScrollVals->setRegion(0, static_cast<size_t>(remCount), fx.removedScrollValues);
  }

  const int32_t unbCount = outUnboundTags
      ? std::min<int32_t>(fx.unboundTagCount, static_cast<int32_t>(outUnboundTags->size()))
      : 0;
  if (unbCount > 0) {
    outUnboundTags->setRegion(0, static_cast<size_t>(unbCount), fx.unboundTags);
  }

  int32_t linkCap = 0;
  if (outScrollInts && outScrollFloats) {
    linkCap = std::min<int32_t>(
        static_cast<int32_t>(outScrollInts->size() / kScrollLinkStrideInts),
        static_cast<int32_t>(outScrollFloats->size()));
  }
  const int32_t linkCount = std::min<int32_t>(fx.addedScrollCount, linkCap);
  if (linkCount > 0) {
    jint linkInts[32 * kScrollLinkStrideInts];
    jfloat linkFloats[32];
    const int32_t clampedLinks = std::min<int32_t>(linkCount, 32);
    for (int32_t i = 0; i < clampedLinks; ++i) {
      const auto &lnk = fx.addedScrollLinks[i];
      linkInts[i * kScrollLinkStrideInts + 0] = lnk.scrollTag;
      linkInts[i * kScrollLinkStrideInts + 1] = lnk.valueId;
      linkInts[i * kScrollLinkStrideInts + 2] = lnk.axis;
      linkInts[i * kScrollLinkStrideInts + 3] = lnk.clamp ? 1 : 0;
      linkFloats[i] = lnk.maxDp;
    }
    outScrollInts->setRegion(0, static_cast<size_t>(clampedLinks * kScrollLinkStrideInts), linkInts);
    outScrollFloats->setRegion(0, static_cast<size_t>(clampedLinks), linkFloats);
  }

  if (outMeta && outMeta->size() >= 5) {
    const jint meta[5] = {
        fx.needsEval ? 1 : 0,
        remCount,
        unbCount,
        std::min<int32_t>(linkCount, 32),
        fx.keyboardLinksChanged ? 1 : 0,
    };
    outMeta->setRegion(0, 5, meta);
  }

  return h->graph.totalActiveWorkCount();
}

jint motionStep(jni::alias_ref<jclass>, jlong handle, jfloat dtSec) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  (void)h->graph.step(dtSec);
  return h->graph.totalActiveWorkCount();
}

void motionEvaluateGraph(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  if (!h) return;
  h->graph.evaluateGraph();
}

jboolean motionSetValue(jni::alias_ref<jclass>, jlong handle, jint id, jfloat value) {
  auto *h = fromMotionHandle(handle);
  if (!h) return JNI_FALSE;
  return h->graph.setValue(id, value) ? JNI_TRUE : JNI_FALSE;
}

jfloat motionReadValue(jni::alias_ref<jclass>, jlong handle, jint id) {
  auto *h = fromMotionHandle(handle);
  if (!h || !GraphState::validId(id)) return 0.f;
  return h->graph.nodes[id].value;
}

jboolean motionOnKeyboardFrame(jni::alias_ref<jclass>, jlong handle, jfloat heightDp, jfloat progress) {
  auto *h = fromMotionHandle(handle);
  if (!h || h->graph.keyboardLinkCount <= 0) return JNI_FALSE;
  bool dirty = false;
  for (int32_t i = 0; i < h->graph.keyboardLinkCount; ++i) {
    const auto &lnk = h->graph.keyboardLinks[i];
    if (lnk.heightId > 0 && h->graph.setValue(lnk.heightId, heightDp)) dirty = true;
    if (lnk.progressId > 0 && h->graph.setValue(lnk.progressId, progress)) dirty = true;
  }
  if (dirty) h->graph.evaluateGraph();
  return dirty ? JNI_TRUE : JNI_FALSE;
}

jboolean motionOnLayoutChanged(
    jni::alias_ref<jclass>,
    jlong handle,
    jint tag,
    jfloat oldL,
    jfloat oldT,
    jfloat oldW,
    jfloat oldH,
    jfloat newL,
    jfloat newT,
    jfloat newW,
    jfloat newH,
    jfloat curTxPx,
    jfloat curTyPx,
    jfloat curSx,
    jfloat curSy,
    jfloat density) {
  auto *h = fromMotionHandle(handle);
  if (!h) return JNI_FALSE;
  return h->graph.onLayoutChanged(
             tag, oldL, oldT, oldW, oldH, newL, newT, newW, newH, curTxPx, curTyPx, curSx, curSy, density)
      ? JNI_TRUE
      : JNI_FALSE;
}

void motionViewDeleted(jni::alias_ref<jclass>, jlong handle, jint tag) {
  auto *h = fromMotionHandle(handle);
  if (!h) return;
  (void)h->graph.releaseOwnedByTag(tag);
}

void motionClear(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  if (!h) return;
  h->graph.clear();
}

jboolean motionHasActiveWork(jni::alias_ref<jclass>, jlong handle) {
  auto *h = fromMotionHandle(handle);
  return (h && h->graph.hasActiveWork()) ? JNI_TRUE : JNI_FALSE;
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
  return JNI_FALSE;
}

jint motionDrainRestoredTags(jni::alias_ref<jclass>, jlong handle, jni::alias_ref<jintArray> outTags) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  const int32_t n = h->graph.collectRestoredTags();
  if (n <= 0 || !outTags) return 0;
  const int32_t copyN = std::min<int32_t>(n, static_cast<int32_t>(outTags->size()));
  if (copyN > 0) {
    outTags->setRegion(0, static_cast<size_t>(copyN), h->graph.restoredTags);
  }
  return copyN;
}

jint motionDrainDirtyWrites(
    jni::alias_ref<jclass>,
    jlong handle,
    jni::alias_ref<jintArray> outInts,
    jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h || !outInts || !outFloats) return 0;
  const int32_t capWrites = std::min<int32_t>(
      static_cast<int32_t>(outInts->size() / kWriteStrideInts),
      static_cast<int32_t>(outFloats->size()));
  if (capWrites <= 0) return 0;

  const int32_t nTags = h->graph.collectDirtyTags();
  if (nTags <= 0) return 0;

  h->writeInts.clear();
  h->writeFloats.clear();
  for (int32_t ti = 0; ti < nTags; ++ti) {
    appendTagWrites(*h, h->graph.dirtyTags[ti], capWrites);
  }
  const int32_t count = static_cast<int32_t>(h->writeFloats.size());
  if (count > 0) {
    outInts->setRegion(0, static_cast<size_t>(count * kWriteStrideInts), h->writeInts.data());
    outFloats->setRegion(0, static_cast<size_t>(count), h->writeFloats.data());
  }
  return count;
}

jint motionCollectTagWrites(
    jni::alias_ref<jclass>,
    jlong handle,
    jint tag,
    jni::alias_ref<jintArray> outInts,
    jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h || tag <= 0 || !outInts || !outFloats) return 0;
  const int32_t capWrites = std::min<int32_t>(
      static_cast<int32_t>(outInts->size() / kWriteStrideInts),
      static_cast<int32_t>(outFloats->size()));
  if (capWrites <= 0) return 0;

  h->writeInts.clear();
  h->writeFloats.clear();
  appendTagWrites(*h, tag, capWrites);
  const int32_t count = static_cast<int32_t>(h->writeFloats.size());
  if (count > 0) {
    outInts->setRegion(0, static_cast<size_t>(count * kWriteStrideInts), h->writeInts.data());
    outFloats->setRegion(0, static_cast<size_t>(count), h->writeFloats.data());
  }
  return count;
}

jint motionDrainFinishes(
    jni::alias_ref<jclass>,
    jlong handle,
    jni::alias_ref<jintArray> outInts,
    jni::alias_ref<jfloatArray> outFloats) {
  auto *h = fromMotionHandle(handle);
  if (!h) return 0;
  const int32_t n = h->graph.finishCount;
  if (n <= 0) return 0;
  int32_t copyN = 0;
  if (outInts && outFloats) {
    const int32_t cap = std::min<int32_t>(
        static_cast<int32_t>(outInts->size() / kFinishStrideInts),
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
      outInts->setRegion(0, static_cast<size_t>(copyN * kFinishStrideInts), h->finishInts.data());
      outFloats->setRegion(0, static_cast<size_t>(copyN), h->finishFloats.data());
    }
  }
  h->graph.clearFinishes();
  return copyN;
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
          makeNativeMethod("hasFlipArms", motionHasFlipArms),
          makeNativeMethod("hasTargetBindings", motionHasTargetBindings),
          makeNativeMethod("drainRestoredTags", motionDrainRestoredTags),
          makeNativeMethod("drainDirtyWrites", motionDrainDirtyWrites),
          makeNativeMethod("collectTagWrites", motionCollectTagWrites),
          makeNativeMethod("drainFinishes", motionDrainFinishes),
      });
}

} // namespace expo::svelteengine

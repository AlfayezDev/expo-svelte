#include <cstdint>

#include "DirectEngineBridge.h"
#include "DirectEngineJsi.h"
#include "SvelteEngineNative.h"
#include "WireConstants.h"

using namespace facebook;

namespace expo::svelteengine {

namespace {
constexpr jint kMaxPointers = 32;
enum TouchType : jint { kStart = 0, kMove = 1, kEnd = 2, kCancel = 3 };
}  // namespace

// Multi-pointer touch dispatch routed directly into `DirectEventRing` (0 Fabric / 0 JSON / 0 heap allocs).
void SvelteEngineNative::dispatchTouch(
    jint surfaceId,
    jint type,
    jint changedIndex,
    jint count,
    jni::alias_ref<jintArray> targets,
    jni::alias_ref<jintArray> identifiers,
    jni::alias_ref<jfloatArray> pageX,
    jni::alias_ref<jfloatArray> pageY,
    jni::alias_ref<jfloatArray> localX,
    jni::alias_ref<jfloatArray> localY,
    jdouble timestampMs) {
  (void)surfaceId;
  if (count <= 0 || count > kMaxPointers) return;

  jint tg[kMaxPointers], id[kMaxPointers];
  jfloat px[kMaxPointers], py[kMaxPointers], lx[kMaxPointers], ly[kMaxPointers];
  targets->getRegion(0, count, tg);
  identifiers->getRegion(0, count, id);
  pageX->getRegion(0, count, px);
  pageY->getRegion(0, count, py);
  localX->getRegion(0, count, lx);
  localY->getRegion(0, count, ly);

  const bool single = (type == kStart || type == kEnd);
  if (single && (changedIndex < 0 || changedIndex >= count)) return;

  // Unique event targets in first-appearance order (bounded stack buffer, 0 heap allocations).
  int32_t eventTargets[kMaxPointers];
  int32_t targetCount = 0;
  if (single) {
    eventTargets[targetCount++] = tg[changedIndex];
  } else {
    for (int i = 0; i < count; ++i) {
      bool seen = false;
      for (int32_t k = 0; k < targetCount; ++k) {
        if (eventTargets[k] == tg[i]) { seen = true; break; }
      }
      if (!seen) eventTargets[targetCount++] = tg[i];
    }
  }

  auto sess = androidBridgeSession();
  for (int32_t k = 0; k < targetCount; ++k) {
    const int32_t target = eventTargets[k];
    if (!expo::sveltecore::isDirectTag(target) && !expo::sveltecore::isVirtualSpanTag(target)) continue;
    expo::sveltecore::bridge::dispatchTouch(
        sess, androidWakeNoop, target, type, timestampMs, changedIndex, static_cast<uint32_t>(count),
        tg, id, px, py, lx, ly);
  }
}

}  // namespace expo::svelteengine

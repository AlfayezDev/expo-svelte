#include <cstdint>
#include <vector>

#include "DirectEngineJsi.h"
#include "SvelteEngineNative.h"

using namespace facebook;

namespace expo::svelteengine {

namespace {
constexpr jint kMaxPointers = 32;

enum TouchType : jint { kStart = 0, kMove = 1, kEnd = 2, kCancel = 3 };
} // namespace

// Multi-pointer touch dispatch routed directly into `DirectEventRing` (0 Fabric / 0 JSON).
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
  if (count <= 0 || count > kMaxPointers) {
    return;
  }
  jint tg[kMaxPointers];
  jint id[kMaxPointers];
  jfloat px[kMaxPointers], py[kMaxPointers], lx[kMaxPointers], ly[kMaxPointers];
  targets->getRegion(0, count, tg);
  identifiers->getRegion(0, count, id);
  pageX->getRegion(0, count, px);
  pageY->getRegion(0, count, py);
  localX->getRegion(0, count, lx);
  localY->getRegion(0, count, ly);

  const bool single = type == kStart || type == kEnd;
  if (single && (changedIndex < 0 || changedIndex >= count)) {
    return;
  }

  // Event targets in first-appearance order.
  std::vector<int32_t> eventTargets;
  if (single) {
    eventTargets.push_back(tg[changedIndex]);
  } else {
    for (int i = 0; i < count; ++i) {
      bool seen = false;
      for (int32_t t : eventTargets) seen = seen || t == tg[i];
      if (!seen) eventTargets.push_back(tg[i]);
    }
  }

  for (int32_t target : eventTargets) {
    if (!isDirectTag(target) && !isVirtualSpanTag(target)) continue;
    expo::sveltecore::DirectEventRecord rec{};
    rec.tag = target;
    switch (type) {
      case kStart: rec.kind = expo::sveltecore::DirectEventKind::TouchStart; break;
      case kMove: rec.kind = expo::sveltecore::DirectEventKind::TouchMove; break;
      case kEnd: rec.kind = expo::sveltecore::DirectEventKind::TouchEnd; break;
      default: rec.kind = expo::sveltecore::DirectEventKind::TouchCancel; break;
    }
    const int clamped = count <= static_cast<int>(expo::sveltecore::kMaxDirectTouchPoints)
        ? count
        : static_cast<int>(expo::sveltecore::kMaxDirectTouchPoints);
    rec.touchCount = static_cast<uint8_t>(clamped);
    rec.changedIndex = static_cast<int8_t>(changedIndex < clamped ? changedIndex : -1);
    rec.timestampMs = timestampMs;
    for (int i = 0; i < clamped; ++i) {
      rec.touches[i].target = tg[i];
      rec.touches[i].identifier = id[i];
      rec.touches[i].pageX = px[i];
      rec.touches[i].pageY = py[i];
      rec.touches[i].localX = lx[i];
      rec.touches[i].localY = ly[i];
    }
    pushDirectEvent(rec);
  }
}

} // namespace expo::svelteengine

#include "SvelteEngineNative.h"

#include <android/log.h>

#include <algorithm>
#include <vector>

#include "DirectEngineJsi.h"
#include "InputEvents.h"

using namespace facebook;

namespace expo::svelteengine {

namespace {
constexpr const char *kTag = "SvelteEngine";
}

SvelteEngineNative::SvelteEngineNative(jni::global_ref<JMountingManager::javaobject> mountingManager)
    : mountingManager_(std::move(mountingManager)) {}

SvelteEngineNative::~SvelteEngineNative() {
  detachDirectEngineMountingManager(mountingManager_);
}

jni::local_ref<SvelteEngineNative::jhybriddata> SvelteEngineNative::initHybrid(
    jni::alias_ref<jhybridobject>,
    jni::alias_ref<JMountingManager::javaobject> mountingManager) {
  return makeCxxInstance(jni::make_global(mountingManager));
}

void SvelteEngineNative::installDirect(jlong jsContextPtr) {
  if (jsContextPtr == 0) {
    __android_log_print(ANDROID_LOG_ERROR, kTag, "installDirect: null JS context pointer");
    return;
  }
  auto *rt = reinterpret_cast<facebook::jsi::Runtime *>(jsContextPtr);
  installDirectEngineJsi(*rt, mountingManager_);
}

void SvelteEngineNative::reanimatedLoaded() {
  attachDirectReanimatedUiRuntime();
}

void SvelteEngineNative::dispatchDirectLayoutAnim(
    jint tag,
    jboolean isEntering,
    jfloat curX,
    jfloat curY,
    jfloat curW,
    jfloat curH,
    jfloat targetX,
    jfloat targetY,
    jfloat targetW,
    jfloat targetH,
    jfloat winW,
    jfloat winH) {
  expo::svelteengine::dispatchDirectLayoutAnim(
      tag, isEntering == JNI_TRUE, curX, curY, curW, curH, targetX, targetY, targetW, targetH, winW, winH);
}

void SvelteEngineNative::dispatchClick(jint tag) {
  if (!isDirectTag(tag)) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::Click;
  rec.tag = tag;
  pushDirectEvent(rec);
}

void SvelteEngineNative::dispatchSurfaceConfig(
    jint surfaceId,
    jfloat widthDp,
    jfloat heightDp,
    jfloat density,
    jfloat fontScale,
    jboolean rtl) {
  dispatchDirectSurfaceConfig(surfaceId, widthDp, heightDp, density, fontScale, rtl == JNI_TRUE);
}

void SvelteEngineNative::updateScrollState(jint tag, jfloat offsetX, jfloat offsetY) {
  if (isDirectTag(tag)) {
    updateDirectScrollOffset(tag, offsetX, offsetY);
  }
}

void SvelteEngineNative::dispatchScroll(
    jint tag,
    jint kind,
    jfloat offsetX,
    jfloat offsetY,
    jfloat contentW,
    jfloat contentH,
    jfloat containerW,
    jfloat containerH,
    jfloat velocityX,
    jfloat velocityY) {
  if (isDirectTag(tag)) {
    dispatchDirectScroll(tag, kind, offsetX, offsetY, contentW, contentH, containerW, containerH, velocityX, velocityY);
  }
}

void SvelteEngineNative::dispatchSwipeEvent(jint tag, jint eventCode, jint side) {
  if (isDirectTag(tag)) {
    dispatchDirectSwipeEvent(tag, eventCode, side);
  }
}

void SvelteEngineNative::dispatchListRange(
    jint tag,
    jint reqStart,
    jint reqEnd,
    jint firstVisible,
    jint lastVisible,
    jfloat scrollOffsetDp,
    jfloat contentExtentDp,
    jfloat viewportDp,
    jfloat velocityDpPerSec,
    jboolean isAtEnd,
    jint totalCount) {
  if (isDirectTag(tag)) {
    dispatchDirectListRange(
        tag,
        reqStart,
        reqEnd,
        firstVisible,
        lastVisible,
        scrollOffsetDp,
        contentExtentDp,
        viewportDp,
        velocityDpPerSec,
        isAtEnd == JNI_TRUE,
        totalCount);
  }
}

void SvelteEngineNative::updateListItemOffsets(
    jint count,
    jni::alias_ref<jintArray> tags,
    jni::alias_ref<jfloatArray> xDp,
    jni::alias_ref<jfloatArray> yDp) {
  if (count <= 0 || !tags || !xDp || !yDp) return;
  const size_t n = std::min(
      static_cast<size_t>(count),
      std::min(tags->size(), std::min(xDp->size(), yDp->size())));
  if (n == 0) return;
  constexpr size_t kStackMax = 128;
  jint sTags[kStackMax];
  jfloat sX[kStackMax];
  jfloat sY[kStackMax];
  if (n <= kStackMax) {
    tags->getRegion(0, n, sTags);
    xDp->getRegion(0, n, sX);
    yDp->getRegion(0, n, sY);
    updateDirectListItemOffsets(sTags, sX, sY, static_cast<uint32_t>(n));
    return;
  }
  std::vector<jint> vTags(n);
  std::vector<jfloat> vX(n);
  std::vector<jfloat> vY(n);
  tags->getRegion(0, n, vTags.data());
  xDp->getRegion(0, n, vX.data());
  yDp->getRegion(0, n, vY.data());
  updateDirectListItemOffsets(vTags.data(), vX.data(), vY.data(), static_cast<uint32_t>(n));
}

void SvelteEngineNative::dispatchMotionFinish(jint motionId, jint seq, jboolean finished, jfloat value) {
  dispatchDirectMotionFinish(motionId, seq, finished == JNI_TRUE, value);
}

void SvelteEngineNative::dispatchGestureEvent(
    jint tag,
    jint gestureId,
    jint phase,
    jint stateFlags,
    jfloat tx,
    jfloat ty,
    jfloat vx,
    jfloat vy,
    jfloat localX,
    jfloat localY,
    jfloat scale,
    jfloat absY) {
  if (isDirectTag(tag)) {
    dispatchDirectGestureEvent(tag, gestureId, phase, stateFlags, tx, ty, vx, vy, localX, localY, scale, absY);
  }
}

void SvelteEngineNative::registerNatives() {
  registerHybrid({
      makeNativeMethod("initHybrid", SvelteEngineNative::initHybrid),
      makeNativeMethod("installDirect", SvelteEngineNative::installDirect),
      makeNativeMethod("dispatchDirectLayoutAnim", SvelteEngineNative::dispatchDirectLayoutAnim),
      makeNativeMethod("dispatchTouch", SvelteEngineNative::dispatchTouch),
      makeNativeMethod("dispatchScroll", SvelteEngineNative::dispatchScroll),
      makeNativeMethod("dispatchSwipeEvent", SvelteEngineNative::dispatchSwipeEvent),
      makeNativeMethod("dispatchListRange", SvelteEngineNative::dispatchListRange),
      makeNativeMethod("updateListItemOffsets", SvelteEngineNative::updateListItemOffsets),
      makeNativeMethod("dispatchMotionFinish", SvelteEngineNative::dispatchMotionFinish),
      makeNativeMethod("dispatchGestureEvent", SvelteEngineNative::dispatchGestureEvent),
      makeNativeMethod("dispatchClick", SvelteEngineNative::dispatchClick),
      makeNativeMethod("dispatchSurfaceConfig", SvelteEngineNative::dispatchSurfaceConfig),
      makeNativeMethod("reanimatedLoaded", SvelteEngineNative::reanimatedLoaded),
      makeNativeMethod("updateScrollState", SvelteEngineNative::updateScrollState),
  });
  registerViewEventNatives();
  registerNavEventNatives();
}

} // namespace expo::svelteengine

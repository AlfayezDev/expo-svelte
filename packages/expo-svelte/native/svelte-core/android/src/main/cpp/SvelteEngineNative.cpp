#include "SvelteEngineNative.h"

#include <android/log.h>

#include <algorithm>
#include <vector>

#include "DirectEngineBridge.h"
#include "DirectEngineJsi.h"
#include "InputEvents.h"
#include "SvelteRulesJni.h"
#include "WireConstants.h"

using namespace facebook;
namespace bridge = expo::sveltecore::bridge;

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

void SvelteEngineNative::dispatchClick(jint tag) {
  if (!expo::sveltecore::isDirectTag(tag) && !expo::sveltecore::isVirtualSpanTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchClick(sess, androidWakeNoop, tag);
}

void SvelteEngineNative::dispatchSurfaceConfig(
    jint surfaceId, jfloat widthDp, jfloat heightDp, jfloat density, jfloat fontScale, jboolean rtl) {
  auto sess = androidBridgeSession();
  bridge::dispatchSurfaceConfig(sess, androidWakeNoop, surfaceId, widthDp, heightDp, density, fontScale, rtl == JNI_TRUE);
}

void SvelteEngineNative::updateScrollState(jint tag, jfloat offsetX, jfloat offsetY) {
  if (expo::sveltecore::isDirectTag(tag)) {
    directCoreSingleton().updateScrollOffset(tag, offsetX, offsetY);
  }
}

void SvelteEngineNative::dispatchScroll(
    jint tag, jint kind, jfloat offsetX, jfloat offsetY, jfloat contentW, jfloat contentH,
    jfloat containerW, jfloat containerH, jfloat velocityX, jfloat velocityY) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchScroll(
      sess, androidWakeNoop, tag, kind, offsetX, offsetY, contentW, contentH,
      containerW, containerH, velocityX, velocityY);
}

void SvelteEngineNative::dispatchSwipeEvent(jint tag, jint eventCode, jint side) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchSwipeEvent(sess, androidWakeNoop, tag, eventCode, side);
}

void SvelteEngineNative::dispatchListRange(
    jint tag, jint reqStart, jint reqEnd, jint firstVisible, jint lastVisible,
    jfloat scrollOffsetDp, jfloat contentExtentDp, jfloat viewportDp,
    jfloat velocityDpPerSec, jboolean isAtEnd, jint totalCount) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchListRange(
      sess, androidWakeNoop, tag, reqStart, reqEnd, firstVisible, lastVisible,
      scrollOffsetDp, contentExtentDp, viewportDp, velocityDpPerSec, isAtEnd == JNI_TRUE, totalCount);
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
  jfloat sX[kStackMax], sY[kStackMax];
  std::vector<jint> vTags;
  std::vector<jfloat> vX, vY;
  jint *pTags = sTags;
  jfloat *pX = sX, *pY = sY;
  if (n > kStackMax) {
    vTags.resize(n); vX.resize(n); vY.resize(n);
    pTags = vTags.data(); pX = vX.data(); pY = vY.data();
  }
  tags->getRegion(0, n, pTags);
  xDp->getRegion(0, n, pX);
  yDp->getRegion(0, n, pY);
  directCoreSingleton().updateListItemOffsets(pTags, pX, pY, static_cast<uint32_t>(n));
}

void SvelteEngineNative::dispatchMotionFinish(jint motionId, jint seq, jboolean finished, jfloat value) {
  auto sess = androidBridgeSession();
  bridge::dispatchMotionFinish(sess, androidWakeNoop, motionId, seq, finished == JNI_TRUE, value);
}

void SvelteEngineNative::dispatchGestureEvent(
    jint tag, jint gestureId, jint phase, jint stateFlags,
    jfloat tx, jfloat ty, jfloat vx, jfloat vy, jfloat localX, jfloat localY, jfloat scale, jfloat absY) {
  if (!expo::sveltecore::isDirectTag(tag)) return;
  auto sess = androidBridgeSession();
  bridge::dispatchGestureEvent(
      sess, androidWakeNoop, tag, gestureId, phase, stateFlags,
      tx, ty, vx, vy, localX, localY, scale, absY);
}

void SvelteEngineNative::clearTextMeasureCache() {
  clearDirectTextMeasureCache();
}

void SvelteEngineNative::registerNatives() {
  registerHybrid({
      makeNativeMethod("initHybrid", SvelteEngineNative::initHybrid),
      makeNativeMethod("installDirect", SvelteEngineNative::installDirect),
      makeNativeMethod("dispatchTouch", SvelteEngineNative::dispatchTouch),
      makeNativeMethod("dispatchScroll", SvelteEngineNative::dispatchScroll),
      makeNativeMethod("dispatchSwipeEvent", SvelteEngineNative::dispatchSwipeEvent),
      makeNativeMethod("dispatchListRange", SvelteEngineNative::dispatchListRange),
      makeNativeMethod("updateListItemOffsets", SvelteEngineNative::updateListItemOffsets),
      makeNativeMethod("dispatchMotionFinish", SvelteEngineNative::dispatchMotionFinish),
      makeNativeMethod("dispatchGestureEvent", SvelteEngineNative::dispatchGestureEvent),
      makeNativeMethod("dispatchClick", SvelteEngineNative::dispatchClick),
      makeNativeMethod("dispatchSurfaceConfig", SvelteEngineNative::dispatchSurfaceConfig),
      makeNativeMethod("updateScrollState", SvelteEngineNative::updateScrollState),
      makeNativeMethod("clearTextMeasureCache", SvelteEngineNative::clearTextMeasureCache),
  });
  registerViewEventNatives();
  registerNavEventNatives();
  registerRulesJniNatives();
}

}  // namespace expo::svelteengine

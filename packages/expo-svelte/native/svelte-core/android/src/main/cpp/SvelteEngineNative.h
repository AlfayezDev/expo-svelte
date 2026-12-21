#pragma once

#include <fbjni/fbjni.h>

#include "DirectEngineJsi.h"

namespace expo::svelteengine {

// Java: expo.modules.svelteengine.SvelteEngineNative (Direct Svelte Engine only — zero Fabric).
class SvelteEngineNative : public facebook::jni::HybridClass<SvelteEngineNative> {
 public:
  static constexpr auto kJavaDescriptor = "Lexpo/modules/svelteengine/SvelteEngineNative;";

  static facebook::jni::local_ref<jhybriddata> initHybrid(
      facebook::jni::alias_ref<jhybridobject>,
      facebook::jni::alias_ref<JMountingManager::javaobject> mountingManager);

  static void registerNatives();

  ~SvelteEngineNative();

  /** Installs Direct Svelte Engine Core JSI host object (`globalThis.__svelteDirectEngine`) on Hermes JS thread. */
  void installDirect(jlong jsContextPtr);
  void reanimatedLoaded();

  /** Dispatches a Direct Engine entering/layout animation synchronously on Reanimated's UI worklet runtime. */
  void dispatchDirectLayoutAnim(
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
      jfloat winH);

  // Multi-pointer touch: per-pointer arrays are read up to `count` entries (see TouchDispatch.cpp).
  void dispatchTouch(
      jint surfaceId,
      jint type,
      jint changedIndex,
      jint count,
      facebook::jni::alias_ref<jintArray> targets,
      facebook::jni::alias_ref<jintArray> identifiers,
      facebook::jni::alias_ref<jfloatArray> pageX,
      facebook::jni::alias_ref<jfloatArray> pageY,
      facebook::jni::alias_ref<jfloatArray> localX,
      facebook::jni::alias_ref<jfloatArray> localY,
      jdouble timestampMs);

  void dispatchClick(jint tag);
  void dispatchSurfaceConfig(jint surfaceId, jfloat widthDp, jfloat heightDp, jfloat density, jfloat fontScale, jboolean rtl);
  void updateScrollState(jint tag, jfloat offsetX, jfloat offsetY);
  void dispatchScroll(
      jint tag,
      jint kind,
      jfloat offsetX,
      jfloat offsetY,
      jfloat contentW,
      jfloat contentH,
      jfloat containerW,
      jfloat containerH,
      jfloat velocityX,
      jfloat velocityY);
  void dispatchSwipeEvent(jint tag, jint eventCode, jint side);
  void dispatchListRange(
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
      jint totalCount);
  void updateListItemOffsets(
      jint count,
      facebook::jni::alias_ref<jintArray> tags,
      facebook::jni::alias_ref<jfloatArray> xDp,
      facebook::jni::alias_ref<jfloatArray> yDp);
  void dispatchMotionFinish(jint motionId, jint seq, jboolean finished, jfloat value);
  void dispatchGestureEvent(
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
      jfloat absY);

 private:
  friend HybridBase;
  explicit SvelteEngineNative(facebook::jni::global_ref<JMountingManager::javaobject> mountingManager);

  facebook::jni::global_ref<JMountingManager::javaobject> mountingManager_;
};

} // namespace expo::svelteengine

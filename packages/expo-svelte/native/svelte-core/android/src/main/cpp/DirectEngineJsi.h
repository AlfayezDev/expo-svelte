#pragma once

#include <fbjni/fbjni.h>
#include <jsi/jsi.h>

#include <cstdint>
#include <string>

#include "DirectEventRing.h"

namespace expo::svelteengine {

struct JMountingManager : public facebook::jni::JavaClass<JMountingManager> {
  static constexpr auto kJavaDescriptor = "Lexpo/modules/svelteengine/MountingManager;";
};

// Installs `globalThis.__svelteDirectEngine` onto Hermes's `jsi::Runtime` (JS thread only)
// and binds `DirectEngineCore` to `MountingManager` + `TextLayouts` JNI callbacks.
void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager);

// Clears the active `MountingManager` reference and drains pending event rings on teardown.
void detachDirectEngineMountingManager() noexcept;

// True when `tag` lies in `NodeArena`'s disjoint Direct Engine handle space (`[0x40020000..0x5FFFFFFE]`).
bool isDirectTag(int32_t tag) noexcept;

// Leaf-locked scroll offset update (lock level 0: safe from Android Main thread, zero `DirectEngineCore` lock).
void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept;

// Enqueues any native Android event for a Direct tag into `DirectEventRing`,
// emitting at most ONE coalesced `onDirectWake()` across all pending events until JS calls `drainEvents()`.
void pushDirectEvent(const expo::sveltecore::DirectEventRecord &ev, const std::string *strPayload = nullptr);

// Enqueues a Direct surface configuration update (window size/density/fontScale/RTL) via `DirectEventRing`.
void dispatchDirectSurfaceConfig(
    int32_t surfaceId,
    float widthDp,
    float heightDp,
    float density,
    float fontScale,
    bool rtl);

// Coalesced Direct scroll dispatch (Main thread only, leaf lock level 0):
// - `kind == 0` ("scroll"): overwrites in-place in `DirectEventRing` unless blocked by a drag/momentum barrier.
// - `kind == 1..4` (drag/momentum lifecycle): delivered intact in strict FIFO order.
void dispatchDirectScroll(
    int32_t tag,
    int32_t kind,
    float offsetX,
    float offsetY,
    float contentW,
    float contentH,
    float containerW,
    float containerH,
    float velocityX,
    float velocityY);

// Direct `EngineSwipeRow` discrete lifecycle/action event (`SwipeRowRules.EVENT_*`).
void dispatchDirectSwipeEvent(int32_t tag, int32_t eventCode, int32_t side);

// Coalesced Direct `EngineList` requested-window & viewport metrics update.
void dispatchDirectListRange(
    int32_t tag,
    int32_t reqStart,
    int32_t reqEnd,
    int32_t firstVisible,
    int32_t lastVisible,
    float scrollOffsetDp,
    float contentExtentDp,
    float viewportDp,
    float velocityDpPerSec,
    bool isAtEnd,
    int32_t totalCount);

// Leaf-locked batch update of `EngineList` mounted child viewport offsets (dp) for `getBoundingClientRect`.
void updateDirectListItemOffsets(const int32_t *tags, const float *xDp, const float *yDp, uint32_t count) noexcept;

// Direct `MotionGraph` discrete completion callback (`DirectEventKind::MotionFinish`).
void dispatchDirectMotionFinish(int32_t motionId, int32_t seq, bool finished, float value);

// Direct `EngineGestureHost` discrete/coalescable gesture callback (`GestureEvent` / `GestureUpdate`).
void dispatchDirectGestureEvent(
    int32_t tag,
    int32_t gestureId,
    int32_t phase,
    int32_t stateFlags,
    float tx,
    float ty,
    float vx,
    float vy,
    float localX,
    float localY,
    float scale,
    float absY);

// Attaches Direct Engine UI-thread Reanimated globals (`__svelteDirectUIUpdate`, `__svelteDirectUIClear`)
// via `dlsym` on `libreanimated.so` (zero compile-time coupling when Reanimated is absent).
void attachDirectReanimatedUiRuntime() noexcept;

// Dispatches a Direct Engine entering/layout animation synchronously on Reanimated's UI worklet runtime
// from Android `MountingManager.applyLayout` (UI thread only).
void dispatchDirectLayoutAnim(
    int32_t tag,
    bool isEntering,
    float curX,
    float curY,
    float curW,
    float curH,
    float targetX,
    float targetY,
    float targetW,
    float targetH,
    float winW,
    float winH) noexcept;

}  // namespace expo::svelteengine

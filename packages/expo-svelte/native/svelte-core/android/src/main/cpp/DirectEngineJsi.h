#pragma once

#include <fbjni/fbjni.h>
#include <folly/dynamic.h>
#include <jsi/jsi.h>

#include <cstdint>

#include "MountingDelegate.h"

namespace expo::svelteengine {

// Installs `globalThis.__svelteDirectEngine` onto Hermes's `jsi::Runtime` (JS thread only)
// and binds `DirectEngineCore` to `MountingManager` + `TextLayouts` JNI callbacks.
void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager);

// Clears the active `MountingManager` reference when the module tears down.
void detachDirectEngineMountingManager() noexcept;

// True when `tag` lies in `NodeArena`'s disjoint Direct Engine handle space (`[0x40020000..0x5FFFFFFE]`).
bool isDirectTag(int32_t tag) noexcept;

// Leaf-locked scroll offset update (lock level 0: safe from Android Main thread, zero `DirectEngineCore` lock).
void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept;

// Routes any native Android event (touch/click/scroll/input/switch/image/modal/nav) for a Direct tag
// straight to JS `DirectHost` via `MountingManager.onDirectEvent` (zero Fabric EventEmitters).
void dispatchDirectEvent(int32_t tag, const char *eventName, const folly::dynamic &payload);

// Attaches Direct Engine UI-thread Reanimated globals (`__svelteDirectUIUpdate`, `__svelteDirectUIClear`,
// `__svelteDirectMeasure`) via `dlsym` on `libreanimated.so` (zero compile-time coupling when Reanimated is absent).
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

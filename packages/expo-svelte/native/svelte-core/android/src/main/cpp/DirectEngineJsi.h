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

}  // namespace expo::svelteengine

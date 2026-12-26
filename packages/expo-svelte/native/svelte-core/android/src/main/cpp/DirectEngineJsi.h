#pragma once

#include <fbjni/fbjni.h>
#include <jsi/jsi.h>

#include <cstdint>

#include "DirectEngineBridge.h"
#include "rules/MotionGraphCore.h"

namespace expo::svelteengine {

struct JMountingManager : public facebook::jni::JavaClass<JMountingManager> {
  static constexpr auto kJavaDescriptor = "Lexpo/modules/svelteengine/MountingManager;";
};

// Installs `globalThis.__svelteDirectEngine` onto Hermes's `jsi::Runtime` (JS thread only)
// and binds `DirectEngineCore` to `MountingManager` + `TextLayouts` JNI callbacks.
void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager);

// Clears the active `MountingManager` reference ONLY when it still matches `expected`
// (prevents GC of a previous instance after JS reload from wiping the newly installed live manager).
void detachDirectEngineMountingManager(
    facebook::jni::alias_ref<JMountingManager::javaobject> expected) noexcept;

// Emits a coalesced `MountingManager.onDirectWake()` outside `eventRingMutex` (L0).
void emitDirectWake() noexcept;

// Process-global session adapter exposing `core` and `pushEvent`
// for `expo::sveltecore::bridge::dispatch*` helpers in `SvelteEngineNative`/`InputEvents`/`TouchDispatch`.
expo::sveltecore::DirectEngineCore &directCoreSingleton() noexcept;
void pushDirectEvent(const expo::sveltecore::DirectEventRecord &ev, const std::string *strPayload = nullptr);

struct AndroidDirectSessionView {
  expo::sveltecore::DirectEngineCore &core;
  template <typename WakeFn>
  void pushEvent(const expo::sveltecore::DirectEventRecord &ev, const std::string *strPayload, WakeFn &&) {
    pushDirectEvent(ev, strPayload);
  }
};

inline AndroidDirectSessionView androidBridgeSession() noexcept {
  return AndroidDirectSessionView{directCoreSingleton()};
}

inline void androidWakeNoop() noexcept {}

// Leaf-locked UI-thread MotionTelemetry snapshot published for JS `getTelemetry().motion`.
void publishDirectMotionTelemetry(const expo::sveltecore::motion::MotionTelemetry &mt) noexcept;

// Invalidates C++ `AndroidHostMeasurer::singleCache_` in lockstep with `TextLayouts.clearCache()`.
void clearDirectTextMeasureCache() noexcept;

}  // namespace expo::svelteengine

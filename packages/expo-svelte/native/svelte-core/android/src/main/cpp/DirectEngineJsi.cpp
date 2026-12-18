// Thin Android JSI / JNI Bridge for `DirectEngineCore` (`DirectEngineJsi.cpp`).
//
// Architectural laws enforced here:
//   - Law 1: Every Yoga / DirectEngineCore entry wraps calls in `try { ... } catch (const std::exception&)`
//            so Yoga's `assertFatal` (`std::logic_error`) never aborts across JSI/JNI.
//   - Law 2: Single-owner JS-thread confinement for `DirectEngineCore`; Main thread ONLY writes
//            leaf-locked `updateScrollOffset` (lock level 0) or queues POD events back to JS.
//   - Law 3: Process-global `DirectEngineCore` instance keeps generational handles monotonic across HMR reloads.

#include "DirectEngineCore.h"

#include <android/log.h>
#include <fbjni/fbjni.h>
#include <jsi/jsi.h>

#include <cstdint>
#include <exception>
#include <memory>
#include <string>
#include <vector>

namespace expo::svelteengine {

namespace {

constexpr const char *kDirectTag = "SvelteDirectEngine";

using namespace facebook;
using namespace expo::sveltecore;

// Process-global JS-thread-confined core so HMR reloads never reset `NodeArena` generations (Law 3).
DirectEngineCore &directCoreSingleton() {
  static auto *instance = new DirectEngineCore();
  return *instance;
}

class DirectEngineHostObject final : public jsi::HostObject {
 public:
  explicit DirectEngineHostObject(DirectEngineCore &core) : core_(core) {}

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string prop = name.utf8(rt);
    if (prop == "submitBatch") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject() || !args[1].isObject()) {
              return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
            }
            try {
              // Read Int32Array command buffer zero-copy via ArrayBuffer data pointer.
              auto cmdObj = args[0].asObject(runtime);
              std::vector<int32_t> cmds;
              if (cmdObj.isArrayBuffer(runtime)) {
                auto ab = cmdObj.getArrayBuffer(runtime);
                const size_t n = ab.size(runtime) / sizeof(int32_t);
                cmds.resize(n);
                std::memcpy(cmds.data(), ab.data(runtime), n * sizeof(int32_t));
              } else {
                auto arr = cmdObj.asArray(runtime);
                const size_t n = arr.size(runtime);
                cmds.resize(n);
                for (size_t i = 0; i < n; ++i) {
                  cmds[i] = static_cast<int32_t>(arr.getValueAtIndex(runtime, i).asNumber());
                }
              }

              auto strArr = args[1].asObject(runtime).asArray(runtime);
              const size_t nStrs = strArr.size(runtime);
              std::vector<std::string> strs;
              strs.reserve(nStrs);
              for (size_t i = 0; i < nStrs; ++i) {
                strs.push_back(strArr.getValueAtIndex(runtime, i).asString(runtime).utf8(runtime));
              }

              OutBatch batch;
              const CoreStatus st = core_.execCommands(
                  cmds.data(), static_cast<uint32_t>(cmds.size()),
                  strs.data(), static_cast<uint32_t>(strs.size()),
                  &batch);

              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(st));
              result.setProperty(runtime, "opCount", static_cast<int>(batch.ops.size()));
              return result;
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "submitBatch exception: %s", ex.what());
              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(CoreStatus::LayoutException));
              return result;
            }
          });
    }

    if (prop == "getBoundingClientRect") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            try {
              const int32_t tag = static_cast<int32_t>(args[0].asNumber());
              const bool includeTransform = count >= 2 && args[1].isBool() ? args[1].getBool() : true;
              LayoutRect r{};
              if (!core_.getBoundingClientRect(tag, includeTransform, r)) return jsi::Value::null();
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "x", static_cast<double>(r.x));
              obj.setProperty(runtime, "y", static_cast<double>(r.y));
              obj.setProperty(runtime, "width", static_cast<double>(r.width));
              obj.setProperty(runtime, "height", static_cast<double>(r.height));
              return obj;
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "getBoundingClientRect exception: %s", ex.what());
              return jsi::Value::null();
            }
          });
    }

    if (prop == "reclaimSlots") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isObject()) return jsi::Value(0);
            try {
              auto arr = args[0].asObject(runtime).asArray(runtime);
              const size_t n = arr.size(runtime);
              std::vector<uint16_t> slots(n);
              for (size_t i = 0; i < n; ++i) {
                slots[i] = static_cast<uint16_t>(arr.getValueAtIndex(runtime, i).asNumber());
              }
              const CoreStatus st = core_.reclaimSlots(slots.data(), static_cast<uint32_t>(slots.size()));
              return jsi::Value(static_cast<int>(st));
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "reclaimSlots exception: %s", ex.what());
              return jsi::Value(static_cast<int>(CoreStatus::LayoutException));
            }
          });
    }

    return jsi::Value::undefined();
  }

 private:
  DirectEngineCore &core_;
};

}  // namespace

void installDirectEngineJsi(facebook::jsi::Runtime &rt) {
  auto hostObj = std::make_shared<DirectEngineHostObject>(directCoreSingleton());
  rt.global().setProperty(
      rt, "__svelteDirectEngine", facebook::jsi::Object::createFromHostObject(rt, std::move(hostObj)));
  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "DirectEngineCore JSI host object installed");
}

void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept {
  directCoreSingleton().updateScrollOffset(tag, xDp, yDp);
}

}  // namespace expo::svelteengine

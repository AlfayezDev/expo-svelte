// Android JSI / JNI Bridge for `DirectEngineCore` (`DirectEngineJsi.cpp`).
//
// Architectural laws enforced here:
//   - Law 1: Every Yoga / DirectEngineCore entry wraps calls in `try { ... } catch (const std::exception&)`
//            so Yoga's `assertFatal` (`std::logic_error`) never aborts across JSI/JNI.
//   - Law 2: Single-owner JS-thread confinement for `DirectEngineCore`; Main thread ONLY writes
//            leaf-locked `updateDirectScrollOffset` (lock level 0) or emits `dispatchDirectEvent` via JNI.
//   - Law 3: Process-global `DirectEngineCore` keeps generational `NodeArena` handles monotonic across HMR.

#include "DirectEngineJsi.h"
#include "DirectEngineCore.h"

#include <android/log.h>
#include <fbjni/fbjni.h>
#include <folly/json.h>
#include <jsi/jsi.h>

#include <cmath>
#include <cstdint>
#include <cstring>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace expo::svelteengine {

namespace {

constexpr const char *kDirectTag = "SvelteDirectEngine";

using namespace facebook;
using namespace facebook::jni;
using namespace expo::sveltecore;

struct JTextLayouts : jni::JavaClass<JTextLayouts> {
  static constexpr auto kJavaDescriptor = "Lexpo/modules/svelteengine/TextLayouts;";
};

// Thread-safe JNI measurer routing Yoga `kText` measurement to `TextLayouts.measureDirect(...)`
// (which populates `TextLayouts.cache` for O(1) measure == draw `StaticLayout` reuse on Android).
class AndroidHostMeasurer final : public HostMeasurer {
 public:
  MeasureResult measureText(
      const ParagraphSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale,
      bool rtl) override {
    if (spec.fragments.empty()) return {0.f, 0.f, -1};
    const float safeDensity = (std::isfinite(density) && density > 0.f) ? density : 1.f;
    try {
      static const auto cls = JTextLayouts::javaClassStatic();
      static const auto fn = cls->getStaticMethod<jfloatArray(
          jni::alias_ref<jni::JArrayClass<jni::JString>>,
          jni::alias_ref<jfloatArray>,
          jni::alias_ref<jintArray>,
          jni::alias_ref<jintArray>,
          jni::alias_ref<jbooleanArray>,
          jni::alias_ref<jni::JArrayClass<jni::JString>>,
          jni::alias_ref<jfloatArray>,
          jni::alias_ref<jfloatArray>,
          jni::alias_ref<jintArray>,
          jni::alias_ref<jintArray>,
          jint,
          jint,
          jint,
          jint,
          jboolean,
          jint,
          jboolean,
          jfloat,
          jint,
          jboolean,
          jfloat,
          jint,
          jfloat,
          jint,
          jfloat)>("measureDirect");

      const size_t n = spec.fragments.size();
      auto jTexts = jni::JArrayClass<jni::JString>::newArray(n);
      auto jFamilies = jni::JArrayClass<jni::JString>::newArray(n);
      std::vector<jfloat> sizesPx(n), letterSpacingsPx(n), lineHeightsPx(n);
      std::vector<jint> colors(n), weights(n), flags(n), transforms(n);
      std::vector<jboolean> italics(n);

      for (size_t i = 0; i < n; ++i) {
        const auto &f = spec.fragments[i];
        const float mult = DeterministicHostMeasurer::effectiveFontScale(
            fontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
        jTexts->setElement(i, *jni::make_jstring(f.text));
        if (!f.fontFamily.empty()) {
          jFamilies->setElement(i, *jni::make_jstring(f.fontFamily));
        }
        sizesPx[i] = f.fontSizeDp * mult * safeDensity;
        colors[i] = f.color;
        weights[i] = f.fontWeight;
        italics[i] = f.italic ? JNI_TRUE : JNI_FALSE;
        letterSpacingsPx[i] = f.letterSpacingDp * mult * safeDensity;
        lineHeightsPx[i] = f.lineHeightDp * mult * safeDensity;
        flags[i] = f.flags;
        transforms[i] = f.transform;
      }

      auto jSizes = jni::JArrayFloat::newArray(n);
      jSizes->setRegion(0, n, sizesPx.data());
      auto jColors = jni::JArrayInt::newArray(n);
      jColors->setRegion(0, n, colors.data());
      auto jWeights = jni::JArrayInt::newArray(n);
      jWeights->setRegion(0, n, weights.data());
      auto jItalics = jni::JArrayBoolean::newArray(n);
      jItalics->setRegion(0, n, italics.data());
      auto jLetters = jni::JArrayFloat::newArray(n);
      jLetters->setRegion(0, n, letterSpacingsPx.data());
      auto jLineHeights = jni::JArrayFloat::newArray(n);
      jLineHeights->setRegion(0, n, lineHeightsPx.data());
      auto jFlags = jni::JArrayInt::newArray(n);
      jFlags->setRegion(0, n, flags.data());
      auto jTransforms = jni::JArrayInt::newArray(n);
      jTransforms->setRegion(0, n, transforms.data());

      const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
      const float widthPx = std::isfinite(widthDp) ? widthDp * safeDensity : 0.f;
      const float heightPx = std::isfinite(heightDp) ? heightDp * safeDensity : 0.f;

      auto resArr = fn(
          cls,
          jTexts,
          jSizes,
          jColors,
          jWeights,
          jItalics,
          jFamilies,
          jLetters,
          jLineHeights,
          jFlags,
          jTransforms,
          spec.alignment,
          spec.maxLines,
          spec.ellipsize,
          spec.breakStrategy,
          spec.includeFontPadding ? JNI_TRUE : JNI_FALSE,
          spec.hyphenation,
          spec.adjustsFontSizeToFit ? JNI_TRUE : JNI_FALSE,
          spec.minimumFontSizePx,
          spec.textAlignVertical,
          effectiveRtl ? JNI_TRUE : JNI_FALSE,
          widthPx,
          static_cast<jint>(widthMode),
          heightPx,
          static_cast<jint>(heightMode),
          safeDensity);

      if (resArr && resArr->size() >= 2) {
        jfloat out[2] = {0.f, 0.f};
        resArr->getRegion(0, 2, out);
        return {out[0], out[1], -1};
      }
    } catch (const std::exception &ex) {
      __android_log_print(ANDROID_LOG_WARN, kDirectTag, "measureText JNI fallback: %s", ex.what());
    }
    return fallback_.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, fontScale, rtl);
  }

  MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) override {
    return fallback_.measureInput(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale);
  }

  MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override {
    return fallback_.measureIntrinsicView(kind, styleCode, density);
  }

  MeasureResult measureForeign(
      int32_t slotTag,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) override {
    return fallback_.measureForeign(slotTag, widthDp, widthMode, heightDp, heightMode);
  }

 private:
  DeterministicHostMeasurer fallback_{};
};

AndroidHostMeasurer &androidMeasurerSingleton() {
  static auto *measurer = new AndroidHostMeasurer();
  return *measurer;
}

// Process-global JS-thread-confined core so HMR reloads never reset `NodeArena` generations (Law 3).
DirectEngineCore &directCoreSingleton() {
  static auto *instance = new DirectEngineCore(&androidMeasurerSingleton());
  return *instance;
}

std::mutex gManagerMutex;
jni::global_ref<JMountingManager::javaobject> gMountingManager;

jni::global_ref<JMountingManager::javaobject> currentMountingManager() {
  std::lock_guard<std::mutex> lock(gManagerMutex);
  return gMountingManager;
}

// Reads a TypedArray (`Int32Array`/`Uint32Array`), raw `ArrayBuffer`, or plain JS `Array` of 32-bit integers.
template <typename T>
bool readWordArray(jsi::Runtime &rt, const jsi::Value &val, std::vector<T> &out) {
  static_assert(sizeof(T) == 4);
  if (!val.isObject()) return false;
  auto obj = val.asObject(rt);
  if (obj.isArrayBuffer(rt)) {
    auto ab = obj.getArrayBuffer(rt);
    const size_t n = ab.size(rt) / sizeof(T);
    out.resize(n);
    if (n > 0) std::memcpy(out.data(), ab.data(rt), n * sizeof(T));
    return true;
  }
  if (obj.isArray(rt)) {
    auto arr = obj.asArray(rt);
    const size_t n = arr.size(rt);
    out.resize(n);
    for (size_t i = 0; i < n; ++i) {
      out[i] = static_cast<T>(arr.getValueAtIndex(rt, i).asNumber());
    }
    return true;
  }
  // TypedArray view (`Int32Array`, `Uint32Array`, etc.): read `.buffer` slice at `[byteOffset, byteOffset + byteLength)`.
  if (obj.hasProperty(rt, "buffer") && obj.hasProperty(rt, "byteLength")) {
    auto bufVal = obj.getProperty(rt, "buffer");
    if (bufVal.isObject()) {
      auto bufObj = bufVal.asObject(rt);
      if (bufObj.isArrayBuffer(rt)) {
        auto ab = bufObj.getArrayBuffer(rt);
        const size_t byteOffset = obj.hasProperty(rt, "byteOffset")
            ? static_cast<size_t>(obj.getProperty(rt, "byteOffset").asNumber())
            : 0;
        const size_t byteLength = static_cast<size_t>(obj.getProperty(rt, "byteLength").asNumber());
        const size_t abSize = ab.size(rt);
        if (byteOffset <= abSize && byteLength <= abSize - byteOffset) {
          const size_t n = byteLength / sizeof(T);
          out.resize(n);
          if (n > 0) std::memcpy(out.data(), ab.data(rt) + byteOffset, n * sizeof(T));
          return true;
        }
      }
    }
  }
  return false;
}

bool readStringArray(jsi::Runtime &rt, const jsi::Value &val, std::vector<std::string> &out) {
  if (!val.isObject()) return false;
  auto obj = val.asObject(rt);
  if (!obj.isArray(rt)) return false;
  auto arr = obj.asArray(rt);
  const size_t n = arr.size(rt);
  out.clear();
  out.reserve(n);
  for (size_t i = 0; i < n; ++i) {
    out.push_back(arr.getValueAtIndex(rt, i).asString(rt).utf8(rt));
  }
  return true;
}

void submitOutBatchToKotlin(const jni::global_ref<JMountingManager::javaobject> &mgr, const OutBatch &batch) {
  if (!mgr || batch.ops.empty()) return;
  static const auto onTx = JMountingManager::javaClassStatic()->getMethod<void(
      jint,
      jni::alias_ref<jintArray>,
      jni::alias_ref<jni::JArrayClass<jni::JString>>,
      jni::alias_ref<jni::JArrayClass<jni::JObject>>)>("onTransaction");

  auto jOps = jni::JArrayInt::newArray(batch.ops.size());
  jOps->setRegion(0, batch.ops.size(), batch.ops.data());

  auto jStrings = jni::JArrayClass<jni::JString>::newArray(batch.strings.size());
  for (size_t i = 0; i < batch.strings.size(); ++i) {
    jStrings->setElement(i, *jni::make_jstring(batch.strings[i]));
  }

  auto jObjects = jni::JArrayClass<jni::JObject>::newArray(0);
  onTx(mgr, batch.surfaceId, jOps, jStrings, jObjects);
}

std::vector<uint16_t> drainKotlinReclaimedSlots(const jni::global_ref<JMountingManager::javaobject> &mgr) {
  std::vector<uint16_t> out;
  if (!mgr) return out;
  static const auto drainFn =
      JMountingManager::javaClassStatic()->getMethod<jintArray()>("drainReclaimedDirectSlots");
  auto arr = drainFn(mgr);
  if (!arr || arr->size() == 0) return out;
  const size_t n = arr->size();
  std::vector<jint> raw(n);
  arr->getRegion(0, n, raw.data());
  out.reserve(n);
  for (jint s : raw) {
    if (s >= 0 && s < static_cast<jint>(kMaxSlots)) {
      out.push_back(static_cast<uint16_t>(s));
    }
  }
  return out;
}

class DirectEngineHostObject final : public jsi::HostObject {
 public:
  explicit DirectEngineHostObject(DirectEngineCore &core) : core_(core) {}

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string prop = name.utf8(rt);

    if (prop == "loadStyleAtomPool") {
      return jsi::Function::createFromHostFunction(
          rt, name, 5,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 5) return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
            try {
              std::vector<int32_t> ops;
              std::vector<uint32_t> offsets, lengths, metas;
              std::vector<std::string> strings;
              if (!readWordArray(runtime, args[0], ops) ||
                  !readWordArray(runtime, args[1], offsets) ||
                  !readWordArray(runtime, args[2], lengths) ||
                  !readWordArray(runtime, args[3], metas) ||
                  !readStringArray(runtime, args[4], strings)) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              if (offsets.size() != lengths.size() || offsets.size() != metas.size()) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              const CoreStatus st = core_.atomPool().load(
                  ops.data(), static_cast<uint32_t>(ops.size()),
                  offsets.data(), lengths.data(), metas.data(),
                  static_cast<uint32_t>(offsets.size()),
                  strings.data(), static_cast<uint32_t>(strings.size()));
              return jsi::Value(static_cast<int>(st));
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "loadStyleAtomPool exception: %s", ex.what());
              return jsi::Value(static_cast<int>(CoreStatus::LayoutException));
            }
          });
    }

    if (prop == "submitBatch") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            auto makeErr = [&](CoreStatus st) {
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "status", static_cast<int>(st));
              return obj;
            };
            if (count < 2) return makeErr(CoreStatus::TruncatedCommand);
            try {
              std::vector<int32_t> cmds;
              std::vector<std::string> strs;
              if (!readWordArray(runtime, args[0], cmds) || !readStringArray(runtime, args[1], strs)) {
                return makeErr(CoreStatus::TruncatedCommand);
              }

              OutBatch batch;
              const CoreStatus st = core_.execCommands(
                  cmds.data(), static_cast<uint32_t>(cmds.size()),
                  strs.data(), static_cast<uint32_t>(strs.size()),
                  &batch);

              auto mgr = currentMountingManager();
              if (st == CoreStatus::Ok && !batch.ops.empty()) {
                submitOutBatchToKotlin(mgr, batch);
              }

              // Drain Kotlin-confirmed deleted/exited slots and reclaim them in C++ NodeArena before returning to JS.
              auto reclaimed = drainKotlinReclaimedSlots(mgr);
              if (!reclaimed.empty()) {
                (void)core_.reclaimSlots(reclaimed.data(), static_cast<uint32_t>(reclaimed.size()));
              }

              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(st));
              result.setProperty(runtime, "opCount", static_cast<int>(batch.ops.size()));

              if (!reclaimed.empty()) {
                auto recArr = jsi::Array(runtime, reclaimed.size());
                for (size_t i = 0; i < reclaimed.size(); ++i) {
                  recArr.setValueAtIndex(runtime, i, static_cast<int>(reclaimed[i]));
                }
                result.setProperty(runtime, "reclaimedSlots", std::move(recArr));
              }

              if (!batch.foreignFrames.empty()) {
                auto ffArr = jsi::Array(runtime, batch.foreignFrames.size());
                for (size_t i = 0; i < batch.foreignFrames.size(); ++i) {
                  const auto &ff = batch.foreignFrames[i];
                  auto item = jsi::Object(runtime);
                  item.setProperty(runtime, "slotTag", ff.slotTag);
                  item.setProperty(runtime, "widthPx", ff.widthPx);
                  item.setProperty(runtime, "heightPx", ff.heightPx);
                  item.setProperty(runtime, "widthDp", static_cast<double>(ff.widthDp));
                  item.setProperty(runtime, "heightDp", static_cast<double>(ff.heightDp));
                  ffArr.setValueAtIndex(runtime, i, std::move(item));
                }
                result.setProperty(runtime, "foreignFrames", std::move(ffArr));
              }

              return result;
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "submitBatch exception: %s", ex.what());
              return makeErr(CoreStatus::LayoutException);
            }
          });
    }

    if (prop == "getBoundingClientRect" || prop == "getLayoutFrame") {
      const bool frameOnly = (prop == "getLayoutFrame");
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this, frameOnly](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            try {
              const int32_t tag = static_cast<int32_t>(args[0].asNumber());
              LayoutRect r{};
              bool ok = false;
              if (frameOnly) {
                ok = core_.getLayoutFrame(tag, r);
              } else {
                const bool includeTransform = count >= 2 && args[1].isBool() ? args[1].getBool() : true;
                ok = core_.getBoundingClientRect(tag, includeTransform, r);
              }
              if (!ok) return jsi::Value::null();
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "x", static_cast<double>(r.x));
              obj.setProperty(runtime, "y", static_cast<double>(r.y));
              obj.setProperty(runtime, "width", static_cast<double>(r.width));
              obj.setProperty(runtime, "height", static_cast<double>(r.height));
              return obj;
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "layout readback exception: %s", ex.what());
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

void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager) {
  {
    std::lock_guard<std::mutex> lock(gManagerMutex);
    gMountingManager = std::move(mountingManager);
  }
  auto hostObj = std::make_shared<DirectEngineHostObject>(directCoreSingleton());
  rt.global().setProperty(
      rt, "__svelteDirectEngine", facebook::jsi::Object::createFromHostObject(rt, std::move(hostObj)));
  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "DirectEngineCore JSI host object installed (TextLayouts + MountingManager wired)");
}

void detachDirectEngineMountingManager() noexcept {
  std::lock_guard<std::mutex> lock(gManagerMutex);
  gMountingManager.reset();
}

bool isDirectTag(int32_t tag) noexcept {
  return expo::sveltecore::isDirectTag(tag);
}

void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept {
  directCoreSingleton().updateScrollOffset(tag, xDp, yDp);
}

void dispatchDirectEvent(int32_t tag, const char *eventName, const folly::dynamic &payload) {
  auto mgr = currentMountingManager();
  if (!mgr || !eventName) return;
  try {
    static const auto onEv = JMountingManager::javaClassStatic()->getMethod<void(
        jint, jni::alias_ref<jni::JString>, jni::alias_ref<jni::JString>)>("onDirectEvent");
    const std::string json = folly::toJson(payload);
    onEv(mgr, tag, jni::make_jstring(eventName), jni::make_jstring(json));
  } catch (const std::exception &ex) {
    __android_log_print(ANDROID_LOG_WARN, kDirectTag, "dispatchDirectEvent(%s) failed: %s", eventName, ex.what());
  }
}

}  // namespace expo::svelteengine

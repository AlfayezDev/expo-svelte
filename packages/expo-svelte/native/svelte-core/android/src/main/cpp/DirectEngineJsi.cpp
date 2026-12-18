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

// Thread-safe JNI measurer routing Yoga `kText` measurement to `TextLayouts.measureDirectSingle(...)`
// (zero-array scalar fast path for single-fragment text) or `measureDirect(...)` (multi-fragment),
// with a 256-slot C++ direct-mapped cache eliminating duplicate Yoga flex double-measurement JNI calls.
class AndroidHostMeasurer final : public HostMeasurer {
 public:
  void beginBatch() noexcept {
    nextPreparedHandle_ = 0;
    hasPrepared_ = false;
  }

  bool hasPrepared() const noexcept { return hasPrepared_; }

  void clearPreparedOnKotlin() noexcept {
    if (!hasPrepared_) return;
    hasPrepared_ = false;
    nextPreparedHandle_ = 0;
    try {
      static const auto cls = JTextLayouts::javaClassStatic();
      static const auto clearFn = cls->getStaticMethod<void()>("clearDirectPreparedBatch");
      clearFn(cls);
    } catch (...) {
    }
  }

  jni::local_ref<jni::JArrayClass<jni::JObject>> takePreparedOnKotlin(const std::vector<int32_t> &handles) {
    hasPrepared_ = false;
    nextPreparedHandle_ = 0;
    if (handles.empty()) {
      clearPreparedOnKotlin();
      return jni::JArrayClass<jni::JObject>::newArray(0);
    }
    static const auto cls = JTextLayouts::javaClassStatic();
    static const auto takeFn = cls->getStaticMethod<
        jni::JArrayClass<jni::JObject>(jni::alias_ref<jintArray>)>("takeDirectPreparedBatch");
    auto jHandles = jni::JArrayInt::newArray(handles.size());
    jHandles->setRegion(0, handles.size(), handles.data());
    return takeFn(cls, jHandles);
  }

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
    const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
    const float widthPx = std::isfinite(widthDp) ? widthDp * safeDensity : 0.f;
    const float heightPx = std::isfinite(heightDp) ? heightDp * safeDensity : 0.f;

    // Fast scalar JNI path + C++ cache for single-fragment plain text (99% of mobile text nodes).
    if (spec.fragments.size() == 1) {
      const auto &f = spec.fragments[0];
      if (f.text.empty()) return {0.f, 0.f, -1};
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          fontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
      const float sizePx = f.fontSizeDp * mult * safeDensity;
      const float letterPx = f.letterSpacingDp * mult * safeDensity;
      const float linePx = f.lineHeightDp * mult * safeDensity;

      // Invalidate C++ cache if density/fontScale changed globally.
      if (cachedDensity_ != safeDensity || cachedFontScale_ != fontScale) {
        for (auto &e : singleCache_) e.valid = false;
        cachedDensity_ = safeDensity;
        cachedFontScale_ = fontScale;
      }

      const uint64_t h = hashSingleKey(
          f.text, f.fontFamily, sizePx, f.fontWeight, f.italic, letterPx, linePx,
          f.flags, f.transform, spec.alignment, spec.maxLines, spec.ellipsize,
          spec.breakStrategy, spec.includeFontPadding, spec.hyphenation,
          spec.adjustsFontSizeToFit, spec.minimumFontSizePx, spec.textAlignVertical,
          effectiveRtl, widthPx, static_cast<int32_t>(widthMode), heightPx, static_cast<int32_t>(heightMode));
      auto &slot = singleCache_[h & (kSingleCacheSize - 1)];
      if (slot.valid && slot.hash == h &&
          slot.widthMode == static_cast<int32_t>(widthMode) &&
          slot.heightMode == static_cast<int32_t>(heightMode) &&
          slot.widthPx == widthPx && slot.heightPx == heightPx &&
          slot.sizePx == sizePx && slot.fontWeight == f.fontWeight &&
          slot.italic == f.italic && slot.rtl == effectiveRtl &&
          slot.maxLines == spec.maxLines && slot.text == f.text &&
          slot.fontFamily == f.fontFamily) {
        return {slot.outW, slot.outH, -1};
      }

      try {
        static const auto cls = JTextLayouts::javaClassStatic();
        static const auto fnSingle = cls->getStaticMethod<jlong(
            jni::alias_ref<jni::JString>,
            jfloat,
            jint,
            jint,
            jboolean,
            jni::alias_ref<jni::JString>,
            jfloat,
            jfloat,
            jint,
            jint,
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
            jfloat,
            jint)>("measureDirectSingle");

        const int32_t batchHandle = (spec.textAlignVertical == 0 && !spec.adjustsFontSizeToFit)
            ? nextPreparedHandle_++
            : -1;
        if (batchHandle >= 0) hasPrepared_ = true;

        auto jText = jni::make_jstring(f.text);
        auto jFam = f.fontFamily.empty() ? jni::local_ref<jni::JString>{} : jni::make_jstring(f.fontFamily);
        const jlong packed = fnSingle(
            cls,
            jText,
            sizePx,
            f.color,
            f.fontWeight,
            f.italic ? JNI_TRUE : JNI_FALSE,
            jFam,
            letterPx,
            linePx,
            f.flags,
            f.transform,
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
            safeDensity,
            batchHandle);
        const uint32_t wBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) >> 32);
        const uint32_t hBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) & 0xFFFFFFFFULL);
        float outW = 0.f;
        float outH = 0.f;
        std::memcpy(&outW, &wBits, sizeof(float));
        std::memcpy(&outH, &hBits, sizeof(float));

        slot.valid = true;
        slot.hash = h;
        slot.widthMode = static_cast<int32_t>(widthMode);
        slot.heightMode = static_cast<int32_t>(heightMode);
        slot.widthPx = widthPx;
        slot.heightPx = heightPx;
        slot.sizePx = sizePx;
        slot.fontWeight = f.fontWeight;
        slot.italic = f.italic;
        slot.rtl = effectiveRtl;
        slot.maxLines = spec.maxLines;
        slot.text = f.text;
        slot.fontFamily = f.fontFamily;
        slot.outW = outW;
        slot.outH = outH;
        return {outW, outH, batchHandle};
      } catch (const std::exception &ex) {
        __android_log_print(ANDROID_LOG_WARN, kDirectTag, "measureDirectSingle JNI fallback: %s", ex.what());
        return fallback_.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, fontScale, rtl);
      }
    }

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
  static constexpr size_t kSingleCacheSize = 256;
  static_assert((kSingleCacheSize & (kSingleCacheSize - 1)) == 0);

  struct SingleCacheEntry {
    bool valid = false;
    uint64_t hash = 0;
    int32_t widthMode = 0;
    int32_t heightMode = 0;
    float widthPx = 0.f;
    float heightPx = 0.f;
    float sizePx = 0.f;
    int32_t fontWeight = 0;
    bool italic = false;
    bool rtl = false;
    int32_t maxLines = 0;
    std::string text;
    std::string fontFamily;
    float outW = 0.f;
    float outH = 0.f;
  };

  static uint64_t fnvMix(uint64_t h, uint64_t v) noexcept {
    h ^= v;
    return h * 1099511628211ULL;
  }

  static uint32_t fbits(float v) noexcept {
    uint32_t b = 0;
    std::memcpy(&b, &v, sizeof(float));
    return b;
  }

  static uint64_t hashSingleKey(
      const std::string &text,
      const std::string &fam,
      float sizePx,
      int32_t weight,
      bool italic,
      float letterPx,
      float linePx,
      int32_t flags,
      int32_t transform,
      int32_t align,
      int32_t maxLines,
      int32_t ellipsize,
      int32_t breakStrategy,
      bool includeFontPadding,
      int32_t hyphenation,
      bool fit,
      float minFontSizePx,
      int32_t vAlign,
      bool rtl,
      float widthPx,
      int32_t widthMode,
      float heightPx,
      int32_t heightMode) noexcept {
    uint64_t h = 14695981039346656037ULL;
    for (unsigned char c : text) h = fnvMix(h, c);
    h = fnvMix(h, 0xff);
    for (unsigned char c : fam) h = fnvMix(h, c);
    h = fnvMix(h, fbits(sizePx));
    h = fnvMix(h, static_cast<uint32_t>(weight));
    h = fnvMix(h, italic ? 1 : 0);
    h = fnvMix(h, fbits(letterPx));
    h = fnvMix(h, fbits(linePx));
    h = fnvMix(h, static_cast<uint32_t>(flags));
    h = fnvMix(h, static_cast<uint32_t>(transform));
    h = fnvMix(h, static_cast<uint32_t>(align));
    h = fnvMix(h, static_cast<uint32_t>(maxLines));
    h = fnvMix(h, static_cast<uint32_t>(ellipsize));
    h = fnvMix(h, static_cast<uint32_t>(breakStrategy));
    h = fnvMix(h, includeFontPadding ? 1 : 0);
    h = fnvMix(h, static_cast<uint32_t>(hyphenation));
    h = fnvMix(h, fit ? 1 : 0);
    h = fnvMix(h, fbits(minFontSizePx));
    h = fnvMix(h, static_cast<uint32_t>(vAlign));
    h = fnvMix(h, rtl ? 1 : 0);
    h = fnvMix(h, fbits(widthPx));
    h = fnvMix(h, static_cast<uint32_t>(widthMode));
    h = fnvMix(h, fbits(heightPx));
    h = fnvMix(h, static_cast<uint32_t>(heightMode));
    return h;
  }

  SingleCacheEntry singleCache_[kSingleCacheSize]{};
  float cachedDensity_ = -1.f;
  float cachedFontScale_ = -1.f;
  int32_t nextPreparedHandle_ = 0;
  bool hasPrepared_ = false;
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

  jni::local_ref<jni::JArrayClass<jni::JObject>> jObjects;
  if (batch.preparedObjects.empty()) {
    if (androidMeasurerSingleton().hasPrepared()) {
      androidMeasurerSingleton().clearPreparedOnKotlin();
    }
    jObjects = jni::JArrayClass<jni::JObject>::newArray(0);
  } else {
    jObjects = androidMeasurerSingleton().takePreparedOnKotlin(batch.preparedObjects);
  }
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
              // Zero-copy pointer slice for TypedArray/ArrayBuffer when aligned, falling back to `scratchCmds_`.
              const int32_t *cmdPtr = nullptr;
              uint32_t cmdCount = 0;
              bool zeroCopy = false;
              if (args[0].isObject()) {
                auto obj = args[0].asObject(runtime);
                if (obj.isArrayBuffer(runtime)) {
                  auto ab = obj.getArrayBuffer(runtime);
                  cmdPtr = reinterpret_cast<const int32_t *>(ab.data(runtime));
                  cmdCount = static_cast<uint32_t>(ab.size(runtime) / sizeof(int32_t));
                  zeroCopy = true;
                } else if (obj.hasProperty(runtime, "buffer") && obj.hasProperty(runtime, "byteLength")) {
                  auto bufVal = obj.getProperty(runtime, "buffer");
                  if (bufVal.isObject()) {
                    auto bufObj = bufVal.asObject(runtime);
                    if (bufObj.isArrayBuffer(runtime)) {
                      auto ab = bufObj.getArrayBuffer(runtime);
                      const size_t byteOffset = obj.hasProperty(runtime, "byteOffset")
                          ? static_cast<size_t>(obj.getProperty(runtime, "byteOffset").asNumber())
                          : 0;
                      const size_t byteLength = static_cast<size_t>(obj.getProperty(runtime, "byteLength").asNumber());
                      const size_t abSize = ab.size(runtime);
                      if ((byteOffset & 3u) == 0 && byteOffset <= abSize && byteLength <= abSize - byteOffset) {
                        cmdPtr = reinterpret_cast<const int32_t *>(ab.data(runtime) + byteOffset);
                        cmdCount = static_cast<uint32_t>(byteLength / sizeof(int32_t));
                        zeroCopy = true;
                      }
                    }
                  }
                }
              }
              if (!zeroCopy) {
                if (!readWordArray(runtime, args[0], scratchCmds_)) {
                  return makeErr(CoreStatus::TruncatedCommand);
                }
                cmdPtr = scratchCmds_.data();
                cmdCount = static_cast<uint32_t>(scratchCmds_.size());
              }
              if (!readStringArray(runtime, args[1], scratchStrings_)) {
                return makeErr(CoreStatus::TruncatedCommand);
              }

              scratchOutBatch_.clear();
              androidMeasurerSingleton().beginBatch();
              const CoreStatus st = core_.execCommands(
                  cmdPtr, cmdCount,
                  scratchStrings_.data(), static_cast<uint32_t>(scratchStrings_.size()),
                  &scratchOutBatch_);

              auto mgr = currentMountingManager();
              if (st == CoreStatus::Ok && !scratchOutBatch_.ops.empty()) {
                submitOutBatchToKotlin(mgr, scratchOutBatch_);
              } else if (androidMeasurerSingleton().hasPrepared()) {
                androidMeasurerSingleton().clearPreparedOnKotlin();
              }

              // Drain Kotlin-confirmed deleted/exited slots ONLY when pending reclaims exist (0 JNI cost on mount/update!).
              std::vector<uint16_t> reclaimed;
              if (core_.arena().pendingReclaimCount() > 0) {
                reclaimed = drainKotlinReclaimedSlots(mgr);
                if (!reclaimed.empty()) {
                  (void)core_.reclaimSlots(reclaimed.data(), static_cast<uint32_t>(reclaimed.size()));
                }
              }

              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(st));
              result.setProperty(runtime, "opCount", static_cast<int>(scratchOutBatch_.ops.size()));

              if (!reclaimed.empty()) {
                auto recArr = jsi::Array(runtime, reclaimed.size());
                for (size_t i = 0; i < reclaimed.size(); ++i) {
                  recArr.setValueAtIndex(runtime, i, static_cast<int>(reclaimed[i]));
                }
                result.setProperty(runtime, "reclaimedSlots", std::move(recArr));
              }

              if (!scratchOutBatch_.foreignFrames.empty()) {
                auto ffArr = jsi::Array(runtime, scratchOutBatch_.foreignFrames.size());
                for (size_t i = 0; i < scratchOutBatch_.foreignFrames.size(); ++i) {
                  const auto &ff = scratchOutBatch_.foreignFrames[i];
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
              androidMeasurerSingleton().clearPreparedOnKotlin();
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
  std::vector<int32_t> scratchCmds_;
  std::vector<std::string> scratchStrings_;
  OutBatch scratchOutBatch_;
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

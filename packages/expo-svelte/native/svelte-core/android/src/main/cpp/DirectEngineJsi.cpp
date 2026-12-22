// Android JSI / JNI Bridge for `DirectEngineCore`.
//
// Invariants:
//   - Every Yoga / DirectEngineCore entry catches `std::exception` so Yoga's `assertFatal`
//     never aborts across JSI/JNI.
//   - `DirectEngineCore` is confined to the JS thread; the Main thread only writes leaf-locked
//     `updateDirectScrollOffset` (lock level 0) or pushes to `DirectEventRing` (`onDirectWake`).
//   - Process-global `DirectEngineCore` keeps generational `NodeArena` handles monotonic across HMR.

#include "DirectEngineJsi.h"
#include "DirectEngineCore.h"
#include "DirectEventRing.h"
#include "DirectJsiPayloads.h"

#include <android/log.h>
#include <fbjni/fbjni.h>
#include <jsi/jsi.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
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
using expo::sveltecore::jsi_bridge::buildDirectPayloadJsi;
using expo::sveltecore::jsi_bridge::eventNameForKind;
using expo::sveltecore::jsi_bridge::readStringArray;
using expo::sveltecore::jsi_bridge::readWordArray;
using expo::sveltecore::jsi_bridge::tryBorrowInt32Slice;

struct JTextLayouts : jni::JavaClass<JTextLayouts> {
  static constexpr auto kJavaDescriptor = "Lexpo/modules/svelteengine/TextLayouts;";
};

inline void unpackFloatPair(jlong packed, float &outW, float &outH) noexcept {
  const uint32_t wBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) >> 32);
  const uint32_t hBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) & 0xFFFFFFFFULL);
  std::memcpy(&outW, &wBits, sizeof(float));
  std::memcpy(&outH, &hBits, sizeof(float));
}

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
    } catch (const std::exception &ex) {
      __android_log_print(ANDROID_LOG_WARN, kDirectTag, "clearDirectPreparedBatch failed: %s", ex.what());
    } catch (...) {
      __android_log_print(ANDROID_LOG_WARN, kDirectTag, "clearDirectPreparedBatch failed with unknown exception");
    }
  }

  jni::local_ref<jni::JArrayClass<jni::JObject>> takePreparedOnKotlin(const std::vector<int32_t> &handles) {
    if (handles.empty()) {
      clearPreparedOnKotlin();
      return jni::JArrayClass<jni::JObject>::newArray(0);
    }
    hasPrepared_ = false;
    nextPreparedHandle_ = 0;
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

    // Fast scalar JNI path + C++ cache for single-fragment plain text.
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
          slot.maxLines == spec.maxLines && slot.align == spec.alignment &&
          slot.ellipsize == spec.ellipsize && slot.includeFontPadding == spec.includeFontPadding &&
          slot.flags == f.flags && slot.transform == f.transform &&
          slot.letterPxBits == fbits(letterPx) && slot.linePxBits == fbits(linePx) &&
          slot.text == f.text && slot.fontFamily == f.fontFamily) {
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
        float outW = 0.f;
        float outH = 0.f;
        unpackFloatPair(packed, outW, outH);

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
        slot.align = spec.alignment;
        slot.ellipsize = spec.ellipsize;
        slot.includeFontPadding = spec.includeFontPadding;
        slot.flags = f.flags;
        slot.transform = f.transform;
        slot.letterPxBits = fbits(letterPx);
        slot.linePxBits = fbits(linePx);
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
    const float safeDensity = (std::isfinite(density) && density > 0.f) ? density : 1.f;
    const float mult = DeterministicHostMeasurer::effectiveFontScale(
        fontScale, spec.allowFontScaling, spec.maxFontSizeMultiplier);
    const float sizePx = (spec.fontSizeDp > 0.f ? spec.fontSizeDp : 14.f) * mult * safeDensity;
    const float linePx = spec.lineHeightDp > 0.f ? spec.lineHeightDp * mult * safeDensity : 0.f;
    const float widthPx = std::isfinite(widthDp) ? widthDp * safeDensity : 0.f;
    const float heightPx = std::isfinite(heightDp) ? heightDp * safeDensity : 0.f;
    try {
      static const auto cls = JTextLayouts::javaClassStatic();
      static const auto fnInput = cls->getStaticMethod<jlong(
          jni::alias_ref<jni::JString>,
          jni::alias_ref<jni::JString>,
          jfloat,
          jfloat,
          jboolean,
          jboolean,
          jfloat,
          jint,
          jfloat,
          jint,
          jfloat)>("measureInputDirect");
      const jlong packed = fnInput(
          cls,
          jni::make_jstring(spec.text),
          jni::make_jstring(spec.placeholder),
          sizePx,
          linePx,
          spec.multiline ? JNI_TRUE : JNI_FALSE,
          spec.includeFontPadding ? JNI_TRUE : JNI_FALSE,
          widthPx,
          static_cast<jint>(widthMode),
          heightPx,
          static_cast<jint>(heightMode),
          safeDensity);
      float outW = 0.f;
      float outH = 0.f;
      unpackFloatPair(packed, outW, outH);
      return {outW, outH, -1};
    } catch (const std::exception &ex) {
      __android_log_print(ANDROID_LOG_WARN, kDirectTag, "measureInputDirect JNI fallback: %s", ex.what());
      return fallback_.measureInput(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale);
    }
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
    int32_t align = 0;
    int32_t ellipsize = 0;
    bool includeFontPadding = true;
    int32_t flags = 0;
    int32_t transform = 0;
    uint32_t letterPxBits = 0;
    uint32_t linePxBits = 0;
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

// Process-global core guarded by `gCoreMutex` (Level 1; released BEFORE any JNI call to MountingManager).
DirectEngineCore &directCoreSingleton() {
  static auto *instance = new DirectEngineCore(&androidMeasurerSingleton());
  return *instance;
}

std::mutex gCoreMutex;
std::mutex gManagerMutex;
// Leaf lock (level 0): guards `gEventRing` only; never held across JNI or `gCoreMutex`.
std::mutex gEventRingMutex;
DirectEventRing gEventRing;
jni::global_ref<JMountingManager::javaobject> gMountingManager;

jni::global_ref<JMountingManager::javaobject> currentMountingManager() {
  std::lock_guard<std::mutex> lock(gManagerMutex);
  return gMountingManager;
}

void emitDirectWake() noexcept {
  auto mgr = currentMountingManager();
  if (!mgr) return;
  try {
    static const auto onWake = JMountingManager::javaClassStatic()->getMethod<void()>("onDirectWake");
    onWake(mgr);
  } catch (const std::exception &ex) {
    __android_log_print(ANDROID_LOG_WARN, kDirectTag, "onDirectWake failed: %s", ex.what());
  }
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
              CoreStatus st;
              {
                std::lock_guard<std::mutex> lock(gCoreMutex);
                st = core_.atomPool().load(
                    ops.data(), static_cast<uint32_t>(ops.size()),
                    offsets.data(), lengths.data(), metas.data(),
                    static_cast<uint32_t>(offsets.size()),
                    strings.data(), static_cast<uint32_t>(strings.size()));
              }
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
              if (!tryBorrowInt32Slice(runtime, args[0], cmdPtr, cmdCount)) {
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
              CoreStatus st;
              size_t pendingReclaim = 0;
              {
                std::lock_guard<std::mutex> lock(gCoreMutex);
                st = core_.execCommands(
                    cmdPtr, cmdCount,
                    scratchStrings_.data(), static_cast<uint32_t>(scratchStrings_.size()),
                    &scratchOutBatch_);
                pendingReclaim = core_.arena().pendingReclaimCount();
              }

              auto mgr = currentMountingManager();
              if (st == CoreStatus::Ok && !scratchOutBatch_.ops.empty()) {
                submitOutBatchToKotlin(mgr, scratchOutBatch_);
              } else if (androidMeasurerSingleton().hasPrepared()) {
                androidMeasurerSingleton().clearPreparedOnKotlin();
              }

              // Drain Kotlin-confirmed deleted/exited slots only when pending reclaims exist (0 JNI calls on mount/update).
              std::vector<uint16_t> reclaimed;
              if (pendingReclaim > 0) {
                auto candidateReclaimed = drainKotlinReclaimedSlots(mgr);
                if (!candidateReclaimed.empty()) {
                  std::lock_guard<std::mutex> lock(gCoreMutex);
                  core_.reclaimSlotsFiltering(
                      candidateReclaimed.data(),
                      static_cast<uint32_t>(candidateReclaimed.size()),
                      reclaimed);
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
              {
                std::lock_guard<std::mutex> lock(gCoreMutex);
                if (frameOnly) {
                  ok = core_.getLayoutFrame(tag, r);
                } else {
                  const bool includeTransform = count >= 2 && args[1].isBool() ? args[1].getBool() : true;
                  ok = core_.getBoundingClientRect(tag, includeTransform, r);
                }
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

    if (prop == "drainEvents") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            scratchDrainedEvents_.clear();
            scratchDrainedStrings_.clear();
            {
              std::lock_guard<std::mutex> lock(gEventRingMutex);
              gEventRing.drain(scratchDrainedEvents_, scratchDrainedStrings_);
            }
            const size_t n = scratchDrainedEvents_.size();
            auto out = jsi::Array(runtime, n);
            for (size_t i = 0; i < n; ++i) {
              const auto &ev = scratchDrainedEvents_[i];
              auto item = jsi::Object(runtime);
              item.setProperty(runtime, "tag", ev.tag);
              item.setProperty(runtime, "name", jsi::String::createFromAscii(runtime, eventNameForKind(ev.kind)));
              item.setProperty(runtime, "payload", buildDirectPayloadJsi(runtime, ev, scratchDrainedStrings_));
              out.setValueAtIndex(runtime, i, std::move(item));
            }
            return out;
          });
    }

    if (prop == "motionBatch" || prop == "gestureBatch") {
      const bool isMotion = (prop == "motionBatch");
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [isMotion](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 2) return jsi::Value(false);
            auto mgr = currentMountingManager();
            if (!mgr) return jsi::Value(false);
            try {
              std::vector<int32_t> ints;
              std::vector<float> floats;
              if (!readWordArray<int32_t>(runtime, args[0], ints) ||
                  !readWordArray<float>(runtime, args[1], floats)) {
                return jsi::Value(false);
              }
              if (ints.empty()) return jsi::Value(true);
              auto jInts = jni::JArrayInt::newArray(ints.size());
              jInts->setRegion(0, ints.size(), ints.data());
              auto jFloats = jni::JArrayFloat::newArray(floats.size());
              if (!floats.empty()) {
                jFloats->setRegion(0, floats.size(), floats.data());
              }
              if (isMotion) {
                static const auto fn = JMountingManager::javaClassStatic()->getMethod<void(
                    jni::alias_ref<jintArray>, jni::alias_ref<jfloatArray>)>("submitMotionBatch");
                fn(mgr, jInts, jFloats);
              } else {
                static const auto fn = JMountingManager::javaClassStatic()->getMethod<void(
                    jni::alias_ref<jintArray>, jni::alias_ref<jfloatArray>)>("submitGestureBatch");
                fn(mgr, jInts, jFloats);
              }
              return jsi::Value(true);
            } catch (const std::exception &ex) {
              __android_log_print(
                  ANDROID_LOG_WARN,
                  kDirectTag,
                  "%s exception: %s",
                  isMotion ? "motionBatch" : "gestureBatch",
                  ex.what());
              return jsi::Value(false);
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
  std::vector<DirectEventRecord> scratchDrainedEvents_;
  std::vector<std::string> scratchDrainedStrings_;
};

}  // namespace

void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager) {
  {
    std::lock_guard<std::mutex> lock(gManagerMutex);
    gMountingManager = std::move(mountingManager);
  }
  {
    std::lock_guard<std::mutex> lock(gEventRingMutex);
    gEventRing.clearAll();
  }
  // Reset process-global core state so a fresh JS runtime reload (slot 0, gen 1) starts cleanly in lockstep.
  {
    std::lock_guard<std::mutex> lock(gCoreMutex);
    directCoreSingleton().resetAll();
    androidMeasurerSingleton().clearPreparedOnKotlin();
  }
  auto hostObj = std::make_shared<DirectEngineHostObject>(directCoreSingleton());
  rt.global().setProperty(
      rt, "__svelteDirectEngine", facebook::jsi::Object::createFromHostObject(rt, std::move(hostObj)));
  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "DirectEngineCore JSI host object installed (TextLayouts + MountingManager wired)");
}

void attachDirectReanimatedUiRuntime() noexcept {}

void dispatchDirectLayoutAnim(
    int32_t, bool, float, float, float, float, float, float, float, float, float, float) noexcept {}

void detachDirectEngineMountingManager(
    facebook::jni::alias_ref<JMountingManager::javaobject> expected) noexcept {
  bool detached = false;
  {
    std::lock_guard<std::mutex> lock(gManagerMutex);
    if (gMountingManager && (!expected || facebook::jni::Environment::current()->IsSameObject(
                                               gMountingManager.get(), expected.get()))) {
      gMountingManager.reset();
      detached = true;
    }
  }
  if (detached) {
    std::lock_guard<std::mutex> lock(gEventRingMutex);
    gEventRing.clearAll();
  }
}

bool isDirectTag(int32_t tag) noexcept {
  return expo::sveltecore::isDirectTag(tag);
}

void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept {
  directCoreSingleton().updateScrollOffset(tag, xDp, yDp);
}

void pushDirectEvent(const DirectEventRecord &ev, const std::string *strPayload) {
  EventPushOutcome outcome;
  {
    std::lock_guard<std::mutex> lock(gEventRingMutex);
    outcome = gEventRing.push(ev, strPayload);
  }
  if (outcome == EventPushOutcome::EmitWake) {
    emitDirectWake();
  }
}

void dispatchDirectSurfaceConfig(
    int32_t surfaceId,
    float widthDp,
    float heightDp,
    float density,
    float fontScale,
    bool rtl) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::SurfaceConfig;
  rec.tag = surfaceId;
  rec.f[0] = widthDp;
  rec.f[1] = heightDp;
  rec.f[2] = density;
  rec.f[3] = fontScale;
  rec.i0 = rtl ? 1 : 0;
  pushDirectEvent(rec);
}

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
    float velocityY) {
  updateDirectScrollOffset(tag, offsetX, offsetY);
  static constexpr DirectEventKind kKinds[5] = {
      DirectEventKind::Scroll,
      DirectEventKind::ScrollBeginDrag,
      DirectEventKind::ScrollEndDrag,
      DirectEventKind::MomentumScrollBegin,
      DirectEventKind::MomentumScrollEnd,
  };
  DirectEventRecord rec{};
  rec.kind = (kind >= 0 && kind < 5) ? kKinds[kind] : DirectEventKind::Scroll;
  rec.tag = tag;
  rec.f[0] = offsetX;
  rec.f[1] = offsetY;
  rec.f[2] = contentW;
  rec.f[3] = contentH;
  rec.f[4] = containerW;
  rec.f[5] = containerH;
  rec.f[6] = velocityX;
  rec.f[7] = velocityY;
  rec.timestampMs = std::chrono::duration<double, std::milli>(
      std::chrono::steady_clock::now().time_since_epoch()).count();
  pushDirectEvent(rec);
}

void dispatchDirectSwipeEvent(int32_t tag, int32_t eventCode, int32_t side) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::SwipeEvent;
  rec.tag = tag;
  rec.i0 = eventCode;
  rec.i1 = side;
  pushDirectEvent(rec);
}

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
    int32_t totalCount) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::ListRange;
  rec.tag = tag;
  rec.i0 = reqStart;
  rec.i1 = reqEnd;
  rec.i2 = firstVisible;
  rec.i3 = lastVisible;
  const uint32_t clampedCount = totalCount > 0 ? static_cast<uint32_t>(totalCount) : 0u;
  rec.i4 = static_cast<int32_t>((clampedCount << 1) | (isAtEnd ? 1u : 0u));
  rec.f[0] = scrollOffsetDp;
  rec.f[1] = contentExtentDp;
  rec.f[2] = viewportDp;
  rec.f[3] = velocityDpPerSec;
  pushDirectEvent(rec);
}

void updateDirectListItemOffsets(
    const int32_t *tags,
    const float *xDp,
    const float *yDp,
    uint32_t count) noexcept {
  directCoreSingleton().updateListItemOffsets(tags, xDp, yDp, count);
}

void dispatchDirectMotionFinish(int32_t motionId, int32_t seq, bool finished, float value) {
  if (motionId <= 0) return;
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::MotionFinish;
  rec.tag = motionId;
  rec.i0 = seq;
  rec.i1 = finished ? 1 : 0;
  rec.f[0] = value;
  pushDirectEvent(rec);
}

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
    float absY) {
  DirectEventRecord rec{};
  rec.kind = (phase == 2) ? DirectEventKind::GestureUpdate : DirectEventKind::GestureEvent;
  rec.tag = tag;
  rec.i0 = gestureId;
  rec.i1 = phase;
  rec.i2 = stateFlags;
  rec.f[0] = tx;
  rec.f[1] = ty;
  rec.f[2] = vx;
  rec.f[3] = vy;
  rec.f[4] = localX;
  rec.f[5] = localY;
  rec.f[6] = scale;
  rec.f[7] = absY;
  pushDirectEvent(rec);
}

}  // namespace expo::svelteengine

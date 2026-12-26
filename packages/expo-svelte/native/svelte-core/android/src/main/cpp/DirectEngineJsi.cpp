// Android JSI / JNI Bridge for `DirectEngineCore`.
//
// Invariants:
//   - Every Yoga / DirectEngineCore entry catches `std::exception` so Yoga's `assertFatal`
//     never aborts across JSI/JNI.
//   - `DirectEngineCore` is confined to the JS thread; the Main thread only writes leaf-locked
//     `updateDirectScrollOffset` (lock level 0) or pushes to `DirectEventRing` (`onDirectWake`).
//   - Process-global `DirectEngineCore` keeps generational `NodeArena` handles monotonic across HMR.

#include "DirectEngineJsi.h"
#include "DirectEngineBridge.h"
#include "DirectEngineCore.h"
#include "DirectEngineJsiHost.h"
#include "DirectEventRing.h"

#include <android/log.h>
#include <fbjni/fbjni.h>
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

inline void unpackFloatPair(jlong packed, float &outW, float &outH) noexcept {
  const uint32_t wBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) >> 32);
  const uint32_t hBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) & 0xFFFFFFFFULL);
  std::memcpy(&outW, &wBits, sizeof(float));
  std::memcpy(&outH, &hBits, sizeof(float));
}

// Thread-safe JNI measurer routing Yoga `kText` measurement to `TextLayouts.measureDirectSingle(...)`
// (scalar fast path for single-fragment text) or `measureDirect(...)` (multi-fragment),
// backed by a 512-entry 2-way LRU cache to skip duplicate Yoga measurement JNI calls.
class AndroidHostMeasurer final : public HostMeasurer {
 public:
  void beginBatch() noexcept {
    nextPreparedHandle_ = 0;
    hasPrepared_ = false;
  }

  void clearCache() noexcept {
    singleCache_.invalidateAll();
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
    const float minFontPx = std::isnan(spec.minimumFontSizePx)
        ? spec.minimumFontSizePx
        : (spec.minimumFontSizePx * safeDensity);

    // Fast scalar JNI path + shared 512-entry 2-way LRU C++20 `TextMeasureCache` for single-fragment plain text.
    if (spec.fragments.size() == 1) {
      const auto &f = spec.fragments[0];
      if (f.text.empty()) return {0.f, 0.f, -1};
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          fontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
      const float sizePx = f.fontSizeDp * mult * safeDensity;
      const float letterPx = f.letterSpacingDp * mult * safeDensity;
      const float linePx = f.lineHeightDp * mult * safeDensity;

      const TextMeasureKey key = makeSingleTextMeasureKey(
          spec, f, sizePx, letterPx, linePx,
          widthPx, widthMode, heightPx, heightMode,
          safeDensity, fontScale, effectiveRtl, /*categoryToken=*/0, /*includeColors=*/false);
      float cachedW = 0.f;
      float cachedH = 0.f;
      if (singleCache_.lookup(key, cachedW, cachedH)) {
        return {cachedW, cachedH, -1};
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

        const int32_t batchHandle = nextBatchHandle(spec);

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
            f.fontVariant,
            spec.alignment,
            spec.maxLines,
            spec.ellipsize,
            spec.breakStrategy,
            spec.includeFontPadding ? JNI_TRUE : JNI_FALSE,
            spec.hyphenation,
            spec.adjustsFontSizeToFit ? JNI_TRUE : JNI_FALSE,
            minFontPx,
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
        singleCache_.insert(key, outW, outH, -1);
        return {outW, outH, batchHandle};
      } catch (const std::exception &ex) {
        __android_log_print(ANDROID_LOG_WARN, kDirectTag, "measureDirectSingle JNI fallback: %s", ex.what());
        return fallback_.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, fontScale, rtl);
      }
    }

    // Multi-fragment rich <Text>: consult shared 512-entry 2-way LRU cache before allocating JNI arrays,
    // and transfer the built `StaticLayout` back via `batchHandle` so UI-thread `EngineText.rebuild()`
    // reuses it without re-shaping in Minikin.
    thread_local std::string multiKeyScratch;
    bool multiCacheable = false;
    const TextMeasureKey multiKey = makeMultiTextMeasureKey(
        spec,
        widthPx,
        widthMode,
        heightPx,
        heightMode,
        safeDensity,
        fontScale,
        effectiveRtl,
        /*categoryToken=*/0,
        /*includeColors=*/false,
        multiKeyScratch,
        &multiCacheable);
    if (multiCacheable) {
      float cachedW = 0.f;
      float cachedH = 0.f;
      if (singleCache_.lookup(multiKey, cachedW, cachedH)) {
        return {cachedW, cachedH, -1};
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
          jfloat,
          jint)>("measureDirect");

      const int32_t batchHandle = nextBatchHandle(spec);

      const size_t n = spec.fragments.size();
      auto jTexts = jni::JArrayClass<jni::JString>::newArray(n);
      auto jFamilies = jni::JArrayClass<jni::JString>::newArray(n);
      std::vector<jfloat> sizesPx(n), letterSpacingsPx(n), lineHeightsPx(n);
      std::vector<jint> colors(n), weights(n), flags(n), transforms(n), variants(n);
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
        variants[i] = f.fontVariant;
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
      auto jVariants = jni::JArrayInt::newArray(n);
      jVariants->setRegion(0, n, variants.data());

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
          jVariants,
          spec.alignment,
          spec.maxLines,
          spec.ellipsize,
          spec.breakStrategy,
          spec.includeFontPadding ? JNI_TRUE : JNI_FALSE,
          spec.hyphenation,
          spec.adjustsFontSizeToFit ? JNI_TRUE : JNI_FALSE,
          minFontPx,
          spec.textAlignVertical,
          effectiveRtl ? JNI_TRUE : JNI_FALSE,
          widthPx,
          static_cast<jint>(widthMode),
          heightPx,
          static_cast<jint>(heightMode),
          safeDensity,
          batchHandle);

      if (resArr && resArr->size() >= 2) {
        jfloat out[2] = {0.f, 0.f};
        resArr->getRegion(0, 2, out);
        if (multiCacheable) {
          singleCache_.insert(multiKey, out[0], out[1], -1);
        }
        return {out[0], out[1], batchHandle};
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
  // The handle the text view draws the measured layout by, or -1 when it has to build its own: Kotlin measures without backgrounds, opacities and shadows.
  int32_t nextBatchHandle(const ParagraphSpec &spec) noexcept {
    if (spec.textAlignVertical != 0 || spec.adjustsFontSizeToFit) return -1;
    for (const auto &f : spec.fragments) {
      if (f.backgroundColor != 0 || !std::isnan(f.opacity) || f.shadowDxDp != 0.f || f.shadowDyDp != 0.f ||
          f.shadowRadiusDp != 0.f) {
        return -1;
      }
    }
    hasPrepared_ = true;
    return nextPreparedHandle_++;
  }

  TextMeasureCache<int32_t> singleCache_{};
  int32_t nextPreparedHandle_ = 0;
  bool hasPrepared_ = false;
  DeterministicHostMeasurer fallback_{};
};

using AndroidSession = expo::sveltecore::bridge::DirectEngineSession<AndroidHostMeasurer>;

AndroidSession &sessionSingleton() noexcept {
  static auto *instance = new AndroidSession(/*emitPixels=*/true);
  return *instance;
}

std::mutex gManagerMutex;
jni::global_ref<JMountingManager::javaobject> gMountingManager;

jni::global_ref<JMountingManager::javaobject> currentMountingManager() {
  std::lock_guard<std::mutex> lock(gManagerMutex);
  return gMountingManager;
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

  auto &measurer = sessionSingleton().measurer;
  jni::local_ref<jni::JArrayClass<jni::JObject>> jObjects;
  if (batch.preparedObjects.empty()) {
    if (measurer.hasPrepared()) measurer.clearPreparedOnKotlin();
    jObjects = jni::JArrayClass<jni::JObject>::newArray(0);
  } else {
    jObjects = measurer.takePreparedOnKotlin(batch.preparedObjects);
  }
  onTx(mgr, batch.surfaceId, jOps, jStrings, jObjects);
}

struct AndroidDirectSink {
  struct PreparedToken {};

  AndroidSession &sess;
  uint64_t boundEpoch = 0u;

  bool isEpochValid() const noexcept { return sess.currentEpoch() == boundEpoch; }
  DirectEngineCore &core() noexcept { return sess.core; }
  std::mutex &coreMutex() noexcept { return sess.coreMutex; }
  DirectEventRing &eventRing() noexcept { return sess.eventRing; }
  std::mutex &eventRingMutex() noexcept { return sess.eventRingMutex; }

  void beforeExecLocked() noexcept { sess.measurer.beginBatch(); }
  PreparedToken afterExecLocked(CoreStatus, const OutBatch &) noexcept { return {}; }

  void deliverBatch(CoreStatus st, const OutBatch &batch, PreparedToken &&) {
    auto mgr = currentMountingManager();
    if (st == CoreStatus::Ok && !batch.ops.empty()) {
      submitOutBatchToKotlin(mgr, batch);
    } else if (sess.measurer.hasPrepared()) {
      sess.measurer.clearPreparedOnKotlin();
    }
  }

  void onBatchException() noexcept { sess.measurer.clearPreparedOnKotlin(); }

  void drainReclaimedSlots(std::vector<uint16_t> &outCandidates) {
    auto mgr = currentMountingManager();
    if (!mgr) return;
    static const auto drainFn =
        JMountingManager::javaClassStatic()->getMethod<jintArray()>("drainReclaimedDirectSlots");
    auto arr = drainFn(mgr);
    if (!arr || arr->size() == 0) return;
    const size_t n = arr->size();
    std::vector<jint> raw(n);
    arr->getRegion(0, n, raw.data());
    outCandidates.reserve(outCandidates.size() + n);
    for (jint s : raw) {
      expo::sveltecore::jsi_bridge::appendValidReclaimedSlot(outCandidates, s);
    }
  }

  bool submitRulesBatch(bool isMotion, const std::vector<int32_t> &ints, const std::vector<float> &floats) {
    auto mgr = currentMountingManager();
    if (!mgr) return false;
    auto jInts = jni::JArrayInt::newArray(ints.size());
    jInts->setRegion(0, ints.size(), ints.data());
    auto jFloats = jni::JArrayFloat::newArray(floats.size());
    if (!floats.empty()) jFloats->setRegion(0, floats.size(), floats.data());
    static const auto motionFn = JMountingManager::javaClassStatic()->getMethod<void(
        jni::alias_ref<jintArray>, jni::alias_ref<jfloatArray>)>("submitMotionBatch");
    static const auto gestureFn = JMountingManager::javaClassStatic()->getMethod<void(
        jni::alias_ref<jintArray>, jni::alias_ref<jfloatArray>)>("submitGestureBatch");
    (isMotion ? motionFn : gestureFn)(mgr, jInts, jFloats);
    return true;
  }

  void logError(const char *op, const char *msg) const noexcept {
    __android_log_print(ANDROID_LOG_ERROR, kDirectTag, "%s exception: %s", op, msg);
  }
};

}  // namespace

DirectEngineCore &directCoreSingleton() noexcept {
  return sessionSingleton().core;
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

void pushDirectEvent(const DirectEventRecord &ev, const std::string *strPayload) {
  sessionSingleton().pushEvent(ev, strPayload, emitDirectWake);
}

void publishDirectMotionTelemetry(const expo::sveltecore::motion::MotionTelemetry &mt) noexcept {
  sessionSingleton().core.publishMotionTelemetry(mt);
}

void clearDirectTextMeasureCache() noexcept {
  sessionSingleton().measurer.clearCache();
}

void installDirectEngineJsi(
    facebook::jsi::Runtime &rt,
    facebook::jni::global_ref<JMountingManager::javaobject> mountingManager) {
  auto &sess = sessionSingleton();
  const uint64_t nextEpoch = sess.bumpEpoch();
  {
    std::lock_guard<std::mutex> lock(gManagerMutex);
    gMountingManager = std::move(mountingManager);
  }
  sess.resetForReload([](AndroidHostMeasurer &m) { m.clearPreparedOnKotlin(); });
  expo::sveltecore::jsi_bridge::installDirectEngineHostObject(rt, AndroidDirectSink{sess, nextEpoch});
  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "DirectEngineCore JSI host object installed (TextLayouts + MountingManager wired)");
}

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
    auto &sess = sessionSingleton();
    sess.bumpEpoch();
    sess.clearEventRing();
  }
}

}  // namespace expo::svelteengine

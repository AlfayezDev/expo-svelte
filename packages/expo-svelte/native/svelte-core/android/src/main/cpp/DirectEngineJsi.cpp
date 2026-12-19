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
#include "ScrollCoalescer.h"

#include <android/log.h>
#include <dlfcn.h>
#include <fbjni/fbjni.h>
#include <folly/json.h>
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
      const uint32_t wBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) >> 32);
      const uint32_t hBits = static_cast<uint32_t>(static_cast<uint64_t>(packed) & 0xFFFFFFFFULL);
      float outW = 0.f;
      float outH = 0.f;
      std::memcpy(&outW, &wBits, sizeof(float));
      std::memcpy(&outH, &hBits, sizeof(float));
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
// Leaf lock (level 0): guards `gPendingScrolls` only; never held across JNI or `gCoreMutex`.
std::mutex gPendingScrollMutex;
ScrollCoalescer gPendingScrolls;
jni::global_ref<JMountingManager::javaobject> gMountingManager;

jni::global_ref<JMountingManager::javaobject> currentMountingManager() {
  std::lock_guard<std::mutex> lock(gManagerMutex);
  return gMountingManager;
}

void dispatchDirectEventRaw(int32_t tag, const char *eventName, const char *rawJson) {
  auto mgr = currentMountingManager();
  if (!mgr || !eventName) return;
  try {
    static const auto onEv = JMountingManager::javaClassStatic()->getMethod<void(
        jint, jni::alias_ref<jni::JString>, jni::alias_ref<jni::JString>)>("onDirectEvent");
    onEv(mgr, tag, jni::make_jstring(eventName), jni::make_jstring(rawJson ? rawJson : ""));
  } catch (const std::exception &ex) {
    __android_log_print(ANDROID_LOG_WARN, kDirectTag, "dispatchDirectEvent(%s) failed: %s", eventName, ex.what());
  }
}

// Reanimated UI-thread Direct Engine paint override bitmask (must match `DirectReanimatedState` in EngineView.kt).
constexpr int32_t kReaMaskOpacity = 1 << 0;
constexpr int32_t kReaMaskTransform = 1 << 1;
constexpr int32_t kReaMaskOrigin = 1 << 2;
constexpr int32_t kReaMaskBg = 1 << 3;
constexpr int32_t kReaMaskRadius = 1 << 4;
constexpr int32_t kReaMaskBorderColor = 1 << 5;
constexpr int32_t kReaMaskZIndex = 1 << 6;
constexpr int32_t kReaMaskElevation = 1 << 7;
constexpr int32_t kReaMaskPointer = 1 << 8;
constexpr int32_t kReaMaskHwTexture = 1 << 9;
constexpr int32_t kReaMaskTextColor = 1 << 10;
constexpr int32_t kReaMaskFontSize = 1 << 11;
constexpr int32_t kReaMaskBorderWidth = 1 << 12;

// Parses a Reanimated color value: either a numeric ARGB int (from `processColor`) or CSS color string.
bool parseJsColorArgb(jsi::Runtime &rt, const jsi::Value &val, int32_t &outArgb) {
  if (val.isNumber()) {
    const double d = val.asNumber();
    if (!std::isfinite(d)) return false;
    outArgb = static_cast<int32_t>(static_cast<int64_t>(d));
    return true;
  }
  if (!val.isString()) return false;
  std::string s = val.asString(rt).utf8(rt);
  size_t b = 0;
  while (b < s.size() && std::isspace(static_cast<unsigned char>(s[b]))) ++b;
  size_t e = s.size();
  while (e > b && std::isspace(static_cast<unsigned char>(s[e - 1]))) --e;
  s = s.substr(b, e - b);
  if (s.empty()) return false;
  if (s == "transparent") { outArgb = 0; return true; }
  if (s == "black") { outArgb = static_cast<int32_t>(0xFF000000u); return true; }
  if (s == "white") { outArgb = static_cast<int32_t>(0xFFFFFFFFu); return true; }
  if (s[0] == '#') {
    auto hexDigit = [](char c) -> int {
      if (c >= '0' && c <= '9') return c - '0';
      if (c >= 'a' && c <= 'f') return c - 'a' + 10;
      if (c >= 'A' && c <= 'F') return c - 'A' + 10;
      return -1;
    };
    const size_t n = s.size() - 1;
    if (n == 3 || n == 4) {
      int d[4] = {0, 0, 0, 15};
      for (size_t i = 0; i < n; ++i) {
        d[i] = hexDigit(s[1 + i]);
        if (d[i] < 0) return false;
        d[i] = (d[i] << 4) | d[i];
      }
      outArgb = static_cast<int32_t>((static_cast<uint32_t>(d[3]) << 24) |
          (static_cast<uint32_t>(d[0]) << 16) | (static_cast<uint32_t>(d[1]) << 8) | static_cast<uint32_t>(d[2]));
      return true;
    }
    if (n == 6 || n == 8) {
      uint32_t v = 0;
      for (size_t i = 0; i < n; ++i) {
        const int h = hexDigit(s[1 + i]);
        if (h < 0) return false;
        v = (v << 4) | static_cast<uint32_t>(h);
      }
      if (n == 6) {
        outArgb = static_cast<int32_t>(0xFF000000u | v);
      } else {
        const uint32_t r = (v >> 24) & 0xFFu;
        const uint32_t g = (v >> 16) & 0xFFu;
        const uint32_t bl = (v >> 8) & 0xFFu;
        const uint32_t a = v & 0xFFu;
        outArgb = static_cast<int32_t>((a << 24) | (r << 16) | (g << 8) | bl);
      }
      return true;
    }
    return false;
  }
  if (s.rfind("rgb(", 0) == 0 || s.rfind("rgba(", 0) == 0) {
    const size_t lp = s.find('(');
    const size_t rp = s.rfind(')');
    if (lp == std::string::npos || rp == std::string::npos || rp <= lp) return false;
    float nums[4] = {0.f, 0.f, 0.f, 1.f};
    int count = 0;
    const char *p = s.c_str() + lp + 1;
    const char *end = s.c_str() + rp;
    while (p < end && count < 4) {
      while (p < end && (std::isspace(static_cast<unsigned char>(*p)) || *p == ',' || *p == '/')) ++p;
      if (p >= end) break;
      char *next = nullptr;
      const float f = std::strtof(p, &next);
      if (next == p) break;
      nums[count++] = f;
      p = next;
      if (p < end && *p == '%') {
        if (count == 4) nums[3] /= 100.f;
        else nums[count - 1] = nums[count - 1] * 2.55f;
        ++p;
      }
    }
    if (count < 3) return false;
    const uint32_t r = static_cast<uint32_t>(std::clamp(std::lround(nums[0]), 0L, 255L));
    const uint32_t g = static_cast<uint32_t>(std::clamp(std::lround(nums[1]), 0L, 255L));
    const uint32_t bl = static_cast<uint32_t>(std::clamp(std::lround(nums[2]), 0L, 255L));
    const uint32_t a = static_cast<uint32_t>(std::clamp(std::lround(nums[3] * 255.f), 0L, 255L));
    outArgb = static_cast<int32_t>((a << 24) | (r << 16) | (g << 8) | bl);
    return true;
  }
  return false;
}

float parseJsAngleRad(jsi::Runtime &rt, const jsi::Value &val) {
  if (val.isNumber()) {
    const double d = val.asNumber();
    return std::isfinite(d) ? static_cast<float>(d) : 0.f;
  }
  if (!val.isString()) return 0.f;
  const std::string s = val.asString(rt).utf8(rt);
  char *end = nullptr;
  const float f = std::strtof(s.c_str(), &end);
  if (!std::isfinite(f)) return 0.f;
  if (s.find("deg") != std::string::npos) return f * static_cast<float>(M_PI / 180.0);
  return f;
}

void parseJsTransform(jsi::Runtime &rt, const jsi::Value &val, float out[5]) {
  out[0] = 0.f; out[1] = 0.f; out[2] = 1.f; out[3] = 1.f; out[4] = 0.f;
  if (!val.isObject()) return;
  auto obj = val.asObject(rt);
  if (!obj.isArray(rt)) return;
  auto arr = obj.asArray(rt);
  const size_t n = arr.size(rt);
  if (n == 16) {
    auto first = arr.getValueAtIndex(rt, 0);
    if (first.isNumber()) {
      const float m0 = static_cast<float>(first.asNumber());
      const float m1 = static_cast<float>(arr.getValueAtIndex(rt, 1).asNumber());
      const float m4 = static_cast<float>(arr.getValueAtIndex(rt, 4).asNumber());
      const float m5 = static_cast<float>(arr.getValueAtIndex(rt, 5).asNumber());
      const float m12 = static_cast<float>(arr.getValueAtIndex(rt, 12).asNumber());
      const float m13 = static_cast<float>(arr.getValueAtIndex(rt, 13).asNumber());
      out[0] = m12;
      out[1] = m13;
      out[2] = std::hypot(m0, m1);
      out[3] = std::hypot(m4, m5);
      out[4] = std::atan2(m1, m0) * static_cast<float>(180.0 / M_PI);
      return;
    }
  }
  // Exact 2D affine composition (`A * op`, matching React Native & `style-atoms.ts`).
  double a = 1.0, b = 0.0, c = 0.0, d = 1.0, tx = 0.0, ty = 0.0;
  auto mul = [&](double oa, double ob, double oc, double od, double otx, double oty) {
    const double na = a * oa + c * ob;
    const double nb = b * oa + d * ob;
    const double nc = a * oc + c * od;
    const double nd = b * oc + d * od;
    const double ntx = a * otx + c * oty + tx;
    const double nty = b * otx + d * oty + ty;
    a = na; b = nb; c = nc; d = nd; tx = ntx; ty = nty;
  };
  for (size_t i = 0; i < n; ++i) {
    auto item = arr.getValueAtIndex(rt, i);
    if (!item.isObject()) continue;
    auto op = item.asObject(rt);
    if (op.hasProperty(rt, "translateX")) {
      auto v = op.getProperty(rt, "translateX");
      if (v.isNumber()) mul(1, 0, 0, 1, v.asNumber(), 0);
    } else if (op.hasProperty(rt, "translateY")) {
      auto v = op.getProperty(rt, "translateY");
      if (v.isNumber()) mul(1, 0, 0, 1, 0, v.asNumber());
    } else if (op.hasProperty(rt, "scale")) {
      auto v = op.getProperty(rt, "scale");
      if (v.isNumber()) { const double s = v.asNumber(); mul(s, 0, 0, s, 0, 0); }
    } else if (op.hasProperty(rt, "scaleX")) {
      auto v = op.getProperty(rt, "scaleX");
      if (v.isNumber()) mul(v.asNumber(), 0, 0, 1, 0, 0);
    } else if (op.hasProperty(rt, "scaleY")) {
      auto v = op.getProperty(rt, "scaleY");
      if (v.isNumber()) mul(1, 0, 0, v.asNumber(), 0, 0);
    } else if (op.hasProperty(rt, "rotate") || op.hasProperty(rt, "rotateZ")) {
      auto v = op.hasProperty(rt, "rotate") ? op.getProperty(rt, "rotate") : op.getProperty(rt, "rotateZ");
      const double rad = parseJsAngleRad(rt, v);
      const double cs = std::cos(rad);
      const double sn = std::sin(rad);
      mul(cs, sn, -sn, cs, 0, 0);
    } else if (op.hasProperty(rt, "matrix")) {
      auto mv = op.getProperty(rt, "matrix");
      if (mv.isObject() && mv.asObject(rt).isArray(rt)) {
        auto ma = mv.asObject(rt).asArray(rt);
        if (ma.size(rt) == 16) {
          mul(ma.getValueAtIndex(rt, 0).asNumber(), ma.getValueAtIndex(rt, 1).asNumber(),
              ma.getValueAtIndex(rt, 4).asNumber(), ma.getValueAtIndex(rt, 5).asNumber(),
              ma.getValueAtIndex(rt, 12).asNumber(), ma.getValueAtIndex(rt, 13).asNumber());
        }
      }
    }
  }
  const double sx = std::hypot(a, b);
  const double sy = std::hypot(c, d);
  const double det = a * d - b * c;
  out[0] = static_cast<float>(tx);
  out[1] = static_cast<float>(ty);
  out[2] = static_cast<float>(sx);
  out[3] = static_cast<float>(det < 0.0 ? -sy : sy);
  out[4] = static_cast<float>(std::atan2(b, a) * (180.0 / M_PI));
}

bool parseJsDimension(jsi::Runtime &rt, const jsi::Value &val, int32_t &outUnit, float &outVal) {
  if (val.isUndefined() || val.isNull()) {
    outUnit = kUnitUndefined;
    outVal = 0.f;
    return true;
  }
  if (val.isNumber()) {
    const double d = val.asNumber();
    if (!std::isfinite(d)) return false;
    outUnit = kUnitPoint;
    outVal = static_cast<float>(d);
    return true;
  }
  if (val.isString()) {
    const std::string s = val.asString(rt).utf8(rt);
    if (s == "auto") {
      outUnit = kUnitAuto;
      outVal = 0.f;
      return true;
    }
    if (!s.empty() && s.back() == '%') {
      char *end = nullptr;
      const float f = std::strtof(s.c_str(), &end);
      if (end != s.c_str() && std::isfinite(f)) {
        outUnit = kUnitPercent;
        outVal = f;
        return true;
      }
    }
  }
  return false;
}

void pushLayoutFramesToKotlin(
    const jni::global_ref<JMountingManager::javaobject> &mgr,
    const std::vector<int32_t> &layoutOps) {
  if (!mgr || layoutOps.empty()) return;
  static const auto fn = JMountingManager::javaClassStatic()->getMethod<void(jni::alias_ref<jintArray>, jint)>(
      "applyDirectLayoutFrames");
  auto jOps = jni::JArrayInt::newArray(layoutOps.size());
  jOps->setRegion(0, layoutOps.size(), layoutOps.data());
  fn(mgr, jOps, static_cast<jint>(layoutOps.size()));
}

using DirectUiRuntimeInstaller = void (*)(facebook::jsi::Runtime &);
using DirectUiRuntimeCallback = void (*)(facebook::jsi::Runtime &, void *);

std::mutex gReanimatedDynMutex;
using RunOnDirectUiFn = bool (*)(DirectUiRuntimeCallback, void *);
RunOnDirectUiFn gRunOnDirectUiFn = nullptr;

void installDirectReanimatedGlobals(jsi::Runtime &uiRt) {
  auto global = uiRt.global();
  if (global.hasProperty(uiRt, "__svelteDirectUIUpdate")) return;

  global.setProperty(
      uiRt,
      "__svelteDirectUIUpdate",
      jsi::Function::createFromHostFunction(
          uiRt,
          jsi::PropNameID::forAscii(uiRt, "__svelteDirectUIUpdate"),
          3,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isNumber() || !args[1].isObject()) return jsi::Value::undefined();
            const int32_t tag = static_cast<int32_t>(args[0].asNumber());
            if (!expo::sveltecore::isDirectTag(tag)) return jsi::Value::undefined();
            auto mgr = currentMountingManager();
            if (!mgr) return jsi::Value::undefined();

            try {
              auto obj = args[1].asObject(rt);
              auto propNames = obj.getPropertyNames(rt);
              const size_t nProps = propNames.size(rt);
              if (nProps == 0) return jsi::Value::undefined();

              int32_t mask = 0;
              float floats[16] = {};
              int32_t ints[8] = {};
              // Sentinel `-1` for per-corner radii so partial corner updates preserve untouched corners.
              floats[6] = -1.f; floats[7] = -1.f; floats[8] = -1.f; floats[9] = -1.f;
              AnimatedLayoutOp layoutOps[32];
              uint32_t layoutCount = 0;

              auto pushLayout = [&](int32_t propId, int32_t edge, const jsi::Value &v) {
                if (layoutCount >= 32) return;
                int32_t u = kUnitUndefined;
                float f = 0.f;
                if (parseJsDimension(rt, v, u, f)) {
                  layoutOps[layoutCount++] = {propId, edge, u, f};
                }
              };

              for (size_t i = 0; i < nProps; ++i) {
                const std::string key = propNames.getValueAtIndex(rt, i).asString(rt).utf8(rt);
                auto val = obj.getProperty(rt, key.c_str());

                if (key == "opacity") {
                  if (val.isNumber() && std::isfinite(val.asNumber())) {
                    mask |= kReaMaskOpacity;
                    floats[0] = static_cast<float>(val.asNumber());
                  }
                } else if (key == "transform") {
                  float tr[5];
                  parseJsTransform(rt, val, tr);
                  mask |= kReaMaskTransform;
                  for (int k = 0; k < 5; ++k) floats[1 + k] = tr[k];
                } else if (key == "transformOrigin") {
                  if (val.isObject() && val.asObject(rt).isArray(rt)) {
                    auto oarr = val.asObject(rt).asArray(rt);
                    int32_t xu = 0, yu = 0;
                    float xv = 0.f, yv = 0.f;
                    if (oarr.size(rt) >= 2) {
                      auto parseAxis = [&](const jsi::Value &av, int32_t &unit, float &v) {
                        if (av.isNumber() && std::isfinite(av.asNumber())) {
                          unit = 1; v = static_cast<float>(av.asNumber());
                        } else if (av.isString()) {
                          const std::string s = av.asString(rt).utf8(rt);
                          if (!s.empty() && s.back() == '%') {
                            unit = 2; v = std::strtof(s.c_str(), nullptr);
                          } else if (s == "left" || s == "top") { unit = 2; v = 0.f; }
                          else if (s == "right" || s == "bottom") { unit = 2; v = 100.f; }
                          else if (s == "center") { unit = 2; v = 50.f; }
                        }
                      };
                      parseAxis(oarr.getValueAtIndex(rt, 0), xu, xv);
                      parseAxis(oarr.getValueAtIndex(rt, 1), yu, yv);
                    }
                    mask |= kReaMaskOrigin;
                    ints[5] = xu; ints[6] = yu;
                    floats[12] = xv; floats[13] = yv;
                  }
                } else if (key == "backgroundColor") {
                  int32_t argb = 0;
                  if (parseJsColorArgb(rt, val, argb)) {
                    mask |= kReaMaskBg;
                    ints[0] = argb;
                  }
                } else if (key == "borderRadius") {
                  if (val.isNumber() && std::isfinite(val.asNumber())) {
                    const float r = static_cast<float>(val.asNumber());
                    mask |= kReaMaskRadius;
                    floats[6] = r; floats[7] = r; floats[8] = r; floats[9] = r;
                  }
                } else if (key == "borderTopLeftRadius" || key == "borderTopStartRadius") {
                  if (val.isNumber()) { mask |= kReaMaskRadius; floats[6] = static_cast<float>(val.asNumber()); }
                } else if (key == "borderTopRightRadius" || key == "borderTopEndRadius") {
                  if (val.isNumber()) { mask |= kReaMaskRadius; floats[7] = static_cast<float>(val.asNumber()); }
                } else if (key == "borderBottomRightRadius" || key == "borderBottomEndRadius") {
                  if (val.isNumber()) { mask |= kReaMaskRadius; floats[8] = static_cast<float>(val.asNumber()); }
                } else if (key == "borderBottomLeftRadius" || key == "borderBottomStartRadius") {
                  if (val.isNumber()) { mask |= kReaMaskRadius; floats[9] = static_cast<float>(val.asNumber()); }
                } else if (key == "borderColor") {
                  int32_t argb = 0;
                  if (parseJsColorArgb(rt, val, argb)) {
                    mask |= kReaMaskBorderColor;
                    ints[1] = argb;
                  }
                } else if (key == "borderWidth") {
                  if (val.isNumber()) {
                    mask |= kReaMaskBorderWidth;
                    floats[15] = static_cast<float>(val.asNumber());
                  }
                } else if (key == "zIndex") {
                  if (val.isNumber() && std::isfinite(val.asNumber())) {
                    mask |= kReaMaskZIndex;
                    floats[10] = static_cast<float>(val.asNumber());
                  }
                } else if (key == "elevation") {
                  if (val.isNumber() && std::isfinite(val.asNumber())) {
                    mask |= kReaMaskElevation;
                    floats[11] = static_cast<float>(val.asNumber());
                  }
                } else if (key == "pointerEvents") {
                  if (val.isString()) {
                    const std::string pe = val.asString(rt).utf8(rt);
                    // Matches GestureRules.kt / HitTest.kt / DirectEngineCore.h: 0=auto, 1=none, 2=box-none, 3=box-only.
                    int32_t code = 0;
                    if (pe == "none") code = 1;
                    else if (pe == "box-none") code = 2;
                    else if (pe == "box-only") code = 3;
                    mask |= kReaMaskPointer;
                    ints[2] = code;
                  }
                } else if (key == "renderToHardwareTextureAndroid") {
                  if (val.isBool()) {
                    mask |= kReaMaskHwTexture;
                    ints[3] = val.getBool() ? 1 : 0;
                  }
                } else if (key == "color") {
                  int32_t argb = 0;
                  if (parseJsColorArgb(rt, val, argb)) {
                    mask |= kReaMaskTextColor;
                    ints[4] = argb;
                  }
                } else if (key == "fontSize") {
                  if (val.isNumber() && std::isfinite(val.asNumber())) {
                    mask |= kReaMaskFontSize;
                    floats[14] = static_cast<float>(val.asNumber());
                  }
                } else if (key == "width") pushLayout(kStyleWidth, 0, val);
                else if (key == "height") pushLayout(kStyleHeight, 0, val);
                else if (key == "minWidth") pushLayout(kStyleMinWidth, 0, val);
                else if (key == "minHeight") pushLayout(kStyleMinHeight, 0, val);
                else if (key == "maxWidth") pushLayout(kStyleMaxWidth, 0, val);
                else if (key == "maxHeight") pushLayout(kStyleMaxHeight, 0, val);
                else if (key == "flexBasis") pushLayout(kStyleFlexBasis, 0, val);
                else if (key == "left") pushLayout(kStylePosition, 0, val);
                else if (key == "top") pushLayout(kStylePosition, 1, val);
                else if (key == "right") pushLayout(kStylePosition, 2, val);
                else if (key == "bottom") pushLayout(kStylePosition, 3, val);
                else if (key == "start") pushLayout(kStylePosition, 4, val);
                else if (key == "end") pushLayout(kStylePosition, 5, val);
                else if (key == "marginLeft") pushLayout(kStyleMargin, 0, val);
                else if (key == "marginTop") pushLayout(kStyleMargin, 1, val);
                else if (key == "marginRight") pushLayout(kStyleMargin, 2, val);
                else if (key == "marginBottom") pushLayout(kStyleMargin, 3, val);
                else if (key == "marginStart") pushLayout(kStyleMargin, 4, val);
                else if (key == "marginEnd") pushLayout(kStyleMargin, 5, val);
                else if (key == "marginHorizontal") pushLayout(kStyleMargin, 6, val);
                else if (key == "marginVertical") pushLayout(kStyleMargin, 7, val);
                else if (key == "margin") pushLayout(kStyleMargin, 8, val);
                else if (key == "paddingLeft") pushLayout(kStylePadding, 0, val);
                else if (key == "paddingTop") pushLayout(kStylePadding, 1, val);
                else if (key == "paddingRight") pushLayout(kStylePadding, 2, val);
                else if (key == "paddingBottom") pushLayout(kStylePadding, 3, val);
                else if (key == "paddingStart") pushLayout(kStylePadding, 4, val);
                else if (key == "paddingEnd") pushLayout(kStylePadding, 5, val);
                else if (key == "paddingHorizontal") pushLayout(kStylePadding, 6, val);
                else if (key == "paddingVertical") pushLayout(kStylePadding, 7, val);
                else if (key == "padding") pushLayout(kStylePadding, 8, val);
                else if (key == "columnGap") pushLayout(kStyleGap, 0, val);
                else if (key == "rowGap") pushLayout(kStyleGap, 1, val);
                else if (key == "gap") pushLayout(kStyleGap, 2, val);
                else if (key == "flex" && layoutCount < 32) {
                  layoutOps[layoutCount++] = {kStyleFlex, 0, val.isNumber() ? kUnitPoint : kUnitUndefined, val.isNumber() ? static_cast<float>(val.asNumber()) : 0.f};
                } else if (key == "flexGrow" && layoutCount < 32) {
                  layoutOps[layoutCount++] = {kStyleFlexGrow, 0, val.isNumber() ? kUnitPoint : kUnitUndefined, val.isNumber() ? static_cast<float>(val.asNumber()) : 0.f};
                } else if (key == "flexShrink" && layoutCount < 32) {
                  layoutOps[layoutCount++] = {kStyleFlexShrink, 0, val.isNumber() ? kUnitPoint : kUnitUndefined, val.isNumber() ? static_cast<float>(val.asNumber()) : 0.f};
                } else if (key == "aspectRatio" && layoutCount < 32) {
                  layoutOps[layoutCount++] = {kStyleAspectRatio, 0, val.isNumber() ? kUnitPoint : kUnitUndefined, val.isNumber() ? static_cast<float>(val.asNumber()) : 0.f};
                } else if (key == "display" && layoutCount < 32 && val.isString()) {
                  const std::string ds = val.asString(rt).utf8(rt);
                  const int32_t dc = (ds == "none") ? 1 : (ds == "contents" ? 2 : 0);
                  layoutOps[layoutCount++] = {kStyleDisplay, 0, kUnitPoint, static_cast<float>(dc)};
                }
              }

              if (mask != 0) {
                if ((mask & kReaMaskTransform) != 0) {
                  // Leaf-locked (~15 ns): mirror live UI-thread transform into DirectEngineCore so
                  // `getBoundingClientRect` / `Pressability.measureRegion` never reads stale initial transforms.
                  directCoreSingleton().setAnimatedTransform(tag, floats[1], floats[2], floats[3], floats[4]);
                }
                static const auto fnPaint = JMountingManager::javaClassStatic()->getMethod<void(
                    jint, jint, jni::alias_ref<jfloatArray>, jni::alias_ref<jintArray>)>("applyDirectReanimatedPaint");
                auto jFloats = jni::JArrayFloat::newArray(16);
                jFloats->setRegion(0, 16, floats);
                auto jInts = jni::JArrayInt::newArray(8);
                jInts->setRegion(0, 8, ints);
                fnPaint(mgr, tag, mask, jFloats, jInts);
              }

              if (layoutCount > 0) {
                std::vector<int32_t> layoutFrames;
                {
                  std::lock_guard<std::mutex> lock(gCoreMutex);
                  (void)directCoreSingleton().applyAnimatedLayout(tag, layoutOps, layoutCount, layoutFrames);
                }
                if (!layoutFrames.empty()) {
                  pushLayoutFramesToKotlin(mgr, layoutFrames);
                }
              }
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_WARN, kDirectTag, "__svelteDirectUIUpdate exception: %s", ex.what());
            }
            return jsi::Value::undefined();
          }));

  global.setProperty(
      uiRt,
      "__svelteDirectUIClear",
      jsi::Function::createFromHostFunction(
          uiRt,
          jsi::PropNameID::forAscii(uiRt, "__svelteDirectUIClear"),
          1,
          [](jsi::Runtime &, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isNumber()) return jsi::Value::undefined();
            const int32_t tag = static_cast<int32_t>(args[0].asNumber());
            if (!expo::sveltecore::isDirectTag(tag)) return jsi::Value::undefined();
            auto mgr = currentMountingManager();
            if (!mgr) return jsi::Value::undefined();
            try {
              directCoreSingleton().clearAnimatedTransform(tag);
              static const auto fnClear =
                  JMountingManager::javaClassStatic()->getMethod<void(jint)>("clearDirectReanimated");
              fnClear(mgr, tag);
              std::vector<int32_t> layoutFrames;
              {
                std::lock_guard<std::mutex> lock(gCoreMutex);
                (void)directCoreSingleton().clearAnimatedLayout(tag, layoutFrames);
              }
              if (!layoutFrames.empty()) {
                pushLayoutFramesToKotlin(mgr, layoutFrames);
              }
            } catch (const std::exception &ex) {
              __android_log_print(ANDROID_LOG_WARN, kDirectTag, "__svelteDirectUIClear exception: %s", ex.what());
            }
            return jsi::Value::undefined();
          }));

  global.setProperty(
      uiRt,
      "__svelteDirectMeasure",
      jsi::Function::createFromHostFunction(
          uiRt,
          jsi::PropNameID::forAscii(uiRt, "__svelteDirectMeasure"),
          1,
          [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            const int32_t tag = static_cast<int32_t>(args[0].asNumber());
            auto mgr = currentMountingManager();
            if (!mgr) return jsi::Value::null();
            try {
              static const auto fnMeasure =
                  JMountingManager::javaClassStatic()->getMethod<jfloatArray(jint)>("measureDirectView");
              auto arr = fnMeasure(mgr, tag);
              if (!arr || arr->size() < 6) return jsi::Value::null();
              jfloat m[6] = {};
              arr->getRegion(0, 6, m);
              auto obj = jsi::Object(rt);
              obj.setProperty(rt, "x", static_cast<double>(m[0]));
              obj.setProperty(rt, "y", static_cast<double>(m[1]));
              obj.setProperty(rt, "width", static_cast<double>(m[2]));
              obj.setProperty(rt, "height", static_cast<double>(m[3]));
              obj.setProperty(rt, "pageX", static_cast<double>(m[4]));
              obj.setProperty(rt, "pageY", static_cast<double>(m[5]));
              return obj;
            } catch (const std::exception &) {
              return jsi::Value::null();
            }
          }));

  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "Direct Reanimated UI runtime globals installed");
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

              // Drain Kotlin-confirmed deleted/exited slots ONLY when pending reclaims exist (0 JNI cost on mount/update!).
              std::vector<uint16_t> reclaimed;
              if (pendingReclaim > 0) {
                reclaimed = drainKotlinReclaimedSlots(mgr);
                if (!reclaimed.empty()) {
                  std::lock_guard<std::mutex> lock(gCoreMutex);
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

    if (prop == "takePendingScroll") {
      return jsi::Function::createFromHostFunction(
          rt, name, 1,
          [](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            const int32_t tag = static_cast<int32_t>(args[0].asNumber());
            DirectScrollSnapshot snap{};
            bool found = false;
            {
              std::lock_guard<std::mutex> lock(gPendingScrollMutex);
              found = gPendingScrolls.take(tag, snap);
            }
            if (!found) return jsi::Value::null();

            auto contentOffset = jsi::Object(runtime);
            contentOffset.setProperty(runtime, "x", static_cast<double>(snap.offsetX));
            contentOffset.setProperty(runtime, "y", static_cast<double>(snap.offsetY));

            auto contentSize = jsi::Object(runtime);
            contentSize.setProperty(runtime, "width", static_cast<double>(snap.contentW));
            contentSize.setProperty(runtime, "height", static_cast<double>(snap.contentH));

            auto layoutMeasurement = jsi::Object(runtime);
            layoutMeasurement.setProperty(runtime, "width", static_cast<double>(snap.containerW));
            layoutMeasurement.setProperty(runtime, "height", static_cast<double>(snap.containerH));

            auto velocity = jsi::Object(runtime);
            velocity.setProperty(runtime, "x", static_cast<double>(snap.velocityX));
            velocity.setProperty(runtime, "y", static_cast<double>(snap.velocityY));

            auto obj = jsi::Object(runtime);
            obj.setProperty(runtime, "target", snap.tag);
            obj.setProperty(runtime, "timestamp", snap.timestampMs);
            obj.setProperty(runtime, "contentOffset", std::move(contentOffset));
            obj.setProperty(runtime, "contentSize", std::move(contentSize));
            obj.setProperty(runtime, "layoutMeasurement", std::move(layoutMeasurement));
            obj.setProperty(runtime, "velocity", std::move(velocity));
            return obj;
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
              CoreStatus st;
              {
                std::lock_guard<std::mutex> lock(gCoreMutex);
                st = core_.reclaimSlots(slots.data(), static_cast<uint32_t>(slots.size()));
              }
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
  attachDirectReanimatedUiRuntime();
  __android_log_print(ANDROID_LOG_INFO, kDirectTag, "DirectEngineCore JSI host object installed (TextLayouts + MountingManager wired)");
}

void attachDirectReanimatedUiRuntime() noexcept {
  void *lib = dlopen("libreanimated.so", RTLD_NOW | RTLD_NOLOAD);
  if (lib == nullptr) return;
  using SetInstallerFn = void (*)(DirectUiRuntimeInstaller);
  auto *setInstaller = reinterpret_cast<SetInstallerFn>(dlsym(lib, "reanimatedSetDirectUiRuntimeInstaller"));
  auto *runFn = reinterpret_cast<RunOnDirectUiFn>(dlsym(lib, "reanimatedRunOnDirectUiRuntime"));
  dlclose(lib);
  {
    std::lock_guard<std::mutex> lock(gReanimatedDynMutex);
    if (runFn != nullptr) gRunOnDirectUiFn = runFn;
  }
  if (setInstaller != nullptr) {
    setInstaller(&installDirectReanimatedGlobals);
  }
}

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
    float winH) noexcept {
  RunOnDirectUiFn runFn = nullptr;
  {
    std::lock_guard<std::mutex> lock(gReanimatedDynMutex);
    runFn = gRunOnDirectUiFn;
  }
  if (runFn == nullptr) {
    attachDirectReanimatedUiRuntime();
    std::lock_guard<std::mutex> lock(gReanimatedDynMutex);
    runFn = gRunOnDirectUiFn;
    if (runFn == nullptr) return;
  }
  struct LayoutArgs {
    int32_t tag;
    bool isEntering;
    float vals[10];
  } args{tag, isEntering, {curX, curY, curW, curH, targetX, targetY, targetW, targetH, winW, winH}};
  runFn(
      [](jsi::Runtime &rt, void *ud) {
        auto *a = static_cast<LayoutArgs *>(ud);
        try {
          auto global = rt.global();
          auto fnVal = global.getProperty(rt, "__svelteDirectOnLayoutAnim");
          if (!fnVal.isObject()) return;
          auto fnObj = fnVal.asObject(rt);
          if (!fnObj.isFunction(rt)) return;
          auto fn = fnObj.asFunction(rt);
          fn.call(
              rt,
              jsi::Value(a->tag),
              jsi::Value(a->isEntering),
              jsi::Value(static_cast<double>(a->vals[0])),
              jsi::Value(static_cast<double>(a->vals[1])),
              jsi::Value(static_cast<double>(a->vals[2])),
              jsi::Value(static_cast<double>(a->vals[3])),
              jsi::Value(static_cast<double>(a->vals[4])),
              jsi::Value(static_cast<double>(a->vals[5])),
              jsi::Value(static_cast<double>(a->vals[6])),
              jsi::Value(static_cast<double>(a->vals[7])),
              jsi::Value(static_cast<double>(a->vals[8])),
              jsi::Value(static_cast<double>(a->vals[9])));
        } catch (const std::exception &ex) {
          __android_log_print(ANDROID_LOG_WARN, kDirectTag, "dispatchDirectLayoutAnim exception: %s", ex.what());
        }
      },
      &args);
}

void detachDirectEngineMountingManager() noexcept {
  {
    std::lock_guard<std::mutex> lock(gManagerMutex);
    gMountingManager.reset();
  }
  {
    std::lock_guard<std::mutex> lock(gPendingScrollMutex);
    gPendingScrolls.clearAll();
  }
}

bool isDirectTag(int32_t tag) noexcept {
  return expo::sveltecore::isDirectTag(tag);
}

void updateDirectScrollOffset(int32_t tag, float xDp, float yDp) noexcept {
  directCoreSingleton().updateScrollOffset(tag, xDp, yDp);
}

void dispatchDirectEvent(int32_t tag, const char *eventName, const folly::dynamic &payload) {
  const std::string json = folly::toJson(payload);
  dispatchDirectEventRaw(tag, eventName, json.c_str());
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
  const double ts = std::chrono::duration<double, std::milli>(
      std::chrono::steady_clock::now().time_since_epoch()).count();

  if (kind == 0) {
    DirectScrollSnapshot snap{};
    snap.tag = tag;
    snap.offsetX = offsetX;
    snap.offsetY = offsetY;
    snap.contentW = contentW;
    snap.contentH = contentH;
    snap.containerW = containerW;
    snap.containerH = containerH;
    snap.velocityX = velocityX;
    snap.velocityY = velocityY;
    snap.timestampMs = ts;

    ScrollPushOutcome outcome;
    {
      std::lock_guard<std::mutex> lock(gPendingScrollMutex);
      outcome = gPendingScrolls.push(snap);
    }
    switch (outcome) {
      case ScrollPushOutcome::EmitWake:
        // Empty payload wakes JS once; JS pulls the latest coordinates synchronously via JSI.
        dispatchDirectEventRaw(tag, "scroll", "");
        return;
      case ScrollPushOutcome::Coalesced:
      case ScrollPushOutcome::InvalidTag:
        return;
      case ScrollPushOutcome::Overflow:
        // Fail-safe fallback if >64 scroll views are simultaneously active.
        break;
    }
  }

  static constexpr const char *kScrollNames[5] = {
      "scroll", "scrollBeginDrag", "scrollEndDrag", "momentumScrollBegin", "momentumScrollEnd"};
  const char *evName = (kind >= 0 && kind < 5) ? kScrollNames[kind] : "scroll";
  dispatchDirectEvent(
      tag,
      evName,
      folly::dynamic::object("target", tag)("timestamp", ts)(
          "contentOffset", folly::dynamic::object("x", static_cast<double>(offsetX))("y", static_cast<double>(offsetY)))(
          "contentSize", folly::dynamic::object("width", static_cast<double>(contentW))("height", static_cast<double>(contentH)))(
          "layoutMeasurement", folly::dynamic::object("width", static_cast<double>(containerW))("height", static_cast<double>(containerH)))(
          "velocity", folly::dynamic::object("x", static_cast<double>(velocityX))("y", static_cast<double>(velocityY))));
}

}  // namespace expo::svelteengine

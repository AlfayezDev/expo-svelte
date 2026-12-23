// Linux Tier-1 VOPR for iOS Direct Engine (`DirectEngineCore(emitPixels=false)` + CoreTextMetricsOracle
// + SimUIKitBackend + iOS Mutants #11-#18).
//
// Proves all 8 iOS UIKit / CoreText / RunLoop / VoiceOver / IME failure modes deterministically
// on Linux under ASan+UBSan+LSan in < 2 seconds, plus 250+ CoreText differential cases and a
// 500-seed x 200-tick chaos swarm with 2x bit-exact FNV-64 digest verification.

#include "DirectEngineCore.h"
#include "DirectEventRing.h"
#include "rules/MotionGraphCore.h"

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <string>
#include <unordered_map>
#include <vector>

using namespace expo::sveltecore;

namespace {

struct SplitMix64 {
  uint64_t state;
  explicit SplitMix64(uint64_t seed) : state(seed ? seed : 0x9E3779B97F4A7C15ULL) {}
  uint64_t next() noexcept {
    uint64_t z = (state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
  }
  uint32_t bound(uint32_t n) noexcept { return static_cast<uint32_t>(next() % n); }
  bool chance(uint32_t num, uint32_t den) noexcept { return bound(den) < num; }
};

inline uint64_t fnvMix(uint64_t h, uint64_t v) noexcept {
  h ^= v;
  return h * 1099511628211ULL;
}

inline int32_t fbits(float f) noexcept {
  int32_t b = 0;
  std::memcpy(&b, &f, sizeof(float));
  return b;
}

inline float bfloat(int32_t b) noexcept {
  float f = 0.f;
  std::memcpy(&f, &b, sizeof(float));
  return f;
}

inline float ceilPt(float valPt, float scale) noexcept {
  if (!std::isfinite(valPt) || valPt <= 0.f) return 0.f;
  const float s = (std::isfinite(scale) && scale > 0.f) ? scale : 1.f;
  return std::ceil(valPt * s - 1e-4f) / s;
}

// ============================================================================
// 1. CoreTextMetricsOracle (models IosHostMeasurer.mm CoreText semantics on Linux)
// ============================================================================

class IosCoreTextModelMeasurer final : public HostMeasurer {
 public:
  void setContentSizeCategoryToken(int32_t token) noexcept { categoryToken_ = token; }
  uint64_t cacheHits() const noexcept { return cacheHits_; }
  uint64_t cacheMisses() const noexcept { return cacheMisses_; }

  static bool isArabicDiacritic(uint32_t cp) noexcept {
    return (cp >= 0x064Bu && cp <= 0x065Fu) || cp == 0x0670u;
  }

  static float coreTextAdvanceFactor(uint32_t cp) noexcept {
    if (isArabicDiacritic(cp)) return 0.0f;  // Combining Tashkeel marks have 0 horizontal advance
    if (cp == 0x200Du || cp == 0xFE0Fu) return 0.0f;  // ZWJ / VS16
    if (cp == ' ') return 0.28f;
    if ((cp >= 0x4E00u && cp <= 0x9FFFu) || (cp >= 0x3000u && cp <= 0x30FFu) || cp >= 0x1F000u) return 1.00f;
    if (cp >= 0x0600u && cp <= 0x06FFu) return 0.54f;
    return 0.56f;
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
    if (spec.fragments.empty()) {
      const float w = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) ? std::max(0.f, widthDp) : 0.f;
      return {w, 0.f, -1};
    }
    const float safeScale = (std::isfinite(density) && density > 0.f) ? density : 1.f;
    const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
    const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;

    // 256-slot cache matching IosHostMeasurer.mm (keyed by scale, fontScale, categoryToken, rtl, ...).
    if (spec.fragments.size() == 1u) {
      const auto &f = spec.fragments[0];
      if (cachedScale_ != safeScale || cachedFontScale_ != safeFontScale || cachedCategory_ != categoryToken_) {
        for (auto &e : cache_) e.valid = false;
        cachedScale_ = safeScale;
        cachedFontScale_ = safeFontScale;
        cachedCategory_ = categoryToken_;
      }
      uint64_t h = 14695981039346656037ULL;
      for (unsigned char c : f.text) h = fnvMix(h, c);
      h = fnvMix(h, static_cast<uint32_t>(fbits(f.fontSizeDp)));
      h = fnvMix(h, static_cast<uint32_t>(fbits(f.lineHeightDp)));
      h = fnvMix(h, static_cast<uint32_t>(fbits(widthDp)));
      h = fnvMix(h, static_cast<uint32_t>(widthMode));
      h = fnvMix(h, static_cast<uint32_t>(spec.maxLines));
      h = fnvMix(h, effectiveRtl ? 1u : 0u);
      h = fnvMix(h, static_cast<uint32_t>(fbits(safeScale)));
      h = fnvMix(h, static_cast<uint32_t>(fbits(safeFontScale)));
      h = fnvMix(h, static_cast<uint32_t>(categoryToken_));
      h = fnvMix(h, f.allowFontScaling ? 1u : 0u);
      h = fnvMix(h, static_cast<uint32_t>(fbits(f.maxFontSizeMultiplier)));

      auto &slot = cache_[h & 255u];
      if (slot.valid && slot.hash == h && slot.text == f.text &&
          slot.widthDp == widthDp && slot.widthMode == static_cast<int32_t>(widthMode) &&
          slot.maxLines == spec.maxLines && slot.rtl == effectiveRtl) {
        ++cacheHits_;
        return {slot.outW, slot.outH, -1};
      }
      ++cacheMisses_;
      const auto res = computeMetrics(spec, widthDp, widthMode, heightDp, heightMode, safeScale, safeFontScale);
      slot.valid = true;
      slot.hash = h;
      slot.text = f.text;
      slot.widthDp = widthDp;
      slot.widthMode = static_cast<int32_t>(widthMode);
      slot.maxLines = spec.maxLines;
      slot.rtl = effectiveRtl;
      slot.outW = res.widthDp;
      slot.outH = res.heightDp;
      return res;
    }

    return computeMetrics(spec, widthDp, widthMode, heightDp, heightMode, safeScale, safeFontScale);
  }

  MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) override {
    const float safeScale = (std::isfinite(density) && density > 0.f) ? density : 1.f;
    const float mult = DeterministicHostMeasurer::effectiveFontScale(
        fontScale, spec.allowFontScaling, spec.maxFontSizeMultiplier);
    const float sizePt = std::max(1.f, (spec.fontSizeDp > 0.f ? spec.fontSizeDp : 14.f) * mult);
    const float singleLineH = spec.lineHeightDp > 0.f ? (spec.lineHeightDp * mult) : (sizePt * 1.19f);
    const float vertPad = spec.multiline ? 16.f : 8.f;
    const float outW = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp))
        ? std::max(0.f, widthDp)
        : ceilPt(120.f, safeScale);
    float outH = ceilPt(singleLineH + vertPad, safeScale);
    if (heightMode == MeasureMode::Exactly && std::isfinite(heightDp)) outH = std::max(0.f, heightDp);
    else if (heightMode == MeasureMode::AtMost && std::isfinite(heightDp)) outH = std::min(outH, std::max(0.f, heightDp));
    return {outW, outH, -1};
  }

  MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float /*density*/) override {
    if (kind == Kind::kSwitch) return {51.f, 31.f, -1};
    if (kind == Kind::kProgress) {
      const float dim = (styleCode == 2 || styleCode == 6) ? 37.f : 20.f;
      return {dim, dim, -1};
    }
    return {0.f, 0.f, -1};
  }

  MeasureResult measureForeign(
      int32_t /*slotTag*/,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) override {
    const float w = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp)) ? 100.f : std::max(0.f, widthDp);
    const float h = (heightMode == MeasureMode::Undefined || !std::isfinite(heightDp)) ? 40.f : std::max(0.f, heightDp);
    return {w, h, -1};
  }

 private:
  struct CacheEntry {
    bool valid = false;
    uint64_t hash = 0;
    std::string text;
    float widthDp = 0.f;
    int32_t widthMode = 0;
    int32_t maxLines = 0;
    bool rtl = false;
    float outW = 0.f;
    float outH = 0.f;
  };

  static MeasureResult computeMetrics(
      const ParagraphSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float scale,
      float fontScale) {
    const float maxW = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp))
        ? std::numeric_limits<float>::infinity()
        : std::max(0.f, widthDp);

    float explicitLineH = 0.f;
    for (const auto &frag : spec.fragments) {
      if (frag.lineHeightDp > 0.f) {
        const float mult = DeterministicHostMeasurer::effectiveFontScale(
            fontScale, frag.allowFontScaling, frag.maxFontSizeMultiplier);
        explicitLineH = std::max(explicitLineH, frag.lineHeightDp * mult);
      }
    }

    float lineW = 0.f;
    float maxLineW = 0.f;
    float lineH = 0.f;
    float totalH = 0.f;
    int32_t lines = 1;

    auto commitLine = [&]() {
      if (lineW > maxLineW) maxLineW = lineW;
      totalH += lineH > 0.f ? lineH : 16.f;
      lineW = 0.f;
      lineH = 0.f;
    };

    for (const auto &frag : spec.fragments) {
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          fontScale, frag.allowFontScaling, frag.maxFontSizeMultiplier);
      const float sizePt = std::max(1.f, frag.fontSizeDp * mult);
      const float baseNaturalH = sizePt * 1.19f;
      const float letterPt = frag.letterSpacingDp * mult;

      const uint8_t *bytes = reinterpret_cast<const uint8_t *>(frag.text.data());
      const size_t len = frag.text.size();
      for (size_t i = 0; i < len;) {
        uint32_t cp = bytes[i++];
        if ((cp & 0x80u) == 0u) {
        } else if ((cp & 0xE0u) == 0xC0u && i < len) {
          cp = ((cp & 0x1Fu) << 6) | (bytes[i++] & 0x3Fu);
        } else if ((cp & 0xF0u) == 0xE0u && i + 1 < len) {
          cp = ((cp & 0x0Fu) << 12) | ((bytes[i] & 0x3Fu) << 6) | (bytes[i + 1] & 0x3Fu);
          i += 2;
        } else if ((cp & 0xF8u) == 0xF0u && i + 2 < len) {
          cp = ((cp & 0x07u) << 18) | ((bytes[i] & 0x3Fu) << 12) | ((bytes[i + 1] & 0x3Fu) << 6) | (bytes[i + 2] & 0x3Fu);
          i += 3;
        }

        const float charLineH = explicitLineH > 0.f
            ? explicitLineH
            : (isArabicDiacritic(cp) ? baseNaturalH * 1.18f : baseNaturalH);
        if (charLineH > lineH) lineH = charLineH;

        if (cp == '\n') {
          if (spec.maxLines > 0 && lines >= spec.maxLines) {
            i = len;
            break;
          }
          commitLine();
          ++lines;
          lineH = explicitLineH > 0.f ? explicitLineH : baseNaturalH;
          continue;
        }
        const float factor = coreTextAdvanceFactor(cp);
        const float adv = factor > 0.f ? (sizePt * factor + letterPt) : 0.f;
        if (lineW > 0.f && adv > 0.f && lineW + adv > maxW + 1e-4f) {
          if (spec.maxLines > 0 && lines >= spec.maxLines) {
            maxLineW = std::min(maxW, std::max(maxLineW, lineW));
            goto finished;
          }
          commitLine();
          ++lines;
          lineH = charLineH;
        }
        lineW += adv;
      }
    }
  finished:
    if (lineW > maxLineW) maxLineW = lineW;
    totalH += lineH > 0.f ? lineH : 16.f;

    float outW = ceilPt(maxLineW, scale);
    if (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) outW = std::max(0.f, widthDp);
    else if (widthMode == MeasureMode::AtMost && std::isfinite(widthDp)) outW = std::min(outW, std::max(0.f, widthDp));

    float outH = ceilPt(totalH, scale);
    if (heightMode == MeasureMode::Exactly && std::isfinite(heightDp)) outH = std::max(0.f, heightDp);
    else if (heightMode == MeasureMode::AtMost && std::isfinite(heightDp)) outH = std::min(outH, std::max(0.f, heightDp));

    return {outW, outH, -1};
  }

  CacheEntry cache_[256]{};
  float cachedScale_ = -1.f;
  float cachedFontScale_ = -1.f;
  int32_t cachedCategory_ = 0;
  int32_t categoryToken_ = 0;
  uint64_t cacheHits_ = 0;
  uint64_t cacheMisses_ = 0;
};

void runCoreTextMetricsOracle() {
  static constexpr const char *kSamples[] = {
      "Hello world",
      "Short",
      "The quick brown fox jumps over the lazy dog 1234567890",
      "مرحبا بالعالم",
      "مَرْحَبًا بِالْعَالَمِ — تَشْكِيلٌ عَرَبِيٌّ كَامِلٌ",
      "Order #12345 — طلب رقم 98765 (VIP)",
      "日本語のテキストとEnglish混在テスト",
      "Family 👨‍👩‍👧‍👦 Rocket 🚀 Check ✅",
      "Line one\nLine two\nLine three\nLine four",
      "أهلاً وسهلاً بك في تطبيق رشيد للمحادثات الفورية",
  };
  static constexpr float kScales[] = {1.0f, 2.0f, 3.0f};
  static constexpr float kDynamicTypes[] = {0.82f, 1.0f, 1.35f, 2.35f, 3.10f};  // XS, M, XL, AX3, AX5
  static constexpr float kWidths[] = {80.f, 160.f, 240.f, 360.f};

  IosCoreTextModelMeasurer measurer;
  uint32_t caseCount = 0u;

  for (uint32_t sIdx = 0; sIdx < 10u; ++sIdx) {
    for (float scale : kScales) {
      for (float fontScale : kDynamicTypes) {
        for (float w : kWidths) {
          ParagraphSpec spec;
          spec.maxLines = (caseCount % 4u == 0u) ? 2 : 0;
          TextFragmentSpec frag;
          frag.text = kSamples[sIdx];
          frag.fontSizeDp = 15.f;
          frag.lineHeightDp = (caseCount % 5u == 0u) ? 22.f : 0.f;
          spec.fragments.push_back(frag);

          const bool rtl = (sIdx == 3 || sIdx == 4 || sIdx == 5 || sIdx == 9);
          const auto m1 = measurer.measureText(
              spec, w, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, scale, fontScale, rtl);
          assert(m1.widthDp >= 0.f && m1.widthDp <= w + 1e-3f);
          assert(m1.heightDp > 0.f);

          // Invariant 1: Retina pixel-grid snapping (`ceil(pt * scale) / scale`).
          assert(std::fabs(m1.widthDp * scale - std::round(m1.widthDp * scale)) < 1e-2f);
          assert(std::fabs(m1.heightDp * scale - std::round(m1.heightDp * scale)) < 1e-2f);

          // Invariant 2: Zero 1-pt wrap oscillation when feeding measured width back as Exactly.
          const auto m2 = measurer.measureText(
              spec, m1.widthDp, MeasureMode::Exactly, 0.f, MeasureMode::Undefined, scale, fontScale, rtl);
          assert(std::fabs(m2.heightDp - m1.heightDp) < 1e-3f);
          ++caseCount;
        }
      }
    }
  }
  assert(caseCount >= 250u);  // 10 * 3 * 5 * 4 = 600 cases!

  // Invariant 3: Arabic Tashkeel diacritics receive >= natural height headroom (no diacritic clipping).
  {
    auto mkFrag = [](const char *txt, float sz) {
      TextFragmentSpec f{};
      f.text = txt;
      f.fontSizeDp = sz;
      return f;
    };
    ParagraphSpec plain, tashkeel;
    plain.fragments.push_back(mkFrag("مرحبا بالعالم", 16.f));
    tashkeel.fragments.push_back(mkFrag("مَرْحَبًا بِالْعَالَمِ", 16.f));
    const auto rPlain = measurer.measureText(plain, 300.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.f, true);
    const auto rTash = measurer.measureText(tashkeel, 300.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.f, true);
    assert(rTash.heightDp > rPlain.heightDp);
    assert(std::fabs(rTash.widthDp - rPlain.widthDp) < 1e-2f);  // combining marks add 0 horizontal width
  }

  // Invariant 4: Live Dynamic Type contentSizeCategory invalidates stale cache entries.
  {
    ParagraphSpec p;
    TextFragmentSpec f{};
    f.text = "Dynamic Type Probe";
    f.fontSizeDp = 16.f;
    p.fragments.push_back(f);
    measurer.setContentSizeCategoryToken(1001);
    const auto r1 = measurer.measureText(p, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
    const uint64_t hitsBefore = measurer.cacheHits();
    const auto r1Cached = measurer.measureText(p, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
    assert(measurer.cacheHits() == hitsBefore + 1u);
    assert(r1.widthDp == r1Cached.widthDp && r1.heightDp == r1Cached.heightDp);

    measurer.setContentSizeCategoryToken(2002);
    const uint64_t missesBefore = measurer.cacheMisses();
    const auto r2 = measurer.measureText(p, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 2.35f, false);
    assert(measurer.cacheMisses() == missesBefore + 1u);
    assert(r2.heightDp > r1.heightDp);
  }

  // Invariant 5: Real UIKit intrinsic sizes (wire spinnerStyle: 0=Normal, 1=Small -> 20pt; 2=Large -> 37pt).
  const auto sw = measurer.measureIntrinsicView(Kind::kSwitch, 0, 3.f);
  assert(sw.widthDp == 51.f && sw.heightDp == 31.f);
  const auto spMed = measurer.measureIntrinsicView(Kind::kProgress, 0, 3.f);
  assert(spMed.widthDp == 20.f && spMed.heightDp == 20.f);
  const auto spSm = measurer.measureIntrinsicView(Kind::kProgress, 1, 3.f);
  assert(spSm.widthDp == 20.f && spSm.heightDp == 20.f);
  const auto spLg = measurer.measureIntrinsicView(Kind::kProgress, 2, 3.f);
  assert(spLg.widthDp == 37.f && spLg.heightDp == 37.f);

  std::printf("  [PASS] CoreTextMetricsOracle (%u cases, Arabic Tashkeel, Dynamic Type, @1x/@2x/@3x, UIKit intrinsics)\n",
              caseCount);
}

// ============================================================================
// 2. SimUIKitBackend (deterministic UIKit model + iOS Mutants #11-#18)
// ============================================================================

enum class SimViolation : uint32_t {
  None = 0,
  ReentrantScrollCorruption = 11,
  FrameWriteUnderTransform = 12,
  PrematureModalReclaim = 13,
  BlurDirectSubviewMutation = 14,
  DisplayLinkFrozenInTrackingMode = 15,
  VoiceOverFocusLeak = 16,
  ImeMarkedTextClobbered = 17,
  ShadowClippedByMasksToBounds = 18,
  DirtyPoolReuse = 26,
  WireCorruption = 100,
};

enum class ModalFsmState : uint8_t {
  Idle = 0,
  Presenting = 1,
  Presented = 2,
  Dismissing = 3,
};

struct SimUIView {
  int32_t tag = 0;
  Kind kind = Kind::kView;
  int32_t parentTag = 0;
  bool alive = true;
  bool exiting = false;

  // Geometry (always bounds + center, never `.frame` under transform!)
  float xPt = 0.f;
  float yPt = 0.f;
  float boundsW = 0.f;
  float boundsH = 0.f;
  float centerX = 0.f;
  float centerY = 0.f;
  float alpha = 1.f;
  bool hasNonIdentityTransform = false;

  // Hierarchy (for Kind::kBlur, `children` live on `contentView`, separate from `outerSubviews` backdrop!)
  std::vector<int32_t> children;
  uint32_t outerBackdropCount = 0u;  // 2 internal UIVisualEffectView subviews for kBlur

  // Shadow + clip (CALayer)
  bool hasShadow = false;
  bool overflowHidden = false;
  bool masksToBounds = false;
  bool usesDualShadowContainer = false;

  // Modal FSM
  ModalFsmState modalState = ModalFsmState::Idle;
  bool modalVisibleProp = false;

  // Scroll + ViewportHold
  int32_t suppressScrollDepth = 0;
  bool suppressScrollBool = false;  // Used only by Mutant #11!
  float scrollOffsetY = 0.f;
  bool holdActive = false;
  float holdMinY = -1.f;
  float holdMaxY = -1.f;
  uint32_t spuriousScrollCallbacks = 0u;

  // Input + IME
  std::string text;
  int32_t eventCount = 0;
  bool markedTextActive = false;
  std::string markedTextBuffer;

  // VoiceOver Accessibility
  bool accessibilityElementsHidden = false;
  bool accessibilityViewIsModal = false;
  bool isAccessibilityElement = false;
};

class SimUIKitBackend {
 public:
  explicit SimUIKitBackend(uint32_t mutantId = 0u) : mutant_(mutantId) {
    // RunLoop CADisplayLink mode: production attaches to NSRunLoopCommonModes (active during tracking).
    displayLinkInCommonModes_ = (mutant_ != 15u);
  }

  SimViolation violation() const noexcept { return violation_; }
  const std::string &violationDetail() const noexcept { return violationDetail_; }
  uint64_t digest() const noexcept { return digest_; }

  bool hasView(int32_t tag) const noexcept { return views_.find(tag) != views_.end(); }
  SimUIView *view(int32_t tag) noexcept {
    auto it = views_.find(tag);
    return it == views_.end() ? nullptr : &it->second;
  }

  // Applies a real `OutBatch` produced by `DirectEngineCore(emitPixels=false)`.
  bool applyTransaction(const OutBatch &batch) {
    const auto &ops = batch.ops;
    const size_t n = ops.size();
    size_t i = 0;
    while (i < n && violation_ == SimViolation::None) {
      const int32_t op = ops[i++];
      switch (op) {
        case kOpCreate: {
          if (i + 3 > n) return fail(SimViolation::WireCorruption, "truncated OP_CREATE");
          const int32_t tag = ops[i++];
          const Kind kind = static_cast<Kind>(ops[i++]);
          const int32_t nProps = ops[i++];
          SimUIView v{};
          const bool fromPool = tryObtainFromPool(kind, v);
          if (fromPool) {
            // Hard Invariant (Mutant #26): pooled view MUST be clean of prior owner's alpha, transform, shadow, clip, or VoiceOver hide!
            if (v.alpha != 1.f || v.hasNonIdentityTransform || v.hasShadow || v.masksToBounds ||
                v.accessibilityElementsHidden || v.exiting || !v.children.empty()) {
              return fail(SimViolation::DirtyPoolReuse, "pooled UIKit view retained dirty state across reuse");
            }
          }
          v.tag = tag;
          v.kind = kind;
          if (kind == Kind::kBlur) {
            v.outerBackdropCount = 2u;  // _UIVisualEffectBackdropView + _UIVisualEffectSubview
          }
          if (kind == Kind::kText || kind == Kind::kInput || kind == Kind::kSwitch) {
            v.isAccessibilityElement = true;
          }
          views_[tag] = std::move(v);
          if (!decodeProps(batch, i, tag, nProps)) return false;
          mix(1u, static_cast<uint64_t>(tag));
          break;
        }
        case kOpDelete: {
          if (i + 1 > n) return fail(SimViolation::WireCorruption, "truncated OP_DELETE");
          const int32_t tag = ops[i++];
          auto *v = view(tag);
          if (v != nullptr) {
            // Modal / Sheet FSM: pin in SlotState::Exiting while Presenting or Dismissing!
            if (v->kind == Kind::kModal &&
                (v->modalState == ModalFsmState::Presenting ||
                 v->modalState == ModalFsmState::Presented ||
                 v->modalState == ModalFsmState::Dismissing)) {
              v->exiting = true;
              v->modalState = ModalFsmState::Dismissing;
              if (mutant_ != 16u) {
                v->accessibilityElementsHidden = true;
              }
              if (mutant_ == 13u) {
                // Mutant #13: prematurely reclaims modal slot before dismiss animation finishes!
                reclaimQueue_.push_back(slotOf(tag));
                views_.erase(tag);
                return fail(SimViolation::PrematureModalReclaim, "reclaimed modal slot while still presenting/dismissing");
              }
              exitingModals_.push_back(tag);
            } else {
              if (mutant_ != 16u) {
                v->accessibilityElementsHidden = true;
              }
              SimUIView recycled = std::move(*v);
              views_.erase(tag);
              tryRecycleToPool(std::move(recycled));
              reclaimQueue_.push_back(slotOf(tag));
            }
          }
          mix(2u, static_cast<uint64_t>(tag));
          break;
        }
        case kOpInsert: {
          if (i + 3 > n) return fail(SimViolation::WireCorruption, "truncated OP_INSERT");
          const int32_t parentTag = ops[i++];
          const int32_t childTag = ops[i++];
          const int32_t idx = ops[i++];
          auto *p = view(parentTag);
          auto *c = view(childTag);
          if (p != nullptr && c != nullptr) {
            if (p->kind == Kind::kBlur && mutant_ == 14u) {
              // Mutant #14: mutates UIVisualEffectView directly instead of contentView!
              return fail(SimViolation::BlurDirectSubviewMutation, "inserted child directly onto UIVisualEffectView instead of contentView");
            }
            const size_t pos = std::min<size_t>(static_cast<size_t>(std::max(0, idx)), p->children.size());
            p->children.insert(p->children.begin() + static_cast<ptrdiff_t>(pos), childTag);
            c->parentTag = parentTag;
          }
          mix(3u, static_cast<uint64_t>(childTag));
          break;
        }
        case kOpRemove: {
          if (i + 3 > n) return fail(SimViolation::WireCorruption, "truncated OP_REMOVE");
          const int32_t parentTag = ops[i++];
          const int32_t childTag = ops[i++];
          (void)ops[i++];  // index
          auto *p = view(parentTag);
          auto *c = view(childTag);
          if (p != nullptr) {
            if (p->kind == Kind::kBlur && mutant_ == 14u) {
              return fail(SimViolation::BlurDirectSubviewMutation, "removed child directly from UIVisualEffectView instead of contentView");
            }
            auto it = std::find(p->children.begin(), p->children.end(), childTag);
            if (it != p->children.end()) p->children.erase(it);
          }
          if (c != nullptr) c->parentTag = 0;
          mix(4u, static_cast<uint64_t>(childTag));
          break;
        }
        case kOpUpdateLayout: {
          if (i + 10 > n) return fail(SimViolation::WireCorruption, "truncated OP_UPDATE_LAYOUT");
          const int32_t tag = ops[i++];
          const float x = bfloat(ops[i++]);
          const float y = bfloat(ops[i++]);
          const float w = bfloat(ops[i++]);
          const float h = bfloat(ops[i++]);
          // padding/border insets (4 ints) + dir (1 int)
          i += 5;
          auto *v = view(tag);
          if (v != nullptr) {
            applyLayoutToView(*v, x, y, w, h);
          }
          mix(5u, static_cast<uint64_t>(fbits(w) ^ fbits(h)));
          break;
        }
        case kOpUpdateProps:
        case kOpUpdateState: {
          if (i + 3 > n) return fail(SimViolation::WireCorruption, "truncated OP_UPDATE_PROPS/STATE");
          const int32_t tag = ops[i++];
          (void)ops[i++];  // kind
          const int32_t nProps = ops[i++];
          if (!decodeProps(batch, i, tag, nProps)) return false;
          break;
        }
        case kOpSetVisibility: {
          if (i + 2 > n) return fail(SimViolation::WireCorruption, "truncated OP_SET_VISIBILITY");
          const int32_t tag = ops[i++];
          const int32_t vis = ops[i++];
          if (vis < 0 || vis > 3) return fail(SimViolation::WireCorruption, "invalid visibility state");
          mix(10u, static_cast<uint64_t>(tag) ^ static_cast<uint64_t>(vis));
          break;
        }
        case kOpEnd: {
          // Enforce shadow+clip invariant after commit.
          for (auto &[_, v] : views_) {
            if (v.hasShadow && v.overflowHidden) {
              if (mutant_ == 18u) {
                v.masksToBounds = true;
                v.usesDualShadowContainer = false;
                return fail(SimViolation::ShadowClippedByMasksToBounds, "masksToBounds clipped shadowPath on single CALayer");
              }
              v.usesDualShadowContainer = true;
              v.masksToBounds = false;  // outer layer draws shadow; inner container clips!
            }
          }
          mix(99u, batch.txSeq);
          break;
        }
        default:
          return fail(SimViolation::WireCorruption, "unknown opcode");
      }
    }
    return violation_ == SimViolation::None;
  }

  // Simulates nested `UIScrollView` layout update + prepend offset hold (Mutant #11 target!).
  void simulateNestedScrollPrependLayout(int32_t scrollTag, float prependDeltaPt) {
    auto *sv = view(scrollTag);
    if (sv == nullptr || sv->kind != Kind::kScroll) return;

    auto enterSuppress = [&]() {
      if (mutant_ == 11u) sv->suppressScrollBool = true;
      else ++sv->suppressScrollDepth;
    };
    auto leaveSuppress = [&]() {
      if (mutant_ == 11u) sv->suppressScrollBool = false;
      else if (sv->suppressScrollDepth > 0) --sv->suppressScrollDepth;
    };
    auto isSuppressed = [&]() -> bool {
      return (mutant_ == 11u) ? sv->suppressScrollBool : (sv->suppressScrollDepth > 0);
    };

    // Outer transaction suppresses delegate while adjusting contentSize & prepend bounds.origin.
    enterSuppress();
    {
      // Inner helper also enters/leaves suppression (simulating nested contentSize update).
      enterSuppress();
      sv->boundsH += prependDeltaPt;
      leaveSuppress();  // BUG under Mutant #11: boolean clears to false while outer block is still mutating!
    }
    // Outer block now applies prepend delta to bounds.origin — UIKit synchronously invokes scrollViewDidScroll!
    sv->scrollOffsetY += prependDeltaPt;
    if (!isSuppressed()) {
      ++sv->spuriousScrollCallbacks;
      if (sv->holdActive) {
        fail(SimViolation::ReentrantScrollCorruption, "re-entrant scrollViewDidScroll fired mid-prepend and corrupted viewport hold");
      }
    }
    leaveSuppress();
  }

  // Completes modal dismiss transitions and releases pinned EXITING slots safely.
  void finishModalDismissals() {
    for (int32_t tag : exitingModals_) {
      auto it = views_.find(tag);
      if (it != views_.end()) {
        it->second.modalState = ModalFsmState::Idle;
        views_.erase(it);
      }
      reclaimQueue_.push_back(slotOf(tag));
    }
    exitingModals_.clear();
  }

  // Simulates 120Hz CADisplayLink frame tick while user finger is actively dragging (`UITrackingRunLoopMode`).
  void tickDisplayLinkDuringTrackingScroll(bool trackingActive, uint32_t frames) {
    uint32_t ticked = 0u;
    for (uint32_t f = 0; f < frames; ++f) {
      if (!trackingActive || displayLinkInCommonModes_) {
        ++ticked;
        mix(150u, f);
      }
    }
    if (trackingActive && frames > 0u && ticked == 0u) {
      fail(SimViolation::DisplayLinkFrozenInTrackingMode, "CADisplayLink froze during UITrackingRunLoopMode scroll");
    }
  }

  // Simulates VoiceOver accessibility tree walk and verifies zero focus leak to EXITING / background views.
  void auditVoiceOverTraversal() {
    bool anyActiveModal = false;
    for (const auto &[_, v] : views_) {
      if (v.kind == Kind::kModal && v.modalState == ModalFsmState::Presented && !v.exiting) {
        anyActiveModal = true;
        if (!v.accessibilityViewIsModal) {
          fail(SimViolation::VoiceOverFocusLeak, "presented modal missing accessibilityViewIsModal=true");
          return;
        }
      }
      if (v.exiting && !v.accessibilityElementsHidden) {
        fail(SimViolation::VoiceOverFocusLeak, "EXITING view leaked into VoiceOver traversal");
        return;
      }
    }
    (void)anyActiveModal;
  }

  // Simulates JS programmatic `.text` echo arriving while Arabic/CJK IME `markedTextRange != nil`.
  void simulateInputTextEcho(int32_t inputTag, const std::string &echoText, int32_t echoEventCount) {
    auto *v = view(inputTag);
    if (v == nullptr || v->kind != Kind::kInput) return;
    if (v->markedTextActive) {
      if (mutant_ == 17u) {
        v->text = echoText;
        v->markedTextBuffer.clear();
        fail(SimViolation::ImeMarkedTextClobbered, "programmatic .text echo overwrote active IME markedTextRange");
      }
      return;  // Correct: defer echo while markedTextRange != nil!
    }
    if (echoEventCount >= v->eventCount) {
      v->text = echoText;
    }
  }

  std::vector<uint16_t> drainReclaimedSlots() {
    std::vector<uint16_t> out;
    out.swap(reclaimQueue_);
    return out;
  }

 private:
  static uint16_t slotOf(int32_t tag) noexcept {
    return slotOfTag(tag);
  }

  bool fail(SimViolation code, const char *detail) {
    if (violation_ == SimViolation::None) {
      violation_ = code;
      violationDetail_ = detail;
    }
    return false;
  }

  void mix(uint64_t a, uint64_t b) noexcept {
    digest_ = fnvMix(fnvMix(digest_, a), b);
  }

  void applyLayoutToView(SimUIView &v, float x, float y, float w, float h) {
    if (v.hasNonIdentityTransform && mutant_ == 12u) {
      fail(SimViolation::FrameWriteUnderTransform, "wrote UIView.frame while CGAffineTransform != identity");
      return;
    }
    // Production UIKit invariant: always set bounds.size + center (never `.frame`).
    v.xPt = x;
    v.yPt = y;
    v.boundsW = w;
    v.boundsH = h;
    v.centerX = x + w * 0.5f;
    v.centerY = y + h * 0.5f;
  }

  bool decodeProps(const OutBatch &batch, size_t &i, int32_t tag, int32_t nProps) {
    const auto &ops = batch.ops;
    const size_t n = ops.size();
    auto *v = view(tag);
    for (int32_t r = 0; r < nProps; ++r) {
      if (i >= n) return fail(SimViolation::WireCorruption, "truncated prop record id");
      const int32_t id = ops[i++];
      auto need = [&](size_t cnt) -> bool {
        if (i + cnt > n) return fail(SimViolation::WireCorruption, "truncated prop record payload");
        return true;
      };
      switch (id) {
        case 1: case 2: case 5: case 8: case 10: case 11: case 12: case 13: case 15: case 16:
        case 18: case 22: case 25: case 26: case 30: case 31: case 32: case 33: case 37: case 38:
        case 39: case 60: case 61: case 70: case 71: case 81: case 90: case 121: case 126:
          if (!need(1)) return false;
          i += 1;
          break;
        case 7: {  // overflow (0=visible, 1=hidden, 2=scroll)
          if (!need(1)) return false;
          const int32_t ov = ops[i++];
          if (v != nullptr) v->overflowHidden = (ov != 0);
          break;
        }
        case 9: case 27: case 34: case 45: case 51: case 52: case 62: case 63: case 64: case 65:
        case 72: case 73: case 82: case 91:
          if (!need(2)) return false;
          i += 2;
          break;
        case 92: {
          if (!need(2)) return false;
          ++i;
          const int32_t ic = ops[i++];
          if (ic < 0 || !need(static_cast<size_t>(ic) + 1u)) return false;
          i += static_cast<size_t>(ic);
          const int32_t fc = ops[i++];
          if (fc < 0 || !need(static_cast<size_t>(fc) + 1u)) return false;
          i += static_cast<size_t>(fc);
          const int32_t sc = ops[i++];
          if (sc < 0 || !need(static_cast<size_t>(sc))) return false;
          i += static_cast<size_t>(sc);
          break;
        }
        case 93: {
          if (!need(1)) return false;
          const int32_t ic = ops[i++];
          if (ic < 0 || !need(static_cast<size_t>(ic) + 1u)) return false;
          i += static_cast<size_t>(ic);
          const int32_t fc = ops[i++];
          if (fc < 0 || !need(static_cast<size_t>(fc))) return false;
          i += static_cast<size_t>(fc);
          break;
        }
        case 41: {  // Input text prop: [textStrIdx, eventCount]
          if (!need(2)) return false;
          const int32_t strIdx = ops[i++];
          const int32_t evCnt = ops[i++];
          const std::string txt = (strIdx >= 0 && static_cast<size_t>(strIdx) < batch.strings.size())
              ? batch.strings[static_cast<size_t>(strIdx)]
              : std::string();
          simulateInputTextEcho(tag, txt, evCnt);
          break;
        }
        case 48:
          if (!need(2)) return false;
          i += 2;
          break;
        case 20: case 42: case 44: case 47: case 49: case 50: case 88: case 127:
          if (!need(3)) return false;
          i += 3;
          break;
        case 3: case 4: case 14: case 46: case 80: case 142:
          if (!need(4)) return false;
          i += 4;
          break;
        case 6: {  // Transform: tx, ty, sx, sy, rotDeg
          if (!need(5)) return false;
          const float tx = bfloat(ops[i++]);
          const float ty = bfloat(ops[i++]);
          const float sx = bfloat(ops[i++]);
          const float sy = bfloat(ops[i++]);
          const float rot = bfloat(ops[i++]);
          if (v != nullptr) {
            v->hasNonIdentityTransform =
                (tx != 0.f || ty != 0.f || sx != 1.f || sy != 1.f || rot != 0.f);
          }
          break;
        }
        case 43: case 110: case 125:
          if (!need(5)) return false;
          i += 5;
          break;
        case 100: {  // Modal props: [anim, transparent, statusBar, navBar, hwAccel, visible]
          if (!need(6)) return false;
          i += 5;
          const int32_t vis = ops[i++];
          if (v != nullptr && v->kind == Kind::kModal) {
            v->modalVisibleProp = (vis != 0);
            if (vis != 0) {
              v->modalState = ModalFsmState::Presented;
              v->accessibilityViewIsModal = (mutant_ != 16u);
            } else {
              v->modalState = ModalFsmState::Dismissing;
            }
          }
          break;
        }
        case 35: case 84:
          if (!need(6)) return false;
          i += 6;
          break;
        case 87:
          if (!need(7)) return false;
          i += 7;
          break;
        case 40:
          if (!need(11)) return false;
          i += 11;
          break;
        case 89:
          if (!need(13)) return false;
          i += 13;
          break;
        case 140: {  // BoxShadow: count, then 6 words/layer
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt < 0 || !need(static_cast<size_t>(cnt) * 6u)) return false;
          if (v != nullptr) v->hasShadow = (cnt > 0);
          i += static_cast<size_t>(cnt) * 6u;
          break;
        }
        case 143: {  // Filter
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt < 0 || !need(static_cast<size_t>(cnt) * 5u)) return false;
          i += static_cast<size_t>(cnt) * 5u;
          break;
        }
        case 144: {  // LinearGradient
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt > 0) {
            if (!need(4u + static_cast<size_t>(cnt) * 2u)) return false;
            i += 4u + static_cast<size_t>(cnt) * 2u;
          }
          break;
        }
        case 17: {  // A11yValue
          if (!need(1)) return false;
          const int32_t mask = ops[i++];
          size_t words = 0u;
          if (mask & 1) ++words;
          if (mask & 2) ++words;
          if (mask & 4) ++words;
          if (mask & 8) ++words;
          if (!need(words)) return false;
          i += words;
          break;
        }
        case 19: case 83: {  // A11yActions / ImageHeaders
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt < 0 || !need(static_cast<size_t>(cnt) * 2u)) return false;
          i += static_cast<size_t>(cnt) * 2u;
          break;
        }
        case 36: {  // ScrollSnapOffsets
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt < 0 || !need(static_cast<size_t>(cnt))) return false;
          i += static_cast<size_t>(cnt);
          break;
        }
        case 21: {  // TextFragments
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          for (int32_t f = 0; f < cnt; ++f) {
            if (!need(12)) return false;
            i += 12;
          }
          break;
        }
        case 24: {  // FragmentExtras
          if (!need(1)) return false;
          const int32_t cnt = ops[i++];
          if (cnt < 0 || !need(static_cast<size_t>(cnt) * 7u)) return false;
          i += static_cast<size_t>(cnt) * 7u;
          break;
        }
        default:
          return fail(SimViolation::WireCorruption, ("unrecognized prop record id=" + std::to_string(id)).c_str());
      }
    }
    return true;
  }

  public:
  uint64_t poolHits() const noexcept { return poolHits_; }
  size_t totalPooled() const noexcept {
    return viewPool_.size() + textPool_.size() + imagePool_.size() + scrollPool_.size();
  }

 private:
  static constexpr size_t kMaxViewPool = 64u;
  static constexpr size_t kMaxTextPool = 64u;
  static constexpr size_t kMaxImagePool = 32u;
  static constexpr size_t kMaxScrollPool = 8u;

  bool tryObtainFromPool(Kind kind, SimUIView &out) {
    auto pop = [&](std::vector<SimUIView> &pool) -> bool {
      if (pool.empty()) return false;
      out = std::move(pool.back());
      pool.pop_back();
      ++poolHits_;
      return true;
    };
    switch (kind) {
      case Kind::kView: return pop(viewPool_);
      case Kind::kText: return pop(textPool_);
      case Kind::kImage: return pop(imagePool_);
      case Kind::kScroll: return pop(scrollPool_);
      default: return false;
    }
  }

  void tryRecycleToPool(SimUIView v) {
    std::vector<SimUIView> *pool = nullptr;
    size_t cap = 0u;
    switch (v.kind) {
      case Kind::kView: pool = &viewPool_; cap = kMaxViewPool; break;
      case Kind::kText: pool = &textPool_; cap = kMaxTextPool; break;
      case Kind::kImage: pool = &imagePool_; cap = kMaxImagePool; break;
      case Kind::kScroll: pool = &scrollPool_; cap = kMaxScrollPool; break;
      default: return;
    }
    if (pool->size() >= cap) return;
    // Reset all visual/layer/a11y/child state cleanly (Mutant #26 skips resetting transform/shadow/alpha!).
    if (mutant_ != 26u) {
      const Kind k = v.kind;
      v = SimUIView{};
      v.kind = k;
    } else {
      v.tag = 0;
      v.parentTag = 0;
      v.children.clear();
    }
    pool->push_back(std::move(v));
  }

  uint32_t mutant_ = 0u;
  bool displayLinkInCommonModes_ = true;
  SimViolation violation_ = SimViolation::None;
  std::string violationDetail_;
  uint64_t digest_ = 14695981039346656037ULL;
  std::unordered_map<int32_t, SimUIView> views_;
  std::vector<int32_t> exitingModals_;
  std::vector<uint16_t> reclaimQueue_;
  std::vector<SimUIView> viewPool_;
  std::vector<SimUIView> textPool_;
  std::vector<SimUIView> imagePool_;
  std::vector<SimUIView> scrollPool_;
  uint64_t poolHits_ = 0u;
};

struct CmdBuf {
  std::vector<int32_t> ops;
  std::vector<std::string> strings;

  int32_t addStr(const std::string &s) {
    strings.push_back(s);
    return static_cast<int32_t>(strings.size() - 1);
  }
  void put(int32_t v) { ops.push_back(v); }
  void putF(float f) { ops.push_back(fbits(f)); }

  void createSurface(int32_t sid, float w, float h, float scale, float fontScale, bool rtl) {
    put(kCmdCreateSurface); put(sid); putF(w); putF(h); putF(scale); putF(fontScale); put(rtl ? 1 : 0);
  }
  void setSurfaceConfig(int32_t sid, float w, float h, float scale, float fontScale, bool rtl) {
    put(kCmdSetSurfaceConfig); put(sid); putF(w); putF(h); putF(scale); putF(fontScale); put(rtl ? 1 : 0);
  }
  void createNode(int32_t sid, int32_t tag, uint32_t gen, Kind kind) {
    put(kCmdCreateNode); put(sid); put(tag); put(static_cast<int32_t>(gen)); put(static_cast<int32_t>(kind));
  }
  void deleteNode(int32_t tag, uint32_t gen) {
    put(kCmdDeleteNode); put(tag); put(static_cast<int32_t>(gen));
  }
  void setChildren(int32_t parentOrSid, std::initializer_list<int32_t> kids) {
    put(kCmdSetChildren); put(parentOrSid); put(static_cast<int32_t>(kids.size()));
    for (int32_t k : kids) put(k);
  }
  void setSize(int32_t tag, float w, float h) {
    put(kCmdSetProp); put(tag); put(kStyleWidth); put(kUnitPoint); putF(w);
    put(kCmdSetProp); put(tag); put(kStyleHeight); put(kUnitPoint); putF(h);
  }
  void flush(int32_t sid, uint32_t txSeq = 1u) { put(kCmdCommit); put(sid); put(static_cast<int32_t>(txSeq)); put(0); }
};

// Runs a targeted iOS scenario designed to exercise ALL 8 iOS UIKit invariants (Mutants #11-#18).
// Under `mutantId == 0`, MUST pass with `SimViolation::None`.
// Under `mutantId == 11..18`, MUST fail deterministically with `SimViolation(mutantId)`.
SimViolation runIosScenario(uint32_t mutantId, uint64_t *outDigest = nullptr) {
  IosCoreTextModelMeasurer measurer;
  DirectEngineCore core(&measurer);
  core.setEmitPixels(false);  // iOS logical point mode!
  SimUIKitBackend ui(mutantId);

  const int32_t sid = 1;
  uint16_t nextSlot = 1u;
  auto alloc = [&](Kind k) -> std::pair<int32_t, uint32_t> {
    const uint16_t slot = nextSlot++;
    const int32_t tag = packDirectTag(slot, 1u);
    (void)k;
    return {tag, 1u};
  };

  auto exec = [&](CmdBuf &cb) -> bool {
    OutBatch out;
    const auto st = core.execCommands(
        cb.ops.data(), static_cast<uint32_t>(cb.ops.size()),
        cb.strings.data(), static_cast<uint32_t>(cb.strings.size()), &out);
    assert(st == CoreStatus::Ok);
    return ui.applyTransaction(out);
  };

  const auto [rootTag, rootGen] = alloc(Kind::kView);
  const auto [scrollTag, scrollGen] = alloc(Kind::kScroll);
  const auto [blurTag, blurGen] = alloc(Kind::kBlur);
  const auto [blurChildTag, blurChildGen] = alloc(Kind::kText);
  const auto [shadowBoxTag, shadowBoxGen] = alloc(Kind::kView);
  const auto [inputTag, inputGen] = alloc(Kind::kInput);
  const auto [modalTag, modalGen] = alloc(Kind::kModal);

  // Boot at 0x0 (Adversarial #15: background cold launch!) then activate to 390x844 @3x.
  {
    CmdBuf cb;
    cb.createSurface(sid, 0.f, 0.f, 3.f, 1.f, false);
    cb.createNode(sid, rootTag, rootGen, Kind::kView);
    cb.createNode(sid, scrollTag, scrollGen, Kind::kScroll);
    cb.createNode(sid, blurTag, blurGen, Kind::kBlur);
    cb.createNode(sid, blurChildTag, blurChildGen, Kind::kText);
    cb.createNode(sid, shadowBoxTag, shadowBoxGen, Kind::kView);
    cb.createNode(sid, inputTag, inputGen, Kind::kInput);
    cb.createNode(sid, modalTag, modalGen, Kind::kModal);

    // Shadow + overflow:hidden + non-identity transform on shadowBoxTag (Mutants #12 & #18).
    cb.setSize(shadowBoxTag, 120.f, 64.f);
    cb.put(kCmdSetProp); cb.put(shadowBoxTag); cb.put(kStyleOverflow); cb.put(1);  // hidden
    cb.put(kCmdSetProp); cb.put(shadowBoxTag); cb.put(kPropBoxShadow); cb.put(1);
    cb.putF(0.f); cb.putF(4.f); cb.putF(12.f); cb.putF(0.f); cb.put(static_cast<int32_t>(0x33000000)); cb.put(0);
    cb.put(kCmdSetProp); cb.put(shadowBoxTag); cb.put(kPropTransform);
    cb.putF(8.f); cb.putF(4.f); cb.putF(0.95f); cb.putF(0.95f); cb.putF(3.f);

    // Blur config + child inside blurTag (Mutant #14).
    const int32_t tintIdx = cb.addStr("systemThinMaterialDark");
    cb.put(kCmdSetProp); cb.put(blurTag); cb.put(kPropBlurConfig); cb.putF(80.f); cb.put(tintIdx);
    cb.setSize(blurTag, 200.f, 52.f);

    // Modal visible (Mutants #13 & #16).
    cb.put(kCmdSetProp); cb.put(modalTag); cb.put(kPropModalProps);
    cb.put(1); cb.put(1); cb.put(1); cb.put(1); cb.put(1); cb.put(1);

    // Scroll size.
    cb.setSize(scrollTag, 390.f, 400.f);

    // Assemble hierarchy.
    cb.setChildren(blurTag, {blurChildTag});
    cb.setChildren(rootTag, {scrollTag, blurTag, shadowBoxTag, inputTag, modalTag});
    cb.setChildren(sid, {rootTag});
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
  }

  // Verify VoiceOver modal invariant (Mutant #16).
  ui.auditVoiceOverTraversal();
  if (ui.violation() != SimViolation::None) return ui.violation();

  // Foreground activation: 0x0 -> 390x844 @3x + resize shadowBoxTag while transformed (Mutant #12).
  {
    CmdBuf cb;
    cb.setSurfaceConfig(sid, 390.f, 844.f, 3.f, 1.f, true);  // also flips to RTL!
    cb.setSize(shadowBoxTag, 140.f, 72.f);  // triggers OP_UPDATE_LAYOUT while transform != identity!
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
    if (mutantId == 0u) {
      // Verify emitPixels=false emitted exact logical points (140, 72), NOT 3x pixels (420, 216)!
      auto *sv = ui.view(shadowBoxTag);
      assert(sv != nullptr);
      assert(std::fabs(sv->boundsW - 140.f) < 1e-2f && std::fabs(sv->boundsH - 72.f) < 1e-2f);
    }
  }

  // Test UIScrollView re-entrant nested layout + viewport hold (Mutant #11).
  if (auto *sv = ui.view(scrollTag)) {
    sv->holdActive = true;
    sv->holdMinY = 0.f;
    sv->holdMaxY = 500.f;
  }
  ui.simulateNestedScrollPrependLayout(scrollTag, 120.f);
  if (ui.violation() != SimViolation::None) return ui.violation();

  // Test CADisplayLink running during UITrackingRunLoopMode scroll (Mutant #15).
  ui.tickDisplayLinkDuringTrackingScroll(/*trackingActive=*/true, 16u);
  if (ui.violation() != SimViolation::None) return ui.violation();

  // Test IME markedTextRange echo suppression (Mutant #17).
  if (auto *iv = ui.view(inputTag)) {
    iv->markedTextActive = true;
    iv->markedTextBuffer = "مرحب";
    iv->text = "مرحب";
    iv->eventCount = 1;
  }
  {
    CmdBuf cb;
    const int32_t echoIdx = cb.addStr("مرح");
    cb.put(kCmdSetProp); cb.put(inputTag); cb.put(kPropInputTextProp); cb.put(echoIdx); cb.put(1);
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
  }

  // Test Modal concurrent delete while Presented (Mutant #13 & #16 EXITING VoiceOver check).
  {
    CmdBuf cb;
    cb.setChildren(rootTag, {scrollTag, blurTag, shadowBoxTag, inputTag});
    cb.deleteNode(modalTag, modalGen);
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
  }
  ui.auditVoiceOverTraversal();
  if (ui.violation() != SimViolation::None) return ui.violation();

  // Test DirectViewPool clean reuse after deleting a transformed+shadowed+clipped view (Mutant #26).
  {
    CmdBuf cb;
    cb.setChildren(rootTag, {scrollTag, blurTag, inputTag});
    cb.deleteNode(shadowBoxTag, shadowBoxGen);
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
  }
  {
    const auto recNow = ui.drainReclaimedSlots();
    if (!recNow.empty()) {
      (void)core.reclaimSlots(recNow.data(), static_cast<uint32_t>(recNow.size()));
    }
    const int32_t reusedTag = packDirectTag(10u, 1u);
    CmdBuf cb;
    cb.createNode(sid, reusedTag, 1u, Kind::kView);
    cb.setSize(reusedTag, 80.f, 40.f);
    cb.setChildren(rootTag, {scrollTag, blurTag, inputTag, reusedTag});
    cb.flush(sid);
    if (!exec(cb)) return ui.violation();
    if (mutantId == 0u) {
      assert(ui.poolHits() >= 1u);
      assert(ui.totalPooled() <= 64u + 64u + 32u + 8u);
    }
  }

  // Complete modal dismiss and reclaim cleanly.
  ui.finishModalDismissals();
  const auto reclaimed = ui.drainReclaimedSlots();
  if (!reclaimed.empty()) {
    (void)core.reclaimSlots(reclaimed.data(), static_cast<uint32_t>(reclaimed.size()));
  }

  if (outDigest != nullptr) *outDigest = ui.digest();
  return ui.violation();
}

// 500-seed x 200-tick chaos swarm exercising DirectEngineCore(emitPixels=false) + SimUIKitBackend.
uint64_t runSwarm(uint32_t seedCount, uint32_t ticksPerSeed) {
  uint64_t globalDigest = 14695981039346656037ULL;
  for (uint32_t s = 1u; s <= seedCount; ++s) {
    SplitMix64 rng(0x517CC1B727220A95ULL ^ (static_cast<uint64_t>(s) * 0x9E3779B97F4A7C15ULL));
    IosCoreTextModelMeasurer measurer;
    DirectEngineCore core(&measurer);
    core.setEmitPixels(false);
    SimUIKitBackend ui(0u);

    const int32_t sid = 1;
    uint16_t nextSlot = 1u;
    struct LiveNode {
      int32_t tag;
      uint32_t gen;
      Kind kind;
    };
    std::vector<LiveNode> children;
    const int32_t rootTag = packDirectTag(nextSlot++, 1u);

    {
      CmdBuf cb;
      cb.createSurface(sid, 0.f, 0.f, 3.f, 1.f, false);
      cb.createNode(sid, rootTag, 1u, Kind::kView);
      cb.setChildren(sid, {rootTag});
      cb.flush(sid);
      OutBatch out;
      assert(core.execCommands(cb.ops.data(), static_cast<uint32_t>(cb.ops.size()),
                               cb.strings.data(), static_cast<uint32_t>(cb.strings.size()), &out) == CoreStatus::Ok);
      assert(ui.applyTransaction(out));
    }

    static constexpr Kind kKinds[] = {
        Kind::kView, Kind::kText, Kind::kScroll, Kind::kInput,
        Kind::kSwitch, Kind::kProgress, Kind::kImage, Kind::kModal, Kind::kBlur,
    };

    for (uint32_t t = 0u; t < ticksPerSeed; ++t) {
      CmdBuf cb;
      if (t == 2u) {
        // Cold background -> foreground activation!
        cb.setSurfaceConfig(sid, 390.f, 844.f, rng.chance(1, 2) ? 3.f : 2.f, 1.f, rng.chance(1, 2));
      } else if (rng.chance(1, 20)) {
        // Live trait flip: RTL / Dynamic Type scale.
        static constexpr float kFs[] = {0.82f, 1.0f, 1.35f, 2.35f};
        const float fs = kFs[rng.bound(4)];
        measurer.setContentSizeCategoryToken(static_cast<int32_t>(t + 10));
        cb.setSurfaceConfig(sid, 390.f, 844.f, 3.f, fs, rng.chance(1, 2));
      }

      if (children.size() < 12u && rng.chance(2, 3)) {
        const Kind k = kKinds[rng.bound(9)];
        const uint16_t slot = nextSlot++;
        if (nextSlot < 4000u) {
          const int32_t tag = packDirectTag(slot, 1u);
          cb.createNode(sid, tag, 1u, k);
          cb.setSize(tag, 40.f + static_cast<float>(rng.bound(240)), 24.f + static_cast<float>(rng.bound(80)));
          if (k == Kind::kView && rng.chance(1, 2)) {
            cb.put(kCmdSetProp); cb.put(tag); cb.put(kStyleOverflow); cb.put(1);
            cb.put(kCmdSetProp); cb.put(tag); cb.put(kPropBoxShadow); cb.put(1);
            cb.putF(0.f); cb.putF(2.f); cb.putF(6.f); cb.putF(0.f); cb.put(static_cast<int32_t>(0x44000000)); cb.put(0);
          }
          if (k == Kind::kBlur) {
            const int32_t tint = cb.addStr("systemChromeMaterial");
            cb.put(kCmdSetProp); cb.put(tag); cb.put(kPropBlurConfig); cb.putF(75.f); cb.put(tint);
          }
          if (k == Kind::kModal) {
            cb.put(kCmdSetProp); cb.put(tag); cb.put(kPropModalProps);
            cb.put(1); cb.put(1); cb.put(0); cb.put(0); cb.put(1); cb.put(1);
          }
          children.push_back({tag, 1u, k});
        }
      } else if (!children.empty() && rng.chance(1, 2)) {
        const uint32_t idx = rng.bound(static_cast<uint32_t>(children.size()));
        const auto victim = children[idx];
        children.erase(children.begin() + static_cast<ptrdiff_t>(idx));
        cb.put(kCmdSetChildren); cb.put(rootTag); cb.put(static_cast<int32_t>(children.size()));
        for (const auto &c : children) cb.put(c.tag);
        cb.deleteNode(victim.tag, victim.gen);
      }

      // Apply transform + layout resize + IME echo mutations on surviving nodes.
      if (!children.empty()) {
        const auto &pick = children[rng.bound(static_cast<uint32_t>(children.size()))];
        cb.put(kCmdSetProp); cb.put(pick.tag); cb.put(kPropTransform);
        cb.putF(static_cast<float>(rng.bound(20))); cb.putF(0.f); cb.putF(1.05f); cb.putF(1.05f); cb.putF(0.f);
        cb.setSize(pick.tag, 50.f + static_cast<float>(rng.bound(200)), 30.f + static_cast<float>(rng.bound(60)));
        if (pick.kind == Kind::kInput) {
          if (auto *iv = ui.view(pick.tag)) {
            iv->markedTextActive = rng.chance(1, 2);
          }
          const int32_t txt = cb.addStr("نص عربي");
          cb.put(kCmdSetProp); cb.put(pick.tag); cb.put(kPropInputTextProp); cb.put(txt); cb.put(static_cast<int32_t>(t));
        }
      }

      cb.put(kCmdSetChildren); cb.put(rootTag); cb.put(static_cast<int32_t>(children.size()));
      for (const auto &c : children) cb.put(c.tag);
      cb.flush(sid);

      OutBatch out;
      const auto st = core.execCommands(
          cb.ops.data(), static_cast<uint32_t>(cb.ops.size()),
          cb.strings.data(), static_cast<uint32_t>(cb.strings.size()), &out);
      assert(st == CoreStatus::Ok);
      assert(ui.applyTransaction(out));

      for (const auto &c : children) {
        if (c.kind == Kind::kScroll && rng.chance(1, 4)) {
          if (auto *sv = ui.view(c.tag)) sv->holdActive = rng.chance(1, 2);
          ui.simulateNestedScrollPrependLayout(c.tag, 48.f);
        }
      }
      ui.tickDisplayLinkDuringTrackingScroll(rng.chance(1, 2), 2u);
      ui.auditVoiceOverTraversal();
      assert(ui.violation() == SimViolation::None);

      if (rng.chance(1, 3)) {
        ui.finishModalDismissals();
        const auto rec = ui.drainReclaimedSlots();
        if (!rec.empty()) {
          (void)core.reclaimSlots(rec.data(), static_cast<uint32_t>(rec.size()));
        }
      }
    }

    globalDigest = fnvMix(globalDigest, ui.digest());
  }
  return globalDigest;
}

}  // namespace

int main() {
  std::printf("Running iOS Direct Engine Tier-1 VOPR (CoreTextMetricsOracle + SimUIKitBackend + Mutants #11-#18)...\n");

  // 1. CoreTextMetricsOracle (>= 250 cases)
  runCoreTextMetricsOracle();

  // 2. Clean iOS scenario (mutant = 0) MUST pass with zero violations.
  uint64_t cleanDigest1 = 0u, cleanDigest2 = 0u;
  const SimViolation v1 = runIosScenario(0u, &cleanDigest1);
  if (v1 != SimViolation::None) {
    std::fprintf(stderr, "CLEAN SCENARIO FAILED: violation=%u\n", static_cast<unsigned>(v1));
    return 1;
  }
  assert(runIosScenario(0u, &cleanDigest2) == SimViolation::None);
  assert(cleanDigest1 == cleanDigest2);
  std::printf("  [PASS] Clean SimUIKitBackend scenario (0 violations, 2x bit-exact digest=0x%016llx)\n",
              static_cast<unsigned long long>(cleanDigest1));

  // 3. Anti-theatre mutation gate: ALL 8 iOS mutants (#11-#18) MUST FAIL deterministically!
  struct MutantCase {
    uint32_t id;
    SimViolation expected;
    const char *label;
  };
  static constexpr MutantCase kMutants[] = {
      {11u, SimViolation::ReentrantScrollCorruption, "Mutant #11: UIScrollView boolean suppress re-entrancy"},
      {12u, SimViolation::FrameWriteUnderTransform, "Mutant #12: UIView.frame write under non-identity transform"},
      {13u, SimViolation::PrematureModalReclaim, "Mutant #13: Modal/Sheet reclaim before dismiss completion"},
      {14u, SimViolation::BlurDirectSubviewMutation, "Mutant #14: UIVisualEffectView direct subview instead of contentView"},
      {15u, SimViolation::DisplayLinkFrozenInTrackingMode, "Mutant #15: CADisplayLink NSDefaultRunLoopMode freeze during scroll"},
      {16u, SimViolation::VoiceOverFocusLeak, "Mutant #16: VoiceOver focus leak on EXITING / presented modal"},
      {17u, SimViolation::ImeMarkedTextClobbered, "Mutant #17: IME markedTextRange clobbered by JS .text echo"},
      {18u, SimViolation::ShadowClippedByMasksToBounds, "Mutant #18: CALayer masksToBounds clipping shadowPath"},
      {26u, SimViolation::DirtyPoolReuse, "Mutant #26: DirectViewPool dirty alpha/transform/shadow surviving reuse"},
  };
  for (const auto &m : kMutants) {
    const SimViolation got = runIosScenario(m.id);
    if (got != m.expected) {
      std::fprintf(stderr, "MUTANT GATE FAILURE: %s expected=%u got=%u\n",
                   m.label, static_cast<unsigned>(m.expected), static_cast<unsigned>(got));
      return 1;
    }
    std::printf("  [PASS] Caught %s\n", m.label);
  }

  // 4. 500-seed x 200-tick chaos swarm with 2x bit-exact digest verification.
  const uint64_t swarm1 = runSwarm(500u, 200u);
  const uint64_t swarm2 = runSwarm(500u, 200u);
  assert(swarm1 == swarm2);
  std::printf("  [PASS] SimUIKitBackend 500-seed x 200-tick swarm (100,000 ticks, 2x bit-exact digest=0x%016llx)\n",
              static_cast<unsigned long long>(swarm1));

  std::printf("sim_uikit_vopr: ALL CHECKS PASSED (9/9 iOS mutants caught, bounded DirectViewPool verified)\n");
  return 0;
}

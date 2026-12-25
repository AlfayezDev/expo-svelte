#pragma once

// Pluggable Text, Input, Intrinsic View, and Foreign Leaf Measurement Interfaces.
// Zero Android, JNI, or React Native headers.
//
// Android production plugs in a thread-safe JNI callback to `TextLayouts.kt` (returning a prepared
// layout handle so StaticLayout is built ONCE for measure == draw parity).
// Linux DST and differential layout suites plug in `DeterministicHostMeasurer`.

#include "WireConstants.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

namespace expo::sveltecore {

enum class MeasureMode : uint8_t {
  Undefined = 0,
  Exactly = 1,
  AtMost = 2,
};

struct TextFragmentSpec {
  std::string text;
  float fontSizeDp = 14.f;
  int32_t color = static_cast<int32_t>(0xFF000000);
  int32_t fontWeight = 0;  // 0 = unset
  bool italic = false;
  std::string fontFamily;
  float letterSpacingDp = 0.f;
  float lineHeightDp = 0.f;  // 0 = unset
  bool allowFontScaling = true;
  float maxFontSizeMultiplier = std::numeric_limits<float>::quiet_NaN();
  int32_t flags = 0;      // bit0 underline, bit1 strikethrough, bit2 hasBg
  int32_t transform = 0;  // 0 none, 1 upper, 2 lower, 3 capitalize
  int32_t backgroundColor = 0;
  float opacity = std::numeric_limits<float>::quiet_NaN();
  float shadowDxDp = 0.f;
  float shadowDyDp = 0.f;
  float shadowRadiusDp = 0.f;
  int32_t shadowColor = 0;
  int32_t fontVariant = 0;
  int32_t targetTag = 0;  // Record 27: nested virtual text touch target tag
  bool isLink = false;
};

struct ParagraphSpec {
  int32_t alignment = 0;  // 0 left/auto, 1 center, 2 right, 3 justified
  int32_t maxLines = 0;
  int32_t ellipsize = 0;  // 0 tail, 1 head, 2 middle, 3 clip
  int32_t breakStrategy = 1;
  bool includeFontPadding = true;
  int32_t hyphenation = 0;
  bool adjustsFontSizeToFit = false;
  float minimumFontSizePx = std::numeric_limits<float>::quiet_NaN();
  int32_t textAlignVertical = 0;  // 0 top, 1 center, 2 bottom
  int32_t baseWritingDirection = -1;  // -1 inherit layout RTL, 0 LTR, 1 RTL
  std::vector<TextFragmentSpec> fragments;
};

struct InputMeasureSpec {
  std::string text;
  std::string placeholder;
  float fontSizeDp = 14.f;
  float lineHeightDp = 0.f;
  bool multiline = false;
  bool allowFontScaling = true;
  float maxFontSizeMultiplier = std::numeric_limits<float>::quiet_NaN();
  bool includeFontPadding = true;
};

struct MeasureResult {
  float widthDp = 0.f;
  float heightDp = 0.f;
  int32_t preparedObjectIndex = -1;  // Optional platform handle (Android BuiltText / PreparedLayout)
};

class HostMeasurer {
 public:
  virtual ~HostMeasurer() = default;

  virtual MeasureResult measureText(
      const ParagraphSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale,
      bool rtl) = 0;

  virtual MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) = 0;

  virtual MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) = 0;

  virtual MeasureResult measureForeign(
      int32_t slotTag,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) = 0;
};

// Deterministic cross-platform measurer for Linux ASan+UBSan DST & layout parity testing.
// Models exact `ceil(fontSize * effectiveScale * density) / density`, ASCII/Arabic/CJK/emoji glyph
// advances, word wrapping, `maxLines`, `lineHeight`, `fontScale` clamping, and cached Switch/Spinner sizes.
class DeterministicHostMeasurer final : public HostMeasurer {
 public:
  static float effectiveFontScale(float fontScale, bool allowScaling, float maxMult) noexcept {
    if (!allowScaling) return 1.0f;
    float s = fontScale > 0.f ? fontScale : 1.0f;
    if (std::isfinite(maxMult) && maxMult >= 1.0f && s > maxMult) s = maxMult;
    return s;
  }

  static float glyphAdvanceFactor(uint32_t cp) noexcept {
    // Wide CJK / fullwidth / emoji take ~1.0 em; Arabic ~0.55 em; narrow Latin ~0.58 em; space ~0.30 em.
    if (cp == ' ') return 0.30f;
    if ((cp >= 0x4E00u && cp <= 0x9FFFu) || (cp >= 0x3000u && cp <= 0x30FFu) || cp >= 0x1F000u) return 1.00f;
    if (cp >= 0x0600u && cp <= 0x06FFu) return 0.55f;
    return 0.58f;
  }

  MeasureResult measureText(
      const ParagraphSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float /*heightDp*/,
      MeasureMode /*heightMode*/,
      float density,
      float fontScale,
      bool /*rtl*/) override {
    const float safeDensity = density > 0.f ? density : 1.0f;
    const float maxW = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp))
        ? std::numeric_limits<float>::infinity()
        : std::max(0.f, widthDp);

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
      const float mult = effectiveFontScale(fontScale, frag.allowFontScaling, frag.maxFontSizeMultiplier);
      const float fontPx = std::ceil(frag.fontSizeDp * mult * safeDensity);
      const float fontDp = fontPx / safeDensity;
      const float fragLineH = frag.lineHeightDp > 0.f
          ? std::ceil(frag.lineHeightDp * mult * safeDensity) / safeDensity
          : std::ceil(fontPx * (spec.includeFontPadding ? 1.28f : 1.18f)) / safeDensity;
      if (fragLineH > lineH) lineH = fragLineH;

      const float letterDp = frag.letterSpacingDp * mult;
      const uint8_t *bytes = reinterpret_cast<const uint8_t *>(frag.text.data());
      const size_t len = frag.text.size();
      for (size_t i = 0; i < len;) {
        uint32_t cp = bytes[i++];
        if ((cp & 0x80u) == 0u) {
          // ASCII
        } else if ((cp & 0xE0u) == 0xC0u && i < len) {
          cp = ((cp & 0x1Fu) << 6) | (bytes[i++] & 0x3Fu);
        } else if ((cp & 0xF0u) == 0xE0u && i + 1 < len) {
          cp = ((cp & 0x0Fu) << 12) | ((bytes[i] & 0x3Fu) << 6) | (bytes[i + 1] & 0x3Fu);
          i += 2;
        } else if ((cp & 0xF8u) == 0xF0u && i + 2 < len) {
          cp = ((cp & 0x07u) << 18) | ((bytes[i] & 0x3Fu) << 12) | ((bytes[i + 1] & 0x3Fu) << 6) | (bytes[i + 2] & 0x3Fu);
          i += 3;
        }
        if (cp == '\n') {
          if (spec.maxLines > 0 && lines >= spec.maxLines) {
            i = len;
            break;
          }
          commitLine();
          ++lines;
          lineH = fragLineH;
          continue;
        }
        const float adv = fontDp * glyphAdvanceFactor(cp) + letterDp;
        if (lineW > 0.f && lineW + adv > maxW) {
          if (spec.maxLines > 0 && lines >= spec.maxLines) {
            maxLineW = std::min(maxW, std::max(maxLineW, lineW));
            goto done;
          }
          commitLine();
          ++lines;
          lineH = fragLineH;
        }
        lineW += adv;
      }
    }
  done:
    if (spec.fragments.empty()) {
      return {widthMode == MeasureMode::Exactly ? maxW : 0.f, 0.f, -1};
    }
    if (lineW > maxLineW) maxLineW = lineW;
    totalH += lineH > 0.f ? lineH : 16.f;
    const float outW = widthMode == MeasureMode::Exactly
        ? maxW
        : std::min(maxW, std::ceil(maxLineW * safeDensity) / safeDensity);
    const float outH = std::ceil(totalH * safeDensity) / safeDensity;
    return {outW, outH, -1};
  }

  MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) override {
    ParagraphSpec p;
    p.includeFontPadding = spec.includeFontPadding;
    p.maxLines = spec.multiline ? 0 : 1;
    TextFragmentSpec f;
    f.text = !spec.text.empty() ? spec.text : (!spec.placeholder.empty() ? spec.placeholder : " ");
    f.fontSizeDp = spec.fontSizeDp;
    f.lineHeightDp = spec.lineHeightDp;
    f.allowFontScaling = spec.allowFontScaling;
    f.maxFontSizeMultiplier = spec.maxFontSizeMultiplier;
    p.fragments.push_back(std::move(f));
    MeasureResult r = measureText(p, widthDp, widthMode, heightDp, heightMode, density, fontScale, false);
    if (widthMode == MeasureMode::Exactly) r.widthDp = widthDp;
    if (heightMode == MeasureMode::Exactly) r.heightDp = heightDp;
    return r;
  }

  MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float /*density*/) override {
    if (kind == kSwitch) return {48.f, 28.f, -1};
    if (kind == kProgress) {
      if (styleCode == 1 || styleCode == 5) return {20.f, 20.f, -1};  // Small / SmallInverse
      if (styleCode == 2 || styleCode == 6) return {76.f, 76.f, -1};  // Large / LargeInverse
      if (styleCode == 3) return {120.f, 16.f, -1};                   // Horizontal
      return {48.f, 48.f, -1};                                         // Normal
    }
    return {0.f, 0.f, -1};
  }

  MeasureResult measureForeign(
      int32_t /*slotTag*/,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) override {
    return {
        widthMode == MeasureMode::Undefined ? 0.f : widthDp,
        heightMode == MeasureMode::Undefined ? 0.f : heightDp,
        -1,
    };
  }
};

// Shared platform-neutral 2-way set-associative / LRU text measurement cache (`256 x 2 = 512` slots).
// Keyed on text, font, typographic attributes, BiDi/RTL, constraints, density, fontScale, and
// platform Dynamic Type / categoryToken so Android (`AndroidHostMeasurer`) and iOS (`IosHostMeasurer`)
// share one thread-safe zero-alloc-on-hit cache.
struct TextMeasureKey {
  std::string_view text;
  std::string_view fontFamily;
  uint32_t sizeBits = 0u;
  uint32_t letterBits = 0u;
  uint32_t lineBits = 0u;
  uint32_t widthBits = 0u;
  uint32_t heightBits = 0u;
  uint32_t minFontSizeBits = 0u;
  uint32_t densityBits = 0u;
  uint32_t fontScaleBits = 0u;
  int32_t widthMode = 0;
  int32_t heightMode = 0;
  int32_t fontWeight = 0;
  int32_t flags = 0;
  int32_t transform = 0;
  int32_t color = 0;
  int32_t bgColor = 0;
  int32_t fontVariant = 0;
  int32_t alignment = 0;
  int32_t maxLines = 0;
  int32_t ellipsize = 0;
  int32_t breakStrategy = 0;
  int32_t hyphenation = 0;
  int32_t textAlignVertical = 0;
  int32_t categoryToken = 0;
  int32_t baseWritingDirection = -1;
  bool italic = false;
  bool rtl = false;
  bool includeFontPadding = true;
  bool adjustsFontSizeToFit = false;
};

namespace detail_text_cache {
inline uint32_t floatBits(float v) noexcept {
  if (std::isnan(v)) return 0x7FC00000u;
  if (v == 0.f) return 0u;
  uint32_t b = 0u;
  std::memcpy(&b, &v, sizeof(float));
  return b;
}

inline uint64_t fnvMix(uint64_t h, uint64_t v) noexcept {
  h ^= v;
  return h * 1099511628211ULL;
}

inline uint64_t hashKey(const TextMeasureKey &k, uint32_t dstMutant) noexcept {
  uint64_t h = 14695981039346656037ULL;
  for (unsigned char c : k.text) h = fnvMix(h, c);
  h = fnvMix(h, 0xFFu);
  for (unsigned char c : k.fontFamily) h = fnvMix(h, c);
  h = fnvMix(h, k.sizeBits);
  h = fnvMix(h, k.letterBits);
  h = fnvMix(h, k.lineBits);
  h = fnvMix(h, k.widthBits);
  h = fnvMix(h, k.heightBits);
  h = fnvMix(h, k.minFontSizeBits);
  h = fnvMix(h, k.densityBits);
  h = fnvMix(h, static_cast<uint32_t>(k.widthMode));
  h = fnvMix(h, static_cast<uint32_t>(k.heightMode));
  h = fnvMix(h, static_cast<uint32_t>(k.fontWeight));
  h = fnvMix(h, static_cast<uint32_t>(k.flags));
  h = fnvMix(h, static_cast<uint32_t>(k.transform));
  h = fnvMix(h, static_cast<uint32_t>(k.color));
  h = fnvMix(h, static_cast<uint32_t>(k.bgColor));
  h = fnvMix(h, static_cast<uint32_t>(k.fontVariant));
  h = fnvMix(h, static_cast<uint32_t>(k.alignment));
  h = fnvMix(h, static_cast<uint32_t>(k.maxLines));
  h = fnvMix(h, static_cast<uint32_t>(k.ellipsize));
  h = fnvMix(h, static_cast<uint32_t>(k.breakStrategy));
  h = fnvMix(h, static_cast<uint32_t>(k.hyphenation));
  h = fnvMix(h, static_cast<uint32_t>(k.textAlignVertical));
  h = fnvMix(h, k.italic ? 1u : 0u);
  h = fnvMix(h, k.includeFontPadding ? 1u : 0u);
  h = fnvMix(h, k.adjustsFontSizeToFit ? 1u : 0u);
  // Mutant M29 omits `fontScale`, `rtl`, and `categoryToken` from the cache key.
  if (dstMutant != 29u) {
    h = fnvMix(h, k.fontScaleBits);
    h = fnvMix(h, k.rtl ? 1u : 0u);
    h = fnvMix(h, static_cast<uint32_t>(k.baseWritingDirection));
    h = fnvMix(h, static_cast<uint32_t>(k.categoryToken));
  }
  return h;
}
}  // namespace detail_text_cache

inline TextMeasureKey makeSingleTextMeasureKey(
    const ParagraphSpec &spec,
    const TextFragmentSpec &frag,
    float scaledSize,
    float scaledLetter,
    float scaledLine,
    float widthVal,
    MeasureMode widthMode,
    float heightVal,
    MeasureMode heightMode,
    float density,
    float fontScale,
    bool effectiveRtl,
    int32_t categoryToken,
    bool includeColors) noexcept {
  TextMeasureKey k{};
  k.text = frag.text;
  k.fontFamily = frag.fontFamily;
  k.sizeBits = detail_text_cache::floatBits(scaledSize);
  k.letterBits = detail_text_cache::floatBits(scaledLetter);
  k.lineBits = detail_text_cache::floatBits(scaledLine);
  k.widthBits = detail_text_cache::floatBits(widthVal);
  k.heightBits = detail_text_cache::floatBits(heightVal);
  k.minFontSizeBits = detail_text_cache::floatBits(spec.minimumFontSizePx);
  k.densityBits = detail_text_cache::floatBits(density);
  k.fontScaleBits = detail_text_cache::floatBits(fontScale);
  k.widthMode = static_cast<int32_t>(widthMode);
  k.heightMode = static_cast<int32_t>(heightMode);
  k.fontWeight = frag.fontWeight;
  k.flags = frag.flags;
  k.transform = frag.transform;
  k.color = includeColors ? frag.color : 0;
  k.bgColor = includeColors ? frag.backgroundColor : 0;
  k.fontVariant = frag.fontVariant;
  k.alignment = spec.alignment;
  k.maxLines = spec.maxLines;
  k.ellipsize = spec.ellipsize;
  k.breakStrategy = spec.breakStrategy;
  k.hyphenation = spec.hyphenation;
  k.textAlignVertical = spec.textAlignVertical;
  k.categoryToken = categoryToken;
  k.baseWritingDirection = spec.baseWritingDirection;
  k.italic = frag.italic;
  k.rtl = effectiveRtl;
  k.includeFontPadding = spec.includeFontPadding;
  k.adjustsFontSizeToFit = spec.adjustsFontSizeToFit;
  return k;
}

template <typename PreparedT = int32_t>
class TextMeasureCache {
 public:
  static constexpr size_t kSets = 256u;
  static constexpr size_t kWays = 2u;
  static constexpr size_t kCapacity = kSets * kWays;
  static_assert((kSets & (kSets - 1u)) == 0u, "kSets must be power of two");

  void setDstMutant(uint32_t mutant) noexcept {
    std::lock_guard<std::mutex> lock(mu_);
    dstMutant_ = mutant;
  }

  void invalidateAll() noexcept {
    std::lock_guard<std::mutex> lock(mu_);
    invalidateAllLocked();
  }

  bool lookup(
      const TextMeasureKey &key,
      float &outW,
      float &outH,
      PreparedT *outPrepared = nullptr) noexcept {
    std::lock_guard<std::mutex> lock(mu_);
    maybeInvalidateEnvLocked(key);
    const uint64_t h = detail_text_cache::hashKey(key, dstMutant_);
    const size_t setIdx = static_cast<size_t>(h & (kSets - 1u));
    const size_t base = setIdx * kWays;
    for (size_t w = 0u; w < kWays; ++w) {
      const Entry &e = entries_[base + w];
      if (!e.valid || e.hash != h) continue;
      if (!matchesKey(e, key, dstMutant_)) continue;
      lruWay_[setIdx] = static_cast<uint8_t>(1u - w);
      ++hits_;
      outW = e.outW;
      outH = e.outH;
      if (outPrepared != nullptr) *outPrepared = e.prepared;
      return true;
    }
    ++misses_;
    return false;
  }

  void insert(
      const TextMeasureKey &key,
      float outW,
      float outH,
      PreparedT prepared = PreparedT{}) {
    std::lock_guard<std::mutex> lock(mu_);
    maybeInvalidateEnvLocked(key);
    const uint64_t h = detail_text_cache::hashKey(key, dstMutant_);
    const size_t setIdx = static_cast<size_t>(h & (kSets - 1u));
    const size_t base = setIdx * kWays;
    size_t victim = lruWay_[setIdx] & 1u;
    for (size_t w = 0u; w < kWays; ++w) {
      if (!entries_[base + w].valid) {
        victim = w;
        break;
      }
      if (entries_[base + w].hash == h && matchesKey(entries_[base + w], key, dstMutant_)) {
        victim = w;
        break;
      }
    }
    Entry &e = entries_[base + victim];
    e.valid = true;
    e.hash = h;
    e.sizeBits = key.sizeBits;
    e.letterBits = key.letterBits;
    e.lineBits = key.lineBits;
    e.widthBits = key.widthBits;
    e.heightBits = key.heightBits;
    e.minFontSizeBits = key.minFontSizeBits;
    e.densityBits = key.densityBits;
    e.fontScaleBits = key.fontScaleBits;
    e.widthMode = key.widthMode;
    e.heightMode = key.heightMode;
    e.fontWeight = key.fontWeight;
    e.flags = key.flags;
    e.transform = key.transform;
    e.color = key.color;
    e.bgColor = key.bgColor;
    e.fontVariant = key.fontVariant;
    e.alignment = key.alignment;
    e.maxLines = key.maxLines;
    e.ellipsize = key.ellipsize;
    e.breakStrategy = key.breakStrategy;
    e.hyphenation = key.hyphenation;
    e.textAlignVertical = key.textAlignVertical;
    e.categoryToken = key.categoryToken;
    e.baseWritingDirection = key.baseWritingDirection;
    e.italic = key.italic;
    e.rtl = key.rtl;
    e.includeFontPadding = key.includeFontPadding;
    e.adjustsFontSizeToFit = key.adjustsFontSizeToFit;
    e.text.assign(key.text.data(), key.text.size());
    e.fontFamily.assign(key.fontFamily.data(), key.fontFamily.size());
    e.outW = outW;
    e.outH = outH;
    e.prepared = std::move(prepared);
    lruWay_[setIdx] = static_cast<uint8_t>(1u - victim);
  }

  uint64_t hits() const noexcept {
    std::lock_guard<std::mutex> lock(mu_);
    return hits_;
  }

 private:
  struct Entry {
    bool valid = false;
    uint64_t hash = 0u;
    uint32_t sizeBits = 0u;
    uint32_t letterBits = 0u;
    uint32_t lineBits = 0u;
    uint32_t widthBits = 0u;
    uint32_t heightBits = 0u;
    uint32_t minFontSizeBits = 0u;
    uint32_t densityBits = 0u;
    uint32_t fontScaleBits = 0u;
    int32_t widthMode = 0;
    int32_t heightMode = 0;
    int32_t fontWeight = 0;
    int32_t flags = 0;
    int32_t transform = 0;
    int32_t color = 0;
    int32_t bgColor = 0;
    int32_t fontVariant = 0;
    int32_t alignment = 0;
    int32_t maxLines = 0;
    int32_t ellipsize = 0;
    int32_t breakStrategy = 0;
    int32_t hyphenation = 0;
    int32_t textAlignVertical = 0;
    int32_t categoryToken = 0;
    int32_t baseWritingDirection = -1;
    bool italic = false;
    bool rtl = false;
    bool includeFontPadding = true;
    bool adjustsFontSizeToFit = false;
    std::string text;
    std::string fontFamily;
    float outW = 0.f;
    float outH = 0.f;
    PreparedT prepared{};
  };

  static bool matchesKey(const Entry &e, const TextMeasureKey &k, uint32_t dstMutant) noexcept {
    if (e.sizeBits != k.sizeBits || e.letterBits != k.letterBits || e.lineBits != k.lineBits ||
        e.widthBits != k.widthBits || e.heightBits != k.heightBits ||
        e.minFontSizeBits != k.minFontSizeBits || e.densityBits != k.densityBits ||
        e.widthMode != k.widthMode || e.heightMode != k.heightMode ||
        e.fontWeight != k.fontWeight || e.flags != k.flags || e.transform != k.transform ||
        e.color != k.color || e.bgColor != k.bgColor || e.fontVariant != k.fontVariant ||
        e.alignment != k.alignment || e.maxLines != k.maxLines || e.ellipsize != k.ellipsize ||
        e.breakStrategy != k.breakStrategy || e.hyphenation != k.hyphenation ||
        e.textAlignVertical != k.textAlignVertical || e.italic != k.italic ||
        e.includeFontPadding != k.includeFontPadding ||
        e.adjustsFontSizeToFit != k.adjustsFontSizeToFit) {
      return false;
    }
    if (dstMutant != 29u) {
      if (e.fontScaleBits != k.fontScaleBits || e.rtl != k.rtl ||
          e.baseWritingDirection != k.baseWritingDirection || e.categoryToken != k.categoryToken) {
        return false;
      }
    }
    return e.text == k.text && e.fontFamily == k.fontFamily;
  }

  void maybeInvalidateEnvLocked(const TextMeasureKey &key) noexcept {
    if (dstMutant_ == 29u) return;
    if (!envInit_) {
      envInit_ = true;
      envDensityBits_ = key.densityBits;
      envFontScaleBits_ = key.fontScaleBits;
      envCategoryToken_ = key.categoryToken;
      return;
    }
    if (envDensityBits_ != key.densityBits || envFontScaleBits_ != key.fontScaleBits ||
        envCategoryToken_ != key.categoryToken) {
      invalidateAllLocked();
      envDensityBits_ = key.densityBits;
      envFontScaleBits_ = key.fontScaleBits;
      envCategoryToken_ = key.categoryToken;
    }
  }

  void invalidateAllLocked() noexcept {
    for (auto &e : entries_) {
      e.valid = false;
      e.prepared = PreparedT{};
    }
    lruWay_.fill(0u);
  }

  mutable std::mutex mu_;
  std::array<Entry, kCapacity> entries_{};
  std::array<uint8_t, kSets> lruWay_{};
  bool envInit_ = false;
  uint32_t envDensityBits_ = 0u;
  uint32_t envFontScaleBits_ = 0u;
  int32_t envCategoryToken_ = 0;
  uint32_t dstMutant_ = 0u;
  uint64_t hits_ = 0u;
  uint64_t misses_ = 0u;
};

// Bounded lookahead descriptor for off-main-thread pre-measurement of upcoming `ListAnchorCore` rows.
struct TextLookaheadItem {
  const ParagraphSpec *spec = nullptr;
  float widthDp = 0.f;
  MeasureMode widthMode = MeasureMode::AtMost;
  float heightDp = 0.f;
  MeasureMode heightMode = MeasureMode::Undefined;
  float density = 1.f;
  float fontScale = 1.f;
  bool rtl = false;
};

// Thread-safe caching decorator over any `HostMeasurer` supporting concurrent lookahead pre-measurement.
class CachedHostMeasurer final : public HostMeasurer {
 public:
  static constexpr size_t kMaxLookaheadItems = 64u;

  explicit CachedHostMeasurer(HostMeasurer &inner) noexcept : inner_(inner) {}

  void setCategoryToken(int32_t token) noexcept { categoryToken_.store(token, std::memory_order_relaxed); }
  void setDstMutant(uint32_t mutant) noexcept {
    dstMutant_.store(mutant, std::memory_order_relaxed);
    cache_.setDstMutant(mutant);
  }
  const TextMeasureCache<int32_t> &cache() const noexcept { return cache_; }
  void invalidateCache() noexcept { cache_.invalidateAll(); }

  // Pre-measures up to `kMaxLookaheadItems` upcoming rows on a worker thread to warm `cache_`.
  uint32_t premeasureLookahead(const TextLookaheadItem *items, size_t count) {
    if (!items || count == 0u) return 0u;
    const size_t n = std::min(count, kMaxLookaheadItems);
    uint32_t warmed = 0u;
    for (size_t i = 0u; i < n; ++i) {
      const auto &it = items[i];
      if (!it.spec || it.spec->fragments.empty()) continue;
      (void)measureText(*it.spec, it.widthDp, it.widthMode, it.heightDp, it.heightMode, it.density, it.fontScale, it.rtl);
      ++warmed;
    }
    return warmed;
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
    if (spec.fragments.size() == 1u) {
      const auto &f = spec.fragments[0];
      const float safeDensity = (std::isfinite(density) && density > 0.f) ? density : 1.f;
      const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
      const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
      // Under Mutant M29, ignore fontScale when computing scaled font size for cache lookup to prove key completeness.
      const uint32_t mutant = dstMutant_.load(std::memory_order_relaxed);
      const float mult = mutant == 29u
          ? 1.0f
          : DeterministicHostMeasurer::effectiveFontScale(safeFontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
      const TextMeasureKey key = makeSingleTextMeasureKey(
          spec, f, f.fontSizeDp * mult, f.letterSpacingDp * mult, f.lineHeightDp * mult,
          widthDp, widthMode, heightDp, heightMode, safeDensity, safeFontScale, effectiveRtl,
          categoryToken_.load(std::memory_order_relaxed), false);
      float w = 0.f;
      float h = 0.f;
      if (cache_.lookup(key, w, h)) {
        return {w, h, -1};
      }
      const MeasureResult mr = inner_.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, safeFontScale, effectiveRtl);
      cache_.insert(key, mr.widthDp, mr.heightDp, -1);
      return mr;
    }
    return inner_.measureText(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale, rtl);
  }

  MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) override {
    return inner_.measureInput(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale);
  }

  MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override {
    return inner_.measureIntrinsicView(kind, styleCode, density);
  }

  MeasureResult measureForeign(
      int32_t slotTag,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) override {
    return inner_.measureForeign(slotTag, widthDp, widthMode, heightDp, heightMode);
  }

 private:
  HostMeasurer &inner_;
  TextMeasureCache<int32_t> cache_{};
  std::atomic<int32_t> categoryToken_{0};
  std::atomic<uint32_t> dstMutant_{0u};
};

}  // namespace expo::sveltecore

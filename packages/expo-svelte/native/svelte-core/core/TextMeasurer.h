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
    float s = (std::isfinite(fontScale) && fontScale > 0.f) ? std::clamp(fontScale, 0.1f, 16.f) : 1.0f;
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
    const float safeDensity = (std::isfinite(density) && density > 0.f) ? std::clamp(density, 0.1f, 32.f) : 1.0f;
    const float finiteW = (std::isfinite(widthDp) && widthDp >= 0.f) ? std::min(widthDp, 1e6f) : 0.f;
    const float maxW = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp))
        ? std::numeric_limits<float>::infinity()
        : finiteW;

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
      const float safeFontSize = (std::isfinite(frag.fontSizeDp) && frag.fontSizeDp >= 0.f) ? std::min(frag.fontSizeDp, 1e4f) : 14.f;
      const float safeLineH = (std::isfinite(frag.lineHeightDp) && frag.lineHeightDp > 0.f) ? std::min(frag.lineHeightDp, 1e4f) : 0.f;
      const float safeLetter = std::isfinite(frag.letterSpacingDp) ? std::clamp(frag.letterSpacingDp, -1e4f, 1e4f) : 0.f;
      const float fontPx = std::ceil(safeFontSize * mult * safeDensity);
      const float fontDp = fontPx / safeDensity;
      const float fragLineH = safeLineH > 0.f
          ? std::ceil(safeLineH * mult * safeDensity) / safeDensity
          : std::ceil(fontPx * (spec.includeFontPadding ? 1.28f : 1.18f)) / safeDensity;
      if (fragLineH > lineH) lineH = fragLineH;

      const float letterDp = safeLetter * mult;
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
      return {widthMode == MeasureMode::Exactly ? finiteW : 0.f, 0.f, -1};
    }
    if (lineW > maxLineW) maxLineW = lineW;
    totalH += lineH > 0.f ? lineH : 16.f;
    const float outW = widthMode == MeasureMode::Exactly
        ? finiteW
        : std::min(maxW, std::ceil(maxLineW * safeDensity) / safeDensity);
    const float outH = std::ceil(totalH * safeDensity) / safeDensity;
    return {std::isfinite(outW) ? outW : 0.f, std::isfinite(outH) ? outH : 0.f, -1};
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
    if (widthMode == MeasureMode::Exactly) r.widthDp = (std::isfinite(widthDp) && widthDp >= 0.f) ? std::min(widthDp, 1e6f) : 0.f;
    if (heightMode == MeasureMode::Exactly) r.heightDp = (std::isfinite(heightDp) && heightDp >= 0.f) ? std::min(heightDp, 1e6f) : 0.f;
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
        (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp)) ? 0.f : std::clamp(widthDp, 0.f, 1e6f),
        (heightMode == MeasureMode::Undefined || !std::isfinite(heightDp)) ? 0.f : std::clamp(heightDp, 0.f, 1e6f),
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
  bool multiFragment = false;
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
  h = fnvMix(h, k.multiFragment ? 1u : 0u);
  // Mutant M29 omits `fontScale`, `rtl`, and `categoryToken` from the cache key.
  if (dstMutant != 29u) {
    h = fnvMix(h, k.fontScaleBits);
    h = fnvMix(h, k.rtl ? 1u : 0u);
    h = fnvMix(h, static_cast<uint32_t>(k.baseWritingDirection));
    h = fnvMix(h, static_cast<uint32_t>(k.categoryToken));
  }
  // Avalanche low bits (`h & (kSets - 1)`) so FNV-1a distributes sequential/near-identical keys uniformly across 512 sets.
  h ^= h >> 33u;
  h *= 0xff51afd7ed558ccdULL;
  h ^= h >> 33u;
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
  k.multiFragment = false;
  return k;
}

// Explicit static upper bound on serialized multi-fragment cache key length (bytes) so pathological
// mega-paragraphs bypass the bounded 512-slot cache instead of retaining large buffers per slot.
constexpr size_t kMaxMultiTextKeyBytes = 16384u;

inline TextMeasureKey makeMultiTextMeasureKey(
    const ParagraphSpec &spec,
    float widthVal,
    MeasureMode widthMode,
    float heightVal,
    MeasureMode heightMode,
    float density,
    float fontScale,
    bool effectiveRtl,
    int32_t categoryToken,
    bool includeColors,
    std::string &scratchBuf,
    bool *outCacheable = nullptr) {
  scratchBuf.clear();
  bool cacheable = !spec.fragments.empty();
  auto appendU32 = [&](uint32_t v) {
    char bytes[4];
    std::memcpy(bytes, &v, 4);
    scratchBuf.append(bytes, 4);
  };
  if (cacheable) {
    const float safeDensity = (std::isfinite(density) && density > 0.f) ? std::clamp(density, 0.1f, 32.f) : 1.f;
    const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? std::clamp(fontScale, 0.1f, 16.f) : 1.f;
    appendU32(static_cast<uint32_t>(spec.fragments.size()));
    for (const auto &f : spec.fragments) {
      const size_t projected = scratchBuf.size() + 44u + f.text.size() + f.fontFamily.size();
      if (projected > kMaxMultiTextKeyBytes) {
        cacheable = false;
        scratchBuf.clear();
        break;
      }
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          safeFontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
      const float sizePx = f.fontSizeDp * mult * safeDensity;
      const float letterPx = f.letterSpacingDp * mult * safeDensity;
      const float linePx = f.lineHeightDp * mult * safeDensity;
      appendU32(static_cast<uint32_t>(f.text.size()));
      scratchBuf.append(f.text.data(), f.text.size());
      appendU32(static_cast<uint32_t>(f.fontFamily.size()));
      scratchBuf.append(f.fontFamily.data(), f.fontFamily.size());
      appendU32(detail_text_cache::floatBits(sizePx));
      appendU32(detail_text_cache::floatBits(letterPx));
      appendU32(detail_text_cache::floatBits(linePx));
      appendU32(static_cast<uint32_t>(f.fontWeight));
      appendU32(static_cast<uint32_t>(f.flags));
      appendU32(static_cast<uint32_t>(f.transform));
      appendU32(static_cast<uint32_t>(includeColors ? f.color : 0));
      appendU32(static_cast<uint32_t>(includeColors ? f.backgroundColor : 0));
      appendU32(static_cast<uint32_t>(f.fontVariant));
      scratchBuf.push_back(f.italic ? static_cast<char>(1) : static_cast<char>(0));
    }
  }
  if (outCacheable != nullptr) *outCacheable = cacheable;

  TextMeasureKey k{};
  k.text = scratchBuf;
  k.fontFamily = {};
  k.widthBits = detail_text_cache::floatBits(widthVal);
  k.heightBits = detail_text_cache::floatBits(heightVal);
  k.minFontSizeBits = detail_text_cache::floatBits(spec.minimumFontSizePx);
  k.densityBits = detail_text_cache::floatBits(density);
  k.fontScaleBits = detail_text_cache::floatBits(fontScale);
  k.widthMode = static_cast<int32_t>(widthMode);
  k.heightMode = static_cast<int32_t>(heightMode);
  k.alignment = spec.alignment;
  k.maxLines = spec.maxLines;
  k.ellipsize = spec.ellipsize;
  k.breakStrategy = spec.breakStrategy;
  k.hyphenation = spec.hyphenation;
  k.textAlignVertical = spec.textAlignVertical;
  k.categoryToken = categoryToken;
  k.baseWritingDirection = spec.baseWritingDirection;
  k.rtl = effectiveRtl;
  k.includeFontPadding = spec.includeFontPadding;
  k.adjustsFontSizeToFit = spec.adjustsFontSizeToFit;
  k.multiFragment = true;
  return k;
}

template <typename PreparedT = int32_t>
class TextMeasureCache {
 public:
  static constexpr size_t kSets = 512u;
  static constexpr size_t kWays = 4u;
  static constexpr size_t kCapacity = kSets * kWays;
  static constexpr uint8_t kInitialLruOrder = 0xE4u;  // bits [1:0]=way0 (MRU) .. [7:6]=way3 (LRU)
  static_assert((kSets & (kSets - 1u)) == 0u, "kSets must be power of two");
  static_assert(kWays == 4u, "4-way packed LRU order requires kWays == 4");

  TextMeasureCache() noexcept { lruOrder_.fill(kInitialLruOrder); }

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
      touchWay(lruOrder_[setIdx], w);
      ++hits_;
      outW = e.outW;
      outH = e.outH;
      if (outPrepared != nullptr) *outPrepared = e.prepared;
      return true;
    }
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
    size_t victim = lruVictim(lruOrder_[setIdx]);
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
    e.multiFragment = key.multiFragment;
    e.text.assign(key.text.data(), key.text.size());
    e.fontFamily.assign(key.fontFamily.data(), key.fontFamily.size());
    e.outW = outW;
    e.outH = outH;
    e.prepared = std::move(prepared);
    touchWay(lruOrder_[setIdx], victim);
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
    bool multiFragment = false;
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
        e.adjustsFontSizeToFit != k.adjustsFontSizeToFit ||
        e.multiFragment != k.multiFragment) {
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
      return;
    }
    // `fontScaleBits`, `rtl`, `baseWritingDirection`, and `categoryToken` are hashed and compared
    // directly inside every `TextMeasureKey` entry, so toggling fontScale / RTL / Dynamic Type
    // retains warm entries across flips and evicts naturally via 4-way LRU without wiping all 2048 slots.
    // Only a physical screen density change invalidates the entire cache.
    if (envDensityBits_ != key.densityBits) {
      invalidateAllLocked();
      envDensityBits_ = key.densityBits;
    }
  }

  static size_t lruVictim(uint8_t order) noexcept {
    return static_cast<size_t>((order >> 6u) & 3u);
  }

  static void touchWay(uint8_t &order, size_t way) noexcept {
    const uint8_t w = static_cast<uint8_t>(way & 3u);
    const uint8_t w0 = order & 3u;
    if (w == w0) return;
    const uint8_t w1 = (order >> 2u) & 3u;
    const uint8_t w2 = (order >> 4u) & 3u;
    const uint8_t w3 = (order >> 6u) & 3u;
    if (w == w1) {
      order = static_cast<uint8_t>(w1 | (w0 << 2u) | (w2 << 4u) | (w3 << 6u));
    } else if (w == w2) {
      order = static_cast<uint8_t>(w2 | (w0 << 2u) | (w1 << 4u) | (w3 << 6u));
    } else {
      order = static_cast<uint8_t>(w3 | (w0 << 2u) | (w1 << 4u) | (w2 << 6u));
    }
  }

  void invalidateAllLocked() noexcept {
    for (auto &e : entries_) {
      e.valid = false;
      e.prepared = PreparedT{};
    }
    lruOrder_.fill(kInitialLruOrder);
  }

  mutable std::mutex mu_;
  std::array<Entry, kCapacity> entries_{};
  std::array<uint8_t, kSets> lruOrder_{};
  bool envInit_ = false;
  uint32_t envDensityBits_ = 0u;
  uint32_t envFontScaleBits_ = 0u;
  int32_t envCategoryToken_ = 0;
  uint32_t dstMutant_ = 0u;
  uint64_t hits_ = 0u;
};

}  // namespace expo::sveltecore

#pragma once

// Pluggable Text, Input, Intrinsic View, and Foreign Leaf Measurement Interfaces.
// Zero Android, JNI, or React Native headers.
//
// Android production plugs in a thread-safe JNI callback to `TextLayouts.kt` (returning a prepared
// layout handle so StaticLayout is built ONCE for measure == draw parity).
// Linux DST and differential layout suites plug in `DeterministicHostMeasurer`.

#include "WireConstants.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <string>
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

}  // namespace expo::sveltecore

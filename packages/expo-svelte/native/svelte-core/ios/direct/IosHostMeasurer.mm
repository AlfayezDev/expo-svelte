#import "IosHostMeasurer.h"

#import <CoreText/CoreText.h>
#import <UIKit/UIKit.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

@interface SveltePreparedText () {
  CTFramesetterRef _framesetter;
  CTFrameRef _frame;
}
@end

@implementation SveltePreparedText

- (instancetype)initWithAttributedString:(NSAttributedString *)attributedString
                             framesetter:(nullable CTFramesetterRef)framesetter
                                   frame:(nullable CTFrameRef)frame
                            measuredSize:(CGSize)measuredSize
                         constraintWidth:(CGFloat)constraintWidth
                                maxLines:(int32_t)maxLines
                               ellipsize:(int32_t)ellipsize
                               alignment:(int32_t)alignment
                       textAlignVertical:(int32_t)textAlignVertical
                                     rtl:(BOOL)rtl
                               truncated:(BOOL)truncated
                          fragmentRanges:(NSArray<NSValue *> *)fragmentRanges
                      fragmentTargetTags:(NSArray<NSNumber *> *)fragmentTargetTags
                         fragmentIsLinks:(NSArray<NSNumber *> *)fragmentIsLinks {
  self = [super init];
  if (self != nil) {
    _attributedString = [attributedString copy];
    _framesetter = framesetter != NULL ? (CTFramesetterRef)CFRetain(framesetter) : NULL;
    _frame = frame != NULL ? (CTFrameRef)CFRetain(frame) : NULL;
    _measuredSize = measuredSize;
    _constraintWidth = constraintWidth;
    _maxLines = maxLines;
    _ellipsize = ellipsize;
    _alignment = alignment;
    _textAlignVertical = textAlignVertical;
    _rtl = rtl;
    _truncated = truncated;
    _fragmentRanges = [fragmentRanges copy];
    _fragmentTargetTags = [fragmentTargetTags copy];
    _fragmentIsLinks = [fragmentIsLinks copy];
  }
  return self;
}

- (void)dealloc {
  if (_frame != NULL) {
    CFRelease(_frame);
    _frame = NULL;
  }
  if (_framesetter != NULL) {
    CFRelease(_framesetter);
    _framesetter = NULL;
  }
}

- (nullable CFTypeRef)framesetterRef {
  return _framesetter;
}

- (nullable CFTypeRef)frameRef {
  return _frame;
}

@end

namespace expo::sveltecore::ios {

namespace {

constexpr float kUnboundedPt = 1000000.0f;
constexpr int kMaxFitIterations = 8;

inline uint64_t fnvMix(uint64_t h, uint64_t v) noexcept {
  h ^= v;
  return h * 1099511628211ULL;
}

inline uint32_t fbits(float v) noexcept {
  uint32_t b = 0u;
  std::memcpy(&b, &v, sizeof(float));
  return b;
}

inline float ceilPt(float valPt, float scale) noexcept {
  if (!std::isfinite(valPt) || valPt <= 0.f) return 0.f;
  const float safeScale = (std::isfinite(scale) && scale > 0.f) ? scale : 1.f;
  // Tiny epsilon avoids float drift (e.g. 100.000001 -> 100.333) while guaranteeing zero 1px clipping.
  return std::ceil(valPt * safeScale - 1e-4f) / safeScale;
}

inline UIFontWeight uiFontWeightFromCss(int32_t weight) noexcept {
  if (weight <= 0) return UIFontWeightRegular;
  if (weight <= 150) return UIFontWeightUltraLight;
  if (weight <= 250) return UIFontWeightThin;
  if (weight <= 350) return UIFontWeightLight;
  if (weight <= 450) return UIFontWeightRegular;
  if (weight <= 550) return UIFontWeightMedium;
  if (weight <= 650) return UIFontWeightSemibold;
  if (weight <= 750) return UIFontWeightBold;
  if (weight <= 850) return UIFontWeightHeavy;
  return UIFontWeightBlack;
}

inline UIColor *uiColorFromArgb(int32_t argb, float opacityOverride) {
  const uint32_t u = static_cast<uint32_t>(argb);
  CGFloat a = static_cast<CGFloat>((u >> 24) & 0xFFu) / 255.0;
  const CGFloat r = static_cast<CGFloat>((u >> 16) & 0xFFu) / 255.0;
  const CGFloat g = static_cast<CGFloat>((u >> 8) & 0xFFu) / 255.0;
  const CGFloat b = static_cast<CGFloat>(u & 0xFFu) / 255.0;
  if (std::isfinite(opacityOverride)) {
    const CGFloat clamped = static_cast<CGFloat>(std::clamp(opacityOverride, 0.f, 1.f));
    a *= clamped;
  }
  return [UIColor colorWithRed:r green:g blue:b alpha:a];
}

// Thread-safe font construction (`UIFont` and `UIFontDescriptor` are documented thread-safe on iOS).
UIFont *buildFont(float sizePt, int32_t weight, bool italic, const std::string &family, int32_t fontVariant) {
  const CGFloat clampedSize = static_cast<CGFloat>(std::max(1.0f, sizePt));
  const UIFontWeight uiWeight = uiFontWeightFromCss(weight);
  UIFont *base = nil;

  if (!family.empty()) {
    NSString *famStr = [NSString stringWithUTF8String:family.c_str()];
    if (famStr != nil) {
      if ([famStr caseInsensitiveCompare:@"monospace"] == NSOrderedSame ||
          [famStr caseInsensitiveCompare:@"ui-monospace"] == NSOrderedSame) {
        base = [UIFont monospacedSystemFontOfSize:clampedSize weight:uiWeight];
      } else if ([famStr caseInsensitiveCompare:@"system-ui"] == NSOrderedSame ||
                 [famStr caseInsensitiveCompare:@"sans-serif"] == NSOrderedSame) {
        base = [UIFont systemFontOfSize:clampedSize weight:uiWeight];
      } else {
        // 1) Try exact PostScript / expo-font registered name first (e.g. "Geist-SemiBold", "ReadexPro-Medium").
        //    `+[UIFont fontWithDescriptor:size:]` silently substitutes Helvetica Regular for unknown family names,
        //    so we MUST check `fontWithName:` and verify `fontNamesForFamilyName:` before using a family descriptor.
        UIFont *named = [UIFont fontWithName:famStr size:clampedSize];
        if (named != nil) {
          base = named;
        } else if ([UIFont fontNamesForFamilyName:famStr].count > 0) {
          UIFontDescriptor *desc = [UIFontDescriptor fontDescriptorWithFontAttributes:@{
            UIFontDescriptorFamilyAttribute : famStr,
            UIFontDescriptorTraitsAttribute : @{
              UIFontWeightTrait : @(uiWeight),
            },
          }];
          UIFont *matched = [UIFont fontWithDescriptor:desc size:clampedSize];
          if (matched != nil) {
            base = matched;
          }
        }
      }
    }
  }
  if (base == nil) {
    base = [UIFont systemFontOfSize:clampedSize weight:uiWeight];
  }

  UIFontDescriptor *desc = base.fontDescriptor;
  bool descChanged = false;

  if (italic) {
    UIFontDescriptorSymbolicTraits traits = desc.symbolicTraits | UIFontDescriptorTraitItalic;
    UIFontDescriptor *italicDesc = [desc fontDescriptorWithSymbolicTraits:traits];
    if (italicDesc != nil) {
      desc = italicDesc;
      descChanged = true;
    }
  }

  // OpenType / AAT fontVariant bits (bit 0: small-caps, bit 1: oldstyle-nums, bit 2: lining-nums,
  // bit 3: tabular-nums, bit 4: proportional-nums).
  if (fontVariant != 0) {
    NSMutableArray<NSDictionary<UIFontDescriptorFeatureKey, NSNumber *> *> *features =
        [NSMutableArray arrayWithCapacity:4];
    if ((fontVariant & (1 << 0)) != 0) {
      [features addObject:@{
        UIFontFeatureTypeIdentifierKey : @(kLowerCaseType),
        UIFontFeatureSelectorIdentifierKey : @(kLowerCaseSmallCapsSelector),
      }];
    }
    if ((fontVariant & (1 << 1)) != 0) {
      [features addObject:@{
        UIFontFeatureTypeIdentifierKey : @(kNumberCaseType),
        UIFontFeatureSelectorIdentifierKey : @(kLowerCaseNumbersSelector),
      }];
    }
    if ((fontVariant & (1 << 2)) != 0) {
      [features addObject:@{
        UIFontFeatureTypeIdentifierKey : @(kNumberCaseType),
        UIFontFeatureSelectorIdentifierKey : @(kUpperCaseNumbersSelector),
      }];
    }
    if ((fontVariant & (1 << 3)) != 0) {
      [features addObject:@{
        UIFontFeatureTypeIdentifierKey : @(kNumberSpacingType),
        UIFontFeatureSelectorIdentifierKey : @(kMonospacedNumbersSelector),
      }];
    }
    if ((fontVariant & (1 << 4)) != 0) {
      [features addObject:@{
        UIFontFeatureTypeIdentifierKey : @(kNumberSpacingType),
        UIFontFeatureSelectorIdentifierKey : @(kProportionalNumbersSelector),
      }];
    }
    if (features.count > 0) {
      desc = [desc fontDescriptorByAddingAttributes:@{
        UIFontDescriptorFeatureSettingsAttribute : features,
      }];
      descChanged = true;
    }
  }

  return descChanged ? [UIFont fontWithDescriptor:desc size:clampedSize] : base;
}

NSString *applyTextTransform(const std::string &utf8, int32_t transform) {
  NSString *raw = [[NSString alloc] initWithBytes:utf8.data()
                                           length:utf8.size()
                                         encoding:NSUTF8StringEncoding];
  if (raw == nil) return @"";
  switch (transform) {
    case 1: return [raw localizedUppercaseString];
    case 2: return [raw localizedLowercaseString];
    case 3: return [raw localizedCapitalizedString];
    default: return raw;
  }
}

NSTextAlignment nsAlignmentFromCode(int32_t alignment, bool rtl) noexcept {
  switch (alignment) {
    case 1: return NSTextAlignmentCenter;
    case 2: return rtl ? NSTextAlignmentLeft : NSTextAlignmentRight;
    case 3: return NSTextAlignmentJustified;
    default: return rtl ? NSTextAlignmentRight : NSTextAlignmentLeft;
  }
}

struct BuiltAttributedResult {
  NSMutableAttributedString *attr = nil;
  NSMutableArray<NSValue *> *ranges = nil;
  NSMutableArray<NSNumber *> *targetTags = nil;
  NSMutableArray<NSNumber *> *isLinks = nil;
  float maxExplicitLineHeightPt = 0.f;
  bool hasNonEmptyText = false;
};

NSWritingDirection resolveParagraphWritingDirection(const ParagraphSpec &spec, bool fallbackRtl) noexcept {
  if (spec.baseWritingDirection == 0) return NSWritingDirectionLeftToRight;
  if (spec.baseWritingDirection == 1) return NSWritingDirectionRightToLeft;
  // Auto / natural (`-1`): match Android `TextDirectionHeuristics.FIRSTSTRONG_LTR/RTL` by scanning
  // the first strong Unicode BiDi character so pure-Arabic strings in an LTR UI render trailing
  // punctuation on the visual left.
  for (const auto &frag : spec.fragments) {
    const unsigned char *p = reinterpret_cast<const unsigned char *>(frag.text.data());
    const size_t len = frag.text.size();
    size_t i = 0;
    while (i < len) {
      uint32_t cp = 0;
      const unsigned char b0 = p[i];
      if (b0 < 0x80u) {
        cp = b0;
        i += 1;
      } else if ((b0 & 0xE0u) == 0xC0u && i + 1 < len) {
        cp = ((b0 & 0x1Fu) << 6) | (p[i + 1] & 0x3Fu);
        i += 2;
      } else if ((b0 & 0xF0u) == 0xE0u && i + 2 < len) {
        cp = ((b0 & 0x0Fu) << 12) | ((p[i + 1] & 0x3Fu) << 6) | (p[i + 2] & 0x3Fu);
        i += 3;
      } else if ((b0 & 0xF8u) == 0xF0u && i + 3 < len) {
        cp = ((b0 & 0x07u) << 18) | ((p[i + 1] & 0x3Fu) << 12) | ((p[i + 2] & 0x3Fu) << 6) | (p[i + 3] & 0x3Fu);
        i += 4;
      } else {
        i += 1;
        continue;
      }
      if ((cp >= 0x0590u && cp <= 0x08FFu) ||
          (cp >= 0xFB1Du && cp <= 0xFDFFu) ||
          (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        return NSWritingDirectionRightToLeft;
      }
      if ((cp >= 'A' && cp <= 'Z') ||
          (cp >= 'a' && cp <= 'z') ||
          (cp >= 0x00C0u && cp <= 0x02AFu) ||
          (cp >= 0x0370u && cp <= 0x058Fu) ||
          (cp >= 0x0900u && cp <= 0x1FFFu) ||
          (cp >= 0x3040u && cp <= 0xD7AFu)) {
        return NSWritingDirectionLeftToRight;
      }
    }
  }
  return fallbackRtl ? NSWritingDirectionRightToLeft : NSWritingDirectionLeftToRight;
}

BuiltAttributedResult buildAttributedString(
    const ParagraphSpec &spec,
    float fontScale,
    float scaleAdjustMultiplier,
    bool effectiveRtl) {
  BuiltAttributedResult out;
  out.attr = [[NSMutableAttributedString alloc] init];
  out.ranges = [NSMutableArray arrayWithCapacity:spec.fragments.size()];
  out.targetTags = [NSMutableArray arrayWithCapacity:spec.fragments.size()];
  out.isLinks = [NSMutableArray arrayWithCapacity:spec.fragments.size()];

  // Paragraph-level lineHeight is the max explicit lineHeight across fragments (matches CSS / RN).
  float paragraphLineHeightPt = 0.f;
  for (const auto &frag : spec.fragments) {
    if (frag.lineHeightDp > 0.f) {
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          fontScale, frag.allowFontScaling, frag.maxFontSizeMultiplier);
      const float lh = frag.lineHeightDp * mult * scaleAdjustMultiplier;
      if (lh > paragraphLineHeightPt) paragraphLineHeightPt = lh;
    }
  }
  out.maxExplicitLineHeightPt = paragraphLineHeightPt;

  NSMutableParagraphStyle *pStyle = [[NSMutableParagraphStyle alloc] init];
  pStyle.alignment = nsAlignmentFromCode(spec.alignment, effectiveRtl);
  pStyle.baseWritingDirection = resolveParagraphWritingDirection(spec, effectiveRtl);
  pStyle.lineBreakMode = NSLineBreakByWordWrapping;
  if (paragraphLineHeightPt > 0.f) {
    pStyle.minimumLineHeight = static_cast<CGFloat>(paragraphLineHeightPt);
    pStyle.maximumLineHeight = static_cast<CGFloat>(paragraphLineHeightPt);
  }
  if (spec.hyphenation > 0) {
    pStyle.hyphenationFactor = (spec.hyphenation == 2) ? 1.0f : 0.5f;
  }

  for (const auto &frag : spec.fragments) {
    NSString *piece = applyTextTransform(frag.text, frag.transform);
    const NSUInteger pieceLen = piece.length;
    if (pieceLen == 0) continue;
    out.hasNonEmptyText = true;

    const float mult = DeterministicHostMeasurer::effectiveFontScale(
        fontScale, frag.allowFontScaling, frag.maxFontSizeMultiplier);
    const float sizePt = std::max(1.0f, frag.fontSizeDp * mult * scaleAdjustMultiplier);
    UIFont *font = buildFont(sizePt, frag.fontWeight, frag.italic, frag.fontFamily, frag.fontVariant);

    NSMutableDictionary<NSAttributedStringKey, id> *attrs = [NSMutableDictionary dictionaryWithCapacity:10];
    attrs[NSFontAttributeName] = font;
    attrs[NSForegroundColorAttributeName] = uiColorFromArgb(frag.color, frag.opacity);
    attrs[NSParagraphStyleAttributeName] = pStyle;

    // Baseline-center explicit lineHeight so glyphs align vertically identically to CSS/Android.
    if (paragraphLineHeightPt > 0.f) {
      const CGFloat naturalH = font.lineHeight;
      const CGFloat delta = static_cast<CGFloat>(paragraphLineHeightPt) - naturalH;
      if (std::fabs(delta) > 0.01) {
        attrs[NSBaselineOffsetAttributeName] = @(delta * 0.5);
      }
    }

    if (std::isfinite(frag.letterSpacingDp) && frag.letterSpacingDp != 0.f) {
      attrs[NSKernAttributeName] = @(static_cast<CGFloat>(frag.letterSpacingDp * mult * scaleAdjustMultiplier));
    }
    if ((frag.flags & 1) != 0) {
      attrs[NSUnderlineStyleAttributeName] = @(NSUnderlineStyleSingle);
    }
    if ((frag.flags & 2) != 0) {
      attrs[NSStrikethroughStyleAttributeName] = @(NSUnderlineStyleSingle);
    }
    if ((frag.flags & 4) != 0 && frag.backgroundColor != 0) {
      attrs[NSBackgroundColorAttributeName] = uiColorFromArgb(frag.backgroundColor, frag.opacity);
    }
    if (frag.shadowRadiusDp > 0.f || frag.shadowDxDp != 0.f || frag.shadowDyDp != 0.f) {
      NSShadow *shadow = [[NSShadow alloc] init];
      shadow.shadowOffset = CGSizeMake(frag.shadowDxDp, frag.shadowDyDp);
      shadow.shadowBlurRadius = std::max(0.f, frag.shadowRadiusDp);
      shadow.shadowColor = uiColorFromArgb(frag.shadowColor, std::numeric_limits<float>::quiet_NaN());
      attrs[NSShadowAttributeName] = shadow;
    }

    const NSRange range = NSMakeRange(out.attr.length, pieceLen);
    [out.attr appendAttributedString:[[NSAttributedString alloc] initWithString:piece attributes:attrs]];

    if (frag.targetTag != 0 || frag.isLink) {
      [out.ranges addObject:[NSValue valueWithRange:range]];
      [out.targetTags addObject:@(frag.targetTag)];
      [out.isLinks addObject:@(frag.isLink)];
    }
  }

  return out;
}

struct CoreTextLayoutOutcome {
  float widthPt = 0.f;
  float heightPt = 0.f;
  bool truncated = false;
  int32_t lineCount = 0;
  CTFramesetterRef framesetter = NULL;
  CTFrameRef frame = NULL;

  ~CoreTextLayoutOutcome() {
    if (frame != NULL) CFRelease(frame);
    if (framesetter != NULL) CFRelease(framesetter);
  }
  CoreTextLayoutOutcome() = default;
  CoreTextLayoutOutcome(const CoreTextLayoutOutcome &) = delete;
  CoreTextLayoutOutcome &operator=(const CoreTextLayoutOutcome &) = delete;
};

// Measures attributed string with CoreText `CTFramesetter`, honoring `maxLines`, explicit `lineHeight`,
// Arabic diacritic / typographic overhang protection, and Retina pixel-snapping.
void layoutWithCoreText(
    NSAttributedString *attr,
    float maxWidthPt,
    MeasureMode widthMode,
    float maxHeightPt,
    MeasureMode heightMode,
    int32_t maxLines,
    float explicitLineHeightPt,
    float scale,
    CoreTextLayoutOutcome &out) {
  const NSUInteger totalLen = attr.length;
  if (totalLen == 0) {
    out.widthPt = (widthMode == MeasureMode::Exactly && std::isfinite(maxWidthPt)) ? std::max(0.f, maxWidthPt) : 0.f;
    out.heightPt = (heightMode == MeasureMode::Exactly && std::isfinite(maxHeightPt)) ? std::max(0.f, maxHeightPt) : 0.f;
    return;
  }

  const CGFloat frameW = (widthMode == MeasureMode::Undefined || !std::isfinite(maxWidthPt))
      ? static_cast<CGFloat>(kUnboundedPt)
      : static_cast<CGFloat>(std::max(0.f, maxWidthPt));
  const CGFloat frameH = static_cast<CGFloat>(kUnboundedPt);

  CTFramesetterRef fs = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
  if (fs == NULL) return;
  out.framesetter = fs;

  CGPathRef path = CGPathCreateWithRect(CGRectMake(0.0, 0.0, frameW, frameH), NULL);
  CTFrameRef frame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, NULL);
  CGPathRelease(path);
  if (frame == NULL) return;
  out.frame = frame;

  CFArrayRef lines = CTFrameGetLines(frame);
  const CFIndex rawLineCount = CFArrayGetCount(lines);
  if (rawLineCount <= 0) {
    out.widthPt = (widthMode == MeasureMode::Exactly) ? static_cast<float>(frameW) : 0.f;
    out.heightPt = 0.f;
    return;
  }

  const CFIndex keptLines = (maxLines > 0 && rawLineCount > maxLines) ? maxLines : rawLineCount;
  out.lineCount = static_cast<int32_t>(rawLineCount);

  // Detect truncation either by exceeding `maxLines` or by unplaced glyphs in constrained width.
  const CFRange visibleRange = CTFrameGetVisibleStringRange(frame);
  out.truncated = (maxLines > 0 && rawLineCount > maxLines) ||
      (visibleRange.location + visibleRange.length < static_cast<CFIndex>(totalLen));

  std::vector<CGPoint> origins(static_cast<size_t>(keptLines));
  CTFrameGetLineOrigins(frame, CFRangeMake(0, keptLines), origins.data());

  CGFloat maxLineW = 0.0;
  CGFloat sumLineH = 0.0;
  for (CFIndex i = 0; i < keptLines; ++i) {
    CTLineRef line = static_cast<CTLineRef>(CFArrayGetValueAtIndex(lines, i));
    CGFloat ascent = 0.0, descent = 0.0, leading = 0.0;
    const double rawAdv = CTLineGetTypographicBounds(line, &ascent, &descent, &leading);
    // Do not strip spaces when line is whitespace-only; otherwise match standard UIKit trailing whitespace trim.
    const double trailingWs = CTLineGetTrailingWhitespaceWidth(line);
    const double trimmedW = (rawAdv > trailingWs) ? (rawAdv - trailingWs) : rawAdv;
    if (trimmedW > maxLineW) maxLineW = static_cast<CGFloat>(trimmedW);

    // Protect Arabic Tashkeel / tall-script diacritic bounds when no fixed `lineHeight` overrides it.
    const CGFloat typoH = ascent + descent + std::max<CGFloat>(0.0, leading);
    if (explicitLineHeightPt > 0.f) {
      sumLineH += static_cast<CGFloat>(explicitLineHeightPt);
    } else {
      sumLineH += typoH;
    }
  }

  // Also check CoreText origin span so inter-line spacing from paragraph style is never under-measured.
  if (keptLines >= 1) {
    CTLineRef firstLine = static_cast<CTLineRef>(CFArrayGetValueAtIndex(lines, 0));
    CTLineRef lastLine = static_cast<CTLineRef>(CFArrayGetValueAtIndex(lines, keptLines - 1));
    CGFloat firstAsc = 0.0, lastDesc = 0.0, unused = 0.0;
    CTLineGetTypographicBounds(firstLine, &firstAsc, &unused, &unused);
    CTLineGetTypographicBounds(lastLine, &unused, &lastDesc, &unused);
    const CGFloat originSpanH = (origins[0].y - origins[static_cast<size_t>(keptLines - 1)].y) + firstAsc + lastDesc;
    if (explicitLineHeightPt <= 0.f && originSpanH > sumLineH) {
      sumLineH = originSpanH;
    }
  }

  float finalW = ceilPt(static_cast<float>(maxLineW), scale);
  if (widthMode == MeasureMode::Exactly && std::isfinite(maxWidthPt)) {
    finalW = std::max(0.f, maxWidthPt);
  } else if (widthMode == MeasureMode::AtMost && std::isfinite(maxWidthPt)) {
    finalW = std::min(finalW, std::max(0.f, maxWidthPt));
  }

  float finalH = ceilPt(static_cast<float>(sumLineH), scale);
  if (heightMode == MeasureMode::Exactly && std::isfinite(maxHeightPt)) {
    finalH = std::max(0.f, maxHeightPt);
  } else if (heightMode == MeasureMode::AtMost && std::isfinite(maxHeightPt)) {
    finalH = std::min(finalH, std::max(0.f, maxHeightPt));
  }

  out.widthPt = finalW;
  out.heightPt = finalH;
}

uint64_t hashSingleKey(
    const std::string &text,
    const std::string &fam,
    float sizePt,
    int32_t weight,
    bool italic,
    float letterPt,
    float linePt,
    int32_t flags,
    int32_t transform,
    int32_t color,
    int32_t bgColor,
    int32_t fontVariant,
    int32_t align,
    int32_t maxLines,
    int32_t ellipsize,
    bool includeFontPadding,
    bool fit,
    float minFontSizePt,
    int32_t vAlign,
    bool rtl,
    float widthPt,
    int32_t widthMode,
    float heightPt,
    int32_t heightMode,
    float scale,
    float fontScale,
    int32_t categoryToken) noexcept {
  uint64_t h = 14695981039346656037ULL;
  for (unsigned char c : text) h = fnvMix(h, c);
  h = fnvMix(h, 0xffu);
  for (unsigned char c : fam) h = fnvMix(h, c);
  h = fnvMix(h, fbits(sizePt));
  h = fnvMix(h, static_cast<uint32_t>(weight));
  h = fnvMix(h, italic ? 1u : 0u);
  h = fnvMix(h, fbits(letterPt));
  h = fnvMix(h, fbits(linePt));
  h = fnvMix(h, static_cast<uint32_t>(flags));
  h = fnvMix(h, static_cast<uint32_t>(transform));
  h = fnvMix(h, static_cast<uint32_t>(color));
  h = fnvMix(h, static_cast<uint32_t>(bgColor));
  h = fnvMix(h, static_cast<uint32_t>(fontVariant));
  h = fnvMix(h, static_cast<uint32_t>(align));
  h = fnvMix(h, static_cast<uint32_t>(maxLines));
  h = fnvMix(h, static_cast<uint32_t>(ellipsize));
  h = fnvMix(h, includeFontPadding ? 1u : 0u);
  h = fnvMix(h, fit ? 1u : 0u);
  h = fnvMix(h, fbits(minFontSizePt));
  h = fnvMix(h, static_cast<uint32_t>(vAlign));
  h = fnvMix(h, rtl ? 1u : 0u);
  h = fnvMix(h, fbits(widthPt));
  h = fnvMix(h, static_cast<uint32_t>(widthMode));
  h = fnvMix(h, fbits(heightPt));
  h = fnvMix(h, static_cast<uint32_t>(heightMode));
  h = fnvMix(h, fbits(scale));
  h = fnvMix(h, fbits(fontScale));
  h = fnvMix(h, static_cast<uint32_t>(categoryToken));
  return h;
}

}  // namespace

void IosHostMeasurer::beginBatch() noexcept {
  batchPrepared_.clear();
}

bool IosHostMeasurer::hasPrepared() const noexcept {
  return !batchPrepared_.empty();
}

void IosHostMeasurer::clearPreparedBatch() noexcept {
  batchPrepared_.clear();
}

NSArray<id> *IosHostMeasurer::takePreparedBatch(const std::vector<int32_t> &handles) noexcept {
  if (handles.empty()) {
    batchPrepared_.clear();
    return @[];
  }
  NSMutableArray<id> *out = [NSMutableArray arrayWithCapacity:handles.size()];
  for (int32_t h : handles) {
    if (h >= 0 && static_cast<size_t>(h) < batchPrepared_.size() && batchPrepared_[static_cast<size_t>(h)] != nil) {
      [out addObject:batchPrepared_[static_cast<size_t>(h)]];
    } else {
      [out addObject:[NSNull null]];
    }
  }
  batchPrepared_.clear();
  return out;
}

void IosHostMeasurer::setContentSizeCategoryToken(int32_t token) noexcept {
  activeCategoryToken_.store(token, std::memory_order_release);
}

int32_t IosHostMeasurer::pushPrepared(SveltePreparedText *prepared) noexcept {
  if (prepared == nil) return -1;
  const int32_t idx = static_cast<int32_t>(batchPrepared_.size());
  batchPrepared_.push_back(prepared);
  return idx;
}

MeasureResult IosHostMeasurer::measureText(
    const ParagraphSpec &spec,
    float widthDp,
    MeasureMode widthMode,
    float heightDp,
    MeasureMode heightMode,
    float density,
    float fontScale,
    bool rtl) {
  if (spec.fragments.empty()) {
    const float w = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) ? std::max(0.f, widthDp) : 0.f;
    return {w, 0.f, -1};
  }

  const float safeScale = (std::isfinite(density) && density > 0.f) ? density : 1.f;
  const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
  const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
  const int32_t catToken = activeCategoryToken_.load(std::memory_order_acquire);

  @autoreleasepool {
    // Fast 256-slot cache for single-fragment text (eliminates duplicate Yoga flex double-measurement).
    const bool cacheable = (spec.fragments.size() == 1u) &&
        !spec.adjustsFontSizeToFit &&
        spec.fragments[0].targetTag == 0 &&
        !spec.fragments[0].isLink &&
        spec.fragments[0].shadowRadiusDp == 0.f &&
        spec.fragments[0].shadowDxDp == 0.f &&
        spec.fragments[0].shadowDyDp == 0.f &&
        !std::isfinite(spec.fragments[0].opacity);

    uint64_t cacheHash = 0;
    float singleSizePt = 0.f;
    float singleLetterPt = 0.f;
    float singleLinePt = 0.f;

    if (cacheable) {
      const auto &f = spec.fragments[0];
      if (f.text.empty()) {
        const float w = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) ? std::max(0.f, widthDp) : 0.f;
        return {w, 0.f, -1};
      }
      const float mult = DeterministicHostMeasurer::effectiveFontScale(
          safeFontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
      singleSizePt = f.fontSizeDp * mult;
      singleLetterPt = f.letterSpacingDp * mult;
      singleLinePt = f.lineHeightDp * mult;

      cacheHash = hashSingleKey(
          f.text, f.fontFamily, singleSizePt, f.fontWeight, f.italic, singleLetterPt, singleLinePt,
          f.flags, f.transform, f.color, f.backgroundColor, f.fontVariant,
          spec.alignment, spec.maxLines, spec.ellipsize, spec.includeFontPadding,
          spec.adjustsFontSizeToFit, spec.minimumFontSizePx, spec.textAlignVertical,
          effectiveRtl, widthDp, static_cast<int32_t>(widthMode), heightDp, static_cast<int32_t>(heightMode),
          safeScale, safeFontScale, catToken);

      std::lock_guard<std::mutex> lock(cacheMutex_);
      if (cachedScale_ != safeScale || cachedFontScale_ != safeFontScale || cachedCategoryToken_ != catToken) {
        for (auto &entry : singleCache_) {
          entry.valid = false;
          entry.prepared = nil;
        }
        cachedScale_ = safeScale;
        cachedFontScale_ = safeFontScale;
        cachedCategoryToken_ = catToken;
      }

      const auto &slot = singleCache_[cacheHash & (kSingleCacheSize - 1u)];
      if (slot.valid && slot.hash == cacheHash &&
          slot.widthMode == static_cast<int32_t>(widthMode) &&
          slot.heightMode == static_cast<int32_t>(heightMode) &&
          slot.widthPt == widthDp && slot.heightPt == heightDp &&
          slot.sizePt == singleSizePt && slot.fontWeight == f.fontWeight &&
          slot.italic == f.italic && slot.rtl == effectiveRtl &&
          slot.maxLines == spec.maxLines && slot.align == spec.alignment &&
          slot.ellipsize == spec.ellipsize && slot.includeFontPadding == spec.includeFontPadding &&
          slot.flags == f.flags && slot.transform == f.transform &&
          slot.color == f.color && slot.bgColor == f.backgroundColor &&
          slot.fontVariant == f.fontVariant &&
          slot.letterPtBits == fbits(singleLetterPt) && slot.linePtBits == fbits(singleLinePt) &&
          slot.text == f.text && slot.fontFamily == f.fontFamily) {
        const int32_t handle = pushPrepared(slot.prepared);
        return {slot.outW, slot.outH, handle};
      }
    }

    // Build attributed string and run CoreText layout (with bounded binary search for `adjustsFontSizeToFit`).
    float bestScaleMult = 1.0f;
    BuiltAttributedResult built = buildAttributedString(spec, safeFontScale, bestScaleMult, effectiveRtl);
    if (!built.hasNonEmptyText) {
      const float w = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) ? std::max(0.f, widthDp) : 0.f;
      return {w, 0.f, -1};
    }

    CoreTextLayoutOutcome outcome;
    layoutWithCoreText(
        built.attr, widthDp, widthMode, heightDp, heightMode,
        spec.maxLines, built.maxExplicitLineHeightPt, safeScale, outcome);

    if (spec.adjustsFontSizeToFit &&
        (outcome.truncated ||
         (heightMode != MeasureMode::Undefined && std::isfinite(heightDp) && outcome.heightPt > heightDp))) {
      // Compute floor multiplier from `minimumFontSizePx` (which is in pt on iOS when emitPixels=false).
      float baseFontSize = 14.f;
      if (!spec.fragments.empty() && spec.fragments[0].fontSizeDp > 0.f) {
        baseFontSize = spec.fragments[0].fontSizeDp;
      }
      const float minPt = (std::isfinite(spec.minimumFontSizePx) && spec.minimumFontSizePx > 0.f)
          ? spec.minimumFontSizePx
          : (baseFontSize * 0.5f);
      float lo = std::clamp(minPt / std::max(1.f, baseFontSize), 0.1f, 1.0f);
      float hi = 1.0f;
      float chosen = lo;
      for (int iter = 0; iter < kMaxFitIterations; ++iter) {
        const float mid = 0.5f * (lo + hi);
        BuiltAttributedResult probe = buildAttributedString(spec, safeFontScale, mid, effectiveRtl);
        CoreTextLayoutOutcome probeOut;
        layoutWithCoreText(
            probe.attr, widthDp, widthMode, heightDp, heightMode,
            spec.maxLines, probe.maxExplicitLineHeightPt, safeScale, probeOut);
        const bool fitsHeight = (heightMode == MeasureMode::Undefined || !std::isfinite(heightDp) || probeOut.heightPt <= heightDp);
        if (!probeOut.truncated && fitsHeight) {
          chosen = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      built = buildAttributedString(spec, safeFontScale, chosen, effectiveRtl);
      CoreTextLayoutOutcome fitted;
      layoutWithCoreText(
          built.attr, widthDp, widthMode, heightDp, heightMode,
          spec.maxLines, built.maxExplicitLineHeightPt, safeScale, fitted);
      outcome.widthPt = fitted.widthPt;
      outcome.heightPt = fitted.heightPt;
      outcome.truncated = fitted.truncated;
      outcome.lineCount = fitted.lineCount;
      if (outcome.frame != NULL) CFRelease(outcome.frame);
      if (outcome.framesetter != NULL) CFRelease(outcome.framesetter);
      outcome.frame = fitted.frame;
      outcome.framesetter = fitted.framesetter;
      fitted.frame = NULL;
      fitted.framesetter = NULL;
    }

    const CGFloat constraintW = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp))
        ? static_cast<CGFloat>(outcome.widthPt)
        : static_cast<CGFloat>(std::max(0.f, widthDp));

    SveltePreparedText *prepared = [[SveltePreparedText alloc]
        initWithAttributedString:built.attr
                     framesetter:outcome.framesetter
                           frame:outcome.frame
                    measuredSize:CGSizeMake(outcome.widthPt, outcome.heightPt)
                 constraintWidth:constraintW
                        maxLines:spec.maxLines
                       ellipsize:spec.ellipsize
                       alignment:spec.alignment
               textAlignVertical:spec.textAlignVertical
                             rtl:effectiveRtl ? YES : NO
                       truncated:outcome.truncated ? YES : NO
                  fragmentRanges:built.ranges
              fragmentTargetTags:built.targetTags
                 fragmentIsLinks:built.isLinks];

    if (cacheable) {
      const auto &f = spec.fragments[0];
      std::lock_guard<std::mutex> lock(cacheMutex_);
      auto &slot = singleCache_[cacheHash & (kSingleCacheSize - 1u)];
      slot.valid = true;
      slot.hash = cacheHash;
      slot.widthMode = static_cast<int32_t>(widthMode);
      slot.heightMode = static_cast<int32_t>(heightMode);
      slot.widthPt = widthDp;
      slot.heightPt = heightDp;
      slot.sizePt = singleSizePt;
      slot.fontWeight = f.fontWeight;
      slot.italic = f.italic;
      slot.rtl = effectiveRtl;
      slot.maxLines = spec.maxLines;
      slot.align = spec.alignment;
      slot.ellipsize = spec.ellipsize;
      slot.includeFontPadding = spec.includeFontPadding;
      slot.flags = f.flags;
      slot.transform = f.transform;
      slot.color = f.color;
      slot.bgColor = f.backgroundColor;
      slot.fontVariant = f.fontVariant;
      slot.letterPtBits = fbits(singleLetterPt);
      slot.linePtBits = fbits(singleLinePt);
      slot.text = f.text;
      slot.fontFamily = f.fontFamily;
      slot.outW = outcome.widthPt;
      slot.outH = outcome.heightPt;
      slot.prepared = prepared;
    }

    const int32_t handle = pushPrepared(prepared);
    return {outcome.widthPt, outcome.heightPt, handle};
  }
}

MeasureResult IosHostMeasurer::measureInput(
    const InputMeasureSpec &spec,
    float widthDp,
    MeasureMode widthMode,
    float heightDp,
    MeasureMode heightMode,
    float density,
    float fontScale) {
  const float safeScale = (std::isfinite(density) && density > 0.f) ? density : 1.f;
  const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
  const float mult = DeterministicHostMeasurer::effectiveFontScale(
      safeFontScale, spec.allowFontScaling, spec.maxFontSizeMultiplier);
  const float sizePt = std::max(1.f, (spec.fontSizeDp > 0.f ? spec.fontSizeDp : 14.f) * mult);
  const float linePt = spec.lineHeightDp > 0.f ? (spec.lineHeightDp * mult) : 0.f;

  @autoreleasepool {
    UIFont *font = [UIFont systemFontOfSize:static_cast<CGFloat>(sizePt)];
    const float singleLineH = linePt > 0.f
        ? linePt
        : static_cast<float>(font.lineHeight);
    // Match `UITextField` / `UITextView` default internal insets (8pt single-line, 16pt multiline).
    const float vertPadPt = spec.multiline ? 16.f : 8.f;

    const std::string &sample = !spec.text.empty() ? spec.text : spec.placeholder;
    if (!spec.multiline) {
      float outW = 0.f;
      if (widthMode == MeasureMode::Exactly && std::isfinite(widthDp)) {
        outW = std::max(0.f, widthDp);
      } else {
        NSString *ns = sample.empty()
            ? @" "
            : [[NSString alloc] initWithBytes:sample.data() length:sample.size() encoding:NSUTF8StringEncoding];
        NSAttributedString *as = [[NSAttributedString alloc]
            initWithString:(ns ?: @" ")
                attributes:@{ NSFontAttributeName : font }];
        CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
        const double adv = line != NULL ? CTLineGetTypographicBounds(line, NULL, NULL, NULL) : 0.0;
        if (line != NULL) CFRelease(line);
        outW = ceilPt(static_cast<float>(adv) + 8.f, safeScale);
        if (widthMode == MeasureMode::AtMost && std::isfinite(widthDp)) {
          outW = std::min(outW, std::max(0.f, widthDp));
        }
      }
      float outH = ceilPt(singleLineH + vertPadPt, safeScale);
      if (heightMode == MeasureMode::Exactly && std::isfinite(heightDp)) {
        outH = std::max(0.f, heightDp);
      } else if (heightMode == MeasureMode::AtMost && std::isfinite(heightDp)) {
        outH = std::min(outH, std::max(0.f, heightDp));
      }
      return {outW, outH, -1};
    }

    // Multiline `UITextView` measurement using `CTFramesetter`.
    ParagraphSpec pSpec;
    TextFragmentSpec frag;
    frag.text = sample.empty() ? " " : sample;
    frag.fontSizeDp = spec.fontSizeDp > 0.f ? spec.fontSizeDp : 14.f;
    frag.lineHeightDp = spec.lineHeightDp;
    frag.allowFontScaling = spec.allowFontScaling;
    frag.maxFontSizeMultiplier = spec.maxFontSizeMultiplier;
    pSpec.fragments.push_back(std::move(frag));

    BuiltAttributedResult built = buildAttributedString(pSpec, safeFontScale, 1.0f, false);
    CoreTextLayoutOutcome outcome;
    const float innerW = (widthMode == MeasureMode::Undefined || !std::isfinite(widthDp))
        ? widthDp
        : std::max(0.f, widthDp - 10.f);
    layoutWithCoreText(
        built.attr, innerW, widthMode, heightDp, MeasureMode::Undefined,
        0, built.maxExplicitLineHeightPt, safeScale, outcome);

    // Trailing newline adds an empty editable line in `UITextView`.
    float textH = outcome.heightPt;
    if (!sample.empty() && sample.back() == '\n') {
      textH += singleLineH;
    }
    float outW = (widthMode == MeasureMode::Exactly && std::isfinite(widthDp))
        ? std::max(0.f, widthDp)
        : ceilPt(outcome.widthPt + 10.f, safeScale);
    if (widthMode == MeasureMode::AtMost && std::isfinite(widthDp)) {
      outW = std::min(outW, std::max(0.f, widthDp));
    }
    float outH = ceilPt(std::max(singleLineH, textH) + vertPadPt, safeScale);
    if (heightMode == MeasureMode::Exactly && std::isfinite(heightDp)) {
      outH = std::max(0.f, heightDp);
    } else if (heightMode == MeasureMode::AtMost && std::isfinite(heightDp)) {
      outH = std::min(outH, std::max(0.f, heightDp));
    }
    return {outW, outH, -1};
  }
}

MeasureResult IosHostMeasurer::measureIntrinsicView(Kind kind, int32_t styleCode, float /*density*/) {
  // Real iOS UIKit intrinsic content sizes in points:
  //   - UISwitch: 51 x 31 pt
  //   - UIActivityIndicatorView: .large (wire code 2=Large / 6=LargeInverse) = 37 x 37 pt,
  //     .medium (0=Normal / 1=Small / 5=SmallInverse) = 20 x 20 pt.
  if (kind == Kind::kSwitch) {
    return {51.f, 31.f, -1};
  }
  if (kind == Kind::kProgress) {
    const float dim = (styleCode == 2 || styleCode == 6) ? 37.f : 20.f;
    return {dim, dim, -1};
  }
  return {0.f, 0.f, -1};
}

MeasureResult IosHostMeasurer::measureForeign(
    int32_t slotTag,
    float widthDp,
    MeasureMode widthMode,
    float heightDp,
    MeasureMode heightMode) {
  return fallback_.measureForeign(slotTag, widthDp, widthMode, heightDp, heightMode);
}

}  // namespace expo::sveltecore::ios

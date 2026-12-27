import CoreText
import UIKit

/// Pure CoreText Direct Engine text view (`Kind::kText`).
///
/// Paints the exact `SveltePreparedText` (`CTFramesetterRef` / `CTFrameRef`) measured on the JS thread
/// by `IosHostMeasurer.mm` (measure == draw parity, zero double-shaping), with tail/head/middle
/// `CTLineCreateTruncatedLine` ellipsis, vertical alignment, and nested virtual-text fragment hit-testing.
@objc(SvelteEngineLabel)
public final class DirectTextView: UIView, DirectNodeView {
  public let directState: DirectNodeState

  private var prepared: SveltePreparedText?
  private var fallbackAttributed: NSAttributedString?
  private var motionTextColorArgb: Int32?
  private var motionColoredAttr: NSAttributedString?
  private var motionFormattedString: String?
  private var motionFormattedAttr: NSAttributedString?
  private var maxLines: Int32 = 0
  private var ellipsize: Int32 = 0
  private var textAlignVertical: Int32 = 0
  private var lastAutoA11yLabel: String?
  private var reframedFrame: CTFrame?
  private var reframedWidth: CGFloat = -1
  private var reframedHeight: CGFloat = 0
  private var reframedTruncated: Bool = false
  private weak var reframedSource: SveltePreparedText?

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .text)
    super.init(frame: .zero)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    isAccessibilityElement = true
    accessibilityTraits = .staticText
  }

  required init?(coder: NSCoder) {
    fatalError("DirectTextView does not support NSCoder")
  }

  public func applyText(from props: DirectPropSet, hasContent: Bool) {
    maxLines = props.maxLines
    ellipsize = props.ellipsize
    textAlignVertical = props.vAlign
    reframedFrame = nil
    reframedSource = nil
    reframedWidth = -1
    motionColoredAttr = nil

    if !hasContent {
      setNeedsDisplay()
      return
    }

    let baseText: String?
    if let prep = props.prepared {
      prepared = prep
      fallbackAttributed = nil
      baseText = prep.attributedString.string
      updateLinkAccessibilityTraits(prep: prep)
    } else if !props.fragments.isEmpty {
      prepared = nil
      let fb = buildFallbackAttributed(from: props)
      fallbackAttributed = fb
      baseText = fb.string
    } else {
      prepared = nil
      fallbackAttributed = nil
      baseText = nil
    }
    if let activeMotion = motionFormattedString {
      // Preserve live UI-thread formatted text across Dark Mode / Dynamic Type commits while picking up updated style attributes.
      motionFormattedAttr = buildMotionFormattedAttr(activeMotion)
      syncAutoAccessibilityLabel(activeMotion)
    } else {
      syncAutoAccessibilityLabel(baseText)
    }
    setNeedsDisplay()
  }

  private func syncAutoAccessibilityLabel(_ text: String?) {
    if let text {
      if (accessibilityLabel?.isEmpty ?? true) || accessibilityLabel == lastAutoA11yLabel {
        accessibilityLabel = text
        lastAutoA11yLabel = text
      }
    } else if accessibilityLabel == lastAutoA11yLabel {
      accessibilityLabel = nil
      lastAutoA11yLabel = nil
    }
  }

  /// Restores the auto-derived text `accessibilityLabel` when a style-only prop update clears `p.label`.
  public func restoreAutoAccessibilityLabelIfNeeded() {
    if (accessibilityLabel?.isEmpty ?? true), let auto = lastAutoA11yLabel {
      accessibilityLabel = auto
    }
  }

  private func buildMotionFormattedAttr(_ text: String) -> NSAttributedString {
    let baseAttr = prepared?.attributedString ?? fallbackAttributed
    var attrs: [NSAttributedString.Key: Any]
    if let baseAttr, baseAttr.length > 0 {
      attrs = baseAttr.attributes(at: 0, effectiveRange: nil)
    } else {
      attrs = [.font: UIFont.systemFont(ofSize: 14), .foregroundColor: UIColor.label]
    }
    if let colorArgb = motionTextColorArgb {
      attrs[.foregroundColor] = uiColorFromArgb(colorArgb)
    }
    return NSAttributedString(string: text, attributes: attrs)
  }

  /// Applies or clears a UI-thread MotionGraph `textColor` override (propCode 19).
  public func setMotionTextColor(_ argb: Int32?) {
    if motionTextColorArgb == argb { return }
    motionTextColorArgb = argb
    motionColoredAttr = nil
    if let activeMotion = motionFormattedString {
      motionFormattedAttr = buildMotionFormattedAttr(activeMotion)
    }
    reframedFrame = nil
    reframedSource = nil
    reframedWidth = -1
    setNeedsDisplay()
  }

  /// Applies a UI-thread zero-JS formatted numeric string from `MotionGraphCore` (`TextFormatBinding`),
  /// preserving font/color/paragraphStyle from the committed text attributes without Yoga or JS commits.
  public func setMotionFormattedText(_ text: String?) {
    guard let text else {
      if motionFormattedString != nil {
        motionFormattedString = nil
        motionFormattedAttr = nil
        syncAutoAccessibilityLabel(prepared?.attributedString.string ?? fallbackAttributed?.string)
        setNeedsDisplay()
      }
      return
    }
    if motionFormattedString == text { return }
    motionFormattedString = text
    motionFormattedAttr = buildMotionFormattedAttr(text)
    syncAutoAccessibilityLabel(text)
    setNeedsDisplay()
  }

  /// Content insets committed by `DirectEngineCore` (already include padding + border per edge).
  private func contentInsets() -> (left: CGFloat, top: CGFloat, right: CGFloat, bottom: CGFloat) {
    let st = directState
    return (max(0, st.padL), max(0, st.padT), max(0, st.padR), max(0, st.padB))
  }

  private func resolvePreparedFrame(_ prep: SveltePreparedText, contentWidth: CGFloat) -> (frame: CTFrame, height: CGFloat, truncated: Bool)? {
    let curW = contentWidth
    let hasMotionColor = motionTextColorArgb != nil
    let isUnboundedLeftLtr = !hasMotionColor && prep.alignment == 0 && !prep.rtl &&
      prep.constraintWidth >= 500_000 && curW > 0 && prep.measuredSize.width <= curW + 0.5
    let needsReframe = hasMotionColor || (!isUnboundedLeftLtr && curW > 0 && prep.constraintWidth > 0 && abs(prep.constraintWidth - curW) > 0.5)
    if !needsReframe, let rawFrame = prep.frameRef() {
      return (rawFrame as! CTFrame, prep.measuredSize.height, prep.truncated)
    }
    if reframedSource === prep, let cached = reframedFrame, abs(reframedWidth - curW) <= 0.5 {
      return (cached, reframedHeight, reframedTruncated)
    }
    let fs: CTFramesetter
    if let colorArgb = motionTextColorArgb {
      let tinted = NSMutableAttributedString(attributedString: prep.attributedString)
      tinted.addAttribute(.foregroundColor, value: uiColorFromArgb(colorArgb), range: NSRange(location: 0, length: tinted.length))
      motionColoredAttr = tinted
      fs = CTFramesetterCreateWithAttributedString(tinted as CFAttributedString)
    } else if let rawFs = prep.framesetterRef() {
      fs = rawFs as! CTFramesetter
    } else {
      fs = CTFramesetterCreateWithAttributedString(prep.attributedString as CFAttributedString)
    }
    let w = max(1, curW > 0 ? curW : prep.constraintWidth)
    let path = CGPath(rect: CGRect(x: 0, y: 0, width: w, height: 100_000), transform: nil)
    let frame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, nil)
    let lines = CTFrameGetLines(frame) as NSArray
    let lineCount = lines.count
    let maxL = Int(prep.maxLines)
    let kept = (maxL > 0 && lineCount > maxL) ? maxL : lineCount
    let truncated = (maxL > 0 && lineCount > maxL)
    var measuredH: CGFloat = 0
    if kept > 0 {
      var origins = [CGPoint](repeating: .zero, count: kept)
      CTFrameGetLineOrigins(frame, CFRangeMake(0, kept), &origins)
      let firstLine = lines[0] as! CTLine
      let lastLine = lines[kept - 1] as! CTLine
      var a0: CGFloat = 0, d0: CGFloat = 0, l0: CGFloat = 0
      var a1: CGFloat = 0, d1: CGFloat = 0, l1: CGFloat = 0
      CTLineGetTypographicBounds(firstLine, &a0, &d0, &l0)
      CTLineGetTypographicBounds(lastLine, &a1, &d1, &l1)
      measuredH = max(0, (origins[0].y + a0) - (origins[kept - 1].y - d1))
    }
    reframedSource = prep
    reframedFrame = frame
    reframedWidth = curW
    reframedHeight = measuredH
    reframedTruncated = truncated
    return (frame, measuredH, truncated)
  }

  public func directDidUpdateLayout() {
    setNeedsDisplay()
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }

  public func prepareForDirectPoolReuse() {
    prepared = nil
    fallbackAttributed = nil
    motionTextColorArgb = nil
    motionColoredAttr = nil
    motionFormattedString = nil
    motionFormattedAttr = nil
    maxLines = 0
    ellipsize = 0
    textAlignVertical = 0
    lastAutoA11yLabel = nil
    reframedFrame = nil
    reframedWidth = -1
    reframedHeight = 0
    reframedTruncated = false
    reframedSource = nil
    DirectStyleApplier.resetBaseViewForPoolReuse(self)
    isOpaque = false
    contentMode = .redraw
    isAccessibilityElement = true
    accessibilityTraits = .staticText
    setNeedsDisplay()
  }

  /// Resolves nested `<Text onclick>` / link virtual fragment tags using `CTLineGetStringIndexForPosition`.
  public func hitTestFragmentTag(at point: CGPoint) -> Int32? {
    guard let prep = prepared, !prep.fragmentRanges.isEmpty else { return nil }
    let insets = contentInsets()
    let contentW = max(1, bounds.width - insets.left - insets.right)
    let contentH = max(0, bounds.height - insets.top - insets.bottom)
    guard let resolved = resolvePreparedFrame(prep, contentWidth: contentW) else { return nil }
    let frame = resolved.frame
    let lines = CTFrameGetLines(frame) as NSArray
    let lineCount = lines.count
    guard lineCount > 0 else { return nil }

    let kept = (prep.maxLines > 0 && lineCount > Int(prep.maxLines)) ? Int(prep.maxLines) : lineCount
    var origins = [CGPoint](repeating: .zero, count: kept)
    CTFrameGetLineOrigins(frame, CFRangeMake(0, kept), &origins)

    let pathBox = CTFrameGetPath(frame).boundingBox
    let yOff = insets.top + verticalOffset(for: resolved.height, in: contentH)
    let flippedY = pathBox.height - (point.y - yOff)
    let localX = point.x - insets.left

    for i in 0..<kept {
      let line = lines[i] as! CTLine
      var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
      CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
      let baseY = origins[i].y
      if flippedY >= baseY - descent - 2 && flippedY <= baseY + ascent + 2 {
        let idx = CTLineGetStringIndexForPosition(line, CGPoint(x: localX - origins[i].x, y: 0))
        if idx != kCFNotFound {
          for f in 0..<prep.fragmentRanges.count {
            let range = prep.fragmentRanges[f].rangeValue
            if NSLocationInRange(idx, range) {
              let t = prep.fragmentTargetTags[f].int32Value
              if t != 0 { return t }
            }
          }
        }
      }
    }
    return nil
  }

  public override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    let insets = contentInsets()
    let contentW = max(1, bounds.width - insets.left - insets.right)
    let contentBoxH = max(0, bounds.height - insets.top - insets.bottom)

    let attr: NSAttributedString
    let ctFrame: CTFrame
    let effectiveMaxLines: Int
    let effectiveEllipsize: Int32
    let isTruncated: Bool
    let measuredTextH: CGFloat

    if let formatted = motionFormattedAttr, formatted.length > 0 {
      attr = formatted
      let fs = CTFramesetterCreateWithAttributedString(attr as CFAttributedString)
      let path = CGPath(rect: CGRect(x: 0, y: 0, width: contentW, height: 100_000), transform: nil)
      ctFrame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, nil)
      effectiveMaxLines = Int(maxLines)
      effectiveEllipsize = ellipsize
      let rawLines = CTFrameGetLines(ctFrame) as NSArray
      isTruncated = (effectiveMaxLines > 0 && rawLines.count > effectiveMaxLines)
      let suggested = CTFramesetterSuggestFrameSizeWithConstraints(
        fs, CFRangeMake(0, 0), nil, CGSize(width: contentW, height: 100_000), nil)
      measuredTextH = min(contentBoxH, ceil(suggested.height))
    } else if let prep = prepared, let resolved = resolvePreparedFrame(prep, contentWidth: contentW) {
      attr = motionColoredAttr ?? prep.attributedString
      ctFrame = resolved.frame
      effectiveMaxLines = Int(prep.maxLines)
      effectiveEllipsize = prep.ellipsize
      isTruncated = resolved.truncated
      measuredTextH = resolved.height
    } else if let fallback = fallbackAttributed, fallback.length > 0 {
      if let colorArgb = motionTextColorArgb {
        let tinted = NSMutableAttributedString(attributedString: fallback)
        tinted.addAttribute(.foregroundColor, value: uiColorFromArgb(colorArgb), range: NSRange(location: 0, length: tinted.length))
        attr = tinted
      } else {
        attr = fallback
      }
      let fs = CTFramesetterCreateWithAttributedString(attr as CFAttributedString)
      let path = CGPath(rect: CGRect(x: 0, y: 0, width: contentW, height: 100_000), transform: nil)
      ctFrame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, nil)
      effectiveMaxLines = Int(maxLines)
      effectiveEllipsize = ellipsize
      let rawLines = CTFrameGetLines(ctFrame) as NSArray
      isTruncated = (effectiveMaxLines > 0 && rawLines.count > effectiveMaxLines)
      measuredTextH = contentBoxH
    } else {
      return
    }

    let lines = CTFrameGetLines(ctFrame) as NSArray
    let rawCount = lines.count
    guard rawCount > 0 else { return }
    let drawCount = (effectiveMaxLines > 0 && rawCount > effectiveMaxLines) ? effectiveMaxLines : rawCount

    var origins = [CGPoint](repeating: .zero, count: drawCount)
    CTFrameGetLineOrigins(ctFrame, CFRangeMake(0, drawCount), &origins)
    let pathBox = CTFrameGetPath(ctFrame).boundingBox
    let yOffset = insets.top + verticalOffset(for: measuredTextH, in: contentBoxH)

    ctx.saveGState()
    ctx.textMatrix = .identity
    // Flip UIKit top-down coordinates into CoreText bottom-up space aligned with content insets `(insets.left, yOffset)`.
    ctx.translateBy(x: insets.left, y: pathBox.height + yOffset)
    ctx.scaleBy(x: 1.0, y: -1.0)

    for i in 0..<drawCount {
      let line = lines[i] as! CTLine
      let origin = origins[i]

      if i == drawCount - 1 && isTruncated && effectiveEllipsize != 3 {
        let lineRange = CTLineGetStringRange(line)
        let startLoc = max(0, min(attr.length, lineRange.location))
        let tailSlice = attr.attributedSubstring(from: NSRange(location: startLoc, length: attr.length - startLoc))
        let rawTokenAttrs = startLoc < attr.length ? attr.attributes(at: startLoc, effectiveRange: nil) : [:]
        let rawStyle = rawTokenAttrs[.paragraphStyle] as? NSParagraphStyle
        let baseDirection = resolveTruncationBaseDirection(
          for: tailSlice.string,
          style: rawStyle
        )
        let baseRtl = (baseDirection == .rightToLeft)
        let tailWithDirection = ensureBaseWritingDirection(tailSlice, direction: baseDirection)
        let tokenAttrs = buildEllipsisTokenAttributes(from: rawTokenAttrs, direction: baseDirection)
        let isolatedEllipsis = baseRtl ? "\u{2067}\u{2026}\u{2069}" : "\u{2066}\u{2026}\u{2069}"
        let ellipsisAttr = NSAttributedString(string: isolatedEllipsis, attributes: tokenAttrs)
        let token = CTLineCreateWithAttributedString(ellipsisAttr as CFAttributedString)
        let fullLine = CTLineCreateWithAttributedString(tailWithDirection as CFAttributedString)
        let mode: CTLineTruncationType
        switch effectiveEllipsize {
        case 1: mode = .start
        case 2: mode = .middle
        default: mode = .end
        }
        let truncWidth = Double(contentW)
        let finalLine = buildBidiSafeTruncatedLine(
          tail: tailWithDirection,
          fullLine: fullLine,
          ellipsis: ellipsisAttr,
          token: token,
          truncWidth: truncWidth,
          mode: mode,
          fallback: line
        )
        // Recompute the flush x-origin for `finalLine`: the character-truncated line is often
        // wider than the original word-wrapped `line`, so reusing `origins[i].x` shifts RTL and
        // right/center-aligned lines past the right edge and hard-clips leading RTL glyphs.
        let flushFactor: CGFloat
        switch rawStyle?.alignment ?? .natural {
        case .right: flushFactor = 1.0
        case .center: flushFactor = 0.5
        case .left: flushFactor = 0.0
        default: flushFactor = baseRtl ? 1.0 : 0.0
        }
        let penOffset = CGFloat(CTLineGetPenOffsetForFlush(finalLine, flushFactor, truncWidth))
        ctx.textPosition = CGPoint(x: max(0, penOffset), y: origin.y)
        CTLineDraw(finalLine, ctx)
      } else {
        ctx.textPosition = origin
        CTLineDraw(line, ctx)
      }
    }

    ctx.restoreGState()
  }

  private func resolveTruncationBaseDirection(for text: String, style: NSParagraphStyle?) -> NSWritingDirection {
    if let dir = style?.baseWritingDirection, dir != .natural {
      return dir
    }
    if let prep = prepared {
      return prep.rtl ? .rightToLeft : .leftToRight
    }
    for scalar in text.unicodeScalars {
      let v = scalar.value
      if (v >= 0x0590 && v <= 0x08FF) || (v >= 0xFB1D && v <= 0xFDFF) || (v >= 0xFE70 && v <= 0xFEFF) {
        return .rightToLeft
      }
      if (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) ||
         (v >= 0x00C0 && v <= 0x02AF) || (v >= 0x0370 && v <= 0x058F) ||
         (v >= 0x0900 && v <= 0x1FFF) || (v >= 0x3040 && v <= 0xD7AF) {
        return .leftToRight
      }
    }
    return effectiveUserInterfaceLayoutDirection == .rightToLeft ? .rightToLeft : .leftToRight
  }

  private func ensureBaseWritingDirection(_ source: NSAttributedString, direction: NSWritingDirection) -> NSAttributedString {
    guard source.length > 0 else { return source }
    if let existing = source.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle,
       existing.baseWritingDirection == direction {
      return source
    }
    let copy = NSMutableAttributedString(attributedString: source)
    let baseStyle = (source.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle
      ?? NSMutableParagraphStyle()
    baseStyle.baseWritingDirection = direction
    copy.addAttribute(.paragraphStyle, value: baseStyle, range: NSRange(location: 0, length: copy.length))
    return copy
  }

  private func buildEllipsisTokenAttributes(from attrs: [NSAttributedString.Key: Any], direction: NSWritingDirection) -> [NSAttributedString.Key: Any] {
    var out = attrs
    out.removeValue(forKey: .kern)
    let style = (attrs[.paragraphStyle] as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle
      ?? NSMutableParagraphStyle()
    style.baseWritingDirection = direction
    out[.paragraphStyle] = style
    return out
  }

  private func buildBidiSafeTruncatedLine(
    tail: NSAttributedString,
    fullLine: CTLine,
    ellipsis: NSAttributedString,
    token: CTLine,
    truncWidth: Double,
    mode: CTLineTruncationType,
    fallback: CTLine
  ) -> CTLine {
    let fullWidth = CTLineGetTypographicBounds(fullLine, nil, nil, nil)
    if fullWidth <= truncWidth {
      return fullLine
    }
    let nsStr = tail.string as NSString
    let totalLen = tail.length
    guard totalLen > 0, mode == .start || mode == .middle else {
      return CTLineCreateTruncatedLine(fullLine, truncWidth, mode, token) ?? fallback
    }
    let tokenWidth = CTLineGetTypographicBounds(token, nil, nil, nil)
    if tokenWidth > truncWidth {
      return CTLineCreateTruncatedLine(fullLine, truncWidth, mode, token) ?? fallback
    }
    let maxKeepWindow = min(totalLen, max(256, Int(ceil(truncWidth)) * 2))

    if mode == .start {
      var lo = max(0, totalLen - maxKeepWindow)
      var hi = totalLen
      var bestLine: CTLine? = nil
      while lo <= hi {
        let mid = lo + (hi - lo) / 2
        let startIdx: Int
        if mid >= totalLen {
          startIdx = totalLen
        } else {
          let r = nsStr.rangeOfComposedCharacterSequence(at: mid)
          startIdx = (r.location == mid) ? mid : min(totalLen, r.location + r.length)
        }
        let candidate = NSMutableAttributedString(attributedString: ellipsis)
        if startIdx < totalLen {
          candidate.append(tail.attributedSubstring(from: NSRange(location: startIdx, length: totalLen - startIdx)))
        }
        let line = CTLineCreateWithAttributedString(candidate as CFAttributedString)
        let w = CTLineGetTypographicBounds(line, nil, nil, nil)
        if w <= truncWidth {
          bestLine = line
          if startIdx == 0 { break }
          hi = mid - 1
        } else {
          lo = mid + 1
        }
      }
      if let bestLine { return bestLine }
      return CTLineCreateTruncatedLine(fullLine, truncWidth, mode, token) ?? fallback
    }

    // `.middle` mode: keep logical prefix + BiDi-isolated ellipsis + logical suffix, avoiding
    // CoreText run-splicing artifacts (colliding glyphs or orphan digits across mixed runs).
    var lo = 1
    var hi = min(totalLen - 1, maxKeepWindow)
    var bestLine: CTLine? = nil
    while lo <= hi {
      let keep = lo + (hi - lo) / 2
      let rawPrefixEnd = (keep + 1) / 2
      let rawSuffixStart = totalLen - (keep / 2)
      let prefixEnd: Int
      if rawPrefixEnd <= 0 {
        prefixEnd = 0
      } else if rawPrefixEnd >= totalLen {
        prefixEnd = totalLen
      } else {
        let r = nsStr.rangeOfComposedCharacterSequence(at: rawPrefixEnd - 1)
        prefixEnd = min(totalLen, r.location + r.length)
      }
      let suffixStart: Int
      if rawSuffixStart >= totalLen {
        suffixStart = totalLen
      } else if rawSuffixStart <= prefixEnd {
        suffixStart = prefixEnd
      } else {
        let r = nsStr.rangeOfComposedCharacterSequence(at: rawSuffixStart)
        suffixStart = max(prefixEnd, r.location)
      }
      let candidate = NSMutableAttributedString()
      if prefixEnd > 0 {
        candidate.append(tail.attributedSubstring(from: NSRange(location: 0, length: prefixEnd)))
      }
      candidate.append(ellipsis)
      if suffixStart < totalLen {
        candidate.append(tail.attributedSubstring(from: NSRange(location: suffixStart, length: totalLen - suffixStart)))
      }
      let line = CTLineCreateWithAttributedString(candidate as CFAttributedString)
      let w = CTLineGetTypographicBounds(line, nil, nil, nil)
      if w <= truncWidth {
        bestLine = line
        lo = keep + 1
      } else {
        hi = keep - 1
      }
    }
    return bestLine ?? CTLineCreateTruncatedLine(fullLine, truncWidth, mode, token) ?? fallback
  }

  private func verticalOffset(for measuredHeight: CGFloat, in contentHeight: CGFloat) -> CGFloat {
    let extra = max(0, contentHeight - measuredHeight)
    switch textAlignVertical {
    case 1: return extra * 0.5
    case 2: return extra
    default: return 0
    }
  }

  private func updateLinkAccessibilityTraits(prep: SveltePreparedText) {
    let hasLink = prep.fragmentIsLinks.contains { $0.boolValue }
    if hasLink {
      accessibilityTraits.insert(.link)
    } else {
      accessibilityTraits.remove(.link)
    }
  }

  private func buildFallbackAttributed(from props: DirectPropSet) -> NSAttributedString {
    let result = NSMutableAttributedString()
    for fr in props.fragments {
      let font = UIFont.systemFont(ofSize: CGFloat(max(1, fr.sizePt)))
      let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: uiColorFromArgb(fr.color),
      ]
      result.append(NSAttributedString(string: fr.text, attributes: attrs))
    }
    return result
  }
}

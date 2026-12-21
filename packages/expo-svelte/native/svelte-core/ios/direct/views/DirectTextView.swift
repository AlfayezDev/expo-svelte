import CoreText
import UIKit

/// Pure CoreText Direct Engine text view (`Kind::kText`).
///
/// Paints the exact `SveltePreparedText` (`CTFramesetterRef` / `CTFrameRef`) measured on the JS thread
/// by `IosHostMeasurer.mm` (measure == draw parity, zero double-shaping), with tail/head/middle
/// `CTLineCreateTruncatedLine` ellipsis, vertical alignment, and nested virtual-text fragment hit-testing.
public final class DirectTextView: UIView, DirectNodeView {
  public let directState: DirectNodeState

  private var prepared: SveltePreparedText?
  private var fallbackAttributed: NSAttributedString?
  private var maxLines: Int32 = 0
  private var ellipsize: Int32 = 0
  private var textAlignVertical: Int32 = 0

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

  public func applyText(from props: DirectPropSet) {
    maxLines = props.maxLines
    ellipsize = props.ellipsize
    textAlignVertical = props.vAlign

    if let prep = props.prepared {
      prepared = prep
      fallbackAttributed = nil
      if accessibilityLabel == nil || accessibilityLabel?.isEmpty == true {
        accessibilityLabel = prep.attributedString.string
      }
      updateLinkAccessibilityTraits(prep: prep)
    } else if !props.fragments.isEmpty {
      prepared = nil
      fallbackAttributed = buildFallbackAttributed(from: props)
      if accessibilityLabel == nil || accessibilityLabel?.isEmpty == true {
        accessibilityLabel = fallbackAttributed?.string
      }
    } else {
      prepared = nil
      fallbackAttributed = nil
    }
    setNeedsDisplay()
  }

  public func directDidUpdateLayout() {
    setNeedsDisplay()
  }

  /// Resolves nested `<Text onclick>` / link virtual fragment tags using `CTLineGetStringIndexForPosition`.
  public func hitTestFragmentTag(at point: CGPoint) -> Int32? {
    guard let prep = prepared, !prep.fragmentRanges.isEmpty else { return nil }
    guard let ctFrame = prep.frameRef() else { return nil }
    let frame = ctFrame as! CTFrame
    let lines = CTFrameGetLines(frame) as NSArray
    let lineCount = lines.count
    guard lineCount > 0 else { return nil }

    let kept = (prep.maxLines > 0 && lineCount > Int(prep.maxLines)) ? Int(prep.maxLines) : lineCount
    var origins = [CGPoint](repeating: .zero, count: kept)
    CTFrameGetLineOrigins(frame, CFRangeMake(0, kept), &origins)

    let pathBox = CTFrameGetPath(frame).boundingBox
    let yOff = verticalOffset(for: prep.measuredSize.height)
    let flippedY = pathBox.height - (point.y - yOff)

    for i in 0..<kept {
      let line = lines[i] as! CTLine
      var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
      CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
      let baseY = origins[i].y
      if flippedY >= baseY - descent - 2 && flippedY <= baseY + ascent + 2 {
        let idx = CTLineGetStringIndexForPosition(line, CGPoint(x: point.x - origins[i].x, y: 0))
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
    let attr: NSAttributedString
    let ctFrame: CTFrame
    let effectiveMaxLines: Int
    let effectiveEllipsize: Int32
    let isTruncated: Bool
    let contentH: CGFloat

    if let prep = prepared, let rawFrame = prep.frameRef() {
      attr = prep.attributedString
      ctFrame = rawFrame as! CTFrame
      effectiveMaxLines = Int(prep.maxLines)
      effectiveEllipsize = prep.ellipsize
      isTruncated = prep.truncated
      contentH = prep.measuredSize.height
    } else if let fallback = fallbackAttributed, fallback.length > 0 {
      attr = fallback
      let fs = CTFramesetterCreateWithAttributedString(fallback as CFAttributedString)
      let path = CGPath(rect: CGRect(x: 0, y: 0, width: max(1, bounds.width), height: 100_000), transform: nil)
      ctFrame = CTFramesetterCreateFrame(fs, CFRangeMake(0, 0), path, nil)
      effectiveMaxLines = Int(maxLines)
      effectiveEllipsize = ellipsize
      let rawLines = CTFrameGetLines(ctFrame) as NSArray
      isTruncated = (effectiveMaxLines > 0 && rawLines.count > effectiveMaxLines)
      contentH = bounds.height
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
    let yOffset = verticalOffset(for: contentH)

    ctx.saveGState()
    ctx.textMatrix = .identity
    // Flip UIKit top-down coordinates into CoreText bottom-up space aligned with `yOffset`.
    ctx.translateBy(x: 0, y: pathBox.height + yOffset)
    ctx.scaleBy(x: 1.0, y: -1.0)

    for i in 0..<drawCount {
      let line = lines[i] as! CTLine
      let origin = origins[i]

      if i == drawCount - 1 && isTruncated && effectiveEllipsize != 3 {
        let lineRange = CTLineGetStringRange(line)
        let startLoc = max(0, min(attr.length, lineRange.location))
        let tailSlice = attr.attributedSubstring(from: NSRange(location: startLoc, length: attr.length - startLoc))
        let fullLine = CTLineCreateWithAttributedString(tailSlice as CFAttributedString)
        let tokenAttrs = startLoc < attr.length ? attr.attributes(at: startLoc, effectiveRange: nil) : [:]
        let ellipsisAttr = NSAttributedString(string: "\u{2026}", attributes: tokenAttrs)
        let token = CTLineCreateWithAttributedString(ellipsisAttr as CFAttributedString)
        let mode: CTLineTruncationType
        switch effectiveEllipsize {
        case 1: mode = .start
        case 2: mode = .middle
        default: mode = .end
        }
        let truncWidth = Double(max(1, bounds.width))
        let finalLine = CTLineCreateTruncatedLine(fullLine, truncWidth, mode, token) ?? line
        ctx.textPosition = origin
        CTLineDraw(finalLine, ctx)
      } else {
        ctx.textPosition = origin
        CTLineDraw(line, ctx)
      }
    }

    ctx.restoreGState()
  }

  private func verticalOffset(for measuredHeight: CGFloat) -> CGFloat {
    let extra = max(0, bounds.height - measuredHeight)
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

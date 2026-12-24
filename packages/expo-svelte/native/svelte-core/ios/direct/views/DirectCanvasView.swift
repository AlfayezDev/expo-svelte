import CoreGraphics
import UIKit

/// First-class Direct Engine 2D Canvas/Path primitive (`DirectKind.canvas = 24`).
/// Decodes flat binary commands (`StylePropId.CanvasCommands = 93`) and renders natively via
/// CoreGraphics with UI-thread `DirectMotionHost` scrub & reveal support (`canvasScrubX = 20`, `canvasProgress = 21`).
/// Law 4: ZERO React, Fabric, or Folly imports.
public final class DirectCanvasView: UIView, DirectNodeView {
  public let directState: DirectNodeState

  private enum DrawCmd {
    case fillSolid(CGPath, CGColor)
    case fillGradient(CGPath, CGGradient, CGPoint, CGPoint)
    case stroke(CGPath, CGColor, CGFloat, Bool)
    case rect(CGPath, CGColor, Bool)
    case circle(CGRect, CGColor, Bool, CGFloat)
  }

  private struct ScrubSeries {
    let xs: [CGFloat]
    let ys: [CGFloat]
    let lineColor: CGColor
    let dotColor: CGColor
    let haloColor: CGColor
    let dotRadius: CGFloat
    let strokeWidth: CGFloat
  }

  private var commands: [DrawCmd] = []
  private var scrubSeries: [ScrubSeries] = []
  private var motionScrubX: CGFloat = -1
  private var motionProgress: CGFloat = 1

  public init(tag: Int32, kind: DirectKind = .canvas) {
    self.directState = DirectNodeState(tag: tag, kind: kind)
    super.init(frame: .zero)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }

  private static func colorFromArgb(_ argb: Int32) -> UIColor {
    let u = UInt32(bitPattern: argb)
    let a = CGFloat((u >> 24) & 0xFF) / 255.0
    let r = CGFloat((u >> 16) & 0xFF) / 255.0
    let g = CGFloat((u >> 8) & 0xFF) / 255.0
    let b = CGFloat(u & 0xFF) / 255.0
    return UIColor(red: r, green: g, blue: b, alpha: a)
  }

  public func applyCommands(ops: [Int32], floats: [Float]) {
    commands.removeAll(keepingCapacity: true)
    scrubSeries.removeAll(keepingCapacity: true)
    var currentPath = CGMutablePath()
    var oi = 0
    var fi = 0
    let oLen = ops.count
    let fLen = floats.count
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    parseLoop: while oi < oLen {
      let op = ops[oi]
      oi += 1
      switch op {
      case 1: // BEGIN_PATH
        currentPath = CGMutablePath()
      case 2: // MOVE_TO
        guard fi + 2 <= fLen else { break parseLoop }
        currentPath.move(to: CGPoint(x: CGFloat(floats[fi]), y: CGFloat(floats[fi + 1])))
        fi += 2
      case 3: // LINE_TO
        guard fi + 2 <= fLen else { break parseLoop }
        currentPath.addLine(to: CGPoint(x: CGFloat(floats[fi]), y: CGFloat(floats[fi + 1])))
        fi += 2
      case 4: // CUBIC_TO
        guard fi + 6 <= fLen else { break parseLoop }
        currentPath.addCurve(
          to: CGPoint(x: CGFloat(floats[fi + 4]), y: CGFloat(floats[fi + 5])),
          control1: CGPoint(x: CGFloat(floats[fi]), y: CGFloat(floats[fi + 1])),
          control2: CGPoint(x: CGFloat(floats[fi + 2]), y: CGFloat(floats[fi + 3]))
        )
        fi += 6
      case 5: // CLOSE_PATH
        currentPath.closeSubpath()
      case 6: // FILL_SOLID
        guard oi + 1 <= oLen else { break parseLoop }
        let argb = ops[oi]; oi += 1
        if let copy = currentPath.copy() {
          commands.append(.fillSolid(copy, Self.colorFromArgb(argb).cgColor))
        }
      case 7: // FILL_LINEAR_GRADIENT
        guard oi + 2 <= oLen, fi + 4 <= fLen else { break parseLoop }
        let c0 = Self.colorFromArgb(ops[oi]).cgColor
        let c1 = Self.colorFromArgb(ops[oi + 1]).cgColor
        oi += 2
        let p0 = CGPoint(x: CGFloat(floats[fi]), y: CGFloat(floats[fi + 1]))
        let p1 = CGPoint(x: CGFloat(floats[fi + 2]), y: CGFloat(floats[fi + 3]))
        fi += 4
        if let copy = currentPath.copy(),
           let grad = CGGradient(colorsSpace: colorSpace, colors: [c0, c1] as CFArray, locations: [0.0, 1.0]) {
          commands.append(.fillGradient(copy, grad, p0, p1))
        }
      case 8: // STROKE
        guard oi + 2 <= oLen, fi + 1 <= fLen else { break parseLoop }
        let argb = ops[oi]
        let capJoin = ops[oi + 1]
        oi += 2
        let sw = max(0.5, CGFloat(floats[fi]))
        fi += 1
        if let copy = currentPath.copy() {
          commands.append(.stroke(copy, Self.colorFromArgb(argb).cgColor, sw, (capJoin & 1) != 0))
        }
      case 9: // RECT
        guard oi + 2 <= oLen, fi + 5 <= fLen else { break parseLoop }
        let argb = ops[oi]
        let mode = ops[oi + 1]
        oi += 2
        let r = CGRect(
          x: CGFloat(floats[fi]),
          y: CGFloat(floats[fi + 1]),
          width: CGFloat(floats[fi + 2]),
          height: CGFloat(floats[fi + 3])
        )
        let rx = CGFloat(floats[fi + 4])
        fi += 5
        let path = rx > 0 ? UIBezierPath(roundedRect: r, cornerRadius: rx).cgPath : CGPath(rect: r, transform: nil)
        commands.append(.rect(path, Self.colorFromArgb(argb).cgColor, mode != 0))
      case 10: // CIRCLE
        guard oi + 2 <= oLen, fi + 4 <= fLen else { break parseLoop }
        let argb = ops[oi]
        let mode = ops[oi + 1]
        oi += 2
        let center = CGPoint(x: CGFloat(floats[fi]), y: CGFloat(floats[fi + 1]))
        let radius = CGFloat(floats[fi + 2])
        let sw = max(0.5, CGFloat(floats[fi + 3]))
        fi += 4
        let ellipse = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        commands.append(.circle(ellipse, Self.colorFromArgb(argb).cgColor, mode != 0, sw))
      case 11: // SCRUB_SERIES
        guard oi + 3 <= oLen, fi + 2 <= fLen else { break parseLoop }
        let count = Int(ops[oi])
        let lineCol = Self.colorFromArgb(ops[oi + 1]).cgColor
        let dotUiCol = Self.colorFromArgb(ops[oi + 2])
        oi += 3
        let dotR = max(2.0, CGFloat(floats[fi]))
        let lineW = max(1.0, CGFloat(floats[fi + 1]))
        fi += 2
        guard count > 0, count <= (fLen - fi) / 2 else { break parseLoop }
        var xs: [CGFloat] = []
        var ys: [CGFloat] = []
        xs.reserveCapacity(count)
        ys.reserveCapacity(count)
        for _ in 0..<count {
          xs.append(CGFloat(floats[fi]))
          ys.append(CGFloat(floats[fi + 1]))
          fi += 2
        }
        scrubSeries.append(ScrubSeries(
          xs: xs,
          ys: ys,
          lineColor: lineCol,
          dotColor: dotUiCol.cgColor,
          haloColor: dotUiCol.withAlphaComponent(0.2).cgColor,
          dotRadius: dotR,
          strokeWidth: lineW
        ))
      default:
        break parseLoop
      }
    }
    setNeedsDisplay()
  }

  public func setMotionScrubX(_ normX: Float) {
    let clamped: CGFloat = (!normX.isFinite || normX < 0) ? -1 : CGFloat(min(1, max(0, normX)))
    if clamped != motionScrubX {
      motionScrubX = clamped
      setNeedsDisplay()
    }
  }

  public func setMotionProgress(_ progress: Float) {
    let clamped: CGFloat = !progress.isFinite ? 1 : CGFloat(min(1, max(0, progress)))
    if clamped != motionProgress {
      motionProgress = clamped
      setNeedsDisplay()
    }
  }

  public func resetMotionOverrides() {
    if motionScrubX != -1 || motionProgress != 1 {
      motionScrubX = -1
      motionProgress = 1
      setNeedsDisplay()
    }
  }

  public override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    if commands.isEmpty && scrubSeries.isEmpty { return }

    let clipProgress = motionProgress < 0.999
    if clipProgress {
      ctx.saveGState()
      ctx.clip(to: CGRect(x: 0, y: 0, width: bounds.width * motionProgress, height: bounds.height))
    }

    for cmd in commands {
      switch cmd {
      case let .fillSolid(path, color):
        ctx.addPath(path)
        ctx.setFillColor(color)
        ctx.fillPath()
      case let .fillGradient(path, grad, p0, p1):
        ctx.saveGState()
        ctx.addPath(path)
        ctx.clip()
        ctx.drawLinearGradient(grad, start: p0, end: p1, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        ctx.restoreGState()
      case let .stroke(path, color, sw, round):
        ctx.addPath(path)
        ctx.setStrokeColor(color)
        ctx.setLineWidth(sw)
        ctx.setLineCap(round ? .round : .butt)
        ctx.setLineJoin(round ? .round : .miter)
        ctx.strokePath()
      case let .rect(path, color, stroke):
        ctx.addPath(path)
        if stroke {
          ctx.setStrokeColor(color)
          ctx.setLineWidth(1)
          ctx.strokePath()
        } else {
          ctx.setFillColor(color)
          ctx.fillPath()
        }
      case let .circle(ellipse, color, stroke, sw):
        if stroke {
          ctx.setStrokeColor(color)
          ctx.setLineWidth(sw)
          ctx.strokeEllipse(in: ellipse)
        } else {
          ctx.setFillColor(color)
          ctx.fillEllipse(in: ellipse)
        }
      }
    }

    if clipProgress {
      ctx.restoreGState()
    }

    if motionScrubX >= 0 && !scrubSeries.isEmpty {
      var drewLine = false
      for s in scrubSeries {
        guard let firstX = s.xs.first, let lastX = s.xs.last else { continue }
        let targetX = firstX + (lastX - firstX) * motionScrubX
        let targetY = sampleY(xs: s.xs, ys: s.ys, targetX: targetX)
        if !drewLine {
          ctx.setStrokeColor(s.lineColor)
          ctx.setLineWidth(s.strokeWidth)
          ctx.move(to: CGPoint(x: targetX, y: 0))
          ctx.addLine(to: CGPoint(x: targetX, y: bounds.height))
          ctx.strokePath()
          drewLine = true
        }
        let haloR = s.dotRadius * 2.1
        ctx.setFillColor(s.haloColor)
        ctx.fillEllipse(in: CGRect(x: targetX - haloR, y: targetY - haloR, width: haloR * 2, height: haloR * 2))
        ctx.setFillColor(s.dotColor)
        ctx.fillEllipse(in: CGRect(x: targetX - s.dotRadius, y: targetY - s.dotRadius, width: s.dotRadius * 2, height: s.dotRadius * 2))
      }
    }
  }

  private func sampleY(xs: [CGFloat], ys: [CGFloat], targetX: CGFloat) -> CGFloat {
    let n = xs.count
    if n == 1 || targetX <= xs[0] { return ys[0] }
    if targetX >= xs[n - 1] { return ys[n - 1] }
    var lo = 0
    var hi = n - 1
    while hi - lo > 1 {
      let mid = (lo + hi) >> 1
      if xs[mid] <= targetX { lo = mid } else { hi = mid }
    }
    let span = xs[hi] - xs[lo]
    if span <= 1e-4 { return ys[lo] }
    let frac = min(1, max(0, (targetX - xs[lo]) / span))
    return ys[lo] + (ys[hi] - ys[lo]) * frac
  }
}

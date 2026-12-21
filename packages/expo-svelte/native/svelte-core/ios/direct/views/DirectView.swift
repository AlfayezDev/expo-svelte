import QuartzCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Non-cancelling UIKit gesture recognizer that observes all raw multi-touch streams on a Direct surface
/// (including touches inside `UIScrollView`, `DirectListView`, `DirectStackView`, and presented modals)
/// without blocking native `UIControl`, `UITextField`, `UIScrollView`, or interactive-pop gestures.
private final class DirectTouchObserverRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
  weak var rootView: DirectRootView?

  init(rootView: DirectRootView) {
    self.rootView = rootView
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    requiresExclusiveTouchType = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard let root = rootView, let hostView = view else { return }
    root.handleObservedTouchesBegan(touches, in: hostView)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesMoved(touches, with: event)
    guard let root = rootView, let hostView = view else { return }
    root.handleObservedTouchesMoved(touches, in: hostView)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    guard let root = rootView, let hostView = view else { return }
    root.handleObservedTouchesEnded(touches, in: hostView)
    if state == .possible { state = .failed }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    guard let root = rootView, let hostView = view else { return }
    root.handleObservedTouchesCancelled(touches, in: hostView)
    state = .failed
  }

  override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool {
    false
  }

  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
    false
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}

/// Root container view for a Direct Svelte Engine surface on iOS (pure `UIView`).
///
/// Responsibilities:
/// - Tracks size/scale/Dynamic Type/RTL transitions (including `0x0 -> >0` cold activation, Adversarial #15)
///   and emits atomic `SurfaceConfig` into `DirectEventRing`.
/// - Dispatches raw multi-touch streams directly into `DirectEventRing` (`SvelteDirectBridge.dispatchTouch`)
///   so `Pressability` & `createResponder` receive zero-JSON touch payloads directly from UIKit.
public final class DirectRootView: UIView {
  public var surfaceId: Int32 = 1
  public weak var gestureHost: DirectGestureHost?

  private var lastReportedWidth: CGFloat = -1
  private var lastReportedHeight: CGFloat = -1
  private var lastReportedScale: CGFloat = -1
  private var lastReportedFontScale: CGFloat = -1
  private var lastReportedRtl: Bool = false

  // Multi-touch identifier table mapping active `UITouch` pointers to stable integer IDs.
  private var activeTouches: [ObjectIdentifier: (id: Int32, targetTag: Int32, touch: UITouch, cancelledByScroll: Bool)] = [:]
  private var nextTouchId: Int32 = 1

  public override init(frame: CGRect) {
    super.init(frame: frame)
    isMultipleTouchEnabled = true
    backgroundColor = .clear
    addGestureRecognizer(DirectTouchObserverRecognizer(rootView: self))
  }

  required init?(coder: NSCoder) {
    fatalError("DirectRootView does not support NSCoder")
  }

  /// Attaches a non-cancelling Direct touch observer to a presented modal / sheet view controller's root view.
  public static func installTouchObserver(on hostView: UIView, rootView: DirectRootView) {
    if hostView.gestureRecognizers?.contains(where: { $0 is DirectTouchObserverRecognizer }) == true {
      return
    }
    hostView.isMultipleTouchEnabled = true
    hostView.addGestureRecognizer(DirectTouchObserverRecognizer(rootView: rootView))
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    emitSurfaceConfigIfNeeded()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      emitSurfaceConfigIfNeeded()
    }
  }

  public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    emitSurfaceConfigIfNeeded()
  }

  public func emitSurfaceConfigIfNeeded(force: Bool = false) {
    guard surfaceId > 0 else { return }
    let w = bounds.width
    let h = bounds.height
    guard w > 0 && h > 0 else { return }
    let scale = window?.screen.scale ?? traitCollection.displayScale
    let safeScale: CGFloat = scale > 0 ? scale : 2.0
    let bodyPt = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize
    let fontScale = max(0.5, min(4.0, bodyPt / 17.0))
    let rtl = (effectiveUserInterfaceLayoutDirection == .rightToLeft)

    if !force &&
      abs(w - lastReportedWidth) < 0.01 &&
      abs(h - lastReportedHeight) < 0.01 &&
      abs(safeScale - lastReportedScale) < 0.01 &&
      abs(fontScale - lastReportedFontScale) < 0.005 &&
      rtl == lastReportedRtl {
      return
    }
    lastReportedWidth = w
    lastReportedHeight = h
    lastReportedScale = safeScale
    lastReportedFontScale = fontScale
    lastReportedRtl = rtl

    SvelteDirectBridge.dispatchSurfaceConfig(
      forSurfaceId: surfaceId,
      widthPt: Float(w),
      heightPt: Float(h),
      scale: Float(safeScale),
      fontScale: Float(fontScale),
      rtl: rtl
    )
  }

  // MARK: - Multi-Touch Dispatch to DirectEventRing (Observed Across Root, ScrollViews & Modals)

  fileprivate func handleObservedTouchesBegan(_ touches: Set<UITouch>, in hostView: UIView) {
    for t in touches {
      let key = ObjectIdentifier(t)
      let id = nextTouchId
      nextTouchId = nextTouchId >= 100_000 ? 1 : nextTouchId + 1
      let hitTarget = resolveDirectTag(for: t, in: hostView)
      activeTouches[key] = (id: id, targetTag: hitTarget, touch: t, cancelledByScroll: false)
      emitTouchEvent(kind: 0, changed: t, in: hostView)
    }
    gestureHost?.handleTouchesBegan(touches, in: hostView)
  }

  fileprivate func handleObservedTouchesMoved(_ touches: Set<UITouch>, in hostView: UIView) {
    for t in touches {
      let key = ObjectIdentifier(t)
      guard var entry = activeTouches[key] else { continue }
      if !entry.cancelledByScroll && isInsideDraggingScrollView(t.view) {
        entry.cancelledByScroll = true
        activeTouches[key] = entry
        emitTouchEvent(kind: 3, changed: t, in: hostView)
      }
    }
    if let first = touches.first, activeTouches[ObjectIdentifier(first)]?.cancelledByScroll == false {
      emitTouchEvent(kind: 1, changed: first, in: hostView)
    }
    gestureHost?.handleTouchesMoved(touches, in: hostView)
  }

  fileprivate func handleObservedTouchesEnded(_ touches: Set<UITouch>, in hostView: UIView) {
    for t in touches {
      let key = ObjectIdentifier(t)
      if let entry = activeTouches[key], !entry.cancelledByScroll {
        emitTouchEvent(kind: 2, changed: t, in: hostView)
      }
      activeTouches.removeValue(forKey: key)
    }
    gestureHost?.handleTouchesEnded(touches, in: hostView)
  }

  fileprivate func handleObservedTouchesCancelled(_ touches: Set<UITouch>, in hostView: UIView) {
    for t in touches {
      let key = ObjectIdentifier(t)
      if let entry = activeTouches[key], !entry.cancelledByScroll {
        emitTouchEvent(kind: 3, changed: t, in: hostView)
      }
      activeTouches.removeValue(forKey: key)
    }
    gestureHost?.handleTouchesCancelled(touches, in: hostView)
  }

  private func isInsideDraggingScrollView(_ view: UIView?) -> Bool {
    var cur = view
    while let v = cur {
      if let sv = v as? UIScrollView, sv.isDragging { return true }
      cur = v.superview
    }
    return false
  }

  private func resolveDirectTag(for touch: UITouch, in hostView: UIView) -> Int32 {
    let pt = touch.location(in: hostView)
    var cur: UIView? = hostView.hitTest(pt, with: nil) ?? touch.view
    while let view = cur {
      if let textView = view as? DirectTextView {
        let local = touch.location(in: textView)
        if let fragTag = textView.hitTestFragmentTag(at: local), fragTag != 0 {
          return fragTag
        }
      }
      if let node = view as? DirectNodeView, node.directState.tag != 0 {
        return node.directState.tag
      }
      cur = view.superview
    }
    return surfaceId
  }

  private func emitTouchEvent(kind: Int32, changed: UITouch, in hostView: UIView) {
    let changedKey = ObjectIdentifier(changed)
    guard let changedEntry = activeTouches[changedKey] else { return }
    let entries = Array(activeTouches.values)
    let count = min(entries.count, 16)
    guard count > 0 else { return }

    var targets = [Int32](repeating: 0, count: count)
    var ids = [Int32](repeating: 0, count: count)
    var pageX = [Float](repeating: 0, count: count)
    var pageY = [Float](repeating: 0, count: count)
    var localX = [Float](repeating: 0, count: count)
    var localY = [Float](repeating: 0, count: count)
    var changedIdx: Int8 = 0

    for i in 0..<count {
      let e = entries[i]
      if e.id == changedEntry.id { changedIdx = Int8(i) }
      targets[i] = e.targetTag
      ids[i] = e.id
      let p = e.touch.location(in: hostView)
      pageX[i] = Float(p.x)
      pageY[i] = Float(p.y)
      let l = e.touch.location(in: e.touch.view ?? hostView)
      localX[i] = Float(l.x)
      localY[i] = Float(l.y)
    }

    let tsMs = changed.timestamp * 1000.0
    SvelteDirectBridge.dispatchTouch(
      forTag: changedEntry.targetTag,
      kind: kind,
      timestampMs: tsMs,
      changedIndex: changedIdx,
      touchCount: UInt8(count),
      targets: targets,
      identifiers: ids,
      pageX: pageX,
      pageY: pageY,
      localX: localX,
      localY: localY
    )
  }
}

/// Core Direct Engine container `UIView` (`Kind::kView`).
///
/// Features:
/// - **Dual Shadow + Clip (Mutant #18):** allocates an inner `clipContainerView` ONLY when BOTH
///   `boxShadow`/elevation and `overflow: hidden` are active simultaneously, preventing `masksToBounds`
///   from ever clipping `shadowPath`.
/// - **Exact `pointerEvents` + `hitSlop` + `zPosition`-sorted hit-testing.**
/// - **Native `CAGradientLayer` (Record 144) and mixed per-corner rounded/dashed borders (Record 141).**
public final class DirectView: UIView, DirectNodeView {
  public let directState: DirectNodeState

  private var clipContainer: UIView?
  private var gradientLayer: CAGradientLayer?
  private var borderShapeLayer: CAShapeLayer?
  private var clipMaskLayer: CAShapeLayer?

  private var lastRadii: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  private var lastUniformRadius = true
  private var lastBorderWidths: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  private var lastBorderColorArgb: Int32 = 0
  private var lastBorderStyle: Int32 = 0
  private var lastSideColorMask: Int32 = 0
  private var lastSideColors: (Int32, Int32, Int32, Int32) = (0, 0, 0, 0)
  private var lastBgArgb: Int32 = 0
  private var lastShadows: [Int32]? = nil
  private var lastElevation: CGFloat = 0
  private var lastGradient: [Int32]? = nil
  private var lastWantsClip = false
  private var lastHasShadow = false

  public init(tag: Int32, kind: DirectKind = .view) {
    self.directState = DirectNodeState(tag: tag, kind: kind)
    super.init(frame: .zero)
    isOpaque = false
  }

  required init?(coder: NSCoder) {
    fatalError("DirectView does not support NSCoder")
  }

  public var directChildContainer: UIView {
    clipContainer ?? self
  }

  public func applyBoxDecorations(
    bgArgb: Int32,
    radii: (CGFloat, CGFloat, CGFloat, CGFloat),
    uniformRadius: Bool,
    borderWidths: (CGFloat, CGFloat, CGFloat, CGFloat),
    borderColorArgb: Int32,
    borderStyle: Int32,
    sideColorMask: Int32,
    sideColors: (Int32, Int32, Int32, Int32),
    shadows: [Int32]?,
    elevation: CGFloat,
    linearGradient: [Int32]?,
    wantsClip: Bool,
    hasShadow: Bool
  ) {
    lastBgArgb = bgArgb
    lastRadii = radii
    lastUniformRadius = uniformRadius
    lastBorderWidths = borderWidths
    lastBorderColorArgb = borderColorArgb
    lastBorderStyle = borderStyle
    lastSideColorMask = sideColorMask
    lastSideColors = sideColors
    lastShadows = shadows
    lastElevation = elevation
    lastGradient = linearGradient
    lastWantsClip = wantsClip
    lastHasShadow = hasShadow

    // Dual shadow + clip (Mutant #18): keep outer layer unclipped for shadowPath, move children to inner clipContainer!
    let needsDual = hasShadow && wantsClip
    if needsDual && clipContainer == nil {
      let inner = UIView(frame: bounds)
      inner.clipsToBounds = true
      inner.backgroundColor = .clear
      let existing = subviews
      addSubview(inner)
      for child in existing {
        inner.addSubview(child)
      }
      clipContainer = inner
    } else if !needsDual, let inner = clipContainer {
      let existing = inner.subviews
      for child in existing {
        addSubview(child)
      }
      inner.removeFromSuperview()
      clipContainer = nil
    }

    syncDecorationsToBounds()
  }

  public func directDidUpdateLayout() {
    syncDecorationsToBounds()
  }

  private func syncDecorationsToBounds() {
    let b = bounds
    let bgAlpha = (UInt32(bitPattern: lastBgArgb) >> 24) & 0xFF
    let bgColor: UIColor = bgAlpha > 0 ? uiColorFromArgb(lastBgArgb) : .clear
    let maxR = max(max(lastRadii.0, lastRadii.1), max(lastRadii.2, lastRadii.3))
    let needsDual = (clipContainer != nil)

    // Sync inner clip container geometry when dual shadow+clip is active.
    if let inner = clipContainer {
      inner.bounds = CGRect(origin: .zero, size: b.size)
      inner.center = CGPoint(x: b.width * 0.5, y: b.height * 0.5)
      inner.backgroundColor = bgColor
      inner.clipsToBounds = true
      backgroundColor = .clear
      clipsToBounds = false
      layer.masksToBounds = false
      if lastUniformRadius {
        inner.layer.cornerRadius = maxR
        inner.layer.cornerCurve = .continuous
        inner.layer.mask = nil
        clipMaskLayer = nil
      } else {
        inner.layer.cornerRadius = 0
        let mask = clipMaskLayer ?? CAShapeLayer()
        mask.path = DirectStyleApplier.roundedPath(in: inner.bounds, radii: lastRadii).cgPath
        inner.layer.mask = mask
        clipMaskLayer = mask
      }
    } else {
      backgroundColor = bgColor
      if lastUniformRadius {
        layer.cornerRadius = maxR
        layer.cornerCurve = .continuous
        layer.mask = nil
        clipMaskLayer = nil
        clipsToBounds = lastWantsClip
      } else {
        layer.cornerRadius = 0
        if lastWantsClip {
          let mask = clipMaskLayer ?? CAShapeLayer()
          mask.path = DirectStyleApplier.roundedPath(in: b, radii: lastRadii).cgPath
          layer.mask = mask
          clipMaskLayer = mask
        } else {
          layer.mask = nil
          clipMaskLayer = nil
        }
        clipsToBounds = false
      }
    }

    // Shadow always lives on outer `self.layer` (never clipped when `needsDual` is true!).
    if lastHasShadow {
      DirectStyleApplier.applyShadowToLayer(
        layer, shadows: lastShadows, elevation: lastElevation, bounds: b, radii: lastRadii)
    } else {
      DirectStyleApplier.clearShadow(on: layer)
    }

    // Linear gradient (Record 144)
    let surfaceLayer: CALayer = clipContainer?.layer ?? layer
    if let grad = lastGradient, grad.count >= 8 {
      let gl = gradientLayer ?? CAGradientLayer()
      if gl.superlayer !== surfaceLayer {
        gl.removeFromSuperlayer()
        surfaceLayer.insertSublayer(gl, at: 0)
      }
      gl.frame = CGRect(origin: .zero, size: b.size)
      gl.cornerRadius = lastUniformRadius ? maxR : 0
      gl.cornerCurve = .continuous
      let x0 = CGFloat(Float(bitPattern: UInt32(bitPattern: grad[0])))
      let y0 = CGFloat(Float(bitPattern: UInt32(bitPattern: grad[1])))
      let x1 = CGFloat(Float(bitPattern: UInt32(bitPattern: grad[2])))
      let y1 = CGFloat(Float(bitPattern: UInt32(bitPattern: grad[3])))
      gl.startPoint = CGPoint(x: x0, y: y0)
      gl.endPoint = CGPoint(x: x1, y: y1)
      let stopCount = (grad.count - 4) / 2
      var colors: [CGColor] = []
      var locs: [NSNumber] = []
      colors.reserveCapacity(stopCount)
      locs.reserveCapacity(stopCount)
      for s in 0..<stopCount {
        colors.append(uiColorFromArgb(grad[4 + s * 2]).cgColor)
        let pos = Float(bitPattern: UInt32(bitPattern: grad[4 + s * 2 + 1]))
        locs.append(NSNumber(value: pos))
      }
      gl.colors = colors
      gl.locations = locs
      gradientLayer = gl
    } else if let gl = gradientLayer {
      gl.removeFromSuperlayer()
      gradientLayer = nil
    }

    // Borders: fast path uses `CALayer.borderWidth` for uniform solid borders; complex/mixed uses `CAShapeLayer`.
    let bwL = lastBorderWidths.0, bwT = lastBorderWidths.1, bwR = lastBorderWidths.2, bwB = lastBorderWidths.3
    let maxBw = max(max(bwL, bwT), max(bwR, bwB))
    let uniformBw = (bwL == bwT && bwT == bwR && bwR == bwB)
    let simpleBorder = uniformBw && lastUniformRadius && lastBorderStyle == 0 && lastSideColorMask == 0

    if maxBw <= 0 {
      surfaceLayer.borderWidth = 0
      surfaceLayer.borderColor = nil
      borderShapeLayer?.removeFromSuperlayer()
      borderShapeLayer = nil
    } else if simpleBorder {
      borderShapeLayer?.removeFromSuperlayer()
      borderShapeLayer = nil
      surfaceLayer.borderWidth = maxBw
      surfaceLayer.borderColor = uiColorFromArgb(lastBorderColorArgb).cgColor
    } else {
      surfaceLayer.borderWidth = 0
      surfaceLayer.borderColor = nil
      let sl = borderShapeLayer ?? CAShapeLayer()
      if sl.superlayer !== surfaceLayer {
        sl.removeFromSuperlayer()
        surfaceLayer.addSublayer(sl)
      }
      sl.frame = CGRect(origin: .zero, size: b.size)
      sl.fillColor = nil
      sl.strokeColor = uiColorFromArgb(lastBorderColorArgb).cgColor
      sl.lineWidth = maxBw
      let insetRect = CGRect(origin: .zero, size: b.size).insetBy(dx: maxBw * 0.5, dy: maxBw * 0.5)
      sl.path = DirectStyleApplier.roundedPath(in: insetRect, radii: lastRadii).cgPath
      if lastBorderStyle == 1 {
        sl.lineDashPattern = [NSNumber(value: Double(maxBw * 3)), NSNumber(value: Double(maxBw * 2))]
      } else if lastBorderStyle == 2 {
        sl.lineDashPattern = [NSNumber(value: Double(maxBw)), NSNumber(value: Double(maxBw))]
      } else {
        sl.lineDashPattern = nil
      }
      borderShapeLayer = sl
    }
    _ = needsDual
  }

  // MARK: - Pointer Events, HitSlop & zPosition Hit Testing

  public override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    if let slop = directState.hitSlop {
      let expanded = bounds.inset(by: UIEdgeInsets(
        top: -slop.top, left: -slop.left, bottom: -slop.bottom, right: -slop.right))
      return expanded.contains(point)
    }
    return super.point(inside: point, with: event)
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard !isHidden, alpha >= 0.01 else { return nil }
    let pe = directState.pointerEvents
    if pe == .none { return nil }

    let insideSelf = self.point(inside: point, with: event)
    if pe == .boxOnly {
      return insideSelf ? self : nil
    }

    // If clipped and point is outside bounds, skip children.
    if (clipsToBounds || clipContainer != nil) && !insideSelf {
      return nil
    }

    let container = directChildContainer
    let kids = container.subviews
    if !kids.isEmpty {
      // Check if any sibling has non-zero zPosition; if so, hit-test in descending zPosition order.
      var needsZSort = false
      for child in kids where child.layer.zPosition != 0 {
        needsZSort = true
        break
      }
      if needsZSort {
        let sorted = kids.enumerated().sorted { lhs, rhs in
          let lz = lhs.element.layer.zPosition
          let rz = rhs.element.layer.zPosition
          return lz == rz ? lhs.offset > rhs.offset : lz > rz
        }
        for entry in sorted {
          let child = entry.element
          let converted = child.convert(point, from: self)
          if let hit = child.hitTest(converted, with: event) {
            return hit
          }
        }
      } else {
        for child in kids.reversed() {
          let converted = child.convert(point, from: self)
          if let hit = child.hitTest(converted, with: event) {
            return hit
          }
        }
      }
    }

    if pe == .boxNone { return nil }
    return insideSelf ? self : nil
  }
}

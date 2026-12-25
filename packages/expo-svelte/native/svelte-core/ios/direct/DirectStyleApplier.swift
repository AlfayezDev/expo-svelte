import QuartzCore
import UIKit

/// Applies Direct Engine layout (`bounds.size + center`, NEVER `.frame`), transforms (with pivot
/// `transformOrigin`, NEVER `layer.anchorPoint`), shadows, dual shadow+clip containers, borders,
/// gradients, and VoiceOver accessibility onto UIKit views.
///
/// Hard UIKit invariants (enforced by layout & layer application on real iOS Simulator/device;
/// C++ point-mode wire/layout invariants verified by `direct_core_vopr.cpp` under ASan+UBSan+LSan):
/// - `applyLayout` NEVER touches `view.frame` (undefined UIKit behavior under non-identity transform).
/// - All `CALayer` mutations execute inside `CATransaction.setDisableActions(true)`.
/// - When both `boxShadow` and `overflow: hidden` are active, `DirectView` uses an outer shadow layer
///   (`masksToBounds = false`) + an inner clipped child container (`clipsToBounds = true`).
public enum DirectStyleApplier {

  /// Clamps a CSS `borderRadius` (including `radius.pill = 999` / Tailwind `rounded-full = 9999`) to
  /// `min(width, height) * 0.5`. On iOS CoreAnimation, `cornerCurve = .continuous` with a radius larger
  /// than half the shorter dimension collapses the squircle path to empty (erasing pill backgrounds and
  /// clipping children under `clipsToBounds = true`).
  @inline(__always)
  public static func clampedCornerRadius(_ raw: CGFloat, in size: CGSize) -> CGFloat {
    let r = max(0, raw)
    guard r > 0 else { return 0 }
    let w = max(0, size.width)
    let h = max(0, size.height)
    guard w > 0, h > 0 else { return r }
    return min(r, min(w, h) * 0.5)
  }

  /// Resolves per-side border colors `(left, top, right, bottom)` matching `CoreStyleWire.h` & Android `StyleRules.sideColors`.
  @inline(__always)
  public static func resolveSideColors(
    hasSides: Bool,
    uniformArgb: Int32,
    mask: Int32,
    sideColors: (Int32, Int32, Int32, Int32)
  ) -> (Int32, Int32, Int32, Int32) {
    if !hasSides {
      return (uniformArgb, uniformArgb, uniformArgb, uniformArgb)
    }
    let black = Int32(bitPattern: 0xFF00_0000)
    let cL = (mask & 1) != 0 ? sideColors.0 : black
    let cT = (mask & 2) != 0 ? sideColors.1 : black
    let cR = (mask & 4) != 0 ? sideColors.2 : black
    let cB = (mask & 8) != 0 ? sideColors.3 : black
    return (cL, cT, cR, cB)
  }

  /// Resets shared UIView/CALayer/VoiceOver state to defaults before returning a view to the pool.
  public static func resetBaseViewForPoolReuse(_ view: UIView) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    view.transform = .identity
    view.alpha = 1.0
    view.isHidden = false
    view.bounds = .zero
    view.center = .zero
    view.backgroundColor = .clear
    view.clipsToBounds = false
    view.isUserInteractionEnabled = true
    view.layer.cornerRadius = 0
    view.layer.mask = nil
    view.layer.borderWidth = 0
    view.layer.borderColor = nil
    view.layer.zPosition = 0
    view.layer.allowsGroupOpacity = false
    view.layer.removeAllAnimations()
    clearShadow(on: view.layer)
    clearAccessibility(on: view, resetVisibility: true)
  }

  public static func clearAccessibility(on view: UIView, resetVisibility: Bool = false) {
    view.isAccessibilityElement = false
    view.accessibilityLabel = nil
    view.accessibilityHint = nil
    view.accessibilityValue = nil
    view.accessibilityIdentifier = nil
    view.accessibilityTraits = .none
    view.accessibilityCustomActions = nil
    if resetVisibility {
      view.accessibilityElementsHidden = false
      view.accessibilityViewIsModal = false
    }
  }

  /// Applies committed Yoga layout in points using `bounds.size` and `center`.
  public static func applyLayout(
    to view: DirectNodeView,
    x: CGFloat,
    y: CGFloat,
    width: CGFloat,
    height: CGFloat,
    padL: CGFloat,
    padT: CGFloat,
    padR: CGFloat,
    padB: CGFloat,
    displayNone: Bool
  ) {
    let st = view.directState
    st.x = x
    st.y = y
    st.width = width
    st.height = height
    st.padL = padL
    st.padT = padT
    st.padR = padR
    st.padB = padB
    st.displayNone = displayNone

    applyEffectiveLayout(to: view)
  }

  /// Applies effective layout combining committed Yoga geometry with active MotionGraph `width`/`height`/`left`/`top` overrides.
  public static func applyEffectiveLayout(to view: DirectNodeView) {
    let st = view.directState
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    let isHiddenPlaceholder = (st.kind == .modal || st.kind == .header || st.kind == .headerSlot || st.kind == .tab || st.kind == .toolbar)
    let wantHidden = isHiddenPlaceholder || st.displayNone
    if view.isHidden != wantHidden {
      view.isHidden = wantHidden
    }

    // Update `bounds.size` + `center`, never `view.frame` (transforms break `.frame`).
    // Preserve `bounds.origin` so `UIScrollView` / `DirectListView` contentOffset is never clobbered.
    let origin = view.bounds.origin
    let effW = max(0, st.effectiveWidth)
    let effH = max(0, st.effectiveHeight)
    let newSize = CGSize(width: effW, height: effH)
    let sizeChanged = view.bounds.size != newSize
    if sizeChanged {
      view.bounds = CGRect(origin: origin, size: newSize)
    }
    let newCenter = CGPoint(x: st.effectiveX + effW * 0.5, y: st.effectiveY + effH * 0.5)
    if view.center != newCenter {
      view.center = newCenter
    }

    // Re-clamp non-DirectView cornerRadius when bounds resize (e.g. 0x0 -> pill bounds).
    if sizeChanged && !(view is DirectView) {
      let radii: (CGFloat, CGFloat, CGFloat, CGFloat) = st.hasMotion(DirectMotionBit.radius)
        ? (st.motionRadius, st.motionRadius, st.motionRadius, st.motionRadius)
        : st.radii
      let rawMaxR = max(max(radii.0, radii.1), max(radii.2, radii.3))
      if rawMaxR > 0 {
        view.layer.cornerRadius = clampedCornerRadius(rawMaxR, in: newSize)
      }
    }

    // Recompute pivot transform if a non-default `transformOrigin` depends on box size.
    if st.hasNonIdentityTransform &&
      (st.originXUnit != 0 || st.originYUnit != 0 || st.hasMotion(DirectMotionBit.originX) || st.hasMotion(DirectMotionBit.originY)) {
      applyEffectiveTransform(to: view)
    }
    view.directDidUpdateLayout()
  }

  /// Applies Layer-0 common props decoded from `DirectPropSet` onto `view`.
  public static func applyCommon(to view: DirectNodeView, props p: DirectPropSet) {
    let st = view.directState
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    st.bgArgb = p.bg
    st.opacity = p.opacity
    st.radii = (CGFloat(p.radii.0), CGFloat(p.radii.1), CGFloat(p.radii.2), CGFloat(p.radii.3))
    st.borderWidths = (CGFloat(p.border.0), CGFloat(p.border.1), CGFloat(p.border.2), CGFloat(p.border.3))
    st.borderColorArgb = p.borderColor
    st.overflow = p.overflow
    st.pointerEvents = DirectPointerEvents(rawValue: p.pointer) ?? .auto
    st.zIndex = CGFloat(p.zIndex)
    st.elevation = CGFloat(p.elevation)
    st.viewFlags = p.viewFlags

    if let slop = p.hitSlop {
      st.hitSlop = UIEdgeInsets(
        top: CGFloat(slop.1), left: CGFloat(slop.0), bottom: CGFloat(slop.3), right: CGFloat(slop.2))
    } else {
      st.hitSlop = nil
    }

    st.tx = CGFloat(p.transform.0)
    st.ty = CGFloat(p.transform.1)
    st.sx = CGFloat(p.transform.2)
    st.sy = CGFloat(p.transform.3)
    st.rotDeg = CGFloat(p.transform.4)

    if p.style.touched {
      st.shadows = p.style.shadows
      st.linearGradient = p.style.linearGradient
      st.filters = p.style.filters
      st.hasSides = p.style.hasSides
      st.borderStyle = p.style.borderStyle
      st.sideColorMask = p.style.sideMask
      st.sideColors = p.style.sideColors
      st.originXUnit = p.style.originXUnit
      st.originX = CGFloat(p.style.originX)
      st.originYUnit = p.style.originYUnit
      st.originY = CGFloat(p.style.originY)
    } else {
      st.shadows = nil
      st.linearGradient = nil
      st.filters = nil
      st.hasSides = false
      st.borderStyle = 0
      st.sideColorMask = 0
      st.sideColors = (0, 0, 0, 0)
      st.originXUnit = 0; st.originX = 0; st.originYUnit = 0; st.originY = 0
    }

    // Opacity (respect active SwipeRow or MotionGraph override)
    if st.swipeOverridesAlpha {
      if view.alpha != st.swipeOverrideAlpha {
        view.alpha = st.swipeOverrideAlpha
      }
    } else {
      let effOpacity = st.hasMotion(DirectMotionBit.opacity) ? st.motionOpacity : st.opacity
      let clampedAlpha = CGFloat(max(0, min(1, effOpacity)))
      if view.alpha != clampedAlpha {
        view.alpha = clampedAlpha
      }
    }

    // zPosition stacking
    let effZ = st.hasMotion(DirectMotionBit.zIndex) ? st.motionZIndex : st.zIndex
    if view.layer.zPosition != effZ {
      view.layer.zPosition = effZ
    }

    // Offscreen alpha rasterization
    let offscreen = (p.viewFlags & DirectViewFlags.offscreenAlpha) != 0
    if view.layer.allowsGroupOpacity != offscreen {
      view.layer.allowsGroupOpacity = offscreen
    }

    // Transform with pivot transformOrigin
    applyEffectiveTransform(to: view)

    // Box visuals (background, corners, borders, shadow, dual shadow+clip, gradient)
    applyBoxVisuals(to: view)

    DirectA11yApplier.apply(to: view, props: p)
  }

  /// Computes pivot-aware `CGAffineTransform` combining Layer-0 base + MotionGraph overrides.
  public static func applyEffectiveTransform(to view: DirectNodeView) {
    let st = view.directState
    if st.swipeOverridesTransform {
      st.hasNonIdentityTransform = !st.swipeOverrideTransform.isIdentity
      if view.transform != st.swipeOverrideTransform {
        view.transform = st.swipeOverrideTransform
      }
      return
    }
    let tx = st.hasMotion(DirectMotionBit.tx) ? st.motionTx : st.tx
    let ty = st.hasMotion(DirectMotionBit.ty) ? st.motionTy : st.ty
    let sx = st.hasMotion(DirectMotionBit.sx) ? st.motionSx : st.sx
    let sy = st.hasMotion(DirectMotionBit.sy) ? st.motionSy : st.sy
    let rotDeg = st.hasMotion(DirectMotionBit.rotDeg) ? st.motionRotDeg : st.rotDeg

    let isIdentity = (tx == 0 && ty == 0 && sx == 1 && sy == 1 && rotDeg == 0)
    st.hasNonIdentityTransform = !isIdentity

    if isIdentity {
      if view.transform != .identity {
        view.transform = .identity
      }
      return
    }

    let ox = resolvePivotAxis(
      hasMotion: st.hasMotion(DirectMotionBit.originX), motionVal: st.motionOriginX,
      unit: st.originXUnit, val: st.originX, size: st.effectiveWidth)
    let oy = resolvePivotAxis(
      hasMotion: st.hasMotion(DirectMotionBit.originY), motionVal: st.motionOriginY,
      unit: st.originYUnit, val: st.originY, size: st.effectiveHeight)

    let rad = rotDeg * (.pi / 180.0)
    var t = CGAffineTransform.identity
    if ox != 0 || oy != 0 {
      t = t.translatedBy(x: ox, y: oy)
    }
    if tx != 0 || ty != 0 {
      t = t.translatedBy(x: tx, y: ty)
    }
    if rad != 0 {
      t = t.rotated(by: rad)
    }
    if sx != 1 || sy != 1 {
      t = t.scaledBy(x: sx, y: sy)
    }
    if ox != 0 || oy != 0 {
      t = t.translatedBy(x: -ox, y: -oy)
    }
    view.transform = t
  }

  @inline(__always)
  private static func resolvePivotAxis(
    hasMotion: Bool,
    motionVal: CGFloat,
    unit: Int32,
    val: CGFloat,
    size: CGFloat
  ) -> CGFloat {
    if hasMotion { return motionVal - size * 0.5 }
    switch unit {
    case 1: return val - size * 0.5
    case 2: return (val * 0.01 - 0.5) * size
    default: return 0
    }
  }

  /// Applies background, corner radius, borders, shadow, clipping, and gradient onto `view`.
  public static func applyBoxVisuals(to view: DirectNodeView) {
    let st = view.directState
    let effBg = st.hasMotion(DirectMotionBit.bg) ? st.motionBgArgb : st.bgArgb
    let effBorderColor = st.hasMotion(DirectMotionBit.borderColor) ? st.motionBorderColorArgb : st.borderColorArgb
    let radii: (CGFloat, CGFloat, CGFloat, CGFloat) = st.hasMotion(DirectMotionBit.radius)
      ? (st.motionRadius, st.motionRadius, st.motionRadius, st.motionRadius)
      : st.radii

    let uniformRadius = (radii.0 == radii.1 && radii.1 == radii.2 && radii.2 == radii.3)
    let maxRadius = max(max(radii.0, radii.1), max(radii.2, radii.3))
    let hasShadow = (st.shadows?.isEmpty == false) || st.elevation > 0.1
    let wantsClip = (st.overflow == 1) // overflow: hidden

    let effHasSides = st.hasSides && !st.hasMotion(DirectMotionBit.borderColor)
    if let directView = view as? DirectView {
      directView.applyBoxDecorations(
        bgArgb: effBg,
        radii: radii,
        uniformRadius: uniformRadius,
        borderWidths: st.borderWidths,
        borderColorArgb: effBorderColor,
        hasSides: effHasSides,
        borderStyle: st.borderStyle,
        sideColorMask: st.sideColorMask,
        sideColors: st.sideColors,
        shadows: st.shadows,
        elevation: st.elevation,
        linearGradient: st.linearGradient,
        wantsClip: wantsClip,
        hasShadow: hasShadow
      )
      return
    }

    // Standard non-DirectView nodes (Text, Image, Input, Switch, Scroll, Blur, etc.)
    let bgAlpha = (UInt32(bitPattern: effBg) >> 24) & 0xFF
    view.backgroundColor = bgAlpha > 0 ? uiColorFromArgb(effBg) : .clear
    let clampedR = clampedCornerRadius(maxRadius, in: view.bounds.size)
    view.layer.cornerRadius = clampedR
    view.layer.cornerCurve = .continuous

    let bw = max(max(st.borderWidths.0, st.borderWidths.1), max(st.borderWidths.2, st.borderWidths.3))
    let resolvedSideCols = resolveSideColors(
      hasSides: effHasSides, uniformArgb: effBorderColor, mask: st.sideColorMask, sideColors: st.sideColors)
    view.layer.borderWidth = bw
    view.layer.borderColor = bw > 0 ? uiColorFromArgb(resolvedSideCols.0).cgColor : nil

    // Non-DirectView blur nodes keep outer clipsToBounds so blur respects rounded corners.
    if let blur = view as? DirectBlurView {
      blur.clipsToBounds = (wantsClip || clampedR > 0)
      blur.syncCornerRadius(clampedR)
    } else if hasShadow && !wantsClip {
      applyShadowToLayer(view.layer, shadows: st.shadows, elevation: st.elevation, bounds: view.bounds, radii: radii)
      view.clipsToBounds = false
    } else {
      clearShadow(on: view.layer)
      if let img = view as? DirectImageView {
        img.clipsToBounds = wantsClip || img.contentMode == .scaleAspectFill
      } else if !(view is UIScrollView) {
        view.clipsToBounds = wantsClip
      }
    }
  }

  public static func roundedPath(in rect: CGRect, radii: (CGFloat, CGFloat, CGFloat, CGFloat)) -> UIBezierPath {
    let w = max(0, rect.width)
    let h = max(0, rect.height)
    let cap = min(w, h) * 0.5
    let tl = min(max(0, radii.0), cap)
    let tr = min(max(0, radii.1), cap)
    let br = min(max(0, radii.2), cap)
    let bl = min(max(0, radii.3), cap)
    if tl == tr && tr == br && br == bl {
      return UIBezierPath(roundedRect: rect, cornerRadius: tl)
    }
    let path = UIBezierPath()
    let minX = rect.minX, minY = rect.minY, maxX = rect.maxX, maxY = rect.maxY
    path.move(to: CGPoint(x: minX + tl, y: minY))
    path.addLine(to: CGPoint(x: maxX - tr, y: minY))
    if tr > 0 {
      path.addArc(withCenter: CGPoint(x: maxX - tr, y: minY + tr), radius: tr, startAngle: -.pi / 2, endAngle: 0, clockwise: true)
    }
    path.addLine(to: CGPoint(x: maxX, y: maxY - br))
    if br > 0 {
      path.addArc(withCenter: CGPoint(x: maxX - br, y: maxY - br), radius: br, startAngle: 0, endAngle: .pi / 2, clockwise: true)
    }
    path.addLine(to: CGPoint(x: minX + bl, y: maxY))
    if bl > 0 {
      path.addArc(withCenter: CGPoint(x: minX + bl, y: maxY - bl), radius: bl, startAngle: .pi / 2, endAngle: .pi, clockwise: true)
    }
    path.addLine(to: CGPoint(x: minX, y: minY + tl))
    if tl > 0 {
      path.addArc(withCenter: CGPoint(x: minX + tl, y: minY + tl), radius: tl, startAngle: .pi, endAngle: 3 * .pi / 2, clockwise: true)
    }
    path.close()
    return path
  }

  public static func applyShadowToLayer(
    _ layer: CALayer,
    shadows: [Int32]?,
    elevation: CGFloat,
    bounds: CGRect,
    radii: (CGFloat, CGFloat, CGFloat, CGFloat)
  ) {
    if let shadows, shadows.count >= 6 {
      // Pick first outset shadow layer (6 words: ox, oy, blur, spread, argb, inset)
      var idx = 0
      var found = false
      while idx + 6 <= shadows.count {
        if shadows[idx + 5] == 0 {
          let ox = CGFloat(Float(bitPattern: UInt32(bitPattern: shadows[idx])))
          let oy = CGFloat(Float(bitPattern: UInt32(bitPattern: shadows[idx + 1])))
          let blur = CGFloat(Float(bitPattern: UInt32(bitPattern: shadows[idx + 2])))
          let spread = CGFloat(Float(bitPattern: UInt32(bitPattern: shadows[idx + 3])))
          let argb = shadows[idx + 4]
          let u = UInt32(bitPattern: argb)
          let alpha = Float((u >> 24) & 0xFF) / 255.0
          let rgb = UIColor(
            red: CGFloat((u >> 16) & 0xFF) / 255.0,
            green: CGFloat((u >> 8) & 0xFF) / 255.0,
            blue: CGFloat(u & 0xFF) / 255.0,
            alpha: 1.0
          )
          layer.shadowColor = rgb.cgColor
          layer.shadowOpacity = alpha
          layer.shadowOffset = CGSize(width: ox, height: oy)
          layer.shadowRadius = max(0, blur * 0.5)
          setShadowPath(on: layer, rect: bounds, spread: spread, radii: radii)
          found = true
          break
        }
        idx += 6
      }
      if found { return }
    }

    if elevation > 0.1 {
      layer.shadowColor = UIColor.black.cgColor
      layer.shadowOpacity = Float(min(0.28, 0.08 + elevation * 0.02))
      layer.shadowOffset = CGSize(width: 0, height: elevation * 0.5)
      layer.shadowRadius = elevation
      setShadowPath(on: layer, rect: bounds, spread: 0, radii: radii)
      return
    }
    clearShadow(on: layer)
  }

  private static func setShadowPath(
    on layer: CALayer,
    rect: CGRect,
    spread: CGFloat,
    radii: (CGFloat, CGFloat, CGFloat, CGFloat)
  ) {
    if rect.width > 0 && rect.height > 0 {
      let target = spread == 0 ? rect : rect.insetBy(dx: -spread, dy: -spread)
      layer.shadowPath = roundedPath(in: target, radii: radii).cgPath
    } else {
      layer.shadowPath = nil
    }
  }

  public static func clearShadow(on layer: CALayer) {
    if layer.shadowOpacity != 0 {
      layer.shadowOpacity = 0
      layer.shadowPath = nil
    }
  }

  /// Shared `pointerEvents` (`none`, `boxNone`, `boxOnly`) hit-test guard for non-`DirectView` nodes.
  public static func hitTestNonContainer(
    _ view: DirectNodeView,
    point: CGPoint,
    with event: UIEvent?,
    isSelfView: ((UIView) -> Bool)? = nil,
    boxOnlyReturnsSuperHit: Bool = false,
    superHit: () -> UIView?
  ) -> UIView? {
    guard !view.isHidden, view.alpha >= 0.01, view.isUserInteractionEnabled else { return nil }
    let pe = view.directState.effectivePointerEvents
    if pe == .none { return nil }
    if pe == .boxOnly {
      if boxOnlyReturnsSuperHit {
        return view.point(inside: point, with: event) ? (superHit() ?? view) : nil
      }
      return view.point(inside: point, with: event) ? view : nil
    }
    let hit = superHit()
    if pe == .boxNone, let hit, (hit === view || (isSelfView?(hit) ?? false)) {
      return nil
    }
    return hit
  }
}

/// Maps Direct Engine accessibility records onto UIKit VoiceOver (`UIAccessibility`):
/// leaf-only `isAccessibilityElement` (unless `accessible == 1`), `accessibilityElementsHidden = true`
/// on exiting views, and ARIA role/state/value/actions.
public enum DirectA11yApplier {
  /// `facebook::react::Role` ordinals carried by Record 26 (matches `A11yRules.ARIA_ROLES` 1:1).
  private static let ariaRoles: [String] = [
    "alert", "alertdialog", "application", "article", "banner", "button", "cell", "checkbox", "columnheader", "combobox", "complementary",
    "contentinfo", "definition", "dialog", "directory", "document", "feed", "figure", "form", "grid", "group", "heading", "img", "link",
    "list", "listitem", "log", "main", "marquee", "math", "menu", "menubar", "menuitem", "meter", "navigation", "none", "note", "option",
    "presentation", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "searchbox", "separator",
    "slider", "spinbutton", "status", "summary", "switch", "tab", "table", "tablist", "tabpanel", "term", "timer", "toolbar", "tooltip",
    "tree", "treegrid", "treeitem",
  ]

  public static func apply(to view: DirectNodeView, props p: DirectPropSet) {
    let st = view.directState
    if st.exiting {
      view.accessibilityElementsHidden = true
      return
    }

    // Leaf-only `isAccessibilityElement`: containers do not swallow child buttons unless `accessible == 1`.
    let isLeafKind = (st.kind == .text || st.kind == .input || st.kind == .switchControl)
    let targetIsInputWrapper = (st.kind == .input && view is DirectInputView)

    // Traits from Record 26 ARIA `role` (takes precedence, matching Android `A11yRules.resolveRole`)
    // or string `accessibilityRole` + clickable bit + state bits.
    var traits: UIAccessibilityTraits = []
    let resolvedRole: String? = {
      let ord = Int(p.a11y.role)
      if ord >= 0 && ord < ariaRoles.count { return ariaRoles[ord] }
      return p.role?.lowercased()
    }()
    if let roleStr = resolvedRole {
      switch roleStr {
      case "button", "togglebutton", "checkbox", "radio", "switch", "menuitem", "combobox":
        traits.insert(.button)
      case "link": traits.insert(.link)
      case "header", "heading": traits.insert(.header)
      case "image", "img", "imagebutton":
        traits.insert(.image)
        if roleStr == "imagebutton" { traits.insert(.button) }
      case "search", "searchbox": traits.insert(.searchField)
      case "adjustable", "slider": traits.insert(.adjustable)
      case "tab": traits.insert([.button, .tabBar])
      case "summary": traits.insert(.summaryElement)
      case "text": traits.insert(.staticText)
      case "none", "presentation": traits = []
      default: break
      }
    } else if (p.viewFlags & DirectViewFlags.clickable) != 0 && !isLeafKind {
      traits.insert(.button)
    }

    // Record 16 state bitmask: bit 0 disabled, bit 1 selected, bit 2 busy, bit 3..4 checked, bit 5..6 expanded
    if p.a11y.hasState {
      if (p.a11y.state & (1 << 0)) != 0 { traits.insert(.notEnabled) }
      if (p.a11y.state & (1 << 1)) != 0 { traits.insert(.selected) }
      if (p.a11y.state & (1 << 2)) != 0 { traits.insert(.updatesFrequently) }
    }

    // Record 17 value
    var resolvedValue: String? = nil
    if p.a11y.valueMask != 0 {
      if let vt = p.a11y.valueText {
        resolvedValue = vt
      } else if (p.a11y.valueMask & 4) != 0 {
        if (p.a11y.valueMask & 2) != 0 && p.a11y.max > p.a11y.min {
          let pct = Int((Double(p.a11y.now - p.a11y.min) / Double(p.a11y.max - p.a11y.min)) * 100.0)
          resolvedValue = "\(pct)%"
        } else {
          resolvedValue = "\(p.a11y.now)"
        }
      }
    }

    // Record 19 custom actions
    var customActions: [UIAccessibilityCustomAction]? = nil
    if !p.a11y.actionNames.isEmpty {
      let tag = st.tag
      var list: [UIAccessibilityCustomAction] = []
      list.reserveCapacity(p.a11y.actionNames.count)
      for idx in 0..<p.a11y.actionNames.count {
        let actionName = p.a11y.actionNames[idx]
        let displayLabel = (idx < p.a11y.actionLabels.count ? p.a11y.actionLabels[idx] : nil) ?? actionName
        list.append(UIAccessibilityCustomAction(name: displayLabel) { _ in
          SvelteDirectBridge.dispatchAccessibilityAction(forTag: tag, actionName: actionName)
          return true
        })
      }
      customActions = list
    }

    if targetIsInputWrapper, let inputView = view as? DirectInputView {
      // Expose the inner native `SvelteEngineTextField` / `SvelteEngineTextView` directly to VoiceOver
      // instead of swallowing it behind the outer `DirectInputView` wrapper.
      DirectStyleApplier.clearAccessibility(on: view)
      inputView.syncControlAccessibility(
        isElement: p.accessible != 2,
        identifier: p.testID,
        label: p.label,
        hint: p.a11y.hint,
        traits: traits,
        value: resolvedValue,
        customActions: customActions
      )
    } else {
      view.accessibilityIdentifier = p.testID
      view.accessibilityLabel = p.label
      if p.label == nil, let tv = view as? DirectTextView {
        tv.restoreAutoAccessibilityLabelIfNeeded()
      }
      view.accessibilityHint = p.a11y.hint
      if p.accessible == 1 {
        view.isAccessibilityElement = true
      } else if p.accessible == 2 {
        view.isAccessibilityElement = false
      } else if isLeafKind {
        view.isAccessibilityElement = true
      } else {
        let hasExplicitLabelOrRole = (p.label != nil && !(p.label?.isEmpty ?? true)) || (p.role != nil) || (p.a11y.role >= 0)
        let isClickable = (p.viewFlags & DirectViewFlags.clickable) != 0
        view.isAccessibilityElement = (hasExplicitLabelOrRole && isClickable && !hasInteractiveDescendant(view.directChildContainer))
      }
      view.accessibilityTraits = traits
      if resolvedValue != nil || (st.kind != .input && st.kind != .switchControl) {
        view.accessibilityValue = resolvedValue
      }
      view.accessibilityCustomActions = customActions
    }

    // Record 25 mode: bits 0..1 liveRegion, bits 2..3 importantForAccessibility, bit 4 accessibilityViewIsModal
    let important = (p.a11y.mode >> 2) & 0x3
    if important == 3 {
      view.accessibilityElementsHidden = true
    } else if !st.exiting {
      view.accessibilityElementsHidden = false
    }
    view.accessibilityViewIsModal = ((p.a11y.mode >> 4) & 1) != 0
  }

  private static func hasInteractiveDescendant(_ container: UIView) -> Bool {
    for sub in container.subviews {
      if let node = sub as? DirectNodeView {
        if (node.directState.viewFlags & DirectViewFlags.clickable) != 0 ||
           node.directState.kind == .input ||
           node.directState.kind == .switchControl {
          return true
        }
      }
      if hasInteractiveDescendant(sub) { return true }
    }
    return false
  }
}

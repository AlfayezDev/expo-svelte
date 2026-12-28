import Foundation

// Permanent headless Swift regression + mutation test suite for Direct Engine iOS fixes:
//   - #175 (ENG-01): DirectModalViewController 1:1 root UIView._viewDelegate invariant
//   - #178 (ENG-04): DirectListView viewport-relative updateListItemOffsets vs content-space UIKit center
//   - #179 (ENG-05): iOS 27 Liquid Glass UIToolbar center Auto Layout & custom snippet ("Flag") a11y/tap
//   - #180 (ENG-06): VoiceOver accessibilityPerformEscape() on push + all 4 modal presentations
//   - #184 (ENG-10): OP_UPDATE_LAYOUT wireFlags bit 0 masking (displayNone vs rtlScrollContent)
//   - #185 (ENG-11): DirectBarContainerView vertical a11y clamping + large-title scroll inset (titleFirst)
//   - #188 (W2-P0-01): SvelteNavigationModule cold-launch willEnterForegroundNotification state preservation
//   - #190 (W2-P0-03): WebSocketClient peer close code (1011/1000) vs 1006 race + BlobFiles empty dir prune
//   - #191 (W2-P0-04): DirectStackView.flushStack transition serialization & cancelled swipe-back recovery
//   - #197 (W2-P1-04): DirectHeaderView appearance cache + bar item reuse + single-flush chrome + customView-free native UIBarButtonItem(image:)
//   - #198 (W2-P1-05): DirectHeaderView Screen.subtitle native + stacked fallback & clear
//   - #203 (W2-P1-13): DirectRootView RCTI18nUtil + SvelteDirect.setDirection + toolbar badge + DirectInputView sync
//   - #204 (W2-P2-11): DirectTextView BiDi truncation base direction, word-boundary snapping & isolate preservation
//   - #205 (W2-P2-08): DirectPropSet / DirectMountingManager Debug assertionFailure + wire-fuzzer gate
//
// Run on macOS (plain Foundation, zero Xcode project or phone required):
//   swiftc -warnings-as-errors -O DirectIosRegressionTests.swift -o /tmp/direct-ios-tests && /tmp/direct-ios-tests
// Verify every mutant fails deterministically:
//   for M in MUTANT_175 MUTANT_178 MUTANT_179 MUTANT_179_CENTER MUTANT_179_A11Y MUTANT_180 MUTANT_184 MUTANT_185 MUTANT_185_BAR MUTANT_185_INSET MUTANT_188 MUTANT_190_WS MUTANT_190_BLOB_DIR MUTANT_191 MUTANT_197 MUTANT_197_HEADER_SLOT MUTANT_197_NATIVE_BAR_ITEM MUTANT_198 MUTANT_203 MUTANT_203_INPUT MUTANT_204 MUTANT_204_BIDI MUTANT_205; do
//     swiftc -O -D"$M" DirectIosRegressionTests.swift -o /tmp/direct-ios-mutant && /tmp/direct-ios-mutant
//   done

private var passedChecks: UInt32 = 0
private var failedChecks: UInt32 = 0

private func check(_ condition: Bool, _ message: String) {
  if condition {
    passedChecks += 1
  } else {
    failedChecks += 1
    FileHandle.standardError.write(Data("FAIL: \(message)\n".utf8))
  }
}

private func checkEqual<T: Equatable>(_ actual: T, _ expected: T, _ message: String) {
  if actual == expected {
    passedChecks += 1
  } else {
    failedChecks += 1
    FileHandle.standardError.write(Data("FAIL: \(message) (expected \(expected), got \(actual))\n".utf8))
  }
}

private func checkNear(_ actual: Double, _ expected: Double, tol: Double = 0.01, _ message: String) {
  if abs(actual - expected) <= tol {
    passedChecks += 1
  } else {
    failedChecks += 1
    FileHandle.standardError.write(Data("FAIL: \(message) (expected \(expected) ± \(tol), got \(actual))\n".utf8))
  }
}

private struct Rect2D: Equatable {
  var x: Double
  var y: Double
  var w: Double
  var h: Double
  var minX: Double { x }
  var minY: Double { y }
  var maxX: Double { x + w }
  var maxY: Double { y + h }
  var midX: Double { x + w * 0.5 }
  var midY: Double { y + h * 0.5 }
  static let zero = Rect2D(x: 0, y: 0, w: 0, h: 0)
  func contains(x px: Double, y py: Double) -> Bool {
    px >= minX && px <= maxX && py >= minY && py <= maxY
  }
}

// =============================================================================
// 1. #175 (ENG-01): DirectModalViewController 1:1 root UIView ownership
// =============================================================================

private final class SimUIView {
  let name: String
  weak var viewDelegate: SimModalVC?
  weak var superview: SimUIView?
  var subviews: [SimUIView] = []
  var frame: Rect2D = .zero
  var backgroundOpaque: Bool = false

  init(_ name: String) { self.name = name }

  func removeFromSuperview() {
    if let parent = superview {
      parent.subviews.removeAll { $0 === self }
      superview = nil
    }
  }

  func addSubview(_ child: SimUIView) {
    if child.superview !== self {
      child.removeFromSuperview()
      child.superview = self
      subviews.append(child)
    }
  }
}

private final class SimModalVC {
  let id: Int
  let contentHost: SimUIView
  var transparent: Bool
  private var _view: SimUIView?
  var ownershipViolation = false

  init(id: Int, contentHost: SimUIView, transparent: Bool) {
    self.id = id
    self.contentHost = contentHost
    self.transparent = transparent
  }

  var isViewLoaded: Bool { _view != nil }

  var view: SimUIView {
    get {
      if _view == nil { loadView() }
      return _view!
    }
    set {
      // Mirrors UIKit `-[UIView __setViewDelegate:]` exclusive 1:1 invariant.
      if let prev = newValue.viewDelegate, prev !== self {
        ownershipViolation = true
        _view = newValue
        return
      }
      newValue.viewDelegate = self
      _view = newValue
    }
  }

  func loadView() {
    #if MUTANT_175
    contentHost.backgroundOpaque = !transparent
    view = contentHost
    #else
    let root = SimUIView("modalRoot#\(id)")
    root.backgroundOpaque = !transparent
    contentHost.backgroundOpaque = false
    if contentHost.superview !== root {
      contentHost.removeFromSuperview()
      root.addSubview(contentHost)
    }
    contentHost.frame = Rect2D(x: 0, y: 0, w: root.frame.w, h: root.frame.h)
    view = root
    #endif
  }

  func layout(width: Double, height: Double) {
    let v = view
    v.frame = Rect2D(x: 0, y: 0, w: width, h: height)
    if contentHost.superview === v {
      contentHost.frame = Rect2D(x: 0, y: 0, w: width, h: height)
    }
  }

  func detachContentHostIfOwned() {
    if isViewLoaded, let v = _view, contentHost.superview === v {
      contentHost.removeFromSuperview()
    }
  }
}

private func testIssue175ModalRootOwnership() {
  let contentHost = SimUIView("contentHost")
  var retainedByUIKit: [SimModalVC] = []

  // Scenario A: refused-present retry while UIKit still retains vc1.
  let vc1 = SimModalVC(id: 1, contentHost: contentHost, transparent: true)
  let root1 = vc1.view
  retainedByUIKit.append(vc1)
  vc1.detachContentHostIfOwned()

  let vc2 = SimModalVC(id: 2, contentHost: contentHost, transparent: false)
  let root2 = vc2.view
  check(!vc2.ownershipViolation, "#175 refused-present retry must not violate UIView._viewDelegate")
  check(root1 !== root2, "#175 each DirectModalViewController must allocate a fresh root UIView")
  check(root2 !== contentHost, "#175 vc.view must never alias long-lived contentHost")
  check(contentHost.superview === root2, "#175 contentHost must be reparented under active vc2 root")
  check(root2.backgroundOpaque == true, "#175 opaque modal background applies to vc root")

  // Scenario B: rapid dismiss -> re-present while UIKit still retains vc2 and fires teardown layout.
  vc2.layout(width: 375, height: 667)
  retainedByUIKit.append(vc2)
  let vc3 = SimModalVC(id: 3, contentHost: contentHost, transparent: true)
  let root3 = vc3.view
  vc3.layout(width: 390, height: 844)
  check(!vc3.ownershipViolation, "#175 rapid dismiss->re-present must not violate UIView._viewDelegate")
  check(contentHost.superview === root3, "#175 vc3 owns contentHost after reparent")

  // Stale teardown layout on vc2 must not clobber vc3's contentHost frame.
  vc2.layout(width: 0, height: 0)
  checkEqual(contentHost.frame, Rect2D(x: 0, y: 0, w: 390, h: 844), "#175 stale vc2 teardown layout must not clobber vc3 contentHost")

  // Scenario C: 200-step deterministic churn with UIKit retention ring.
  var rng: UInt64 = 0x5EED_0175_2026_1226
  func nextRand() -> UInt64 {
    rng = rng &* 6364136223846793005 &+ 1442695040888963407
    return rng >> 33
  }
  var activeVC: SimModalVC = vc3
  for step in 4...203 {
    let transparent = (nextRand() & 1) == 0
    if (nextRand() % 3) == 0 {
      activeVC.detachContentHostIfOwned()
    }
    retainedByUIKit.append(activeVC)
    if retainedByUIKit.count > 6 { retainedByUIKit.removeFirst() }
    let nextVC = SimModalVC(id: step, contentHost: contentHost, transparent: transparent)
    _ = nextVC.view
    check(!nextVC.ownershipViolation, "#175 churn step \(step) must have zero ownership violations")
    nextVC.layout(width: 375, height: 667)
    activeVC = nextVC
  }
  check(contentHost.superview === activeVC.view, "#175 final churn VC owns contentHost")
}

// =============================================================================
// 2. #178 (ENG-04): DirectListView viewport-relative offsets vs UIKit center
// =============================================================================

private struct ListPlacementResult {
  let uikitCenterX: Double
  let uikitCenterY: Double
  let coreOffsetX: Double
  let coreOffsetY: Double
}

private func placeDirectListItem(
  isHorizontal: Bool,
  scrollOff: Double,
  placedStart: Double,
  crossX: Double,
  crossY: Double,
  width: Double,
  height: Double
) -> ListPlacementResult {
  let posInContent = scrollOff + placedStart
  let nextX = isHorizontal ? posInContent : crossX
  let nextY = isHorizontal ? crossY : posInContent
  let centerX = nextX + width * 0.5
  let centerY = nextY + height * 0.5
  #if MUTANT_178
  let coreX = nextX
  let coreY = nextY
  #else
  let coreX = isHorizontal ? placedStart : crossX
  let coreY = isHorizontal ? crossY : placedStart
  #endif
  return ListPlacementResult(uikitCenterX: centerX, uikitCenterY: centerY, coreOffsetX: coreX, coreOffsetY: coreY)
}

/// Mirrors `CoreLayout.cpp:1176-1237`: `kList` NEVER subtracts `scrollOffset`; it adds `listOrigin + listPlaced`.
private func coreMeasureListDescendant(
  listWindowOriginX: Double,
  listWindowOriginY: Double,
  itemCoreX: Double,
  itemCoreY: Double,
  childLocalX: Double,
  childLocalY: Double
) -> (x: Double, y: Double) {
  (listWindowOriginX + itemCoreX + childLocalX, listWindowOriginY + itemCoreY + childLocalY)
}

private func testIssue178ListViewportOffsets() {
  // Vertical Bluesky repro: scrollOff = 22080 pt, visible row 120 at p.start = 100 pt, cross padding x = 16.
  let v = placeDirectListItem(
    isHorizontal: false, scrollOff: 22_080.0, placedStart: 100.0, crossX: 16.0, crossY: 0.0, width: 343.0, height: 80.0)
  checkNear(v.uikitCenterX, 16.0 + 171.5, "#178 vertical UIKit center X stays in content space")
  checkNear(v.uikitCenterY, 22_080.0 + 100.0 + 40.0, "#178 vertical UIKit center Y stays in content space")
  checkNear(v.coreOffsetX, 16.0, "#178 vertical core offset X preserves cross-axis padding")
  checkNear(v.coreOffsetY, 100.0, "#178 vertical core offset Y must be viewport-relative (not +scrollOff)")
  let rowRect = coreMeasureListDescendant(
    listWindowOriginX: 0, listWindowOriginY: 74, itemCoreX: v.coreOffsetX, itemCoreY: v.coreOffsetY, childLocalX: 0, childLocalY: 0)
  checkNear(rowRect.y, 174.0, "#178 getBoundingClientRect(row) matches exact window Y")
  let childRect = coreMeasureListDescendant(
    listWindowOriginX: 0, listWindowOriginY: 74, itemCoreX: v.coreOffsetX, itemCoreY: v.coreOffsetY, childLocalX: 12, childLocalY: 16)
  checkNear(childRect.x, 28.0, "#178 getBoundingClientRect(child) matches exact window X")
  checkNear(childRect.y, 190.0, "#178 getBoundingClientRect(child) matches exact window Y")

  // Horizontal list scrolled to 8400 pt, visible item at p.start = 48 pt, cross padding y = 20 pt.
  let h = placeDirectListItem(
    isHorizontal: true, scrollOff: 8_400.0, placedStart: 48.0, crossX: 0.0, crossY: 20.0, width: 120.0, height: 90.0)
  checkNear(h.uikitCenterX, 8_400.0 + 48.0 + 60.0, "#178 horizontal UIKit center X stays in content space")
  checkNear(h.uikitCenterY, 20.0 + 45.0, "#178 horizontal UIKit center Y stays in cross-axis space")
  checkNear(h.coreOffsetX, 48.0, "#178 horizontal core offset X must be viewport-relative")
  checkNear(h.coreOffsetY, 20.0, "#178 horizontal core offset Y preserves cross-axis padding")

  // RTL cross-axis offset + padStart reflected in p.start.
  let rtl = placeDirectListItem(
    isHorizontal: false, scrollOff: 1_200.0, placedStart: 32.0, crossX: 24.0, crossY: 0.0, width: 327.0, height: 64.0)
  checkNear(rtl.coreOffsetX, 24.0, "#178 RTL cross-axis offset preserved")
  checkNear(rtl.coreOffsetY, 32.0, "#178 RTL scrolled viewport Y matches padStart p.start")
}

// =============================================================================
// 3. #179 (ENG-05): iOS 27 UIToolbar center Auto Layout + snippet item a11y/tap
// =============================================================================

private struct ToolbarCenterLayoutPlan {
  let tamicFalse: Bool
  let width: Double
  let minWidth: Double
  let height: Double
  let widthPriority: Float
  let minWidthPriority: Float
  let alignContentMidX: Double?
}

private func computeToolbarCenterPlan(slotWidth: Double, slotHeight: Double, occupied: Rect2D?) -> ToolbarCenterLayoutPlan {
  #if MUTANT_179 || MUTANT_179_CENTER
  return ToolbarCenterLayoutPlan(
    tamicFalse: false,
    width: slotWidth,
    minWidth: 0,
    height: slotHeight,
    widthPriority: 1000,
    minWidthPriority: 0,
    alignContentMidX: nil
  )
  #else
  if let occ = occupied, occ.w > 0.5, slotWidth > 0.5, occ.w < slotWidth - 1.0 {
    let w = ceil(occ.w)
    return ToolbarCenterLayoutPlan(
      tamicFalse: true,
      width: w,
      minWidth: min(w, 160),
      height: max(36, ceil(max(slotHeight, occ.h))),
      widthPriority: 750,
      minWidthPriority: 999,
      alignContentMidX: occ.midX
    )
  }
  let rawW = max(slotWidth, occupied?.w ?? 0)
  if rawW > 0.5 {
    let w = ceil(rawW)
    return ToolbarCenterLayoutPlan(
      tamicFalse: true,
      width: w,
      minWidth: min(w, 120),
      height: max(36, ceil(max(slotHeight, occupied?.h ?? 0))),
      widthPriority: 250,
      minWidthPriority: 750,
      alignContentMidX: nil
    )
  }
  return ToolbarCenterLayoutPlan(
    tamicFalse: true, width: 0, minWidth: 0, height: 0, widthPriority: 250, minWidthPriority: 750, alignContentMidX: nil)
  #endif
}

private struct SimToolbarItemOutput {
  let className: String
  let tamicFalse: Bool
  let isAccessibilityElement: Bool
  let label: String?
  let isButtonTrait: Bool
  let isNotEnabledTrait: Bool
  let isEnabled: Bool
  let hostsSnippetNonInteractive: Bool
  let onTapKey: String?
  let minWidth: Double
}

private func buildSimToolbarItem(
  key: String,
  title: String?,
  explicitA11yLabel: String?,
  badgeKind: Int32,
  badgeText: String?,
  disabled: Bool,
  iconIsView: Bool,
  hasSnippetSubview: Bool
) -> SimToolbarItemOutput {
  let hasCustomHost = iconIsView || hasSnippetSubview
  #if MUTANT_179 || MUTANT_179_A11Y
  if hasCustomHost {
    // Reproduces DirectNavigationViews.swift:1377-1379 bug: raw barContainer with no a11y/traits/tap.
    return SimToolbarItemOutput(
      className: "DirectBarContainerView",
      tamicFalse: false,
      isAccessibilityElement: false,
      label: nil,
      isButtonTrait: false,
      isNotEnabledTrait: false,
      isEnabled: true,
      hostsSnippetNonInteractive: false,
      onTapKey: nil,
      minWidth: 18
    )
  }
  #endif
  let resolvedLabel: String?
  if let exp = explicitA11yLabel, !exp.isEmpty {
    resolvedLabel = exp
  } else if let t = title, !t.isEmpty {
    if badgeKind == 1 { resolvedLabel = "\(t), new items" }
    else if badgeKind == 2, let b = badgeText, !b.isEmpty { resolvedLabel = "\(t), \(b)" }
    else { resolvedLabel = t }
  } else {
    resolvedLabel = key.isEmpty ? nil : key
  }
  return SimToolbarItemOutput(
    className: "SvelteToolbarButton",
    tamicFalse: true,
    isAccessibilityElement: true,
    label: resolvedLabel,
    isButtonTrait: true,
    isNotEnabledTrait: disabled,
    isEnabled: !disabled,
    hostsSnippetNonInteractive: hasCustomHost,
    onTapKey: disabled ? nil : key,
    minWidth: 44
  )
}

private func testIssue179ToolbarLayoutAndA11y() {
  // Part A: Custom snippet item "Flag" on `screens-toolbar`
  let flag = buildSimToolbarItem(
    key: "flag", title: "Flag", explicitA11yLabel: "Flag", badgeKind: 1, badgeText: nil,
    disabled: false, iconIsView: true, hasSnippetSubview: true)
  checkEqual(flag.className, "SvelteToolbarButton", "#179 custom snippet item must use SvelteToolbarButton (matched by a11y.ts /SvelteToolbar/)")
  check(flag.tamicFalse, "#179 SvelteToolbarButton must disable TAMIC for iOS 27 UIToolbar Auto Layout")
  check(flag.isAccessibilityElement, "#179 custom snippet Flag must be an accessibility element")
  checkEqual(flag.label, "Flag", "#179 custom snippet Flag exposes explicit accessibilityLabel")
  check(flag.isButtonTrait && !flag.isNotEnabledTrait && flag.isEnabled, "#179 Flag has enabled button trait")
  check(flag.hostsSnippetNonInteractive, "#179 snippet host disables nested interaction so button owns taps")
  checkEqual(flag.onTapKey, "flag", "#179 tapping Flag forwards itemPressed(\"flag\")")

  // Badge fallback when explicit accessibilityLabel is omitted
  let flagImplicit = buildSimToolbarItem(
    key: "flag", title: "Flag", explicitA11yLabel: nil, badgeKind: 1, badgeText: nil,
    disabled: false, iconIsView: true, hasSnippetSubview: true)
  checkEqual(flagImplicit.label, "Flag, new items", "#179 dot badge announces ', new items' when accessibilityLabel omitted")

  // Disabled item "Delete"
  let del = buildSimToolbarItem(
    key: "delete", title: "Delete", explicitA11yLabel: "Delete", badgeKind: 0, badgeText: nil,
    disabled: true, iconIsView: false, hasSnippetSubview: false)
  check(del.isButtonTrait && del.isNotEnabledTrait && !del.isEnabled, "#179 Delete exposes notEnabled trait")
  checkEqual(del.onTapKey, nil, "#179 disabled Delete does not fire tap")

  // Part B: Center segmented control ("List" 46pt + "Grid" 50pt = 96pt centered in 239pt flex-1 slot) on 375pt SE 3
  let segRect = Rect2D(x: 71.5, y: 0, w: 96, h: 36)
  let centerPlan = computeToolbarCenterPlan(slotWidth: 239, slotHeight: 36, occupied: segRect)
  check(centerPlan.tamicFalse, "#179 SvelteToolbarCenterView must set translatesAutoresizingMaskIntoConstraints = false")
  check(centerPlan.minWidth >= 96, "#179 center minWidth >= 96 prevents iOS 27 Liquid Glass collapse")
  check(centerPlan.widthPriority < 1000, "#179 center preferred width must stay compressible (< 1000)")
  checkNear(centerPlan.width, 96.0, "#179 tight segmented control sizes capsule to 96pt")
  checkNear(centerPlan.alignContentMidX ?? -1, 119.5, "#179 alignContentMidX centers segmented control inside capsule")

  // Verify 375pt iPhone SE 3 fit budget (edges 32 + Attach glass 52.5 + gaps 24 + center glass + Send glass 52.5 <= 375)
  let glassChromeOverhead = 10.0
  let totalToolbarRequiredWidth = 32.0 + 52.5 + 24.0 + (centerPlan.width + glassChromeOverhead) + 52.5
  check(totalToolbarRequiredWidth <= 375.0, "#179 Attach + List/Grid + Send must fit 375pt SE 3 without '...' overflow (got \(totalToolbarRequiredWidth))")

  // Verify contentHost centering maps List (71.5..117.5) and Grid (117.5..167.5) strictly inside 0..96!
  let hostOriginX = (centerPlan.width * 0.5) - (centerPlan.alignContentMidX ?? (239.0 * 0.5))
  let listMinX = hostOriginX + 71.5
  let gridMaxX = hostOriginX + 167.5
  checkNear(listMinX, 0.0, "#179 List starts at 0 inside 96pt center capsule")
  checkNear(gridMaxX, 96.0, "#179 Grid ends at 96 inside 96pt center capsule")

  // Full-width center content (e.g. 239pt TextInput) stays compressible (.defaultLow) with non-zero minWidth
  let fullPlan = computeToolbarCenterPlan(slotWidth: 239, slotHeight: 36, occupied: Rect2D(x: 0, y: 0, w: 239, h: 36))
  check(fullPlan.tamicFalse && fullPlan.widthPriority <= 250 && fullPlan.minWidth >= 100, "#179 full-width center stays compressible without collapse")
}

// =============================================================================
// 4. #180 (ENG-06): VoiceOver accessibilityPerformEscape() on all modal modes
// =============================================================================

private final class SimScreen {
  let name: String
  let tag: Int32
  let presentation: Int32 // 0 push, 1 modal, 2 transparentModal, 3 sheet, 4 formSheet
  let backDismissal: Bool
  let dismissible: Bool
  var exiting = false
  var dismissedByNative = false
  var userDismissEmitted = false
  var isPresented: Bool
  var isBeingDismissed = false
  var hasChildModal = false

  init(_ name: String, tag: Int32, presentation: Int32, backDismissal: Bool = true, dismissible: Bool = true, isPresented: Bool = false) {
    self.name = name
    self.tag = tag
    self.presentation = presentation
    self.backDismissal = backDismissal
    self.dismissible = dismissible
    self.isPresented = isPresented
  }
}

private final class SimNavStack {
  var pushed: [SimScreen] = []
  var presentedModal: SimScreen?
  var emittedEvents: [(tag: Int32, kind: Int32)] = []

  func modalWasDismissedByUser(_ screen: SimScreen) {
    guard !screen.userDismissEmitted else { return }
    screen.userDismissEmitted = true
    screen.dismissedByNative = true
    if presentedModal === screen { presentedModal = nil }
    emittedEvents.append((screen.tag, 3)) // disappear
    emittedEvents.append((screen.tag, 0)) // dismissed -> JS onDismiss
  }

  func popByEscape(_ screen: SimScreen) -> Bool {
    guard !screen.exiting, !screen.dismissedByNative else { return false }
    #if !MUTANT_180
    if screen.presentation != 0 {
      guard screen.backDismissal && screen.dismissible else { return false }
      guard screen.isPresented, !screen.isBeingDismissed, !screen.hasChildModal else { return false }
      screen.dismissedByNative = true
      screen.isBeingDismissed = true
      if presentedModal === screen { presentedModal = nil }
      // Simulate UIKit dismiss(animated:completion:) finishing
      screen.isPresented = false
      screen.isBeingDismissed = false
      if !screen.exiting {
        modalWasDismissedByUser(screen)
      }
      return true
    }
    #endif
    guard pushed.count > 1, pushed.last === screen, screen.backDismissal else { return false }
    pushed.removeLast()
    screen.dismissedByNative = true
    emittedEvents.append((screen.tag, 3))
    emittedEvents.append((screen.tag, 0))
    return true
  }
}

private func testIssue180VoiceOverEscape() {
  let root = SimScreen("root", tag: 1, presentation: 0)
  let pushed = SimScreen("pushed", tag: 2, presentation: 0)
  let stack = SimNavStack()
  stack.pushed = [root, pushed]
  check(stack.popByEscape(pushed), "#180 push depth 2 dismisses on escape")
  check(!stack.popByEscape(root), "#180 push depth 1 (root) refuses escape")

  let modalModes: [(String, Int32)] = [
    ("modal", 1),
    ("transparentModal", 2),
    ("sheet", 3),
    ("formSheet", 4),
  ]
  for (idx, (name, pres)) in modalModes.enumerated() {
    let s = SimScreen(name, tag: Int32(10 + idx), presentation: pres, backDismissal: true, dismissible: true, isPresented: true)
    stack.presentedModal = s
    let beforeEvents = stack.emittedEvents.count
    let escaped = stack.popByEscape(s)
    check(escaped, "#180 \(name) (presentation=\(pres)) must dismiss on accessibilityPerformEscape")
    check(!s.isPresented && stack.presentedModal == nil, "#180 \(name) clears presentedModal")
    checkEqual(stack.emittedEvents.count - beforeEvents, 2, "#180 \(name) emits disappear + onDismiss for JS stack sync")
    // Re-entrant escape must be rejected and emit zero duplicate events.
    check(!stack.popByEscape(s), "#180 duplicate escape on \(name) returns false")
    checkEqual(stack.emittedEvents.count - beforeEvents, 2, "#180 duplicate escape emits 0 extra events")
  }

  // Locked sheet (dismissible=false) & backDismissal=false modal must refuse escape.
  let lockedSheet = SimScreen("sheet-locked", tag: 30, presentation: 3, backDismissal: true, dismissible: false, isPresented: true)
  stack.presentedModal = lockedSheet
  check(!stack.popByEscape(lockedSheet) && lockedSheet.isPresented, "#180 dismissible=false sheet refuses escape")

  let lockedModal = SimScreen("modal-no-back", tag: 31, presentation: 1, backDismissal: false, dismissible: true, isPresented: true)
  stack.presentedModal = lockedModal
  check(!stack.popByEscape(lockedModal) && lockedModal.isPresented, "#180 backDismissal=false modal refuses escape")
}

// =============================================================================
// 5. #184 (ENG-10): OP_UPDATE_LAYOUT wireFlags bit 0 masking
// =============================================================================

private func decodeLayoutDisplayNone(_ wireFlags: Int32) -> Bool {
  #if MUTANT_184
  return wireFlags != 0
  #else
  return (wireFlags & 1) != 0
  #endif
}

private func testIssue184WireFlagsDecode() {
  let cases: [(Int32, Bool)] = [
    (0, false), // visible, LTR
    (1, true),  // displayNone, LTR
    (2, false), // visible, rtlScrollContent (bit 1) — MUST NOT hide view!
    (3, true),  // displayNone + rtlScrollContent
    (4, false), // future bit 2
    (6, false), // bits 1 + 2
    (7, true),  // bits 0 + 1 + 2
  ]
  for (flags, expected) in cases {
    checkEqual(decodeLayoutDisplayNone(flags), expected, "#184 wireFlags=\(flags) displayNone")
  }
}

// =============================================================================
// 6. #185 (ENG-11): DirectBarContainerView clamping + large-title scroll inset
// =============================================================================

private struct A11yStop {
  let label: String
  let frame: Rect2D
}

private func verticalOverlap(_ a: Rect2D, _ b: Rect2D) -> Double {
  let ov = min(a.maxY, b.maxY) - max(a.minY, b.minY)
  return ov <= 0 ? 0 : ov / min(a.h, b.h)
}

private func overlapRatio(_ a: Rect2D, _ b: Rect2D) -> Double {
  let w = min(a.maxX, b.maxX) - max(a.minX, b.minX)
  let h = min(a.maxY, b.maxY) - max(a.minY, b.minY)
  if w <= 0 || h <= 0 { return 0 }
  return (w * h) / min(a.w * a.h, b.w * b.h)
}

private func followsInOrder(_ a: Rect2D, _ b: Rect2D, rtl: Bool) -> Bool {
  if overlapRatio(a, b) > 0.5 { return true }
  if verticalOverlap(a, b) >= 0.5 {
    return rtl ? (b.midX <= a.midX + 2.0) : (b.midX >= a.midX - 2.0)
  }
  return b.midY >= a.midY - 2.0
}

/// Exact Swift mirror of `apps/qa/qa/lib/iphone/a11y.ts` `rowOrder` + `lib/a11y.ts` `judgeReadingOrder`.
private func judgeIosReadingOrder(_ items: [A11yStop], titleLabel: String, rtl: Bool) -> (titleFirst: Bool, violations: Int, order: [String]) {
  let byTop = items.sorted { ($0.frame.y, $0.frame.x) < ($1.frame.y, $1.frame.x) }
  var rows: [[A11yStop]] = []
  for it in byTop {
    if !rows.isEmpty {
      let head = rows[rows.count - 1][0]
      if verticalOverlap(head.frame, it.frame) >= 0.5 {
        rows[rows.count - 1].append(it)
        continue
      }
    }
    rows.append([it])
  }
  var ordered: [A11yStop] = []
  for r in rows {
    let sortedRow = r.sorted { rtl ? ($0.frame.x > $1.frame.x) : ($0.frame.x < $1.frame.x) }
    ordered.append(contentsOf: sortedRow)
  }
  guard let titleAt = ordered.firstIndex(where: { $0.label == titleLabel }) else {
    return (false, 1, ordered.map { $0.label })
  }
  let title = ordered[titleAt].frame
  var titleFirst = true
  for i in 0..<titleAt {
    let s = ordered[i].frame
    let content = s.y >= title.maxY - 2.0
    if content || !followsInOrder(s, title, rtl: rtl) {
      titleFirst = false
      break
    }
  }
  var violations = 0
  for i in 0..<(ordered.count - 1) {
    let a = ordered[i].frame
    let b = ordered[i + 1].frame
    if followsInOrder(a, b, rtl: rtl) { continue }
    if i == titleAt && verticalOverlap(a, b) < 0.5 && b.midY < a.midY { continue }
    violations += 1
  }
  return (titleFirst, violations, ordered.map { $0.label })
}

private func resolvedBarButtonA11yFrame(containerWindowFrame: Rect2D, childSize: (Double, Double), singleLeaf: Bool) -> (a11yFrame: Rect2D, visualContentFrame: Rect2D) {
  let visualOriginX = containerWindowFrame.midX - childSize.0 * 0.5
  let visualOriginY = containerWindowFrame.midY - childSize.1 * 0.5
  let visualFrame = Rect2D(x: visualOriginX, y: visualOriginY, w: childSize.0, h: childSize.1)
  #if MUTANT_185 || MUTANT_185_BAR
  return (visualFrame, visualFrame)
  #else
  let overflowsVertically = visualFrame.minY < containerWindowFrame.minY - 0.5 || visualFrame.maxY > containerWindowFrame.maxY + 0.5
  let a11yFrame = (singleLeaf && overflowsVertically) ? containerWindowFrame : visualFrame
  return (a11yFrame, visualFrame)
  #endif
}

private func testIssue185BarContainerAndLargeTitleOrder() {
  for rtl in [false, true] {
    let dir = rtl ? "RTL" : "LTR"
    let notifContainer = Rect2D(x: rtl ? 20 : 307, y: 24, w: 48, h: 36)
    let resolved = resolvedBarButtonA11yFrame(containerWindowFrame: notifContainer, childSize: (48, 48), singleLeaf: true)

    // Visual centering & 48x48 hit area preserved; a11y frame strictly clamped to nav bar slot (y=24 >= 20, never y=18).
    checkNear(resolved.visualContentFrame.midY, 42.0, "#185 (\(dir)) bell icon stays visually centered at y=42 inside 44pt platter")
    check(resolved.visualContentFrame.contains(x: notifContainer.midX, y: 19.0), "#185 (\(dir)) full 48x48 hit usability preserved")
    check(resolved.a11yFrame.minY >= 24.0, "#185 (\(dir)) Notifications a11y frame must not protrude above nav bar slot (got y=\(resolved.a11yFrame.minY))")
    checkEqual(resolved.a11yFrame, notifContainer, "#185 (\(dir)) Notifications a11y frame clamps to container bounds")

    // Multi-leaf center slot (Segment A + Segment B, 36pt tall) is NOT collapsed or altered.
    let segContainer = Rect2D(x: 110, y: 24, w: 155, h: 36)
    let segResolved = resolvedBarButtonA11yFrame(containerWindowFrame: segContainer, childSize: (155, 36), singleLeaf: false)
    checkEqual(segResolved.a11yFrame, segContainer, "#185 (\(dir)) multi-leaf headerCenter stays untouched")

    // Large-title scroll inset (DirectScreenView.configureScrollView -> adjustedContentInset.top = 126pt).
    #if MUTANT_185 || MUTANT_185_INSET
    let adjustedTop = 0.0
    #else
    let adjustedTop = 126.0
    #endif

    let backFrame = Rect2D(x: rtl ? 295 : 0, y: 40, w: 80, h: 44)
    let titleFrame = Rect2D(x: 94, y: 40, w: 188, h: 44)
    let stops: [A11yStop] = [
      A11yStop(label: "Back", frame: backFrame),
      A11yStop(label: "Native screens", frame: titleFrame),
      A11yStop(label: "Notifications", frame: resolved.a11yFrame),
      A11yStop(label: "Each page below...", frame: Rect2D(x: 16, y: adjustedTop + 16, w: 343, h: 34)),
      A11yStop(label: "Push eight...", frame: Rect2D(x: 16, y: adjustedTop + 62, w: 343, h: 48)),
    ]
    let verdict = judgeIosReadingOrder(stops, titleLabel: "Native screens", rtl: rtl)
    check(verdict.titleFirst, "#185 (\(dir)) screens-menu must satisfy titleFirst=true (order=\(verdict.order))")
    checkEqual(verdict.violations, 0, "#185 (\(dir)) screens-menu must have 0 order violations")
    checkEqual(
      Array(verdict.order.prefix(3)),
      ["Back", "Native screens", "Notifications"],
      "#185 (\(dir)) reading order visits Back -> Native screens -> Notifications"
    )
  }
}

// =============================================================================
// 7. #188 (W2-P0-01): NavigationStore cold-launch willEnterForeground state preservation
// =============================================================================

private final class SimNavigationStore {
  var stateJsonOnDisk: String?
  var enteredBackgroundInProcess = false
  var handedOver = false
  var latest: String?

  init(persistedFromPreviousProcess: String?) {
    self.stateJsonOnDisk = persistedFromPreviousProcess
  }

  func persist() {
    enteredBackgroundInProcess = true
    if let latest {
      stateJsonOnDisk = latest
    } else {
      stateJsonOnDisk = nil
    }
  }

  func clear() {
    #if !MUTANT_188
    guard enteredBackgroundInProcess || handedOver else { return }
    enteredBackgroundInProcess = false
    #endif
    stateJsonOnDisk = nil
  }

  func takeRestored(launchedInBackground: Bool) -> String? {
    if handedOver || launchedInBackground { return nil }
    handedOver = true
    return stateJsonOnDisk
  }

  func finish() {
    stateJsonOnDisk = nil
  }
}

private func testIssue188ColdLaunchWillEnterForegroundPreservesState() {
  // Scenario A: iOS 27 UIScene cold launch posts willEnterForeground before JS calls takeRestored().
  let storeA = SimNavigationStore(persistedFromPreviousProcess: "{\"route\":\"/settings\"}")
  storeA.clear() // cold launch willEnterForegroundNotification
  checkEqual(storeA.stateJsonOnDisk, "{\"route\":\"/settings\"}", "#188 cold launch willEnterForeground must preserve state.json")
  let restoredA = storeA.takeRestored(launchedInBackground: false)
  checkEqual(restoredA, "{\"route\":\"/settings\"}", "#188 takeRestored() must receive persisted state after cold-launch willEnterForeground")
  storeA.finish()
  checkEqual(storeA.stateJsonOnDisk, nil, "#188 finish() clears consumed state.json")

  // Scenario B: In-process background -> foreground must clear state.json so foreground crashes restore nothing.
  storeA.latest = "{\"route\":\"/feed\"}"
  storeA.persist() // didEnterBackgroundNotification
  checkEqual(storeA.stateJsonOnDisk, "{\"route\":\"/feed\"}", "#188 persist() writes state.json on background")
  storeA.clear() // in-process willEnterForegroundNotification
  checkEqual(storeA.stateJsonOnDisk, nil, "#188 in-process background -> foreground must clear state.json")

  // Scenario C: Silent background launch -> user later brings app to foreground -> takeRestored() still succeeds.
  let storeB = SimNavigationStore(persistedFromPreviousProcess: "{\"route\":\"/chat\"}")
  checkEqual(storeB.takeRestored(launchedInBackground: true), nil, "#188 background launch hands nothing over")
  storeB.clear() // user opens app from background launch
  checkEqual(storeB.takeRestored(launchedInBackground: false), "{\"route\":\"/chat\"}", "#188 foreground after background launch still restores state.json")
}

// =============================================================================
// 8. #191 (W2-P0-04): DirectStackView.flushStack transition serialization
// =============================================================================

private final class SimTransitionCoordinator {
  var completions: [(Bool) -> Void] = []
  func animate(completion: @escaping (Bool) -> Void) {
    completions.append(completion)
  }
  func finish(isCancelled: Bool) {
    let pending = completions
    completions.removeAll()
    for cb in pending { cb(isCancelled) }
  }
}

private final class SimDirectStack {
  var desiredIds: [Int32] = []
  var activeViewControllers: [Int32] = []
  var activeCoordinator: SimTransitionCoordinator? = nil
  var isTransitioningStack = false
  var pendingStackFlush = false
  var awaitingCoordinatorCompletion = false
  var isApplyingStackMutation = false
  var transitionEpoch: UInt64 = 0
  var mutationWhileActiveCoordinatorCount = 0
  var syncDidShowOnPush = false
  var offWindowNoCoordinator = false

  private func mutateNavController(nextIds: [Int32], animated: Bool) {
    if activeCoordinator != nil {
      mutationWhileActiveCoordinatorCount += 1
    }
    activeViewControllers = nextIds
    if syncDidShowOnPush || !animated {
      didShow(topId: nextIds.last ?? 0)
    } else if !offWindowNoCoordinator {
      activeCoordinator = SimTransitionCoordinator()
    }
  }

  func finishActiveTransition(isCancelled: Bool) {
    guard let coord = activeCoordinator else { return }
    if !isCancelled {
      didShow(topId: activeViewControllers.last ?? 0)
    }
    activeCoordinator = nil
    coord.finish(isCancelled: isCancelled)
  }

  private func schedulePendingFlush(_ coordinator: SimTransitionCoordinator) {
    guard !awaitingCoordinatorCompletion else { return }
    awaitingCoordinatorCompletion = true
    let capturedEpoch = transitionEpoch
    coordinator.animate { [weak self] _ in
      guard let self, self.transitionEpoch == capturedEpoch else { return }
      self.awaitingCoordinatorCompletion = false
      self.isTransitioningStack = false
      if self.pendingStackFlush {
        self.pendingStackFlush = false
        self.flushStack()
      }
    }
  }

  func flushStack() {
    for _ in 0..<4 {
      #if !MUTANT_191
      if isTransitioningStack || activeCoordinator != nil {
        pendingStackFlush = true
        if let coord = activeCoordinator {
          schedulePendingFlush(coord)
        }
        return
      }
      #endif

      if activeViewControllers != desiredIds {
        isApplyingStackMutation = true
        transitionEpoch &+= 1
        isTransitioningStack = true
        mutateNavController(nextIds: desiredIds, animated: true)
        #if MUTANT_191
        // Mutant bug: unconditionally sets isTransitioningStack = true AFTER push, wedging off-window/sync didShow.
        isTransitioningStack = true
        #endif
        isApplyingStackMutation = false
        if isTransitioningStack && activeCoordinator == nil {
          isTransitioningStack = false
        }
      }

      if !isTransitioningStack && activeCoordinator == nil && pendingStackFlush {
        pendingStackFlush = false
        continue
      }
      break
    }
  }

  func didShow(topId _: Int32) {
    isTransitioningStack = false
    awaitingCoordinatorCompletion = false
    if pendingStackFlush && !isApplyingStackMutation && activeCoordinator == nil {
      pendingStackFlush = false
      flushStack()
    }
  }
}

private func testIssue191FlushStackTransitionSerialization() {
  // Scenario A: Active animated transition serializes rapid flushStack() calls and converges on finish.
  let stack = SimDirectStack()
  stack.desiredIds = [1, 2]
  stack.flushStack()
  check(stack.activeCoordinator != nil, "#191 on-window animated push creates active coordinator")
  stack.desiredIds = [1, 2, 3]
  stack.flushStack()
  stack.desiredIds = [1, 2, 3, 4]
  stack.flushStack()
  checkEqual(stack.mutationWhileActiveCoordinatorCount, 0, "#191 zero navController mutations permitted mid-transition")
  checkEqual(stack.activeViewControllers, [1, 2], "#191 stack waits for active transition before applying [1,2,3,4]")
  stack.finishActiveTransition(isCancelled: false)
  stack.finishActiveTransition(isCancelled: false)
  checkEqual(stack.activeViewControllers, [1, 2, 3, 4], "#191 pendingStackFlush converges to latest desired stack")
  check(!stack.isTransitioningStack, "#191 isTransitioningStack clears after convergence")

  // Scenario B: Synchronous didShow during off-window push must not wedge isTransitioningStack.
  let syncStack = SimDirectStack()
  syncStack.syncDidShowOnPush = true
  syncStack.desiredIds = [10, 20]
  syncStack.flushStack()
  check(!syncStack.isTransitioningStack, "#191 synchronous didShow must leave isTransitioningStack == false")
  syncStack.desiredIds = [10, 20, 30]
  syncStack.flushStack()
  checkEqual(syncStack.activeViewControllers, [10, 20, 30], "#191 subsequent flush runs cleanly after synchronous didShow")

  // Scenario C: Nil-coordinator fallback after push must clear isTransitioningStack.
  let offWindowStack = SimDirectStack()
  offWindowStack.offWindowNoCoordinator = true
  offWindowStack.desiredIds = [100]
  offWindowStack.flushStack()
  check(!offWindowStack.isTransitioningStack, "#191 nil transitionCoordinator fallback clears isTransitioningStack")

  // Scenario D: Cancelled interactive swipe-back (isCancelled=true, no didShow) drains pendingStackFlush.
  let swipeStack = SimDirectStack()
  swipeStack.desiredIds = [1, 2]
  swipeStack.flushStack()
  swipeStack.finishActiveTransition(isCancelled: false)
  swipeStack.activeCoordinator = SimTransitionCoordinator()
  swipeStack.desiredIds = [1, 2, 3]
  swipeStack.flushStack()
  checkEqual(swipeStack.mutationWhileActiveCoordinatorCount, 0, "#191 active swipe-back blocks mid-gesture mutation")
  swipeStack.finishActiveTransition(isCancelled: true)
  swipeStack.finishActiveTransition(isCancelled: false)
  checkEqual(swipeStack.activeViewControllers, [1, 2, 3], "#191 cancelled swipe-back drains pendingStackFlush")
}

// =============================================================================
// 9 & 10. #197 (W2-P1-04) & #198 (W2-P1-05): Header cache, slot reuse & subtitle
// =============================================================================

private struct SimAppearanceKey: Hashable {
  let translucent: Bool
  let hideShadow: Bool
  let hasBackground: Bool
  let bgColorArgb: Int32
}

private final class SimBarAppearance {
  let key: SimAppearanceKey
  init(key: SimAppearanceKey) { self.key = key }
}

private final class SimBarButtonItem {
  var customView: AnyObject?
  var imageId: Int?
  var alwaysOriginalImage = false
  var transitionIdentifier: String?
  var isEnabled = true
  var isAccessibilityElement = false
  var accessibilityLabel: String?
  var accessibilityHint: String?
  var accessibilityValue: String?
  var accessibilityIdentifier: String?
  var accessibilityTraits: [String] = []
  var realizedViewIsA11yElement = false
  var realizedViewLabel: String?
  var realizedViewTraits: [String] = []
  var action: (() -> Void)?

  init(customView: AnyObject? = nil, imageId: Int? = nil, alwaysOriginal: Bool = false) {
    self.customView = customView
    self.imageId = imageId
    self.alwaysOriginalImage = alwaysOriginal
  }
}

private final class SimTitleStackView {
  var title: String
  var subtitle: String
  init(title: String, subtitle: String) {
    self.title = title
    self.subtitle = subtitle
  }
}

private final class SimNavigationItem {
  var title: String? { didSet { titleSetCount += 1 } }
  var subtitle: String? { didSet { subtitleSetCount += 1 } }
  var titleView: AnyObject? { didSet { titleViewSetCount += 1 } }
  var standardAppearance: SimBarAppearance? { didSet { appearanceSetCount += 1 } }
  var scrollEdgeAppearance: SimBarAppearance?
  var leftBarButtonItems: [SimBarButtonItem]? { didSet { itemsSetCount += 1 } }
  var rightBarButtonItems: [SimBarButtonItem]? { didSet { itemsSetCount += 1 } }

  var titleSetCount = 0
  var subtitleSetCount = 0
  var titleViewSetCount = 0
  var appearanceSetCount = 0
  var itemsSetCount = 0
}

private enum SimTitleViewMode: Equatable {
  case none
  case customSlot(ObjectIdentifier)
  case stackedSubtitle(title: String, subtitle: String)
}

private final class SimHeaderView {
  static var appearanceCache: [SimAppearanceKey: SimBarAppearance] = [:]
  static var appearanceAllocCount = 0

  var titleText: String?
  var subtitleText: String?
  var translucent = false
  var hideShadow = false
  var hasBg = false
  var bgArgb: Int32 = 0
  var leftItems: [SimBarButtonItem] = []
  var rightItems: [SimBarButtonItem] = []
  var customTitleSlot: AnyObject? = nil
  var currentTitleViewMode: SimTitleViewMode = .none
  var stackedTitleView: SimTitleStackView? = nil

  private static func itemsEqual(_ a: [SimBarButtonItem]?, _ b: [SimBarButtonItem]?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case (let l?, let r?):
      guard l.count == r.count else { return false }
      for i in 0..<l.count where l[i] !== r[i] { return false }
      return true
    default: return false
    }
  }

  func apply(to item: SimNavigationItem, supportsNativeSubtitle: Bool) {
    let key = SimAppearanceKey(translucent: translucent, hideShadow: hideShadow, hasBackground: hasBg, bgColorArgb: bgArgb)
    #if MUTANT_197
    let app = SimBarAppearance(key: key)
    Self.appearanceAllocCount += 1
    item.standardAppearance = app
    item.scrollEdgeAppearance = app
    item.leftBarButtonItems = leftItems.isEmpty ? nil : leftItems
    item.rightBarButtonItems = rightItems.isEmpty ? nil : rightItems
    #else
    let app: SimBarAppearance
    if let cached = Self.appearanceCache[key] {
      app = cached
    } else {
      let created = SimBarAppearance(key: key)
      Self.appearanceAllocCount += 1
      Self.appearanceCache[key] = created
      app = created
    }
    if item.standardAppearance !== app { item.standardAppearance = app }
    if item.scrollEdgeAppearance !== app { item.scrollEdgeAppearance = app }
    let nextLeft: [SimBarButtonItem]? = leftItems.isEmpty ? nil : leftItems
    if !Self.itemsEqual(item.leftBarButtonItems, nextLeft) { item.leftBarButtonItems = nextLeft }
    let nextRight: [SimBarButtonItem]? = rightItems.isEmpty ? nil : rightItems
    if !Self.itemsEqual(item.rightBarButtonItems, nextRight) { item.rightBarButtonItems = nextRight }
    #endif

    #if MUTANT_198
    if item.title != titleText { item.title = titleText }
    if item.titleView !== customTitleSlot { item.titleView = customTitleSlot }
    #else
    let trimmedTitle = (titleText?.isEmpty == false) ? titleText : nil
    let trimmedSub = (subtitleText?.isEmpty == false) ? subtitleText : nil
    if let slot = customTitleSlot {
      if item.title != titleText { item.title = titleText }
      if supportsNativeSubtitle, item.subtitle != nil { item.subtitle = nil }
      let nextMode = SimTitleViewMode.customSlot(ObjectIdentifier(slot))
      if currentTitleViewMode != nextMode || item.titleView !== slot {
        item.titleView = slot
        currentTitleViewMode = nextMode
      }
    } else if supportsNativeSubtitle {
      let effectiveTitle = (trimmedTitle == nil && trimmedSub != nil) ? trimmedSub : titleText
      let effectiveSub = (trimmedTitle == nil && trimmedSub != nil) ? nil : trimmedSub
      if item.title != effectiveTitle { item.title = effectiveTitle }
      if item.subtitle != effectiveSub { item.subtitle = effectiveSub }
      if currentTitleViewMode != .none || item.titleView != nil {
        item.titleView = nil
        currentTitleViewMode = .none
      }
    } else if let t = trimmedTitle, let s = trimmedSub {
      if item.title != t { item.title = t }
      let nextMode = SimTitleViewMode.stackedSubtitle(title: t, subtitle: s)
      let stack: SimTitleStackView
      if let existing = stackedTitleView {
        existing.title = t
        existing.subtitle = s
        stack = existing
      } else {
        stack = SimTitleStackView(title: t, subtitle: s)
        stackedTitleView = stack
      }
      if currentTitleViewMode != nextMode || item.titleView !== stack {
        if item.titleView !== stack { item.titleView = stack }
        currentTitleViewMode = nextMode
      }
    } else {
      let effectiveTitle = trimmedTitle ?? trimmedSub ?? titleText
      if item.title != effectiveTitle { item.title = effectiveTitle }
      if currentTitleViewMode != .none || item.titleView != nil {
        item.titleView = nil
        currentTitleViewMode = .none
      }
    }
    #endif
  }
}

private final class SimHeaderSlotLayout {
  var usesFixedBarConstraints: Bool
  var usesTamicAdaptor: Bool
  var contentSize: (Double, Double) = (0, 0)
  var clampedHeight: Double = 0
  var navBarSetNeedsLayoutCount = 0
  var invalidateIntrinsicCount = 0

  init() {
    #if MUTANT_197 || MUTANT_197_HEADER_SLOT
    usesFixedBarConstraints = false
    usesTamicAdaptor = true
    #else
    usesFixedBarConstraints = true
    usesTamicAdaptor = false
    #endif
  }

  func directDidUpdateLayout(width: Double, height: Double, attachedToNavBar: Bool) {
    let prev = contentSize
    let changed = abs(prev.0 - width) > 0.5 || abs(prev.1 - height) > 0.5
    if prev != (width, height) {
      contentSize = (width, height)
      if usesFixedBarConstraints {
        clampedHeight = min(height, 36.0)
      } else {
        clampedHeight = height
        #if MUTANT_197
        invalidateIntrinsicCount += 1
        #endif
      }
    }
    #if !MUTANT_197
    guard changed else { return }
    #endif
    #if MUTANT_197_HEADER_SLOT
    navBarSetNeedsLayoutCount += 1
    #else
    if attachedToNavBar {
      navBarSetNeedsLayoutCount += 1
    }
    #endif
  }
}

private final class SimHeaderSlotButtonResolver {
  static var imageCache: [Int: Int] = [:]
  static var renderCount = 0

  var slotKind: Int32
  var slotSize: (Double, Double) = (0, 0)
  var leafSize: (Double, Double) = (20, 20)
  var pressableHasChrome = false
  var childCount = 1
  var pressableTag: Int32 = 101
  var pressableClickable = true
  var leafKind: Int32 = 1 // 1=DirectView shape, 2=DirectTextView glyph
  var leafBgArgb: Int32 = Int32(bitPattern: 0xFF000000)
  var label: String? = "Notifications"
  var hint: String? = "Opens notifications"
  var value: String? = nil
  var identifier: String? = "header-bell"
  var traits: [String] = ["button"]
  var enabled = true
  var visualDirty = true
  var nativeItem: SimBarButtonItem? = nil
  var containerItem: SimBarButtonItem? = nil
  var activeUsesNativeImageItem = false
  var activeUsesTamicAdaptor = false
  var activeBarHeight: Double = 0
  var activeImageSize: (Double, Double) = (0, 0)
  var activeImageId: Int = 0
  var syntheticTaps: [Int32] = []
  private let containerSentinel = NSObject()

  init(slotKind: Int32) { self.slotKind = slotKind }

  private func applyA11y(to item: SimBarButtonItem) {
    item.isEnabled = enabled
    item.isAccessibilityElement = true
    item.accessibilityLabel = label
    item.accessibilityHint = hint
    item.accessibilityValue = value
    item.accessibilityIdentifier = identifier
    item.accessibilityTraits = traits.isEmpty ? ["button"] : traits
    #if !MUTANT_197_NATIVE_BAR_ITEM
    let stableKey = identifier ?? label ?? "compact"
    item.transitionIdentifier = "svelte.bar.\(slotKind).\(stableKey)"
    #endif
  }

  func syncNativeBarItemAccessibility() {
    guard let item = nativeItem, item.customView == nil else { return }
    #if !MUTANT_197_NATIVE_BAR_ITEM
    item.realizedViewIsA11yElement = true
    item.realizedViewLabel = item.accessibilityLabel
    item.realizedViewTraits = item.accessibilityTraits
    #endif
  }

  func resolveBarItem() -> SimBarButtonItem {
    #if MUTANT_197_HEADER_SLOT
    activeUsesNativeImageItem = false
    activeUsesTamicAdaptor = true
    activeBarHeight = slotSize.1
    if let existing = containerItem { return existing }
    let created = SimBarButtonItem(customView: containerSentinel)
    containerItem = created
    return created
    #else
    let compactEligible = (slotKind == 0 || slotKind == 2)
      && slotSize.0 > 0.5 && slotSize.1 > 0.5
      && slotSize.0 <= 56 && slotSize.1 <= 56
      && childCount == 1 && pressableClickable
      && (leafKind == 1 || leafKind == 2)
    if compactEligible {
      activeUsesNativeImageItem = true
      activeUsesTamicAdaptor = false
      activeBarHeight = min(slotSize.1, 36.0)
      let renderLeafOnly = !pressableHasChrome
      let imgW = renderLeafOnly ? min(36.0, max(20.0, ceil(leafSize.0))) : ceil(slotSize.0)
      let imgH = renderLeafOnly ? min(36.0, max(20.0, ceil(leafSize.1))) : activeBarHeight
      activeImageSize = (imgW, imgH)
      let needsRender = visualDirty || nativeItem == nil
      if needsRender {
        visualDirty = false
        var h = Hasher()
        h.combine(renderLeafOnly)
        h.combine(Int(imgW))
        h.combine(Int(imgH))
        h.combine(leafKind)
        h.combine(leafBgArgb)
        let key = h.finalize()
        if let cached = Self.imageCache[key] {
          activeImageId = cached
        } else {
          Self.renderCount += 1
          let id = Self.renderCount
          Self.imageCache[key] = id
          activeImageId = id
        }
      }
      if let existing = nativeItem {
        if needsRender {
          existing.imageId = activeImageId
          applyA11y(to: existing)
        }
        return existing
      }
      #if MUTANT_197_NATIVE_BAR_ITEM
      // Round-2 regression: wrapping compact button in UIBarButtonItem(customView:) triggers iOS 27
      // NavigationBarPlatterRepresentable + SwiftUI ViewGraphRootValueUpdater.render hitches.
      let created = SimBarButtonItem(customView: NSObject(), imageId: nil, alwaysOriginal: false)
      #else
      let created = SimBarButtonItem(customView: nil, imageId: activeImageId, alwaysOriginal: true)
      #endif
      applyA11y(to: created)
      created.action = { [weak self] in
        self?.tapNativeBarItem()
      }
      nativeItem = created
      return created
    }
    visualDirty = false
    activeUsesNativeImageItem = false
    activeUsesTamicAdaptor = (slotKind == 1)
    activeBarHeight = (slotKind == 0 || slotKind == 2) ? min(slotSize.1, 36.0) : slotSize.1
    if let existing = containerItem { return existing }
    let created = SimBarButtonItem(customView: containerSentinel)
    containerItem = created
    return created
    #endif
  }

  func tapNativeBarItem() {
    guard activeUsesNativeImageItem && enabled else { return }
    syntheticTaps.append(pressableTag)
  }
}

private final class SimChromeBatchScheduler {
  var inTransaction = false
  var dirty = false
  var applyCount = 0
  var lastPropsHash = 0

  func markDirty() {
    #if MUTANT_197_HEADER_SLOT
    applyCount += 1
    #else
    if inTransaction {
      dirty = true
    } else {
      applyCount += 1
    }
    #endif
  }

  func applyHeaderProps(propsHash: Int) {
    let changed = (propsHash != lastPropsHash)
    if changed {
      lastPropsHash = propsHash
      markDirty()
    } else {
      #if MUTANT_197_HEADER_SLOT
      applyCount += 1
      #endif
    }
  }

  func flushEndOfCommit() {
    if dirty {
      dirty = false
      applyCount += 1
    }
  }
}

private func testIssue197HeaderAppearanceCacheAndBarItemReuse() {
  SimHeaderView.appearanceCache.removeAll()
  SimHeaderView.appearanceAllocCount = 0

  let rightBtn = SimBarButtonItem()
  let hdr1 = SimHeaderView()
  hdr1.titleText = "Inbox"
  hdr1.translucent = false
  hdr1.hideShadow = true
  hdr1.hasBg = true
  hdr1.bgArgb = Int32(bitPattern: 0xFF112233)
  hdr1.rightItems = [rightBtn]

  let hdr2 = SimHeaderView()
  hdr2.titleText = "Thread"
  hdr2.translucent = false
  hdr2.hideShadow = true
  hdr2.hasBg = true
  hdr2.bgArgb = Int32(bitPattern: 0xFF112233)

  let item1 = SimNavigationItem()
  let item2 = SimNavigationItem()
  hdr1.apply(to: item1, supportsNativeSubtitle: true)
  hdr2.apply(to: item2, supportsNativeSubtitle: true)

  check(item1.standardAppearance === item2.standardAppearance, "#197 matching headers share cached UINavigationBarAppearance")
  checkEqual(SimHeaderView.appearanceAllocCount, 1, "#197 second header allocates 0 new UINavigationBarAppearance instances")

  let prevAppearanceSets = item1.appearanceSetCount
  let prevItemSets = item1.itemsSetCount
  let prevTitleViewSets = item1.titleViewSetCount
  hdr1.apply(to: item1, supportsNativeSubtitle: true)
  checkEqual(item1.appearanceSetCount, prevAppearanceSets, "#197 unchanged appearance skips setter")
  checkEqual(item1.itemsSetCount, prevItemSets, "#197 unchanged barButtonItems skip setter")
  checkEqual(item1.titleViewSetCount, prevTitleViewSets, "#197 unchanged titleView skips setter")

  let slot = SimHeaderSlotLayout()
  check(slot.usesFixedBarConstraints && !slot.usesTamicAdaptor, "#197 left/right header slots use fixed Auto Layout constraints without _UITAMICAdaptorView")
  slot.directDidUpdateLayout(width: 48, height: 48, attachedToNavBar: false)
  checkNear(slot.clampedHeight, 36.0, "#197 48pt header button clamps Auto Layout height to 36pt nav bar slot")
  checkEqual(slot.navBarSetNeedsLayoutCount, 0, "#197 off-stack header slot skips navigationBar.setNeedsLayout()")
  slot.directDidUpdateLayout(width: 48, height: 48, attachedToNavBar: true)
  slot.directDidUpdateLayout(width: 48, height: 48, attachedToNavBar: true)
  checkEqual(slot.navBarSetNeedsLayoutCount, 0, "#197 unchanged slot layout skips navigationBar.setNeedsLayout()")
  checkEqual(slot.invalidateIntrinsicCount, 0, "#197 fixed-constraint header slot skips intrinsic size thrashing")

  // Single-flush chrome batching inside one mount transaction + no-op reportBarMetrics echo
  let batch = SimChromeBatchScheduler()
  batch.inTransaction = true
  batch.markDirty()                    // registerHeader
  batch.markDirty()                    // addSlot
  batch.applyHeaderProps(propsHash: 1) // applyHeaderProps
  batch.markDirty()                    // directDidUpdateLayout 0x0 -> 48x48
  checkEqual(batch.applyCount, 0, "#197 mid-transaction chrome mutations defer until OP_END")
  batch.flushEndOfCommit()
  batch.inTransaction = false
  checkEqual(batch.applyCount, 1, "#197 entire header+slot mount flushes UINavigationItem exactly once")
  batch.applyHeaderProps(propsHash: 1) // unchanged reportBarMetrics echo
  checkEqual(batch.applyCount, 1, "#197 unchanged applyHeaderProps performs 0 redundant chrome flushes")

  // Native customView-free UIBarButtonItem(image:) fast path across 8 pushed screens (`header-8` bell button)
  SimHeaderSlotButtonResolver.imageCache.removeAll()
  SimHeaderSlotButtonResolver.renderCount = 0
  var lastBellSlot: SimHeaderSlotButtonResolver? = nil
  for depth in 1...8 {
    let bellSlot = SimHeaderSlotButtonResolver(slotKind: 2)
    bellSlot.slotSize = (48, 48)
    bellSlot.leafSize = (20, 20)
    bellSlot.pressableTag = Int32(200 + depth)
    let resolved = bellSlot.resolveBarItem()
    check(bellSlot.activeUsesNativeImageItem, "#197 depth \(depth) compact bell promotes to native UIBarButtonItem(image:)")
    check(resolved.customView == nil, "#197 depth \(depth) native bar item has customView == nil (avoids iOS 27 SwiftUI platter host)")
    check(resolved.imageId != nil && resolved.alwaysOriginalImage, "#197 depth \(depth) native bar item carries alwaysOriginal UIImage")
    check(!bellSlot.activeUsesTamicAdaptor, "#197 depth \(depth) native bar item avoids _UITAMICAdaptorView")
    checkNear(bellSlot.activeImageSize.0, 20.0, "#197 depth \(depth) transparent pressable crops icon tightly to 20pt width")
    checkNear(bellSlot.activeImageSize.1, 20.0, "#197 depth \(depth) transparent pressable crops icon tightly to 20pt height")
    check(resolved.isAccessibilityElement, "#197 depth \(depth) native bar item preserves isAccessibilityElement")
    checkEqual(resolved.accessibilityLabel, "Notifications", "#197 depth \(depth) native bar item preserves accessibilityLabel")
    checkEqual(resolved.accessibilityIdentifier, "header-bell", "#197 depth \(depth) native bar item preserves accessibilityIdentifier")
    checkEqual(resolved.accessibilityHint, "Opens notifications", "#197 depth \(depth) native bar item preserves accessibilityHint")
    checkEqual(resolved.accessibilityTraits, ["button"], "#197 depth \(depth) native bar item preserves button trait")
    checkEqual(resolved.transitionIdentifier, "svelte.bar.2.header-bell", "#197 depth \(depth) sets stable iOS 26+ UIBarButtonItem.identifier across pushed screens")
    bellSlot.syncNativeBarItemAccessibility()
    check(resolved.realizedViewIsA11yElement && resolved.realizedViewLabel == "Notifications" && resolved.realizedViewTraits == ["button"], "#197 depth \(depth) syncs native bar item a11y onto realized UIKit bar button view")
    lastBellSlot = bellSlot
  }
  checkEqual(SimHeaderSlotButtonResolver.renderCount, 1, "#197 8 pushed header-8 screens render bell bitmap once and hit cache 7x")
  if let bell = lastBellSlot {
    let prevBarItem = bell.resolveBarItem()
    let prevImageId = prevBarItem.imageId
    prevBarItem.action?()
    checkEqual(bell.syntheticTaps, [208], "#197 native UIBarButtonItem action dispatches synthetic tap to Pressable tag")
    // Dark Mode flip updates item.image in-place while reusing exact same UIBarButtonItem
    bell.leafBgArgb = Int32(bitPattern: 0xFFFFFFFF)
    bell.visualDirty = true
    let nextBarItem = bell.resolveBarItem()
    check(prevBarItem === nextBarItem, "#197 Dark Mode tint update reuses exact UIBarButtonItem instance")
    check(nextBarItem.customView == nil, "#197 Dark Mode update keeps customView == nil")
    check(nextBarItem.imageId != prevImageId, "#197 Dark Mode update swaps item.image in-place")
    checkEqual(SimHeaderSlotButtonResolver.renderCount, 2, "#197 Dark Mode tint change renders updated bitmap")
    // Disabled state blocks tap and propagates to item.isEnabled
    bell.enabled = false
    bell.visualDirty = true
    _ = bell.resolveBarItem()
    check(!nextBarItem.isEnabled, "#197 disabled state propagates to UIBarButtonItem.isEnabled")
    nextBarItem.action?()
    checkEqual(bell.syntheticTaps, [208], "#197 disabled native UIBarButtonItem ignores taps")
  }

  // Wide text button ("Modal", 75x48) and center segmented control stay on DirectBarContainerView
  let modalSlot = SimHeaderSlotButtonResolver(slotKind: 2)
  modalSlot.slotSize = (75, 48)
  let modalItem = modalSlot.resolveBarItem()
  check(!modalSlot.activeUsesNativeImageItem && modalItem.customView != nil, "#197 wide Modal button keeps DirectBarContainerView for ios-parity")
  check(!modalSlot.activeUsesTamicAdaptor, "#197 wide Modal button still uses fixed 36pt constraints without _UITAMICAdaptorView")
  checkNear(modalSlot.activeBarHeight, 36.0, "#197 wide Modal button clamps height to 36pt")

  let centerSlot = SimHeaderSlotButtonResolver(slotKind: 1)
  centerSlot.slotSize = (279, 38)
  centerSlot.childCount = 2
  let centerItem = centerSlot.resolveBarItem()
  check(!centerSlot.activeUsesNativeImageItem && centerItem.customView != nil && centerSlot.activeUsesTamicAdaptor, "#197 center titleView slot preserves shrinkable bar container")
}

private func testIssue198HeaderSubtitleAppliedAndCleared() {
  // Path A: iOS 26+ native UINavigationItem.subtitle
  let hdrNative = SimHeaderView()
  let itemNative = SimNavigationItem()
  hdrNative.titleText = "Account"
  hdrNative.subtitleText = "2 devices signed in"
  hdrNative.apply(to: itemNative, supportsNativeSubtitle: true)
  checkEqual(itemNative.title, "Account", "#198 iOS 26+ title applied")
  checkEqual(itemNative.subtitle, "2 devices signed in", "#198 iOS 26+ native item.subtitle applied")
  check(itemNative.titleView == nil, "#198 iOS 26+ uses native subtitle instead of titleView")

  // Clear subtitle -> clears item.subtitle
  hdrNative.subtitleText = nil
  hdrNative.apply(to: itemNative, supportsNativeSubtitle: true)
  checkEqual(itemNative.subtitle, nil, "#198 clearing subtitle clears item.subtitle")

  // Subtitle alone mirrors Android (promoted to title)
  hdrNative.titleText = nil
  hdrNative.subtitleText = "Only subtitle"
  hdrNative.apply(to: itemNative, supportsNativeSubtitle: true)
  checkEqual(itemNative.title, "Only subtitle", "#198 subtitle-only promotes to title on iOS 26+")
  checkEqual(itemNative.subtitle, nil, "#198 subtitle-only clears sub-line")

  // Path B: iOS 16.4-25 stacked titleView fallback
  let hdrFallback = SimHeaderView()
  let itemFallback = SimNavigationItem()
  hdrFallback.titleText = "Account"
  hdrFallback.subtitleText = "Offline"
  hdrFallback.apply(to: itemFallback, supportsNativeSubtitle: false)
  let stacked = itemFallback.titleView as? SimTitleStackView
  check(stacked != nil, "#198 iOS <26 installs stacked titleView for title+subtitle")
  checkEqual(stacked?.title, "Account", "#198 stacked titleView carries title")
  checkEqual(stacked?.subtitle, "Offline", "#198 stacked titleView carries subtitle")

  // Clear subtitle -> clears stacked titleView cleanly
  hdrFallback.subtitleText = ""
  hdrFallback.apply(to: itemFallback, supportsNativeSubtitle: false)
  check(itemFallback.titleView == nil, "#198 clearing subtitle clears stacked titleView")
  checkEqual(hdrFallback.currentTitleViewMode, .none, "#198 mode tracker resets to .none when subtitle cleared")

  // Custom titleViewSlot overrides stacked subtitle cleanly
  let customSlot = SimBarButtonItem()
  hdrFallback.subtitleText = "Online"
  hdrFallback.customTitleSlot = customSlot
  hdrFallback.apply(to: itemFallback, supportsNativeSubtitle: false)
  check(itemFallback.titleView === customSlot, "#198 custom titleViewSlot takes precedence over subtitle")
}

// =============================================================================
// 11. #203 (W2-P1-13): RCTI18nUtil + SvelteDirect.setDirection + badge flip
// =============================================================================

private enum SimSemanticAttr {
  case unspecified, forceLeftToRight, forceRightToLeft
}

private enum SimInputAlignment: Equatable {
  case natural, left, right, center, justified
}

private final class SimDirectInputView {
  let multiline: Bool
  var layoutRtl: Bool
  var textAlignCode: Int32 = 0 // 0=auto, 1=center, 2=right, 3=justify, 4=left
  var writingDirectionCode: Int32 = 0 // 0=auto, 1=ltr, 2=rtl
  var semanticAttr: SimSemanticAttr = .unspecified
  var controlSemanticAttr: SimSemanticAttr = .unspecified
  var placeholderSemanticAttr: SimSemanticAttr = .unspecified
  var textAlignment: SimInputAlignment = .natural
  var placeholderAlignment: SimInputAlignment = .natural
  var placeholderWritingDir: SimWritingDirection = .natural
  var hasMarkedText = false
  var typingAttrsUpdates = 0

  init(multiline: Bool, initialRtl: Bool) {
    self.multiline = multiline
    #if MUTANT_203_INPUT
    self.layoutRtl = false
    #else
    self.layoutRtl = initialRtl
    syncDirectionAndAlignment()
    #endif
  }

  func applyProps(textAlign: Int32, writingDirection: Int32 = 0) {
    textAlignCode = textAlign
    writingDirectionCode = writingDirection
    syncDirectionAndAlignment()
  }

  func applyDirection(rtl: Bool) {
    layoutRtl = rtl
    syncDirectionAndAlignment()
  }

  private func syncDirectionAndAlignment() {
    #if MUTANT_203_INPUT
    let align: SimInputAlignment
    switch textAlignCode {
    case 1: align = .center
    case 2: align = .right
    case 3: align = .justified
    case 4: align = .left
    default: align = .natural
    }
    textAlignment = align
    placeholderAlignment = align
    placeholderWritingDir = .natural
    #else
    let effectiveRtl: Bool
    switch writingDirectionCode {
    case 1: effectiveRtl = false
    case 2: effectiveRtl = true
    default: effectiveRtl = layoutRtl
    }
    let attr: SimSemanticAttr = effectiveRtl ? .forceRightToLeft : .forceLeftToRight
    semanticAttr = attr
    controlSemanticAttr = attr
    placeholderSemanticAttr = attr
    let align: SimInputAlignment
    switch textAlignCode {
    case 1: align = .center
    case 2: align = .right
    case 3: align = .justified
    case 4: align = .left
    default: align = effectiveRtl ? .right : .left
    }
    textAlignment = align
    placeholderAlignment = align
    placeholderWritingDir = effectiveRtl ? .rightToLeft : .leftToRight
    if !hasMarkedText {
      typingAttrsUpdates += 1
    }
    #endif
  }
}

private final class SimDirectionRuntime {
  var i18nUtilIsRtl: Bool
  var effectiveLayoutRtl: Bool
  var explicitRtlDirection: Bool? = nil
  var rootSemanticAttr: SimSemanticAttr = .unspecified
  var tabBarSemanticAttr: SimSemanticAttr = .unspecified
  var lastEmittedRtl: Bool? = nil
  var inputs: [SimDirectInputView] = []

  var currentRtl: Bool {
    explicitRtlDirection ?? i18nUtilIsRtl
  }

  init(i18nUtilIsRtl: Bool, effectiveLayoutRtl: Bool) {
    self.i18nUtilIsRtl = i18nUtilIsRtl
    self.effectiveLayoutRtl = effectiveLayoutRtl
  }

  func makeInput(multiline: Bool) -> SimDirectInputView {
    let input = SimDirectInputView(multiline: multiline, initialRtl: currentRtl)
    inputs.append(input)
    return input
  }

  func emitSurfaceConfigIfNeeded(force: Bool = false) {
    #if MUTANT_203
    let rtl = effectiveLayoutRtl
    #else
    let rtl = explicitRtlDirection ?? i18nUtilIsRtl
    #endif
    if force || lastEmittedRtl != rtl {
      lastEmittedRtl = rtl
    }
  }

  func setDirection(rtl: Bool) {
    #if MUTANT_203
    _ = rtl
    #else
    let attr: SimSemanticAttr = rtl ? .forceRightToLeft : .forceLeftToRight
    explicitRtlDirection = rtl
    rootSemanticAttr = attr
    tabBarSemanticAttr = attr
    #if !MUTANT_203_INPUT
    for input in inputs {
      input.applyDirection(rtl: rtl)
    }
    #endif
    emitSurfaceConfigIfNeeded(force: true)
    #endif
  }

  func toolbarBadgeX(anchorMinX: Double, anchorMaxX: Double, badgeWidth: Double) -> Double {
    #if MUTANT_203
    let rtl = effectiveLayoutRtl
    #else
    let rtl: Bool
    if rootSemanticAttr == .forceRightToLeft { rtl = true }
    else if rootSemanticAttr == .forceLeftToRight { rtl = false }
    else { rtl = effectiveLayoutRtl }
    #endif
    return rtl ? (anchorMinX - badgeWidth * 0.6) : (anchorMaxX - badgeWidth * 0.4)
  }
}

private func testIssue203RootDirectionFollowsI18nUtilAndSyncsAttribute() {
  // Cold launch where UserDefaults / RCTI18nUtil is RTL while UIView effective direction hasn't flipped yet.
  let rt = SimDirectionRuntime(i18nUtilIsRtl: true, effectiveLayoutRtl: false)
  rt.emitSurfaceConfigIfNeeded()
  checkEqual(rt.lastEmittedRtl, true, "#203 emitSurfaceConfigIfNeeded must honor RCTI18nUtil.isRTL()")

  // Pre-existing single-line and multiline inputs created while RTL is active.
  let singleInput = rt.makeInput(multiline: false)
  let multiInput = rt.makeInput(multiline: true)
  let centeredInput = rt.makeInput(multiline: false)
  centeredInput.applyProps(textAlign: 1) // explicit center override

  checkEqual(singleInput.placeholderAlignment, .right, "#203 cold RTL single-line input aligns placeholder right")
  checkEqual(multiInput.placeholderAlignment, .right, "#203 cold RTL multiline input aligns placeholder right")

  // JS calls SvelteDirect.setDirection(false) on cold EN launch after AR (even while RCTI18nUtil still says true).
  rt.setDirection(rtl: false)
  checkEqual(rt.rootSemanticAttr, .forceLeftToRight, "#203 setDirection(false) sets rootView semanticContentAttribute")
  checkEqual(rt.tabBarSemanticAttr, .forceLeftToRight, "#203 setDirection(false) updates UITabBar semanticContentAttribute")
  checkEqual(rt.lastEmittedRtl, false, "#203 setDirection(false) force-emits surfaceConfig(rtl: false)")
  checkEqual(singleInput.controlSemanticAttr, .forceLeftToRight, "#203 cold EN-after-AR flips single-line UITextField to forceLeftToRight")
  checkEqual(singleInput.placeholderAlignment, .left, "#203 cold EN-after-AR aligns 'Write a reply...' placeholder left")
  checkEqual(singleInput.placeholderWritingDir, .leftToRight, "#203 cold EN-after-AR sets placeholder baseWritingDirection LTR")
  checkEqual(multiInput.controlSemanticAttr, .forceLeftToRight, "#203 cold EN-after-AR flips multiline UITextView to forceLeftToRight")
  checkEqual(multiInput.placeholderSemanticAttr, .forceLeftToRight, "#203 cold EN-after-AR flips multiline placeholderLabel to forceLeftToRight")
  checkEqual(multiInput.placeholderAlignment, .left, "#203 cold EN-after-AR aligns multiline placeholder left")
  checkEqual(centeredInput.textAlignment, .center, "#203 explicit textAlign: center is never overwritten by applyDirection")

  // Newly mounted composer input after setDirection(false) inherits LTR immediately.
  let freshLtrInput = rt.makeInput(multiline: false)
  checkEqual(freshLtrInput.controlSemanticAttr, .forceLeftToRight, "#203 new input after setDirection(false) inherits forceLeftToRight")
  checkEqual(freshLtrInput.placeholderAlignment, .left, "#203 new input after setDirection(false) aligns placeholder left")

  let ltrBadgeX = rt.toolbarBadgeX(anchorMinX: 10, anchorMaxX: 34, badgeWidth: 16)
  checkNear(ltrBadgeX, 34 - 16 * 0.4, "#203 LTR toolbar badge anchors on trailing right edge")

  // Live flip EN -> AR RTL (rasheed-07-conv-menu-rtl.png).
  rt.setDirection(rtl: true)
  checkEqual(rt.rootSemanticAttr, .forceRightToLeft, "#203 setDirection(true) sets forceRightToLeft")
  checkEqual(rt.tabBarSemanticAttr, .forceRightToLeft, "#203 setDirection(true) updates UITabBar")
  checkEqual(rt.lastEmittedRtl, true, "#203 setDirection(true) force-emits surfaceConfig(rtl: true)")
  checkEqual(singleInput.controlSemanticAttr, .forceRightToLeft, "#203 live AR flip sets single-line input forceRightToLeft")
  checkEqual(singleInput.placeholderAlignment, .right, "#203 live AR flip aligns 'اكتب ردًا...' placeholder right")
  checkEqual(singleInput.placeholderWritingDir, .rightToLeft, "#203 live AR flip sets placeholder baseWritingDirection RTL")
  checkEqual(multiInput.controlSemanticAttr, .forceRightToLeft, "#203 live AR flip sets multiline input forceRightToLeft")
  checkEqual(multiInput.placeholderAlignment, .right, "#203 live AR flip aligns multiline placeholder right")
  checkEqual(centeredInput.textAlignment, .center, "#203 explicit textAlign: center preserved on live AR flip")

  // Newly mounted input after setDirection(true) inherits RTL immediately.
  let freshRtlInput = rt.makeInput(multiline: true)
  checkEqual(freshRtlInput.controlSemanticAttr, .forceRightToLeft, "#203 new multiline input after setDirection(true) inherits forceRightToLeft")
  checkEqual(freshRtlInput.placeholderAlignment, .right, "#203 new multiline input after setDirection(true) aligns placeholder right")

  // Active IME composition protects typingAttributes while still aligning placeholder.
  let prevTyping = multiInput.typingAttrsUpdates
  multiInput.hasMarkedText = true
  multiInput.applyDirection(rtl: false)
  checkEqual(multiInput.typingAttrsUpdates, prevTyping, "#203 active IME markedTextRange skips typingAttributes clobber")

  let rtlBadgeX = rt.toolbarBadgeX(anchorMinX: 10, anchorMaxX: 34, badgeWidth: 16)
  checkNear(rtlBadgeX, 10 - 16 * 0.6, "#203 RTL toolbar badge mirrors to leading left edge")
}

// =============================================================================
// 12. #204 (W2-P2-11): DirectTextView BiDi truncation & base writing direction
// =============================================================================

private enum SimWritingDirection {
  case natural, leftToRight, rightToLeft
}

private func detectSimBaseDirection(_ text: String, fallbackRtl: Bool) -> SimWritingDirection {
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
  return fallbackRtl ? .rightToLeft : .leftToRight
}

private func isSimTruncSpace(_ s: UnicodeScalar) -> Bool {
  s == " " || s == "\t" || s == "\n" || s == "\r" || s.value == 0x00A0
}

private func isSimTruncSeparator(_ s: UnicodeScalar) -> Bool {
  switch s.value {
  case 0x00B7, 0x2022, 0x2014, 0x2013, 0x002D, 0x002F, 0x003A, 0x003B, 0x002C, 0x060C, 0x007C:
    return true
  default:
    return false
  }
}

private func simSnapSuffixStart(chars: [Character], rawIndex: Int) -> Int {
  guard rawIndex > 0, rawIndex < chars.count else { return rawIndex }
  var ci = rawIndex
  if !chars[ci - 1].unicodeScalars.allSatisfy(isSimTruncSpace) {
    while ci < chars.count && !chars[ci].unicodeScalars.allSatisfy(isSimTruncSpace) { ci += 1 }
  }
  while ci < chars.count && chars[ci].unicodeScalars.allSatisfy({ isSimTruncSpace($0) || isSimTruncSeparator($0) }) { ci += 1 }
  return ci
}

private func simSnapPrefixEnd(chars: [Character], rawIndex: Int) -> Int {
  guard rawIndex > 0, rawIndex < chars.count else { return rawIndex }
  var ci = rawIndex
  if !chars[ci].unicodeScalars.allSatisfy(isSimTruncSpace) {
    while ci > 0 && !chars[ci - 1].unicodeScalars.allSatisfy(isSimTruncSpace) { ci -= 1 }
  }
  while ci > 0 && chars[ci - 1].unicodeScalars.allSatisfy({ isSimTruncSpace($0) || isSimTruncSeparator($0) }) { ci -= 1 }
  return ci
}

private func simTruncateBidiString(
  _ text: String,
  mode: Int32, // 1 = .start, 2 = .middle, 0 = .end
  explicitDirection: SimWritingDirection,
  fallbackRtl: Bool,
  maxChars: Int
) -> (rendered: String, baseDirection: SimWritingDirection, flushFactor: Double, keepsTokenIsolates: Bool) {
  #if MUTANT_204
  let resolvedDir = explicitDirection
  let token = "\u{2026}"
  let flush = (explicitDirection == .rightToLeft) ? 1.0 : 0.0
  let ns = text as NSString
  let kept = ns.substring(to: min(ns.length, maxChars)) + token
  return (kept, resolvedDir, flush, false)
  #elseif MUTANT_204_BIDI
  // Old raw UTF-16 mid-token slicing without word-boundary snapping or breathing space.
  let resolvedDir = (explicitDirection == .natural) ? detectSimBaseDirection(text, fallbackRtl: fallbackRtl) : explicitDirection
  let baseRtl = (resolvedDir == .rightToLeft)
  let token = baseRtl ? "\u{2067}\u{2026}\u{2069}" : "\u{2066}\u{2026}\u{2069}"
  let flush = baseRtl ? 1.0 : 0.0
  let chars = Array(text)
  if chars.count <= maxChars { return (text, resolvedDir, flush, true) }
  if mode == 1 {
    return (token + String(chars[(chars.count - maxChars)...]), resolvedDir, flush, true)
  } else if mode == 2 {
    let half = max(1, maxChars / 2)
    return (String(chars[..<half]) + token + String(chars[(chars.count - half)...]), resolvedDir, flush, true)
  }
  return (String(chars[..<maxChars]) + token, resolvedDir, flush, true)
  #else
  let resolvedDir = (explicitDirection == .natural) ? detectSimBaseDirection(text, fallbackRtl: fallbackRtl) : explicitDirection
  let baseRtl = (resolvedDir == .rightToLeft)
  let isoOpen = baseRtl ? "\u{2067}" : "\u{2066}"
  let token = "\(isoOpen)\u{2026}\u{2069}"
  let flush = baseRtl ? 1.0 : 0.0
  let chars = Array(text)
  if chars.count <= maxChars {
    return (text, resolvedDir, flush, true)
  }
  if mode == 1 {
    let rawStart = max(0, chars.count - maxChars)
    let snapped = simSnapSuffixStart(chars: chars, rawIndex: rawStart)
    let useSnapped = (snapped < chars.count) && ((chars.count - snapped) * 4 >= (chars.count - rawStart))
    let startIdx = useSnapped ? snapped : rawStart
    let ell = useSnapped ? "\(token) " : token
    let suf = String(chars[startIdx...])
    return ("\(ell)\(isoOpen)\(suf)\u{2069}", resolvedDir, flush, true)
  } else if mode == 2 {
    let half = max(1, maxChars / 2)
    let snappedP = simSnapPrefixEnd(chars: chars, rawIndex: min(chars.count - 1, half))
    let pWord = snappedP > 0
    let pEnd = pWord ? snappedP : min(chars.count - 1, half)
    let rawS = max(pEnd, chars.count - half)
    let snappedS = simSnapSuffixStart(chars: chars, rawIndex: rawS)
    let sWord = (snappedS < chars.count) && (snappedS >= pEnd)
    let sStart = sWord ? snappedS : rawS
    let sep = (pWord || sWord) ? " \(token) " : token
    let pre = String(chars[..<pEnd])
    let suf = String(chars[sStart...])
    return ("\(isoOpen)\(pre)\u{2069}\(sep)\(isoOpen)\(suf)\u{2069}", resolvedDir, flush, true)
  } else {
    let pre = String(chars[..<min(chars.count, maxChars)])
    return ("\(pre)\(token)", resolvedDir, flush, true)
  }
  #endif
}

private func testIssue204BidiTruncationPreservesBaseDirectionAndSpacing() {
  let mixedRtl = "مرحبا 2026 Apple Pay في العالم"
  let rtlMid = simTruncateBidiString(mixedRtl, mode: 2, explicitDirection: .natural, fallbackRtl: false, maxChars: 14)
  checkEqual(rtlMid.baseDirection, .rightToLeft, "#204 mixed RTL string resolves rightToLeft base direction")
  checkNear(rtlMid.flushFactor, 1.0, "#204 RTL natural alignment flushes to 1.0")
  check(rtlMid.rendered.contains("\u{2067}\u{2026}\u{2069}"), "#204 RTL middle truncation wraps ellipsis in RLI/PDI BiDi isolate")

  let rtlStart = simTruncateBidiString(mixedRtl, mode: 1, explicitDirection: .rightToLeft, fallbackRtl: false, maxChars: 14)
  check(rtlStart.rendered.hasPrefix("\u{2067}\u{2026}\u{2069}"), "#204 RTL start truncation places isolated ellipsis at logical start")

  let mixedLtr = "Order #12345 مرحبا بكم في التطبيق"
  let ltrMid = simTruncateBidiString(mixedLtr, mode: 2, explicitDirection: .natural, fallbackRtl: true, maxChars: 16)
  checkEqual(ltrMid.baseDirection, .leftToRight, "#204 mixed LTR string resolves leftToRight base direction")
  checkNear(ltrMid.flushFactor, 0.0, "#204 LTR natural alignment flushes to 0.0")
  check(ltrMid.rendered.contains("\u{2066}\u{2026}\u{2069}"), "#204 LTR middle truncation wraps ellipsis in LRI/PDI BiDi isolate")

  // Composed ZWJ emoji cluster / surrogate pair is never split in half
  let emojiText = "مرحبا 👨‍👩‍👧‍👦 عالم كبير"
  let emojiMid = simTruncateBidiString(emojiText, mode: 2, explicitDirection: .rightToLeft, fallbackRtl: true, maxChars: 12)
  check(emojiMid.rendered.utf16.count > 0 && !emojiMid.rendered.unicodeScalars.contains { $0.value == 0xFFFD },
        "#204 BiDi truncation never splits UTF-16 surrogate pairs or ZWJ clusters")

  // Exact Wave2QA `bidi-type` TORTURE_PARAGRAPH regression (physical iPhone SE 3 screenshot defects):
  let tortureParagraph =
    "السَّلَامُ عَلَيْكُمْ وَرَحْمَةُ اللَّهِ وَبَرَكَاتُهُ — العَرَبِيَّةُ بِالحَرَكَاتِ الكَامِلَةِ " +
    "Order #987654321 · https://docs.expo-svelte.dev/ar-SA/v0.4?price=$1,234.50&dir=rtl " +
    "👨‍👩‍👧‍👦 👩‍👩‍👧‍👧 🧑🏻‍🚀 🏴󠁧󠁢󠁳󠁣󠁴󠁿 +966-55-019-2837 تَجْرِبَةُ قَصِّ النُّصُوصِ وَاتِّجَاهِ الكِتَابَةِ ثُنَائِيِّ الاتِّجَاهِ."

  // 1) `head` (`numberOfLines=1`): budget that lands right on trailing `'7'` of `+966-55-019-2837`
  let suffixCharsFrom7 = Array("7 تَجْرِبَةُ قَصِّ النُّصُوصِ وَاتِّجَاهِ الكِتَابَةِ ثُنَائِيِّ الاتِّجَاهِ.").count
  let headRes = simTruncateBidiString(tortureParagraph, mode: 1, explicitDirection: .rightToLeft, fallbackRtl: false, maxChars: suffixCharsFrom7)
  check(!headRes.rendered.contains("7 "), "#204 head truncation snaps past orphan trailing digit '7' from +966-55-019-2837")
  check(headRes.rendered.contains("\u{2067}\u{2026}\u{2069} \u{2067}تَجْرِبَةُ"), "#204 head truncation isolates ellipsis with clean space before whole Arabic word")

  // 2) `middle` (`numberOfLines=2`): Line 2 starts at "الكَامِلَةِ Order #987654321 · https://..."
  let line2Tail =
    "الكَامِلَةِ Order #987654321 · https://docs.expo-svelte.dev/ar-SA/v0.4?price=$1,234.50&dir=rtl " +
    "👨‍👩‍👧‍👦 👩‍👩‍👧‍👧 🧑🏻‍🚀 🏴󠁧󠁢󠁳󠁣󠁴󠁿 +966-55-019-2837 تَجْرِبَةُ قَصِّ النُّصُوصِ وَاتِّجَاهِ الكِتَابَةِ ثُنَائِيِّ الاتِّجَاهِ."
  // Half = 28 chars lands right on orphan 'h' of "https://" and mid-word "تَابَةِ" of "الكِتَابَةِ"
  let midRes = simTruncateBidiString(line2Tail, mode: 2, explicitDirection: .rightToLeft, fallbackRtl: false, maxChars: 56)
  check(!midRes.rendered.contains("· h"), "#204 middle truncation snaps off orphan 'h' and dangling '·' separator")
  check(!midRes.rendered.contains("\u{2069}\u{2067}\u{2026}"), "#204 middle truncation preserves breathing space around ellipsis (no zero-gap collision)")
  check(midRes.rendered.contains(" \u{2067}\u{2026}\u{2069} "), "#204 middle truncation wraps ellipsis in spaced RLI/PDI")
  check(midRes.rendered.contains("\u{2067}الكَامِلَةِ Order #987654321\u{2069}"), "#204 middle truncation isolates complete prefix phrase cleanly")
  check(!midRes.rendered.contains("\u{2067}تَابَةِ"), "#204 middle truncation never leaves mid-word chopped Arabic fragment 'تَابَةِ'")

  // 3) Single unbroken URL with no spaces gracefully falls back to grapheme slicing
  let unbrokenUrl = "https://docs.expo-svelte.dev/ar-SA/v0.4?price=$1,234.50&dir=rtl"
  let urlHead = simTruncateBidiString(unbrokenUrl, mode: 1, explicitDirection: .leftToRight, fallbackRtl: false, maxChars: 16)
  check(urlHead.rendered.hasPrefix("\u{2066}\u{2026}\u{2069}") && urlHead.rendered.contains("dir=rtl"), "#204 unbroken URL falls back cleanly without emptying")
}

// =============================================================================
// 13. #205 (W2-P2-08): Debug assertionFailure + explicit wire-fuzzer gate
// =============================================================================

private final class SimWireDecoder {
  var fuzzIgnoreUnknownWireRecords = false
  var fuzzIgnoreUnknownMountOps = false
  var unknownWireRecordCount: UInt64 = 0
  var unknownMountOpCount: UInt64 = 0
  var debugAssertionsFired: UInt64 = 0

  private func triggerDebugAssertion() {
    debugAssertionsFired += 1
  }

  func decodePropRecords(_ ids: [Int32]) -> Bool {
    for id in ids {
      switch id {
      case 1...27, 30...39, 40...52, 60...65, 70...73, 80...84, 87...93, 100, 110, 120...129, 140...144:
        continue
      default:
        #if MUTANT_205
        return false
        #else
        unknownWireRecordCount &+= 1
        if !fuzzIgnoreUnknownWireRecords {
          triggerDebugAssertion()
        }
        return false
        #endif
      }
    }
    return true
  }

  func applyMountOps(_ ops: [Int32]) {
    for op in ops {
      switch op {
      case 1...7, 9, 10:
        continue
      default:
        #if MUTANT_205
        break
        #else
        unknownMountOpCount &+= 1
        if !fuzzIgnoreUnknownMountOps {
          triggerDebugAssertion()
        }
        return
        #endif
      }
    }
  }
}

private func testIssue205DebugAssertionsAndFuzzModeGate() {
  let dec = SimWireDecoder()

  // 1. Normal Debug builds keep assertions armed (`R3` rule: never silently swallow protocol desyncs).
  check(!dec.fuzzIgnoreUnknownWireRecords && !dec.fuzzIgnoreUnknownMountOps, "#205 fuzz gate defaults to false in normal Debug")
  _ = dec.decodePropRecords([1, 999])
  _ = dec.decodePropRecords([55])   // unknown view prop id
  _ = dec.decodePropRecords([135])  // unknown nav prop id
  _ = dec.decodePropRecords([149])  // unknown style record id
  dec.applyMountOps([1, 888])       // unknown mount opcode
  checkEqual(dec.debugAssertionsFired, 5, "#205 normal Debug triggers assertionFailure on all 5 unknown wire paths")
  checkEqual(dec.unknownWireRecordCount, 4, "#205 records telemetry for unknown prop records")
  checkEqual(dec.unknownMountOpCount, 1, "#205 records telemetry for unknown mount ops")

  // 2. Wire fuzzer explicitly enables fuzz mode, runs 500 seeded hostile wire payloads, and restores gate.
  dec.debugAssertionsFired = 0
  dec.unknownWireRecordCount = 0
  dec.unknownMountOpCount = 0
  dec.fuzzIgnoreUnknownWireRecords = true
  dec.fuzzIgnoreUnknownMountOps = true
  defer {
    dec.fuzzIgnoreUnknownWireRecords = false
    dec.fuzzIgnoreUnknownMountOps = false
  }

  var rng: UInt64 = 0x205_F022_2026_0001
  for _ in 0..<500 {
    rng = rng &* 6364136223846793005 &+ 1442695040888963407
    let badPropId = Int32(200 + (rng % 500))
    let badMountOp = Int32(50 + ((rng >> 16) % 200))
    let ok = dec.decodePropRecords([1, badPropId, 2])
    check(!ok, "#205 wire fuzzer fails closed on unknown record id")
    dec.applyMountOps([1, badMountOp, 9])
  }
  checkEqual(dec.debugAssertionsFired, 0, "#205 fuzz mode suppresses assertionFailure traps while fuzzing")
  checkEqual(dec.unknownWireRecordCount, 500, "#205 fuzz mode counts all 500 rejected prop streams")
  checkEqual(dec.unknownMountOpCount, 500, "#205 fuzz mode counts all 500 rejected mount streams")
}

// =============================================================================
// 14. #190 (W2-P0-03): WebSocket close code (1011/1000 vs 1006) & BlobFiles empty dir prune
// =============================================================================

private struct SimWsCloseEvent: Equatable {
  let code: Int
  let reason: String
  let wasClean: Bool
}

private final class SimWsTask {
  var closeCode: Int = 0 // 0 == .invalid
  var closeReason: String = ""
  var stateRunning = true
  var cancelCount = 0
  func cancel() {
    cancelCount += 1
    stateRunning = false
  }
}

private final class SimManagedWebSocket {
  var task: SimWsTask? = SimWsTask()
  var closed = false
  var redirectStatus: Int? = nil
  var pendingTransportError: String? = nil
  var errors: [String] = []
  var closes: [SimWsCloseEvent] = []

  func handlePeerClose(code: Int, reason: String) {
    guard !closed else { return }
    closed = true
    pendingTransportError = nil
    task = nil
    closes.append(SimWsCloseEvent(code: code, reason: reason, wasClean: true))
  }

  func handleTaskIOError(_ message: String, isOversize: Bool = false, from sourceTask: SimWsTask) {
    #if MUTANT_190_WS
    guard !closed else { return }
    closed = true
    task = nil
    let msg = redirectStatus.map { "HTTP \($0) redirect refused on WebSocket upgrade" } ?? message
    errors.append(msg)
    closes.append(SimWsCloseEvent(code: 1006, reason: msg, wasClean: false))
    #else
    if sourceTask.closeCode != 0 {
      handlePeerClose(code: sourceTask.closeCode, reason: sourceTask.closeReason)
      return
    }
    guard !closed, task === sourceTask else { return }
    if pendingTransportError == nil { pendingTransportError = message }
    if sourceTask.stateRunning && isOversize {
      sourceTask.cancel()
    }
    #endif
  }

  func handleCompletion(error: String?, completedTask: SimWsTask) {
    guard !closed else { return }
    let refused = redirectStatus
    let deferred = pendingTransportError
    pendingTransportError = nil
    closed = true
    task = nil
    if let status = refused {
      let msg = "HTTP \(status) redirect refused on WebSocket upgrade"
      errors.append(msg)
      closes.append(SimWsCloseEvent(code: 1006, reason: msg, wasClean: false))
      return
    }
    #if !MUTANT_190_WS
    if completedTask.closeCode != 0 {
      closes.append(SimWsCloseEvent(code: completedTask.closeCode, reason: completedTask.closeReason, wasClean: true))
      return
    }
    #endif
    if let resolved = error ?? deferred {
      errors.append(resolved)
      closes.append(SimWsCloseEvent(code: 1006, reason: resolved, wasClean: false))
    } else {
      closes.append(SimWsCloseEvent(code: 1000, reason: "", wasClean: true))
    }
  }
}

private func testIssue190WebSocketCloseCodePreservation() {
  // 1) 10x peer 1011 drops where `receive` fails with POSIX 57 BEFORE `didCloseWith` runs (exact iPhone SE 3 race).
  var drops1011 = 0
  for cycle in 1...10 {
    let ws = SimManagedWebSocket()
    let t = ws.task!
    // Alternate between Apple having already populated `task.closeCode` vs populating it right when `didCloseWith` fires.
    let prePopulated = (cycle % 2 == 1)
    if prePopulated {
      t.closeCode = 1011
      t.closeReason = "chaos_drop_cycle_\(cycle)"
    }
    t.stateRunning = false
    ws.handleTaskIOError("Socket is not connected", from: t)
    t.closeCode = 1011
    t.closeReason = "chaos_drop_cycle_\(cycle)"
    ws.handlePeerClose(code: 1011, reason: "chaos_drop_cycle_\(cycle)")
    ws.handleCompletion(error: nil, completedTask: t)

    checkEqual(ws.closes.count, 1, "#190 cycle \(cycle) emits exactly one close event (zero double-emit)")
    checkEqual(ws.errors.count, 0, "#190 cycle \(cycle) clean RFC 6455 close emits zero transport errors")
    checkEqual(ws.closes.first, SimWsCloseEvent(code: 1011, reason: "chaos_drop_cycle_\(cycle)", wasClean: true),
               "#190 cycle \(cycle) delivers exact peer 1011 close code and reason")
    if ws.closes.first?.code == 1011 { drops1011 += 1 }
  }
  checkEqual(drops1011, 10, "#190 net-chaos 10/10 peer 1011 drops preserved")

  // 2) 11th cycle clean 1000 finish where `receive` fails before `didCloseWith`
  let wsClean = SimManagedWebSocket()
  let tClean = wsClean.task!
  tClean.stateRunning = false
  wsClean.handleTaskIOError("Socket is not connected", from: tClean)
  tClean.closeCode = 1000
  tClean.closeReason = "chaos_completed_10_drops"
  wsClean.handlePeerClose(code: 1000, reason: "chaos_completed_10_drops")
  wsClean.handleCompletion(error: nil, completedTask: tClean)
  checkEqual(wsClean.closes, [SimWsCloseEvent(code: 1000, reason: "chaos_completed_10_drops", wasClean: true)],
             "#190 clean 1000 finish delivers exact 1000 code without 1006 clobber")
  checkEqual(wsClean.errors.count, 0, "#190 clean 1000 finish emits zero errors")

  // 3) Genuine abrupt TCP RST (no Close frame ever received -> task.closeCode stays 0 -> didCompleteWithError emits 1006)
  let wsAbrupt = SimManagedWebSocket()
  let tAbrupt = wsAbrupt.task!
  tAbrupt.stateRunning = false
  wsAbrupt.handleTaskIOError("Connection reset by peer", from: tAbrupt)
  wsAbrupt.handleCompletion(error: "Connection reset by peer", completedTask: tAbrupt)
  checkEqual(wsAbrupt.closes, [SimWsCloseEvent(code: 1006, reason: "Connection reset by peer", wasClean: false)],
             "#190 abrupt TCP disconnect still emits 1006 abnormal close")
  checkEqual(wsAbrupt.errors.count, 1, "#190 abrupt disconnect emits one error")

  // 4) Oversize frame while task is still running cancels task promptly so didCompleteWithError delivers 1006
  let wsBig = SimManagedWebSocket()
  let tBig = wsBig.task!
  wsBig.handleTaskIOError("Message too long", isOversize: true, from: tBig)
  checkEqual(tBig.cancelCount, 1, "#190 oversize receive error cancels still-running task")
  wsBig.handleCompletion(error: "Message too long", completedTask: tBig)
  checkEqual(wsBig.closes.first?.code, 1006, "#190 oversize error closes with 1006")

  // 5) HTTP upgrade redirect refused emits 1006 with redirect message
  let wsRedir = SimManagedWebSocket()
  let tRedir = wsRedir.task!
  wsRedir.redirectStatus = 302
  wsRedir.handleCompletion(error: "cancelled", completedTask: tRedir)
  checkEqual(wsRedir.closes, [SimWsCloseEvent(code: 1006, reason: "HTTP 302 redirect refused on WebSocket upgrade", wasClean: false)],
             "#190 refused upgrade redirect emits 1006")
}

private final class SimBlobFileStore {
  let directory: URL
  private let lock = NSLock()
  private var made = Set<String>()

  init(directory: URL) { self.directory = directory }

  func createBlob(bytes: Data) throws -> URL {
    let name = UUID().uuidString.lowercased()
    let url = directory.appendingPathComponent(name, isDirectory: false)
    lock.lock()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    made.insert(name)
    try bytes.write(to: url)
    lock.unlock()
    return url
  }

  private func pruneDirectoryIfEmptyLocked() {
    #if !MUTANT_190_BLOB_DIR
    guard let entries = try? FileManager.default.contentsOfDirectory(atPath: directory.path),
          entries.isEmpty else { return }
    _ = rmdir(directory.path)
    #endif
  }

  func revoke(_ fileUrl: URL) {
    let file = fileUrl.standardizedFileURL.resolvingSymlinksInPath()
    guard file.deletingLastPathComponent().path == directory.resolvingSymlinksInPath().path else { return }
    lock.lock()
    defer { lock.unlock() }
    made.remove(file.lastPathComponent)
    try? FileManager.default.removeItem(at: file)
    pruneDirectoryIfEmptyLocked()
  }
}

private func testIssue190BlobEmptyDirectoryPrune() {
  let fm = FileManager.default
  let root = fm.temporaryDirectory.appendingPathComponent("expo-svelte-blob-test-\(UUID().uuidString)", isDirectory: true)
  try? fm.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? fm.removeItem(at: root) }

  let blobsDir = root.appendingPathComponent("expo-svelte-blobs", isDirectory: true)
  let externalFile = root.appendingPathComponent("unrelated.tmp", isDirectory: false)
  try? Data("keep".utf8).write(to: externalFile)

  let beforeCount = (try? fm.contentsOfDirectory(atPath: root.path).count) ?? -1
  checkEqual(beforeCount, 1, "#190 baseline cache directory starts without expo-svelte-blobs")

  let store = SimBlobFileStore(directory: blobsDir)
  let u1 = try! store.createBlob(bytes: Data("blob-one".utf8))
  let u2 = try! store.createBlob(bytes: Data("blob-two".utf8))
  check(fm.fileExists(atPath: blobsDir.path), "#190 createObjectURL creates expo-svelte-blobs directory")
  check(fm.fileExists(atPath: u1.path) && fm.fileExists(atPath: u2.path), "#190 both blob files exist")

  // Revoking one of two files keeps directory and remaining sibling intact
  store.revoke(u1)
  check(!fm.fileExists(atPath: u1.path), "#190 first blob file deleted")
  check(fm.fileExists(atPath: u2.path) && fm.fileExists(atPath: blobsDir.path), "#190 directory kept while sibling file remains")

  // Revoking unrelated external URL does nothing
  store.revoke(externalFile)
  check(fm.fileExists(atPath: externalFile.path), "#190 revoke ignores files outside expo-svelte-blobs")

  // Revoking last blob file deletes file AND prunes now-empty expo-svelte-blobs directory
  store.revoke(u2)
  check(!fm.fileExists(atPath: u2.path), "#190 second blob file deleted")
  check(!fm.fileExists(atPath: blobsDir.path), "#190 empty expo-svelte-blobs directory pruned after last revoke")
  let afterCount = (try? fm.contentsOfDirectory(atPath: root.path).count) ?? -1
  checkEqual(afterCount, beforeCount, "#190 cache dir entry count returns to exact baseline (before == after)")

  // Re-creating after prune succeeds cleanly and revoking again prunes back to baseline
  let u3 = try! store.createBlob(bytes: Data("blob-three".utf8))
  check(fm.fileExists(atPath: u3.path), "#190 recreating blob after prune recreates directory and file")
  store.revoke(u3)
  check(!fm.fileExists(atPath: blobsDir.path), "#190 directory pruned again after second cycle")
}

// =============================================================================
// 13. Post-rc.33 iOS modal/sheet exit, busy-presenter rollback, sheet detent & external dismiss
// =============================================================================

private final class SimSheetModalScreen {
  let id: Int
  var activityState: Int32 = 2
  var exiting = false
  var isDismissingPresentation = false
  var exitedCount = 0
  var detents: [Float] = [0.5, 1.0]
  var initialDetent: Int32 = 0
  var grabber = true
  var backdropNone = false
  var height: Float = 800
  var selectedDetentIdx: Int = 0
  private var appliedDetents: [Float]?
  private var appliedInitialDetent: Int32 = -1
  private var appliedGrabber: Bool?
  private var appliedBackdropNone: Bool?
  private var appliedHeight: Float = -1

  init(id: Int) { self.id = id }

  func emitExitedOnce() {
    exitedCount += 1
  }

  func updateSheetConfiguration() {
    #if MUTANT_SHEET_DETENT_SNAP
    selectedDetentIdx = Int(initialDetent)
    #else
    if appliedDetents == detents &&
      appliedInitialDetent == initialDetent &&
      appliedGrabber == grabber &&
      appliedBackdropNone == backdropNone &&
      appliedHeight == height {
      return
    }
    let resetSelection =
      appliedDetents == nil ||
      appliedInitialDetent != initialDetent ||
      appliedDetents?.count != detents.count
    appliedDetents = detents
    appliedInitialDetent = initialDetent
    appliedGrabber = grabber
    appliedBackdropNone = backdropNone
    appliedHeight = height
    if resetSelection {
      selectedDetentIdx = max(0, min(Int(initialDetent), detents.count - 1))
    }
    #endif
  }
}

private func testPostRc33IosModalExitAndSheetDetentAndExternalDismiss() {
  // A. Premature emitExitedOnce() must NOT fire synchronously while dismissPresentation is animating out.
  let modalA = SimSheetModalScreen(id: 1)
  var presentedModal: SimSheetModalScreen? = modalA
  var dismissCompletion: (() -> Void)?
  modalA.activityState = 0
  if let prev = presentedModal {
    presentedModal = nil
    #if !MUTANT_MODAL_PREMATURE_EXIT
    prev.isDismissingPresentation = true
    #endif
    dismissCompletion = {
      prev.isDismissingPresentation = false
      prev.emitExitedOnce()
    }
  }
  // Same flushStack pass scans screens where activityState == 0:
  if modalA !== presentedModal && !modalA.isDismissingPresentation {
    modalA.emitExitedOnce()
  }
  checkEqual(modalA.exitedCount, 0, "iOS modal exit must NOT emit exited synchronously before dismissPresentation completes")
  dismissCompletion?()
  checkEqual(modalA.exitedCount, 1, "iOS modal exit emits exited exactly once when dismissPresentation completes")

  // B. User-dragged sheet detent survives unrelated flushStack() calls and height updates.
  let sheet = SimSheetModalScreen(id: 2)
  sheet.updateSheetConfiguration()
  checkEqual(sheet.selectedDetentIdx, 0, "initial sheet presentation applies initialDetent")
  sheet.selectedDetentIdx = 1 // user dragged up to detent 1
  sheet.updateSheetConfiguration()
  checkEqual(sheet.selectedDetentIdx, 1, "unrelated flushStack() preserves user-dragged sheet detent")
  sheet.height = 812
  sheet.updateSheetConfiguration()
  checkEqual(sheet.selectedDetentIdx, 1, "height layout tweak preserves user-dragged sheet detent")
  sheet.initialDetent = 0
  sheet.detents = [0.3, 0.6, 1.0]
  sheet.updateSheetConfiguration()
  checkEqual(sheet.selectedDetentIdx, 0, "changing detent count resets selection to initialDetent")

  // C. External ancestor dismissal observer resets DirectModalView state & releases opaqueModalCount.
  enum ModalState { case idle, presenting, presented, dismissing }
  var modalState: ModalState = .presented
  var opaqueModalCount = 1
  var modalDismissEvents = 0
  func onExternalDismiss() {
    #if !MUTANT_MODAL_EXTERNAL_DISMISS
    if modalState == .presented || modalState == .presenting {
      modalState = .idle
      opaqueModalCount = max(0, opaqueModalCount - 1)
      modalDismissEvents += 1
    }
    #endif
  }
  onExternalDismiss()
  check(modalState == .idle, "external ancestor dismissal resets DirectModalView modalState to .idle")
  checkEqual(opaqueModalCount, 0, "external ancestor dismissal releases opaqueModalCount")
  checkEqual(modalDismissEvents, 1, "external ancestor dismissal emits MODAL_DISMISS once")
  // Normal controlled dismissal (.dismissing) must not double-emit via viewDidDisappear.
  modalState = .dismissing
  onExternalDismiss()
  checkEqual(modalDismissEvents, 1, "normal .dismissing path does not double-emit MODAL_DISMISS")
}

// =============================================================================
// Main runner
// =============================================================================

testIssue175ModalRootOwnership()
testIssue178ListViewportOffsets()
testIssue179ToolbarLayoutAndA11y()
testIssue180VoiceOverEscape()
testIssue184WireFlagsDecode()
testIssue185BarContainerAndLargeTitleOrder()
testIssue188ColdLaunchWillEnterForegroundPreservesState()
testIssue190WebSocketCloseCodePreservation()
testIssue190BlobEmptyDirectoryPrune()
testIssue191FlushStackTransitionSerialization()
testIssue197HeaderAppearanceCacheAndBarItemReuse()
testIssue198HeaderSubtitleAppliedAndCleared()
testIssue203RootDirectionFollowsI18nUtilAndSyncsAttribute()
testIssue204BidiTruncationPreservesBaseDirectionAndSpacing()
testIssue205DebugAssertionsAndFuzzModeGate()
testPostRc33IosModalExitAndSheetDetentAndExternalDismiss()

if failedChecks == 0 {
  print("DirectIosRegressionTests: PASS (\(passedChecks) checks passed, 0 failed)")
  exit(0)
} else {
  FileHandle.standardError.write(Data("DirectIosRegressionTests: FAIL (\(passedChecks) passed, \(failedChecks) failed)\n".utf8))
  exit(1)
}

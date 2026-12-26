import Foundation

// Permanent headless Swift regression + mutation test suite for Direct Engine iOS fixes:
//   - #175 (ENG-01): DirectModalViewController 1:1 root UIView._viewDelegate invariant
//   - #178 (ENG-04): DirectListView viewport-relative updateListItemOffsets vs content-space UIKit center
//   - #179 (ENG-05): iOS 27 Liquid Glass UIToolbar center Auto Layout & custom snippet ("Flag") a11y/tap
//   - #180 (ENG-06): VoiceOver accessibilityPerformEscape() on push + all 4 modal presentations
//   - #184 (ENG-10): OP_UPDATE_LAYOUT wireFlags bit 0 masking (displayNone vs rtlScrollContent)
//   - #185 (ENG-11): DirectBarContainerView vertical a11y clamping + large-title scroll inset (titleFirst)
//
// Run on macOS (plain Foundation, zero Xcode project or phone required):
//   swiftc -warnings-as-errors -O DirectIosRegressionTests.swift -o /tmp/direct-ios-tests && /tmp/direct-ios-tests
// Verify every mutant fails deterministically:
//   for M in MUTANT_175 MUTANT_178 MUTANT_179 MUTANT_179_CENTER MUTANT_179_A11Y MUTANT_180 MUTANT_184 MUTANT_185 MUTANT_185_BAR MUTANT_185_INSET; do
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
// Main runner
// =============================================================================

testIssue175ModalRootOwnership()
testIssue178ListViewportOffsets()
testIssue179ToolbarLayoutAndA11y()
testIssue180VoiceOverEscape()
testIssue184WireFlagsDecode()
testIssue185BarContainerAndLargeTitleOrder()

if failedChecks == 0 {
  print("DirectIosRegressionTests: PASS (\(passedChecks) checks passed, 0 failed)")
  exit(0)
} else {
  FileHandle.standardError.write(Data("DirectIosRegressionTests: FAIL (\(passedChecks) passed, \(failedChecks) failed)\n".utf8))
  exit(1)
}

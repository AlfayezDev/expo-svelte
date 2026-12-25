import UIKit

// Pure-UIKit Direct Engine Navigation Views (Kinds 10..18).
// Consumes `DirectNavProps` binary records (`110..129`) directly from `DirectEngineCore`, uses the
// DST-verified `SvelteNavPlannerBridge` (`SvelteScreensCore.h`), and emits binary lifecycle/bar
// events directly into `DirectEventRing` via `SvelteDirectBridge.dispatchNavEvent`.

// MARK: - Helpers

private func nearestViewController(from view: UIView) -> UIViewController? {
  var r: UIResponder? = view
  while let next = r?.next {
    if let vc = next as? UIViewController { return vc }
    r = next
  }
  return view.window?.rootViewController
}

private final class DirectBarContainerView: UIView {
  let contentHost = UIView()

  var contentSize: CGSize = .zero {
    didSet {
      if oldValue != contentSize {
        invalidateIntrinsicContentSize()
        if bounds.size == .zero {
          bounds = CGRect(origin: .zero, size: contentSize)
        }
        setNeedsLayout()
      }
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    clipsToBounds = false
    contentHost.backgroundColor = .clear
    contentHost.clipsToBounds = false
    addSubview(contentHost)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectBarContainerView does not support NSCoder")
  }

  override var intrinsicContentSize: CGSize { contentSize }

  override func sizeThatFits(_ size: CGSize) -> CGSize { contentSize }

  override func layoutSubviews() {
    super.layoutSubviews()
    let sz = (contentSize.width > 0 && contentSize.height > 0) ? contentSize : bounds.size
    contentHost.bounds = CGRect(origin: .zero, size: sz)
    contentHost.center = CGPoint(x: bounds.midX, y: bounds.midY)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    if super.point(inside: point, with: event) { return true }
    return contentHost.frame.contains(point)
  }
}

// MARK: - Kind 10: DirectStackView (`UINavigationController`)

public final class DirectStackView: UIView, DirectNodeView, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
  public let directState: DirectNodeState
  public let navController = DirectNavController()

  private var screens: [DirectScreenView] = []
  private var shownPushIds: [Int32] = []
  private var activeTopTag: Int32 = 0
  private var presentedModal: DirectScreenView?
  private var needsSync = false
  private var installedInParentVC = false

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .stack)
    super.init(frame: .zero)
    navController.delegate = self
    navController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    navController.view.frame = bounds
    addSubview(navController.view)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectStackView does not support NSCoder")
  }

  public func insertScreen(_ screen: DirectScreenView, at index: Int) {
    screen.stack = self
    let clamped = max(0, min(index, screens.count))
    screens.insert(screen, at: clamped)
    setNeedsSync()
  }

  public func removeScreen(_ screen: DirectScreenView) {
    screens.removeAll { $0 === screen }
    screen.stack = nil
    setNeedsSync()
  }

  public func setNeedsSync() {
    needsSync = true
  }

  public func directDidUpdateLayout() {
    navController.view.bounds = CGRect(origin: .zero, size: bounds.size)
    navController.view.center = CGPoint(x: bounds.width * 0.5, y: bounds.height * 0.5)
    attachNavControllerToParentIfNeeded()
    if needsSync { flushStack() }
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      attachNavControllerToParentIfNeeded()
      flushStack()
    }
  }

  public func directWillUnmount() {
    if let modal = presentedModal {
      presentedModal = nil
      modal.dismissPresentation(animated: false) {}
    }
    if installedInParentVC {
      navController.willMove(toParent: nil)
      navController.removeFromParent()
      installedInParentVC = false
    }
  }

  private func attachNavControllerToParentIfNeeded() {
    guard !installedInParentVC, let parentVC = nearestViewController(from: self), parentVC !== navController else { return }
    parentVC.addChild(navController)
    navController.didMove(toParent: parentVC)
    navController.interactivePopGestureRecognizer?.delegate = self
    installedInParentVC = true
  }

  public func flushStack() {
    needsSync = false
    attachNavControllerToParentIfNeeded()

    var desiredPush: [DirectScreenView] = []
    var desiredModal: DirectScreenView? = nil
    for s in screens where s.activityState != 0 && !s.dismissedByNative {
      if s.presentation == 0 {
        desiredPush.append(s)
      } else {
        desiredModal = s
      }
    }

    // Reconcile pushed stack via C++20 `SvelteNavPlannerBridge.planStack` (`SvelteScreensCore.h`).
    let desiredIds = desiredPush.map { NSNumber(value: $0.directState.tag) }
    let currentIds = navController.viewControllers.compactMap { ($0 as? DirectScreenController)?.screenView?.directState.tag }
      .map { NSNumber(value: $0) }
    let staged = NSMutableArray()
    let step = SvelteNavPlannerBridge.planStackCurrent(currentIds, desired: desiredIds, outStaged: staged)

    let screenByTag = Dictionary(uniqueKeysWithValues: screens.map { ($0.directState.tag, $0) })
    let controllersFor: ([NSNumber]) -> [UIViewController] = { ids in
      ids.compactMap { id in
        let s = screenByTag[id.int32Value]
        s?.applyChromeToController()
        return s?.controller
      }
    }

    switch step {
    case .replace:
      let vcs = controllersFor(staged as? [NSNumber] ?? [])
      if !vcs.isEmpty {
        navController.setViewControllers(vcs, animated: false)
      }
    case .push:
      let baseVcs = controllersFor(staged as? [NSNumber] ?? [])
      if let top = desiredPush.last {
        top.applyChromeToController()
        let animated = (top.animation != 1)
        if !baseVcs.isEmpty && baseVcs != navController.viewControllers {
          navController.setViewControllers(baseVcs, animated: false)
        }
        if !navController.viewControllers.contains(top.controller) {
          navController.pushViewController(top.controller, animated: animated)
        }
      }
    case .pop:
      let stagedVcs = controllersFor(staged as? [NSNumber] ?? [])
      let leaving = navController.topViewController as? DirectScreenController
      let animated = (leaving?.screenView?.animation != 1)
      if stagedVcs.count >= 2 {
        if stagedVcs != navController.viewControllers {
          navController.setViewControllers(stagedVcs, animated: false)
        }
        navController.popViewController(animated: animated)
      } else if !stagedVcs.isEmpty {
        navController.setViewControllers(stagedVcs, animated: false)
      }
    case .none:
      for s in desiredPush { s.applyChromeToController() }
    @unknown default:
      break
    }

    // Reconcile modal/sheet presentation
    if let modal = desiredModal, modal !== presentedModal {
      if let prev = presentedModal {
        prev.dismissPresentation(animated: false) { [weak self] in
          self?.presentScreenModal(modal)
        }
      } else {
        presentScreenModal(modal)
      }
    } else if desiredModal == nil, let prev = presentedModal {
      presentedModal = nil
      prev.dismissPresentation(animated: prev.animation != 1) {
        prev.emitExitedOnce()
      }
    } else if let modal = presentedModal {
      modal.applyChromeToController()
      modal.updateSheetConfiguration()
    }

    // Notify any screens transitioned to `activityState == 0` that are already off-stack.
    // Defer exit emission until any active UINavigationController transition finishes so JS
    // teardown never races with UIKit's deferred fromView removal.
    for s in screens where s.activityState == 0 {
      let stillInNav = navController.viewControllers.contains(s.controller)
      if !stillInNav && s !== presentedModal {
        if let coordinator = navController.transitionCoordinator {
          coordinator.animate(alongsideTransition: nil) { [weak s] _ in
            s?.emitExitedOnce()
          }
        } else {
          s.emitExitedOnce()
        }
      }
    }
  }

  private func presentScreenModal(_ screen: DirectScreenView) {
    presentedModal = screen
    screen.preparePresentation()
    let animated = (screen.animation != 1)
    let vc = screen.presentedController ?? screen.controller
    DirectRootView.installTouchObserver(on: vc.view, rootView: DirectMountingManager.shared.rootView)
    navController.present(vc, animated: animated) {
      screen.markPresentationModal()
      SvelteDirectBridge.dispatchNavEvent(forTag: screen.directState.tag, kind: 2, intArg: 0, f0: 0, f1: 0, key: nil)
    }
  }

  public func modalWasDismissedByUser(_ screen: DirectScreenView) {
    screen.dismissedByNative = true
    if presentedModal === screen {
      presentedModal = nil
    }
    SvelteDirectBridge.dispatchNavEvent(forTag: screen.directState.tag, kind: 3, intArg: 0, f0: 0, f1: 0, key: nil)
    SvelteDirectBridge.dispatchNavEvent(forTag: screen.directState.tag, kind: 0, intArg: 1, f0: 0, f1: 0, key: nil)
  }

  // MARK: - UINavigationControllerDelegate & Interactive Pop Cancel Recovery

  public func navigationController(
    _ navigationController: UINavigationController,
    willShow viewController: UIViewController,
    animated: Bool
  ) {
    if let toScreen = (viewController as? DirectScreenController)?.screenView {
      toScreen.applyBarConfiguration(to: navigationController, animated: animated)
    }
    // Observe interactive-pop cancellation so an aborted back-swipe restores live state.
    if let coordinator = navigationController.transitionCoordinator {
      let fromScreen = (coordinator.viewController(forKey: .from) as? DirectScreenController)?.screenView
      coordinator.notifyWhenInteractionChanges { [weak fromScreen] context in
        if context.isCancelled, let fromScreen {
          fromScreen.directState.exiting = false
          fromScreen.accessibilityElementsHidden = false
        }
      }
    }
  }

  public func navigationController(
    _ navigationController: UINavigationController,
    didShow viewController: UIViewController,
    animated: Bool
  ) {
    let visibleIds = navigationController.viewControllers.compactMap {
      ($0 as? DirectScreenController)?.screenView?.directState.tag
    }
    let visibleSet = Set(visibleIds)
    let shownScreen = (viewController as? DirectScreenController)?.screenView
    let shownTag = shownScreen?.directState.tag ?? 0
    var disappeared = Set<Int32>()

    // Emit disappear for the previously active top screen when covered by a push or popped.
    if activeTopTag != 0 && activeTopTag != shownTag {
      disappeared.insert(activeTopTag)
      SvelteDirectBridge.dispatchNavEvent(forTag: activeTopTag, kind: 3, intArg: 0, f0: 0, f1: 0, key: nil)
    }

    for prevTag in shownPushIds where !visibleSet.contains(prevTag) {
      if let popped = screens.first(where: { $0.directState.tag == prevTag }) {
        if disappeared.insert(prevTag).inserted {
          SvelteDirectBridge.dispatchNavEvent(forTag: prevTag, kind: 3, intArg: 0, f0: 0, f1: 0, key: nil)
        }
        if popped.activityState == 0 {
          popped.emitExitedOnce()
        } else {
          popped.dismissedByNative = true
          SvelteDirectBridge.dispatchNavEvent(forTag: prevTag, kind: 0, intArg: 1, f0: 0, f1: 0, key: nil)
        }
      }
    }
    if let shown = shownScreen {
      // Defensive invariant: evict any orphaned/exiting sibling DirectScreenView left behind in
      // UIViewControllerWrapperView by a deferred UINavigationController reset transition.
      if let wrapper = shown.superview {
        for sub in wrapper.subviews where sub !== shown {
          if let stale = sub as? DirectScreenView,
             stale.directState.exiting || !visibleSet.contains(stale.directState.tag) {
            stale.removeFromSuperview()
          }
        }
      }
      if activeTopTag != shownTag {
        SvelteDirectBridge.dispatchNavEvent(forTag: shownTag, kind: 2, intArg: 0, f0: 0, f1: 0, key: nil)
      }
      shown.reportBarMetrics()
    }
    activeTopTag = shownTag
    shownPushIds = visibleIds
  }

  public override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === navController.interactivePopGestureRecognizer else {
      return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    guard navController.viewControllers.count > 1 else { return false }
    if let top = (navController.topViewController as? DirectScreenController)?.screenView {
      return top.gestureEnabled && top.backDismissal
    }
    return true
  }

  public func popByEscape(_ screen: DirectScreenView) -> Bool {
    guard navController.viewControllers.count > 1,
          navController.topViewController === screen.controller,
          screen.backDismissal else { return false }
    navController.popViewController(animated: screen.animation != 1)
    return true
  }
}

public final class DirectNavController: UINavigationController {
  public override var childForStatusBarStyle: UIViewController? { topViewController }
  public override var childForStatusBarHidden: UIViewController? { topViewController }
}

// MARK: - Kind 11: DirectScreenView (`UIViewController` + `UISheetPresentationController`)

public final class DirectScreenController: UIViewController {
  public weak var screenView: DirectScreenView?
  public var preferredStyle: UIStatusBarStyle = .default
  public var prefersHidden: Bool = false

  public init(screenView: DirectScreenView) {
    self.screenView = screenView
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectScreenController does not support NSCoder")
  }

  public override func loadView() {
    view = screenView ?? UIView()
  }

  public override var preferredStatusBarStyle: UIStatusBarStyle { preferredStyle }
  public override var prefersStatusBarHidden: Bool { prefersHidden }

  public override func accessibilityPerformEscape() -> Bool {
    if let sv = screenView, let stack = sv.stack {
      return stack.popByEscape(sv)
    }
    return false
  }
}

public final class DirectScreenView: UIView, DirectNodeView, UIAdaptivePresentationControllerDelegate, UISheetPresentationControllerDelegate {
  public let directState: DirectNodeState
  public weak var stack: DirectStackView?
  private var _controller: DirectScreenController?
  public var controller: DirectScreenController {
    if let existing = _controller { return existing }
    let created = DirectScreenController(screenView: self)
    _controller = created
    return created
  }
  public private(set) var presentedController: UIViewController?

  public var activityState: Int32 = 2
  public var dismissedByNative = false
  public var presentation: Int32 = 0 // 0 push, 1 modal, 2 transparentModal, 3 sheet, 4 formSheet
  public var gestureEnabled = true
  public var animation: Int32 = 0
  public var backDismissal = true

  // Sheet config (Record 122)
  private var detents: [Float] = []
  private var initialDetent: Int32 = 0
  private var grabber = true
  private var dismissible = true
  private var backdropNone = false

  private var exitReported = false
  private var headerView: DirectHeaderView?
  private var toolbarView: SvelteToolbarDirectView?
  private var modalNavWrapper: DirectNavController?

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .screen)
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectScreenView does not support NSCoder")
  }

  public override func didMoveToSuperview() {
    super.didMoveToSuperview()
    // Defensive invariant: an exiting/deleted DirectScreenView must never remain attached inside
    // UIViewControllerWrapperView if a deferred UIKit navigation transition re-inserts it.
    if directState.exiting && superview != nil {
      removeFromSuperview()
    }
  }

  public func directWillUnmount() {
    if let pc = presentedController, pc.presentingViewController != nil {
      pc.dismiss(animated: false, completion: nil)
    }
    if let nav = modalNavWrapper {
      nav.viewControllers = []
      modalNavWrapper = nil
    }
    headerView?.screen = nil
    headerView = nil
    toolbarView?.screen = nil
    toolbarView = nil
    if let c = _controller {
      c.screenView = nil
      c.navigationItem.titleView = nil
      c.navigationItem.leftBarButtonItems = nil
      c.navigationItem.rightBarButtonItems = nil
      c.navigationItem.searchController = nil
      c.toolbarItems = nil
      // Do NOT reassign `c.view = UIView()` here: detaching `self` from `c` while a deferred
      // UINavigationController reset transition is still in flight causes UIKit to drop the dummy
      // view instead of `self`, leaving `self` orphaned inside UIViewControllerWrapperView on top
      // of the new screen. Clearing `c.screenView = nil` and `_controller = nil` already breaks
      // the DirectScreenView <-> DirectScreenController retain cycle completely.
      _controller = nil
    }
    presentedController = nil
  }

  public func applyScreenProps(from props: DirectPropSet) {
    let n = props.nav
    if n.seen {
      if activityState == 0 && n.activityState != 0 {
        dismissedByNative = false
      }
      activityState = n.activityState
      presentation = n.presentation
      gestureEnabled = n.gestureEnabled
      animation = n.animation
      backDismissal = n.backDismissal
    }
    if n.sheetSeen {
      detents = n.detents
      initialDetent = n.initialDetent
      grabber = n.grabber
      dismissible = n.dismissible
      backdropNone = n.backdropNone
    }
    if n.barsSeen {
      controller.preferredStyle = (n.statusStyle == 1) ? .lightContent : (n.statusStyle == 2 ? .darkContent : .default)
      controller.prefersHidden = n.statusHidden
      controller.setNeedsStatusBarAppearanceUpdate()
    }
    stack?.setNeedsSync()
  }

  public func registerHeader(_ header: DirectHeaderView?) {
    headerView = header
    header?.screen = self
    header?.markChromeDirty()
    applyChromeToController()
  }

  public func registerToolbar(_ toolbar: SvelteToolbarDirectView?) {
    toolbarView = toolbar
    toolbar?.screen = self
    applyChromeToController()
  }

  public func applyChromeToController() {
    if let header = headerView {
      header.apply(to: controller)
    }
    if let toolbar = toolbarView {
      toolbar.apply(to: controller)
    }
    if let nav = controller.navigationController, nav.topViewController === controller {
      applyBarConfiguration(to: nav, animated: false)
    }
  }

  public func applyBarConfiguration(to nav: UINavigationController, animated: Bool) {
    let hideBar = (headerView == nil)
    if nav.isNavigationBarHidden != hideBar {
      nav.setNavigationBarHidden(hideBar, animated: animated)
    }
    let wantLarge = headerView?.prefersLargeTitle ?? false
    if wantLarge && !nav.navigationBar.prefersLargeTitles {
      nav.navigationBar.prefersLargeTitles = true
    } else if !wantLarge && nav.navigationBar.prefersLargeTitles {
      let anyLarge = nav.viewControllers.contains {
        (($0 as? DirectScreenController)?.screenView?.headerView?.prefersLargeTitle) == true
      }
      if !anyLarge { nav.navigationBar.prefersLargeTitles = false }
    }
    headerView?.applyBarTint(to: nav.navigationBar)
    if let toolbar = toolbarView {
      let hideToolbar = toolbar.isToolbarHidden
      if nav.isToolbarHidden != hideToolbar {
        nav.setToolbarHidden(hideToolbar, animated: animated)
      }
      toolbar.applyAppearance(to: nav.toolbar)
    } else if !nav.isToolbarHidden {
      nav.setToolbarHidden(true, animated: animated)
    }
  }

  public func preparePresentation() {
    applyChromeToController()
    let target: UIViewController
    if headerView != nil {
      let nav = modalNavWrapper ?? DirectNavController(rootViewController: controller)
      modalNavWrapper = nav
      applyBarConfiguration(to: nav, animated: false)
      target = nav
    } else {
      target = controller
    }
    presentedController = target
    switch presentation {
    case 2: // transparentModal
      target.modalPresentationStyle = .overFullScreen
    case 3, 4: // sheet / formSheet
      target.modalPresentationStyle = (presentation == 4) ? .formSheet : .pageSheet
      updateSheetConfiguration()
    default:
      target.modalPresentationStyle = .fullScreen
    }
    target.isModalInPresentation = !dismissible
    target.presentationController?.delegate = self
  }

  public func updateSheetConfiguration() {
    guard let sheet = presentedController?.sheetPresentationController else { return }
    sheet.delegate = self
    sheet.prefersGrabberVisible = grabber
    if !detents.isEmpty {
      let contentH = Double(directState.height)
      var uiDetents: [UISheetPresentationController.Detent] = []
      for (idx, frac) in detents.enumerated() {
        let f = Double(frac)
        let id = UISheetPresentationController.Detent.Identifier("svelte.detent.\(idx)")
        let d = UISheetPresentationController.Detent.custom(identifier: id) { ctx in
          let maxH = Double(ctx.maximumDetentValue)
          let h = SvelteNavPlannerBridge.detentHeight(forFraction: f, available: maxH, maximum: maxH, content: contentH)
          return CGFloat(h)
        }
        uiDetents.append(d)
      }
      sheet.detents = uiDetents
      let selIdx = max(0, min(Int(initialDetent), uiDetents.count - 1))
      sheet.selectedDetentIdentifier = uiDetents[selIdx].identifier
      if backdropNone {
        sheet.largestUndimmedDetentIdentifier = uiDetents.last?.identifier
      }
    }
  }

  public func markPresentationModal() {
    guard !backdropNone, let pc = presentedController else { return }
    pc.view.accessibilityViewIsModal = true
    pc.presentationController?.presentedView?.accessibilityViewIsModal = true
    pc.presentationController?.containerView?.accessibilityViewIsModal = true
  }

  public func dismissPresentation(animated: Bool, completion: @escaping () -> Void) {
    if let pc = presentedController, pc.presentingViewController != nil {
      pc.dismiss(animated: animated, completion: completion)
    } else {
      completion()
    }
  }

  public func emitExitedOnce() {
    guard !exitReported else { return }
    exitReported = true
    SvelteDirectBridge.dispatchNavEvent(forTag: directState.tag, kind: 1, intArg: 0, f0: 0, f1: 0, key: nil)
  }

  public func reportBarMetrics() {
    headerView?.reportMetrics()
    toolbarView?.reportMetrics()
  }

  public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    stack?.modalWasDismissedByUser(self)
  }

  public func sheetPresentationControllerDidChangeSelectedDetentIdentifier(_ sheetPresentationController: UISheetPresentationController) {
    guard let id = sheetPresentationController.selectedDetentIdentifier?.rawValue,
          let idxStr = id.split(separator: ".").last,
          let idx = Int32(idxStr),
          idx >= 0 && Int(idx) < detents.count else { return }
    SvelteDirectBridge.dispatchNavEvent(
      forTag: directState.tag, kind: 5, intArg: idx, f0: detents[Int(idx)], f1: 0, key: nil)
  }
}

// MARK: - Kinds 12 & 13: DirectHeaderView & DirectHeaderSlotView

public final class DirectHeaderView: UIView, DirectNodeView, UISearchBarDelegate, UISearchResultsUpdating {
  public let directState: DirectNodeState
  public weak var screen: DirectScreenView?

  private var titleText: String?
  private var subtitleText: String?
  private var backTitleText: String?
  private var headerFlags: Int32 = 0
  private var tintColorValue: UIColor?
  private var bgColorValue: UIColor?
  private var slots: [DirectHeaderSlotView] = []
  private var searchController: UISearchController?
  private var searchSlotTag: Int32 = 0
  private var searchEventCount: Int32 = 0
  private var lastReportedHeight: CGFloat = -1
  private var chromeDirty = true
  private weak var lastAppliedVC: UIViewController?

  public var prefersLargeTitle: Bool { (headerFlags & 1) != 0 }

  public func applyBarTint(to bar: UINavigationBar) {
    if let tint = tintColorValue, bar.tintColor != tint {
      bar.tintColor = tint
    }
  }

  public func markChromeDirty() { chromeDirty = true }

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .header)
    super.init(frame: .zero)
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("DirectHeaderView does not support NSCoder")
  }

  public func applyHeaderProps(from props: DirectPropSet) {
    let n = props.nav
    if n.headerSeen {
      headerFlags = n.headerFlags
      titleText = n.title
      subtitleText = n.subtitle
      backTitleText = n.backTitle
      tintColorValue = n.hasTint ? uiColorFromArgb(n.tint) : nil
      bgColorValue = n.hasBackground ? uiColorFromArgb(n.background) : nil
      chromeDirty = true
    }
    screen?.applyChromeToController()
  }

  public func addSlot(_ slot: DirectHeaderSlotView) {
    slot.header = self
    if !slots.contains(where: { $0 === slot }) { slots.append(slot) }
    chromeDirty = true
    screen?.applyChromeToController()
  }

  public func removeSlot(_ slot: DirectHeaderSlotView) {
    slots.removeAll { $0 === slot }
    slot.header = nil
    chromeDirty = true
    screen?.applyChromeToController()
  }

  public func apply(to vc: UIViewController) {
    guard chromeDirty || lastAppliedVC !== vc else { return }
    chromeDirty = false
    lastAppliedVC = vc
    let item = vc.navigationItem
    item.title = titleText
    if let back = backTitleText { item.backButtonTitle = back }
    item.hidesBackButton = (headerFlags & 4) == 0
    item.largeTitleDisplayMode = (headerFlags & 1) != 0 ? .always : .never

    let appearance = UINavigationBarAppearance()
    if (headerFlags & 2) != 0 { appearance.configureWithDefaultBackground() }
    else { appearance.configureWithOpaqueBackground() }
    if let bg = bgColorValue { appearance.backgroundColor = bg }
    if (headerFlags & 8) != 0 { appearance.shadowColor = .clear }
    item.standardAppearance = appearance
    item.scrollEdgeAppearance = appearance
    if let tint = tintColorValue {
      vc.navigationController?.navigationBar.tintColor = tint
    }

    var leftItems: [UIBarButtonItem] = []
    var rightItems: [UIBarButtonItem] = []
    var titleViewSlot: UIView? = nil
    var activeSearchSlot: DirectHeaderSlotView? = nil

    for slot in slots {
      switch slot.slotKind {
      case 0: leftItems.append(slot.barItem)
      case 1: titleViewSlot = slot.barView
      case 2: rightItems.append(slot.barItem)
      case 3: activeSearchSlot = slot
      default: break
      }
    }
    item.leftBarButtonItems = leftItems.isEmpty ? nil : leftItems
    item.rightBarButtonItems = rightItems.isEmpty ? nil : rightItems
    item.titleView = titleViewSlot

    if let searchSlot = activeSearchSlot {
      let sc = searchController ?? UISearchController(searchResultsController: nil)
      sc.obscuresBackgroundDuringPresentation = false
      sc.searchResultsUpdater = self
      sc.searchBar.delegate = self
      sc.searchBar.placeholder = searchSlot.searchPlaceholder
      searchSlotTag = searchSlot.directState.tag
      searchController = sc
      item.searchController = sc
    } else {
      item.searchController = nil
      searchController = nil
    }
  }

  public func reportMetrics() {
    guard let nav = screen?.controller.navigationController else { return }
    let barH = nav.isNavigationBarHidden ? 0 : nav.navigationBar.frame.maxY
    let topInset = nav.view.safeAreaInsets.top
    if abs(barH - lastReportedHeight) > 0.5 {
      lastReportedHeight = barH
      SvelteDirectBridge.dispatchNavEvent(
        forTag: directState.tag, kind: 6, intArg: 0, f0: Float(barH), f1: Float(topInset), key: nil)
    }
  }

  public func updateSearchResults(for searchController: UISearchController) {
    guard searchSlotTag != 0 else { return }
    searchEventCount += 1
    SvelteDirectBridge.dispatchInputEvent(
      forTag: searchSlotTag, kind: 0, eventCount: searchEventCount,
      selStart: 0, selEnd: 0, text: searchController.searchBar.text ?? "")
  }

  public func searchBarCancelButtonClicked(_ searchBar: UISearchBar) {
    guard searchSlotTag != 0 else { return }
    SvelteDirectBridge.dispatchNavEvent(forTag: searchSlotTag, kind: 4, intArg: 0, f0: 0, f1: 0, key: nil)
  }
}

public final class DirectHeaderSlotView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var header: DirectHeaderView?
  public weak var toolbar: SvelteToolbarDirectView?
  public var slotKind: Int32 = 0 // 0 left, 1 center, 2 right, 3 search, 4 toolbar center
  public var searchPlaceholder: String?

  private let barContainer = DirectBarContainerView()
  public lazy var barItem: UIBarButtonItem = UIBarButtonItem(customView: barContainer)
  public var barView: UIView { barContainer }

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .headerSlot)
    super.init(frame: .zero)
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("DirectHeaderSlotView does not support NSCoder")
  }

  public var directChildContainer: UIView { barContainer.contentHost }

  public func applySlotProps(from props: DirectPropSet) {
    let n = props.nav
    if n.slotSeen { slotKind = n.slot }
    if n.searchSeen { searchPlaceholder = n.placeholder }
    header?.markChromeDirty()
    header?.screen?.applyChromeToController()
  }

  public func directDidUpdateLayout() {
    let prev = barContainer.contentSize
    barContainer.contentSize = bounds.size
    toolbar?.syncCenterSlotLayout()
    if (prev.width < 0.5 || prev.height < 0.5) && bounds.width > 0.5 && bounds.height > 0.5 {
      header?.markChromeDirty()
      header?.screen?.applyChromeToController()
      toolbar?.screen?.applyChromeToController()
    }
    header?.screen?.controller.navigationController?.navigationBar.setNeedsLayout()
    toolbar?.screen?.controller.navigationController?.toolbar.setNeedsLayout()
  }
}

// MARK: - Kinds 14, 15, 16: DirectTabsView, DirectTabView, DirectTabIconView

public final class DirectTabsView: UIView, DirectNodeView, UITabBarControllerDelegate {
  public let directState: DirectNodeState
  public let tabController = UITabBarController()

  private var tabs: [DirectTabView] = []
  private var selectedIndexValue: Int = 0
  private var labelsHidden = false
  private var tintColorVal: UIColor?
  private var inactiveTintVal: UIColor?
  private var bgColorVal: UIColor?
  private var installedInParentVC = false
  private var lastReportedHeight: CGFloat = -1

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .tabs)
    super.init(frame: .zero)
    tabController.delegate = self
    tabController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    tabController.view.frame = bounds
    addSubview(tabController.view)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectTabsView does not support NSCoder")
  }

  public var isLabelsHidden: Bool { labelsHidden }

  public func applyTabsProps(from props: DirectPropSet) {
    let n = props.nav
    if n.tabsSeen {
      selectedIndexValue = max(0, Int(n.selectedIndex))
      labelsHidden = n.labelsHidden
      tintColorVal = n.hasTabTint ? uiColorFromArgb(n.tabTint) : nil
      inactiveTintVal = n.hasInactiveTint ? uiColorFromArgb(n.inactiveTint) : nil
      bgColorVal = n.hasTabBackground ? uiColorFromArgb(n.tabBackground) : nil
    }
  }

  public func insertTab(_ tab: DirectTabView, at index: Int) {
    tab.tabs = self
    let clamped = max(0, min(index, tabs.count))
    tabs.insert(tab, at: clamped)
    let hostView = tab.placeholderController.view!
    if tab.pane.superview !== hostView {
      tab.pane.removeFromSuperview()
      tab.pane.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      tab.pane.frame = hostView.bounds
      tab.pane.isHidden = false
      hostView.addSubview(tab.pane)
    }
  }

  public func removeTab(_ tab: DirectTabView) {
    tabs.removeAll { $0 === tab }
    tab.pane.removeFromSuperview()
    tab.tabs = nil
  }

  public func directDidUpdateLayout() {
    let size = bounds.size
    tabController.view.bounds = CGRect(origin: .zero, size: size)
    tabController.view.center = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
    for t in tabs {
      let hostSize = t.placeholderController.view.bounds.size
      let paneSize = (hostSize.width > 0 && hostSize.height > 0) ? hostSize : size
      t.pane.bounds = CGRect(origin: .zero, size: paneSize)
      t.pane.center = CGPoint(x: paneSize.width * 0.5, y: paneSize.height * 0.5)
    }
    attachIfNeeded()
    reportBarMetrics()
  }

  public func directWillUnmount() {
    if installedInParentVC {
      tabController.willMove(toParent: nil)
      tabController.removeFromParent()
      installedInParentVC = false
    }
  }

  private func attachIfNeeded() {
    guard !installedInParentVC, let parentVC = nearestViewController(from: self), parentVC !== tabController else { return }
    parentVC.addChild(tabController)
    tabController.didMove(toParent: parentVC)
    installedInParentVC = true
  }

  public func syncTabs() {
    attachIfNeeded()
    // Populate tabBarItem titles/images/badges BEFORE `setViewControllers` so iOS 26+ UITabBar
    // lays out unselected icon+label stacks symmetrically on frame 1 instead of text-only geometry.
    for t in tabs {
      t.pane.isHidden = false
      t.applyItem(labelsHidden: labelsHidden)
    }
    let vcs = tabs.map { $0.placeholderController }
    if tabController.viewControllers != vcs {
      tabController.setViewControllers(vcs, animated: false)
    }
    let clampedSel = tabs.isEmpty ? 0 : max(0, min(selectedIndexValue, tabs.count - 1))
    if !tabs.isEmpty && tabController.selectedIndex != clampedSel {
      tabController.selectedIndex = clampedSel
    }
    if let tint = tintColorVal { tabController.tabBar.tintColor = tint }
    if let inact = inactiveTintVal { tabController.tabBar.unselectedItemTintColor = inact }
    if let bg = bgColorVal {
      let app = UITabBarAppearance()
      app.configureWithOpaqueBackground()
      app.backgroundColor = bg
      tabController.tabBar.standardAppearance = app
      tabController.tabBar.scrollEdgeAppearance = app
    }
    reportBarMetrics()
  }

  public func relayoutTabBarIfNeeded() {
    let vcs = tabs.map { $0.placeholderController }
    if tabController.viewControllers == vcs && !vcs.isEmpty {
      tabController.tabBar.setNeedsLayout()
    }
  }

  public func reportBarMetrics() {
    let h = tabController.tabBar.frame.height
    let inset = safeAreaInsets.bottom
    if h > 0 && abs(h - lastReportedHeight) > 0.5 {
      lastReportedHeight = h
      SvelteDirectBridge.dispatchNavEvent(
        forTag: directState.tag, kind: 6, intArg: 0, f0: Float(h), f1: Float(inset), key: nil)
    }
  }

  public func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
    guard let idx = tabs.firstIndex(where: { $0.placeholderController === viewController }) else { return }
    let tab = tabs[idx]
    selectedIndexValue = idx
    SvelteDirectBridge.dispatchNavEvent(
      forTag: directState.tag, kind: 7, intArg: Int32(idx), f0: 0, f1: 0, key: tab.tabKey ?? "")
  }
}

public final class DirectTabView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var tabs: DirectTabsView?
  public let placeholderController = UIViewController()
  public let pane = UIView()
  public var tabKey: String?
  private var tabTitle: String?
  private var iconUri: String?
  private var selectedIconUri: String?
  private var iconIsView = false
  private var loadedIconUri: String?
  private var loadedSelectedIconUri: String?
  private var uriIconImage: UIImage?
  private var uriSelectedIconImage: UIImage?
  private var snippetIconImage: UIImage?
  private var snippetIconDirty = true
  private var snippetImageCache: [Int: UIImage] = [:]
  private weak var iconView: DirectTabIconView?
  private var badgeKind: Int32 = 0
  private var badgeText: String?
  private var tabDisabled = false

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .tab)
    super.init(frame: .zero)
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("DirectTabView does not support NSCoder")
  }

  public var directChildContainer: UIView { pane }

  public func markSnippetIconDirty() {
    snippetIconDirty = true
  }

  public func registerIconView(_ view: DirectTabIconView) {
    iconView = view
    view.tab = self
    view.isUserInteractionEnabled = false
    view.isAccessibilityElement = false
    view.accessibilityElementsHidden = true
    snippetIconDirty = true
    snippetImageCache.removeAll(keepingCapacity: true)
    if view.superview !== self {
      view.removeFromSuperview()
      addSubview(view)
    }
  }

  public func unregisterIconView(_ view: DirectTabIconView) {
    if iconView === view {
      iconView = nil
      snippetIconImage = nil
      snippetIconDirty = true
      snippetImageCache.removeAll(keepingCapacity: true)
    }
    view.tab = nil
    if view.superview === self {
      view.removeFromSuperview()
    }
  }

  public func applyTabProps(from props: DirectPropSet) {
    let n = props.nav
    if n.tabSeen {
      tabKey = n.tabKey
      tabTitle = n.tabTitle
      iconUri = n.iconUri
      selectedIconUri = n.selectedIconUri
      iconIsView = n.iconIsView
      badgeKind = n.badgeKind
      badgeText = n.badgeText
      tabDisabled = n.tabDisabled
      loadUriIconsIfNeeded()
    }
  }

  private static func renderTemplateImage(from source: UIImage, pointSize: CGFloat = 24) -> UIImage {
    let fmt = UIGraphicsImageRendererFormat()
    fmt.opaque = false
    fmt.scale = UIScreen.main.scale
    let target = CGSize(width: pointSize, height: pointSize)
    let renderer = UIGraphicsImageRenderer(size: target, format: fmt)
    let img = renderer.image { _ in
      let sw = max(1, source.size.width)
      let sh = max(1, source.size.height)
      let scale = min(pointSize / sw, pointSize / sh)
      let dw = sw * scale
      let dh = sh * scale
      source.draw(in: CGRect(x: (pointSize - dw) * 0.5, y: (pointSize - dh) * 0.5, width: dw, height: dh))
    }
    return img.withRenderingMode(.alwaysTemplate)
  }

  private func loadUriIconsIfNeeded() {
    if iconIsView {
      loadedIconUri = nil
      loadedSelectedIconUri = nil
      uriIconImage = nil
      uriSelectedIconImage = nil
      return
    }
    let maxPx = Int((24.0 * UIScreen.main.scale).rounded(.up))
    if iconUri != loadedIconUri {
      loadedIconUri = iconUri
      uriIconImage = nil
      if let uri = iconUri, !uri.isEmpty {
        DirectImageCache.shared.load(uri: uri, targetMaxPixel: maxPx, headers: nil, cacheKey: nil, cachePolicy: 0) { [weak self] img, _ in
          guard let self, !self.iconIsView, self.iconUri == uri else { return }
          self.uriIconImage = img.map { Self.renderTemplateImage(from: $0) }
          self.applyItem(labelsHidden: self.tabs?.isLabelsHidden ?? false)
        }
      }
    }
    if selectedIconUri != loadedSelectedIconUri {
      loadedSelectedIconUri = selectedIconUri
      uriSelectedIconImage = nil
      if let uri = selectedIconUri, !uri.isEmpty {
        DirectImageCache.shared.load(uri: uri, targetMaxPixel: maxPx, headers: nil, cacheKey: nil, cachePolicy: 0) { [weak self] img, _ in
          guard let self, !self.iconIsView, self.selectedIconUri == uri else { return }
          self.uriSelectedIconImage = img.map { Self.renderTemplateImage(from: $0) }
          self.applyItem(labelsHidden: self.tabs?.isLabelsHidden ?? false)
        }
      }
    }
  }

  private static func snippetVisualKey(for iv: DirectTabIconView, contentW: CGFloat, contentH: CGFloat) -> Int? {
    guard iv.subviews.count == 1, let child = iv.subviews.first, child.subviews.isEmpty else { return nil }
    var h = Hasher()
    h.combine(Int((contentW * 10).rounded()))
    h.combine(Int((contentH * 10).rounded()))
    h.combine(Int((child.frame.origin.x * 10).rounded()))
    h.combine(Int((child.frame.origin.y * 10).rounded()))
    h.combine(Int((child.frame.size.width * 10).rounded()))
    h.combine(Int((child.frame.size.height * 10).rounded()))
    h.combine(Int((child.alpha * 1000).rounded()))
    h.combine(Int((child.layer.cornerRadius * 10).rounded()))
    h.combine(Int((child.layer.borderWidth * 10).rounded()))
    h.combine(child.layer.cornerCurve == .circular)
    if let bg = child.backgroundColor { h.combine(bg) }
    if let bc = child.layer.borderColor { h.combine(UIColor(cgColor: bc)) }
    return h.finalize()
  }

  public func refreshSnippetIcon() {
    guard iconIsView, let iv = iconView, !iv.subviews.isEmpty else { return }
    if !snippetIconDirty && snippetIconImage != nil { return }
    var contentW = iv.bounds.width
    var contentH = iv.bounds.height
    for sub in iv.subviews {
      contentW = max(contentW, sub.frame.maxX)
      contentH = max(contentH, sub.frame.maxY)
    }
    guard contentW > 0.5 && contentH > 0.5 else { return }
    snippetIconDirty = false
    let cacheKey = Self.snippetVisualKey(for: iv, contentW: contentW, contentH: contentH)
    if let key = cacheKey, let cached = snippetImageCache[key] {
      snippetIconImage = cached
      return
    }
    let canvasSize = CGSize(width: max(24, contentW), height: max(24, contentH))
    let fmt = UIGraphicsImageRendererFormat()
    fmt.opaque = false
    fmt.scale = UIScreen.main.scale
    let renderer = UIGraphicsImageRenderer(size: canvasSize, format: fmt)
    let img = renderer.image { ctx in
      ctx.cgContext.translateBy(x: (canvasSize.width - contentW) * 0.5, y: (canvasSize.height - contentH) * 0.5)
      iv.layer.render(in: ctx.cgContext)
    }.withRenderingMode(.alwaysTemplate)
    snippetIconImage = img
    if let key = cacheKey {
      if snippetImageCache.count >= 4 { snippetImageCache.removeAll(keepingCapacity: true) }
      snippetImageCache[key] = img
    }
  }

  public func applyItem(labelsHidden: Bool) {
    let item = placeholderController.tabBarItem!
    let hadImage = (item.image != nil)
    let nextTitle = labelsHidden ? nil : tabTitle
    if item.title != nextTitle { item.title = nextTitle }
    let nextEnabled = !tabDisabled
    if item.isEnabled != nextEnabled { item.isEnabled = nextEnabled }
    let nextImg: UIImage?
    let nextSelImg: UIImage?
    if iconIsView {
      refreshSnippetIcon()
      nextImg = snippetIconImage
      nextSelImg = snippetIconImage
    } else {
      nextImg = uriIconImage
      nextSelImg = uriSelectedIconImage ?? uriIconImage
    }
    if item.image !== nextImg { item.image = nextImg }
    if item.selectedImage !== nextSelImg { item.selectedImage = nextSelImg }
    let nextBadge: String?
    let nextA11y: String?
    if badgeKind == 1 {
      nextBadge = ""
      nextA11y = tabTitle.map { "\($0), new items" } ?? "new items"
    } else if badgeKind == 2 {
      nextBadge = badgeText
      if let t = tabTitle, let b = badgeText, !b.isEmpty {
        nextA11y = "\(t), \(b)"
      } else {
        nextA11y = tabTitle
      }
    } else {
      nextBadge = nil
      nextA11y = tabTitle
    }
    if item.badgeValue != nextBadge { item.badgeValue = nextBadge }
    if item.accessibilityLabel != nextA11y { item.accessibilityLabel = nextA11y }
    if !hadImage && item.image != nil {
      tabs?.relayoutTabBarIfNeeded()
    }
  }
}

public final class DirectTabIconView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var tab: DirectTabView?

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .tabIcon)
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("DirectTabIconView does not support NSCoder")
  }

  public func directDidUpdateLayout() {
    tab?.markSnippetIconDirty()
  }
}

// MARK: - Kinds 17 & 18: SvelteToolbarDirectView & SvelteToolbarDirectItemView (matched by `/SvelteToolbar/` in `a11y.ts`)

@objc(SvelteToolbarCenterView)
private final class SvelteToolbarCenterView: UIView {
  private let inner: UIView

  init(inner: UIView) {
    self.inner = inner
    super.init(frame: inner.bounds)
    inner.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(inner)
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarCenterView does not support NSCoder")
  }

  override var intrinsicContentSize: CGSize { inner.intrinsicContentSize }
  override func sizeThatFits(_ size: CGSize) -> CGSize { inner.sizeThatFits(size) }

  func syncSize() {
    let sz = inner.intrinsicContentSize
    bounds = CGRect(origin: .zero, size: sz)
    inner.frame = bounds
    invalidateIntrinsicContentSize()
  }
}

@objc(SvelteToolbarDirectView)
public final class SvelteToolbarDirectView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var screen: DirectScreenView?
  public private(set) var isToolbarHidden = false

  private var translucent = true
  private var tintColorVal: UIColor?
  private var bgColorVal: UIColor?
  private var items: [SvelteToolbarDirectItemView] = []
  private var centerSlot: DirectHeaderSlotView?
  private var centerWrapper: SvelteToolbarCenterView?
  private var lastReportedHeight: CGFloat = -1

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .toolbar)
    super.init(frame: .zero)
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarDirectView does not support NSCoder")
  }

  public func applyToolbarProps(from props: DirectPropSet) {
    let n = props.nav
    if n.toolbarSeen {
      isToolbarHidden = (n.toolbarFlags & 1) != 0
      translucent = (n.toolbarFlags & 2) != 0
      tintColorVal = n.hasToolbarTint ? uiColorFromArgb(n.toolbarTint) : nil
      bgColorVal = n.hasToolbarBackground ? uiColorFromArgb(n.toolbarBackground) : nil
      screen?.applyChromeToController()
    }
  }

  public func addItem(_ item: SvelteToolbarDirectItemView, at index: Int) {
    item.toolbar = self
    let clamped = max(0, min(index, items.count))
    items.insert(item, at: clamped)
    screen?.applyChromeToController()
  }

  public func removeItem(_ item: SvelteToolbarDirectItemView) {
    items.removeAll { $0 === item }
    item.toolbar = nil
    screen?.applyChromeToController()
  }

  public func setCenterSlot(_ slot: DirectHeaderSlotView?) {
    centerSlot?.toolbar = nil
    centerSlot = slot
    slot?.toolbar = self
    centerWrapper = slot.map { SvelteToolbarCenterView(inner: $0.barView) }
    screen?.applyChromeToController()
  }

  public func syncCenterSlotLayout() {
    centerWrapper?.syncSize()
  }

  public func apply(to vc: UIViewController) {
    centerWrapper?.syncSize()
    var built: [UIBarButtonItem] = []
    built.reserveCapacity(items.count + (centerWrapper != nil ? 2 : 0))
    var insertedCenter = false
    for item in items {
      if item.isSpacerItem, let cw = centerWrapper, !insertedCenter {
        built.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
        built.append(UIBarButtonItem(customView: cw))
        built.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
        insertedCenter = true
      } else {
        built.append(item.buildBarButtonItem())
      }
    }
    if let cw = centerWrapper, !insertedCenter {
      built.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
      built.append(UIBarButtonItem(customView: cw))
      built.append(UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil))
    }
    vc.toolbarItems = built
  }

  public func applyAppearance(to toolbar: UIToolbar) {
    let app = UIToolbarAppearance()
    if translucent { app.configureWithDefaultBackground() }
    else { app.configureWithOpaqueBackground() }
    if let bg = bgColorVal { app.backgroundColor = bg }
    toolbar.standardAppearance = app
    toolbar.scrollEdgeAppearance = app
    if let tint = tintColorVal { toolbar.tintColor = tint }
  }

  public func reportMetrics() {
    guard let nav = screen?.controller.navigationController else { return }
    let h = nav.isToolbarHidden ? 0 : nav.toolbar.frame.height
    let inset = nav.view.safeAreaInsets.bottom
    if abs(h - lastReportedHeight) > 0.5 {
      lastReportedHeight = h
      SvelteDirectBridge.dispatchNavEvent(
        forTag: directState.tag, kind: 6, intArg: 0, f0: Float(h), f1: Float(inset), key: nil)
    }
  }

  public func itemPressed(_ item: SvelteToolbarDirectItemView) {
    guard let idx = items.firstIndex(where: { $0 === item }) else { return }
    SvelteDirectBridge.dispatchNavEvent(
      forTag: directState.tag, kind: 8, intArg: Int32(idx), f0: 0, f1: 0, key: item.itemKey ?? "")
  }
}

@objc(SvelteToolbarButton)
private final class SvelteToolbarButton: UIButton {}

@objc(SvelteToolbarDirectItemView)
public final class SvelteToolbarDirectItemView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var toolbar: SvelteToolbarDirectView?
  public var itemKey: String?

  private var itemTitle: String?
  private var itemDisabled = false
  private var itemSpacer = false
  private let barContainer = DirectBarContainerView()

  public var isSpacerItem: Bool { itemSpacer }

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .toolbarItem)
    super.init(frame: .zero)
    isHidden = true
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarDirectItemView does not support NSCoder")
  }

  public var directChildContainer: UIView { barContainer.contentHost }

  public func applyToolbarItemProps(from props: DirectPropSet) {
    let n = props.nav
    if n.itemSeen {
      itemKey = n.itemKey
      itemTitle = n.itemTitle
      itemDisabled = n.itemDisabled
      itemSpacer = n.itemSpacer
      toolbar?.screen?.applyChromeToController()
    }
  }

  public func directDidUpdateLayout() {
    barContainer.contentSize = bounds.size
  }

  public func buildBarButtonItem() -> UIBarButtonItem {
    if itemSpacer {
      return UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
    }
    if !barContainer.contentHost.subviews.isEmpty {
      return UIBarButtonItem(customView: barContainer)
    }
    let btn = SvelteToolbarButton(type: .system)
    let title = itemTitle ?? ""
    btn.setTitle(title, for: .normal)
    btn.isEnabled = !itemDisabled
    btn.isAccessibilityElement = true
    btn.accessibilityLabel = title
    btn.accessibilityTraits = itemDisabled ? [.button, .notEnabled] : [.button]
    btn.addTarget(self, action: #selector(onTap), for: .touchUpInside)
    btn.sizeToFit()
    let item = UIBarButtonItem(customView: btn)
    item.isEnabled = !itemDisabled
    return item
  }

  @objc private func onTap() {
    toolbar?.itemPressed(self)
  }
}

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

internal final class DirectBarContainerView: UIView {
  let contentHost = UIView()
  /// Enables accessibility-frame clamping to `bounds` when a single accessible child (e.g. a
  /// 48x48 header button) overflows UIKit's 36pt navigation bar slot vertically (#185).
  var clampOverflowingLeafAccessibility = false
  /// Optional horizontal anchor inside `contentHost` (in `contentHost` coordinates) to center
  /// inside `bounds.midX`, used by `SvelteToolbarCenterView` so tight center controls align cleanly
  /// inside a `flex: 1` Yoga slot (#179).
  var alignContentMidX: CGFloat? = nil {
    didSet {
      if oldValue != alignContentMidX {
        setNeedsLayout()
      }
    }
  }
  var onContentLayoutChanged: (() -> Void)?
  private var fixedWidthConstraint: NSLayoutConstraint?
  private var fixedHeightConstraint: NSLayoutConstraint?
  private var maxFixedBarHeight: CGFloat? = nil

  func enableFixedBarConstraints(maxHeight: CGFloat) {
    maxFixedBarHeight = maxHeight
    translatesAutoresizingMaskIntoConstraints = false
    if fixedWidthConstraint == nil {
      let wc = widthAnchor.constraint(equalToConstant: max(1, ceil(contentSize.width)))
      wc.priority = UILayoutPriority(999)
      let hc = heightAnchor.constraint(equalToConstant: max(1, min(ceil(contentSize.height), maxHeight)))
      hc.priority = UILayoutPriority(999)
      fixedWidthConstraint = wc
      fixedHeightConstraint = hc
      NSLayoutConstraint.activate([wc, hc])
    }
    syncFixedBarConstraints()
  }

  func disableFixedBarConstraints() {
    maxFixedBarHeight = nil
    fixedWidthConstraint?.isActive = false
    fixedHeightConstraint?.isActive = false
    fixedWidthConstraint = nil
    fixedHeightConstraint = nil
    translatesAutoresizingMaskIntoConstraints = true
  }

  private func syncFixedBarConstraints() {
    guard let maxH = maxFixedBarHeight, let wc = fixedWidthConstraint, let hc = fixedHeightConstraint else { return }
    let targetW = max(1, ceil(contentSize.width))
    let targetH = max(1, min(ceil(contentSize.height), maxH))
    if abs(wc.constant - targetW) > 0.5 { wc.constant = targetW }
    if abs(hc.constant - targetH) > 0.5 { hc.constant = targetH }
  }

  var contentSize: CGSize = .zero {
    didSet {
      if oldValue != contentSize {
        if maxFixedBarHeight != nil {
          syncFixedBarConstraints()
        } else if translatesAutoresizingMaskIntoConstraints {
          if bounds.size != contentSize {
            bounds = CGRect(origin: .zero, size: contentSize)
          }
        } else {
          invalidateIntrinsicContentSize()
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

  func notifyDescendantLayoutUpdated() {
    setNeedsLayout()
    onContentLayoutChanged?()
  }

  /// Union bounding box of visible, non-zero direct children inside `contentHost`.
  func occupiedContentRect() -> CGRect? {
    var unionRect = CGRect.null
    let limit = min(contentHost.subviews.count, 64)
    for i in 0..<limit {
      let sub = contentHost.subviews[i]
      if sub.isHidden || sub.alpha <= 0.01 { continue }
      let f = sub.frame
      if f.width <= 0.5 || f.height <= 0.5 { continue }
      unionRect = unionRect.isNull ? f : unionRect.union(f)
    }
    return unionRect.isNull ? nil : unionRect
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let sz = (contentSize.width > 0 && contentSize.height > 0) ? contentSize : bounds.size
    contentHost.bounds = CGRect(origin: .zero, size: sz)
    let centerX: CGFloat
    if let anchorX = alignContentMidX {
      centerX = bounds.midX + (sz.width * 0.5 - anchorX)
    } else {
      centerX = bounds.midX
    }
    contentHost.center = CGPoint(x: centerX, y: bounds.midY)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    if super.point(inside: point, with: event) { return true }
    return contentHost.frame.contains(point)
  }

  // When a single accessible leaf (e.g. 48x48 `Notifications` / `Close` button) is centered inside
  // UIKit's 36pt Liquid Glass navigation bar slot, keep `contentHost` visually centered and keep
  // the full 48x48 touch target via `point(inside:)`, while proxying accessibility at `self.bounds`
  // so its VoiceOver frame stays strictly inside the navigation bar row (`y >= barSlot.minY`) (#185).
  private var singleOverflowingAccessibleLeaf: UIView? {
    guard clampOverflowingLeafAccessibility, bounds.height > 0 else { return nil }
    var stack: [UIView] = []
    stack.reserveCapacity(16)
    for sub in contentHost.subviews.reversed() {
      stack.append(sub)
    }
    var found: UIView?
    var leafCount = 0
    var visited = 0
    let maxScanNodes = 64
    while let cur = stack.popLast(), visited < maxScanNodes {
      visited += 1
      if cur.isHidden || cur.alpha <= 0.01 || cur.accessibilityElementsHidden { continue }
      if cur.isAccessibilityElement {
        leafCount += 1
        if leafCount == 1 {
          found = cur
        } else {
          return nil
        }
        continue
      }
      for sub in cur.subviews.reversed() {
        stack.append(sub)
      }
    }
    guard leafCount == 1, let leaf = found else { return nil }
    let leafFrame = leaf.convert(leaf.bounds, to: self)
    return (leafFrame.minY < bounds.minY - 0.5 || leafFrame.maxY > bounds.maxY + 0.5) ? leaf : nil
  }

  override var isAccessibilityElement: Bool {
    get { singleOverflowingAccessibleLeaf != nil || super.isAccessibilityElement }
    set { super.isAccessibilityElement = newValue }
  }

  override var accessibilityLabel: String? {
    get { singleOverflowingAccessibleLeaf?.accessibilityLabel ?? super.accessibilityLabel }
    set { super.accessibilityLabel = newValue }
  }

  override var accessibilityValue: String? {
    get { singleOverflowingAccessibleLeaf?.accessibilityValue ?? super.accessibilityValue }
    set { super.accessibilityValue = newValue }
  }

  override var accessibilityHint: String? {
    get { singleOverflowingAccessibleLeaf?.accessibilityHint ?? super.accessibilityHint }
    set { super.accessibilityHint = newValue }
  }

  override var accessibilityTraits: UIAccessibilityTraits {
    get { singleOverflowingAccessibleLeaf?.accessibilityTraits ?? super.accessibilityTraits }
    set { super.accessibilityTraits = newValue }
  }

  override var accessibilityIdentifier: String? {
    get { singleOverflowingAccessibleLeaf?.accessibilityIdentifier ?? super.accessibilityIdentifier }
    set { super.accessibilityIdentifier = newValue }
  }

  override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
    get { singleOverflowingAccessibleLeaf?.accessibilityCustomActions ?? super.accessibilityCustomActions }
    set { super.accessibilityCustomActions = newValue }
  }

  override func accessibilityActivate() -> Bool {
    if let leaf = singleOverflowingAccessibleLeaf {
      return leaf.accessibilityActivate()
    }
    return super.accessibilityActivate()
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
  private var modalPresentRetryCount = 0
  private var needsSync = false
  private var installedInParentVC = false
  private var isTransitioningStack = false
  private var pendingStackFlush = false
  private var awaitingCoordinatorCompletion = false
  private var isApplyingStackMutation = false
  private var transitionEpoch: UInt64 = 0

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

  /// Re-syncs the stack on the next main-queue turn, after UIKit finishes its current callback.
  private func scheduleSync() {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.directState.exiting else { return }
      self.flushStack()
    }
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
    pendingStackFlush = false
    isTransitioningStack = false
    awaitingCoordinatorCompletion = false
    transitionEpoch &+= 1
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
    let rootAttr = DirectMountingManager.shared.rootView.semanticContentAttribute
    if rootAttr != .unspecified {
      applyDirection(rootAttr)
    }
  }

  public func applyDirection(_ attr: UISemanticContentAttribute) {
    if navController.view.semanticContentAttribute != attr {
      navController.view.semanticContentAttribute = attr
    }
    if navController.navigationBar.semanticContentAttribute != attr {
      navController.navigationBar.semanticContentAttribute = attr
    }
    if navController.toolbar.semanticContentAttribute != attr {
      navController.toolbar.semanticContentAttribute = attr
    }
    navController.navigationBar.setNeedsLayout()
    navController.toolbar.setNeedsLayout()
  }

  private func schedulePendingFlushAfterCoordinator(_ coordinator: UIViewControllerTransitionCoordinator) {
    guard !awaitingCoordinatorCompletion else { return }
    awaitingCoordinatorCompletion = true
    let capturedEpoch = transitionEpoch
    coordinator.animate(alongsideTransition: nil) { [weak self] _ in
      guard let self, !self.directState.exiting, self.transitionEpoch == capturedEpoch else { return }
      self.awaitingCoordinatorCompletion = false
      self.isTransitioningStack = false
      guard self.pendingStackFlush else { return }
      if self.navController.transitionCoordinator != nil {
        DispatchQueue.main.async { [weak self] in
          guard let self, !self.directState.exiting, self.pendingStackFlush else { return }
          self.pendingStackFlush = false
          self.flushStack()
        }
      } else {
        self.pendingStackFlush = false
        self.flushStack()
      }
    }
  }

  public func flushStack() {
    for _ in 0..<4 {
      needsSync = false
      attachNavControllerToParentIfNeeded()

      // Serialize UINavigationController mutations against in-flight transitions and interactive
      // swipe-back gestures so UIKit never enters `CA::Layer::ensure_transaction_recursively` (#191).
      if isTransitioningStack || navController.transitionCoordinator != nil {
        pendingStackFlush = true
        if let coordinator = navController.transitionCoordinator {
          schedulePendingFlushAfterCoordinator(coordinator)
        }
        return
      }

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

      var performedNavOp = false
      isApplyingStackMutation = true
      switch step {
      case .replace:
        let vcs = controllersFor(staged as? [NSNumber] ?? [])
        if !vcs.isEmpty {
          transitionEpoch &+= 1
          isTransitioningStack = true
          performedNavOp = true
          navController.setViewControllers(vcs, animated: false)
        }
      case .push:
        let baseVcs = controllersFor(staged as? [NSNumber] ?? [])
        if let top = desiredPush.last {
          top.applyChromeToController()
          let animated = (top.animation != 1)
          if !baseVcs.isEmpty && baseVcs != navController.viewControllers {
            transitionEpoch &+= 1
            isTransitioningStack = true
            performedNavOp = true
            navController.setViewControllers(baseVcs, animated: false)
          }
          if !navController.viewControllers.contains(top.controller) {
            transitionEpoch &+= 1
            isTransitioningStack = true
            performedNavOp = true
            navController.pushViewController(top.controller, animated: animated)
          }
        }
      case .pop:
        let stagedVcs = controllersFor(staged as? [NSNumber] ?? [])
        let leaving = navController.topViewController as? DirectScreenController
        let animated = (leaving?.screenView?.animation != 1)
        if stagedVcs.count >= 2 {
          if stagedVcs != navController.viewControllers {
            transitionEpoch &+= 1
            isTransitioningStack = true
            performedNavOp = true
            navController.setViewControllers(stagedVcs, animated: false)
          }
          transitionEpoch &+= 1
          isTransitioningStack = true
          performedNavOp = true
          navController.popViewController(animated: animated)
        } else if !stagedVcs.isEmpty {
          transitionEpoch &+= 1
          isTransitioningStack = true
          performedNavOp = true
          navController.setViewControllers(stagedVcs, animated: false)
        }
      case .none:
        for s in desiredPush { s.applyChromeToController() }
      @unknown default:
        break
      }
      isApplyingStackMutation = false
      // Off-window or non-animated calls may return with no transitionCoordinator (with or without
      // a synchronous `didShow`); never leave `isTransitioningStack` wedged at `true`.
      if performedNavOp && isTransitioningStack && navController.transitionCoordinator == nil {
        isTransitioningStack = false
      }

      // Reconcile modal/sheet presentation
      if let modal = desiredModal, modal !== presentedModal {
        if let prev = presentedModal {
          presentedModal = nil
          prev.isDismissingPresentation = true
          prev.dismissPresentation(animated: false) { [weak self, weak prev] in
            prev?.isDismissingPresentation = false
            prev?.emitExitedOnce()
            guard let self else { return }
            if self.screens.contains(where: { $0 === modal && $0.activityState != 0 && !$0.directState.exiting }) {
              self.presentScreenModal(modal)
            } else {
              self.scheduleSync()
            }
          }
        } else {
          presentScreenModal(modal)
        }
      } else if desiredModal == nil, let prev = presentedModal {
        presentedModal = nil
        prev.isDismissingPresentation = true
        prev.dismissPresentation(animated: prev.animation != 1) { [weak self, weak prev] in
          prev?.isDismissingPresentation = false
          prev?.emitExitedOnce()
          self?.scheduleSync()
        }
      } else if let modal = presentedModal {
        modal.applyChromeToController()
        modal.updateSheetConfiguration()
      }

      // Notify any screens transitioned to `activityState == 0` that are already off-stack.
      // Defer exit emission until any active UINavigationController transition finishes so JS
      // teardown never races with UIKit's deferred fromView removal. Skip modals actively
      // running `dismissPresentation` (their completion closure owns `emitExitedOnce()`).
      for s in screens where s.activityState == 0 {
        let stillInNav = navController.viewControllers.contains(s.controller)
        if !stillInNav && s !== presentedModal && !s.isDismissingPresentation {
          if let coordinator = navController.transitionCoordinator {
            coordinator.animate(alongsideTransition: nil) { [weak s] _ in
              s?.emitExitedOnce()
            }
          } else {
            s.emitExitedOnce()
          }
        }
      }

      if !isTransitioningStack && navController.transitionCoordinator == nil && pendingStackFlush {
        pendingStackFlush = false
        continue
      }
      break
    }
  }

  private func scheduleModalPresentRetry(afterMs delayMs: Int) {
    guard modalPresentRetryCount < 40 else { return }
    modalPresentRetryCount += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs)) { [weak self] in
      self?.scheduleSync()
    }
  }

  private func presentScreenModal(_ screen: DirectScreenView) {
    guard screen.activityState != 0 && !screen.directState.exiting else { return }
    // Never call `present(_:animated:)` while `navController` or its current presented VC is mid-transition:
    // UIKit silently refuses without running completion and would wedge `presentedModal`.
    if let blocking = navController.presentedViewController, blocking.isBeingDismissed {
      if let coord = blocking.transitionCoordinator ?? navController.transitionCoordinator {
        coord.animate(alongsideTransition: nil) { [weak self] _ in self?.scheduleSync() }
      } else {
        scheduleModalPresentRetry(afterMs: 40)
      }
      return
    }
    if navController.isBeingPresented || navController.isBeingDismissed || navController.transitionCoordinator != nil {
      if let coord = navController.transitionCoordinator {
        coord.animate(alongsideTransition: nil) { [weak self] _ in self?.scheduleSync() }
      } else {
        scheduleModalPresentRetry(afterMs: 40)
      }
      return
    }

    presentedModal = screen
    modalPresentRetryCount = 0
    screen.preparePresentation()
    let animated = (screen.animation != 1)
    let vc = screen.presentedController ?? screen.controller
    DirectRootView.installTouchObserver(on: vc.view, rootView: DirectMountingManager.shared.rootView)
    navController.present(vc, animated: animated) { [weak self, weak screen] in
      guard let self, let screen else { return }
      if self.presentedModal !== screen || screen.activityState == 0 || screen.directState.exiting {
        self.scheduleSync()
        return
      }
      screen.markPresentationModal()
      screen.syncNativeBarItemAccessibility()
      SvelteDirectBridge.dispatchNavEvent(forTag: screen.directState.tag, kind: 2, intArg: 0, f0: 0, f1: 0, key: nil)
    }
    // Roll back if UIKit synchronously refused presentation so `presentedModal` never wedges.
    if vc.presentingViewController == nil && navController.presentedViewController !== vc {
      presentedModal = nil
      scheduleModalPresentRetry(afterMs: 50)
    }
  }

  public func modalWasDismissedByUser(_ screen: DirectScreenView) {
    guard !screen.userDismissEmitted else { return }
    screen.userDismissEmitted = true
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
      // Large titles stay on during a back swipe, because the user may let go of it.
      if navigationController.navigationBar.prefersLargeTitles { shown.applyBarConfiguration(to: navigationController, animated: false) }
      shown.syncNativeBarItemAccessibility()
      shown.reportBarMetrics()
    }
    activeTopTag = shownTag
    shownPushIds = visibleIds
    isTransitioningStack = false
    awaitingCoordinatorCompletion = false
    if pendingStackFlush && !isApplyingStackMutation && !directState.exiting {
      if navigationController.transitionCoordinator == nil {
        pendingStackFlush = false
        flushStack()
      } else {
        DispatchQueue.main.async { [weak self] in
          guard let self, !self.directState.exiting, self.pendingStackFlush else { return }
          self.pendingStackFlush = false
          self.flushStack()
        }
      }
    }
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
    guard !screen.directState.exiting, !screen.dismissedByNative else { return false }
    if screen.presentation != 0 {
      // Modally presented screens (`modal`, `transparentModal`, `sheet`, `formSheet`) live on
      // `presentingViewController.presentedViewController`, not inside `navController.viewControllers` (#180).
      guard screen.backDismissal && screen.dismissible else { return false }
      let target = screen.presentedController ?? screen.controller
      guard target.presentingViewController != nil,
            !target.isBeingDismissed,
            target.presentedViewController == nil else { return false }
      screen.dismissedByNative = true
      if presentedModal === screen {
        presentedModal = nil
      }
      target.dismiss(animated: screen.animation != 1) { [weak self, weak screen] in
        guard let self, let screen, !screen.directState.exiting else { return }
        self.modalWasDismissedByUser(screen)
      }
      return true
    }
    guard navController.viewControllers.count > 1,
          navController.topViewController === screen.controller,
          screen.backDismissal else { return false }
    guard !isTransitioningStack && navController.transitionCoordinator == nil else { return false }
    transitionEpoch &+= 1
    isTransitioningStack = true
    navController.popViewController(animated: screen.animation != 1)
    if isTransitioningStack && navController.transitionCoordinator == nil {
      isTransitioningStack = false
    }
    return true
  }
}

public final class DirectNavController: UINavigationController {
  public override var childForStatusBarStyle: UIViewController? { topViewController }
  public override var childForStatusBarHidden: UIViewController? { topViewController }

  // A stack in a tab ends above the tab bar. Before iOS 26 UIKit would raise its toolbar by the height of the tab bar once more.
  public override var tabBarController: UITabBarController? {
    if #available(iOS 26.0, *) { return super.tabBarController }
    return nil
  }

  public override func viewDidLoad() {
    super.viewDidLoad()
    let appearance = DirectHeaderView.defaultOpaqueAppearance()
    navigationBar.standardAppearance = appearance
    navigationBar.scrollEdgeAppearance = appearance
  }

  public override func accessibilityPerformEscape() -> Bool {
    if let top = topViewController as? DirectScreenController {
      return top.accessibilityPerformEscape()
    }
    return super.accessibilityPerformEscape()
  }
}

// MARK: - Kind 11: DirectScreenView (`UIViewController` + `UISheetPresentationController`)

public final class DirectScreenController: UIViewController {
  public weak var screenView: DirectScreenView?
  public var preferredStyle: UIStatusBarStyle = .default
  public var prefersHidden: Bool = false
  private var hasAppeared = false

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

  // The bars have their size here, before the screen moves in. A modal has no `didShow` that would report them. After a cancelled
  // back swipe they still have that of the other screen.
  public override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    guard !hasAppeared else { return }
    hasAppeared = true
    screenView?.reportBarMetrics()
  }

  // Turning the device gives the bars another height. A page below another one gets it when it is shown again.
  public override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
    let page = size.width == view.bounds.width ? nil : screenView?.adjustedScrollView
    page?.isTurning = true
    super.viewWillTransition(to: size, with: coordinator)
    coordinator.animate(alongsideTransition: { [weak self] _ in
      self?.screenView?.settleBars(width: size.width)
    }, completion: { _ in if page?.window != nil { page?.isTurning = false } })
  }

  public override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    screenView?.adjustedScrollView?.isTurning = false
  }

  public override var preferredStatusBarStyle: UIStatusBarStyle { preferredStyle }
  public override var prefersStatusBarHidden: Bool { prefersHidden }

  public override func accessibilityPerformEscape() -> Bool {
    if let sv = screenView {
      return sv.accessibilityPerformEscape()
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
  fileprivate var userDismissEmitted = false
  fileprivate var isDismissingPresentation = false
  public var presentation: Int32 = 0 // 0 push, 1 modal, 2 transparentModal, 3 sheet, 4 formSheet
  public var gestureEnabled = true
  public var animation: Int32 = 0
  public var backDismissal = true

  // Sheet config (Record 122)
  private var detents: [Float] = []
  private var initialDetent: Int32 = 0
  private var grabber = true
  public private(set) var dismissible = true
  private var backdropNone = false
  private var appliedSheetDetents: [Float]?
  private var appliedSheetInitialDetent: Int32 = -1
  private var appliedSheetGrabber: Bool?
  private var appliedSheetBackdropNone: Bool?
  private var appliedSheetHeight: CGFloat = -1

  private var exitReported = false
  private var headerView: DirectHeaderView?
  private var toolbarView: SvelteToolbarDirectView?
  private var modalNavWrapper: DirectNavController?
  fileprivate weak var adjustedScrollView: DirectScrollView?
  private var adjustedForLargeTitle = false

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .screen)
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectScreenView does not support NSCoder")
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    configureScrollView()
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    toolbarView?.reportMetrics()
  }

  public override func accessibilityPerformEscape() -> Bool {
    guard let stack else { return false }
    return stack.popByEscape(self)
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
    releaseScrollView()
    adjustedScrollView = nil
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
    isDismissingPresentation = false
    appliedSheetDetents = nil
    appliedSheetInitialDetent = -1
    appliedSheetGrabber = nil
    appliedSheetBackdropNone = nil
    appliedSheetHeight = -1
  }

  public func applyScreenProps(from props: DirectPropSet) {
    let n = props.nav
    if n.seen {
      if activityState == 0 && n.activityState != 0 {
        dismissedByNative = false
        userDismissEmitted = false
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
    markChromeNeedsFlush()
  }

  public func registerToolbar(_ toolbar: SvelteToolbarDirectView?) {
    toolbarView = toolbar
    toolbar?.screen = self
    markChromeNeedsFlush()
  }

  public func markChromeNeedsFlush() {
    DirectMountingManager.shared.markDirtyChrome(self)
  }

  public func applyChromeToController() {
    if let header = headerView {
      header.apply(to: controller)
    }
    if let toolbar = toolbarView {
      toolbar.apply(to: controller)
    }
    configureScrollView()
    if let nav = controller.navigationController, nav.topViewController === controller {
      applyBarConfiguration(to: nav, animated: false)
    }
  }

  private static func firstScrollView(in root: UIView, orList: Bool = false) -> DirectScrollView? {
    var queue: [UIView] = []
    queue.reserveCapacity(16)
    for sub in root.subviews { queue.append(sub) }
    var head = 0
    let maxNodes = 128
    while head < queue.count && head < maxNodes {
      let cur = queue[head]
      head += 1
      if let sv = cur as? DirectScrollView, orList || sv.directState.kind == .scroll, !sv.scrollsSideways {
        return sv
      }
      for sub in cur.subviews where queue.count < maxNodes {
        queue.append(sub)
      }
    }
    return nil
  }

  // Under a large or translucent header (`nav-spec.ts` overlay mode), the first `DirectScrollView`
  // runs under the navigation bar; let UIKit inset it by the bar height and drive large-title
  // collapse so body copy never starts at `y=16` behind the header (#185). A `List` pads itself for
  // the bar, so it only takes part for the title.
  private func configureScrollView() {
    let large = headerView?.prefersLargeTitle == true
    let underBar = large || headerView?.isTranslucent == true
    let hasBottomToolbar = (toolbarView != nil) && (toolbarView?.isToolbarHidden == false)
    let nextScroll = underBar ? Self.firstScrollView(in: self) ?? (large ? Self.firstScrollView(in: self, orList: true) : nil) : nil
    if nextScroll !== adjustedScrollView || large != adjustedForLargeTitle { releaseScrollView() }
    adjustedForLargeTitle = large
    if nextScroll !== adjustedScrollView {
      if #available(iOS 15.0, *) {
        controller.setContentScrollView(nextScroll, for: .top)
      }
      adjustedScrollView = nextScroll
    }
    // The header of a screen inside this one is the nearer one.
    if let nextScroll, nextScroll.headerScreen?.isDescendant(of: self) != true {
      nextScroll.restUnderHeader(of: self)
    }
    // Since iOS 26 UIKit draws a large title in the page's scroll view, behind the bar. So while the page is at its top, that
    // view has the bar's background and the bar has none.
    if #available(iOS 26.0, *), let header = headerView {
      header.titleIsInPage = large && nextScroll != nil
      if let nextScroll, nextScroll.headerScreen === self { nextScroll.backLargeTitle(with: large ? header.titleBackground : nil) }
    }
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), let sv = nextScroll ?? ((hasBottomToolbar || toolbarView != nil) ? Self.firstScrollView(in: self) : nil) {
      let hideBottom = !hasBottomToolbar
      if sv.bottomEdgeEffect.isHidden != hideBottom {
        sv.bottomEdgeEffect.isHidden = hideBottom
      }
    }
    #endif
  }

  /// A pooled scroll view may already be another screen's.
  private func releaseScrollView() {
    if let prev = adjustedScrollView, prev.headerScreen === self { prev.restUnderHeader(of: nil) }
  }

  public func applyBarConfiguration(to nav: UINavigationController, animated: Bool) {
    let hideBar = (headerView == nil)
    if nav.isNavigationBarHidden != hideBar {
      nav.setNavigationBarHidden(hideBar, animated: animated)
    }
    let wantLarge = headerView?.prefersLargeTitle ?? false
    if wantLarge && !nav.navigationBar.prefersLargeTitles {
      nav.navigationBar.prefersLargeTitles = true
      // UIKit lays a stack's first bar out before the page has its inset, takes the page for a scrolled one, and starts with a
      // collapsed title.
      if !animated && (adjustedScrollView?.scrollOffset.y ?? 0) < 0.5 { nav.navigationBar.sizeToFit() }
    } else if !wantLarge && nav.navigationBar.prefersLargeTitles && nav.transitionCoordinator?.isInteractive != true {
      let anyLarge = nav.viewControllers.contains {
        (($0 as? DirectScreenController)?.screenView?.headerView?.prefersLargeTitle) == true
      }
      if !anyLarge { nav.navigationBar.prefersLargeTitles = false }
    }
    headerView?.applyBarTint(to: nav.navigationBar)
    configureScrollView()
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
    isDismissingPresentation = false
    appliedSheetDetents = nil
    appliedSheetInitialDetent = -1
    appliedSheetGrabber = nil
    appliedSheetBackdropNone = nil
    appliedSheetHeight = -1
    applyChromeToController()
    let target: UIViewController
    if headerView != nil {
      let nav = modalNavWrapper ?? DirectNavController(rootViewController: controller)
      modalNavWrapper = nav
      let rootAttr = DirectMountingManager.shared.rootView.semanticContentAttribute
      if rootAttr != .unspecified {
        applyDirection(rootAttr)
      }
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

  public func applyDirection(_ attr: UISemanticContentAttribute) {
    if let nav = modalNavWrapper {
      if nav.view.semanticContentAttribute != attr { nav.view.semanticContentAttribute = attr }
      if nav.navigationBar.semanticContentAttribute != attr { nav.navigationBar.semanticContentAttribute = attr }
      if nav.toolbar.semanticContentAttribute != attr { nav.toolbar.semanticContentAttribute = attr }
      nav.navigationBar.setNeedsLayout()
      nav.toolbar.setNeedsLayout()
    }
  }

  public func updateSheetConfiguration() {
    guard let sheet = presentedController?.sheetPresentationController else { return }
    sheet.delegate = self
    let height = directState.height
    if appliedSheetDetents == detents &&
      appliedSheetInitialDetent == initialDetent &&
      appliedSheetGrabber == grabber &&
      appliedSheetBackdropNone == backdropNone &&
      appliedSheetHeight == height {
      return
    }
    let resetSelection =
      appliedSheetDetents == nil ||
      appliedSheetInitialDetent != initialDetent ||
      appliedSheetDetents?.count != detents.count
    appliedSheetDetents = detents
    appliedSheetInitialDetent = initialDetent
    appliedSheetGrabber = grabber
    appliedSheetBackdropNone = backdropNone
    appliedSheetHeight = height

    sheet.prefersGrabberVisible = grabber
    if !detents.isEmpty {
      let contentH = Double(height)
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
      if resetSelection {
        let selIdx = max(0, min(Int(initialDetent), uiDetents.count - 1))
        sheet.selectedDetentIdentifier = uiDetents[selIdx].identifier
      }
      sheet.largestUndimmedDetentIdentifier = backdropNone ? uiDetents.last?.identifier : nil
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

  /// The bars have their new height before the screen has its new `width`, and in a hidden tab only once it is shown.
  public func settleBars(width: CGFloat) {
    guard window != nil, let nav = controller.navigationController, nav.topViewController === controller else { return }
    // UIKit doesn't always expand the large title of a page at its top, and `sizeToFit` collapses one that is expanded.
    let bar = nav.navigationBar
    let collapsed = bar.frame.height <= bar.sizeThatFits(bar.bounds.size).height
    if headerView?.prefersLargeTitle == true && collapsed && (adjustedScrollView?.scrollOffset.y ?? 0) < 0.5 { bar.sizeToFit() }
    headerView?.reportMetrics(width: width)
  }

  public func syncNativeBarItemAccessibility() {
    headerView?.syncNativeBarItemAccessibility()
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
  private struct NavBarAppearanceKey: Hashable {
    let translucent: Bool
    let hideShadow: Bool
    let hasBackground: Bool
    let bgColorArgb: Int32
  }

  private enum TitleViewMode: Equatable {
    case none
    case customSlot(ObjectIdentifier)
    case stackedSubtitle(title: String, subtitle: String)
  }

  private static let defaultOpaqueKey = NavBarAppearanceKey(
    translucent: false,
    hideShadow: false,
    hasBackground: false,
    bgColorArgb: 0
  )
  private static var appearanceCache: [NavBarAppearanceKey: UINavigationBarAppearance] = [:]
  private static var edgeAppearanceCache: [NavBarAppearanceKey: UINavigationBarAppearance] = [:]

  internal static func defaultOpaqueAppearance() -> UINavigationBarAppearance {
    if let cached = appearanceCache[defaultOpaqueKey] { return cached }
    let created = UINavigationBarAppearance()
    created.configureWithOpaqueBackground()
    appearanceCache[defaultOpaqueKey] = created
    return created
  }

  public let directState: DirectNodeState
  public weak var screen: DirectScreenView?

  private var titleText: String?
  private var subtitleText: String?
  private var backTitleText: String?
  private var headerFlags: Int32 = 0
  private var hasTintColor = false
  private var tintColorArgb: Int32 = 0
  private var tintColorValue: UIColor?
  private var hasBgColor = false
  private var bgColorArgb: Int32 = 0
  private var bgColorValue: UIColor?
  private var slots: [DirectHeaderSlotView] = []
  private var searchController: UISearchController?
  private var searchSlotTag: Int32 = 0
  private var searchEventCount: Int32 = 0
  private var lastReportedHeight: CGFloat = -1
  /// The bar's height with its large title expanded, by width.
  private var expandedHeights: [CGFloat: CGFloat] = [:]
  private var chromeDirty = true
  private weak var lastAppliedVC: UIViewController?
  private var currentTitleViewMode: TitleViewMode = .none
  private var stackedTitleContainer: UIStackView?
  private var stackedTitleLabel: UILabel?
  private var stackedSubtitleLabel: UILabel?

  public var prefersLargeTitle: Bool { (headerFlags & 1) != 0 }
  public var isTranslucent: Bool { (headerFlags & 2) != 0 }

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
      let changed = headerFlags != n.headerFlags ||
        titleText != n.title ||
        subtitleText != n.subtitle ||
        backTitleText != n.backTitle ||
        hasTintColor != n.hasTint ||
        tintColorArgb != n.tint ||
        hasBgColor != n.hasBackground ||
        bgColorArgb != n.background
      if changed {
        headerFlags = n.headerFlags
        titleText = n.title
        subtitleText = n.subtitle
        backTitleText = n.backTitle
        hasTintColor = n.hasTint
        tintColorArgb = n.tint
        tintColorValue = n.hasTint ? uiColorFromArgb(n.tint) : nil
        hasBgColor = n.hasBackground
        bgColorArgb = n.background
        bgColorValue = n.hasBackground ? uiColorFromArgb(n.background) : nil
        chromeDirty = true
        screen?.markChromeNeedsFlush()
      }
    }
  }

  public func addSlot(_ slot: DirectHeaderSlotView) {
    slot.header = self
    if !slots.contains(where: { $0 === slot }) { slots.append(slot) }
    expandedHeights = [:]
    chromeDirty = true
    screen?.markChromeNeedsFlush()
  }

  public func removeSlot(_ slot: DirectHeaderSlotView) {
    slots.removeAll { $0 === slot }
    slot.header = nil
    expandedHeights = [:]
    chromeDirty = true
    screen?.markChromeNeedsFlush()
  }

  private static func barButtonItemsEqual(_ a: [UIBarButtonItem]?, _ b: [UIBarButtonItem]?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case (let lhs?, let rhs?):
      guard lhs.count == rhs.count else { return false }
      for i in 0..<lhs.count where lhs[i] !== rhs[i] { return false }
      return true
    default:
      return false
    }
  }

  private func ensureStackedTitleView(title: String, subtitle: String) -> UIStackView {
    if let stack = stackedTitleContainer, let tLbl = stackedTitleLabel, let sLbl = stackedSubtitleLabel {
      if tLbl.text != title { tLbl.text = title }
      if sLbl.text != subtitle { sLbl.text = subtitle }
      return stack
    }
    let tLbl = UILabel()
    tLbl.font = UIFont.preferredFont(forTextStyle: .headline)
    tLbl.adjustsFontForContentSizeCategory = true
    tLbl.textColor = .label
    tLbl.textAlignment = .center
    tLbl.lineBreakMode = .byTruncatingTail
    tLbl.text = title

    let sLbl = UILabel()
    sLbl.font = UIFont.preferredFont(forTextStyle: .caption1)
    sLbl.adjustsFontForContentSizeCategory = true
    sLbl.textColor = .secondaryLabel
    sLbl.textAlignment = .center
    sLbl.lineBreakMode = .byTruncatingTail
    sLbl.text = subtitle

    let stack = UIStackView(arrangedSubviews: [tLbl, sLbl])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 0
    stack.isAccessibilityElement = false
    stackedTitleLabel = tLbl
    stackedSubtitleLabel = sLbl
    stackedTitleContainer = stack
    return stack
  }

  private func applyNativeSubtitleIfAvailable(to item: UINavigationItem, title: String?, subtitle: String?) -> Bool {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let effectiveTitle = (title == nil && subtitle != nil) ? subtitle : titleText
      let effectiveSub = (title == nil && subtitle != nil) ? nil : subtitle
      if item.title != effectiveTitle { item.title = effectiveTitle }
      if item.subtitle != effectiveSub { item.subtitle = effectiveSub }
      if currentTitleViewMode != .none || item.titleView != nil {
        item.titleView = nil
        currentTitleViewMode = .none
      }
      return true
    }
    #endif
    return false
  }

  public func apply(to vc: UIViewController) {
    guard chromeDirty || lastAppliedVC !== vc else { return }
    let vcChanged = (lastAppliedVC !== vc)
    chromeDirty = false
    lastAppliedVC = vc
    if vcChanged {
      currentTitleViewMode = .none
    }
    let item = vc.navigationItem

    if let back = backTitleText {
      if item.backButtonTitle != back { item.backButtonTitle = back }
    } else if item.backButtonTitle != nil {
      item.backButtonTitle = nil
    }
    let hidesBack = (headerFlags & 4) == 0
    if item.hidesBackButton != hidesBack { item.hidesBackButton = hidesBack }
    let largeMode: UINavigationItem.LargeTitleDisplayMode = (headerFlags & 1) != 0 ? .always : .never
    if item.largeTitleDisplayMode != largeMode { item.largeTitleDisplayMode = largeMode }

    let appearanceKey = currentAppearanceKey()
    if appearanceKey == Self.defaultOpaqueKey {
      // Inherit DirectNavController.navigationBar's default opaque appearance so UIKit skips
      // per-item appearance transition diffing on every push/pop (#197).
      if item.standardAppearance != nil { item.standardAppearance = nil }
    } else {
      let appearance: UINavigationBarAppearance
      if let cached = Self.appearanceCache[appearanceKey] {
        appearance = cached
      } else {
        let created = UINavigationBarAppearance()
        if appearanceKey.translucent { created.configureWithDefaultBackground() }
        else { created.configureWithOpaqueBackground() }
        if appearanceKey.hasBackground { created.backgroundColor = bgColorValue }
        if appearanceKey.hideShadow { created.shadowColor = .clear }
        if Self.appearanceCache.count >= 32 {
          Self.appearanceCache.removeAll(keepingCapacity: true)
        }
        Self.appearanceCache[appearanceKey] = created
        appearance = created
      }
      if item.standardAppearance !== appearance { item.standardAppearance = appearance }
    }
    applyEdgeAppearance(to: item, key: appearanceKey)
    if let tint = tintColorValue, let bar = vc.navigationController?.navigationBar, bar.tintColor != tint {
      bar.tintColor = tint
    }

    var leftItems: [UIBarButtonItem] = []
    var rightItems: [UIBarButtonItem] = []
    var titleViewSlot: UIView? = nil
    var activeSearchSlot: DirectHeaderSlotView? = nil

    for slot in slots {
      switch slot.slotKind {
      case 0: leftItems.append(slot.resolveBarItem())
      case 1: titleViewSlot = slot.barView
      case 2: rightItems.append(slot.resolveBarItem())
      case 3: activeSearchSlot = slot
      default: break
      }
    }
    let nextLeft: [UIBarButtonItem]? = leftItems.isEmpty ? nil : leftItems
    if !Self.barButtonItemsEqual(item.leftBarButtonItems, nextLeft) {
      item.leftBarButtonItems = nextLeft
    }
    let nextRight: [UIBarButtonItem]? = rightItems.isEmpty ? nil : rightItems
    if !Self.barButtonItemsEqual(item.rightBarButtonItems, nextRight) {
      item.rightBarButtonItems = nextRight
    }

    let trimmedTitle = (titleText?.isEmpty == false) ? titleText : nil
    let trimmedSub = (subtitleText?.isEmpty == false) ? subtitleText : nil
    if let customSlot = titleViewSlot {
      if item.title != titleText { item.title = titleText }
      #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        if item.subtitle != nil { item.subtitle = nil }
      }
      #endif
      let nextMode = TitleViewMode.customSlot(ObjectIdentifier(customSlot))
      if currentTitleViewMode != nextMode || item.titleView !== customSlot {
        item.titleView = customSlot
        currentTitleViewMode = nextMode
      }
    } else if !applyNativeSubtitleIfAvailable(to: item, title: trimmedTitle, subtitle: trimmedSub) {
      if let t = trimmedTitle, let s = trimmedSub {
        if item.title != t { item.title = t }
        let nextMode = TitleViewMode.stackedSubtitle(title: t, subtitle: s)
        let stacked = ensureStackedTitleView(title: t, subtitle: s)
        if currentTitleViewMode != nextMode || item.titleView !== stacked {
          if item.titleView !== stacked {
            item.titleView = stacked
          }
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
    }

    if let searchSlot = activeSearchSlot {
      let sc = searchController ?? UISearchController(searchResultsController: nil)
      sc.obscuresBackgroundDuringPresentation = false
      sc.searchResultsUpdater = self
      sc.searchBar.delegate = self
      sc.searchBar.placeholder = searchSlot.searchPlaceholder
      searchSlotTag = searchSlot.directState.tag
      searchController = sc
      if item.searchController !== sc { item.searchController = sc }
    } else {
      if item.searchController != nil { item.searchController = nil }
      searchController = nil
    }
  }

  private func currentAppearanceKey() -> NavBarAppearanceKey {
    NavBarAppearanceKey(
      translucent: (headerFlags & 2) != 0,
      hideShadow: (headerFlags & 8) != 0,
      hasBackground: hasBgColor,
      bgColorArgb: bgColorArgb
    )
  }

  /// A large title is drawn in the page, which then has the bar's background behind it.
  internal var titleIsInPage = false {
    didSet { if titleIsInPage != oldValue, let item = lastAppliedVC?.navigationItem { applyEdgeAppearance(to: item, key: currentAppearanceKey()) } }
  }
  internal var titleBackground: UIColor? { bgColorValue ?? (isTranslucent ? nil : .systemBackground) }

  private func applyEdgeAppearance(to item: UINavigationItem, key: NavBarAppearanceKey) {
    guard titleIsInPage else {
      let desired = item.standardAppearance
      if item.scrollEdgeAppearance !== desired { item.scrollEdgeAppearance = desired }
      return
    }
    let edge: UINavigationBarAppearance
    if let cached = Self.edgeAppearanceCache[key] {
      edge = cached
    } else {
      let bar = item.standardAppearance ?? Self.defaultOpaqueAppearance()
      let created = UINavigationBarAppearance(barAppearance: bar)
      created.backgroundEffect = nil
      created.backgroundColor = .clear
      created.shadowColor = .clear
      if Self.edgeAppearanceCache.count >= 32 {
        Self.edgeAppearanceCache.removeAll(keepingCapacity: true)
      }
      Self.edgeAppearanceCache[key] = created
      edge = created
    }
    if item.scrollEdgeAppearance !== edge { item.scrollEdgeAppearance = edge }
  }

  public func reportMetrics(width: CGFloat? = nil) {
    guard let nav = screen?.controller.navigationController else { return }
    var barH = nav.isNavigationBarHidden ? 0 : nav.navigationBar.frame.maxY
    let topInset = nav.view.safeAreaInsets.top
    // Content is padded for the expanded title. On a scrolled page that you come back to, or turn, the title is collapsed.
    let width = width ?? nav.view.bounds.width
    if prefersLargeTitle && barH > 0 {
      barH = max(barH, expandedHeights[width] ?? 0)
      expandedHeights[width] = barH
    }
    if abs(barH - lastReportedHeight) > 0.5 {
      lastReportedHeight = barH
      SvelteDirectBridge.dispatchNavEvent(
        forTag: directState.tag, kind: 6, intArg: 0, f0: Float(barH), f1: Float(topInset), key: nil)
    }
  }

  public func syncNativeBarItemAccessibility() {
    for slot in slots {
      slot.syncNativeBarItemAccessibility()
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
  private static let maxBarSlotHeight: CGFloat = 36
  private static let maxCompactButtonSide: CGFloat = 56
  private static var buttonImageCache: [Int: UIImage] = [:]
  private static var nextSyntheticTouchId: Int32 = 200_000

  public let directState: DirectNodeState
  public weak var header: DirectHeaderView?
  public weak var toolbar: SvelteToolbarDirectView?
  public var slotKind: Int32 = 0 // 0 left, 1 center, 2 right, 3 search, 4 toolbar center
  public var searchPlaceholder: String?

  private let barContainer = DirectBarContainerView()
  private var containerBarItem: UIBarButtonItem?
  private var nativeBarItem: UIBarButtonItem?
  private var activeCompactPressableTag: Int32 = 0
  private var activeCompactEnabled = true
  private var visualDirty = true
  public var barView: UIView { barContainer }
  internal var barContainerView: DirectBarContainerView { barContainer }

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .headerSlot)
    super.init(frame: .zero)
    isHidden = true
    barContainer.clampOverflowingLeafAccessibility = true
    barContainer.onContentLayoutChanged = { [weak self] in
      self?.handleDescendantContentChanged()
    }
  }

  required init?(coder: NSCoder) {
    fatalError("DirectHeaderSlotView does not support NSCoder")
  }

  public func directWillUnmount() {
    nativeBarItem?.target = nil
    activeCompactPressableTag = 0
    activeCompactEnabled = false
  }

  public var directChildContainer: UIView { barContainer.contentHost }

  private func handleDescendantContentChanged() {
    toolbar?.syncCenterSlotLayout()
    if toolbar == nil && (slotKind == 0 || slotKind == 2) {
      visualDirty = true
      header?.markChromeDirty()
      header?.screen?.markChromeNeedsFlush()
    }
  }

  public func applySlotProps(from props: DirectPropSet) {
    let n = props.nav
    var changed = false
    if n.slotSeen && slotKind != n.slot {
      slotKind = n.slot
      changed = true
    }
    if n.searchSeen && searchPlaceholder != n.placeholder {
      searchPlaceholder = n.placeholder
      changed = true
    }
    barContainer.clampOverflowingLeafAccessibility = (slotKind == 0 || slotKind == 1 || slotKind == 2)
    if slotKind == 1 || slotKind == 3 || slotKind == 4 {
      barContainer.disableFixedBarConstraints()
    }
    if changed {
      visualDirty = true
      header?.markChromeDirty()
      header?.screen?.markChromeNeedsFlush()
    }
  }

  public func directDidUpdateLayout() {
    let prev = barContainer.contentSize
    let next = bounds.size
    let sizeChanged = abs(prev.width - next.width) > 0.5 || abs(prev.height - next.height) > 0.5
    if prev != next {
      barContainer.contentSize = next
    }
    guard sizeChanged else { return }
    visualDirty = true
    toolbar?.syncCenterSlotLayout()
    if toolbar == nil && (slotKind == 0 || slotKind == 2) {
      header?.markChromeDirty()
      header?.screen?.markChromeNeedsFlush()
    } else if (prev.width < 0.5 || prev.height < 0.5) && next.width > 0.5 && next.height > 0.5 {
      header?.markChromeDirty()
      header?.screen?.markChromeNeedsFlush()
      toolbar?.screen?.markChromeNeedsFlush()
    }
    if barContainer.superview != nil {
      header?.screen?.controller.navigationController?.navigationBar.setNeedsLayout()
      toolbar?.screen?.controller.navigationController?.toolbar.setNeedsLayout()
    }
  }

  /// Resolves the `UIBarButtonItem` for a left/right navigation bar slot. Uses a true
  /// `customView == nil` native `UIBarButtonItem(image:style:target:action:)` with a process-wide
  /// cached `.alwaysOriginal` `UIImage` for single compact icon/glyph buttons (`bell`, `close`),
  /// avoiding iOS 26/27 `NavigationButtonBar.ItemWrapperView` + `PlatformViewRepresentableAdaptor`
  /// custom-view SwiftUI bridging and `_systemLayoutSizeFittingSize:` Auto Layout solving on every
  /// push/pop. Falls back to `DirectBarContainerView` with fixed `<= 36pt` Auto Layout constraints
  /// for wider or multi-control slots (`Modal`, custom controls) (#197).
  public func resolveBarItem() -> UIBarButtonItem {
    if toolbar == nil, (slotKind == 0 || slotKind == 2), let spec = resolveCompactButtonSpec() {
      activeCompactPressableTag = spec.pressableTag
      activeCompactEnabled = spec.enabled
      if let existing = nativeBarItem {
        if visualDirty {
          visualDirty = false
          let img = cachedCompactButtonImage(spec: spec)
          if existing.image !== img { existing.image = img }
          Self.applyAccessibility(to: existing, spec: spec, slotKind: slotKind)
          syncNativeBarItemAccessibility()
        }
        return existing
      }
      visualDirty = false
      let img = cachedCompactButtonImage(spec: spec)
      let item = UIBarButtonItem(
        image: img,
        style: .plain,
        target: self,
        action: #selector(handleNativeBarItemTap(_:))
      )
      Self.applyAccessibility(to: item, spec: spec, slotKind: slotKind)
      nativeBarItem = item
      return item
    }

    visualDirty = false
    activeCompactPressableTag = 0
    if toolbar == nil && (slotKind == 0 || slotKind == 2) {
      barContainer.enableFixedBarConstraints(maxHeight: Self.maxBarSlotHeight)
    }
    if let existing = containerBarItem {
      return existing
    }
    let item = UIBarButtonItem(customView: barContainer)
    containerBarItem = item
    return item
  }

  private static func applyAccessibility(to item: UIBarButtonItem, spec: CompactButtonSpec, slotKind: Int32) {
    if item.isEnabled != spec.enabled { item.isEnabled = spec.enabled }
    if !item.isAccessibilityElement { item.isAccessibilityElement = true }
    if item.accessibilityLabel != spec.label { item.accessibilityLabel = spec.label }
    if item.accessibilityHint != spec.hint { item.accessibilityHint = spec.hint }
    if item.accessibilityValue != spec.value { item.accessibilityValue = spec.value }
    if item.accessibilityIdentifier != spec.identifier { item.accessibilityIdentifier = spec.identifier }
    let effTraits = spec.traits.isEmpty ? UIAccessibilityTraits.button : spec.traits
    if item.accessibilityTraits != effTraits { item.accessibilityTraits = effTraits }
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      // Match equivalent bar items across pushed/popped screens so iOS 26/27 Liquid Glass keeps
      // the bar platter stable instead of tearing down and re-morphing SDFLayer on every push/pop (#197).
      let stableKey = spec.identifier ?? spec.label ?? "compact"
      let transitionId = "svelte.bar.\(slotKind).\(stableKey)"
      if item.identifier != transitionId { item.identifier = transitionId }
    }
    #endif
  }

  /// Propagates the native `UIBarButtonItem`'s accessibility metadata onto UIKit's realized
  /// `_UIButtonBarButton` view once mounted in `UINavigationBar` so non-VoiceOver accessibility
  /// tree traversals (`SvelteQAAccessibility`) observe the real rendered bar button frame.
  public func syncNativeBarItemAccessibility(allowDeferredRetry: Bool = true) {
    guard let item = nativeBarItem, item.customView == nil else { return }
    let viewSelector = NSSelectorFromString("view")
    guard item.responds(to: viewSelector) else { return }
    guard let barView = item.value(forKey: "view") as? UIView else {
      if allowDeferredRetry {
        DispatchQueue.main.async { [weak self] in
          self?.syncNativeBarItemAccessibility(allowDeferredRetry: false)
        }
      }
      return
    }
    if !barView.isAccessibilityElement { barView.isAccessibilityElement = true }
    if barView.accessibilityLabel != item.accessibilityLabel {
      barView.accessibilityLabel = item.accessibilityLabel
    }
    if barView.accessibilityHint != item.accessibilityHint {
      barView.accessibilityHint = item.accessibilityHint
    }
    if barView.accessibilityValue != item.accessibilityValue {
      barView.accessibilityValue = item.accessibilityValue
    }
    if barView.accessibilityIdentifier != item.accessibilityIdentifier {
      barView.accessibilityIdentifier = item.accessibilityIdentifier
    }
    let effTraits = item.accessibilityTraits.isEmpty ? UIAccessibilityTraits.button : item.accessibilityTraits
    if barView.accessibilityTraits != effTraits {
      barView.accessibilityTraits = effTraits
    }
  }

  @objc private func handleNativeBarItemTap(_ sender: UIBarButtonItem) {
    guard activeCompactEnabled, activeCompactPressableTag != 0 else { return }
    let viewSelector = NSSelectorFromString("view")
    let sourceView = sender.responds(to: viewSelector)
      ? (sender.value(forKey: "view") as? UIView)
      : nil
    Self.dispatchSyntheticTap(forTag: activeCompactPressableTag, sourceView: sourceView)
  }

  private struct CompactButtonSpec {
    let pressableTag: Int32
    let imageWidth: CGFloat
    let imageHeight: CGFloat
    let barWidth: CGFloat
    let barHeight: CGFloat
    let renderLeafOnly: Bool
    let pressableAlpha: CGFloat
    let leafView: UIView?
    let visualKey: Int
    let label: String?
    let hint: String?
    let value: String?
    let identifier: String?
    let traits: UIAccessibilityTraits
    let enabled: Bool
  }

  private func resolveCompactButtonSpec() -> CompactButtonSpec? {
    let slotSize = barContainer.contentSize
    guard slotSize.width > 0.5, slotSize.height > 0.5,
          slotSize.width <= Self.maxCompactButtonSide,
          slotSize.height <= Self.maxCompactButtonSide else { return nil }
    let rootKids = barContainer.contentHost.subviews
    guard rootKids.count == 1, let pressable = rootKids[0] as? DirectView else { return nil }
    let pState = pressable.directState
    guard (pState.viewFlags & DirectViewFlags.clickable) != 0,
          !pressable.isHidden, pressable.alpha > 0.01,
          pressable.transform.isIdentity,
          pressable.accessibilityCustomActions == nil,
          !DirectMountingManager.shared.motionHost.hasTargetBindings(tag: pState.tag) else { return nil }
    let leafKids = pressable.directChildContainer.subviews
    guard leafKids.count == 1 else { return nil }
    let leaf = leafKids[0]
    guard !leaf.isHidden, leaf.alpha > 0.01, leaf.transform.isIdentity,
          leaf.bounds.width > 0.5, leaf.bounds.height > 0.5 else { return nil }

    let barW = ceil(slotSize.width)
    let barH = min(ceil(slotSize.height), Self.maxBarSlotHeight)
    let pressableHasChrome = (UInt32(bitPattern: pState.bgArgb) >> 24) > 0 || pState.borderWidths.0 > 0.01
    let renderLeafOnly = !pressableHasChrome
    let imgW: CGFloat
    let imgH: CGFloat
    if renderLeafOnly {
      imgW = min(Self.maxBarSlotHeight, max(20, ceil(leaf.bounds.width)))
      imgH = min(Self.maxBarSlotHeight, max(20, ceil(leaf.bounds.height)))
    } else {
      imgW = barW
      imgH = barH
    }
    let scale = max(1, UIScreen.main.scale)
    var hasher = Hasher()
    hasher.combine(renderLeafOnly)
    hasher.combine(Int((imgW * 10).rounded()))
    hasher.combine(Int((imgH * 10).rounded()))
    hasher.combine(Int((barW * 10).rounded()))
    hasher.combine(Int((barH * 10).rounded()))
    hasher.combine(Int((scale * 10).rounded()))
    hasher.combine(pState.bgArgb)
    hasher.combine(Int((pState.radii.0 * 10).rounded()))
    hasher.combine(Int((pState.borderWidths.0 * 10).rounded()))
    hasher.combine(pState.borderColorArgb)
    hasher.combine(Int((pressable.alpha * 1000).rounded()))
    hasher.combine(Int((pressable.bounds.width * 10).rounded()))
    hasher.combine(Int((pressable.bounds.height * 10).rounded()))
    hasher.combine(Int((leaf.frame.origin.x * 10).rounded()))
    hasher.combine(Int((leaf.frame.origin.y * 10).rounded()))
    hasher.combine(Int((leaf.frame.size.width * 10).rounded()))
    hasher.combine(Int((leaf.frame.size.height * 10).rounded()))
    hasher.combine(Int((leaf.alpha * 1000).rounded()))

    if let leafView = leaf as? DirectView {
      let lState = leafView.directState
      guard leafView.subviews.isEmpty,
            (lState.viewFlags & DirectViewFlags.clickable) == 0,
            !DirectMountingManager.shared.motionHost.hasTargetBindings(tag: lState.tag) else { return nil }
      hasher.combine(1)
      hasher.combine(lState.bgArgb)
      hasher.combine(Int((lState.radii.0 * 10).rounded()))
      hasher.combine(Int((lState.radii.1 * 10).rounded()))
      hasher.combine(Int((lState.radii.2 * 10).rounded()))
      hasher.combine(Int((lState.radii.3 * 10).rounded()))
      hasher.combine(Int((lState.borderWidths.0 * 10).rounded()))
      hasher.combine(lState.borderColorArgb)
      hasher.combine(leafView.layer.cornerCurve == .circular)
    } else if let leafText = leaf as? DirectTextView {
      let lState = leafText.directState
      guard leafText.subviews.isEmpty,
            (lState.viewFlags & DirectViewFlags.clickable) == 0,
            !DirectMountingManager.shared.motionHost.hasTargetBindings(tag: lState.tag),
            (leafText.accessibilityLabel?.count ?? 0) <= 3 else { return nil }
      hasher.combine(2)
      hasher.combine(leafText.visualCacheFingerprint())
    } else {
      return nil
    }

    let traits = pressable.accessibilityTraits
    return CompactButtonSpec(
      pressableTag: pState.tag,
      imageWidth: imgW,
      imageHeight: imgH,
      barWidth: barW,
      barHeight: barH,
      renderLeafOnly: renderLeafOnly,
      pressableAlpha: pressable.alpha,
      leafView: leaf,
      visualKey: hasher.finalize(),
      label: pressable.accessibilityLabel,
      hint: pressable.accessibilityHint,
      value: pressable.accessibilityValue,
      identifier: pressable.accessibilityIdentifier,
      traits: traits,
      enabled: !traits.contains(.notEnabled)
    )
  }

  private func cachedCompactButtonImage(spec: CompactButtonSpec) -> UIImage {
    if let cached = Self.buttonImageCache[spec.visualKey] {
      return cached
    }
    let fmt = UIGraphicsImageRendererFormat()
    fmt.opaque = false
    fmt.scale = max(1, UIScreen.main.scale)
    let imgSize = CGSize(width: spec.imageWidth, height: spec.imageHeight)
    let raw: UIImage
    if spec.renderLeafOnly, let leaf = spec.leafView {
      leaf.contentScaleFactor = fmt.scale
      raw = UIGraphicsImageRenderer(size: imgSize, format: fmt).image { ctx in
        let dx = (imgSize.width - leaf.bounds.width) * 0.5
        let dy = (imgSize.height - leaf.bounds.height) * 0.5
        ctx.cgContext.saveGState()
        ctx.cgContext.translateBy(x: dx, y: dy)
        if spec.pressableAlpha < 0.999 {
          ctx.cgContext.setAlpha(spec.pressableAlpha)
        }
        leaf.layer.render(in: ctx.cgContext)
        ctx.cgContext.restoreGState()
      }
    } else {
      let barSize = CGSize(width: spec.barWidth, height: spec.barHeight)
      barContainer.bounds = CGRect(origin: .zero, size: barSize)
      barContainer.layoutSubviews()
      barContainer.contentScaleFactor = fmt.scale
      for child in barContainer.contentHost.subviews {
        child.contentScaleFactor = fmt.scale
        for leaf in child.subviews {
          leaf.contentScaleFactor = fmt.scale
        }
      }
      raw = UIGraphicsImageRenderer(size: barSize, format: fmt).image { ctx in
        barContainer.layer.render(in: ctx.cgContext)
      }
    }
    let img = raw.withRenderingMode(.alwaysOriginal)
    if Self.buttonImageCache.count >= 32 {
      Self.buttonImageCache.removeAll(keepingCapacity: true)
    }
    Self.buttonImageCache[spec.visualKey] = img
    return img
  }

  private static func dispatchSyntheticTap(forTag tag: Int32, sourceView: UIView?) {
    guard tag != 0 else { return }
    let touchId = nextSyntheticTouchId
    nextSyntheticTouchId = nextSyntheticTouchId >= 300_000 ? 200_000 : (nextSyntheticTouchId + 1)
    let root = DirectMountingManager.shared.rootView
    let localCenter: CGPoint
    let pageCenter: CGPoint
    if let view = sourceView {
      localCenter = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
      pageCenter = view.convert(localCenter, to: root)
    } else {
      localCenter = .zero
      pageCenter = .zero
    }
    let nowMs = CACurrentMediaTime() * 1000.0
    let targets: [Int32] = [tag]
    let ids: [Int32] = [touchId]
    let px: [Float] = [Float(pageCenter.x)]
    let py: [Float] = [Float(pageCenter.y)]
    let lx: [Float] = [Float(localCenter.x)]
    let ly: [Float] = [Float(localCenter.y)]
    SvelteDirectBridge.dispatchTouch(
      forTag: tag, kind: 0, timestampMs: nowMs, changedIndex: 0, touchCount: 1,
      targets: targets, identifiers: ids, pageX: px, pageY: py, localX: lx, localY: ly)
    SvelteDirectBridge.dispatchTouch(
      forTag: tag, kind: 2, timestampMs: nowMs + 1.0, changedIndex: 0, touchCount: 1,
      targets: targets, identifiers: ids, pageX: px, pageY: py, localX: lx, localY: ly)
  }
}

// MARK: - Kinds 14, 15, 16: DirectTabsView, DirectTabView, DirectTabIconView

public final class DirectTabsView: UIView, DirectNodeView, UITabBarControllerDelegate {
  public let directState: DirectNodeState
  public let tabController = UITabBarController()

  private var tabs: [DirectTabView] = []
  private var selectedIndexValue: Int = 0
  fileprivate var labelsHidden = false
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

  // The first layout of a cold start comes before the screen around the tabs has its controller. Without a parent, UIKit
  // gives the tabs no safe area, and a header inside one is drawn over the status bar.
  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { attachIfNeeded() }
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
    let rootAttr = DirectMountingManager.shared.rootView.semanticContentAttribute
    if rootAttr != .unspecified {
      applyDirection(rootAttr)
    }
  }

  public func applyDirection(_ attr: UISemanticContentAttribute) {
    if tabController.view.semanticContentAttribute != attr {
      tabController.view.semanticContentAttribute = attr
    }
    if tabController.tabBar.semanticContentAttribute != attr {
      tabController.tabBar.semanticContentAttribute = attr
    }
    tabController.tabBar.setNeedsLayout()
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
  private var uriIconImage: UIImage?
  private var uriSelectedIconImage: UIImage?
  private var snippetIconImage: UIImage?
  var snippetIconDirty = true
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
      iconIsView = n.iconIsView
      badgeKind = n.badgeKind
      badgeText = n.badgeText
      tabDisabled = n.tabDisabled
      if iconIsView {
        iconUri = nil
        selectedIconUri = nil
        uriIconImage = nil
        uriSelectedIconImage = nil
      } else {
        let maxPx = Int((Self.iconPointSize * UIScreen.main.scale).rounded(.up))
        syncUriIcon(n.iconUri, maxPx: maxPx, uriPath: \.iconUri, imagePath: \.uriIconImage)
        syncUriIcon(n.selectedIconUri, maxPx: maxPx, uriPath: \.selectedIconUri, imagePath: \.uriSelectedIconImage)
      }
    }
  }

  private static let iconPointSize: CGFloat = 24

  fileprivate static func renderTemplate(size: CGSize, _ draw: (UIGraphicsImageRendererContext) -> Void) -> UIImage {
    let fmt = UIGraphicsImageRendererFormat()
    fmt.opaque = false
    fmt.scale = UIScreen.main.scale
    return UIGraphicsImageRenderer(size: size, format: fmt).image(actions: draw).withRenderingMode(.alwaysTemplate)
  }

  fileprivate static func renderTemplateImage(from source: UIImage) -> UIImage {
    let pt = iconPointSize
    return renderTemplate(size: CGSize(width: pt, height: pt)) { _ in
      let sw = max(1, source.size.width)
      let sh = max(1, source.size.height)
      let scale = min(pt / sw, pt / sh)
      let dw = sw * scale
      let dh = sh * scale
      source.draw(in: CGRect(x: (pt - dw) * 0.5, y: (pt - dh) * 0.5, width: dw, height: dh))
    }
  }

  private func syncUriIcon(
    _ nextUri: String?,
    maxPx: Int,
    uriPath: ReferenceWritableKeyPath<DirectTabView, String?>,
    imagePath: ReferenceWritableKeyPath<DirectTabView, UIImage?>
  ) {
    if self[keyPath: uriPath] == nextUri { return }
    self[keyPath: uriPath] = nextUri
    self[keyPath: imagePath] = nil
    guard let uri = nextUri, !uri.isEmpty else { return }
    DirectImageCache.shared.load(uri: uri, targetMaxPixel: maxPx, headers: nil, cacheKey: nil, cachePolicy: 0) { [weak self] img, _ in
      guard let self, !self.iconIsView, self[keyPath: uriPath] == uri else { return }
      self[keyPath: imagePath] = img.map { Self.renderTemplateImage(from: $0) }
      self.applyItem(labelsHidden: self.tabs?.labelsHidden ?? false)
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

  private func refreshSnippetIcon() {
    guard iconIsView, let iv = iconView, !iv.subviews.isEmpty else { return }
    if !snippetIconDirty { return }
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
    let canvasSize = CGSize(width: max(Self.iconPointSize, contentW), height: max(Self.iconPointSize, contentH))
    let img = Self.renderTemplate(size: canvasSize) { ctx in
      ctx.cgContext.translateBy(x: (canvasSize.width - contentW) * 0.5, y: (canvasSize.height - contentH) * 0.5)
      iv.layer.render(in: ctx.cgContext)
    }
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
    if !hadImage && item.image != nil, let tabs, !(tabs.tabController.viewControllers?.isEmpty ?? true) {
      tabs.tabController.tabBar.setNeedsLayout()
    }
  }
}

public final class DirectTabIconView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var tab: DirectTabView?

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .tabIcon)
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectTabIconView does not support NSCoder")
  }
}

// MARK: - Kinds 17 & 18: SvelteToolbarDirectView & SvelteToolbarDirectItemView (matched by `/SvelteToolbar/` in `a11y.ts`)

@objc(SvelteToolbarCenterView)
private final class SvelteToolbarCenterView: UIView {
  private struct CenterMetrics: Equatable {
    var width: CGFloat
    var minWidth: CGFloat
    var height: CGFloat
    var widthPriority: Float
    var minWidthPriority: Float
    var alignContentMidX: CGFloat?

    static let zero = CenterMetrics(
      width: 0, minWidth: 0, height: 0,
      widthPriority: UILayoutPriority.defaultLow.rawValue,
      minWidthPriority: UILayoutPriority.defaultHigh.rawValue,
      alignContentMidX: nil
    )
  }

  private let inner: DirectBarContainerView
  private var preferredWidthConstraint: NSLayoutConstraint!
  private var minWidthConstraint: NSLayoutConstraint!
  private var heightConstraint: NSLayoutConstraint!
  private var lastMetrics: CenterMetrics = .zero

  init(inner: DirectBarContainerView) {
    self.inner = inner
    super.init(frame: .zero)
    // iOS 26/27 Liquid Glass `UIToolbar` sizes custom `UIBarButtonItem` views with Auto Layout:
    // keep `translatesAutoresizingMaskIntoConstraints = false` and drive explicit width/height
    // constraints from `syncSize()` so the center control never collapses or pushes trailing items
    // into `"•••"` overflow (#179).
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = true
    inner.translatesAutoresizingMaskIntoConstraints = false
    addSubview(inner)
    NSLayoutConstraint.activate([
      inner.leadingAnchor.constraint(equalTo: leadingAnchor),
      inner.trailingAnchor.constraint(equalTo: trailingAnchor),
      inner.topAnchor.constraint(equalTo: topAnchor),
      inner.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    preferredWidthConstraint = widthAnchor.constraint(equalToConstant: 0)
    preferredWidthConstraint.priority = .defaultLow
    minWidthConstraint = widthAnchor.constraint(greaterThanOrEqualToConstant: 0)
    minWidthConstraint.priority = UILayoutPriority(999)
    heightConstraint = heightAnchor.constraint(equalToConstant: 36)
    heightConstraint.priority = .defaultHigh
    setContentHuggingPriority(.defaultLow, for: .horizontal)
    setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    setContentHuggingPriority(.defaultHigh, for: .vertical)
    setContentCompressionResistancePriority(.defaultHigh, for: .vertical)
    _ = syncSize()
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarCenterView does not support NSCoder")
  }

  override var intrinsicContentSize: CGSize {
    lastMetrics.width > 0 ? CGSize(width: lastMetrics.width, height: lastMetrics.height) : .zero
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    intrinsicContentSize
  }

  private func computeMetrics() -> CenterMetrics {
    let slotSize = inner.contentSize
    let occupied = inner.occupiedContentRect()
    if let occ = occupied, occ.width > 0.5, slotSize.width > 0.5, occ.width < slotSize.width - 1.0 {
      // Intrinsic content (e.g. `List | Grid` segmented control) is narrower than Yoga's `flex: 1`
      // slot: size the glass capsule tightly to the content and align its midpoint so trailing
      // toolbar buttons (`Send`) always fit cleanly inside 375pt iPhone SE width.
      let w = ceil(occ.width)
      let minW = min(w, 160)
      let h = max(36, ceil(max(slotSize.height, occ.height)))
      return CenterMetrics(
        width: w,
        minWidth: minW,
        height: h,
        widthPriority: UILayoutPriority.defaultHigh.rawValue,
        minWidthPriority: 999,
        alignContentMidX: occ.midX
      )
    }
    let rawW = max(slotSize.width, occupied?.width ?? 0)
    if rawW > 0.5 {
      // Full-width center content (or parent layout before children lay out): allow horizontal
      // compression (`defaultLow`) while protecting a non-zero minimum width so UIKit neither
      // collapses the center view nor overflows trailing items into `"•••"`.
      let w = ceil(rawW)
      let minW = min(w, 120)
      let h = max(36, ceil(max(slotSize.height, occupied?.height ?? 0)))
      return CenterMetrics(
        width: w,
        minWidth: minW,
        height: h,
        widthPriority: UILayoutPriority.defaultLow.rawValue,
        minWidthPriority: UILayoutPriority.defaultHigh.rawValue,
        alignContentMidX: nil
      )
    }
    return .zero
  }

  @discardableResult
  func syncSize() -> Bool {
    let next = computeMetrics()
    if next == lastMetrics { return false }
    lastMetrics = next
    inner.alignContentMidX = next.alignContentMidX
    if next.width > 0 {
      if preferredWidthConstraint.priority.rawValue != next.widthPriority {
        preferredWidthConstraint.isActive = false
        preferredWidthConstraint.priority = UILayoutPriority(next.widthPriority)
      }
      preferredWidthConstraint.constant = next.width
      preferredWidthConstraint.isActive = true
      if minWidthConstraint.priority.rawValue != next.minWidthPriority {
        minWidthConstraint.isActive = false
        minWidthConstraint.priority = UILayoutPriority(next.minWidthPriority)
      }
      minWidthConstraint.constant = next.minWidth
      minWidthConstraint.isActive = true
      heightConstraint.constant = next.height
      heightConstraint.isActive = true
    } else {
      preferredWidthConstraint.isActive = false
      minWidthConstraint.isActive = false
      heightConstraint.isActive = false
    }
    invalidateIntrinsicContentSize()
    inner.setNeedsLayout()
    setNeedsLayout()
    return true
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
  private var centerBarItem: UIBarButtonItem?
  private let spaceBefore = UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
  private let spaceAfter = UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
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
    if let slot {
      slot.barContainerView.disableFixedBarConstraints()
      slot.barContainerView.clampOverflowingLeafAccessibility = false
      let wrapper = SvelteToolbarCenterView(inner: slot.barContainerView)
      centerWrapper = wrapper
      centerBarItem = UIBarButtonItem(customView: wrapper)
    } else {
      centerWrapper = nil
      centerBarItem = nil
    }
    screen?.applyChromeToController()
  }

  public func syncCenterSlotLayout() {
    let changed = centerWrapper?.syncSize() ?? false
    if changed, let nav = screen?.controller.navigationController {
      nav.toolbar.setNeedsLayout()
      if nav.toolbar.window != nil {
        nav.toolbar.layoutIfNeeded()
      }
    }
  }

  public func apply(to vc: UIViewController) {
    _ = centerWrapper?.syncSize()
    var built: [UIBarButtonItem] = []
    built.reserveCapacity(items.count + (centerBarItem != nil ? 2 : 0))
    var insertedCenter = false
    for item in items {
      if item.isSpacerItem, let cbi = centerBarItem, !insertedCenter {
        built.append(spaceBefore)
        built.append(cbi)
        built.append(spaceAfter)
        insertedCenter = true
      } else {
        built.append(item.buildBarButtonItem())
      }
    }
    if let cbi = centerBarItem, !insertedCenter {
      built.append(spaceBefore)
      built.append(cbi)
      built.append(spaceAfter)
    }
    if vc.toolbarItems != built {
      vc.setToolbarItems(built, animated: false)
    }
  }

  public func applyAppearance(to toolbar: UIToolbar) {
    let app = UIToolbarAppearance()
    if translucent { app.configureWithDefaultBackground() }
    else { app.configureWithOpaqueBackground() }
    if let bg = bgColorVal { app.backgroundColor = bg }
    toolbar.standardAppearance = app
    toolbar.compactAppearance = app
    toolbar.scrollEdgeAppearance = app
    toolbar.compactScrollEdgeAppearance = app
    if let tint = tintColorVal { toolbar.tintColor = tint }
  }

  /// How far the bar reaches up from the bottom of the screen, as UIKit tells the page. The `UIToolbar` itself is as high as
  /// the whole screen since iOS 26, and leaves the home indicator out before.
  public func reportMetrics() {
    guard let screen, let nav = screen.controller.navigationController,
          nav.topViewController === screen.controller, !nav.isToolbarHidden else { return }
    let h = screen.safeAreaInsets.bottom
    let inset = nav.view.safeAreaInsets.bottom
    // Until the screen is laid out with the bar, this is the inset alone, or on iOS 26 more than the screen.
    guard h > inset, h < screen.bounds.height, abs(h - lastReportedHeight) > 0.5 else { return }
    lastReportedHeight = h
    SvelteDirectBridge.dispatchNavEvent(
      forTag: directState.tag, kind: 6, intArg: 0, f0: Float(h), f1: Float(inset), key: nil)
  }

  public func itemPressed(_ item: SvelteToolbarDirectItemView) {
    guard let idx = items.firstIndex(where: { $0 === item }) else { return }
    SvelteDirectBridge.dispatchNavEvent(
      forTag: directState.tag, kind: 8, intArg: Int32(idx), f0: 0, f1: 0, key: item.itemKey ?? "")
  }

  public func applyDirection(_ attr: UISemanticContentAttribute) {
    for item in items {
      item.applyDirection(attr)
    }
    screen?.controller.navigationController?.toolbar.setNeedsLayout()
  }
}

@objc(SvelteToolbarButton)
private final class SvelteToolbarButton: UIControl {
  private static let minWidthPt: CGFloat = 44
  private static let minHeightPt: CGFloat = 38
  private static let iconPointSize: CGFloat = 24

  private let iconView = UIImageView()
  private let titleLabel = UILabel()
  private weak var hostedContainer: DirectBarContainerView?
  private var badgeLabel: UILabel?
  private var badgeKind: Int32 = 0
  private var badgeText: String?
  private var hasIconSlot = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    isAccessibilityElement = true
    accessibilityTraits = [.button]
    setContentHuggingPriority(.required, for: .horizontal)
    setContentCompressionResistancePriority(.required, for: .horizontal)
    setContentHuggingPriority(.defaultHigh, for: .vertical)
    setContentCompressionResistancePriority(.defaultHigh, for: .vertical)

    iconView.contentMode = .center
    iconView.isUserInteractionEnabled = false
    iconView.isHidden = true
    addSubview(iconView)

    titleLabel.adjustsFontForContentSizeCategory = true
    titleLabel.textAlignment = .center
    titleLabel.isUserInteractionEnabled = false
    titleLabel.isHidden = true
    titleLabel.textColor = tintColor
    addSubview(titleLabel)
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarButton does not support NSCoder")
  }

  func configure(
    icon: UIImage?,
    expectsIcon: Bool,
    title: String?,
    host: DirectBarContainerView?,
    badgeKind nextBadgeKind: Int32,
    badgeText nextBadgeText: String?,
    enabled: Bool,
    a11yLabel: String?,
    a11yIdentifier: String?
  ) {
    var layoutDirty = false
    if hostedContainer !== host {
      hostedContainer?.removeFromSuperview()
      hostedContainer = host
      if let host {
        // Custom snippet icons (e.g. `Flag`) are visual content owned by this `UIControl` so taps
        // and VoiceOver focus/activation hit the toolbar item cleanly (#179).
        host.isUserInteractionEnabled = false
        host.accessibilityElementsHidden = true
        host.translatesAutoresizingMaskIntoConstraints = true
        insertSubview(host, at: 0)
      }
      layoutDirty = true
    }

    let shownIcon = (host == nil) ? icon : nil
    if iconView.image !== shownIcon {
      iconView.image = shownIcon
      iconView.isHidden = (shownIcon == nil)
      layoutDirty = true
    }

    let nextHasIcon = (host != nil) || (shownIcon != nil) || expectsIcon
    if hasIconSlot != nextHasIcon {
      hasIconSlot = nextHasIcon
      layoutDirty = true
    }

    let trimmedTitle = (title?.isEmpty == false) ? title : nil
    if titleLabel.text != trimmedTitle {
      titleLabel.text = trimmedTitle
      titleLabel.isHidden = (trimmedTitle == nil)
      layoutDirty = true
    }
    let desiredFont = UIFont.preferredFont(forTextStyle: hasIconSlot ? .caption2 : .body)
    if titleLabel.font != desiredFont {
      titleLabel.font = desiredFont
      layoutDirty = true
    }
    titleLabel.textColor = tintColor

    if badgeKind != nextBadgeKind || badgeText != nextBadgeText {
      badgeKind = nextBadgeKind
      badgeText = nextBadgeText
      if badgeKind != 0 {
        let lbl = badgeLabel ?? {
          let b = UILabel()
          b.backgroundColor = .systemRed
          b.textColor = .white
          b.font = .systemFont(ofSize: 11, weight: .semibold)
          b.textAlignment = .center
          b.clipsToBounds = true
          b.isUserInteractionEnabled = false
          addSubview(b)
          badgeLabel = b
          return b
        }()
        lbl.text = (badgeKind == 2) ? badgeText : nil
        lbl.isHidden = false
      } else {
        badgeLabel?.isHidden = true
      }
      layoutDirty = true
    }

    if isEnabled != enabled {
      isEnabled = enabled
    }
    accessibilityTraits = enabled ? [.button] : [.button, .notEnabled]
    accessibilityLabel = a11yLabel
    accessibilityIdentifier = a11yIdentifier
    updateLook()

    if layoutDirty {
      invalidateIntrinsicContentSize()
      setNeedsLayout()
    }
  }

  func contentSizeDidChange() {
    invalidateIntrinsicContentSize()
    setNeedsLayout()
  }

  private func hostedSize() -> CGSize {
    if let host = hostedContainer {
      if host.contentSize.width > 0.5 && host.contentSize.height > 0.5 {
        return host.contentSize
      }
      if let occ = host.occupiedContentRect() {
        return occ.size
      }
      return CGSize(width: Self.iconPointSize, height: Self.iconPointSize)
    }
    return hasIconSlot ? CGSize(width: Self.iconPointSize, height: Self.iconPointSize) : .zero
  }

  private func titleSize() -> CGSize {
    guard !titleLabel.isHidden else { return .zero }
    let sz = titleLabel.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude))
    return CGSize(width: ceil(sz.width), height: ceil(sz.height))
  }

  override var intrinsicContentSize: CGSize {
    let hosted = hostedSize()
    let title = titleSize()
    let gap: CGFloat = (hosted.height > 0 && title.height > 0) ? 1 : 0
    return CGSize(
      width: ceil(max(max(hosted.width, title.width), Self.minWidthPt)),
      height: ceil(max(hosted.height + gap + title.height, Self.minHeightPt))
    )
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    intrinsicContentSize
  }

  private static func roundToPixel(_ value: CGFloat) -> CGFloat {
    let scale = max(1, UIScreen.main.scale)
    return (value * scale).rounded() / scale
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let b = bounds.size
    let hosted = hostedSize()
    let title = titleSize()
    let gap: CGFloat = (hosted.height > 0 && title.height > 0) ? 1 : 0
    let top = (b.height - (hosted.height + gap + title.height)) * 0.5
    let imageFrame = CGRect(
      x: Self.roundToPixel((b.width - hosted.width) * 0.5),
      y: Self.roundToPixel(top),
      width: hosted.width,
      height: hosted.height
    )
    let titleFrame = CGRect(
      x: Self.roundToPixel((b.width - title.width) * 0.5),
      y: Self.roundToPixel(top + hosted.height + gap),
      width: title.width,
      height: title.height
    )
    if let host = hostedContainer {
      host.frame = imageFrame
    } else {
      iconView.frame = imageFrame
    }
    titleLabel.frame = titleFrame

    if let badge = badgeLabel, !badge.isHidden {
      let isDot = (badgeKind == 1)
      let bh: CGFloat = isDot ? 8 : 16
      let bw: CGFloat = isDot ? 8 : max(bh, ceil(badge.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: bh)).width) + 10)
      var anchor = hasIconSlot ? imageFrame : titleFrame
      if let host = hostedContainer, let occ = host.occupiedContentRect() {
        anchor = CGRect(
          x: imageFrame.origin.x + occ.origin.x,
          y: imageFrame.origin.y + occ.origin.y,
          width: occ.width,
          height: occ.height
        )
      }
      let rootAttr = DirectMountingManager.shared.rootView.semanticContentAttribute
      let rtl: Bool
      if rootAttr == .forceRightToLeft {
        rtl = true
      } else if rootAttr == .forceLeftToRight {
        rtl = false
      } else {
        rtl = (effectiveUserInterfaceLayoutDirection == .rightToLeft)
      }
      let bx = rtl ? (anchor.minX - bw * 0.6) : (anchor.maxX - bw * 0.4)
      badge.frame = CGRect(
        x: Self.roundToPixel(bx),
        y: Self.roundToPixel(anchor.minY - bh * 0.4),
        width: bw,
        height: bh
      )
      badge.layer.cornerRadius = bh * 0.5
    }
  }

  private func updateLook() {
    alpha = !isEnabled ? 0.4 : (isHighlighted ? 0.5 : 1.0)
  }

  override var isHighlighted: Bool {
    didSet { updateLook() }
  }

  override var isEnabled: Bool {
    didSet {
      accessibilityTraits = isEnabled ? [.button] : [.button, .notEnabled]
      updateLook()
    }
  }

  override func tintColorDidChange() {
    super.tintColorDidChange()
    titleLabel.textColor = tintColor
  }
}

@objc(SvelteToolbarDirectItemView)
public final class SvelteToolbarDirectItemView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  public weak var toolbar: SvelteToolbarDirectView?
  public var itemKey: String?

  private var itemTitle: String?
  private var itemIconUri: String?
  private var itemIconIsView = false
  private var itemBadgeKind: Int32 = 0
  private var itemBadgeText: String?
  private var itemDisabled = false
  private var itemSpacer = false
  private var explicitA11yLabel: String?
  private var explicitTestID: String?
  private var uriIconImage: UIImage?
  private let barContainer = DirectBarContainerView()
  private var spacerBarItem: UIBarButtonItem?
  private var buttonControl: SvelteToolbarButton?
  private var buttonBarItem: UIBarButtonItem?

  public var isSpacerItem: Bool { itemSpacer }

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .toolbarItem)
    super.init(frame: .zero)
    isHidden = true
    barContainer.translatesAutoresizingMaskIntoConstraints = true
    barContainer.clampOverflowingLeafAccessibility = false
    barContainer.onContentLayoutChanged = { [weak self] in
      self?.handleSnippetLayoutChanged()
    }
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteToolbarDirectItemView does not support NSCoder")
  }

  public var directChildContainer: UIView { barContainer.contentHost }

  public func applyToolbarItemProps(from props: DirectPropSet) {
    explicitA11yLabel = props.label
    explicitTestID = props.testID
    let n = props.nav
    if n.itemSeen {
      itemKey = n.itemKey
      itemTitle = n.itemTitle
      itemIconIsView = n.itemIconIsView
      itemBadgeKind = n.itemBadgeKind
      itemBadgeText = n.itemBadgeText
      itemDisabled = n.itemDisabled
      itemSpacer = n.itemSpacer
      if itemIconIsView {
        itemIconUri = nil
        uriIconImage = nil
      } else {
        syncUriIcon(n.itemIconUri)
      }
    }
    syncButtonAppearance()
    toolbar?.screen?.applyChromeToController()
  }

  public func directDidUpdateLayout() {
    barContainer.contentSize = bounds.size
    handleSnippetLayoutChanged()
  }

  private func handleSnippetLayoutChanged() {
    syncButtonAppearance()
    buttonControl?.contentSizeDidChange()
    toolbar?.screen?.controller.navigationController?.toolbar.setNeedsLayout()
  }

  private func syncUriIcon(_ nextUri: String?) {
    if itemIconUri == nextUri { return }
    itemIconUri = nextUri
    uriIconImage = nil
    guard let uri = nextUri, !uri.isEmpty else { return }
    let maxPx = Int((24.0 * max(1, UIScreen.main.scale)).rounded(.up))
    DirectImageCache.shared.load(uri: uri, targetMaxPixel: maxPx, headers: nil, cacheKey: nil, cachePolicy: 0) { [weak self] img, _ in
      guard let self, !self.itemIconIsView, self.itemIconUri == uri else { return }
      self.uriIconImage = img.map { DirectTabView.renderTemplateImage(from: $0) }
      self.syncButtonAppearance()
      self.toolbar?.screen?.controller.navigationController?.toolbar.setNeedsLayout()
    }
  }

  private func resolveAccessibilityLabel() -> String? {
    if let explicit = explicitA11yLabel, !explicit.isEmpty {
      return explicit
    }
    if let title = itemTitle, !title.isEmpty {
      if itemBadgeKind == 1 {
        return "\(title), new items"
      }
      if itemBadgeKind == 2, let b = itemBadgeText, !b.isEmpty {
        return "\(title), \(b)"
      }
      return title
    }
    if let key = itemKey, !key.isEmpty {
      return key
    }
    return nil
  }

  private func syncButtonAppearance() {
    guard !itemSpacer, let btn = buttonControl else { return }
    let hasHost = itemIconIsView || !barContainer.contentHost.subviews.isEmpty
    let expectsIcon = hasHost || (itemIconUri?.isEmpty == false)
    btn.configure(
      icon: hasHost ? nil : uriIconImage,
      expectsIcon: expectsIcon,
      title: itemTitle,
      host: hasHost ? barContainer : nil,
      badgeKind: itemBadgeKind,
      badgeText: itemBadgeText,
      enabled: !itemDisabled,
      a11yLabel: resolveAccessibilityLabel(),
      a11yIdentifier: explicitTestID
    )
    buttonBarItem?.isEnabled = !itemDisabled
  }

  public func buildBarButtonItem() -> UIBarButtonItem {
    if itemSpacer {
      if let existing = spacerBarItem { return existing }
      let s = UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
      spacerBarItem = s
      return s
    }
    if buttonControl == nil {
      let btn = SvelteToolbarButton(frame: .zero)
      let rootAttr = DirectMountingManager.shared.rootView.semanticContentAttribute
      if rootAttr != .unspecified {
        btn.semanticContentAttribute = rootAttr
      }
      btn.addTarget(self, action: #selector(onTap), for: .touchUpInside)
      buttonControl = btn
      buttonBarItem = UIBarButtonItem(customView: btn)
    }
    syncButtonAppearance()
    return buttonBarItem!
  }

  public func applyDirection(_ attr: UISemanticContentAttribute) {
    if let btn = buttonControl {
      if btn.semanticContentAttribute != attr {
        btn.semanticContentAttribute = attr
      }
      btn.setNeedsLayout()
    }
  }

  @objc private func onTap() {
    toolbar?.itemPressed(self)
  }
}

import UIKit

/// Direct Engine switch (`Kind::kSwitch`), named `SvelteEngineSwitch` so `a11y.ts` (`/Switch/`) recognizes it.
@objc(SvelteEngineSwitch)
public final class DirectSwitchView: UISwitch, DirectNodeView {
  public let directState: DirectNodeState
  private var suppressingEvent = false

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .switchControl)
    super.init(frame: .zero)
    addTarget(self, action: #selector(onValueChanged), for: .valueChanged)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectSwitchView does not support NSCoder")
  }

  public func applySwitchProps(from props: DirectPropSet) {
    let v = props.views
    suppressingEvent = true
    if isOn != v.switchValue {
      setOn(v.switchValue, animated: window != nil)
    }
    suppressingEvent = false
    isEnabled = v.switchEnabled
    thumbTintColor = v.hasThumb ? uiColorFromArgb(v.thumb) : nil
    if v.hasTrackTrue {
      onTintColor = uiColorFromArgb(v.trackTrue)
    } else if v.hasTrackTint {
      onTintColor = uiColorFromArgb(v.trackTint)
    } else {
      onTintColor = nil
    }
    if v.hasTrackFalse {
      tintColor = uiColorFromArgb(v.trackFalse)
      backgroundColor = uiColorFromArgb(v.trackFalse)
      layer.cornerRadius = bounds.height * 0.5
    } else {
      tintColor = nil
    }
  }

  @objc private func onValueChanged() {
    guard !suppressingEvent else { return }
    SvelteDirectBridge.dispatchSwitchChange(forTag: directState.tag, value: isOn)
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }
}

/// Direct Engine activity indicator (`Kind::kProgress`).
public final class DirectSpinnerView: UIActivityIndicatorView, DirectNodeView {
  public let directState: DirectNodeState

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .progress)
    super.init(style: .medium)
    hidesWhenStopped = true
    startAnimating()
  }

  required init(coder: NSCoder) {
    fatalError("DirectSpinnerView does not support NSCoder")
  }

  public func applySpinnerProps(from props: DirectPropSet) {
    let v = props.views
    // Wire spinnerStyle codes match JS & Android (`0=Normal, 1=Small, 2=Large, 5=SmallInverse, 6=LargeInverse`).
    let desiredStyle: UIActivityIndicatorView.Style = (v.spinnerStyle == 2 || v.spinnerStyle == 6) ? .large : .medium
    if style != desiredStyle {
      style = desiredStyle
    }
    color = v.hasSpinnerColor ? uiColorFromArgb(v.spinnerColor) : nil
    if v.animating {
      if !isAnimating { startAnimating() }
    } else {
      if isAnimating { stopAnimating() }
    }
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }
}

/// Direct Engine blur view (`Kind::kBlur`), reusing pure-UIKit `SvelteBlurEffectDriver` & `SvelteBlurTint`.
///
/// Hard Invariant (Adversarial #6 / Mutant #14):
/// - All Direct children are inserted/removed strictly inside `effectView.contentView` via `directChildContainer`
///   (NEVER directly onto `UIVisualEffectView.subviews`, which holds private backdrop views!).
/// - Outer `DirectBlurView` holds `clipsToBounds` / `cornerRadius` and updates `effectView` via `bounds` + `center`.
/// - Paused `UIViewPropertyAnimator` is safely stopped/finished in `detach()` / `deinit` and rebuilt on
///   foreground return and dark/light `traitCollectionDidChange`.
public final class DirectBlurView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  private let effectView: UIVisualEffectView
  private let driver: SvelteBlurEffectDriver

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .blur)
    let ev = UIVisualEffectView(effect: nil)
    self.effectView = ev
    self.driver = SvelteBlurEffectDriver(
      effectView: ev,
      intensity: SvelteBlurDefaults.intensity,
      style: SvelteBlurTint.style(named: SvelteBlurDefaults.tint)
    )
    super.init(frame: .zero)
    clipsToBounds = true
    ev.clipsToBounds = true
    addSubview(ev)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectBlurView does not support NSCoder")
  }

  public var directChildContainer: UIView {
    effectView.contentView
  }

  public func applyBlurProps(from props: DirectPropSet) {
    let v = props.views
    driver.setIntensity(Double(v.blurIntensity))
    if let tint = v.blurTint, !tint.isEmpty {
      driver.setStyle(SvelteBlurTint.style(named: tint))
    } else {
      driver.setStyle(SvelteBlurTint.style(named: SvelteBlurDefaults.tint))
    }
  }

  public func syncCornerRadius(_ clampedRadius: CGFloat) {
    effectView.layer.cornerRadius = clampedRadius
    effectView.layer.cornerCurve = layer.cornerCurve
  }

  public func directDidUpdateLayout() {
    let size = bounds.size
    effectView.bounds = CGRect(origin: .zero, size: size)
    effectView.center = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
    let clampedR = DirectStyleApplier.clampedCornerRadius(layer.cornerRadius, in: size)
    if layer.cornerRadius != clampedR {
      layer.cornerRadius = clampedR
    }
    effectView.layer.cornerRadius = clampedR
    effectView.layer.cornerCurve = layer.cornerCurve
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      driver.detach()
    } else {
      driver.attach()
    }
  }

  public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.hasDifferentColorAppearance(comparedTo: traitCollection) ?? false {
      driver.rebuild()
    }
  }

  public func directWillUnmount() {
    driver.detach()
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(
      self, point: point, with: event,
      isSelfView: { [weak self] h in
        guard let self else { return false }
        return h === self.effectView || h === self.effectView.contentView
      }
    ) {
      super.hitTest(point, with: event)
    }
  }
}

/// Direct Engine modal (`Kind::kModal`) with explicit `Idle -> Presenting -> Presented -> Dismissing` FSM.
///
/// Hard Invariants (Adversarial #5 & #10 / Mutants #13 & #16):
/// - Pins the Direct slot in `SlotState::Exiting` while presenting/dismissing until UIKit dismissal finishes
///   (cancelling cleanly if `visible: true -> false` occurs mid-`Presenting`!).
/// - Sets `accessibilityViewIsModal = true` on the presented modal container so VoiceOver traps focus
///   inside the modal and never leaks to background screens.
/// - Emits `ModalShow`, `ModalDismiss`, `ModalRequestClose`, and `ModalSize` directly into `DirectEventRing`.
public final class DirectModalView: UIView, DirectNodeView {
  public enum ModalState: UInt8 {
    case idle = 0
    case presenting = 1
    case presented = 2
    case dismissing = 3
  }

  public let directState: DirectNodeState
  public private(set) var modalState: ModalState = .idle
  public var onFinishExit: (() -> Void)?

  private let contentHost = DirectModalContentContainer()
  private var modalVC: DirectModalViewController?
  private var wantsVisible = false
  private var animationType: Int32 = 0
  private var transparent = true
  private var pendingDelete = false
  private var syncScheduled = false
  private var presentRetryCount = 0
  private var lastReportedSize: CGSize = .zero

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .modal)
    super.init(frame: .zero)
    isHidden = true // placeholder stays invisible in parent tree; `contentHost` is presented in `modalVC`
    contentHost.accessibilityViewIsModal = true
    contentHost.onLayoutSize = { [weak self] sz in
      self?.reportModalSizeIfNeeded(sz)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("DirectModalView does not support NSCoder")
  }

  public var directChildContainer: UIView {
    contentHost
  }

  /// True when the modal is mid-presentation or mid-dismissal and its Direct slot MUST remain pinned.
  public var needsExitPinning: Bool {
    modalState == .presenting || modalState == .presented || modalState == .dismissing
  }

  public func applyModalProps(from props: DirectPropSet) {
    let v = props.views
    animationType = v.animationType
    transparent = v.transparent
    wantsVisible = v.visible
    if wantsVisible { presentRetryCount = 0 }
    scheduleSyncPresentation()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && wantsVisible && modalState == .idle && !pendingDelete {
      scheduleSyncPresentation()
    }
  }

  /// Called by `DirectMountingManager` on `OP_DELETE`: pins slot until dismissal completes (Mutant #13).
  public func beginDeleteDismissal(onComplete: @escaping () -> Void) {
    pendingDelete = true
    wantsVisible = false
    directState.exiting = true
    contentHost.accessibilityElementsHidden = true
    onFinishExit = onComplete
    if modalState == .idle {
      let cb = onFinishExit
      onFinishExit = nil
      cb?()
      return
    }
    syncPresentation()
  }

  public func directWillUnmount() {
    if !pendingDelete && modalState != .idle {
      wantsVisible = false
      syncPresentation()
    }
  }

  private func scheduleSyncPresentation(afterMs delayMs: Int = 0) {
    if delayMs > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(delayMs)) { [weak self] in
        self?.syncPresentation()
      }
      return
    }
    if syncScheduled { return }
    syncScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.syncScheduled = false
      self.syncPresentation()
    }
  }

  private func syncPresentation() {
    if wantsVisible && !pendingDelete {
      guard modalState == .idle else { return }
      guard window != nil, let presenter = nearestPresenter() else { return }

      // If `presenter` is mid-transition or still dismissing a prior VC, wait before presenting;
      // calling `present(_:animated:)` on a busy presenter makes UIKit silently drop the presentation
      // without invoking its completion handler.
      if let blocking = presenter.presentedViewController, blocking.isBeingDismissed {
        if let coord = blocking.transitionCoordinator ?? presenter.transitionCoordinator {
          coord.animate(alongsideTransition: nil) { [weak self] _ in
            self?.scheduleSyncPresentation()
          }
        } else if presentRetryCount < 40 {
          presentRetryCount += 1
          scheduleSyncPresentation(afterMs: 40)
        }
        return
      }
      if presenter.isBeingPresented || presenter.isBeingDismissed || presenter.transitionCoordinator != nil {
        if let coord = presenter.transitionCoordinator {
          coord.animate(alongsideTransition: nil) { [weak self] _ in
            self?.scheduleSyncPresentation()
          }
        } else if presentRetryCount < 40 {
          presentRetryCount += 1
          scheduleSyncPresentation(afterMs: 40)
        }
        return
      }

      modalState = .presenting
      presentRetryCount = 0
      let vc = DirectModalViewController(contentHost: contentHost, transparent: transparent)
      vc.modalPresentationStyle = transparent ? .overFullScreen : .fullScreen
      switch animationType {
      case 1: vc.modalTransitionStyle = .coverVertical
      case 2: vc.modalTransitionStyle = .crossDissolve
      default: vc.modalTransitionStyle = .coverVertical
      }
      vc.onEscapeRequestClose = { [weak self] in
        guard let self else { return }
        SvelteDirectBridge.dispatchModalEvent(forTag: self.directState.tag, kind: 0, width: 0, height: 0)
      }
      modalVC = vc
      DirectRootView.installTouchObserver(on: vc.view, rootView: DirectMountingManager.shared.rootView)
      let animated = (animationType != 0)
      presenter.present(vc, animated: animated) { [weak self] in
        guard let self else { return }
        if !self.wantsVisible || self.pendingDelete {
          // Hidden mid-`Presenting` (Adversarial #5): dismiss cleanly immediately!
          self.modalState = .presented
          self.syncPresentation()
          return
        }
        self.modalState = .presented
        self.markPresentationModal(vc)
        SvelteDirectBridge.dispatchModalEvent(forTag: self.directState.tag, kind: 1, width: 0, height: 0)
      }
      if vc.presentingViewController == nil && presenter.presentedViewController !== vc {
        // UIKit refused presentation without running completion; roll back and retry once presenter settles.
        modalState = .idle
        modalVC = nil
        if wantsVisible && !pendingDelete && presentRetryCount < 40 {
          presentRetryCount += 1
          scheduleSyncPresentation(afterMs: 50)
        }
      }
    } else {
      guard modalState == .presented || modalState == .presenting else { return }
      guard let vc = modalVC else {
        modalState = .idle
        finishExitIfNeeded()
        return
      }
      // If still presenting, wait for `present`'s completion block to re-enter `syncPresentation()`.
      if modalState == .presenting { return }

      modalState = .dismissing
      let animated = (animationType != 0) && !pendingDelete
      let finishDismiss = { [weak self] in
        guard let self else { return }
        self.modalVC = nil
        self.modalState = .idle
        if self.wantsVisible && !self.pendingDelete {
          // Re-opened while `.dismissing`: re-present without emitting a stale `ModalDismiss`.
          self.scheduleSyncPresentation()
          return
        }
        SvelteDirectBridge.dispatchModalEvent(forTag: self.directState.tag, kind: 2, width: 0, height: 0)
        self.finishExitIfNeeded()
      }
      if vc.presentingViewController != nil {
        vc.dismiss(animated: animated, completion: finishDismiss)
      } else {
        finishDismiss()
      }
    }
  }

  private func finishExitIfNeeded() {
    if pendingDelete, let cb = onFinishExit {
      onFinishExit = nil
      cb()
    }
  }

  private func markPresentationModal(_ vc: UIViewController) {
    // 3-view VoiceOver modal focus trap (matching SvelteScreenView & a11y.ts focus trap gate).
    vc.view.accessibilityViewIsModal = true
    vc.presentationController?.presentedView?.accessibilityViewIsModal = true
    vc.presentationController?.containerView?.accessibilityViewIsModal = true
  }

  private func reportModalSizeIfNeeded(_ size: CGSize) {
    guard size.width > 0 && size.height > 0 else { return }
    if abs(size.width - lastReportedSize.width) < 0.5 && abs(size.height - lastReportedSize.height) < 0.5 {
      return
    }
    lastReportedSize = size
    SvelteDirectBridge.dispatchModalEvent(
      forTag: directState.tag, kind: 3, width: Float(size.width), height: Float(size.height))
  }

  private func nearestPresenter() -> UIViewController? {
    if let root = window?.rootViewController {
      var top = root
      while let presented = top.presentedViewController, !presented.isBeingDismissed {
        top = presented
      }
      return top
    }
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let vc = next as? UIViewController {
        var top = vc
        while let presented = top.presentedViewController, !presented.isBeingDismissed {
          top = presented
        }
        return top
      }
      responder = next
    }
    return nil
  }
}

private final class DirectModalContentContainer: UIView {
  var onLayoutSize: ((CGSize) -> Void)?

  override func layoutSubviews() {
    super.layoutSubviews()
    onLayoutSize?(bounds.size)
  }
}

private final class DirectModalViewController: UIViewController {
  private let contentHost: DirectModalContentContainer
  private let transparent: Bool
  var onEscapeRequestClose: (() -> Void)?

  init(contentHost: DirectModalContentContainer, transparent: Bool) {
    self.contentHost = contentHost
    self.transparent = transparent
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectModalViewController does not support NSCoder")
  }

  override func loadView() {
    contentHost.backgroundColor = transparent ? .clear : .systemBackground
    view = contentHost
  }

  override func accessibilityPerformEscape() -> Bool {
    onEscapeRequestClose?()
    return true
  }
}

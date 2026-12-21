import ExpoModulesCore
import UIKit

/// UI-thread motion graph driven by CADisplayLink inside disabled-action CATransactions
/// (parity with Android `MotionGraph.kt`).
public final class SvelteMotionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SvelteMotion")
    Events("motionFinish")

    OnCreate {
      DispatchQueue.main.async {
        SvelteMotionGraph.shared.setFinishSink { [weak self] id, seq, finished, value in
          self?.sendEvent("motionFinish", [
            "id": id,
            "seq": Int(seq),
            "finished": finished,
            "value": Double(value),
          ])
        }
      }
    }

    Function("motionBatch") { (ints: [Int32], floats: [Double]) -> Bool in
      let floatValues = floats.map { Float($0) }
      DispatchQueue.main.async {
        SvelteMotionGraph.shared.applyBatch(ints: ints, floats: floatValues)
      }
      return true
    }

    Function("viewDeleted") { (tag: Int) -> Bool in
      guard tag > 0 else { return true }
      DispatchQueue.main.async {
        SvelteMotionGraph.shared.viewDeleted(tag: tag)
      }
      return true
    }

    OnDestroy {
      DispatchQueue.main.async {
        SvelteMotionGraph.shared.clear()
      }
    }
  }
}

final class SvelteMotionGraph: NSObject {
  static let shared = SvelteMotionGraph()

  private struct ScrollLink {
    let scrollTag: Int
    let valueId: Int
    let axis: Int32
    let clampMax: Bool
    let maxDp: Float
  }

  private struct KeyboardLink {
    let heightId: Int
    let progressId: Int
  }

  private final class WeakScrollView {
    weak var value: UIScrollView?
    init(_ value: UIScrollView) { self.value = value }
  }

  /// Tracks weak view reference and original baseline for non-Fabric-animated properties so
  /// `unbindTag` / `viewDeleted` can restore views even after Fabric removes them from
  /// the window and sets `view.tag = 0` for `RCTComponentViewRegistry` recycling.
  private final class TouchedViewRecord {
    weak var view: UIView?
    var touchedOpacity = false
    var touchedTransform = false
    var touchedBg = false
    var origBg: CGColor?
    var touchedBorder = false
    var origBorder: CGColor?
    var touchedCorner = false
    var origCorner: CGFloat = 0
    var touchedZ = false
    var origZ: CGFloat = 0
    var touchedInteraction = false
    var origInteraction = true

    init(_ view: UIView) {
      self.view = view
    }
  }

  private let state = SvelteMotionRules.GraphState()
  private var onFinish: ((Int, Int32, Bool, Float) -> Void)?
  private var touchedViews: [Int: TouchedViewRecord] = [:]

  private var displayLink: CADisplayLink?
  private var lastTimestamp: CFTimeInterval = 0

  private var scrollLinks: [Int: [ScrollLink]] = [:]
  private var scrollObservations: [Int: NSKeyValueObservation] = [:]
  private var observedScrollViews: [Int: WeakScrollView] = [:]
  private var scrollRetryItems: [Int: DispatchWorkItem] = [:]
  private var scrollRetryGen: [Int: Int] = [:]

  // Bounded mount retries for early target tags (Fabric mounts UIKit views asynchronously after commit)
  private var targetRetryItems: [Int: DispatchWorkItem] = [:]
  private var targetRetryGen: [Int: Int] = [:]
  private var nextRetryGen = 0

  private var keyboardLinks: [KeyboardLink] = []
  private var keyboardObservers: [NSObjectProtocol] = []
  private var lastKbHeightPt: Float = 0
  private var lastKbProgress: Float = 0

  private override init() {
    super.init()
  }

  func setFinishSink(_ sink: @escaping (Int, Int32, Bool, Float) -> Void) {
    self.onFinish = sink
    ensureKeyboardObservers()
  }

  func applyBatch(ints: [Int32], floats: [Float]) {
    let hooks = SvelteMotionRules.BatchHooks(
      onReleaseNode: { [weak self] id in
        self?.removeScrollLinks(forValue: id)
        self?.removeKeyboardLinks(forValue: id)
      },
      onUnbindTag: { [weak self] tag in
        self?.cancelTargetRetry(tag: tag)
        self?.restoreViewOverrides(tag: tag, forceRestore: true)
      },
      onBindScroll: { [weak self] scrollTag, valueId, axis, clampMax, maxDp in
        self?.attachScrollLink(ScrollLink(scrollTag: scrollTag, valueId: valueId, axis: axis, clampMax: clampMax, maxDp: maxDp))
      },
      onBindKeyboard: { [weak self] hId, pId in
        self?.attachKeyboardLink(heightId: hId, progressId: pId)
      }
    )

    let needsEval = state.applyWireBatch(ints: ints, floats: floats, hooks: hooks)
    if needsEval {
      state.evaluateGraph()
      applyDirtyTargets()
    }
    flushFinishes()
    ensureRunning()
  }

  /// Synchronous UI-thread write from `SvelteGestureManager` during drag/pinch frames.
  func setFromGesture(id: Int, value: Float) {
    guard id > 0 else { return }
    if state.setValue(id: id, value: value) {
      state.evaluateGraph()
      applyDirtyTargets()
    }
  }

  func readValue(id: Int) -> Float {
    guard state.validId(id) else { return 0 }
    return state.nodes[id].value
  }

  func viewDeleted(tag: Int) {
    cancelTargetRetry(tag: tag)
    detachScrollObserver(scrollTag: tag)
    scrollLinks.removeValue(forKey: tag)
    state.unbindTag(targetTag: tag)
    restoreViewOverrides(tag: tag, forceRestore: false)
  }

  func clear() {
    stopDisplayLink()
    for tag in Array(touchedViews.keys) {
      restoreViewOverrides(tag: tag, forceRestore: true)
    }
    touchedViews.removeAll()
    for item in scrollRetryItems.values { item.cancel() }
    scrollRetryItems.removeAll()
    scrollRetryGen.removeAll()
    for item in targetRetryItems.values { item.cancel() }
    targetRetryItems.removeAll()
    targetRetryGen.removeAll()
    for obs in scrollObservations.values { obs.invalidate() }
    scrollObservations.removeAll()
    observedScrollViews.removeAll()
    scrollLinks.removeAll()
    keyboardLinks.removeAll()
    for obs in keyboardObservers { NotificationCenter.default.removeObserver(obs) }
    keyboardObservers.removeAll()
    state.clear()
    onFinish = nil
  }

  // MARK: - CADisplayLink driver

  private func ensureRunning() {
    guard displayLink == nil, state.activeAnimCount > 0 else { return }
    lastTimestamp = 0
    let link = CADisplayLink(target: self, selector: #selector(handleDisplayLink(_:)))
    if #available(iOS 15.0, *) {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    }
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
    lastTimestamp = 0
  }

  @objc private func handleDisplayLink(_ link: CADisplayLink) {
    let dtSec: Float
    if lastTimestamp == 0 {
      dtSec = 1.0 / 60.0
    } else {
      let raw = Float(link.timestamp - lastTimestamp)
      dtSec = max(0, min(0.05, raw))
    }
    lastTimestamp = link.timestamp

    state.step(dtSecRaw: dtSec)
    applyDirtyTargets()
    flushFinishes()

    if state.activeAnimCount <= 0 {
      stopDisplayLink()
    }
  }

  // MARK: - Scroll bindings

  private func attachScrollLink(_ link: ScrollLink) {
    var list = scrollLinks[link.scrollTag] ?? []
    list.removeAll { $0.valueId == link.valueId }
    list.append(link)
    scrollLinks[link.scrollTag] = list
    syncAndObserveScroll(scrollTag: link.scrollTag, attempt: 0)
  }

  private func removeScrollLinks(forValue valueId: Int) {
    var emptyTags: [Int] = []
    for (tag, var list) in scrollLinks {
      list.removeAll { $0.valueId == valueId }
      if list.isEmpty {
        emptyTags.append(tag)
      } else {
        scrollLinks[tag] = list
      }
    }
    for tag in emptyTags {
      scrollLinks.removeValue(forKey: tag)
      detachScrollObserver(scrollTag: tag)
    }
  }

  private func findScrollView(tag: Int) -> UIScrollView? {
    guard let view = SvelteVisualApplier.shared.findView(tag: tag) else { return nil }
    if let sv = view as? UIScrollView { return sv }
    return view.subviews.first { $0 is UIScrollView } as? UIScrollView
  }

  private func detachScrollObserver(scrollTag: Int) {
    scrollRetryGen.removeValue(forKey: scrollTag)
    scrollRetryItems.removeValue(forKey: scrollTag)?.cancel()
    scrollObservations.removeValue(forKey: scrollTag)?.invalidate()
    observedScrollViews.removeValue(forKey: scrollTag)
  }

  private func syncAndObserveScroll(scrollTag: Int, attempt: Int) {
    guard let links = scrollLinks[scrollTag], !links.isEmpty else {
      detachScrollObserver(scrollTag: scrollTag)
      return
    }
    guard let sv = findScrollView(tag: scrollTag) else {
      scheduleScrollRetry(scrollTag: scrollTag, attempt: attempt)
      return
    }
    scrollRetryGen.removeValue(forKey: scrollTag)
    scrollRetryItems.removeValue(forKey: scrollTag)?.cancel()

    if observedScrollViews[scrollTag]?.value !== sv {
      scrollObservations.removeValue(forKey: scrollTag)?.invalidate()
      observedScrollViews[scrollTag] = WeakScrollView(sv)
      scrollObservations[scrollTag] = sv.observe(\.contentOffset, options: [.new]) { [weak self, weak sv] _, _ in
        guard let self = self, let sv = sv else { return }
        self.onScrollFrame(scrollTag: scrollTag, scrollView: sv)
      }
    }
    onScrollFrame(scrollTag: scrollTag, scrollView: sv)
  }

  private func scheduleRetry(
    tag: Int,
    attempt: Int,
    items: inout [Int: DispatchWorkItem],
    gens: inout [Int: Int],
    action: @escaping (SvelteMotionGraph, Int) -> Void
  ) {
    let delays = SvelteVisualRules.mountRetryDelaysSec
    guard attempt < delays.count else { return }
    items.removeValue(forKey: tag)?.cancel()
    nextRetryGen &+= 1
    let gen = nextRetryGen
    gens[tag] = gen
    let delay = delays[attempt]
    let item = DispatchWorkItem { [weak self] in
      guard let self = self else { return }
      action(self, gen)
    }
    items[tag] = item
    if delay <= 0 {
      DispatchQueue.main.async(execute: item)
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
  }

  private func scheduleScrollRetry(scrollTag: Int, attempt: Int) {
    scheduleRetry(tag: scrollTag, attempt: attempt, items: &scrollRetryItems, gens: &scrollRetryGen) { graph, gen in
      guard graph.scrollRetryGen[scrollTag] == gen else { return }
      graph.scrollRetryGen.removeValue(forKey: scrollTag)
      graph.scrollRetryItems.removeValue(forKey: scrollTag)
      graph.syncAndObserveScroll(scrollTag: scrollTag, attempt: attempt + 1)
    }
  }

  private func onScrollFrame(scrollTag: Int, scrollView: UIScrollView) {
    guard let links = scrollLinks[scrollTag], !links.isEmpty else { return }
    var dirty = false
    for l in links {
      let raw = Float(l.axis == 1 ? scrollView.contentOffset.x : scrollView.contentOffset.y)
      let value: Float = l.clampMax ? max(0, min(max(0, l.maxDp), raw)) : raw
      if state.setValue(id: l.valueId, value: value) { dirty = true }
    }
    if dirty {
      state.evaluateGraph()
      applyDirtyTargets()
    }
  }

  // MARK: - Keyboard bindings

  private func ensureKeyboardObservers() {
    guard keyboardObservers.isEmpty else { return }
    let center = NotificationCenter.default
    keyboardObservers.append(
      center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in
        self?.handleKeyboard(note, hiding: false)
      }
    )
    keyboardObservers.append(
      center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] note in
        self?.handleKeyboard(note, hiding: true)
      }
    )
  }

  private func attachKeyboardLink(heightId: Int, progressId: Int) {
    ensureKeyboardObservers()
    keyboardLinks.removeAll { $0.heightId == heightId && $0.progressId == progressId }
    guard heightId > 0 || progressId > 0 else { return }
    keyboardLinks.append(KeyboardLink(heightId: heightId, progressId: progressId))
    if heightId > 0 { state.setValue(id: heightId, value: lastKbHeightPt) }
    if progressId > 0 { state.setValue(id: progressId, value: lastKbProgress) }
  }

  private func removeKeyboardLinks(forValue valueId: Int) {
    keyboardLinks.removeAll { $0.heightId == valueId || $0.progressId == valueId }
  }

  private func handleKeyboard(_ note: Notification, hiding: Bool) {
    guard let window = SvelteVisualApplier.shared.keyWindow else { return }
    let endFrame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .zero
    let covered = window.convert(endFrame, from: window.screen.coordinateSpace)
    let height: Float = (hiding || endFrame.isEmpty) ? 0 : Float(max(0, window.bounds.maxY - covered.minY))
    let progress: Float = height > 0 ? 1 : 0
    lastKbHeightPt = height
    lastKbProgress = progress
    guard !keyboardLinks.isEmpty else { return }

    let durationSec = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
    let durationMs = Float(max(0, durationSec * 1000.0))

    var anyImmediate = false
    for link in keyboardLinks {
      if durationMs > 1 {
        // iOS keyboard curve approximation (cubic bezier [0.38, 0.70, 0.125, 1.0]), seq=0 (no JS finish event).
        if link.heightId > 0 {
          state.startTiming(id: link.heightId, seq: 0, toValue: height, durationMs: durationMs, easing: SvelteMotionRules.easeBezier, delayMs: 0, bx1: 0.38, by1: 0.70, bx2: 0.125, by2: 1.0)
        }
        if link.progressId > 0 {
          state.startTiming(id: link.progressId, seq: 0, toValue: progress, durationMs: durationMs, easing: SvelteMotionRules.easeBezier, delayMs: 0, bx1: 0.38, by1: 0.70, bx2: 0.125, by2: 1.0)
        }
      } else {
        if link.heightId > 0 && state.setValue(id: link.heightId, value: height) { anyImmediate = true }
        if link.progressId > 0 && state.setValue(id: link.progressId, value: progress) { anyImmediate = true }
      }
    }
    if anyImmediate {
      state.evaluateGraph()
      applyDirtyTargets()
    }
    ensureRunning()
  }

  // MARK: - View property application

  private func cancelTargetRetry(tag: Int) {
    targetRetryGen.removeValue(forKey: tag)
    targetRetryItems.removeValue(forKey: tag)?.cancel()
  }

  private func scheduleTargetRetry(tag: Int, attempt: Int) {
    scheduleRetry(tag: tag, attempt: attempt, items: &targetRetryItems, gens: &targetRetryGen) { graph, gen in
      guard graph.targetRetryGen[tag] == gen else { return }
      graph.targetRetryGen.removeValue(forKey: tag)
      graph.targetRetryItems.removeValue(forKey: tag)
      graph.applyTargetTag(tag, retryAttempt: attempt + 1)
    }
  }

  private func applyDirtyTargets() {
    let count = state.collectDirtyTags()
    guard count > 0 else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    for k in 0..<count {
      applyTargetTag(state.dirtyTags[k], retryAttempt: 0)
    }
  }

  private func applyTargetTag(_ tag: Int, retryAttempt: Int) {
    guard let view = SvelteVisualApplier.shared.findView(tag: tag) else {
      for i in 0..<state.bindingCount {
        if state.bindings[i].active && state.bindings[i].targetTag == tag {
          scheduleTargetRetry(tag: tag, attempt: retryAttempt)
          break
        }
      }
      return
    }
    cancelTargetRetry(tag: tag)

    var hasTransform = false
    var tx: CGFloat = 0
    var ty: CGFloat = 0
    var sx: CGFloat = 1
    var sy: CGFloat = 1
    var rotDeg: CGFloat = 0
    var hasOriginX = false
    var hasOriginY = false
    var originX: CGFloat = 0
    var originY: CGFloat = 0

    var hasWidth = false
    var hasHeight = false
    var hasTop = false
    var hasLeft = false
    var nextW: CGFloat = 0
    var nextH: CGFloat = 0
    var nextTop: CGFloat = 0
    var nextLeft: CGFloat = 0

    let record: TouchedViewRecord
    if let existing = touchedViews[tag], existing.view === view {
      record = existing
    } else {
      let fresh = TouchedViewRecord(view)
      touchedViews[tag] = fresh
      record = fresh
    }

    let bc = state.bindingCount
    for i in 0..<bc {
      let b = state.bindings[i]
      if !b.active || b.targetTag != tag { continue }
      switch b.propCode {
      case SvelteMotionRules.propOpacity:
        let alpha = CGFloat(max(0, min(1, state.evaluateBindingFloat(b))))
        SvelteFabricRecycleGuard.markManagedProp(view, key: "opacity")
        record.touchedOpacity = true
        view.alpha = alpha
      case SvelteMotionRules.propTx:
        tx = CGFloat(state.evaluateBindingFloat(b))
        hasTransform = true
      case SvelteMotionRules.propTy:
        ty = CGFloat(state.evaluateBindingFloat(b))
        hasTransform = true
      case SvelteMotionRules.propSx:
        sx = CGFloat(state.evaluateBindingFloat(b))
        hasTransform = true
      case SvelteMotionRules.propSy:
        sy = CGFloat(state.evaluateBindingFloat(b))
        hasTransform = true
      case SvelteMotionRules.propScale:
        let s = CGFloat(state.evaluateBindingFloat(b))
        sx = s
        sy = s
        hasTransform = true
      case SvelteMotionRules.propRot:
        rotDeg = CGFloat(state.evaluateBindingFloat(b))
        hasTransform = true
      case SvelteMotionRules.propOriginX:
        originX = CGFloat(state.evaluateBindingFloat(b))
        hasOriginX = true
        hasTransform = true
      case SvelteMotionRules.propOriginY:
        originY = CGFloat(state.evaluateBindingFloat(b))
        hasOriginY = true
        hasTransform = true
      case SvelteMotionRules.propBgColor:
        if !record.touchedBg {
          record.touchedBg = true
          record.origBg = view.layer.backgroundColor
        }
        let c = SvelteVisualRules.argbComponents(state.evaluateBindingColor(b))
        view.layer.backgroundColor = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a).cgColor
      case SvelteMotionRules.propBorderColor:
        if !record.touchedBorder {
          record.touchedBorder = true
          record.origBorder = view.layer.borderColor
        }
        let c = SvelteVisualRules.argbComponents(state.evaluateBindingColor(b))
        view.layer.borderColor = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a).cgColor
      case SvelteMotionRules.propBorderRadius:
        if !record.touchedCorner {
          record.touchedCorner = true
          record.origCorner = view.layer.cornerRadius
        }
        view.layer.cornerRadius = CGFloat(max(0, state.evaluateBindingFloat(b)))
      case SvelteMotionRules.propZIndex:
        let z = state.evaluateBindingFloat(b)
        if z.isFinite {
          if !record.touchedZ {
            record.touchedZ = true
            record.origZ = view.layer.zPosition
          }
          view.layer.zPosition = CGFloat(z)
        }
      case SvelteMotionRules.propWidth:
        nextW = CGFloat(max(0, state.evaluateBindingFloat(b)))
        hasWidth = true
      case SvelteMotionRules.propHeight:
        nextH = CGFloat(max(0, state.evaluateBindingFloat(b)))
        hasHeight = true
      case SvelteMotionRules.propTop:
        nextTop = CGFloat(state.evaluateBindingFloat(b))
        hasTop = true
      case SvelteMotionRules.propLeft:
        nextLeft = CGFloat(state.evaluateBindingFloat(b))
        hasLeft = true
      case SvelteMotionRules.propPointerEvents:
        if !record.touchedInteraction {
          record.touchedInteraction = true
          record.origInteraction = view.isUserInteractionEnabled
        }
        let pe = Int(state.evaluateBindingFloat(b).rounded())
        view.isUserInteractionEnabled = (pe != 1)
      case SvelteMotionRules.propTextColor:
        let c = SvelteVisualRules.argbComponents(state.evaluateBindingColor(b))
        applyTextColor(view, color: UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a))
      default:
        break
      }
    }

    // Update bounds & center (NEVER set `view.frame` directly when a non-identity transform is active).
    if hasWidth || hasHeight || hasTop || hasLeft {
      let curCenter = view.center
      let curSize = view.bounds.size
      let resolvedLeft = hasLeft ? nextLeft : (curCenter.x - curSize.width * 0.5)
      let resolvedTop = hasTop ? nextTop : (curCenter.y - curSize.height * 0.5)
      let resolvedW = hasWidth ? nextW : curSize.width
      let resolvedH = hasHeight ? nextH : curSize.height
      let sizeChanged = abs(resolvedW - curSize.width) > 0.25 || abs(resolvedH - curSize.height) > 0.25
      view.bounds = CGRect(origin: view.bounds.origin, size: CGSize(width: resolvedW, height: resolvedH))
      view.center = CGPoint(x: resolvedLeft + resolvedW * 0.5, y: resolvedTop + resolvedH * 0.5)
      if sizeChanged {
        let newBounds = CGRect(x: 0, y: 0, width: resolvedW, height: resolvedH)
        // Keep CALayer shadowPath and full-bleed sublayers (e.g. Fabric background/border layers)
        // synchronized with UI-thread width/height morphs (e.g. TabBar glass pill expansion).
        if view.layer.shadowPath != nil {
          let r = min(view.layer.cornerRadius, min(resolvedW, resolvedH) * 0.5)
          view.layer.shadowPath = UIBezierPath(roundedRect: newBounds, cornerRadius: r).cgPath
        }
        if let sublayers = view.layer.sublayers {
          for sl in sublayers {
            if abs(sl.frame.origin.x) <= 0.5
              && abs(sl.frame.origin.y) <= 0.5
              && abs(sl.frame.size.width - curSize.width) <= 1.0
              && abs(sl.frame.size.height - curSize.height) <= 1.0 {
              sl.frame = newBounds
            }
          }
        }
        // Resize full-bleed backdrop/clipping subviews (e.g. `SvelteBlurView` inside `<BlurView>`
        // and Fabric's `_containerView`), since direct UI-thread `bounds` animation skips Yoga.
        for sub in view.subviews {
          let isFillSubview = sub is SvelteBlurView
            || (abs(sub.frame.origin.x) <= 0.5
              && abs(sub.frame.origin.y) <= 0.5
              && abs(sub.frame.size.width - curSize.width) <= 1.0
              && abs(sub.frame.size.height - curSize.height) <= 1.0)
          if isFillSubview {
            sub.frame = newBounds
            sub.setNeedsLayout()
            sub.layoutIfNeeded()
            for nested in sub.subviews where nested is SvelteBlurView {
              nested.frame = newBounds
              nested.setNeedsLayout()
              nested.layoutIfNeeded()
            }
          }
        }
      }
    }

    if hasTransform {
      let rad = rotDeg * .pi / 180.0
      var t = CGAffineTransform.identity
      if hasOriginX || hasOriginY {
        let px = (hasOriginX ? originX : view.bounds.width * 0.5) - view.bounds.width * 0.5
        let py = (hasOriginY ? originY : view.bounds.height * 0.5) - view.bounds.height * 0.5
        t = t.translatedBy(x: tx + px, y: ty + py)
        if rad != 0 { t = t.rotated(by: rad) }
        if sx != 1 || sy != 1 { t = t.scaledBy(x: sx, y: sy) }
        t = t.translatedBy(x: -px, y: -py)
      } else {
        t = t.translatedBy(x: tx, y: ty)
        if rad != 0 { t = t.rotated(by: rad) }
        if sx != 1 || sy != 1 { t = t.scaledBy(x: sx, y: sy) }
      }
      SvelteFabricRecycleGuard.markManagedProp(view, key: "transform")
      record.touchedTransform = true
      view.transform = t
    }
  }

  private func applyTextColor(_ view: UIView, color: UIColor) {
    if let label = view as? UILabel {
      label.textColor = color
      return
    }
    if let tf = view as? UITextField {
      tf.textColor = color
      return
    }
    if let tv = view as? UITextView {
      tv.textColor = color
      return
    }
    for sub in view.subviews {
      if let label = sub as? UILabel { label.textColor = color }
      else if let tf = sub as? UITextField { tf.textColor = color }
      else if let tv = sub as? UITextView { tv.textColor = color }
    }
  }

  private func restoreViewOverrides(tag: Int, forceRestore: Bool) {
    let record = touchedViews.removeValue(forKey: tag)
    let view = record?.view ?? SvelteVisualApplier.shared.findView(tag: tag)
    guard let view = view else { return }
    // Never touch a view that Fabric has already recycled and reassigned to a different live tag.
    if view.tag != tag && view.tag != 0 { return }

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let rec = record {
      if rec.touchedBg { view.layer.backgroundColor = rec.origBg }
      if rec.touchedBorder { view.layer.borderColor = rec.origBorder }
      if rec.touchedCorner { view.layer.cornerRadius = rec.origCorner }
      if rec.touchedZ { view.layer.zPosition = rec.origZ }
      if rec.touchedInteraction { view.isUserInteractionEnabled = rec.origInteraction }
    }
    if forceRestore || view.tag == 0 {
      if record?.touchedTransform ?? true { view.transform = .identity }
      if record?.touchedOpacity ?? true { view.alpha = 1 }
      SvelteFabricRecycleGuard.clearManagedProps(view)
    }
    CATransaction.commit()
  }

  private func flushFinishes() {
    let count = state.finishCount
    guard count > 0 else { return }
    let cb = onFinish
    for i in 0..<count {
      let f = state.finishes[i]
      cb?(f.id, f.seq, f.finished, f.value)
    }
    state.clearFinishes()
  }
}

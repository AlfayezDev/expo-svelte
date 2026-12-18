import ExpoModulesCore
import UIKit

/// UI-thread `UIScrollView` observer driving target `UIView`/`CALayer` transforms, opacity, and
/// colors directly on iOS (parity with Android `SvelteEngine.scrollDrive`).
public final class SvelteScrollDriveModule: Module {
  private var driver: ScrollDriver?

  public func definition() -> ModuleDefinition {
    Name("SvelteScrollDrive")
    Events("scrollThreshold")

    OnCreate {
      DispatchQueue.main.async {
        self.driver = ScrollDriver { [weak self] scrollTag, targetTag, id, above in
          self?.sendEvent("scrollThreshold", [
            "scrollTag": scrollTag,
            "targetTag": targetTag,
            "id": id,
            "above": above,
          ])
        }
      }
    }

    Function("scrollDrive") { (scrollTag: Int, targetTag: Int, op: String, args: [Any]) -> Bool in
      DispatchQueue.main.async {
        self.driver?.command(scrollTag: scrollTag, targetTag: targetTag, op: op, args: args)
      }
      return true
    }

    // Native `<List>` viewport-hold bounds on iOS `UIScrollView`: bounded clamp with fail-safe timeout.
    Function("setViewportHold") { (scrollTag: Int, minPt: Double, maxPt: Double, generation: Int, timeoutMs: Int, horizontal: Bool) -> Bool in
      DispatchQueue.main.async {
        self.driver?.setViewportHold(scrollTag: scrollTag, minPt: minPt, maxPt: maxPt, generation: generation, timeoutMs: timeoutMs, horizontal: horizontal)
      }
      return true
    }

    Function("clearViewportHold") { (scrollTag: Int) -> Bool in
      DispatchQueue.main.async {
        self.driver?.clearViewportHold(scrollTag: scrollTag)
      }
      return true
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.driver?.clear()
        self.driver = nil
      }
    }
  }
}

private final class ScrollDriver {
  struct Binding {
    let id: Int
    let scrollTag: Int
    let targetTag: Int
    let op: String
    let axis: Int
    let prop: Int
    let inputs: [Double]
    let outputs: [Double]
    let colors: [Int32]
    let extrapLeft: Int
    let extrapRight: Int
    let p0: Double
    let p1: Double
    let flag: Bool
    let hideState = SvelteScrollDriveRules.HideState()
    let thresholdState = SvelteScrollDriveRules.ThresholdState()
  }

  private final class HoldEntry {
    var active = false
    var minPt: Double = -1
    var maxPt: Double = -1
    var generation = 0
    var timeoutSec: TimeInterval = 0.048
    var horizontal = false
    var holdStartedAt: TimeInterval = 0
    var clampedEdge = 0 // -1 min, +1 max, 0 unclamped
  }

  private final class WeakScrollView {
    weak var value: UIScrollView?
    init(_ value: UIScrollView) { self.value = value }
  }

  private let onThreshold: (Int, Int, Int, Bool) -> Void
  private var bindings: [Int: [Binding]] = [:]
  private var holds: [Int: HoldEntry] = [:]
  private var clampingTags = Set<Int>()
  private var observations: [Int: NSKeyValueObservation] = [:]
  private var observedScrollViews: [Int: WeakScrollView] = [:]
  private var retryItems: [Int: DispatchWorkItem] = [:]
  private var retryAttempt: [Int: Int] = [:]
  private var retryGen: [Int: Int] = [:]
  private var nextRetryGen = 0

  init(onThreshold: @escaping (Int, Int, Int, Bool) -> Void) {
    self.onThreshold = onThreshold
  }

  func command(scrollTag: Int, targetTag: Int, op: String, args: [Any]) {
    if op == "unbind" || op == "release" {
      let id = (args.first as? NSNumber)?.intValue ?? -1
      unbind(scrollTag: scrollTag, targetTag: targetTag, id: id)
      return
    }
    guard let binding = parse(scrollTag: scrollTag, targetTag: targetTag, op: op, args: args) else { return }
    var list = bindings[scrollTag] ?? []
    list.removeAll { $0.id == binding.id }
    guard list.count < SvelteScrollDriveRules.maxBindingsPerScroll else { return }
    list.append(binding)
    bindings[scrollTag] = list
    syncAndObserve(scrollTag: scrollTag, forceEvaluate: true, nextAttempt: 0)
  }

  func setViewportHold(scrollTag: Int, minPt: Double, maxPt: Double, generation: Int, timeoutMs: Int, horizontal: Bool) {
    let entry = holds[scrollTag] ?? HoldEntry()
    if generation < entry.generation { return }
    let hasMin = minPt.isFinite && minPt >= 0
    let hasMax = maxPt.isFinite && maxPt >= 0
    let prevMin = entry.minPt
    let prevMax = entry.maxPt
    let widened: Bool
    if entry.clampedEdge == -1 {
      widened = !hasMin || (prevMin.isFinite && prevMin >= 0 && minPt < prevMin)
    } else if entry.clampedEdge == 1 {
      widened = !hasMax || (prevMax.isFinite && prevMax >= 0 && maxPt > prevMax)
    } else {
      widened = true
    }
    entry.generation = generation
    entry.minPt = minPt
    entry.maxPt = maxPt
    entry.horizontal = horizontal
    entry.timeoutSec = min(0.080, max(0.016, Double(timeoutMs) / 1000.0))
    if widened {
      entry.holdStartedAt = 0
      entry.clampedEdge = 0
    }
    entry.active = (hasMin || hasMax) && !(hasMin && hasMax && minPt > maxPt)
    holds[scrollTag] = entry
    if entry.active {
      syncAndObserve(scrollTag: scrollTag, forceEvaluate: false, nextAttempt: 0)
    } else if !hasActiveWork(scrollTag: scrollTag) {
      detachObserver(scrollTag: scrollTag)
    }
  }

  func clearViewportHold(scrollTag: Int) {
    holds.removeValue(forKey: scrollTag)
    if !hasActiveWork(scrollTag: scrollTag) {
      detachObserver(scrollTag: scrollTag)
    }
  }

  func clear() {
    retryItems.values.forEach { $0.cancel() }
    retryItems.removeAll()
    retryAttempt.removeAll()
    retryGen.removeAll()
    observations.values.forEach { $0.invalidate() }
    observations.removeAll()
    observedScrollViews.removeAll()
    bindings.removeAll()
    holds.removeAll()
    clampingTags.removeAll()
  }

  private func hasActiveWork(scrollTag: Int) -> Bool {
    !(bindings[scrollTag]?.isEmpty ?? true) || holds[scrollTag]?.active == true
  }

  private func cancelRetry(scrollTag: Int) {
    retryGen.removeValue(forKey: scrollTag)
    retryItems.removeValue(forKey: scrollTag)?.cancel()
    retryAttempt.removeValue(forKey: scrollTag)
  }

  private func detachObserver(scrollTag: Int) {
    cancelRetry(scrollTag: scrollTag)
    observations.removeValue(forKey: scrollTag)?.invalidate()
    observedScrollViews.removeValue(forKey: scrollTag)
  }

  private func unbind(scrollTag: Int, targetTag: Int, id: Int) {
    guard var list = bindings[scrollTag] else { return }
    list.removeAll { (targetTag <= 0 || $0.targetTag == targetTag) && (id < 0 || $0.id == id) }
    if list.isEmpty {
      bindings.removeValue(forKey: scrollTag)
      if !hasActiveWork(scrollTag: scrollTag) {
        detachObserver(scrollTag: scrollTag)
      }
    } else {
      bindings[scrollTag] = list
    }
  }

  private func findScrollView(tag: Int) -> UIScrollView? {
    guard let view = SvelteVisualApplier.shared.findView(tag: tag) else { return nil }
    if let sv = view as? UIScrollView { return sv }
    return view.subviews.first { $0 is UIScrollView } as? UIScrollView
  }

  private func scheduleRetry(scrollTag: Int, attempt: Int) {
    let delays = SvelteScrollDriveRules.mountRetryDelaysSec
    guard attempt >= 0, attempt < delays.count, hasActiveWork(scrollTag: scrollTag) else { return }
    if retryItems[scrollTag] != nil && retryAttempt[scrollTag] == attempt { return }
    cancelRetry(scrollTag: scrollTag)
    nextRetryGen &+= 1
    let gen = nextRetryGen
    retryGen[scrollTag] = gen
    retryAttempt[scrollTag] = attempt
    let delay = delays[attempt]
    let item = DispatchWorkItem { [weak self] in
      guard let self = self, self.retryGen[scrollTag] == gen else { return }
      self.retryGen.removeValue(forKey: scrollTag)
      self.retryItems.removeValue(forKey: scrollTag)
      self.retryAttempt.removeValue(forKey: scrollTag)
      guard self.hasActiveWork(scrollTag: scrollTag) else {
        self.detachObserver(scrollTag: scrollTag)
        return
      }
      self.syncAndObserve(scrollTag: scrollTag, forceEvaluate: true, nextAttempt: attempt + 1)
    }
    retryItems[scrollTag] = item
    if delay <= 0 {
      DispatchQueue.main.async(execute: item)
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
  }

  private func syncAndObserve(scrollTag: Int, forceEvaluate: Bool, nextAttempt: Int) {
    guard hasActiveWork(scrollTag: scrollTag) else {
      detachObserver(scrollTag: scrollTag)
      return
    }
    guard let sv = findScrollView(tag: scrollTag) else {
      if observations[scrollTag] != nil {
        observations.removeValue(forKey: scrollTag)?.invalidate()
        observedScrollViews.removeValue(forKey: scrollTag)
      }
      scheduleRetry(scrollTag: scrollTag, attempt: nextAttempt)
      return
    }

    var attachedNow = false
    if observations[scrollTag] == nil || observedScrollViews[scrollTag]?.value !== sv {
      observations.removeValue(forKey: scrollTag)?.invalidate()
      observedScrollViews[scrollTag] = WeakScrollView(sv)
      observations[scrollTag] = sv.observe(\.contentOffset, options: [.old, .new]) { [weak self, weak sv] _, change in
        guard let self = self, let pt = change.newValue else { return }
        if let sv = sv { self.enforceHold(scrollTag: scrollTag, sv: sv, prevOffset: change.oldValue, offset: pt) }
        self.evaluate(scrollTag: scrollTag, offset: sv?.contentOffset ?? pt)
      }
      attachedNow = true
    }

    let hasBindings = !(bindings[scrollTag]?.isEmpty ?? true)
    if hasBindings && (forceEvaluate || attachedNow) {
      let allTargetsFound = evaluate(scrollTag: scrollTag, offset: sv.contentOffset)
      if allTargetsFound {
        cancelRetry(scrollTag: scrollTag)
      } else {
        scheduleRetry(scrollTag: scrollTag, attempt: nextAttempt)
      }
    } else if !hasBindings {
      cancelRetry(scrollTag: scrollTag)
    }
  }

  private func enforceHold(scrollTag: Int, sv: UIScrollView, prevOffset: CGPoint?, offset: CGPoint) {
    guard !clampingTags.contains(scrollTag), let hold = holds[scrollTag], hold.active else { return }
    let desired = Double(hold.horizontal ? offset.x : offset.y)
    let hasMin = hold.minPt.isFinite && hold.minPt >= 0
    let hasMax = hold.maxPt.isFinite && hold.maxPt >= 0
    var bounded = desired
    if hasMin && bounded < hold.minPt { bounded = hold.minPt }
    if hasMax && bounded > hold.maxPt { bounded = hold.maxPt }
    if bounded == desired {
      hold.holdStartedAt = 0
      hold.clampedEdge = 0
      return
    }
    let edge = desired < bounded ? -1 : 1
    // Never yank scroll backwards opposite the travel direction when already past a stale boundary.
    if let prevOffset = prevOffset {
      let prev = Double(hold.horizontal ? prevOffset.x : prevOffset.y)
      if (edge == 1 && prev > hold.maxPt) || (edge == -1 && prev < hold.minPt) {
        return
      }
    }
    let now = CACurrentMediaTime()
    if hold.holdStartedAt == 0 {
      hold.holdStartedAt = now
      hold.clampedEdge = edge
    } else if now - hold.holdStartedAt >= hold.timeoutSec {
      hold.active = false
      hold.holdStartedAt = 0
      hold.clampedEdge = 0
      return
    } else {
      hold.clampedEdge = edge
    }
    // Adjust bounds.origin directly instead of `setContentOffset(_, animated: false)` so an active
    // `UIScrollView` deceleration fling is not killed when the committed window opens on the next vsync.
    clampingTags.insert(scrollTag)
    defer { clampingTags.remove(scrollTag) }
    var b = sv.bounds
    if hold.horizontal {
      b.origin.x = CGFloat(bounded)
    } else {
      b.origin.y = CGFloat(bounded)
    }
    sv.bounds = b
  }

  @discardableResult
  private func evaluate(scrollTag: Int, offset: CGPoint) -> Bool {
    guard let list = bindings[scrollTag], !list.isEmpty else { return true }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    var allTargetsFound = true
    for b in list {
      let scrollVal = b.axis == SvelteScrollDriveRules.axisX ? Double(offset.x) : Double(offset.y)
      if b.op == "threshold" {
        let cross = SvelteScrollDriveRules.stepThreshold(scrollPt: scrollVal, thresholdPt: b.p0, hysteresisPt: b.p1, state: b.thresholdState)
        if cross != 0 { onThreshold(b.scrollTag, b.targetTag, b.id, cross > 0) }
        continue
      }
      guard let target = SvelteVisualApplier.shared.findView(tag: b.targetTag) else {
        allTargetsFound = false
        continue
      }
      switch b.op {
      case "interpolate":
        let v = SvelteScrollDriveRules.interpolate(scrollVal, inputs: b.inputs, outputs: b.outputs, extrapLeft: b.extrapLeft, extrapRight: b.extrapRight)
        applyScalar(target, prop: b.prop, value: CGFloat(v))
      case "color":
        let argb = SvelteScrollDriveRules.interpolateColor(scrollVal, inputs: b.inputs, colors: b.colors)
        let c = SvelteVisualRules.argbComponents(argb)
        let cg = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a).cgColor
        if b.prop == SvelteScrollDriveRules.propBorderColor { target.layer.borderColor = cg } else { target.layer.backgroundColor = cg }
      case "sticky":
        let off = CGFloat(SvelteScrollDriveRules.stickyOffset(scrollPt: scrollVal, startPt: b.p0, endPt: b.p1.isNaN ? nil : b.p1))
        target.transform = b.axis == SvelteScrollDriveRules.axisX ? CGAffineTransform(translationX: off, y: 0) : CGAffineTransform(translationX: 0, y: off)
      case "hide":
        let off = CGFloat(SvelteScrollDriveRules.stepHide(scrollPt: scrollVal, heightPt: b.p0, thresholdPt: b.p1, hideUp: b.flag, state: b.hideState))
        target.transform = CGAffineTransform(translationX: 0, y: off)
      default:
        break
      }
    }
    return allTargetsFound
  }

  private func applyScalar(_ view: UIView, prop: Int, value: CGFloat) {
    switch prop {
    case SvelteScrollDriveRules.propOpacity: view.alpha = max(0, min(1, value))
    case SvelteScrollDriveRules.propTx: view.transform = CGAffineTransform(translationX: value, y: view.transform.ty)
    case SvelteScrollDriveRules.propTy: view.transform = CGAffineTransform(translationX: view.transform.tx, y: value)
    case SvelteScrollDriveRules.propSx: view.transform = CGAffineTransform(scaleX: value, y: 1)
    case SvelteScrollDriveRules.propSy: view.transform = CGAffineTransform(scaleX: 1, y: value)
    case SvelteScrollDriveRules.propRot: view.transform = CGAffineTransform(rotationAngle: value * .pi / 180.0)
    case SvelteScrollDriveRules.propRadius: view.layer.cornerRadius = max(0, value)
    default: break
    }
  }

  private func parse(scrollTag: Int, targetTag: Int, op: String, args: [Any]) -> Binding? {
    func intAt(_ i: Int, _ def: Int = 0) -> Int { i < args.count ? ((args[i] as? NSNumber)?.intValue ?? def) : def }
    func dblAt(_ i: Int, _ def: Double = 0) -> Double { i < args.count ? ((args[i] as? NSNumber)?.doubleValue ?? def) : def }
    func boolAt(_ i: Int, _ def: Bool = true) -> Bool { i < args.count ? ((args[i] as? Bool) ?? def) : def }
    let id = intAt(0, -1)
    if id < 0 { return nil }
    let axis = intAt(1, 0) == SvelteScrollDriveRules.axisX ? SvelteScrollDriveRules.axisX : SvelteScrollDriveRules.axisY
    switch op {
    case "interpolate":
      let prop = intAt(2, -1)
      guard let rawIn = args.count > 3 ? args[3] as? [NSNumber] : nil,
            let rawOut = args.count > 4 ? args[4] as? [NSNumber] : nil else { return nil }
      let n = min(rawIn.count, rawOut.count, SvelteScrollDriveRules.maxStops)
      let ins = rawIn.prefix(n).map { $0.doubleValue }
      let outs = rawOut.prefix(n).map { $0.doubleValue }
      guard SvelteScrollDriveRules.validInputs(ins) else { return nil }
      return Binding(id: id, scrollTag: scrollTag, targetTag: targetTag, op: op, axis: axis, prop: prop, inputs: ins, outputs: outs, colors: [], extrapLeft: intAt(5, 0), extrapRight: intAt(6, 0), p0: 0, p1: 0, flag: false)
    case "color":
      let prop = intAt(2, SvelteScrollDriveRules.propBg)
      guard let rawIn = args.count > 3 ? args[3] as? [NSNumber] : nil,
            let rawCols = args.count > 4 ? args[4] as? [NSNumber] : nil else { return nil }
      let n = min(rawIn.count, rawCols.count, SvelteScrollDriveRules.maxStops)
      let ins = rawIn.prefix(n).map { $0.doubleValue }
      let cols = rawCols.prefix(n).map { Int32(truncatingIfNeeded: $0.int64Value) }
      guard SvelteScrollDriveRules.validInputs(ins) else { return nil }
      return Binding(id: id, scrollTag: scrollTag, targetTag: targetTag, op: op, axis: axis, prop: prop, inputs: ins, outputs: [], colors: cols, extrapLeft: 0, extrapRight: 0, p0: 0, p1: 0, flag: false)
    case "sticky":
      return Binding(id: id, scrollTag: scrollTag, targetTag: targetTag, op: op, axis: axis, prop: SvelteScrollDriveRules.propTy, inputs: [], outputs: [], colors: [], extrapLeft: 0, extrapRight: 0, p0: dblAt(2, 0), p1: dblAt(3, .nan), flag: false)
    case "hide":
      return Binding(id: id, scrollTag: scrollTag, targetTag: targetTag, op: op, axis: axis, prop: SvelteScrollDriveRules.propTy, inputs: [], outputs: [], colors: [], extrapLeft: 0, extrapRight: 0, p0: dblAt(2, 0), p1: dblAt(3, 8), flag: boolAt(4, true))
    case "threshold":
      return Binding(id: id, scrollTag: scrollTag, targetTag: targetTag, op: op, axis: axis, prop: 0, inputs: [], outputs: [], colors: [], extrapLeft: 0, extrapRight: 0, p0: dblAt(2, 0), p1: dblAt(3, 4), flag: false)
    default:
      return nil
    }
  }
}

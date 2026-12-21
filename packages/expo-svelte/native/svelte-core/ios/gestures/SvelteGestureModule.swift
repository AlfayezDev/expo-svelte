import ExpoModulesCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Native UI-thread gesture recognizers on iOS (parity with Android `EngineGestureHost.kt`).
/// Drives `SvelteMotionGraph` directly for pan/pinch and emits discrete lifecycle events to JS.
public final class SvelteGestureModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SvelteGesture")
    Events("gestureEvent")

    OnCreate {
      DispatchQueue.main.async {
        SvelteGestureManager.shared.setEventSink { [weak self] payload in
          self?.sendEvent("gestureEvent", payload)
        }
      }
    }

    Function("gestureBatch") { (ints: [Int32], floats: [Double]) -> Bool in
      let floatValues = floats.map { Float($0) }
      DispatchQueue.main.async {
        SvelteGestureManager.shared.applyBatch(ints: ints, floats: floatValues)
      }
      return true
    }

    Function("viewDeleted") { (tag: Int) -> Bool in
      guard tag > 0 else { return true }
      DispatchQueue.main.async {
        SvelteGestureManager.shared.viewDeleted(tag: tag)
      }
      return true
    }

    OnDestroy {
      DispatchQueue.main.async {
        SvelteGestureManager.shared.clear()
      }
    }
  }
}

private func makeGestureEventPayload(
  spec: SvelteGestureRules.GestureSpec,
  phase: Int32,
  state: Int32 = 0,
  tx: Float = 0,
  ty: Float = 0,
  vx: Float = 0,
  vy: Float = 0,
  localPt: CGPoint,
  scale: Float = 1,
  absY: Float
) -> [String: Any] {
  [
    "target": spec.tag,
    "gestureId": Int(spec.gestureId),
    "phase": Int(phase),
    "state": Int(state),
    "translationX": Double(tx),
    "translationY": Double(ty),
    "velocityX": Double(vx),
    "velocityY": Double(vy),
    "x": Double(localPt.x),
    "y": Double(localPt.y),
    "scale": Double(scale),
    "absoluteY": Double(absY),
  ]
}

private final class SveltePanRecognizer: UIGestureRecognizer {
  let spec: SvelteGestureRules.GestureSpec
  let emit: ([String: Any]) -> Void

  private var trackedTouch: UITouch?
  private var downWindowPt: CGPoint = .zero
  private var lastWindowPt: CGPoint = .zero
  private var lastTimestamp: TimeInterval = 0
  private var velocityX: CGFloat = 0
  private var velocityY: CGFloat = 0

  private var startTxVal: Float = 0
  private var startTyVal: Float = 0
  private var startDxPt: Float = 0
  private var startDyPt: Float = 0
  private var armed: Int32 = 0
  private var activeScrollViewToCancel: [UIScrollView] = []

  init(spec: SvelteGestureRules.GestureSpec, emit: @escaping ([String: Any]) -> Void) {
    self.spec = spec
    self.emit = emit
    super.init(target: nil, action: nil)
    self.cancelsTouchesInView = true
  }

  override func reset() {
    super.reset()
    trackedTouch = nil
    velocityX = 0
    velocityY = 0
    armed = 0
    activeScrollViewToCancel.removeAll()
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard let view = self.view, spec.enabled else {
      state = .failed
      return
    }
    let allCount = event.allTouches?.filter { $0.phase != .ended && $0.phase != .cancelled }.count ?? touches.count
    if trackedTouch != nil {
      if spec.maxPointers > 0 && allCount > Int(spec.maxPointers) {
        state = state == .possible ? .failed : .cancelled
      }
      return
    }
    guard let touch = touches.first else {
      state = .failed
      return
    }
    let localPt = touch.location(in: view)
    let scrollAtTop = spec.onlyWhenScrollTop ? SvelteGestureManager.isDescendantScrollAtTop(view) : true
    let ok = SvelteGestureRules.canBeginPan(
      spec,
      pointerCount: allCount,
      localXDp: Float(localPt.x),
      viewWidthDp: Float(view.bounds.width),
      scrollAtTop: scrollAtTop
    )
    if !ok {
      state = .failed
      return
    }
    trackedTouch = touch
    let winPt = touch.location(in: nil)
    downWindowPt = winPt
    lastWindowPt = winPt
    lastTimestamp = event.timestamp
    velocityX = 0
    velocityY = 0
    armed = 0
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesMoved(touches, with: event)
    guard let view = self.view, let touch = trackedTouch, touches.contains(touch) else { return }

    let winPt = touch.location(in: nil)
    let dt = event.timestamp - lastTimestamp
    if dt > 0.001 && dt < 0.25 {
      let instVx = (winPt.x - lastWindowPt.x) / CGFloat(dt)
      let instVy = (winPt.y - lastWindowPt.y) / CGFloat(dt)
      velocityX = velocityX * 0.4 + instVx * 0.6
      velocityY = velocityY * 0.4 + instVy * 0.6
    }
    lastWindowPt = winPt
    lastTimestamp = event.timestamp

    let dxPt = Float(winPt.x - downWindowPt.x)
    let dyPt = Float(winPt.y - downWindowPt.y)
    let localPt = touch.location(in: view)

    if state == .possible {
      switch SvelteGestureRules.evaluatePanMove(spec, dxDp: dxPt, dyDp: dyPt) {
      case SvelteGestureRules.panFail:
        state = .failed
        return
      case SvelteGestureRules.panActivate:
        startTxVal = spec.driveTxId > 0 ? SvelteMotionGraph.shared.readValue(id: spec.driveTxId) : 0
        startTyVal = spec.driveTyId > 0 ? SvelteMotionGraph.shared.readValue(id: spec.driveTyId) : 0
        startDxPt = dxPt
        startDyPt = dyPt
        armed = 0
        state = .began
        cancelCompetingScrollViews()
        cancelCompetingAncestorPans()
        emitEvent(phase: SvelteGestureRules.phaseActive, stateFlags: 0, tx: dxPt, ty: dyPt, vx: 0, vy: 0, localPt: localPt, absY: Float(winPt.y))
        applyPanDrive(dxPt: dxPt, dyPt: dyPt)
      default:
        break
      }
      return
    }

    if state == .began || state == .changed {
      state = .changed
      applyPanDrive(dxPt: dxPt, dyPt: dyPt)
      if spec.emitUpdates {
        emitEvent(phase: SvelteGestureRules.phaseUpdate, stateFlags: armed, tx: dxPt, ty: dyPt, vx: Float(velocityX), vy: Float(velocityY), localPt: localPt, absY: Float(winPt.y))
      }
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    guard let touch = trackedTouch, touches.contains(touch) else { return }
    let winPt = touch.location(in: nil)
    let dxPt = Float(winPt.x - downWindowPt.x)
    let dyPt = Float(winPt.y - downWindowPt.y)
    let localPt = self.view.map { touch.location(in: $0) } ?? .zero
    if state == .began || state == .changed {
      emitEvent(phase: SvelteGestureRules.phaseEnd, stateFlags: armed, tx: dxPt, ty: dyPt, vx: Float(velocityX), vy: Float(velocityY), localPt: localPt, absY: Float(winPt.y))
      state = .ended
    } else {
      state = .failed
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    guard let touch = trackedTouch, touches.contains(touch) else { return }
    let winPt = touch.location(in: nil)
    let dxPt = Float(winPt.x - downWindowPt.x)
    let dyPt = Float(winPt.y - downWindowPt.y)
    let localPt = self.view.map { touch.location(in: $0) } ?? .zero
    if state == .began || state == .changed {
      emitEvent(phase: SvelteGestureRules.phaseCancel, stateFlags: armed, tx: dxPt, ty: dyPt, vx: Float(velocityX), vy: Float(velocityY), localPt: localPt, absY: Float(winPt.y))
      state = .cancelled
    } else {
      state = .failed
    }
  }

  func noteSimultaneousScrollView(_ scrollView: UIScrollView) {
    if !activeScrollViewToCancel.contains(where: { $0 === scrollView }) {
      activeScrollViewToCancel.append(scrollView)
    }
  }

  private func cancelCompetingScrollViews() {
    for sv in activeScrollViewToCancel {
      let gr = sv.panGestureRecognizer
      if gr.state == .began || gr.state == .changed || gr.state == .possible {
        gr.isEnabled = false
        gr.isEnabled = true
      }
    }
    activeScrollViewToCancel.removeAll()
  }

  /// Innermost `SveltePanRecognizer` wins over any ancestor `SveltePanRecognizer`
  /// (e.g., row `SwipeRow` inside `InboxTab` pull-to-search or `ConversationSliderHost`).
  private func cancelCompetingAncestorPans() {
    var cursor = self.view?.superview
    var hops = 0
    while let ancestor = cursor, hops < 64 {
      if let recognizers = ancestor.gestureRecognizers {
        for gr in recognizers {
          if let otherPan = gr as? SveltePanRecognizer, otherPan !== self {
            if otherPan.state == .possible || otherPan.state == .began || otherPan.state == .changed {
              otherPan.isEnabled = false
              otherPan.isEnabled = true
            }
          }
        }
      }
      cursor = ancestor.superview
      hops += 1
    }
  }

  private func applyPanDrive(dxPt: Float, dyPt: Float) {
    var armInput: Float = 0
    if spec.driveTxId > 0 {
      let effDx = spec.driveTxMode == SvelteGestureRules.driveAddStart ? (dxPt - startDxPt) : dxPt
      let v = SvelteGestureRules.mapPanDrive(
        startValue: startTxVal,
        deltaDp: effDx,
        mode: spec.driveTxMode,
        scale: spec.txScale,
        minVal: spec.txMin,
        maxVal: spec.txMax,
        rubberLinearEndDp: spec.rubberLinearEndDp,
        rubberFactor: spec.rubberFactor
      )
      SvelteMotionGraph.shared.setFromGesture(id: spec.driveTxId, value: v)
      armInput = v
    }
    if spec.driveTyId > 0 {
      let effDy = spec.driveTyMode == SvelteGestureRules.driveAddStart ? (dyPt - startDyPt) : dyPt
      let v = SvelteGestureRules.mapPanDrive(
        startValue: startTyVal,
        deltaDp: effDy,
        mode: spec.driveTyMode,
        scale: spec.tyScale,
        minVal: spec.tyMin,
        maxVal: spec.tyMax,
        rubberLinearEndDp: spec.rubberLinearEndDp,
        rubberFactor: spec.rubberFactor
      )
      SvelteMotionGraph.shared.setFromGesture(id: spec.driveTyId, value: v)
      armInput = v
    }
    if spec.armThreshold > 0 {
      let nextArmed = SvelteGestureRules.updateArmHysteresis(
        value: armInput,
        prevArmed: armed,
        armThresh: spec.armThreshold,
        disarmThresh: spec.disarmThreshold
      )
      if nextArmed != armed {
        armed = nextArmed
        if spec.armMotionId > 0 {
          SvelteMotionGraph.shared.setFromGesture(id: spec.armMotionId, value: Float(nextArmed))
        }
        let gen = UIImpactFeedbackGenerator(style: .light)
        gen.impactOccurred()
      }
    }
  }

  private func emitEvent(phase: Int32, stateFlags: Int32, tx: Float, ty: Float, vx: Float, vy: Float, localPt: CGPoint, absY: Float) {
    emit(makeGestureEventPayload(
      spec: spec,
      phase: phase,
      state: stateFlags,
      tx: tx,
      ty: ty,
      vx: vx,
      vy: vy,
      localPt: localPt,
      absY: absY
    ))
  }
}

final class SvelteGestureManager: NSObject, UIGestureRecognizerDelegate {
  static let shared = SvelteGestureManager()

  private final class AttachedEntry {
    let gestureId: Int32
    let recognizer: UIGestureRecognizer
    weak var view: UIView?
    var pinchStartScale: Float = 1
    var pinchLastScale: Float = 1
    var longPressDownWinPt: CGPoint = .zero

    init(gestureId: Int32, recognizer: UIGestureRecognizer, view: UIView) {
      self.gestureId = gestureId
      self.recognizer = recognizer
      self.view = view
    }
  }

  private let store = SvelteGestureRules.SpecStore()
  private var onEvent: (([String: Any]) -> Void)?
  private var attachedByTag: [Int: [AttachedEntry]] = [:]
  private var retryItems: [Int: DispatchWorkItem] = [:]
  private var retryGen: [Int: Int] = [:]
  private var nextRetryGen = 0

  private override init() {
    super.init()
  }

  func setEventSink(_ sink: @escaping ([String: Any]) -> Void) {
    self.onEvent = sink
  }

  func applyBatch(ints: [Int32], floats: [Float]) {
    let touchedTags = store.applyWireBatch(ints: ints, floats: floats)
    for tag in touchedTags {
      syncTag(tag, attempt: 0)
    }
  }

  func viewDeleted(tag: Int) {
    cancelRetry(tag: tag)
    detachRecognizers(forTag: tag)
    store.detachTag(tag)
  }

  func clear() {
    for item in retryItems.values { item.cancel() }
    retryItems.removeAll()
    retryGen.removeAll()
    for tag in Array(attachedByTag.keys) {
      detachRecognizers(forTag: tag)
    }
    attachedByTag.removeAll()
    store.clear()
    onEvent = nil
  }

  static func isDescendantScrollAtTop(_ view: UIView) -> Bool {
    if let sv = view as? UIScrollView {
      let topRest = -sv.adjustedContentInset.top
      return sv.contentOffset.y <= topRest + 4
    }
    for sub in view.subviews where !sub.isHidden && sub.alpha > 0.01 {
      if !isDescendantScrollAtTop(sub) { return false }
    }
    return true
  }

  // MARK: - Synchronization & bounded mount retries

  private func cancelRetry(tag: Int) {
    retryGen.removeValue(forKey: tag)
    retryItems.removeValue(forKey: tag)?.cancel()
  }

  private func detachRecognizers(forTag tag: Int) {
    guard let entries = attachedByTag.removeValue(forKey: tag) else { return }
    for entry in entries {
      entry.view?.removeGestureRecognizer(entry.recognizer)
    }
  }

  private func activeSpecs(forTag tag: Int) -> [SvelteGestureRules.GestureSpec] {
    var out: [SvelteGestureRules.GestureSpec] = []
    for i in 0..<store.specCount {
      let s = store.specs[i]
      if s.active && s.tag == tag { out.append(s) }
    }
    return out
  }

  private func syncTag(_ tag: Int, attempt: Int) {
    let specs = activeSpecs(forTag: tag)
    if specs.isEmpty {
      cancelRetry(tag: tag)
      detachRecognizers(forTag: tag)
      return
    }
    guard let view = SvelteVisualApplier.shared.findView(tag: tag) else {
      scheduleRetry(tag: tag, attempt: attempt)
      return
    }
    cancelRetry(tag: tag)
    detachRecognizers(forTag: tag)

    var newEntries: [AttachedEntry] = []
    var singleTaps: [UITapGestureRecognizer] = []
    var doubleTaps: [UITapGestureRecognizer] = []

    for spec in specs {
      let rec: UIGestureRecognizer
      switch spec.type {
      case SvelteGestureRules.typePan:
        let pan = SveltePanRecognizer(spec: spec) { [weak self] payload in
          self?.onEvent?(payload)
        }
        pan.isEnabled = spec.enabled
        pan.delegate = self
        rec = pan
      case SvelteGestureRules.typeTap:
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
        tap.numberOfTapsRequired = max(1, Int(spec.numberOfTaps))
        tap.isEnabled = spec.enabled
        tap.cancelsTouchesInView = false
        tap.delegate = self
        if tap.numberOfTapsRequired >= 2 {
          doubleTaps.append(tap)
        } else {
          singleTaps.append(tap)
        }
        rec = tap
      case SvelteGestureRules.typeLongPress:
        let lp = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
        lp.minimumPressDuration = max(0.1, Double(spec.durationMs) / 1000.0)
        lp.allowableMovement = CGFloat(max(4, spec.maxDistDp))
        lp.isEnabled = spec.enabled
        lp.cancelsTouchesInView = true
        lp.delegate = self
        rec = lp
      case SvelteGestureRules.typePinch:
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
        pinch.isEnabled = spec.enabled
        pinch.cancelsTouchesInView = true
        pinch.delegate = self
        rec = pinch
      default:
        continue
      }
      view.isUserInteractionEnabled = true
      view.addGestureRecognizer(rec)
      newEntries.append(AttachedEntry(gestureId: spec.gestureId, recognizer: rec, view: view))
    }

    // Ensure single-tap waits for double-tap on the same view (Lightbox zoom vs chrome toggle).
    for st in singleTaps {
      for dt in doubleTaps {
        st.require(toFail: dt)
      }
    }

    attachedByTag[tag] = newEntries
  }

  private func scheduleRetry(tag: Int, attempt: Int) {
    let delays = SvelteVisualRules.mountRetryDelaysSec
    guard attempt < delays.count else { return }
    retryItems.removeValue(forKey: tag)?.cancel()
    nextRetryGen &+= 1
    let gen = nextRetryGen
    retryGen[tag] = gen
    let delay = delays[attempt]
    let item = DispatchWorkItem { [weak self] in
      guard let self = self, self.retryGen[tag] == gen else { return }
      self.retryGen.removeValue(forKey: tag)
      self.retryItems.removeValue(forKey: tag)
      self.syncTag(tag, attempt: attempt + 1)
    }
    retryItems[tag] = item
    if delay <= 0 {
      DispatchQueue.main.async(execute: item)
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }
  }

  private func entryFor(_ recognizer: UIGestureRecognizer) -> (AttachedEntry, SvelteGestureRules.GestureSpec)? {
    for entries in attachedByTag.values {
      for e in entries where e.recognizer === recognizer {
        if let spec = store.find(gestureId: e.gestureId) {
          return (e, spec)
        }
      }
    }
    return nil
  }

  // MARK: - Tap / LongPress / Pinch action handlers

  @objc private func handleTap(_ rec: UITapGestureRecognizer) {
    guard rec.state == .ended, let (_, spec) = entryFor(rec) else { return }
    let localPt = rec.view.map { rec.location(in: $0) } ?? .zero
    let winPt = rec.location(in: nil)
    onEvent?(makeGestureEventPayload(
      spec: spec,
      phase: SvelteGestureRules.phaseEnd,
      state: spec.numberOfTaps,
      localPt: localPt,
      absY: Float(winPt.y)
    ))
  }

  @objc private func handleLongPress(_ rec: UILongPressGestureRecognizer) {
    guard let (entry, spec) = entryFor(rec) else { return }
    let localPt = rec.view.map { rec.location(in: $0) } ?? .zero
    let winPt = rec.location(in: nil)
    let phase: Int32
    switch rec.state {
    case .began:
      entry.longPressDownWinPt = winPt
      let gen = UIImpactFeedbackGenerator(style: .medium)
      gen.impactOccurred()
      phase = SvelteGestureRules.phaseActive
    case .changed:
      guard spec.emitUpdates else { return }
      phase = SvelteGestureRules.phaseUpdate
    case .ended:
      phase = SvelteGestureRules.phaseEnd
    case .cancelled, .failed:
      phase = SvelteGestureRules.phaseCancel
    default:
      return
    }
    let dx = Float(winPt.x - entry.longPressDownWinPt.x)
    let dy = Float(winPt.y - entry.longPressDownWinPt.y)
    onEvent?(makeGestureEventPayload(
      spec: spec,
      phase: phase,
      tx: dx,
      ty: dy,
      localPt: localPt,
      absY: Float(winPt.y)
    ))
  }

  @objc private func handlePinch(_ rec: UIPinchGestureRecognizer) {
    guard let (entry, spec) = entryFor(rec) else { return }
    let localPt = rec.view.map { rec.location(in: $0) } ?? .zero
    let winPt = rec.location(in: nil)

    switch rec.state {
    case .began:
      let cur = spec.pinchScaleId > 0 ? SvelteMotionGraph.shared.readValue(id: spec.pinchScaleId) : 1
      entry.pinchStartScale = cur > 0.01 ? cur : 1
      entry.pinchLastScale = entry.pinchStartScale
      onEvent?(makeGestureEventPayload(
        spec: spec,
        phase: SvelteGestureRules.phaseActive,
        localPt: localPt,
        scale: entry.pinchStartScale,
        absY: Float(winPt.y)
      ))
    case .changed:
      let nextScale = SvelteGestureRules.clampPinchScale(
        startScale: entry.pinchStartScale,
        spanRatio: Float(rec.scale),
        minScale: spec.pinchMinScale,
        maxScale: spec.pinchMaxScale
      )
      entry.pinchLastScale = nextScale
      if spec.pinchScaleId > 0 { SvelteMotionGraph.shared.setFromGesture(id: spec.pinchScaleId, value: nextScale) }
      if spec.pinchFocalXId > 0 { SvelteMotionGraph.shared.setFromGesture(id: spec.pinchFocalXId, value: Float(localPt.x)) }
      if spec.pinchFocalYId > 0 { SvelteMotionGraph.shared.setFromGesture(id: spec.pinchFocalYId, value: Float(localPt.y)) }
      if spec.emitUpdates {
        onEvent?(makeGestureEventPayload(
          spec: spec,
          phase: SvelteGestureRules.phaseUpdate,
          localPt: localPt,
          scale: nextScale,
          absY: Float(winPt.y)
        ))
      }
    case .ended, .cancelled, .failed:
      let phase = rec.state == .ended ? SvelteGestureRules.phaseEnd : SvelteGestureRules.phaseCancel
      onEvent?(makeGestureEventPayload(
        spec: spec,
        phase: phase,
        localPt: localPt,
        scale: entry.pinchLastScale,
        absY: Float(winPt.y)
      ))
    default:
      break
    }
  }

  // MARK: - UIGestureRecognizerDelegate

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    // Allow our Pan recognizer to observe touches alongside UIScrollView's pan so fail-before-activate
    // arbitrates vertical scroll vs horizontal swipe / pull-to-search / pull-to-dismiss.
    if let pan = gestureRecognizer as? SveltePanRecognizer,
       let scrollView = otherGestureRecognizer.view as? UIScrollView,
       otherGestureRecognizer === scrollView.panGestureRecognizer {
      pan.noteSimultaneousScrollView(scrollView)
      return true
    }
    // Allow simultaneous pinch and pan (e.g., Lightbox zoom + drag).
    if gestureRecognizer is UIPinchGestureRecognizer && otherGestureRecognizer is SveltePanRecognizer {
      return true
    }
    if gestureRecognizer is SveltePanRecognizer && otherGestureRecognizer is UIPinchGestureRecognizer {
      return true
    }
    return false
  }
}

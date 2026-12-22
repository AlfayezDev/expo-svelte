import QuartzCore
import UIKit

/// UI-thread MotionGraph host backed by unified C++20 `MotionGraphCore` (`SvelteMotionGraphBridge`).
///
/// Replaces `SvelteMotionRules.swift` (1,133 LOC) and `UIWindow.viewWithTag` DFS:
/// - O(1) view lookup via `DirectMountingManager.view(forTag:)`.
/// - ProMotion 60..120 Hz `CADisplayLink` scheduled strictly in `.common` (`NSRunLoopCommonModes`, Mutant #15).
/// - All UIKit/CALayer writes wrapped in `CATransaction.setDisableActions(true)`.
/// - Mirrors live animated transforms back into `DirectEngineCore` via leaf-locked `setAnimatedTransform`.
/// - Pushes discrete `MotionFinish` directly into `DirectEventRing` (`SvelteDirectBridge.dispatchMotionFinish`).
public final class DirectMotionHost: NSObject {
  private let graph = SvelteMotionGraphBridge()
  private let lookupView: (Int32) -> DirectNodeView?

  private var displayLink: CADisplayLink?
  private var lastTimestamp: CFTimeInterval = 0
  private var scrollLinks: [Int32: [SvelteMotionScrollLink]] = [:]
  private var keyboardObservers: [NSObjectProtocol] = []

  public init(lookupView: @escaping (Int32) -> DirectNodeView?) {
    self.lookupView = lookupView
    super.init()
  }

  deinit {
    clear()
  }

  public func applyBatch(ints: [Int32], floats: [Float]) {
    guard !ints.isEmpty else { return }
    var needsEval = false
    var keyboardChanged = false

    ints.withUnsafeBufferPointer { iPtr in
      floats.withUnsafeBufferPointer { fPtr in
        graph.applyBatchInts(
          iPtr.baseAddress!,
          intCount: Int32(ints.count),
          floats: fPtr.baseAddress,
          floatCount: Int32(floats.count)
        ) { [weak self] eval, relPtr, relCnt, unbPtr, unbCnt, scrollPtr, scrollCnt, kbChanged in
          guard let self else { return }
          if eval { needsEval = true }
          if kbChanged { keyboardChanged = true }
          for i in 0..<Int(relCnt) {
            self.removeScrollLinks(forValue: relPtr[i])
          }
          for i in 0..<Int(unbCnt) {
            self.restoreViewOverrides(tag: unbPtr[i])
          }
          for i in 0..<Int(scrollCnt) {
            let link = scrollPtr[i]
            self.attachScrollLink(link)
          }
        }
      }
    }

    if keyboardChanged { ensureKeyboardObservers() }
    if needsEval {
      graph.evaluateGraph()
      applyDirtyTargets()
    }
    flushFinishes()
    ensureRunning()
  }

  @discardableResult
  public func setValue(_ value: Float, forNodeId id: Int32) -> Bool {
    guard graph.setValue(value, forNodeId: id) else { return false }
    graph.evaluateGraph()
    applyDirtyTargets()
    return true
  }

  public func value(forNodeId id: Int32) -> Float {
    graph.value(forNodeId: id)
  }

  public var hasFlipArms: Bool {
    graph.hasFlipArms
  }

  public func onLayoutChanged(
    tag: Int32,
    view: DirectNodeView,
    oldX: CGFloat,
    oldY: CGFloat,
    oldW: CGFloat,
    oldH: CGFloat,
    newX: CGFloat,
    newY: CGFloat,
    newW: CGFloat,
    newH: CGFloat
  ) {
    guard graph.hasFlipArms, oldW > 0, oldH > 0 else { return }
    let st = view.directState
    let curTx = Float((st.motionMask & (1 << 2)) != 0 ? st.motionTx : st.tx)
    let curTy = Float((st.motionMask & (1 << 3)) != 0 ? st.motionTy : st.ty)
    let curSx = Float((st.motionMask & (1 << 4)) != 0 ? st.motionSx : st.sx)
    let curSy = Float((st.motionMask & (1 << 5)) != 0 ? st.motionSy : st.sy)
    if graph.onLayoutChanged(
      forTag: tag,
      oldL: Float(oldX), oldT: Float(oldY), oldW: Float(oldW), oldH: Float(oldH),
      newL: Float(newX), newT: Float(newY), newW: Float(newW), newH: Float(newH),
      curTx: curTx, curTy: curTy, curSx: curSx, curSy: curSy
    ) {
      applyDirtyTargets()
      ensureRunning()
    }
  }

  public func onViewDeleted(tag: Int32) {
    graph.releaseOwned(byTag: tag)
    scrollLinks.removeValue(forKey: tag)
    SvelteDirectBridge.clearAnimatedTransform(forTag: tag)
  }

  public func clear() {
    stopDisplayLink()
    graph.clear()
    scrollLinks.removeAll()
    for obs in keyboardObservers {
      NotificationCenter.default.removeObserver(obs)
    }
    keyboardObservers.removeAll()
  }

  private func ensureRunning() {
    if graph.activeAnimCount > 0 {
      if displayLink == nil {
        let link = CADisplayLink(target: self, selector: #selector(onFrame(_:)))
        if #available(iOS 15.0, *) {
          link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        }
        // Hard Invariant (Mutant #15): `.common` (`NSRunLoopCommonModes`) keeps animations live during scroll!
        link.add(to: .main, forMode: .common)
        lastTimestamp = CACurrentMediaTime()
        displayLink = link
      }
    } else {
      stopDisplayLink()
    }
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
  }

  @objc private func onFrame(_ link: CADisplayLink) {
    let now = link.timestamp > 0 ? link.timestamp : CACurrentMediaTime()
    let dt = Float(max(0, min(0.05, now - lastTimestamp)))
    lastTimestamp = now
    if graph.step(withDtSec: dt) {
      applyDirtyTargets()
    }
    flushFinishes()
    if graph.activeAnimCount <= 0 {
      stopDisplayLink()
    }
  }

  private func applyDirtyTargets() {
    graph.drainRestoredTags { [weak self] tag in
      self?.restoreViewOverrides(tag: tag)
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    graph.drainDirtyTargets { [weak self] tag, writesPtr, count in
      guard let self, let view = self.lookupView(tag) else { return }
      let st = view.directState
      var touchedTransform = false
      var touchedBox = false
      var touchedLayout = false

      for i in 0..<Int(count) {
        let w = writesPtr[i]
        switch w.propCode {
        case 1: // opacity
          st.motionMask |= (1 << 1)
          st.motionOpacity = w.floatValue
          view.alpha = CGFloat(max(0, min(1, w.floatValue)))
        case 2: // tx
          st.motionMask |= (1 << 2)
          st.motionTx = CGFloat(w.floatValue)
          touchedTransform = true
        case 3: // ty
          st.motionMask |= (1 << 3)
          st.motionTy = CGFloat(w.floatValue)
          touchedTransform = true
        case 4: // sx
          st.motionMask |= (1 << 4)
          st.motionSx = CGFloat(w.floatValue)
          touchedTransform = true
        case 5: // sy
          st.motionMask |= (1 << 5)
          st.motionSy = CGFloat(w.floatValue)
          touchedTransform = true
        case 6: // uniform scale
          st.motionMask |= (1 << 4) | (1 << 5)
          st.motionSx = CGFloat(w.floatValue)
          st.motionSy = CGFloat(w.floatValue)
          touchedTransform = true
        case 7: // rotDeg
          st.motionMask |= (1 << 7)
          st.motionRotDeg = CGFloat(w.floatValue)
          touchedTransform = true
        case 8: // bgColor
          st.motionHasBg = true
          st.motionBgArgb = w.colorArgb
          touchedBox = true
        case 9: // borderColor
          st.motionHasBorderColor = true
          st.motionBorderColorArgb = w.colorArgb
          touchedBox = true
        case 10: // borderRadius
          st.motionHasRadius = true
          st.motionRadius = CGFloat(max(0, w.floatValue))
          touchedBox = true
        case 11: // zIndex
          st.motionHasZIndex = true
          st.motionZIndex = CGFloat(w.floatValue)
          view.layer.zPosition = st.motionZIndex
        case 12: // width
          st.motionHasWidth = true
          st.motionWidth = CGFloat(max(0, w.floatValue))
          touchedLayout = true
        case 13: // height
          st.motionHasHeight = true
          st.motionHeight = CGFloat(max(0, w.floatValue))
          touchedLayout = true
        case 14: // top
          st.motionHasTop = true
          st.motionTop = CGFloat(w.floatValue)
          touchedLayout = true
        case 15: // originX (pt)
          st.motionHasOriginX = true
          st.motionOriginX = CGFloat(w.floatValue)
          touchedTransform = true
        case 16: // originY (pt)
          st.motionHasOriginY = true
          st.motionOriginY = CGFloat(w.floatValue)
          touchedTransform = true
        case 17: // left
          st.motionHasLeft = true
          st.motionLeft = CGFloat(w.floatValue)
          touchedLayout = true
        case 18: // pointerEvents (0=auto, 1=none, 2=box-none, 3=box-only — matches MotionGraph.kt & DirectPointerEvents!)
          let code = max(0, min(3, Int32(w.floatValue.rounded())))
          st.motionHasPointerEvents = true
          st.motionPointerEvents = DirectPointerEvents(rawValue: code) ?? .auto
        case 19: // textColor
          st.motionHasTextColor = true
          st.motionTextColorArgb = w.colorArgb
          if let tv = view as? DirectTextView {
            tv.setMotionTextColor(w.colorArgb)
          }
        default:
          break
        }
      }

      if touchedLayout {
        DirectStyleApplier.applyEffectiveLayout(to: view)
      }
      if touchedTransform {
        DirectStyleApplier.applyEffectiveTransform(to: view)
        let tx = Float((st.motionMask & (1 << 2)) != 0 ? st.motionTx : st.tx)
        let ty = Float((st.motionMask & (1 << 3)) != 0 ? st.motionTy : st.ty)
        let sx = Float((st.motionMask & (1 << 4)) != 0 ? st.motionSx : st.sx)
        let sy = Float((st.motionMask & (1 << 5)) != 0 ? st.motionSy : st.sy)
        SvelteDirectBridge.setAnimatedTransformForTag(tag, txPt: tx, tyPt: ty, scaleX: sx, scaleY: sy)
      }
      if touchedBox {
        DirectStyleApplier.applyBoxVisuals(to: view)
      }
    }
  }

  private func restoreViewOverrides(tag: Int32) {
    SvelteDirectBridge.clearAnimatedTransform(forTag: tag)
    guard let view = lookupView(tag) else { return }
    let st = view.directState
    let hadLayout = st.motionHasWidth || st.motionHasHeight || st.motionHasLeft || st.motionHasTop
    let hadTextColor = st.motionHasTextColor
    st.motionMask = 0
    st.motionHasBg = false
    st.motionHasBorderColor = false
    st.motionHasRadius = false
    st.motionHasZIndex = false
    st.motionHasPointerEvents = false
    st.motionHasWidth = false
    st.motionHasHeight = false
    st.motionHasLeft = false
    st.motionHasTop = false
    st.motionHasOriginX = false
    st.motionHasOriginY = false
    st.motionHasTextColor = false
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    view.alpha = CGFloat(max(0, min(1, st.opacity)))
    view.layer.zPosition = st.zIndex
    if hadLayout {
      DirectStyleApplier.applyEffectiveLayout(to: view)
    }
    DirectStyleApplier.applyEffectiveTransform(to: view)
    DirectStyleApplier.applyBoxVisuals(to: view)
    if hadTextColor, let tv = view as? DirectTextView {
      tv.setMotionTextColor(nil)
    }
    CATransaction.commit()
  }

  private func flushFinishes() {
    graph.drainFinishes { finish in
      SvelteDirectBridge.dispatchMotionFinish(
        forId: finish.id, seq: finish.seq, finished: finish.finished.boolValue, value: finish.value)
    }
  }

  private func attachScrollLink(_ link: SvelteMotionScrollLink) {
    var list = scrollLinks[link.scrollTag] ?? []
    list.removeAll { $0.valueId == link.valueId }
    list.append(link)
    scrollLinks[link.scrollTag] = list
    if let sv = lookupView(link.scrollTag) as? DirectScrollView {
      sv.onScrollDidChange = { [weak self] ox, oy in
        self?.handleScrollChange(scrollTag: link.scrollTag, ox: ox, oy: oy)
      }
    }
  }

  private func removeScrollLinks(forValue valueId: Int32) {
    for (scrollTag, var list) in scrollLinks {
      list.removeAll { $0.valueId == valueId }
      scrollLinks[scrollTag] = list.isEmpty ? nil : list
    }
  }

  private func handleScrollChange(scrollTag: Int32, ox: CGFloat, oy: CGFloat) {
    guard let list = scrollLinks[scrollTag], !list.isEmpty else { return }
    var any = false
    for link in list {
      var val = Float(link.axis == 1 ? ox : oy)
      if link.clampMax.boolValue { val = max(0, min(link.maxDp, val)) }
      if graph.setValue(val, forNodeId: link.valueId) { any = true }
    }
    if any {
      graph.evaluateGraph()
      applyDirtyTargets()
      flushFinishes()
    }
  }

  private func ensureKeyboardObservers() {
    guard keyboardObservers.isEmpty else { return }
    let nc = NotificationCenter.default
    keyboardObservers.append(nc.addObserver(
      forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main
    ) { [weak self] note in
      self?.handleKeyboardNotification(note, hiding: false)
    })
    keyboardObservers.append(nc.addObserver(
      forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main
    ) { [weak self] note in
      self?.handleKeyboardNotification(note, hiding: true)
    })
  }

  private func handleKeyboardNotification(_ note: Notification, hiding: Bool) {
    guard graph.hasKeyboardLinks else { return }
    let endRect = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .zero
    let screenH = UIScreen.main.bounds.height
    let heightPt = hiding ? 0 : Float(max(0, screenH - endRect.minY))
    let progress: Float = heightPt > 1 ? 1.0 : 0.0
    graph.updateKeyboardHeight(heightPt, progress: progress)
    applyDirtyTargets()
  }
}

/// UI-thread Gesture Arena host backed by unified C++20 `GestureArenaCore` (`SvelteGestureArenaBridge`).
///
/// Tracks window-space pan coordinates (`touch.location(in: nil)`), evaluates fail-before-active rules
/// identically to Android, drives `DirectMotionHost` values directly on the UI thread, and emits
/// zero-JSON `GestureEvent` / `GestureUpdate` into `DirectEventRing`.
public final class DirectGestureHost {
  private let arena = SvelteGestureArenaBridge()
  private let motion: DirectMotionHost
  private let lookupView: (Int32) -> DirectNodeView?

  private struct ActivePan {
    let spec: SvelteGestureSpecSnapshot
    let startWinPt: CGPoint
    let startTxVal: Float
    let startTyVal: Float
    var lastWinPt: CGPoint
    var lastTs: CFTimeInterval
    var velX: Float
    var velY: Float
    var active: Bool
    var failed: Bool
    var armed: Int32
  }

  private struct ActiveTap {
    let spec: SvelteGestureSpecSnapshot
    let downWinPt: CGPoint
    let downMs: Int64
    var failed: Bool
  }

  private var activePans: [ActivePan] = []
  private var activeTaps: [ActiveTap] = []
  private var lastTapUp: [Int32: (ms: Int64, pt: CGPoint)] = [:]

  public init(motion: DirectMotionHost, lookupView: @escaping (Int32) -> DirectNodeView?) {
    self.motion = motion
    self.lookupView = lookupView
  }

  public func applyBatch(ints: [Int32], floats: [Float]) {
    guard !ints.isEmpty else { return }
    ints.withUnsafeBufferPointer { iPtr in
      floats.withUnsafeBufferPointer { fPtr in
        _ = arena.applyBatchInts(
          iPtr.baseAddress!,
          intCount: Int32(ints.count),
          floats: fPtr.baseAddress,
          floatCount: Int32(floats.count)
        )
      }
    }
  }

  public var hasFlipArms: Bool {
    graph.hasFlipArms
  }

  public func onLayoutChanged(
    tag: Int32,
    view: DirectNodeView,
    oldX: CGFloat,
    oldY: CGFloat,
    oldW: CGFloat,
    oldH: CGFloat,
    newX: CGFloat,
    newY: CGFloat,
    newW: CGFloat,
    newH: CGFloat
  ) {
    guard graph.hasFlipArms, oldW > 0, oldH > 0 else { return }
    let st = view.directState
    let curTx = Float((st.motionMask & (1 << 2)) != 0 ? st.motionTx : st.tx)
    let curTy = Float((st.motionMask & (1 << 3)) != 0 ? st.motionTy : st.ty)
    let curSx = Float((st.motionMask & (1 << 4)) != 0 ? st.motionSx : st.sx)
    let curSy = Float((st.motionMask & (1 << 5)) != 0 ? st.motionSy : st.sy)
    if graph.onLayoutChanged(
      forTag: tag,
      oldL: Float(oldX), oldT: Float(oldY), oldW: Float(oldW), oldH: Float(oldH),
      newL: Float(newX), newT: Float(newY), newW: Float(newW), newH: Float(newH),
      curTx: curTx, curTy: curTy, curSx: curSx, curSy: curSy
    ) {
      applyDirtyTargets()
      ensureRunning()
    }
  }

  public func onViewDeleted(tag: Int32) {
    _ = arena.detachTag(tag)
    activePans.removeAll { $0.spec.tag == tag }
    activeTaps.removeAll { $0.spec.tag == tag }
  }

  public var hasActivePan: Bool {
    activePans.contains { $0.active && !$0.failed }
  }

  public func clear() {
    arena.clear()
    activePans.removeAll()
    activeTaps.removeAll()
    lastTapUp.removeAll()
  }

  public func handleTouchesBegan(_ touches: Set<UITouch>, in root: UIView) {
    guard let touch = touches.first else { return }
    let winPt = touch.location(in: nil)
    let nowMs = Int64(CACurrentMediaTime() * 1000.0)
    var cur: UIView? = root.hitTest(touch.location(in: root), with: nil)
    var seenTags = Set<Int32>()

    while let view = cur {
      if let node = view as? DirectNodeView {
        let tag = node.directState.tag
        if seenTags.insert(tag).inserted {
          let localPt = touch.location(in: node)
          let scrollAtTop = (node as? UIScrollView).map { $0.contentOffset.y <= 0.5 } ?? true
          arena.forEachSpec(forTag: tag) { [weak self] spec in
            guard let self else { return }
            if spec.type == 1 { // Pan
              if self.arena.canBeginPan(
                forGestureId: spec.gestureId,
                pointerCount: Int32(touches.count),
                localXPt: Float(localPt.x),
                viewWidthPt: Float(node.bounds.width),
                scrollAtTop: scrollAtTop
              ) {
                self.activePans.append(ActivePan(
                  spec: spec,
                  startWinPt: winPt,
                  startTxVal: spec.driveTxId > 0 ? self.motion.value(forNodeId: spec.driveTxId) : 0,
                  startTyVal: spec.driveTyId > 0 ? self.motion.value(forNodeId: spec.driveTyId) : 0,
                  lastWinPt: winPt,
                  lastTs: touch.timestamp,
                  velX: 0,
                  velY: 0,
                  active: false,
                  failed: false,
                  armed: 0
                ))
              }
            } else if spec.type == 2 { // Tap
              self.activeTaps.append(ActiveTap(spec: spec, downWinPt: winPt, downMs: nowMs, failed: false))
            }
          }
        }
      }
      cur = view.superview
    }
  }

  public func handleTouchesMoved(_ touches: Set<UITouch>, in root: UIView) {
    guard let touch = touches.first else { return }
    let winPt = touch.location(in: nil)
    let ts = touch.timestamp

    for i in activePans.indices {
      if activePans[i].failed { continue }
      let spec = activePans[i].spec
      let dx = Float(winPt.x - activePans[i].startWinPt.x)
      let dy = Float(winPt.y - activePans[i].startWinPt.y)
      let dt = max(0.001, ts - activePans[i].lastTs)
      activePans[i].velX = Float((winPt.x - activePans[i].lastWinPt.x) / dt)
      activePans[i].velY = Float((winPt.y - activePans[i].lastWinPt.y) / dt)
      activePans[i].lastWinPt = winPt
      activePans[i].lastTs = ts

      if !activePans[i].active {
        let decision = arena.evaluatePanMove(forGestureId: spec.gestureId, dxPt: dx, dyPt: dy)
        if decision == 2 {
          activePans[i].failed = true
          continue
        }
        if decision == 1 {
          activePans[i].active = true
          emitGesture(spec: spec, phase: 1, stateFlags: 0, tx: dx, ty: dy, vx: activePans[i].velX, vy: activePans[i].velY, winPt: winPt)
        }
      }
      if activePans[i].active {
        drivePanMotion(pan: &activePans[i], dx: dx, dy: dy)
        if (spec.flags & (1 << 2)) != 0 {
          emitGesture(spec: spec, phase: 2, stateFlags: activePans[i].armed, tx: dx, ty: dy, vx: activePans[i].velX, vy: activePans[i].velY, winPt: winPt)
        }
      }
    }
  }

  public func handleTouchesEnded(_ touches: Set<UITouch>, in root: UIView) {
    finishTouches(touches, cancelled: false)
  }

  public func handleTouchesCancelled(_ touches: Set<UITouch>, in root: UIView) {
    finishTouches(touches, cancelled: true)
  }

  private func finishTouches(_ touches: Set<UITouch>, cancelled: Bool) {
    guard let touch = touches.first else {
      activePans.removeAll()
      activeTaps.removeAll()
      return
    }
    let winPt = touch.location(in: nil)
    let nowMs = Int64(CACurrentMediaTime() * 1000.0)

    for pan in activePans where pan.active && !pan.failed {
      let dx = Float(winPt.x - pan.startWinPt.x)
      let dy = Float(winPt.y - pan.startWinPt.y)
      emitGesture(
        spec: pan.spec, phase: cancelled ? 4 : 3, stateFlags: pan.armed,
        tx: dx, ty: dy, vx: pan.velX, vy: pan.velY, winPt: winPt)
    }
    activePans.removeAll()

    if !cancelled {
      for tap in activeTaps where !tap.failed {
        let dx = Float(winPt.x - tap.downWinPt.x)
        let dy = Float(winPt.y - tap.downWinPt.y)
        let elapsed = nowMs - tap.downMs
        if SvelteGestureArenaBridge.isValidTapDx(
          dx, dy: dy, elapsedMs: elapsed, maxDistPt: tap.spec.maxDistDp, maxDurationMs: tap.spec.durationMs
        ) {
          if tap.spec.numberOfTaps <= 1 {
            emitGesture(spec: tap.spec, phase: 3, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
          } else if let prev = lastTapUp[tap.spec.gestureId],
                    SvelteGestureArenaBridge.isValidDoubleTapFirstUpMs(
                      prev.ms, secondDownMs: tap.downMs,
                      dxPt: Float(tap.downWinPt.x - prev.pt.x), dyPt: Float(tap.downWinPt.y - prev.pt.y)
                    ) {
            lastTapUp.removeValue(forKey: tap.spec.gestureId)
            emitGesture(spec: tap.spec, phase: 3, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
          } else {
            lastTapUp[tap.spec.gestureId] = (ms: nowMs, pt: winPt)
          }
        }
      }
    }
    activeTaps.removeAll()
  }

  private func drivePanMotion(pan: inout ActivePan, dx: Float, dy: Float) {
    let spec = pan.spec
    var driveMetric: Float = 0
    if spec.driveTxId > 0 {
      let mapped = SvelteGestureArenaBridge.mapPanDriveStart(
        pan.startTxVal, deltaPt: dx, mode: spec.driveTxMode,
        scale: spec.txScale, minVal: spec.txMin, maxVal: spec.txMax,
        rubberLinearEnd: spec.rubberLinearEndDp, rubberFactor: spec.rubberFactor)
      _ = motion.setValue(mapped, forNodeId: spec.driveTxId)
      driveMetric = abs(mapped)
    }
    if spec.driveTyId > 0 {
      let mapped = SvelteGestureArenaBridge.mapPanDriveStart(
        pan.startTyVal, deltaPt: dy, mode: spec.driveTyMode,
        scale: spec.tyScale, minVal: spec.tyMin, maxVal: spec.tyMax,
        rubberLinearEnd: spec.rubberLinearEndDp, rubberFactor: spec.rubberFactor)
      _ = motion.setValue(mapped, forNodeId: spec.driveTyId)
      driveMetric = max(driveMetric, abs(mapped))
    }
    if spec.armThreshold > 0 {
      let nextArmed = SvelteGestureArenaBridge.updateArmHysteresisValue(
        driveMetric, prevArmed: pan.armed, armThresh: spec.armThreshold, disarmThresh: spec.disarmThreshold)
      if nextArmed != pan.armed {
        pan.armed = nextArmed
        if spec.armMotionId > 0 {
          _ = motion.setValue(Float(nextArmed), forNodeId: spec.armMotionId)
        }
      }
    }
  }

  private func emitGesture(
    spec: SvelteGestureSpecSnapshot,
    phase: Int32,
    stateFlags: Int32,
    tx: Float,
    ty: Float,
    vx: Float,
    vy: Float,
    winPt: CGPoint
  ) {
    var localPt = winPt
    if let view = lookupView(spec.tag) {
      localPt = view.convert(winPt, from: nil)
    }
    SvelteDirectBridge.dispatchGestureEvent(
      forTag: spec.tag,
      gestureId: spec.gestureId,
      phase: phase,
      stateFlags: stateFlags,
      tx: tx,
      ty: ty,
      vx: vx,
      vy: vy,
      localX: Float(localPt.x),
      localY: Float(localPt.y),
      scale: 1.0,
      absY: Float(winPt.y)
    )
  }
}

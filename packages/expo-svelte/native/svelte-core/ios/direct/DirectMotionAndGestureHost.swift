import QuartzCore
import UIKit

/// UI-thread MotionGraph host backed by C++20 `MotionGraphCore` (`SvelteMotionGraphBridge`).
/// Uses O(1) view lookup via `DirectMountingManager.view(forTag:)`, runs its `CADisplayLink`
/// in `.common` (`NSRunLoopCommonModes`), disables implicit CALayer actions, mirrors live
/// transforms back into `DirectEngineCore`, and pushes `MotionFinish` into `DirectEventRing`.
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
    }
    applyDirtyTargets()
    flushFinishes()
    ensureRunning()
  }

  @discardableResult
  public func setValue(_ value: Float, forNodeId id: Int32) -> Bool {
    guard graph.setValue(value, forNodeId: id) else { return false }
    graph.evaluateGraph()
    applyDirtyTargets()
    flushFinishes()
    return true
  }

  public func value(forNodeId id: Int32) -> Float {
    graph.value(forNodeId: id)
  }

  public func onViewCreated(tag: Int32) {
    if let links = scrollLinks[tag], !links.isEmpty, let sv = lookupView(tag) as? DirectScrollView {
      sv.onScrollDidChange = { [weak self] ox, oy in
        self?.handleScrollChange(scrollTag: tag, ox: ox, oy: oy)
      }
      handleScrollChange(scrollTag: tag, ox: sv.scrollOffset.x, oy: sv.scrollOffset.y)
    }
    if graph.hasTargetBindings(forTag: tag), let view = lookupView(tag) {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      defer { CATransaction.commit() }
      graph.collectWrites(forTag: tag) { [weak self] writesPtr, count in
        self?.applyWrites(tag: tag, view: view, writesPtr: writesPtr, count: count)
      }
      if let tv = view as? DirectTextView {
        graph.collectTextWrites(forTag: tag) { utf8Ptr, len in
          let bytes = UnsafeRawBufferPointer(start: utf8Ptr, count: Int(max(0, len)))
          let str = String(decoding: bytes, as: UTF8.self)
          tv.setMotionFormattedText(str)
        }
      }
    }
  }

  public func onViewDeleted(tag: Int32) {
    graph.releaseOwned(byTag: tag)
    scrollLinks.removeValue(forKey: tag)
    SvelteDirectBridge.clearAnimatedTransform(forTag: tag)
    flushFinishes()
  }

  public func hasTargetBindings(tag: Int32) -> Bool {
    graph.hasTargetBindings(forTag: tag)
  }

  public func setTagVisibility(tag: Int32, visibility: Int32) {
    if graph.setTagVisibility(tag, visibility: visibility) {
      ensureRunning()
    } else {
      stopDisplayLink()
    }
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
        // `.common` (`NSRunLoopCommonModes`) keeps animations live during scroll tracking.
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
    var beganTx = false
    let ensureTx = {
      if !beganTx {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        beganTx = true
      }
    }
    defer {
      if beganTx { CATransaction.commit() }
    }

    graph.drainDirtyTargets { [weak self] tag, writesPtr, count in
      guard let self, let view = self.lookupView(tag) else { return }
      ensureTx()
      self.applyWrites(tag: tag, view: view, writesPtr: writesPtr, count: count)
    }
    graph.drainDirtyTextWrites { [weak self] tag, utf8Ptr, len in
      guard let self, let tv = self.lookupView(tag) as? DirectTextView else { return }
      ensureTx()
      let bytes = UnsafeRawBufferPointer(start: utf8Ptr, count: Int(max(0, len)))
      let str = String(decoding: bytes, as: UTF8.self)
      tv.setMotionFormattedText(str)
    }
  }

  private func applyWrites(
    tag: Int32,
    view: DirectNodeView,
    writesPtr: UnsafePointer<SvelteMotionPropWrite>,
    count: Int32
  ) {
    let st = view.directState
    var touchedTransform = false
    var touchedBox = false
    var touchedLayout = false

    for i in 0..<Int(count) {
      let w = writesPtr[i]
      switch w.propCode {
      case 1: // opacity
        st.motionMask |= DirectMotionBit.opacity
        st.motionOpacity = w.floatValue
        if !st.swipeOverridesAlpha {
          view.alpha = CGFloat(max(0, min(1, w.floatValue)))
        }
      case 2: // tx
        st.motionMask |= DirectMotionBit.tx; st.motionTx = CGFloat(w.floatValue); touchedTransform = true
      case 3: // ty
        st.motionMask |= DirectMotionBit.ty; st.motionTy = CGFloat(w.floatValue); touchedTransform = true
      case 4: // sx
        st.motionMask |= DirectMotionBit.sx; st.motionSx = CGFloat(w.floatValue); touchedTransform = true
      case 5: // sy
        st.motionMask |= DirectMotionBit.sy; st.motionSy = CGFloat(w.floatValue); touchedTransform = true
      case 6: // uniform scale
        st.motionMask |= DirectMotionBit.sx | DirectMotionBit.sy
        st.motionSx = CGFloat(w.floatValue); st.motionSy = CGFloat(w.floatValue); touchedTransform = true
      case 7: // rotDeg
        st.motionMask |= DirectMotionBit.rotDeg; st.motionRotDeg = CGFloat(w.floatValue); touchedTransform = true
      case 8: // bgColor
        st.motionMask |= DirectMotionBit.bg; st.motionBgArgb = w.colorArgb; touchedBox = true
      case 9: // borderColor
        st.motionMask |= DirectMotionBit.borderColor; st.motionBorderColorArgb = w.colorArgb; touchedBox = true
      case 10: // borderRadius
        st.motionMask |= DirectMotionBit.radius; st.motionRadius = CGFloat(max(0, w.floatValue)); touchedBox = true
      case 11: // zIndex
        st.motionMask |= DirectMotionBit.zIndex; st.motionZIndex = CGFloat(w.floatValue)
        view.layer.zPosition = st.motionZIndex
      case 12: // width
        st.motionMask |= DirectMotionBit.width; st.motionWidth = CGFloat(max(0, w.floatValue)); touchedLayout = true
      case 13: // height
        st.motionMask |= DirectMotionBit.height; st.motionHeight = CGFloat(max(0, w.floatValue)); touchedLayout = true
      case 14: // top
        st.motionMask |= DirectMotionBit.top; st.motionTop = CGFloat(w.floatValue); touchedLayout = true
      case 15: // originX (pt)
        st.motionMask |= DirectMotionBit.originX; st.motionOriginX = CGFloat(w.floatValue); touchedTransform = true
      case 16: // originY (pt)
        st.motionMask |= DirectMotionBit.originY; st.motionOriginY = CGFloat(w.floatValue); touchedTransform = true
      case 17: // left
        st.motionMask |= DirectMotionBit.left; st.motionLeft = CGFloat(w.floatValue); touchedLayout = true
      case 18: // pointerEvents (0=auto, 1=none, 2=box-none, 3=box-only; matches MotionGraph.kt & DirectPointerEvents)
        let code = max(0, min(3, Int32(w.floatValue.rounded())))
        st.motionMask |= DirectMotionBit.pointerEvents
        st.motionPointerEvents = DirectPointerEvents(rawValue: code) ?? .auto
      case 19: // textColor
        st.motionMask |= DirectMotionBit.textColor
        st.motionTextColorArgb = w.colorArgb
        if let tv = view as? DirectTextView {
          tv.setMotionTextColor(w.colorArgb)
        } else if let iv = view as? DirectInputView {
          iv.setMotionTextColor(w.colorArgb)
        }
      case 20: // canvasScrubX
        if let cv = view as? DirectCanvasView {
          cv.setMotionScrubX(w.floatValue)
        }
      case 21: // canvasProgress
        if let cv = view as? DirectCanvasView {
          cv.setMotionProgress(w.floatValue)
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
      let tx = Float(st.hasMotion(DirectMotionBit.tx) ? st.motionTx : st.tx)
      let ty = Float(st.hasMotion(DirectMotionBit.ty) ? st.motionTy : st.ty)
      let sx = Float(st.hasMotion(DirectMotionBit.sx) ? st.motionSx : st.sx)
      let sy = Float(st.hasMotion(DirectMotionBit.sy) ? st.motionSy : st.sy)
      SvelteDirectBridge.setAnimatedTransformForTag(tag, txPt: tx, tyPt: ty, scaleX: sx, scaleY: sy)
    }
    if touchedBox {
      DirectStyleApplier.applyBoxVisuals(to: view)
    }
  }

  private func restoreViewOverrides(tag: Int32) {
    SvelteDirectBridge.clearAnimatedTransform(forTag: tag)
    guard let view = lookupView(tag) else { return }
    let st = view.directState
    let hadLayout = (st.motionMask & DirectMotionBit.layoutMask) != 0
    let hadTextColor = st.hasMotion(DirectMotionBit.textColor)
    st.motionMask = 0
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if !st.swipeOverridesAlpha {
      view.alpha = CGFloat(max(0, min(1, st.opacity)))
    }
    view.layer.zPosition = st.zIndex
    if hadLayout {
      DirectStyleApplier.applyEffectiveLayout(to: view)
    }
    DirectStyleApplier.applyEffectiveTransform(to: view)
    DirectStyleApplier.applyBoxVisuals(to: view)
    if let tv = view as? DirectTextView {
      tv.setMotionFormattedText(nil)
      if hadTextColor { tv.setMotionTextColor(nil) }
    } else if hadTextColor, let iv = view as? DirectInputView {
      iv.setMotionTextColor(nil)
    }
    if let cv = view as? DirectCanvasView {
      cv.resetMotionOverrides()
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
      handleScrollChange(scrollTag: link.scrollTag, ox: sv.scrollOffset.x, oy: sv.scrollOffset.y)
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
    flushFinishes()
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
    let curTx = Float(st.hasMotion(DirectMotionBit.tx) ? st.motionTx : st.tx)
    let curTy = Float(st.hasMotion(DirectMotionBit.ty) ? st.motionTy : st.ty)
    let curSx = Float(st.hasMotion(DirectMotionBit.sx) ? st.motionSx : st.sx)
    let curSy = Float(st.hasMotion(DirectMotionBit.sy) ? st.motionSy : st.sy)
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
    var startWinPt: CGPoint
    var startTxVal: Float
    var startTyVal: Float
    var startDxPt: Float
    var startDyPt: Float
    var lastWinPt: CGPoint
    var lastTs: CFTimeInterval
    var velX: Float
    var velY: Float
    var began: Bool
    var active: Bool
    var failed: Bool
    var finalized: Bool
    var armed: Int32
  }

  private struct ActiveTap {
    let spec: SvelteGestureSpecSnapshot
    let downWinPt: CGPoint
    let downMs: Int64
    var began: Bool
    var failed: Bool
    var finalized: Bool
  }

  private struct ActiveLongPress {
    let spec: SvelteGestureSpecSnapshot
    let downWinPt: CGPoint
    var lastWinPt: CGPoint
    var began: Bool
    var active: Bool
    var failed: Bool
    var finalized: Bool
  }

  private struct ActivePinch {
    let spec: SvelteGestureSpecSnapshot
    var hasInitial: Bool
    var initialSpanPt: CGFloat
    var began: Bool
    var beganSpanPt: CGFloat
    var startSpanPt: CGFloat
    var startScale: Float
    var lastScale: Float
    var lastFocalWinPt: CGPoint
    var active: Bool
    var failed: Bool
    var finalized: Bool
  }

  private struct ActiveRotation {
    let spec: SvelteGestureSpecSnapshot
    var hasBaseline: Bool
    var prevAngleDeg: Float
    var accumDeg: Float
    var activeOffsetDeg: Float
    var startDeg: Float
    var lastDeg: Float
    var lastFocalWinPt: CGPoint
    var began: Bool
    var active: Bool
    var failed: Bool
    var finalized: Bool
  }

  private static let phaseBegin: Int32 = 5
  private static let flagSimultaneousWithNative: Int32 = 1 << 5
  private static let pinchTouchSlopPt: CGFloat = 8.0
  private static let rotationActivationDeg: Float = 5.0

  private var trackedTouches: [UITouch] = []
  private var activePans: [ActivePan] = []
  private var activeTaps: [ActiveTap] = []
  private var activeLongPresses: [ActiveLongPress] = []
  private var activePinches: [ActivePinch] = []
  private var activeRotations: [ActiveRotation] = []
  private var pendingLongPressWork: DispatchWorkItem?
  private var pendingLongPressGestureId: Int32 = 0
  private var lastTapUp: [Int32: (ms: Int64, pt: CGPoint)] = [:]
  private let longPressHaptic = UIImpactFeedbackGenerator(style: .medium)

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

  public func onViewDeleted(tag: Int32) {
    for tap in activeTaps where tap.spec.tag == tag {
      lastTapUp.removeValue(forKey: tap.spec.gestureId)
    }
    _ = arena.detachTag(tag)
    activePans.removeAll { $0.spec.tag == tag }
    activeTaps.removeAll { $0.spec.tag == tag }
    if activeLongPresses.contains(where: { $0.spec.tag == tag && $0.spec.gestureId == pendingLongPressGestureId }) {
      cancelPendingLongPress()
    }
    activeLongPresses.removeAll { $0.spec.tag == tag }
    activePinches.removeAll { $0.spec.tag == tag }
    activeRotations.removeAll { $0.spec.tag == tag }
    if lastTapUp.count > 64 {
      lastTapUp.removeAll(keepingCapacity: true)
    }
  }

  public var onGestureActivated: (() -> Void)?

  public var hasActivePan: Bool {
    activePans.contains { $0.active && !$0.failed && ($0.spec.flags & Self.flagSimultaneousWithNative) == 0 } ||
    activeLongPresses.contains { $0.active && !$0.failed } ||
    activePinches.contains { $0.active && !$0.failed } ||
    activeRotations.contains { $0.active && !$0.failed }
  }

  public func clear() {
    cancelPendingLongPress()
    arena.clear()
    trackedTouches.removeAll()
    activePans.removeAll()
    activeTaps.removeAll()
    activeLongPresses.removeAll()
    activePinches.removeAll()
    activeRotations.removeAll()
    lastTapUp.removeAll()
  }

  private func cancelPendingLongPress() {
    pendingLongPressWork?.cancel()
    pendingLongPressWork = nil
    pendingLongPressGestureId = 0
  }

  private func scheduleLongPressIfPresent() {
    cancelPendingLongPress()
    guard let first = activeLongPresses.first(where: { !$0.failed && !$0.active }) else { return }
    let gid = first.spec.gestureId
    let delaySec = Double(max(50, first.spec.durationMs)) / 1000.0
    pendingLongPressGestureId = gid
    let work = DispatchWorkItem { [weak self] in
      self?.fireLongPress(gestureId: gid)
    }
    pendingLongPressWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + delaySec, execute: work)
  }

  private func fireLongPress(gestureId: Int32) {
    guard pendingLongPressGestureId == gestureId else { return }
    pendingLongPressWork = nil
    pendingLongPressGestureId = 0
    guard !hasActivePan else { return }
    guard let idx = activeLongPresses.firstIndex(where: { $0.spec.gestureId == gestureId && !$0.failed && !$0.active }) else {
      return
    }
    activeLongPresses[idx].active = true
    let lp = activeLongPresses[idx]
    for i in activePans.indices where !activePans[i].finalized {
      activePans[i].failed = true
      activePans[i].finalized = true
      emitGesture(spec: activePans[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: lp.lastWinPt)
    }
    for i in activeTaps.indices where !activeTaps[i].finalized {
      activeTaps[i].failed = true
      activeTaps[i].finalized = true
      emitGesture(spec: activeTaps[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: lp.lastWinPt)
    }
    onGestureActivated?()
    longPressHaptic.impactOccurred()
    emitGesture(
      spec: lp.spec, phase: 1, stateFlags: 0,
      tx: 0, ty: 0, vx: 0, vy: 0, winPt: lp.lastWinPt)
  }

  public func handleTouchesBegan(_ touches: Set<UITouch>, in root: UIView) {
    let wasEmpty = trackedTouches.isEmpty
    for t in touches {
      if !trackedTouches.contains(where: { $0 === t }) {
        trackedTouches.append(t)
      }
    }
    guard let primary = trackedTouches.first else { return }

    if wasEmpty {
      cancelPendingLongPress()
      activePans.removeAll()
      activeTaps.removeAll()
      activeLongPresses.removeAll()
      activePinches.removeAll()
      activeRotations.removeAll()

      let winPt = primary.location(in: nil)
      let nowMs = Int64(CACurrentMediaTime() * 1000.0)
      var cur: UIView? = root.hitTest(primary.location(in: root), with: nil)
      var seenTags = Set<Int32>()

      while let view = cur {
        if let node = view as? DirectNodeView {
          let tag = node.directState.tag
          if seenTags.insert(tag).inserted {
            let localPt = primary.location(in: node)
            let scrollAtTop = (node as? DirectScrollView).map { $0.scrollOffset.y <= 0.5 } ?? true
            arena.forEachSpec(forTag: tag) { [weak self] spec in
              guard let self else { return }
              let isEnabled = (spec.flags & (1 << 0)) != 0
              guard isEnabled else { return }
              if spec.type == 1 { // Pan
                if self.arena.canBeginPan(
                  forGestureId: spec.gestureId,
                  pointerCount: Int32(self.trackedTouches.count),
                  localXPt: Float(localPt.x),
                  viewWidthPt: Float(node.bounds.width),
                  scrollAtTop: scrollAtTop
                ) {
                  self.activePans.append(ActivePan(
                    spec: spec,
                    startWinPt: winPt,
                    startTxVal: spec.driveTxId > 0 ? self.motion.value(forNodeId: spec.driveTxId) : 0,
                    startTyVal: spec.driveTyId > 0 ? self.motion.value(forNodeId: spec.driveTyId) : 0,
                    startDxPt: 0,
                    startDyPt: 0,
                    lastWinPt: winPt,
                    lastTs: primary.timestamp,
                    velX: 0,
                    velY: 0,
                    began: true,
                    active: false,
                    failed: false,
                    finalized: false,
                    armed: 0
                  ))
                  self.emitGesture(spec: spec, phase: Self.phaseBegin, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
                }
              } else if spec.type == 2 { // Tap
                self.activeTaps.append(ActiveTap(spec: spec, downWinPt: winPt, downMs: nowMs, began: true, failed: false, finalized: false))
                self.emitGesture(spec: spec, phase: Self.phaseBegin, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
              } else if spec.type == 3 { // LongPress
                self.activeLongPresses.append(ActiveLongPress(
                  spec: spec, downWinPt: winPt, lastWinPt: winPt, began: true, active: false, failed: false, finalized: false))
                self.emitGesture(spec: spec, phase: Self.phaseBegin, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
              } else if spec.type == 4 { // Pinch
                self.activePinches.append(ActivePinch(
                  spec: spec, hasInitial: false, initialSpanPt: 0, began: false, beganSpanPt: 0,
                  startSpanPt: 0, startScale: 1, lastScale: 1, lastFocalWinPt: winPt,
                  active: false, failed: false, finalized: false))
              } else if spec.type == 5 { // Rotation
                self.activeRotations.append(ActiveRotation(
                  spec: spec, hasBaseline: false, prevAngleDeg: 0, accumDeg: 0, activeOffsetDeg: 0,
                  startDeg: 0, lastDeg: 0, lastFocalWinPt: winPt,
                  began: false, active: false, failed: false, finalized: false))
              }
            }
          }
        }
        cur = view.superview
      }
      if trackedTouches.count == 1 {
        scheduleLongPressIfPresent()
      }
    }

    // Two-finger Pinch & Rotation setup (2-step slop for Pinch, 1st-MOVE baseline for Rotation)
    if trackedTouches.count >= 2 {
      cancelPendingLongPress()
      let p0 = trackedTouches[0].location(in: nil)
      let p1 = trackedTouches[1].location(in: nil)
      let span = hypot(p0.x - p1.x, p0.y - p1.y)
      let focalWin = CGPoint(x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5)
      for i in activeLongPresses.indices where !activeLongPresses[i].active && !activeLongPresses[i].finalized {
        activeLongPresses[i].failed = true
        activeLongPresses[i].finalized = true
        emitGesture(spec: activeLongPresses[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: focalWin)
      }
      for i in activePinches.indices where !activePinches[i].failed && !activePinches[i].hasInitial && span > 1.0 {
        activePinches[i].hasInitial = true
        activePinches[i].initialSpanPt = span
        activePinches[i].lastFocalWinPt = focalWin
      }
      // Fail single-pointer waiting pans when a 2nd finger lands.
      for i in activePans.indices where !activePans[i].active && !activePans[i].finalized && (activePans[i].spec.maxPointers == 1 || !activePinches.isEmpty || !activeRotations.isEmpty) {
        activePans[i].failed = true
        activePans[i].finalized = true
        emitGesture(spec: activePans[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: focalWin)
      }
    }
  }

  public func handleTouchesMoved(_ touches: Set<UITouch>, in root: UIView) {
    // Two-finger Pinch + Rotation run simultaneously on the same touch stream.
    if trackedTouches.count >= 2 && (!activePinches.isEmpty || !activeRotations.isEmpty) {
      let p0 = trackedTouches[0].location(in: nil)
      let p1 = trackedTouches[1].location(in: nil)
      let span = hypot(p0.x - p1.x, p0.y - p1.y)
      let angleDeg = Float(atan2(p1.y - p0.y, p1.x - p0.x) * (180.0 / .pi))
      let focalWin = CGPoint(x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5)

      for pIdx in activePinches.indices where !activePinches[pIdx].failed {
        let spec = activePinches[pIdx].spec
        activePinches[pIdx].lastFocalWinPt = focalWin
        if !activePinches[pIdx].hasInitial && span > 1.0 {
          activePinches[pIdx].hasInitial = true
          activePinches[pIdx].initialSpanPt = span
          continue
        }
        guard activePinches[pIdx].hasInitial, span > 1.0 else { continue }
        if !activePinches[pIdx].began {
          if abs(span - activePinches[pIdx].initialSpanPt) > 2.0 * Self.pinchTouchSlopPt {
            activePinches[pIdx].began = true
            activePinches[pIdx].beganSpanPt = span
            let scRaw = spec.pinchScaleId > 0 ? motion.value(forNodeId: spec.pinchScaleId) : 1.0
            let sc0: Float = scRaw > 0.01 ? scRaw : 1.0
            emitGesture(spec: spec, phase: Self.phaseBegin, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: focalWin, scale: sc0)
          }
          continue
        }
        if !activePinches[pIdx].active {
          if abs(span - activePinches[pIdx].beganSpanPt) >= Self.pinchTouchSlopPt {
            let scRaw = spec.pinchScaleId > 0 ? motion.value(forNodeId: spec.pinchScaleId) : 1.0
            let startScale: Float = scRaw > 0.01 ? scRaw : 1.0
            activePinches[pIdx].active = true
            activePinches[pIdx].startSpanPt = max(1.0, span)
            activePinches[pIdx].startScale = startScale
            activePinches[pIdx].lastScale = startScale
            emitGesture(spec: spec, phase: 1, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: focalWin, scale: startScale)
          }
          continue
        }
        let nextScale = SvelteGestureArenaBridge.clampPinchStartScale(
          activePinches[pIdx].startScale,
          spanRatio: Float(span / max(1.0, activePinches[pIdx].startSpanPt)),
          minScale: spec.pinchMinScale,
          maxScale: spec.pinchMaxScale
        )
        activePinches[pIdx].lastScale = nextScale
        var localFocal = focalWin
        if let view = lookupView(spec.tag) {
          localFocal = view.convert(focalWin, from: nil)
        }
        if spec.pinchScaleId > 0 { _ = motion.setValue(nextScale, forNodeId: spec.pinchScaleId) }
        if spec.pinchFocalXId > 0 { _ = motion.setValue(Float(localFocal.x), forNodeId: spec.pinchFocalXId) }
        if spec.pinchFocalYId > 0 { _ = motion.setValue(Float(localFocal.y), forNodeId: spec.pinchFocalYId) }
        if (spec.flags & (1 << 2)) != 0 {
          emitGesture(spec: spec, phase: 2, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: focalWin, scale: nextScale)
        }
      }

      for rIdx in activeRotations.indices where !activeRotations[rIdx].failed {
        let spec = activeRotations[rIdx].spec
        activeRotations[rIdx].lastFocalWinPt = focalWin
        if !activeRotations[rIdx].hasBaseline {
          activeRotations[rIdx].hasBaseline = true
          activeRotations[rIdx].began = true
          activeRotations[rIdx].prevAngleDeg = angleDeg
          activeRotations[rIdx].accumDeg = 0
          let startDeg = spec.rotationValueId > 0 ? motion.value(forNodeId: spec.rotationValueId) : 0
          activeRotations[rIdx].startDeg = startDeg
          activeRotations[rIdx].lastDeg = startDeg
          emitGesture(spec: spec, phase: Self.phaseBegin, stateFlags: 0, tx: startDeg, ty: 0, vx: 0, vy: 0, winPt: focalWin)
          continue
        }
        activeRotations[rIdx].accumDeg += SvelteGestureArenaBridge.wrapAngleDeltaDeg(angleDeg - activeRotations[rIdx].prevAngleDeg)
        activeRotations[rIdx].prevAngleDeg = angleDeg
        if !activeRotations[rIdx].active {
          if abs(activeRotations[rIdx].accumDeg) >= Self.rotationActivationDeg {
            activeRotations[rIdx].active = true
            activeRotations[rIdx].activeOffsetDeg = activeRotations[rIdx].accumDeg
            activeRotations[rIdx].lastDeg = activeRotations[rIdx].startDeg
            emitGesture(spec: spec, phase: 1, stateFlags: 0, tx: activeRotations[rIdx].startDeg, ty: 0, vx: 0, vy: 0, winPt: focalWin)
          }
          continue
        }
        let deltaDeg = activeRotations[rIdx].accumDeg - activeRotations[rIdx].activeOffsetDeg
        let nextDeg = activeRotations[rIdx].startDeg + deltaDeg
        activeRotations[rIdx].lastDeg = nextDeg
        var localFocal = focalWin
        if let view = lookupView(spec.tag) {
          localFocal = view.convert(focalWin, from: nil)
        }
        if spec.rotationValueId > 0 { _ = motion.setValue(nextDeg, forNodeId: spec.rotationValueId) }
        if spec.pinchFocalXId > 0 { _ = motion.setValue(Float(localFocal.x), forNodeId: spec.pinchFocalXId) }
        if spec.pinchFocalYId > 0 { _ = motion.setValue(Float(localFocal.y), forNodeId: spec.pinchFocalYId) }
        if (spec.flags & (1 << 2)) != 0 {
          emitGesture(spec: spec, phase: 2, stateFlags: 0, tx: nextDeg, ty: deltaDeg, vx: 0, vy: 0, winPt: focalWin)
        }
      }
      if activePinches.contains(where: { $0.active && !$0.failed }) || activeRotations.contains(where: { $0.active && !$0.failed }) {
        return
      }
    }

    guard let touch = trackedTouches.first ?? touches.first else { return }
    let winPt = touch.location(in: nil)
    let ts = touch.timestamp

    // Update or fail pending/active LongPress and drifted Taps.
    for i in activeLongPresses.indices {
      if activeLongPresses[i].failed { continue }
      activeLongPresses[i].lastWinPt = winPt
      let dx = Float(winPt.x - activeLongPresses[i].downWinPt.x)
      let dy = Float(winPt.y - activeLongPresses[i].downWinPt.y)
      if activeLongPresses[i].active {
        let spec = activeLongPresses[i].spec
        if (spec.flags & (1 << 2)) != 0 {
          emitGesture(spec: spec, phase: 2, stateFlags: 0, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
        }
        return
      } else if hypot(dx, dy) > activeLongPresses[i].spec.maxDistDp {
        activeLongPresses[i].failed = true
        if !activeLongPresses[i].finalized {
          activeLongPresses[i].finalized = true
          emitGesture(spec: activeLongPresses[i].spec, phase: 4, stateFlags: 0, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
        }
        if pendingLongPressGestureId == activeLongPresses[i].spec.gestureId {
          cancelPendingLongPress()
        }
      }
    }
    for i in activeTaps.indices where !activeTaps[i].failed && !activeTaps[i].finalized {
      let dx = Float(winPt.x - activeTaps[i].downWinPt.x)
      let dy = Float(winPt.y - activeTaps[i].downWinPt.y)
      if hypot(dx, dy) > activeTaps[i].spec.maxDistDp {
        activeTaps[i].failed = true
        activeTaps[i].finalized = true
        emitGesture(spec: activeTaps[i].spec, phase: 4, stateFlags: 0, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
      }
    }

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
          if !activePans[i].finalized {
            activePans[i].finalized = true
            emitGesture(spec: spec, phase: 4, stateFlags: 0, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
          }
          continue
        }
        if decision == 1 {
          cancelPendingLongPress()
          for li in activeLongPresses.indices where !activeLongPresses[li].finalized {
            activeLongPresses[li].failed = true
            activeLongPresses[li].finalized = true
            emitGesture(spec: activeLongPresses[li].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
          }
          for ti in activeTaps.indices where !activeTaps[ti].finalized {
            activeTaps[ti].failed = true
            activeTaps[ti].finalized = true
            emitGesture(spec: activeTaps[ti].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
          }
          activePans[i].active = true
          activePans[i].startDxPt = dx
          activePans[i].startDyPt = dy
          activePans[i].startTxVal = catchValue(spec.driveTxId)
          activePans[i].startTyVal = catchValue(spec.driveTyId)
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
    let refTouch = trackedTouches.first ?? touches.first
    for t in touches {
      trackedTouches.removeAll { $0 === t }
    }
    if !cancelled, let next = trackedTouches.first, next !== refTouch {
      carryPans(to: next.location(in: nil))
    }

    // End active Pinch & Rotation as soon as fewer than 2 fingers remain (or on cancel).
    if cancelled || trackedTouches.count < 2 {
      var endedTwoFinger = false
      for pIdx in activePinches.indices where !activePinches[pIdx].finalized {
        let pinch = activePinches[pIdx]
        if pinch.active && !pinch.failed {
          emitGesture(
            spec: pinch.spec, phase: cancelled ? 4 : 3, stateFlags: 0,
            tx: 0, ty: 0, vx: 0, vy: 0, winPt: pinch.lastFocalWinPt, scale: pinch.lastScale)
          activePinches[pIdx].active = false
          activePinches[pIdx].failed = true
          activePinches[pIdx].finalized = true
          endedTwoFinger = true
        } else if pinch.began {
          emitGesture(
            spec: pinch.spec, phase: 4, stateFlags: 0,
            tx: 0, ty: 0, vx: 0, vy: 0, winPt: pinch.lastFocalWinPt, scale: pinch.lastScale)
          activePinches[pIdx].failed = true
          activePinches[pIdx].finalized = true
        }
      }
      for rIdx in activeRotations.indices where !activeRotations[rIdx].finalized {
        let rot = activeRotations[rIdx]
        if rot.active && !rot.failed {
          emitGesture(
            spec: rot.spec, phase: cancelled ? 4 : 3, stateFlags: 0,
            tx: rot.lastDeg, ty: rot.accumDeg - rot.activeOffsetDeg, vx: 0, vy: 0, winPt: rot.lastFocalWinPt)
          activeRotations[rIdx].active = false
          activeRotations[rIdx].failed = true
          activeRotations[rIdx].finalized = true
          endedTwoFinger = true
        } else if rot.began {
          emitGesture(
            spec: rot.spec, phase: 4, stateFlags: 0,
            tx: rot.lastDeg, ty: 0, vx: 0, vy: 0, winPt: rot.lastFocalWinPt)
          activeRotations[rIdx].failed = true
          activeRotations[rIdx].finalized = true
        }
      }
      if endedTwoFinger && !cancelled && !trackedTouches.isEmpty {
        return
      }
    }

    if !cancelled && !trackedTouches.isEmpty {
      return
    }

    cancelPendingLongPress()
    guard let touch = refTouch else {
      activePans.removeAll()
      activeTaps.removeAll()
      activeLongPresses.removeAll()
      activePinches.removeAll()
      activeRotations.removeAll()
      trackedTouches.removeAll()
      return
    }
    let winPt = touch.location(in: nil)
    let nowMs = Int64(CACurrentMediaTime() * 1000.0)

    var hadActiveContinuous = false
    for i in activeLongPresses.indices where activeLongPresses[i].active && !activeLongPresses[i].failed && !activeLongPresses[i].finalized {
      hadActiveContinuous = true
      let lp = activeLongPresses[i]
      let dx = Float(winPt.x - lp.downWinPt.x)
      let dy = Float(winPt.y - lp.downWinPt.y)
      activeLongPresses[i].finalized = true
      emitGesture(
        spec: lp.spec, phase: cancelled ? 4 : 3, stateFlags: 0,
        tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
    }

    for i in activePans.indices where activePans[i].active && !activePans[i].failed && !activePans[i].finalized {
      hadActiveContinuous = true
      let dx = Float(winPt.x - activePans[i].startWinPt.x)
      let dy = Float(winPt.y - activePans[i].startWinPt.y)
      // The lift can be past the last move, and JavaScript computes the driven value from the end's translation.
      if winPt != activePans[i].lastWinPt { drivePanMotion(pan: &activePans[i], dx: dx, dy: dy) }
      activePans[i].finalized = true
      let pan = activePans[i]
      emitGesture(
        spec: pan.spec, phase: cancelled ? 4 : 3, stateFlags: pan.armed,
        tx: dx, ty: dy, vx: pan.velX, vy: pan.velY, winPt: winPt)
    }

    if !cancelled && !hadActiveContinuous {
      for i in activeTaps.indices where !activeTaps[i].failed && !activeTaps[i].finalized && (activeTaps[i].spec.flags & (1 << 0)) != 0 {
        let tap = activeTaps[i]
        let dx = Float(winPt.x - tap.downWinPt.x)
        let dy = Float(winPt.y - tap.downWinPt.y)
        let elapsed = nowMs - tap.downMs
        if SvelteGestureArenaBridge.isValidTapDx(
          dx, dy: dy, elapsedMs: elapsed, maxDistPt: tap.spec.maxDistDp, maxDurationMs: tap.spec.durationMs
        ) {
          if tap.spec.numberOfTaps <= 1 {
            activeTaps[i].finalized = true
            emitGesture(spec: tap.spec, phase: 3, stateFlags: 1, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
            break
          } else if let prev = lastTapUp[tap.spec.gestureId],
                    SvelteGestureArenaBridge.isValidDoubleTapFirstUpMs(
                      prev.ms, secondDownMs: tap.downMs,
                      dxPt: Float(tap.downWinPt.x - prev.pt.x), dyPt: Float(tap.downWinPt.y - prev.pt.y)
                    ) {
            lastTapUp.removeValue(forKey: tap.spec.gestureId)
            activeTaps[i].finalized = true
            emitGesture(spec: tap.spec, phase: 3, stateFlags: 2, tx: dx, ty: dy, vx: 0, vy: 0, winPt: winPt)
            break
          } else {
            lastTapUp[tap.spec.gestureId] = (ms: nowMs, pt: winPt)
            activeTaps[i].finalized = true
          }
        }
      }
    }

    // Cancel any began gestures that never activated (e.g. quick lift on LongPress or drifted/failed Tap/Pan).
    for i in activeLongPresses.indices where activeLongPresses[i].began && !activeLongPresses[i].finalized {
      activeLongPresses[i].finalized = true
      emitGesture(spec: activeLongPresses[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
    }
    for i in activePans.indices where activePans[i].began && !activePans[i].finalized {
      activePans[i].finalized = true
      emitGesture(spec: activePans[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
    }
    for i in activeTaps.indices where activeTaps[i].began && !activeTaps[i].finalized {
      activeTaps[i].finalized = true
      emitGesture(spec: activeTaps[i].spec, phase: 4, stateFlags: 0, tx: 0, ty: 0, vx: 0, vy: 0, winPt: winPt)
    }

    activePans.removeAll()
    activeTaps.removeAll()
    activeLongPresses.removeAll()
    activePinches.removeAll()
    activeRotations.removeAll()
    trackedTouches.removeAll()
  }

  /// The finger that moves the drags has lifted and another is still down: they go on with that one, from where they are.
  private func carryPans(to winPt: CGPoint) {
    for i in activePans.indices {
      activePans[i].startWinPt.x += winPt.x - activePans[i].lastWinPt.x
      activePans[i].startWinPt.y += winPt.y - activePans[i].lastWinPt.y
      activePans[i].lastWinPt = winPt
    }
  }

  /// The value a drag takes over. What animates it stops here, so its finish reaches JavaScript before ACTIVE does.
  private func catchValue(_ id: Int32) -> Float {
    guard id > 0 else { return 0 }
    let value = motion.value(forNodeId: id)
    _ = motion.setValue(value, forNodeId: id)
    return value
  }

  private func drivePanMotion(pan: inout ActivePan, dx: Float, dy: Float) {
    let spec = pan.spec
    var driveMetric: Float = 0
    if spec.driveTxId > 0 {
      let effDx = spec.driveTxMode == 1 ? (dx - pan.startDxPt) : dx
      let mapped = SvelteGestureArenaBridge.mapPanDriveStart(
        pan.startTxVal, deltaPt: effDx, mode: spec.driveTxMode,
        scale: spec.txScale, minVal: spec.txMin, maxVal: spec.txMax,
        rubberLinearEnd: spec.rubberLinearEndDp, rubberFactor: spec.rubberFactor)
      _ = motion.setValue(mapped, forNodeId: spec.driveTxId)
      driveMetric = abs(mapped)
    }
    if spec.driveTyId > 0 {
      let effDy = spec.driveTyMode == 1 ? (dy - pan.startDyPt) : dy
      let mapped = SvelteGestureArenaBridge.mapPanDriveStart(
        pan.startTyVal, deltaPt: effDy, mode: spec.driveTyMode,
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
    winPt: CGPoint,
    scale: Float = 1.0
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
      scale: scale,
      absY: Float(winPt.y)
    )
  }
}

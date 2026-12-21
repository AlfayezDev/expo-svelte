import Foundation

/// Pure-Swift motion graph core for `SvelteMotionModule` (no UIKit/Expo imports).
/// Mirrors Android `MotionGraphRules.kt` wire opcodes, fixed capacities, and zero-allocation tick math.
public enum SvelteMotionRules {
  public static let maxNodes = 512
  public static let maxBindings = 1024
  public static let maxStops = 8
  public static let maxSeqSteps = 4
  public static let maxEvalPasses = 8

  public static let kindFree: Int32 = 0
  public static let kindValue: Int32 = 1
  public static let kindDerived: Int32 = 2

  public static let animNone: Int32 = 0
  public static let animTiming: Int32 = 1
  public static let animSpring: Int32 = 2
  public static let animDecay: Int32 = 3

  public static let easeLinear: Int32 = 0
  public static let easeCubicOut: Int32 = 1
  public static let easeCubicInOut: Int32 = 2
  public static let easeQuadOut: Int32 = 3
  public static let easeBezier: Int32 = 4

  public static let extrapClamp: Int32 = 0
  public static let extrapExtend: Int32 = 1

  public static let opInterp: Int32 = 1
  public static let opAdd: Int32 = 2
  public static let opSub: Int32 = 3
  public static let opMul: Int32 = 4
  public static let opDiv: Int32 = 5
  public static let opMin: Int32 = 6
  public static let opMax: Int32 = 7
  public static let opClamp: Int32 = 8
  public static let opAffine: Int32 = 9
  public static let opStep: Int32 = 10
  public static let opAbs: Int32 = 11

  public static let propOpacity: Int32 = 1
  public static let propTx: Int32 = 2
  public static let propTy: Int32 = 3
  public static let propSx: Int32 = 4
  public static let propSy: Int32 = 5
  public static let propScale: Int32 = 6
  public static let propRot: Int32 = 7
  public static let propBgColor: Int32 = 8
  public static let propBorderColor: Int32 = 9
  public static let propBorderRadius: Int32 = 10
  public static let propZIndex: Int32 = 11
  public static let propWidth: Int32 = 12
  public static let propHeight: Int32 = 13
  public static let propTop: Int32 = 14
  public static let propOriginX: Int32 = 15
  public static let propOriginY: Int32 = 16
  public static let propLeft: Int32 = 17
  public static let propPointerEvents: Int32 = 18
  public static let propTextColor: Int32 = 19

  public static let cmdCreateValue: Int32 = 1
  public static let cmdSetValue: Int32 = 2
  public static let cmdTiming: Int32 = 3
  public static let cmdSpring: Int32 = 4
  public static let cmdCancel: Int32 = 5
  public static let cmdReleaseNode: Int32 = 6
  public static let cmdDerive: Int32 = 7
  public static let cmdBindProp: Int32 = 8
  public static let cmdUnbindProp: Int32 = 9
  public static let cmdUnbindTag: Int32 = 10
  public static let cmdBindScroll: Int32 = 11
  public static let cmdBindKeyboard: Int32 = 12
  public static let cmdSequenceStep: Int32 = 13
  public static let cmdDecay: Int32 = 14

  @inline(__always)
  private static func clampF(_ v: Float, _ lo: Float, _ hi: Float) -> Float {
    return v < lo ? lo : (v > hi ? hi : v)
  }

  public static func cubicBezier(_ xRaw: Float, _ x1: Float, _ y1: Float, _ x2: Float, _ y2: Float) -> Float {
    let x = clampF(xRaw, 0, 1)
    if x <= 0 { return 0 }
    if x >= 1 { return 1 }
    let cx = 3 * x1
    let bx = 3 * (x2 - x1) - cx
    let ax = 1 - cx - bx
    let cy = 3 * y1
    let by = 3 * (y2 - y1) - cy
    let ay = 1 - cy - by
    var t = x
    for _ in 0..<5 {
      let curX = ((ax * t + bx) * t + cx) * t - x
      if abs(curX) < 1e-5 { break }
      let dx = (3 * ax * t + 2 * bx) * t + cx
      if abs(dx) < 1e-5 { break }
      t = clampF(t - curX / dx, 0, 1)
    }
    return ((ay * t + by) * t + cy) * t
  }

  public static func ease(_ tRaw: Float, _ easing: Int32, _ x1: Float, _ y1: Float, _ x2: Float, _ y2: Float) -> Float {
    let t = clampF(tRaw, 0, 1)
    switch easing {
    case easeCubicOut:
      let u = 1 - t
      return 1 - u * u * u
    case easeCubicInOut:
      if t < 0.5 {
        return 4 * t * t * t
      } else {
        let u = -2 * t + 2
        return 1 - (u * u * u) * 0.5
      }
    case easeQuadOut:
      let u = 1 - t
      return 1 - u * u
    case easeBezier:
      return cubicBezier(t, x1, y1, x2, y2)
    default:
      return t
    }
  }

  public static func interpolateFloat(
    _ x: Float,
    inputs: [Float],
    outputs: [Float],
    count: Int,
    extrap: Int32
  ) -> Float {
    if count <= 0 { return x }
    if count == 1 { return outputs[0] }
    if x <= inputs[0] {
      if extrap == extrapClamp { return outputs[0] }
      let span = inputs[1] - inputs[0]
      if abs(span) < 1e-6 { return outputs[0] }
      return outputs[0] + ((x - inputs[0]) / span) * (outputs[1] - outputs[0])
    }
    let last = count - 1
    if x >= inputs[last] {
      if extrap == extrapClamp { return outputs[last] }
      let span = inputs[last] - inputs[last - 1]
      if abs(span) < 1e-6 { return outputs[last] }
      return outputs[last - 1] + ((x - inputs[last - 1]) / span) * (outputs[last] - outputs[last - 1])
    }
    for i in 0..<last {
      let lo = inputs[i]
      let hi = inputs[i + 1]
      if x <= hi {
        let span = hi - lo
        let frac: Float = abs(span) < 1e-6 ? 0 : (x - lo) / span
        return outputs[i] + (outputs[i + 1] - outputs[i]) * frac
      }
    }
    return outputs[last]
  }

  public static func interpolateColor(
    _ x: Float,
    inputs: [Float],
    colors: [Int32],
    count: Int
  ) -> Int32 {
    if count <= 0 { return 0 }
    if count == 1 || x <= inputs[0] { return colors[0] }
    let last = count - 1
    if x >= inputs[last] { return colors[last] }
    for i in 0..<last {
      let lo = inputs[i]
      let hi = inputs[i + 1]
      if x <= hi {
        let span = hi - lo
        let frac: Float = abs(span) < 1e-6 ? 0 : clampF((x - lo) / span, 0, 1)
        return blendArgb(colors[i], colors[i + 1], frac)
      }
    }
    return colors[last]
  }

  public static func blendArgb(_ c0: Int32, _ c1: Int32, _ tRaw: Float) -> Int32 {
    let t = clampF(tRaw, 0, 1)
    let u0 = UInt32(bitPattern: c0)
    let u1 = UInt32(bitPattern: c1)
    let a0 = Float((u0 >> 24) & 0xFF)
    let r0 = Float((u0 >> 16) & 0xFF)
    let g0 = Float((u0 >> 8) & 0xFF)
    let b0 = Float(u0 & 0xFF)
    let a1 = Float((u1 >> 24) & 0xFF)
    let r1 = Float((u1 >> 16) & 0xFF)
    let g1 = Float((u1 >> 8) & 0xFF)
    let b1 = Float(u1 & 0xFF)
    let a = UInt32(max(0, min(255, Int(a0 + (a1 - a0) * t + 0.5))))
    let r = UInt32(max(0, min(255, Int(r0 + (r1 - r0) * t + 0.5))))
    let g = UInt32(max(0, min(255, Int(g0 + (g1 - g0) * t + 0.5))))
    let b = UInt32(max(0, min(255, Int(b0 + (b1 - b0) * t + 0.5))))
    return Int32(bitPattern: (a << 24) | (r << 16) | (g << 8) | b)
  }

  public struct SeqStep {
    public var animKind: Int32 = SvelteMotionRules.animNone
    public var seq: Int32 = 0
    public var toValue: Float = 0
    public var durationMs: Float = 0
    public var delayMs: Float = 0
    public var easing: Int32 = SvelteMotionRules.easeLinear
    public var bx1: Float = 0
    public var by1: Float = 0
    public var bx2: Float = 1
    public var by2: Float = 1
    public var stiffness: Float = 380
    public var damping: Float = 36
    public var mass: Float = 1
    public var overshootClamping = false
    public var restDisp: Float = 0.005
    public var restSpeed: Float = 0.005
    public init() {}
  }

  public final class Node {
    public var kind: Int32 = SvelteMotionRules.kindFree
    public var value: Float = 0
    public var dirty = false

    // Active animation state (kindValue)
    public var animKind: Int32 = SvelteMotionRules.animNone
    public var animSeq: Int32 = 0
    public var fromValue: Float = 0
    public var toValue: Float = 0
    public var velocity: Float = 0
    public var elapsedMs: Float = 0
    public var delayMs: Float = 0
    public var durationMs: Float = 0
    public var easing: Int32 = SvelteMotionRules.easeLinear
    public var bx1: Float = 0
    public var by1: Float = 0
    public var bx2: Float = 1
    public var by2: Float = 1
    public var stiffness: Float = 380
    public var damping: Float = 36
    public var mass: Float = 1
    public var overshootClamping = false
    public var restDisp: Float = 0.005
    public var restSpeed: Float = 0.005
    public var decayDecel: Float = 0.998
    public var clampMin: Float = -.infinity
    public var clampMax: Float = .infinity

    // Queued sequence steps
    public var seqQueue: [SeqStep] = Array(repeating: SeqStep(), count: SvelteMotionRules.maxSeqSteps)
    public var seqCount: Int = 0

    // Derived expression state (kindDerived)
    public var op: Int32 = 0
    public var parentA: Int = 0
    public var parentB: Int = 0
    public var p0: Float = 0
    public var p1: Float = 0
    public var stopCount: Int = 0
    public var extrap: Int32 = SvelteMotionRules.extrapClamp
    public var inputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    public var outputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)

    public init() {}

    public func reset() {
      kind = SvelteMotionRules.kindFree
      value = 0
      dirty = false
      animKind = SvelteMotionRules.animNone
      animSeq = 0
      velocity = 0
      elapsedMs = 0
      seqCount = 0
      op = 0
      parentA = 0
      parentB = 0
      p0 = 0
      p1 = 0
      stopCount = 0
      extrap = SvelteMotionRules.extrapClamp
    }
  }

  public final class PropBinding {
    public var active = false
    public var bindingId: Int32 = 0
    public var targetTag: Int = 0
    public var propCode: Int32 = 0
    public var valueId: Int = 0
    public var stopCount: Int = 0
    public var extrap: Int32 = SvelteMotionRules.extrapClamp
    public var inputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    public var outputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    public var colors: [Int32] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    public init() {}
  }

  public struct FinishEvent {
    public var id: Int = 0
    public var seq: Int32 = 0
    public var finished = false
    public var value: Float = 0
    public init() {}
  }

  public struct BatchHooks {
    public var onReleaseNode: ((Int) -> Void)?
    public var onUnbindTag: ((Int) -> Void)?
    public var onBindScroll: ((_ scrollTag: Int, _ valueId: Int, _ axis: Int32, _ clampMax: Bool, _ maxDp: Float) -> Void)?
    public var onBindKeyboard: ((_ heightId: Int, _ progressId: Int) -> Void)?

    public init(
      onReleaseNode: ((Int) -> Void)? = nil,
      onUnbindTag: ((Int) -> Void)? = nil,
      onBindScroll: ((Int, Int, Int32, Bool, Float) -> Void)? = nil,
      onBindKeyboard: ((Int, Int) -> Void)? = nil
    ) {
      self.onReleaseNode = onReleaseNode
      self.onUnbindTag = onUnbindTag
      self.onBindScroll = onBindScroll
      self.onBindKeyboard = onBindKeyboard
    }
  }

  public final class GraphState {
    public let nodes: [Node]
    public var bindings: [PropBinding]
    public private(set) var activeAnimCount: Int = 0
    public private(set) var bindingCount: Int = 0

    public var finishes: [FinishEvent]
    public private(set) var finishCount: Int = 0

    public var dirtyTags: [Int]
    public private(set) var dirtyTagCount: Int = 0

    private var dfsStack: [Int] = Array(repeating: 0, count: 32)
    private var scratchInputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    private var scratchOutputs: [Float] = Array(repeating: 0, count: SvelteMotionRules.maxStops)
    private var scratchColors: [Int32] = Array(repeating: 0, count: SvelteMotionRules.maxStops)

    public init() {
      self.nodes = (0..<SvelteMotionRules.maxNodes).map { _ in Node() }
      self.bindings = (0..<SvelteMotionRules.maxBindings).map { _ in PropBinding() }
      self.finishes = Array(repeating: FinishEvent(), count: SvelteMotionRules.maxNodes)
      self.dirtyTags = Array(repeating: 0, count: SvelteMotionRules.maxBindings)
    }

    public func clearFinishes() {
      finishCount = 0
    }

    private func pushFinish(id: Int, seq: Int32, finished: Bool, value: Float) {
      if seq <= 0 || finishCount >= finishes.count { return }
      finishes[finishCount].id = id
      finishes[finishCount].seq = seq
      finishes[finishCount].finished = finished
      finishes[finishCount].value = value
      finishCount += 1
    }

    @inline(__always)
    public func validId(_ id: Int) -> Bool {
      return id >= 1 && id < SvelteMotionRules.maxNodes
    }

    @discardableResult
    public func createValue(id: Int, initial: Float) -> Bool {
      if !validId(id) { return false }
      let n = nodes[id]
      if n.animKind != SvelteMotionRules.animNone {
        activeAnimCount = max(0, activeAnimCount - 1)
      }
      n.reset()
      n.kind = SvelteMotionRules.kindValue
      n.value = initial.isFinite ? initial : 0
      n.dirty = true
      return true
    }

    @discardableResult
    public func setValue(id: Int, value: Float) -> Bool {
      if !validId(id) { return false }
      let n = nodes[id]
      if n.kind == SvelteMotionRules.kindFree {
        n.kind = SvelteMotionRules.kindValue
      } else if n.kind != SvelteMotionRules.kindValue {
        return false
      }
      cancelInternal(id: id, n: n)
      n.value = value.isFinite ? value : 0
      n.dirty = true
      return true
    }

    @discardableResult
    public func startTiming(
      id: Int,
      seq: Int32,
      toValue: Float,
      durationMs: Float,
      easing: Int32,
      delayMs: Float = 0,
      bx1: Float = 0,
      by1: Float = 0,
      bx2: Float = 1,
      by2: Float = 1
    ) -> Bool {
      if !validId(id) || !toValue.isFinite { return false }
      let n = nodes[id]
      if n.kind == SvelteMotionRules.kindFree { n.kind = SvelteMotionRules.kindValue }
      if n.kind != SvelteMotionRules.kindValue { return false }
      cancelInternal(id: id, n: n)
      if durationMs <= 0 && delayMs <= 0 {
        n.value = toValue
        n.dirty = true
        pushFinish(id: id, seq: seq, finished: true, value: toValue)
        return true
      }
      n.animKind = SvelteMotionRules.animTiming
      n.animSeq = seq
      n.fromValue = n.value
      n.toValue = toValue
      n.elapsedMs = 0
      n.delayMs = max(0, delayMs)
      n.durationMs = max(0, durationMs)
      n.easing = easing
      n.bx1 = bx1
      n.by1 = by1
      n.bx2 = bx2
      n.by2 = by2
      activeAnimCount += 1
      return true
    }

    @discardableResult
    public func startSpring(
      id: Int,
      seq: Int32,
      toValue: Float,
      stiffness: Float,
      damping: Float,
      mass: Float,
      initVelocity: Float = .nan,
      overshootClamping: Bool = false,
      restDisp: Float = 0.005,
      restSpeed: Float = 0.005
    ) -> Bool {
      if !validId(id) || !toValue.isFinite { return false }
      let n = nodes[id]
      if n.kind == SvelteMotionRules.kindFree { n.kind = SvelteMotionRules.kindValue }
      if n.kind != SvelteMotionRules.kindValue { return false }
      let inheritedVel: Float = initVelocity.isFinite ? initVelocity : (n.animKind == SvelteMotionRules.animSpring ? n.velocity : 0)
      cancelInternal(id: id, n: n)
      n.animKind = SvelteMotionRules.animSpring
      n.animSeq = seq
      n.fromValue = n.value
      n.toValue = toValue
      n.velocity = inheritedVel
      n.stiffness = max(1, stiffness)
      n.damping = max(0.1, damping)
      n.mass = max(0.05, mass)
      n.overshootClamping = overshootClamping
      n.restDisp = max(1e-4, restDisp)
      n.restSpeed = max(1e-4, restSpeed)
      activeAnimCount += 1
      return true
    }

    @discardableResult
    public func startDecay(
      id: Int,
      seq: Int32,
      velocity: Float,
      deceleration: Float = 0.998,
      clampMin: Float = -.infinity,
      clampMax: Float = .infinity
    ) -> Bool {
      if !validId(id) || !velocity.isFinite { return false }
      let n = nodes[id]
      if n.kind == SvelteMotionRules.kindFree { n.kind = SvelteMotionRules.kindValue }
      if n.kind != SvelteMotionRules.kindValue { return false }
      cancelInternal(id: id, n: n)
      n.animKind = SvelteMotionRules.animDecay
      n.animSeq = seq
      n.velocity = velocity
      n.decayDecel = SvelteMotionRules.clampF(deceleration, 0.8, 0.9999)
      n.clampMin = clampMin
      n.clampMax = clampMax
      activeAnimCount += 1
      return true
    }

    @discardableResult
    public func enqueueSequenceTiming(
      id: Int,
      seq: Int32,
      toValue: Float,
      durationMs: Float,
      easing: Int32,
      delayMs: Float = 0,
      bx1: Float = 0,
      by1: Float = 0,
      bx2: Float = 1,
      by2: Float = 1
    ) -> Bool {
      if !validId(id) { return false }
      let n = nodes[id]
      if n.kind != SvelteMotionRules.kindValue { return false }
      if n.animKind == SvelteMotionRules.animNone {
        return startTiming(id: id, seq: seq, toValue: toValue, durationMs: durationMs, easing: easing, delayMs: delayMs, bx1: bx1, by1: by1, bx2: bx2, by2: by2)
      }
      if n.seqCount >= SvelteMotionRules.maxSeqSteps { return false }
      var s = SeqStep()
      s.animKind = SvelteMotionRules.animTiming
      s.seq = seq
      s.toValue = toValue
      s.durationMs = max(0, durationMs)
      s.delayMs = max(0, delayMs)
      s.easing = easing
      s.bx1 = bx1
      s.by1 = by1
      s.bx2 = bx2
      s.by2 = by2
      n.seqQueue[n.seqCount] = s
      n.seqCount += 1
      return true
    }

    @discardableResult
    public func enqueueSequenceSpring(
      id: Int,
      seq: Int32,
      toValue: Float,
      stiffness: Float,
      damping: Float,
      mass: Float,
      overshootClamping: Bool = false,
      restDisp: Float = 0.005,
      restSpeed: Float = 0.005
    ) -> Bool {
      if !validId(id) { return false }
      let n = nodes[id]
      if n.kind != SvelteMotionRules.kindValue { return false }
      if n.animKind == SvelteMotionRules.animNone {
        return startSpring(id: id, seq: seq, toValue: toValue, stiffness: stiffness, damping: damping, mass: mass, initVelocity: .nan, overshootClamping: overshootClamping, restDisp: restDisp, restSpeed: restSpeed)
      }
      if n.seqCount >= SvelteMotionRules.maxSeqSteps { return false }
      var s = SeqStep()
      s.animKind = SvelteMotionRules.animSpring
      s.seq = seq
      s.toValue = toValue
      s.stiffness = max(1, stiffness)
      s.damping = max(0.1, damping)
      s.mass = max(0.05, mass)
      s.overshootClamping = overshootClamping
      s.restDisp = max(1e-4, restDisp)
      s.restSpeed = max(1e-4, restSpeed)
      n.seqQueue[n.seqCount] = s
      n.seqCount += 1
      return true
    }

    public func cancel(id: Int) {
      if !validId(id) { return }
      cancelInternal(id: id, n: nodes[id])
    }

    private func cancelInternal(id: Int, n: Node) {
      if n.animKind != SvelteMotionRules.animNone {
        let prevSeq = n.animSeq
        n.animKind = SvelteMotionRules.animNone
        n.animSeq = 0
        n.seqCount = 0
        activeAnimCount = max(0, activeAnimCount - 1)
        pushFinish(id: id, seq: prevSeq, finished: false, value: n.value)
      }
    }

    private func wouldCreateCycle(outId: Int, depId: Int) -> Bool {
      if depId == 0 { return false }
      if depId == outId { return true }
      var sp = 0
      dfsStack[sp] = depId
      sp += 1
      var steps = 0
      while sp > 0 && steps < 64 {
        steps += 1
        sp -= 1
        let cur = dfsStack[sp]
        if cur == outId { return true }
        if !validId(cur) { continue }
        let cn = nodes[cur]
        if cn.kind != SvelteMotionRules.kindDerived { continue }
        if cn.parentA != 0 && sp < dfsStack.count {
          dfsStack[sp] = cn.parentA
          sp += 1
        }
        if cn.parentB != 0 && sp < dfsStack.count {
          dfsStack[sp] = cn.parentB
          sp += 1
        }
      }
      return steps >= 64
    }

    @discardableResult
    public func defineDerived(
      outId: Int,
      op: Int32,
      aId: Int,
      bId: Int,
      p0: Float = 0,
      p1: Float = 0,
      stopCount: Int = 0,
      extrap: Int32 = SvelteMotionRules.extrapClamp,
      inputs: [Float]? = nil,
      outputs: [Float]? = nil
    ) -> Bool {
      if !validId(outId) { return false }
      if wouldCreateCycle(outId: outId, depId: aId) || wouldCreateCycle(outId: outId, depId: bId) {
        return false
      }
      let n = nodes[outId]
      if n.animKind != SvelteMotionRules.animNone {
        activeAnimCount = max(0, activeAnimCount - 1)
      }
      n.reset()
      n.kind = SvelteMotionRules.kindDerived
      n.op = op
      n.parentA = validId(aId) ? aId : 0
      n.parentB = validId(bId) ? bId : 0
      n.p0 = p0
      n.p1 = p1
      let sc = max(0, min(stopCount, SvelteMotionRules.maxStops))
      n.stopCount = sc
      n.extrap = extrap
      if sc > 0, let ins = inputs, let outs = outputs {
        for i in 0..<sc {
          n.inputs[i] = i < ins.count ? ins[i] : 0
          n.outputs[i] = i < outs.count ? outs[i] : 0
        }
      }
      n.dirty = true
      return true
    }

    public func releaseNode(id: Int) {
      if !validId(id) { return }
      let n = nodes[id]
      if n.animKind != SvelteMotionRules.animNone {
        activeAnimCount = max(0, activeAnimCount - 1)
      }
      n.reset()
      for i in 0..<bindingCount {
        let b = bindings[i]
        if b.active && b.valueId == id { b.active = false }
      }
      compactBindings()
    }

    @discardableResult
    public func bindProp(
      bindingId: Int32,
      targetTag: Int,
      propCode: Int32,
      valueId: Int,
      stopCount: Int,
      extrap: Int32,
      inputs: [Float]?,
      outputs: [Float]?,
      colors: [Int32]?
    ) -> Bool {
      if targetTag <= 0 || !validId(valueId) { return false }
      var slot = -1
      for i in 0..<bindingCount {
        if bindings[i].active && bindings[i].bindingId == bindingId {
          slot = i
          break
        }
      }
      if slot < 0 {
        if bindingCount >= SvelteMotionRules.maxBindings { return false }
        slot = bindingCount
        bindingCount += 1
      }
      let b = bindings[slot]
      b.active = true
      b.bindingId = bindingId
      b.targetTag = targetTag
      b.propCode = propCode
      b.valueId = valueId
      let sc = max(0, min(stopCount, SvelteMotionRules.maxStops))
      b.stopCount = sc
      b.extrap = extrap
      for i in 0..<sc {
        b.inputs[i] = 0
        b.outputs[i] = 0
        b.colors[i] = 0
      }
      if let inputs = inputs {
        for i in 0..<min(sc, inputs.count) { b.inputs[i] = inputs[i] }
      }
      if let outputs = outputs {
        for i in 0..<min(sc, outputs.count) { b.outputs[i] = outputs[i] }
      }
      if let colors = colors {
        for i in 0..<min(sc, colors.count) { b.colors[i] = colors[i] }
      }
      nodes[valueId].dirty = true
      return true
    }

    public func unbindProp(bindingId: Int32) {
      var changed = false
      for i in 0..<bindingCount {
        if bindings[i].active && bindings[i].bindingId == bindingId {
          bindings[i].active = false
          changed = true
        }
      }
      if changed { compactBindings() }
    }

    public func unbindTag(targetTag: Int) {
      var changed = false
      for i in 0..<bindingCount {
        if bindings[i].active && bindings[i].targetTag == targetTag {
          bindings[i].active = false
          changed = true
        }
      }
      if changed { compactBindings() }
    }

    private func compactBindings() {
      var write = 0
      for read in 0..<bindingCount {
        if bindings[read].active {
          if write != read {
            bindings.swapAt(write, read)
          }
          write += 1
        }
      }
      bindingCount = write
    }

    @discardableResult
    public func applyWireBatch(ints: [Int32], floats: [Float], hooks: BatchHooks = BatchHooks()) -> Bool {
      var ii = 0
      var fi = 0
      let iLen = ints.count
      let fLen = floats.count
      var needsEval = false

      loop: while ii < iLen {
        let cmd = ints[ii]
        ii += 1
        switch cmd {
        case SvelteMotionRules.cmdCreateValue:
          if ii + 1 > iLen || fi + 1 > fLen { break loop }
          let id = Int(ints[ii]); ii += 1
          let initVal = floats[fi]; fi += 1
          if createValue(id: id, initial: initVal) { needsEval = true }
        case SvelteMotionRules.cmdSetValue:
          if ii + 1 > iLen || fi + 1 > fLen { break loop }
          let id = Int(ints[ii]); ii += 1
          let v = floats[fi]; fi += 1
          if setValue(id: id, value: v) { needsEval = true }
        case SvelteMotionRules.cmdTiming:
          if ii + 4 > iLen || fi + 6 > fLen { break loop }
          let id = Int(ints[ii]); let seq = ints[ii + 1]; let easing = ints[ii + 2]; let delayMs = Float(ints[ii + 3])
          ii += 4
          let toVal = floats[fi]; let durMs = floats[fi + 1]
          let bx1 = floats[fi + 2]; let by1 = floats[fi + 3]; let bx2 = floats[fi + 4]; let by2 = floats[fi + 5]
          fi += 6
          if startTiming(id: id, seq: seq, toValue: toVal, durationMs: durMs, easing: easing, delayMs: delayMs, bx1: bx1, by1: by1, bx2: bx2, by2: by2) {
            needsEval = true
          }
        case SvelteMotionRules.cmdSpring:
          if ii + 3 > iLen || fi + 7 > fLen { break loop }
          let id = Int(ints[ii]); let seq = ints[ii + 1]; let clamp = ints[ii + 2] != 0
          ii += 3
          let toVal = floats[fi]; let stiff = floats[fi + 1]; let damp = floats[fi + 2]; let mass = floats[fi + 3]
          let vel = floats[fi + 4]; let rDisp = floats[fi + 5]; let rSpeed = floats[fi + 6]
          fi += 7
          if startSpring(id: id, seq: seq, toValue: toVal, stiffness: stiff, damping: damp, mass: mass, initVelocity: vel, overshootClamping: clamp, restDisp: rDisp, restSpeed: rSpeed) {
            needsEval = true
          }
        case SvelteMotionRules.cmdDecay:
          if ii + 2 > iLen || fi + 4 > fLen { break loop }
          let id = Int(ints[ii]); let seq = ints[ii + 1]
          ii += 2
          let vel = floats[fi]; let decel = floats[fi + 1]; let cMin = floats[fi + 2]; let cMax = floats[fi + 3]
          fi += 4
          if startDecay(id: id, seq: seq, velocity: vel, deceleration: decel, clampMin: cMin, clampMax: cMax) {
            needsEval = true
          }
        case SvelteMotionRules.cmdSequenceStep:
          if ii + 5 > iLen || fi + 7 > fLen { break loop }
          let id = Int(ints[ii]); let seq = ints[ii + 1]; let animKind = ints[ii + 2]
          let easingOrClamp = ints[ii + 3]; let delayMs = Float(ints[ii + 4])
          ii += 5
          let toVal = floats[fi]; let p0 = floats[fi + 1]; let p1 = floats[fi + 2]; let p2 = floats[fi + 3]
          let p3 = floats[fi + 4]; let p4 = floats[fi + 5]
          fi += 7
          if animKind == SvelteMotionRules.animTiming {
            _ = enqueueSequenceTiming(id: id, seq: seq, toValue: toVal, durationMs: p0, easing: easingOrClamp, delayMs: delayMs, bx1: p1, by1: p2, bx2: p3, by2: p4)
          } else if animKind == SvelteMotionRules.animSpring {
            _ = enqueueSequenceSpring(id: id, seq: seq, toValue: toVal, stiffness: p0, damping: p1, mass: p2, overshootClamping: easingOrClamp != 0, restDisp: p3, restSpeed: p4)
          }
          needsEval = true
        case SvelteMotionRules.cmdCancel:
          if ii + 1 > iLen { break loop }
          let id = Int(ints[ii]); ii += 1
          cancel(id: id)
        case SvelteMotionRules.cmdReleaseNode:
          if ii + 1 > iLen { break loop }
          let id = Int(ints[ii]); ii += 1
          releaseNode(id: id)
          hooks.onReleaseNode?(id)
        case SvelteMotionRules.cmdDerive:
          if ii + 6 > iLen || fi + 2 > fLen { break loop }
          let outId = Int(ints[ii]); let op = ints[ii + 1]; let aId = Int(ints[ii + 2]); let bId = Int(ints[ii + 3])
          let sc = max(0, min(Int(ints[ii + 4]), SvelteMotionRules.maxStops))
          let extrap = ints[ii + 5]
          ii += 6
          let p0 = floats[fi]; let p1 = floats[fi + 1]
          fi += 2
          if fi + sc * 2 > fLen { break loop }
          if sc > 0 {
            for k in 0..<sc { scratchInputs[k] = floats[fi + k] }
            fi += sc
            for k in 0..<sc { scratchOutputs[k] = floats[fi + k] }
            fi += sc
          }
          if defineDerived(outId: outId, op: op, aId: aId, bId: bId, p0: p0, p1: p1, stopCount: sc, extrap: extrap, inputs: sc > 0 ? scratchInputs : nil, outputs: sc > 0 ? scratchOutputs : nil) {
            needsEval = true
          }
        case SvelteMotionRules.cmdBindProp:
          if ii + 6 > iLen { break loop }
          let bid = ints[ii]; let targetTag = Int(ints[ii + 1]); let propCode = ints[ii + 2]
          let valueId = Int(ints[ii + 3])
          let sc = max(0, min(Int(ints[ii + 4]), SvelteMotionRules.maxStops))
          let extrap = ints[ii + 5]
          ii += 6
          let isColor = propCode == SvelteMotionRules.propBgColor
            || propCode == SvelteMotionRules.propBorderColor
            || propCode == SvelteMotionRules.propTextColor
          var hasOuts = false
          var hasCols = false
          if sc > 0 {
            if isColor {
              if fi + sc > fLen || ii + sc > iLen { break loop }
              for k in 0..<sc { scratchInputs[k] = floats[fi + k] }
              fi += sc
              for k in 0..<sc { scratchColors[k] = ints[ii + k] }
              ii += sc
              hasCols = true
            } else {
              if fi + sc * 2 > fLen { break loop }
              for k in 0..<sc { scratchInputs[k] = floats[fi + k] }
              fi += sc
              for k in 0..<sc { scratchOutputs[k] = floats[fi + k] }
              fi += sc
              hasOuts = true
            }
          }
          if bindProp(
            bindingId: bid,
            targetTag: targetTag,
            propCode: propCode,
            valueId: valueId,
            stopCount: sc,
            extrap: extrap,
            inputs: sc > 0 ? scratchInputs : nil,
            outputs: hasOuts ? scratchOutputs : nil,
            colors: hasCols ? scratchColors : nil
          ) {
            needsEval = true
          }
        case SvelteMotionRules.cmdUnbindProp:
          if ii + 1 > iLen { break loop }
          let bid = ints[ii]; ii += 1
          unbindProp(bindingId: bid)
        case SvelteMotionRules.cmdUnbindTag:
          if ii + 1 > iLen { break loop }
          let tag = Int(ints[ii]); ii += 1
          unbindTag(targetTag: tag)
          hooks.onUnbindTag?(tag)
        case SvelteMotionRules.cmdBindScroll:
          if ii + 4 > iLen || fi + 1 > fLen { break loop }
          let scrollTag = Int(ints[ii]); let valueId = Int(ints[ii + 1]); let axis = ints[ii + 2]; let clampFlag = ints[ii + 3] != 0
          ii += 4
          let maxDp = floats[fi]; fi += 1
          hooks.onBindScroll?(scrollTag, valueId, axis, clampFlag, maxDp)
          needsEval = true
        case SvelteMotionRules.cmdBindKeyboard:
          if ii + 2 > iLen { break loop }
          let hId = Int(ints[ii]); let pId = Int(ints[ii + 1])
          ii += 2
          hooks.onBindKeyboard?(hId, pId)
          needsEval = true
        default:
          break loop
        }
      }
      return needsEval
    }

    @discardableResult
    public func step(dtSecRaw: Float) -> Bool {
      let dtSec = SvelteMotionRules.clampF(dtSecRaw, 0, 0.05)
      let dtMs = dtSec * 1000
      var anyMoved = false
      var remaining = 0
      for id in 1..<SvelteMotionRules.maxNodes {
        let n = nodes[id]
        if n.kind != SvelteMotionRules.kindValue || n.animKind == SvelteMotionRules.animNone { continue }
        let settled = advanceNode(n, dtSec: dtSec, dtMs: dtMs)
        n.dirty = true
        anyMoved = true
        if settled {
          let doneSeq = n.animSeq
          let doneVal = n.value
          if n.seqCount > 0 {
            popNextSequenceStep(n)
            remaining += 1
          } else {
            n.animKind = SvelteMotionRules.animNone
            n.animSeq = 0
            pushFinish(id: id, seq: doneSeq, finished: true, value: doneVal)
          }
        } else {
          remaining += 1
        }
      }
      activeAnimCount = remaining
      evaluateGraph()
      return anyMoved
    }

    private func advanceNode(_ n: Node, dtSec: Float, dtMs: Float) -> Bool {
      switch n.animKind {
      case SvelteMotionRules.animTiming:
        n.elapsedMs += dtMs
        if n.elapsedMs < n.delayMs { return false }
        let active = n.elapsedMs - n.delayMs
        if n.durationMs <= 0 || active >= n.durationMs {
          n.value = n.toValue
          n.velocity = 0
          return true
        }
        let u = SvelteMotionRules.ease(active / n.durationMs, n.easing, n.bx1, n.by1, n.bx2, n.by2)
        n.value = n.fromValue + (n.toValue - n.fromValue) * u
        return false
      case SvelteMotionRules.animSpring:
        let subSteps = max(1, Int(dtSec / 0.004) + 1)
        let h = dtSec / Float(subSteps)
        var x = n.value
        var v = n.velocity
        let target = n.toValue
        let k = n.stiffness
        let c = n.damping
        let invM: Float = 1 / n.mass
        let startSide = target - n.fromValue
        for _ in 0..<subSteps {
          let a1 = (k * (target - x) - c * v) * invM
          let x2 = x + 0.5 * h * v
          let v2 = v + 0.5 * h * a1
          let a2 = (k * (target - x2) - c * v2) * invM
          let x3 = x + 0.5 * h * v2
          let v3 = v + 0.5 * h * a2
          let a3 = (k * (target - x3) - c * v3) * invM
          let x4 = x + h * v3
          let v4 = v + h * a3
          let a4 = (k * (target - x4) - c * v4) * invM
          x += (h / 6) * (v + 2 * v2 + 2 * v3 + v4)
          v += (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4)
          if n.overshootClamping {
            let crossed = (startSide > 0 && x >= target) || (startSide < 0 && x <= target)
            if crossed {
              n.value = target
              n.velocity = 0
              return true
            }
          }
        }
        if !x.isFinite || !v.isFinite {
          n.value = target
          n.velocity = 0
          return true
        }
        n.value = x
        n.velocity = v
        let done = abs(target - x) <= n.restDisp && abs(v) <= n.restSpeed
        if done {
          n.value = target
          n.velocity = 0
        }
        return done
      case SvelteMotionRules.animDecay:
        let factor = Float(pow(Double(n.decayDecel), Double(dtMs)))
        let nextVel = n.velocity * factor
        let avgVel: Float = 0.5 * (n.velocity + nextVel)
        var nextPos = n.value + avgVel * dtSec
        var clamped = false
        if nextPos < n.clampMin { nextPos = n.clampMin; clamped = true }
        if nextPos > n.clampMax { nextPos = n.clampMax; clamped = true }
        n.value = nextPos
        n.velocity = clamped ? 0 : nextVel
        return clamped || abs(n.velocity) < 5
      default:
        return true
      }
    }

    private func popNextSequenceStep(_ n: Node) {
      let s = n.seqQueue[0]
      n.animKind = s.animKind
      n.animSeq = s.seq
      n.fromValue = n.value
      n.toValue = s.toValue
      n.elapsedMs = 0
      n.delayMs = s.delayMs
      n.durationMs = s.durationMs
      n.easing = s.easing
      n.bx1 = s.bx1
      n.by1 = s.by1
      n.bx2 = s.bx2
      n.by2 = s.by2
      n.stiffness = s.stiffness
      n.damping = s.damping
      n.mass = s.mass
      n.overshootClamping = s.overshootClamping
      n.restDisp = s.restDisp
      n.restSpeed = s.restSpeed
      if n.seqCount > 1 {
        for i in 1..<n.seqCount {
          n.seqQueue[i - 1] = n.seqQueue[i]
        }
      }
      n.seqCount -= 1
    }

    public func evaluateGraph() {
      for _ in 0..<SvelteMotionRules.maxEvalPasses {
        var changed = false
        for id in 1..<SvelteMotionRules.maxNodes {
          let n = nodes[id]
          if n.kind != SvelteMotionRules.kindDerived { continue }
          let a: Float = n.parentA != 0 ? nodes[n.parentA].value : 0
          let b: Float = n.parentB != 0 ? nodes[n.parentB].value : 0
          let nextVal: Float
          switch n.op {
          case SvelteMotionRules.opInterp:
            nextVal = SvelteMotionRules.interpolateFloat(a, inputs: n.inputs, outputs: n.outputs, count: n.stopCount, extrap: n.extrap)
          case SvelteMotionRules.opAdd: nextVal = a + b
          case SvelteMotionRules.opSub: nextVal = a - b
          case SvelteMotionRules.opMul: nextVal = a * b
          case SvelteMotionRules.opDiv: nextVal = abs(b) > 1e-6 ? a / b : 0
          case SvelteMotionRules.opMin: nextVal = min(a, b)
          case SvelteMotionRules.opMax: nextVal = max(a, b)
          case SvelteMotionRules.opClamp: nextVal = SvelteMotionRules.clampF(a, min(n.p0, n.p1), max(n.p0, n.p1))
          case SvelteMotionRules.opAffine: nextVal = a * n.p0 + n.p1
          case SvelteMotionRules.opStep: nextVal = a >= n.p0 ? n.p1 : 0
          case SvelteMotionRules.opAbs: nextVal = abs(a)
          default: nextVal = a
          }
          let safe: Float = nextVal.isFinite ? nextVal : 0
          if safe != n.value || n.dirty {
            n.value = safe
            n.dirty = true
            changed = true
          }
        }
        if !changed { break }
      }
    }

    /// Collects deduplicated target tags that have at least one dirty binding, then clears dirty flags.
    public func collectDirtyTags() -> Int {
      dirtyTagCount = 0
      for i in 0..<bindingCount {
        let b = bindings[i]
        if !b.active { continue }
        if !nodes[b.valueId].dirty { continue }
        let tag = b.targetTag
        var seen = false
        for k in 0..<dirtyTagCount {
          if dirtyTags[k] == tag {
            seen = true
            break
          }
        }
        if !seen && dirtyTagCount < dirtyTags.count {
          dirtyTags[dirtyTagCount] = tag
          dirtyTagCount += 1
        }
      }
      for id in 1..<SvelteMotionRules.maxNodes {
        nodes[id].dirty = false
      }
      return dirtyTagCount
    }

    public func evaluateBindingFloat(_ b: PropBinding) -> Float {
      let v = nodes[b.valueId].value
      return b.stopCount > 0
        ? SvelteMotionRules.interpolateFloat(v, inputs: b.inputs, outputs: b.outputs, count: b.stopCount, extrap: b.extrap)
        : v
    }

    public func evaluateBindingColor(_ b: PropBinding) -> Int32 {
      let v = nodes[b.valueId].value
      return b.stopCount > 0
        ? SvelteMotionRules.interpolateColor(v, inputs: b.inputs, colors: b.colors, count: b.stopCount)
        : 0
    }

    public func clear() {
      for id in 1..<SvelteMotionRules.maxNodes { nodes[id].reset() }
      for i in 0..<bindingCount { bindings[i].active = false }
      bindingCount = 0
      activeAnimCount = 0
      finishCount = 0
      dirtyTagCount = 0
    }
  }
}

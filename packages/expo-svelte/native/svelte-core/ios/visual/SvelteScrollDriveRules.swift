import Foundation

/// Pure-Swift scroll interpolation, ARGB premultiplied color blending, sticky pinning,
/// hide-on-scroll hysteresis, and threshold rules matching Android's `ScrollRules.kt` 1:1.
public enum SvelteScrollDriveRules {
  public static let extrapClamp = 0
  public static let extrapExtend = 1
  public static let extrapIdentity = 2

  public static let axisY = 0
  public static let axisX = 1

  public static let propOpacity = 0
  public static let propTx = 1
  public static let propTy = 2
  public static let propSx = 3
  public static let propSy = 4
  public static let propRot = 5
  public static let propBg = 6
  public static let propRadius = 7
  public static let propBorderColor = 8

  public static let maxStops = 32
  public static let maxBindingsPerScroll = 64

  /// Bounded escalating retry delays (seconds) when a `scrollTag` or driven `targetTag`
  /// is registered before UIKit attaches a pushed `<Screen>` to a window.
  public static let mountRetryDelaysSec: [Double] = [0.0, 0.016, 0.032, 0.064, 0.128, 0.256, 0.500]

  public static func validInputs(_ inputs: [Double]) -> Bool {
    guard !inputs.isEmpty && inputs.count <= maxStops else { return false }
    var prev = -Double.infinity
    for v in inputs {
      if !v.isFinite || v < prev { return false }
      prev = v
    }
    return true
  }

  public static func interpolate(
    _ x: Double,
    inputs: [Double],
    outputs: [Double],
    extrapLeft: Int = extrapClamp,
    extrapRight: Int = extrapClamp
  ) -> Double {
    let count = min(inputs.count, outputs.count, maxStops)
    if count <= 0 || x.isNaN { return 0 }
    if count == 1 {
      if x < inputs[0] && extrapLeft == extrapIdentity { return x }
      if x > inputs[0] && extrapRight == extrapIdentity { return x }
      return outputs[0]
    }
    if x <= inputs[0] {
      if x == inputs[0] || extrapLeft == extrapClamp { return outputs[0] }
      if extrapLeft == extrapIdentity { return x }
      let span = inputs[1] - inputs[0]
      return span <= 0 ? outputs[0] : outputs[0] + ((x - inputs[0]) / span) * (outputs[1] - outputs[0])
    }
    let last = count - 1
    if x >= inputs[last] {
      if x == inputs[last] || extrapRight == extrapClamp { return outputs[last] }
      if extrapRight == extrapIdentity { return x }
      let span = inputs[last] - inputs[last - 1]
      return span <= 0 ? outputs[last] : outputs[last] + ((x - inputs[last]) / span) * (outputs[last] - outputs[last - 1])
    }
    var i = 0
    while i < last - 1 && x > inputs[i + 1] { i += 1 }
    let span = inputs[i + 1] - inputs[i]
    if span <= 0 { return outputs[i + 1] }
    let t = max(0, min(1, (x - inputs[i]) / span))
    return outputs[i] + (outputs[i + 1] - outputs[i]) * t
  }

  public static func blendArgb(_ from: Int32, _ to: Int32, tRaw: Double) -> Int32 {
    let t = max(0, min(1, tRaw))
    if t <= 0 { return from }
    if t >= 1 { return to }
    let u0 = UInt32(bitPattern: from)
    let u1 = UInt32(bitPattern: to)
    let a0 = Double((u0 >> 24) & 0xFF) / 255.0
    let a1 = Double((u1 >> 24) & 0xFF) / 255.0
    let a = a0 + (a1 - a0) * t
    if a <= 1e-6 { return 0 }
    let r0 = Double((u0 >> 16) & 0xFF) * a0
    let g0 = Double((u0 >> 8) & 0xFF) * a0
    let b0 = Double(u0 & 0xFF) * a0
    let r1 = Double((u1 >> 16) & 0xFF) * a1
    let g1 = Double((u1 >> 8) & 0xFF) * a1
    let b1 = Double(u1 & 0xFF) * a1
    let ai = UInt32(max(0, min(255, Int((a * 255.0).rounded()))))
    let ri = UInt32(max(0, min(255, Int(((r0 + (r1 - r0) * t) / a).rounded()))))
    let gi = UInt32(max(0, min(255, Int(((g0 + (g1 - g0) * t) / a).rounded()))))
    let bi = UInt32(max(0, min(255, Int(((b0 + (b1 - b0) * t) / a).rounded()))))
    return Int32(bitPattern: (ai << 24) | (ri << 16) | (gi << 8) | bi)
  }

  public static func interpolateColor(_ x: Double, inputs: [Double], colors: [Int32]) -> Int32 {
    let count = min(inputs.count, colors.count, maxStops)
    if count <= 0 { return 0 }
    if count == 1 || x.isNaN || x <= inputs[0] { return colors[0] }
    let last = count - 1
    if x >= inputs[last] { return colors[last] }
    var i = 0
    while i < last - 1 && x > inputs[i + 1] { i += 1 }
    let span = inputs[i + 1] - inputs[i]
    if span <= 0 { return colors[i + 1] }
    return blendArgb(colors[i], colors[i + 1], tRaw: (x - inputs[i]) / span)
  }

  public static func stickyOffset(scrollPt: Double, startPt: Double, endPt: Double?) -> Double {
    if scrollPt.isNaN || startPt.isNaN || scrollPt <= startPt { return 0 }
    guard let end = endPt, !end.isNaN, end > startPt else { return scrollPt - startPt }
    return min(scrollPt - startPt, end - startPt)
  }

  public final class HideState {
    public var initialized = false
    public var lastScroll = 0.0
    public var offset = 0.0
    public var dir = 0
    public var pendingReverse = 0.0
    public init() {}
  }

  public static func stepHide(scrollPt: Double, heightPt: Double, thresholdPt: Double, hideUp: Bool, state: HideState) -> Double {
    let h = heightPt.isFinite && heightPt > 0 ? heightPt : 0
    let thresh = thresholdPt.isFinite && thresholdPt > 0 ? thresholdPt : 0
    if h == 0 || scrollPt.isNaN { return 0 }
    if !state.initialized {
      state.initialized = true; state.lastScroll = scrollPt; state.offset = 0; state.dir = 0; state.pendingReverse = 0
      return 0
    }
    if scrollPt <= 0 {
      state.lastScroll = scrollPt; state.offset = 0; state.dir = -1; state.pendingReverse = 0
      return 0
    }
    let delta = scrollPt - state.lastScroll
    state.lastScroll = scrollPt
    if delta == 0 { return hideUp ? -state.offset : state.offset }
    let stepDir = delta > 0 ? 1 : -1
    if thresh <= 0 || state.dir == 0 || state.dir == stepDir {
      state.dir = stepDir; state.pendingReverse = 0
      state.offset = max(0, min(h, state.offset + delta))
    } else {
      state.pendingReverse += abs(delta)
      if state.pendingReverse >= thresh {
        let overshoot = state.pendingReverse - thresh
        state.dir = stepDir; state.pendingReverse = 0
        state.offset = max(0, min(h, state.offset + Double(stepDir) * overshoot))
      }
    }
    return hideUp ? -state.offset : state.offset
  }

  public final class ThresholdState {
    public var initialized = false
    public var above = false
    public init() {}
  }

  public static func stepThreshold(scrollPt: Double, thresholdPt: Double, hysteresisPt: Double, state: ThresholdState) -> Int {
    if scrollPt.isNaN || thresholdPt.isNaN { return 0 }
    let hyst = hysteresisPt.isFinite && hysteresisPt > 0 ? hysteresisPt : 0
    if !state.initialized {
      state.initialized = true
      state.above = scrollPt >= thresholdPt
      return state.above ? 1 : 0
    }
    if !state.above && scrollPt >= thresholdPt {
      state.above = true; return 1
    }
    if state.above && scrollPt < thresholdPt - hyst {
      state.above = false; return -1
    }
    return 0
  }
}

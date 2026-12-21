import Foundation

/// Pure-Swift gesture recognizer rules and wire decoder for `SvelteGestureModule` (no UIKit/Expo imports).
/// Mirrors Android `GestureArenaRules.kt` wire opcodes and thresholds.
public enum SvelteGestureRules {
  public static let maxGestures = 512

  public static let typePan: Int32 = 1
  public static let typeTap: Int32 = 2
  public static let typeLongPress: Int32 = 3
  public static let typePinch: Int32 = 4

  public static let phaseActive: Int32 = 1
  public static let phaseUpdate: Int32 = 2
  public static let phaseEnd: Int32 = 3
  public static let phaseCancel: Int32 = 4

  public static let flagEnabled: Int32 = 1 << 0
  public static let flagOnlyWhenScrollTop: Int32 = 1 << 1
  public static let flagEmitUpdates: Int32 = 1 << 2
  public static let flagEdgeLeft: Int32 = 1 << 3
  public static let flagEdgeRight: Int32 = 1 << 4

  public static let driveAbsolute: Int32 = 0
  public static let driveAddStart: Int32 = 1
  public static let driveRubber: Int32 = 2

  public static let panWait: Int32 = 0
  public static let panActivate: Int32 = 1
  public static let panFail: Int32 = 2

  public static let gcmdUpsertPan: Int32 = 1
  public static let gcmdUpsertTap: Int32 = 2
  public static let gcmdUpsertLongPress: Int32 = 3
  public static let gcmdUpsertPinch: Int32 = 4
  public static let gcmdSetEnabled: Int32 = 5
  public static let gcmdDetach: Int32 = 6

  public final class GestureSpec {
    public var active = false
    public var gestureId: Int32 = 0
    public var tag: Int = 0
    public var type: Int32 = 0
    public var flags: Int32 = SvelteGestureRules.flagEnabled
    public var maxPointers: Int32 = 1

    // Pan thresholds (pt)
    public var minDistDp: Float = 10
    public var activeXMinDp: Float = .nan
    public var activeXMaxDp: Float = .nan
    public var activeYMinDp: Float = .nan
    public var activeYMaxDp: Float = .nan
    public var failXMinDp: Float = .nan
    public var failXMaxDp: Float = .nan
    public var failYMinDp: Float = .nan
    public var failYMaxDp: Float = .nan
    public var edgeZoneDp: Float = 0

    public var driveTxId: Int = 0
    public var driveTxMode: Int32 = SvelteGestureRules.driveAbsolute
    public var txScale: Float = 1
    public var txMin: Float = -.infinity
    public var txMax: Float = .infinity

    public var driveTyId: Int = 0
    public var driveTyMode: Int32 = SvelteGestureRules.driveAbsolute
    public var tyScale: Float = 1
    public var tyMin: Float = -.infinity
    public var tyMax: Float = .infinity

    public var rubberLinearEndDp: Float = 44
    public var rubberFactor: Float = 0.28
    public var armMotionId: Int = 0
    public var armThreshold: Float = 0
    public var disarmThreshold: Float = 0

    public var numberOfTaps: Int32 = 1
    public var durationMs: Int32 = 260
    public var maxDistDp: Float = 12

    public var pinchScaleId: Int = 0
    public var pinchFocalXId: Int = 0
    public var pinchFocalYId: Int = 0
    public var pinchMinScale: Float = 1
    public var pinchMaxScale: Float = 4

    public var enabled: Bool { (flags & SvelteGestureRules.flagEnabled) != 0 }
    public var onlyWhenScrollTop: Bool { (flags & SvelteGestureRules.flagOnlyWhenScrollTop) != 0 }
    public var emitUpdates: Bool { (flags & SvelteGestureRules.flagEmitUpdates) != 0 }
    public var edgeLeft: Bool { (flags & SvelteGestureRules.flagEdgeLeft) != 0 }
    public var edgeRight: Bool { (flags & SvelteGestureRules.flagEdgeRight) != 0 }

    public init() {}

    public func reset() {
      active = false
      gestureId = 0
      tag = 0
      type = 0
      flags = 0
      maxPointers = 1
      minDistDp = 10
      activeXMinDp = .nan
      activeXMaxDp = .nan
      activeYMinDp = .nan
      activeYMaxDp = .nan
      failXMinDp = .nan
      failXMaxDp = .nan
      failYMinDp = .nan
      failYMaxDp = .nan
      edgeZoneDp = 0
      driveTxId = 0
      driveTxMode = SvelteGestureRules.driveAbsolute
      txScale = 1
      txMin = -.infinity
      txMax = .infinity
      driveTyId = 0
      driveTyMode = SvelteGestureRules.driveAbsolute
      tyScale = 1
      tyMin = -.infinity
      tyMax = .infinity
      rubberLinearEndDp = 44
      rubberFactor = 0.28
      armMotionId = 0
      armThreshold = 0
      disarmThreshold = 0
      numberOfTaps = 1
      durationMs = 260
      maxDistDp = 12
      pinchScaleId = 0
      pinchFocalXId = 0
      pinchFocalYId = 0
      pinchMinScale = 1
      pinchMaxScale = 4
    }
  }

  public static func canBeginPan(
    _ spec: GestureSpec,
    pointerCount: Int,
    localXDp: Float,
    viewWidthDp: Float,
    scrollAtTop: Bool
  ) -> Bool {
    if !spec.enabled || spec.type != typePan { return false }
    if spec.maxPointers > 0 && pointerCount > Int(spec.maxPointers) { return false }
    if spec.onlyWhenScrollTop && !scrollAtTop { return false }
    if spec.edgeZoneDp > 0 && (spec.edgeLeft || spec.edgeRight) {
      let onLeft = spec.edgeLeft && localXDp <= spec.edgeZoneDp
      let onRight = spec.edgeRight && (viewWidthDp - localXDp) <= spec.edgeZoneDp
      if !onLeft && !onRight { return false }
    }
    return true
  }

  /// Fail thresholds take precedence over active thresholds.
  public static func evaluatePanMove(_ spec: GestureSpec, dxDp: Float, dyDp: Float) -> Int32 {
    if !spec.enabled { return panFail }

    if !spec.failXMinDp.isNaN && dxDp <= spec.failXMinDp { return panFail }
    if !spec.failXMaxDp.isNaN && dxDp >= spec.failXMaxDp { return panFail }
    if !spec.failYMinDp.isNaN && dyDp <= spec.failYMinDp { return panFail }
    if !spec.failYMaxDp.isNaN && dyDp >= spec.failYMaxDp { return panFail }

    let hasActiveX = !spec.activeXMinDp.isNaN || !spec.activeXMaxDp.isNaN
    let hasActiveY = !spec.activeYMinDp.isNaN || !spec.activeYMaxDp.isNaN

    if hasActiveX || hasActiveY {
      if !spec.activeXMinDp.isNaN && dxDp <= spec.activeXMinDp { return panActivate }
      if !spec.activeXMaxDp.isNaN && dxDp >= spec.activeXMaxDp { return panActivate }
      if !spec.activeYMinDp.isNaN && dyDp <= spec.activeYMinDp { return panActivate }
      if !spec.activeYMaxDp.isNaN && dyDp >= spec.activeYMaxDp { return panActivate }
      return panWait
    }

    let dist = Float(hypot(Double(dxDp), Double(dyDp)))
    return dist >= max(0, spec.minDistDp) ? panActivate : panWait
  }

  public static func mapPanDrive(
    startValue: Float,
    deltaDp: Float,
    mode: Int32,
    scale: Float,
    minVal: Float,
    maxVal: Float,
    rubberLinearEndDp: Float,
    rubberFactor: Float
  ) -> Float {
    let raw: Float
    switch mode {
    case driveAddStart:
      raw = startValue + deltaDp * scale
    case driveRubber:
      let scaled = deltaDp * scale
      if scaled <= 0 {
        raw = startValue
      } else {
        let lin = max(1, rubberLinearEndDp)
        let clampedFactor = max(0.05, min(1, rubberFactor))
        let mapped: Float = scaled <= lin
          ? scaled * 0.72
          : lin * 0.72 + (scaled - lin) * clampedFactor
        raw = startValue + mapped
      }
    default:
      raw = deltaDp * scale
    }
    let lo: Float = minVal.isFinite ? minVal : -.infinity
    let hi: Float = maxVal.isFinite ? maxVal : .infinity
    let a = min(lo, hi)
    let b = max(lo, hi)
    return raw < a ? a : (raw > b ? b : raw)
  }

  /// Hysteresis arm state for pull-to-search / pull-to-peek (`0` disarmed, `1` armed).
  public static func updateArmHysteresis(
    value: Float,
    prevArmed: Int32,
    armThresh: Float,
    disarmThresh: Float
  ) -> Int32 {
    if armThresh <= 0 { return 0 }
    let disarm: Float = (disarmThresh > 0 && disarmThresh < armThresh) ? disarmThresh : armThresh * 0.85
    if prevArmed == 0 && value >= armThresh { return 1 }
    if prevArmed != 0 && value < disarm { return 0 }
    return prevArmed
  }

  public static func clampPinchScale(startScale: Float, spanRatio: Float, minScale: Float, maxScale: Float) -> Float {
    let lo = min(minScale, maxScale)
    let hi = max(minScale, maxScale)
    if !spanRatio.isFinite || spanRatio <= 0 {
      return max(lo, min(hi, startScale))
    }
    let next = startScale * spanRatio
    return next < lo ? lo : (next > hi ? hi : next)
  }

  public final class SpecStore {
    public var specs: [GestureSpec]
    public private(set) var specCount: Int = 0

    public init() {
      self.specs = (0..<SvelteGestureRules.maxGestures).map { _ in GestureSpec() }
    }

    public func find(gestureId: Int32) -> GestureSpec? {
      for i in 0..<specCount {
        if specs[i].active && specs[i].gestureId == gestureId { return specs[i] }
      }
      return nil
    }

    private func obtainSpec(gestureId: Int32) -> GestureSpec? {
      if let existing = find(gestureId: gestureId) { return existing }
      if specCount >= SvelteGestureRules.maxGestures { return nil }
      let slot = specs[specCount]
      specCount += 1
      return slot
    }

    @discardableResult
    public func detachGesture(_ gestureId: Int32) -> Int? {
      var detachedTag: Int? = nil
      for i in 0..<specCount {
        if specs[i].active && specs[i].gestureId == gestureId {
          detachedTag = specs[i].tag
          specs[i].reset()
        }
      }
      if detachedTag != nil { compactSpecs() }
      return detachedTag
    }

    @discardableResult
    public func detachTag(_ tag: Int) -> Bool {
      var changed = false
      for i in 0..<specCount {
        if specs[i].active && specs[i].tag == tag {
          specs[i].reset()
          changed = true
        }
      }
      if changed { compactSpecs() }
      return changed
    }

    public func clear() {
      for i in 0..<specCount { specs[i].reset() }
      specCount = 0
    }

    private func compactSpecs() {
      var write = 0
      for read in 0..<specCount {
        if specs[read].active {
          if write != read {
            specs.swapAt(write, read)
          }
          write += 1
        }
      }
      specCount = write
    }

    public func applyWireBatch(ints: [Int32], floats: [Float]) -> [Int] {
      var touchedTags: [Int] = []
      func markTouched(_ tag: Int) {
        if tag > 0 && !touchedTags.contains(tag) { touchedTags.append(tag) }
      }

      var ii = 0
      var fi = 0
      let iLen = ints.count
      let fLen = floats.count

      loop: while ii < iLen {
        let cmd = ints[ii]
        ii += 1
        switch cmd {
        case SvelteGestureRules.gcmdUpsertPan:
          if ii + 9 > iLen || fi + 20 > fLen { break loop }
          let gid = ints[ii]; let tag = Int(ints[ii + 1]); let flags = ints[ii + 2]; let maxPtr = ints[ii + 3]
          let dTxId = Int(ints[ii + 4]); let dTxMode = ints[ii + 5]
          let dTyId = Int(ints[ii + 6]); let dTyMode = ints[ii + 7]; let armId = Int(ints[ii + 8])
          ii += 9
          guard let s = obtainSpec(gestureId: gid) else {
            fi += 20
            continue
          }
          let oldTag = s.active ? s.tag : 0
          s.reset()
          s.active = true
          s.gestureId = gid
          s.tag = tag
          s.type = SvelteGestureRules.typePan
          s.flags = flags
          s.maxPointers = maxPtr
          s.driveTxId = dTxId; s.driveTxMode = dTxMode
          s.driveTyId = dTyId; s.driveTyMode = dTyMode
          s.armMotionId = armId
          s.minDistDp = floats[fi]
          s.activeXMinDp = floats[fi + 1]; s.activeXMaxDp = floats[fi + 2]
          s.activeYMinDp = floats[fi + 3]; s.activeYMaxDp = floats[fi + 4]
          s.failXMinDp = floats[fi + 5]; s.failXMaxDp = floats[fi + 6]
          s.failYMinDp = floats[fi + 7]; s.failYMaxDp = floats[fi + 8]
          s.edgeZoneDp = floats[fi + 9]
          s.txScale = floats[fi + 10]; s.txMin = floats[fi + 11]; s.txMax = floats[fi + 12]
          s.tyScale = floats[fi + 13]; s.tyMin = floats[fi + 14]; s.tyMax = floats[fi + 15]
          s.rubberLinearEndDp = floats[fi + 16]; s.rubberFactor = floats[fi + 17]
          s.armThreshold = floats[fi + 18]; s.disarmThreshold = floats[fi + 19]
          fi += 20
          markTouched(oldTag)
          markTouched(tag)
        case SvelteGestureRules.gcmdUpsertTap:
          if ii + 5 > iLen || fi + 1 > fLen { break loop }
          let gid = ints[ii]; let tag = Int(ints[ii + 1]); let flags = ints[ii + 2]
          let taps = ints[ii + 3]; let maxDur = ints[ii + 4]
          ii += 5
          let maxDist = floats[fi]; fi += 1
          guard let s = obtainSpec(gestureId: gid) else { continue }
          let oldTag = s.active ? s.tag : 0
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = SvelteGestureRules.typeTap
          s.flags = flags; s.numberOfTaps = max(1, taps); s.durationMs = max(50, maxDur); s.maxDistDp = maxDist
          markTouched(oldTag)
          markTouched(tag)
        case SvelteGestureRules.gcmdUpsertLongPress:
          if ii + 4 > iLen || fi + 1 > fLen { break loop }
          let gid = ints[ii]; let tag = Int(ints[ii + 1]); let flags = ints[ii + 2]; let minDur = ints[ii + 3]
          ii += 4
          let maxDist = floats[fi]; fi += 1
          guard let s = obtainSpec(gestureId: gid) else { continue }
          let oldTag = s.active ? s.tag : 0
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = SvelteGestureRules.typeLongPress
          s.flags = flags; s.durationMs = max(100, minDur); s.maxDistDp = maxDist
          markTouched(oldTag)
          markTouched(tag)
        case SvelteGestureRules.gcmdUpsertPinch:
          if ii + 6 > iLen || fi + 2 > fLen { break loop }
          let gid = ints[ii]; let tag = Int(ints[ii + 1]); let flags = ints[ii + 2]
          let scId = Int(ints[ii + 3]); let fxId = Int(ints[ii + 4]); let fyId = Int(ints[ii + 5])
          ii += 6
          let minS = floats[fi]; let maxS = floats[fi + 1]; fi += 2
          guard let s = obtainSpec(gestureId: gid) else { continue }
          let oldTag = s.active ? s.tag : 0
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = SvelteGestureRules.typePinch
          s.flags = flags; s.pinchScaleId = scId; s.pinchFocalXId = fxId; s.pinchFocalYId = fyId
          s.pinchMinScale = minS; s.pinchMaxScale = maxS
          markTouched(oldTag)
          markTouched(tag)
        case SvelteGestureRules.gcmdSetEnabled:
          if ii + 2 > iLen { break loop }
          let gid = ints[ii]; let en = ints[ii + 1] != 0
          ii += 2
          if let s = find(gestureId: gid) {
            if en {
              s.flags |= SvelteGestureRules.flagEnabled
            } else {
              s.flags &= ~SvelteGestureRules.flagEnabled
            }
            markTouched(s.tag)
          }
        case SvelteGestureRules.gcmdDetach:
          if ii + 1 > iLen { break loop }
          let gid = ints[ii]; ii += 1
          if let tag = detachGesture(gid) { markTouched(tag) }
        default:
          break loop
        }
      }
      return touchedTags
    }
  }
}

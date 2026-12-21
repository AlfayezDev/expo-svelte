package expo.modules.svelteengine

import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * Pure, deterministic native gesture arena & recognizer rules for [EngineGestureHost]
 * (zero Android imports). Verified on host JVM by `GestureArenaRulesCheck.kt`.
 */
object GestureArenaRules {
  const val MAX_GESTURES = 512

  // Recognizer types
  const val TYPE_PAN = 1
  const val TYPE_TAP = 2
  const val TYPE_LONG_PRESS = 3
  const val TYPE_PINCH = 4

  // Event phases emitted to JS (`DirectEventKind::GestureEvent = 42` / `GestureUpdate = 43`)
  const val PHASE_ACTIVE = 1
  const val PHASE_UPDATE = 2
  const val PHASE_END = 3
  const val PHASE_CANCEL = 4

  // Config flags
  const val FLAG_ENABLED = 1 shl 0
  const val FLAG_ONLY_WHEN_SCROLL_TOP = 1 shl 1
  const val FLAG_EMIT_UPDATES = 1 shl 2
  const val FLAG_EDGE_LEFT = 1 shl 3
  const val FLAG_EDGE_RIGHT = 1 shl 4

  // Direct MotionValue drive modes
  const val DRIVE_ABSOLUTE = 0      // value = clamp(tx * scale, min, max)
  const val DRIVE_ADD_START = 1     // value = clamp(startVal + tx * scale, min, max)
  const val DRIVE_RUBBER = 2        // rubber-band curve (linear up to rubberLinearEnd, damped past)

  // Pan move decision
  const val PAN_WAIT = 0
  const val PAN_ACTIVATE = 1
  const val PAN_FAIL = 2

  // Batch wire opcodes (`__svelteDirectEngine.gestureBatch(ints, floats)`)
  const val GCMD_UPSERT_PAN = 1
  const val GCMD_UPSERT_TAP = 2
  const val GCMD_UPSERT_LONG_PRESS = 3
  const val GCMD_UPSERT_PINCH = 4
  const val GCMD_SET_ENABLED = 5
  const val GCMD_DETACH = 6

  class GestureSpec {
    var active = false
    var gestureId = 0
    var tag = 0
    var type = 0
    var flags = FLAG_ENABLED
    var maxPointers = 1

    // Pan thresholds (dp)
    var minDistDp = 10f
    var activeXMinDp = Float.NaN
    var activeXMaxDp = Float.NaN
    var activeYMinDp = Float.NaN
    var activeYMaxDp = Float.NaN
    var failXMinDp = Float.NaN
    var failXMaxDp = Float.NaN
    var failYMinDp = Float.NaN
    var failYMaxDp = Float.NaN
    var edgeZoneDp = 0f

    // Direct MotionValue drive for Pan (stays on UI thread without JS round-trips).
    var driveTxId = 0
    var driveTxMode = DRIVE_ABSOLUTE
    var txScale = 1f
    var txMin = Float.NEGATIVE_INFINITY
    var txMax = Float.POSITIVE_INFINITY

    var driveTyId = 0
    var driveTyMode = DRIVE_ABSOLUTE
    var tyScale = 1f
    var tyMin = Float.NEGATIVE_INFINITY
    var tyMax = Float.POSITIVE_INFINITY

    var rubberLinearEndDp = 44f
    var rubberFactor = 0.28f
    var armMotionId = 0
    var armThreshold = 0f
    var disarmThreshold = 0f

    // Tap / DoubleTap / LongPress
    var numberOfTaps = 1
    var durationMs = 260
    var maxDistDp = 12f

    // Pinch
    var pinchScaleId = 0
    var pinchFocalXId = 0
    var pinchFocalYId = 0
    var pinchMinScale = 1f
    var pinchMaxScale = 4f

    val enabled: Boolean get() = (flags and FLAG_ENABLED) != 0
    val onlyWhenScrollTop: Boolean get() = (flags and FLAG_ONLY_WHEN_SCROLL_TOP) != 0
    val emitUpdates: Boolean get() = (flags and FLAG_EMIT_UPDATES) != 0
    val edgeLeft: Boolean get() = (flags and FLAG_EDGE_LEFT) != 0
    val edgeRight: Boolean get() = (flags and FLAG_EDGE_RIGHT) != 0

    fun reset() {
      active = false
      gestureId = 0; tag = 0; type = 0; flags = 0; maxPointers = 1
      minDistDp = 10f
      activeXMinDp = Float.NaN; activeXMaxDp = Float.NaN
      activeYMinDp = Float.NaN; activeYMaxDp = Float.NaN
      failXMinDp = Float.NaN; failXMaxDp = Float.NaN
      failYMinDp = Float.NaN; failYMaxDp = Float.NaN
      edgeZoneDp = 0f
      driveTxId = 0; driveTxMode = DRIVE_ABSOLUTE; txScale = 1f
      txMin = Float.NEGATIVE_INFINITY; txMax = Float.POSITIVE_INFINITY
      driveTyId = 0; driveTyMode = DRIVE_ABSOLUTE; tyScale = 1f
      tyMin = Float.NEGATIVE_INFINITY; tyMax = Float.POSITIVE_INFINITY
      rubberLinearEndDp = 44f; rubberFactor = 0.28f
      armMotionId = 0; armThreshold = 0f; disarmThreshold = 0f
      numberOfTaps = 1; durationMs = 260; maxDistDp = 12f
      pinchScaleId = 0; pinchFocalXId = 0; pinchFocalYId = 0
      pinchMinScale = 1f; pinchMaxScale = 4f
    }
  }

  /** Checks whether an `ACTION_DOWN` at `(localXDp, viewWidthDp)` satisfies optional edge-zone & scroll-top guards. */
  fun canBeginPan(
    spec: GestureSpec,
    pointerCount: Int,
    localXDp: Float,
    viewWidthDp: Float,
    scrollAtTop: Boolean,
  ): Boolean {
    if (!spec.enabled || spec.type != TYPE_PAN) return false
    if (spec.maxPointers > 0 && pointerCount > spec.maxPointers) return false
    if (spec.onlyWhenScrollTop && !scrollAtTop) return false
    if (spec.edgeZoneDp > 0f && (spec.edgeLeft || spec.edgeRight)) {
      val onLeft = spec.edgeLeft && localXDp <= spec.edgeZoneDp
      val onRight = spec.edgeRight && (viewWidthDp - localXDp) <= spec.edgeZoneDp
      if (!onLeft && !onRight) return false
    }
    return true
  }

  /**
   * Evaluates whether a Pan recognizer should activate, fail, or keep waiting given `(dxDp, dyDp)`
   * travel from touch-down, checking fail bounds before activation bounds.
   */
  fun evaluatePanMove(spec: GestureSpec, dxDp: Float, dyDp: Float): Int {
    if (!spec.enabled) return PAN_FAIL

    // Fail bounds checked first (so vertical scroll fails horizontal pan cleanly and vice versa).
    if (!spec.failXMinDp.isNaN() && dxDp <= spec.failXMinDp) return PAN_FAIL
    if (!spec.failXMaxDp.isNaN() && dxDp >= spec.failXMaxDp) return PAN_FAIL
    if (!spec.failYMinDp.isNaN() && dyDp <= spec.failYMinDp) return PAN_FAIL
    if (!spec.failYMaxDp.isNaN() && dyDp >= spec.failYMaxDp) return PAN_FAIL

    val hasActiveX = !spec.activeXMinDp.isNaN() || !spec.activeXMaxDp.isNaN()
    val hasActiveY = !spec.activeYMinDp.isNaN() || !spec.activeYMaxDp.isNaN()

    if (hasActiveX || hasActiveY) {
      if (!spec.activeXMinDp.isNaN() && dxDp <= spec.activeXMinDp) return PAN_ACTIVATE
      if (!spec.activeXMaxDp.isNaN() && dxDp >= spec.activeXMaxDp) return PAN_ACTIVATE
      if (!spec.activeYMinDp.isNaN() && dyDp <= spec.activeYMinDp) return PAN_ACTIVATE
      if (!spec.activeYMaxDp.isNaN() && dyDp >= spec.activeYMaxDp) return PAN_ACTIVATE
      return PAN_WAIT
    }

    val dist = hypot(dxDp.toDouble(), dyDp.toDouble()).toFloat()
    return if (dist >= max(0f, spec.minDistDp)) PAN_ACTIVATE else PAN_WAIT
  }

  /** Maps raw drag delta (dp) into a driven `MotionValue` according to `mode`, `scale`, `rubber`, and `[minVal, maxVal]`. */
  fun mapPanDrive(
    startValue: Float,
    deltaDp: Float,
    mode: Int,
    scale: Float,
    minVal: Float,
    maxVal: Float,
    rubberLinearEndDp: Float,
    rubberFactor: Float,
  ): Float {
    val raw = when (mode) {
      DRIVE_ADD_START -> startValue + deltaDp * scale
      DRIVE_RUBBER -> {
        val scaled = deltaDp * scale
        if (scaled <= 0f) {
          startValue
        } else {
          val lin = max(1f, rubberLinearEndDp)
          val mapped = if (scaled <= lin) {
            scaled * 0.72f
          } else {
            lin * 0.72f + (scaled - lin) * rubberFactor.coerceIn(0.05f, 1f)
          }
          startValue + mapped
        }
      }
      else -> deltaDp * scale
    }
    val lo = if (minVal.isFinite()) minVal else Float.NEGATIVE_INFINITY
    val hi = if (maxVal.isFinite()) maxVal else Float.POSITIVE_INFINITY
    return raw.coerceIn(min(lo, hi), max(lo, hi))
  }

  /** Hysteresis arm state for pull-to-search / pull-to-peek (`0` disarmed, `1` armed). */
  fun updateArmHysteresis(value: Float, prevArmed: Int, armThresh: Float, disarmThresh: Float): Int {
    if (armThresh <= 0f) return 0
    val disarm = if (disarmThresh > 0f && disarmThresh < armThresh) disarmThresh else armThresh * 0.85f
    return when {
      prevArmed == 0 && value >= armThresh -> 1
      prevArmed != 0 && value < disarm -> 0
      else -> prevArmed
    }
  }

  /** Evaluates Tap completion given travel distance and elapsed time since DOWN. */
  fun isValidTap(dxDp: Float, dyDp: Float, elapsedMs: Long, maxDistDp: Float, maxDurationMs: Int): Boolean {
    if (elapsedMs < 0L || elapsedMs > maxDurationMs.toLong()) return false
    return hypot(dxDp.toDouble(), dyDp.toDouble()).toFloat() <= max(1f, maxDistDp)
  }

  /** Evaluates whether two sequential taps form a DoubleTap within spacing & time bounds. */
  fun isValidDoubleTap(
    firstUpMs: Long,
    secondDownMs: Long,
    dxBetweenTapsDp: Float,
    dyBetweenTapsDp: Float,
    maxDelayMs: Int = 260,
    maxSlopDp: Float = 36f,
  ): Boolean {
    val gap = secondDownMs - firstUpMs
    if (gap < 0L || gap > maxDelayMs.toLong()) return false
    return hypot(dxBetweenTapsDp.toDouble(), dyBetweenTapsDp.toDouble()).toFloat() <= maxSlopDp
  }

  fun clampPinchScale(startScale: Float, spanRatio: Float, minScale: Float, maxScale: Float): Float {
    if (!spanRatio.isFinite() || spanRatio <= 0f) return startScale.coerceIn(minScale, maxScale)
    return (startScale * spanRatio).coerceIn(min(minScale, maxScale), max(minScale, maxScale))
  }
}

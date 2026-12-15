package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Pure, deterministic rules for UI-thread scroll-driven motion (`ScrollDrive`).
 * Zero Android dependencies so host JVM tests (`ScrollRulesCheck`) verify exact
 * interpolation, premultiplied ARGB color blending, sticky pinning, hide-on-scroll
 * hysteresis, and threshold de-bouncing across adversarial scroll traces.
 */
object ScrollRules {
  const val EXTRAP_CLAMP = 0
  const val EXTRAP_EXTEND = 1
  const val EXTRAP_IDENTITY = 2

  const val AXIS_Y = 0
  const val AXIS_X = 1

  const val KIND_INTERPOLATE = 0
  const val KIND_STICKY = 1
  const val KIND_HIDE = 2
  const val KIND_THRESHOLD = 3
  const val KIND_COLOR = 4

  const val PROP_OPACITY = 0
  const val PROP_TX = 1
  const val PROP_TY = 2
  const val PROP_SX = 3
  const val PROP_SY = 4
  const val PROP_ROT = 5
  const val PROP_BG = 6
  const val PROP_RADIUS = 7
  const val PROP_BORDER_COLOR = 8

  const val MASK_OPACITY = 1 shl 0
  const val MASK_TX = 1 shl 1
  const val MASK_TY = 1 shl 2
  const val MASK_SX = 1 shl 3
  const val MASK_SY = 1 shl 4
  const val MASK_ROT = 1 shl 5
  const val MASK_BG = 1 shl 6
  const val MASK_RADIUS = 1 shl 7
  const val MASK_BORDER_COLOR = 1 shl 8
  const val MASK_TRANSFORM = MASK_TX or MASK_TY or MASK_SX or MASK_SY or MASK_ROT

  /** Hard upper bounds (TigerStyle): prevents unbounded per-frame work or early queues. */
  const val MAX_STOPS = 32
  const val MAX_BINDINGS_PER_SCROLL = 64
  const val MAX_EARLY_REGISTRATIONS = 64

  /**
   * Piecewise-linear interpolation of [x] over monotonically non-decreasing [inputs] (`0 until count`)
   * into [outputs]. Honors [extrapLeft] / [extrapRight] (`EXTRAP_CLAMP`, `EXTRAP_EXTEND`, `EXTRAP_IDENTITY`).
   * Degenerate zero-width segments return the right-side output cleanly (never NaN/Inf).
   */
  fun interpolate(
    x: Float,
    inputs: FloatArray,
    outputs: FloatArray,
    count: Int,
    extrapLeft: Int = EXTRAP_CLAMP,
    extrapRight: Int = EXTRAP_CLAMP,
  ): Float {
    if (count <= 0 || inputs.size < count || outputs.size < count || x.isNaN()) return 0f
    if (count == 1) return when {
      x < inputs[0] && extrapLeft == EXTRAP_IDENTITY -> x
      x > inputs[0] && extrapRight == EXTRAP_IDENTITY -> x
      else -> outputs[0]
    }
    val firstIn = inputs[0]
    if (x <= firstIn) {
      if (x == firstIn || extrapLeft == EXTRAP_CLAMP) return outputs[0]
      if (extrapLeft == EXTRAP_IDENTITY) return x
      val span = inputs[1] - firstIn
      if (span <= 0f) return outputs[0]
      return outputs[0] + ((x - firstIn) / span) * (outputs[1] - outputs[0])
    }
    val lastIdx = count - 1
    val lastIn = inputs[lastIdx]
    if (x >= lastIn) {
      if (x == lastIn || extrapRight == EXTRAP_CLAMP) return outputs[lastIdx]
      if (extrapRight == EXTRAP_IDENTITY) return x
      val span = lastIn - inputs[lastIdx - 1]
      if (span <= 0f) return outputs[lastIdx]
      return outputs[lastIdx] + ((x - lastIn) / span) * (outputs[lastIdx] - outputs[lastIdx - 1])
    }
    // Linear scan is optimal for count <= MAX_STOPS (32): zero allocations, branch-predictable.
    var i = 0
    while (i < lastIdx - 1 && x > inputs[i + 1]) i++
    val x0 = inputs[i]
    val x1 = inputs[i + 1]
    val span = x1 - x0
    if (span <= 0f) return outputs[i + 1]
    val t = ((x - x0) / span).coerceIn(0f, 1f)
    return outputs[i] + (outputs[i + 1] - outputs[i]) * t
  }

  /**
   * Premultiplied-alpha ARGB color blend matching CSS / Web Animations (`keyframes.ts` `sampleSpec`).
   * Transparent-to-red at t=0.5 yields 50%-alpha pure red, not half-grey muddy red.
   */
  fun blendArgb(from: Int, to: Int, tRaw: Float): Int {
    val t = tRaw.coerceIn(0f, 1f)
    if (t <= 0f) return from
    if (t >= 1f) return to
    val a0 = ((from ushr 24) and 0xFF) / 255f
    val a1 = ((to ushr 24) and 0xFF) / 255f
    val a = a0 + (a1 - a0) * t
    if (a <= 1e-6f) return 0
    val r0 = ((from ushr 16) and 0xFF) * a0
    val g0 = ((from ushr 8) and 0xFF) * a0
    val b0 = (from and 0xFF) * a0
    val r1 = ((to ushr 16) and 0xFF) * a1
    val g1 = ((to ushr 8) and 0xFF) * a1
    val b1 = (to and 0xFF) * a1
    val ai = (a * 255f).roundToInt().coerceIn(0, 255)
    val ri = ((r0 + (r1 - r0) * t) / a).roundToInt().coerceIn(0, 255)
    val gi = ((g0 + (g1 - g0) * t) / a).roundToInt().coerceIn(0, 255)
    val bi = ((b0 + (b1 - b0) * t) / a).roundToInt().coerceIn(0, 255)
    return (ai shl 24) or (ri shl 16) or (gi shl 8) or bi
  }

  /** Piecewise ARGB color interpolation over [inputs] and [colors] (always clamped at endpoints). */
  fun interpolateColor(x: Float, inputs: FloatArray, colors: IntArray, count: Int): Int {
    if (count <= 0 || inputs.size < count || colors.size < count) return 0
    if (count == 1 || x.isNaN() || x <= inputs[0]) return colors[0]
    val lastIdx = count - 1
    if (x >= inputs[lastIdx]) return colors[lastIdx]
    var i = 0
    while (i < lastIdx - 1 && x > inputs[i + 1]) i++
    val span = inputs[i + 1] - inputs[i]
    if (span <= 0f) return colors[i + 1]
    return blendArgb(colors[i], colors[i + 1], (x - inputs[i]) / span)
  }

  /**
   * Translation (dp) that keeps a view pinned to its viewport position across `[startDp, endDp]`.
   * When `endDp <= startDp` or `endDp.isNaN()`, pins indefinitely for all `scrollDp >= startDp`.
   */
  fun stickyOffset(scrollDp: Float, startDp: Float, endDp: Float): Float {
    if (scrollDp.isNaN() || startDp.isNaN() || scrollDp <= startDp) return 0f
    if (endDp.isNaN() || endDp <= startDp) return scrollDp - startDp
    return (scrollDp - startDp).coerceAtMost(endDp - startDp)
  }

  /** Mutable state for a continuous hide-on-scroll header or bottom bar with hysteresis dead-zone. */
  class HideState {
    var initialized = false
    var lastScrollDp = 0f
    /** Travel offset in `[0, heightDp]` (0 = fully visible, heightDp = fully hidden). */
    var offsetDp = 0f
    /** Current committed travel direction: +1 hiding (scroll down), -1 revealing (scroll up), 0 neutral. */
    var dir = 0
    /** Opposite-direction travel accumulated while inside the hysteresis dead-zone. */
    var pendingReverseDp = 0f

    fun reset() {
      initialized = false
      lastScrollDp = 0f
      offsetDp = 0f
      dir = 0
      pendingReverseDp = 0f
    }
  }

  /**
   * Advances hide-on-scroll [state] for [scrollDp] and returns signed translateY (dp):
   * negative when [hideUp] is true (top header slides up off-screen), positive when false (bottom bar slides down).
   * Always reveals cleanly when `scrollDp <= 0`.
   */
  fun stepHide(scrollDp: Float, heightDp: Float, thresholdDp: Float, hideUp: Boolean, state: HideState): Float {
    val h = if (heightDp > 0f && !heightDp.isNaN()) heightDp else 0f
    val thresh = if (thresholdDp > 0f && !thresholdDp.isNaN()) thresholdDp else 0f
    if (h == 0f || scrollDp.isNaN()) return 0f
    if (!state.initialized) {
      state.initialized = true
      state.lastScrollDp = scrollDp
      state.offsetDp = 0f
      state.dir = 0
      state.pendingReverseDp = 0f
      return 0f
    }
    if (scrollDp <= 0f) {
      state.lastScrollDp = scrollDp
      state.offsetDp = 0f
      state.dir = -1
      state.pendingReverseDp = 0f
      return 0f
    }
    val delta = scrollDp - state.lastScrollDp
    state.lastScrollDp = scrollDp
    if (delta == 0f) return if (hideUp) -state.offsetDp else state.offsetDp
    val stepDir = if (delta > 0f) 1 else -1
    if (thresh <= 0f || state.dir == 0 || state.dir == stepDir) {
      state.dir = stepDir
      state.pendingReverseDp = 0f
      state.offsetDp = (state.offsetDp + delta).coerceIn(0f, h)
    } else {
      state.pendingReverseDp += abs(delta)
      if (state.pendingReverseDp >= thresh) {
        val overshoot = state.pendingReverseDp - thresh
        state.dir = stepDir
        state.pendingReverseDp = 0f
        state.offsetDp = (state.offsetDp + stepDir * overshoot).coerceIn(0f, h)
      }
    }
    return if (hideUp) -state.offsetDp else state.offsetDp
  }

  /** Mutable state for hysteresis-debounced threshold crossing reports back to JS. */
  class ThresholdState {
    var initialized = false
    var above = false
  }

  /**
   * Checks whether [scrollDp] crossed [thresholdDp] (upward) or `thresholdDp - hysteresisDp` (downward).
   * Returns `1` on rising crossing, `-1` on falling crossing, `0` when unchanged.
   */
  fun stepThreshold(scrollDp: Float, thresholdDp: Float, hysteresisDp: Float, state: ThresholdState): Int {
    if (scrollDp.isNaN() || thresholdDp.isNaN()) return 0
    val hyst = if (hysteresisDp > 0f && !hysteresisDp.isNaN()) hysteresisDp else 0f
    if (!state.initialized) {
      state.initialized = true
      state.above = scrollDp >= thresholdDp
      return if (state.above) 1 else 0
    }
    if (!state.above && scrollDp >= thresholdDp) {
      state.above = true
      return 1
    }
    if (state.above && scrollDp < thresholdDp - hyst) {
      state.above = false
      return -1
    }
    return 0
  }

  /** Validates an input stop array is non-empty, bounded, finite, and monotonically non-decreasing. */
  fun validInputs(inputs: FloatArray, count: Int): Boolean {
    if (count <= 0 || count > MAX_STOPS || inputs.size < count) return false
    var prev = Float.NEGATIVE_INFINITY
    for (i in 0 until count) {
      val v = inputs[i]
      if (!v.isFinite() || v < prev) return false
      prev = v
    }
    return true
  }

  /** Maps a prop id to its bit in [ScrollDriveOverlay.mask]. */
  fun maskForProp(prop: Int): Int = when (prop) {
    PROP_OPACITY -> MASK_OPACITY
    PROP_TX -> MASK_TX
    PROP_TY -> MASK_TY
    PROP_SX -> MASK_SX
    PROP_SY -> MASK_SY
    PROP_ROT -> MASK_ROT
    PROP_BG -> MASK_BG
    PROP_RADIUS -> MASK_RADIUS
    PROP_BORDER_COLOR -> MASK_BORDER_COLOR
    else -> 0
  }
}

/**
 * Per-target composed scroll-driven values (held on `NodeState.scrollOverlay`).
 * Only allocated for views actually driven by a scroll binding; zero overhead on ordinary views.
 * Translation values are stored in **px** (already density-scaled) so `Props.setTransform`
 * composes them cleanly with `NodeState.baseTx/baseTy` and `NodeState.drivenY`.
 */
class ScrollDriveOverlay {
  var mask = 0
  var opacity = 1f
  var txPx = 0f
  var tyPx = 0f
  var sx = 1f
  var sy = 1f
  var rot = 0f
  var bg = 0
  var radiusPx = 0f
  var borderColor = 0

  fun clear() {
    mask = 0
    opacity = 1f
    txPx = 0f
    tyPx = 0f
    sx = 1f
    sy = 1f
    rot = 0f
    bg = 0
    radiusPx = 0f
    borderColor = 0
  }
}

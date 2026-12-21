package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/**
 * Pure deterministic physics & gesture state machine for native [expo.modules.svelteengine.views.EngineSwipeRow].
 * Zero Android imports so `SwipeRowRulesCheck.kt` verifies all invariants and a 2,000-step DST on the host JVM.
 *
 * Two native modes share one UI-thread engine:
 * - [MODE_TRAY]: bidirectional/unidirectional inbox row trays with elastic overshoot, full-swipe arming + hysteresis,
 *   latched open resting states, and sibling auto-close.
 * - [MODE_PULL]: unidirectional chat swipe-to-quote elastic pull that snaps back to 0 on release and triggers
 *   the action when released while armed.
 */
object SwipeRowRules {
  const val MODE_TRAY = 0
  const val MODE_PULL = 1

  const val ROLE_CONTENT = 0
  const val ROLE_LEFT_TRAY = 1
  const val ROLE_RIGHT_TRAY = 2
  const val ROLE_PULL_BADGE = 3

  const val INTERCEPT_WAIT = 0
  const val INTERCEPT_CLAIM = 1
  const val INTERCEPT_REJECT = 2

  const val EVENT_DRAG_START = 0
  const val EVENT_OPEN_LEFT = 1
  const val EVENT_OPEN_RIGHT = 2
  const val EVENT_CLOSED = 3
  const val EVENT_ARM_LEFT = 4
  const val EVENT_ARM_RIGHT = 5
  const val EVENT_DISARM = 6
  const val EVENT_ACTION_LEFT = 7
  const val EVENT_ACTION_RIGHT = 8
  const val EVENT_DRAG_END = 9

  const val OPEN_THRESHOLD_SHARE = 0.45f
  const val FAST_FLICK_DP_S = 1050f
  const val LATCH_FLICK_DP_S = 320f
  const val PULL_RUBBER_FACTOR = 0.34f
  const val ACTIONLESS_RUBBER_FACTOR = 0.16f
  const val ACTIONLESS_CAP_DP = 26f
  const val SPRING_STIFFNESS = 380f
  const val SPRING_DAMPING = 36f
  const val PULL_SPRING_STIFFNESS = 520f
  const val PULL_SPRING_DAMPING = 38f

  data class ReleaseOutcome(
    val targetPx: Float,
    val nextLatchedSide: Int, // -1=right tray open (tx < 0), 0=closed, +1=left tray open (tx > 0)
    val actionSide: Int,      // -1=right action triggered, 0=none, +1=left action triggered
  )

  data class SpringStep(
    val pos: Float,
    val vel: Float,
    val settled: Boolean,
  )

  data class PullBadgeVisual(
    val opacity: Float,
    val scale: Float,
    val nudgePx: Float,
    val rotationDeg: Float,
  )

  /**
   * Decides whether a touch move `(dx, dy)` in px should claim horizontal swipe, reject (yield to vertical list
   * or edge-back slider), or keep waiting inside touch slop.
   */
  fun shouldIntercept(
    dxPx: Float,
    dyPx: Float,
    touchSlopPx: Float,
    failVerticalPx: Float,
    failOppositePx: Float,
    enabled: Boolean,
    mode: Int,
    leftWidthPx: Float,
    rightWidthPx: Float,
    latchedSide: Int,
    pullDir: Int, // -1 = swipe left (LTR reply), +1 = swipe right (RTL reply)
  ): Int {
    if (!enabled) return INTERCEPT_REJECT
    val adx = abs(dxPx)
    val ady = abs(dyPx)
    if (ady >= failVerticalPx && ady >= adx) return INTERCEPT_REJECT

    if (mode == MODE_PULL) {
      val dir = if (pullDir >= 0) 1 else -1
      val toward = dxPx * dir
      if (toward <= -failOppositePx) return INTERCEPT_REJECT
      if (toward >= touchSlopPx && adx > ady * 1.15f) return INTERCEPT_CLAIM
      return INTERCEPT_WAIT
    }

    // MODE_TRAY
    val hasLeft = leftWidthPx > 0.5f
    val hasRight = rightWidthPx > 0.5f
    if (!hasLeft && !hasRight && latchedSide == 0) return INTERCEPT_REJECT

    if (latchedSide == 0) {
      if (hasLeft && !hasRight && dxPx <= -failOppositePx) return INTERCEPT_REJECT
      if (hasRight && !hasLeft && dxPx >= failOppositePx) return INTERCEPT_REJECT
    }
    if (adx >= touchSlopPx && adx > ady * 1.15f) {
      if (latchedSide == 0) {
        if (dxPx > 0f && !hasLeft) return INTERCEPT_REJECT
        if (dxPx < 0f && !hasRight) return INTERCEPT_REJECT
      }
      return INTERCEPT_CLAIM
    }
    return INTERCEPT_WAIT
  }

  /** Maps raw finger translation to visual foreground `translationX` in px. */
  fun dragOffsetPx(
    startPx: Float,
    dxPx: Float,
    mode: Int,
    leftWidthPx: Float,
    rightWidthPx: Float,
    maxDragPx: Float,
    pullDir: Int,
    linearEndPx: Float,
    maxPullPx: Float,
    density: Float,
  ): Float {
    if (mode == MODE_PULL) {
      val dir = if (pullDir >= 0) 1f else -1f
      val rawPull = dxPx * dir
      if (rawPull <= 0f) return 0f
      val lin = max(1f, linearEndPx)
      val cap = max(lin, maxPullPx)
      val visual = if (rawPull <= lin) rawPull else min(cap, lin + (rawPull - lin) * PULL_RUBBER_FACTOR)
      return dir * visual
    }

    val raw = startPx + dxPx
    val cap = max(max(leftWidthPx, rightWidthPx), maxDragPx)
    val actionlessCap = ACTIONLESS_CAP_DP * max(1f, density)
    return when {
      raw > 0f -> {
        if (leftWidthPx <= 0.5f) min(actionlessCap, raw * ACTIONLESS_RUBBER_FACTOR)
        else min(cap, raw)
      }
      raw < 0f -> {
        if (rightWidthPx <= 0.5f) -min(actionlessCap, (-raw) * ACTIONLESS_RUBBER_FACTOR)
        else -min(cap, -raw)
      }
      else -> 0f
    }
  }

  /**
   * Computes next armed side (`-1`, `0`, `+1`) with hysteresis so haptics never chatter at the threshold.
   * For `MODE_PULL`, returns `pullDir` (`-1` or `+1`) when armed, `0` when disarmed.
   */
  fun updateArmState(
    offsetPx: Float,
    prevArmed: Int,
    mode: Int,
    leftWidthPx: Float,
    rightWidthPx: Float,
    armPx: Float,
    hysteresisPx: Float,
    pullDir: Int,
    pullArmPx: Float,
    pullDisarmPx: Float,
  ): Int {
    if (mode == MODE_PULL) {
      val dir = if (pullDir >= 0) 1 else -1
      val mag = offsetPx * dir
      return when {
        mag <= 0f -> 0
        prevArmed == 0 && mag >= pullArmPx -> dir
        prevArmed != 0 && mag < pullDisarmPx -> 0
        else -> prevArmed
      }
    }

    val disarmThreshold = max(0f, armPx - hysteresisPx)
    if (offsetPx > 0f && leftWidthPx > 0.5f && armPx > 0f) {
      if (prevArmed == 1) return if (offsetPx < disarmThreshold) 0 else 1
      return if (offsetPx >= armPx) 1 else 0
    }
    if (offsetPx < 0f && rightWidthPx > 0.5f && armPx > 0f) {
      val mag = -offsetPx
      if (prevArmed == -1) return if (mag < disarmThreshold) 0 else -1
      return if (mag >= armPx) -1 else 0
    }
    return 0
  }

  /** Resolves finger lift / cancel into resting target, latched side, and optional triggered action side. */
  fun resolveRelease(
    offsetPx: Float,
    velocityPxPerSec: Float,
    density: Float,
    mode: Int,
    leftWidthPx: Float,
    rightWidthPx: Float,
    armedSide: Int,
    pullDir: Int,
    cancelled: Boolean,
  ): ReleaseOutcome {
    if (cancelled) return ReleaseOutcome(0f, 0, 0)
    if (mode == MODE_PULL) {
      val dir = if (pullDir >= 0) 1 else -1
      return ReleaseOutcome(0f, 0, if (armedSide != 0) dir else 0)
    }

    // MODE_TRAY: full-swipe armed action takes priority and snaps cleanly closed.
    if (armedSide == 1 && leftWidthPx > 0.5f) return ReleaseOutcome(0f, 0, 1)
    if (armedSide == -1 && rightWidthPx > 0.5f) return ReleaseOutcome(0f, 0, -1)

    val safeD = max(1f, density)
    val fastFlickPx = FAST_FLICK_DP_S * safeD
    val latchFlickPx = LATCH_FLICK_DP_S * safeD

    // Fast flick back toward center closes immediately.
    if (offsetPx > 0f && velocityPxPerSec < -latchFlickPx) return ReleaseOutcome(0f, 0, 0)
    if (offsetPx < 0f && velocityPxPerSec > latchFlickPx) return ReleaseOutcome(0f, 0, 0)

    if (offsetPx > 0f && leftWidthPx > 0.5f) {
      if (velocityPxPerSec > fastFlickPx && offsetPx >= leftWidthPx * 0.75f) {
        return ReleaseOutcome(0f, 0, 1)
      }
      if (offsetPx >= leftWidthPx * OPEN_THRESHOLD_SHARE || velocityPxPerSec > latchFlickPx) {
        return ReleaseOutcome(leftWidthPx, 1, 0)
      }
    }
    if (offsetPx < 0f && rightWidthPx > 0.5f) {
      val mag = -offsetPx
      if (velocityPxPerSec < -fastFlickPx && mag >= rightWidthPx * 0.75f) {
        return ReleaseOutcome(0f, 0, -1)
      }
      if (mag >= rightWidthPx * OPEN_THRESHOLD_SHARE || velocityPxPerSec < -latchFlickPx) {
        return ReleaseOutcome(-rightWidthPx, -1, 0)
      }
    }
    return ReleaseOutcome(0f, 0, 0)
  }

  /**
   * Frame-rate-independent damped spring integration (`dtSec` clamped to `[0, 0.05]`, 4 substeps)
   * converging deterministically to [target] with zero jitter.
   */
  fun stepSpring(
    pos: Float,
    vel: Float,
    target: Float,
    dtSec: Float,
    stiffness: Float = SPRING_STIFFNESS,
    damping: Float = SPRING_DAMPING,
    epsilonPos: Float = 0.35f,
    epsilonVel: Float = 5f,
  ): SpringStep {
    val dt = dtSec.coerceIn(0f, 0.05f)
    if (dt == 0f) {
      val done = abs(pos - target) <= epsilonPos && abs(vel) <= epsilonVel
      return if (done) SpringStep(target, 0f, true) else SpringStep(pos, vel, false)
    }
    val sub = dt / 4f
    var x = pos
    var v = vel
    for (k in 0 until 4) {
      val accel = -stiffness * (x - target) - damping * v
      v += accel * sub
      x += v * sub
    }
    if (abs(x - target) <= epsilonPos && abs(v) <= epsilonVel) {
      return SpringStep(target, 0f, true)
    }
    return SpringStep(x, v, false)
  }

  /** Computes UI-thread pull-to-reply badge transform and opacity. */
  fun pullBadgeVisual(
    offsetPx: Float,
    pullDir: Int,
    pullArmPx: Float,
    maxPullPx: Float,
    density: Float,
    reduceMotion: Boolean,
    armedPopScale: Float,
  ): PullBadgeVisual {
    val dir = if (pullDir >= 0) 1f else -1f
    val mag = offsetPx * dir
    val safeD = max(1f, density)
    if (mag <= safeD) return PullBadgeVisual(0f, 0.55f, 0f, 0f)
    val opStart = 4f * safeD
    val opEnd = 22f * safeD
    val opacity = ((mag - opStart) / max(1f, opEnd - opStart)).coerceIn(0f, 1f)
    if (reduceMotion) return PullBadgeVisual(opacity, 1f, 0f, 0f)
    val armSpan = max(1f, pullArmPx - opStart)
    val armT = ((mag - opStart) / armSpan).coerceIn(0f, 1f)
    val scale = (0.55f + 0.45f * armT) * armedPopScale
    val nudgeT = (mag / max(1f, maxPullPx)).coerceIn(0f, 1f)
    val nudgePx = -dir * (14f * safeD) * (1f - nudgeT)
    val rotDeg = -dir * 18f * (1f - armT)
    return PullBadgeVisual(opacity, scale, nudgePx, rotDeg)
  }

  /** Tray reveal opacity (`0..1`) as foreground slides over [trayWidthPx]. */
  fun trayAlpha(absOffsetPx: Float, trayWidthPx: Float): Float {
    if (trayWidthPx <= 0.5f || absOffsetPx <= 0.5f) return 0f
    return (absOffsetPx / (trayWidthPx * 0.6f)).coerceIn(0f, 1f)
  }

  /** True when a recycled list cell changed identity and must immediately snap closed without animating. */
  fun shouldResetOnKey(prevKey: String?, nextKey: String?): Boolean {
    if (prevKey == null || nextKey == null) return false
    return prevKey != nextKey
  }

  /** Exact analytical exponential decay helper for armed pop bounce (`1.18 -> 1.0`). */
  fun stepPopScale(current: Float, dtSec: Float): Float {
    if (abs(current - 1f) < 0.004f) return 1f
    val dt = dtSec.coerceIn(0f, 0.05f)
    return 1f + (current - 1f) * exp(-18f * dt)
  }
}

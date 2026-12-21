package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure deterministic state machine for native `<List>` `ScrollView` viewport-hold.
 *
 * When a fast fling approaches the edge of the JS-committed row window `[minOffsetPx, maxOffsetPx]`,
 * the native scroll container holds visual scroll advance at the committed boundary for at most
 * [timeoutMs] (default 48 ms / ~3 vsyncs) until the next Fabric commit bumps [generation] and opens
 * the new window. If JS stalls, the bounded fail-safe timeout releases the hold automatically so
 * scrolling can never deadlock.
 *
 * Sentinel values:
 * - `minOffsetPx == UNBOUNDED_MIN` (`Int.MIN_VALUE`): start edge is free (e.g., `first == 0` / header reachable).
 * - `maxOffsetPx == UNBOUNDED_MAX` (`Int.MAX_VALUE`): end edge is free (e.g., `last == count - 1` / footer reachable).
 */
class ViewportHoldState {
  var active: Boolean = false
  var minOffsetPx: Int = UNBOUNDED_MIN
  var maxOffsetPx: Int = UNBOUNDED_MAX
  var generation: Int = 0
  var holdStartedAtMs: Long = UNSET_MS
  var clampedEdge: Int = 0 // -1 clamped at min, +1 clamped at max, 0 unclamped
  var timeoutMs: Long = DEFAULT_TIMEOUT_MS
  var lastWakeAtMs: Long = UNSET_MS

  fun reset() {
    active = false
    minOffsetPx = UNBOUNDED_MIN
    maxOffsetPx = UNBOUNDED_MAX
    generation = 0
    holdStartedAtMs = UNSET_MS
    clampedEdge = 0
    timeoutMs = DEFAULT_TIMEOUT_MS
    lastWakeAtMs = UNSET_MS
  }

  companion object {
    const val UNBOUNDED_MIN = Int.MIN_VALUE
    const val UNBOUNDED_MAX = Int.MAX_VALUE
    const val UNSET_MS = -1L
    const val DEFAULT_TIMEOUT_MS = 48L
    const val MIN_TIMEOUT_MS = 16L
    const val MAX_TIMEOUT_MS = 80L
    const val WAKE_INTERVAL_MS = 16L
  }
}

data class ViewportClampResult(
  val offsetPx: Int,
  val clamped: Boolean,
  val timedOut: Boolean,
  val shouldWakeJs: Boolean,
)

object ViewportHoldRules {
  /**
   * Pure scroll-event throttle gate (`scrollEventThrottle` in ms; `<= 0` or non-finite = unthrottled).
   * Uses a 15 ms floor for 16 ms throttles so 60 Hz frames (16.67 ms ± 1 ms jitter) never skip every
   * other tick, while 90 Hz (11.1 ms) and 120 Hz (8.3 ms) throttle cleanly to ~45-60 Hz.
   */
  fun shouldThrottleScroll(throttleMs: Float, nowMs: Long, lastDispatchMs: Long): Boolean {
    if (!throttleMs.isFinite() || throttleMs <= 0f) return false
    if (lastDispatchMs <= 0L) return false
    val elapsed = nowMs - lastDispatchMs
    if (elapsed < 0L) return false
    val minIntervalMs = if (throttleMs <= 16f) 15L else throttleMs.toLong()
    return elapsed < minIntervalMs
  }

  /** Converts JS dp bound (`< 0` or non-finite encodes unbounded) into a px bound or sentinel. */
  fun minDpToPx(minDp: Float, density: Float): Int {
    if (!minDp.isFinite() || minDp < 0f) return ViewportHoldState.UNBOUNDED_MIN
    return max(0, (minDp * density).toInt())
  }

  fun maxDpToPx(maxDp: Float, density: Float): Int {
    if (!maxDp.isFinite() || maxDp < 0f) return ViewportHoldState.UNBOUNDED_MAX
    return max(0, (maxDp * density).toInt())
  }

  /**
   * Updates committed window bounds in monotonic [generation] order.
   * Stale generations are ignored. Valid updates immediately clear any active hold timer so
   * newly mounted rows resume smooth scrolling on the very next vsync.
   */
  fun updateRange(
    state: ViewportHoldState,
    minPx: Int,
    maxPx: Int,
    generation: Int,
    timeoutMs: Long = ViewportHoldState.DEFAULT_TIMEOUT_MS,
  ): Boolean {
    if (generation < state.generation) return false
    // Reject inverted finite range fail-closed (disarm hold rather than trapping scroll).
    if (minPx != ViewportHoldState.UNBOUNDED_MIN && maxPx != ViewportHoldState.UNBOUNDED_MAX && minPx > maxPx) {
      state.active = false
      state.holdStartedAtMs = ViewportHoldState.UNSET_MS
      state.generation = generation
      return false
    }
    val prevMin = state.minOffsetPx
    val prevMax = state.maxOffsetPx
    val widenedClampedEdge = when (state.clampedEdge) {
      -1 -> minPx < prevMin
      1 -> maxPx > prevMax
      else -> true
    }
    state.generation = generation
    state.minOffsetPx = minPx
    state.maxOffsetPx = maxPx
    state.timeoutMs = timeoutMs.coerceIn(ViewportHoldState.MIN_TIMEOUT_MS, ViewportHoldState.MAX_TIMEOUT_MS)
    if (widenedClampedEdge) {
      state.holdStartedAtMs = ViewportHoldState.UNSET_MS
      state.clampedEdge = 0
    }
    state.active = minPx != ViewportHoldState.UNBOUNDED_MIN || maxPx != ViewportHoldState.UNBOUNDED_MAX
    return true
  }

  /** Disarms hold (used on programmatic `scrollTo`, `scrollToEnd`, unmount, or `ViewPool` recycle). */
  fun clear(state: ViewportHoldState) {
    state.active = false
    state.holdStartedAtMs = ViewportHoldState.UNSET_MS
    state.clampedEdge = 0
    state.lastWakeAtMs = ViewportHoldState.UNSET_MS
  }

  /**
   * Shifts finite committed window bounds by [deltaPx] during an atomic prepend `adjustScrollOffset`
   * while preserving `UNBOUNDED_MIN` / `UNBOUNDED_MAX` sentinels and clearing any in-progress clamp timer.
   */
  fun shiftBounds(state: ViewportHoldState, deltaPx: Int) {
    if (!state.active || deltaPx == 0) return
    if (state.minOffsetPx != ViewportHoldState.UNBOUNDED_MIN) {
      state.minOffsetPx = max(0, state.minOffsetPx + deltaPx)
    }
    if (state.maxOffsetPx != ViewportHoldState.UNBOUNDED_MAX) {
      state.maxOffsetPx = max(0, state.maxOffsetPx + deltaPx)
    }
    state.holdStartedAtMs = ViewportHoldState.UNSET_MS
    state.clampedEdge = 0
  }

  /**
   * Recovers signed fling velocity (px/s) from Android `OverScroller.getCurrVelocity()` (which is
   * unsigned magnitude) and its travel vector `[startPos -> finalPos]`. Returns 0 when finished,
   * non-finite, or stationary.
   */
  fun signedScrollerVelocity(currVelocity: Float, startPos: Int, finalPos: Int): Int {
    if (!currVelocity.isFinite() || currVelocity <= 0f || startPos == finalPos) return 0
    val mag = abs(currVelocity).roundToInt()
    if (mag == 0) return 0
    return if (finalPos > startPos) mag else -mag
  }

  /**
   * Bounds the first post-hold fling step so wall-clock `OverScroller` drift accumulated while
   * `ViewportHold` clamped `mScrollY` (`mScroller.currY - mScrollY`) cannot teleport across
   * most of the viewport in one frame on release or timeout.
   */
  fun capPostHoldStep(rawDeltaPx: Int, viewportPx: Int): Int {
    if (rawDeltaPx == 0 || viewportPx <= 0) return rawDeltaPx
    val limit = max(1, viewportPx / 4)
    if (abs(rawDeltaPx) <= limit) return rawDeltaPx
    return if (rawDeltaPx > 0) limit else -limit
  }

  /**
   * Evaluates one scroll step from [currentPx] aiming for [desiredPx] at monotonic clock [nowMs].
   * - Inside `[minOffsetPx, maxOffsetPx]`: passes through untouched with zero latency.
   * - Past an unpopulated boundary: clamps strictly monotonically (never moving opposite the scroll
   *   direction when already past a boundary after a timeout or content shrink) up to [state.timeoutMs]
   *   and requests a rate-limited edge-wake event so JS advances `[first, last]` without deadlocking.
   * - Past [state.timeoutMs]: releases the hold cleanly so scrolling never freezes.
   */
  fun evaluateStep(
    state: ViewportHoldState,
    desiredPx: Int,
    nowMs: Long,
    currentPx: Int = Int.MIN_VALUE,
  ): ViewportClampResult {
    if (!state.active) return ViewportClampResult(desiredPx, clamped = false, timedOut = false, shouldWakeJs = false)
    val lo = state.minOffsetPx
    val hi = state.maxOffsetPx
    val bounded = min(hi, max(lo, desiredPx))
    if (bounded == desiredPx) {
      state.holdStartedAtMs = ViewportHoldState.UNSET_MS
      state.clampedEdge = 0
      return ViewportClampResult(desiredPx, clamped = false, timedOut = false, shouldWakeJs = false)
    }
    val edge = if (desiredPx < lo) -1 else 1
    // Never yank backwards opposite the scroll delta when currentPx is already past the stale boundary
    // (e.g. after a 48 ms fail-safe release or variable-height content shrinkage); pass through and wake JS.
    if (currentPx != Int.MIN_VALUE && ((edge == 1 && currentPx > hi) || (edge == -1 && currentPx < lo))) {
      val wake = state.lastWakeAtMs == ViewportHoldState.UNSET_MS || nowMs - state.lastWakeAtMs >= ViewportHoldState.WAKE_INTERVAL_MS
      if (wake) state.lastWakeAtMs = nowMs
      return ViewportClampResult(desiredPx, clamped = false, timedOut = false, shouldWakeJs = wake)
    }
    if (state.holdStartedAtMs == ViewportHoldState.UNSET_MS) {
      state.holdStartedAtMs = nowMs
      state.clampedEdge = edge
      val wake = state.lastWakeAtMs == ViewportHoldState.UNSET_MS || nowMs - state.lastWakeAtMs >= ViewportHoldState.WAKE_INTERVAL_MS
      if (wake) state.lastWakeAtMs = nowMs
      return ViewportClampResult(bounded, clamped = true, timedOut = false, shouldWakeJs = wake)
    }
    if (nowMs - state.holdStartedAtMs >= state.timeoutMs) {
      // Bounded fail-safe release: disarm until next JS commit pushes fresh bounds.
      state.active = false
      state.holdStartedAtMs = ViewportHoldState.UNSET_MS
      state.clampedEdge = 0
      return ViewportClampResult(desiredPx, clamped = false, timedOut = true, shouldWakeJs = true)
    }
    state.clampedEdge = edge
    val wake = state.lastWakeAtMs == ViewportHoldState.UNSET_MS || nowMs - state.lastWakeAtMs >= ViewportHoldState.WAKE_INTERVAL_MS
    if (wake) state.lastWakeAtMs = nowMs
    return ViewportClampResult(bounded, clamped = true, timedOut = false, shouldWakeJs = wake)
  }
}

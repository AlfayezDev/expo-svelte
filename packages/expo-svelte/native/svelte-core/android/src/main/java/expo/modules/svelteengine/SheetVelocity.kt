package expo.modules.svelteengine

import kotlin.math.min

/**
 * Fixed-capacity ring buffer that estimates vertical sheet release velocity (px/s, positive downwards)
 * over the trailing [VELOCITY_WINDOW_MS] ms window regardless of OS `MotionEvent` batching.
 *
 * Capacity is [CAPACITY] (64 slots): retains >250 ms at 240 Hz touch sampling so dense streams never
 * evict stationary samples still inside the 100 ms velocity window. Pure Kotlin for host JVM tests.
 */
class SheetVelocity {
  private val times = LongArray(CAPACITY)
  private val ys = FloatArray(CAPACITY)
  private var count = 0

  fun clear() {
    count = 0
  }

  /** Appends one `(timeMs, yPx)` sample; ignores non-monotonic timestamps older than the previous sample. */
  fun add(timeMs: Long, yPx: Float) {
    if (count > 0) {
      val prev = (count - 1) and MASK
      if (timeMs < times[prev]) return
      // Identical timestamp from duplicate delivery overwrites rather than consuming an extra slot.
      if (timeMs == times[prev]) {
        ys[prev] = yPx
        return
      }
    }
    val idx = count and MASK
    times[idx] = timeMs
    ys[idx] = yPx
    count++
  }

  /**
   * Vertical velocity over the last [VELOCITY_WINDOW_MS] ms in px/s (positive downwards).
   * When [nowMs] is provided and the newest sample is older than [VELOCITY_WINDOW_MS] (e.g. a second
   * finger held stationary after the drag pointer lifted), returns 0 instead of stale velocity.
   */
  fun velocityPxPerSec(nowMs: Long = Long.MIN_VALUE): Float {
    if (count < 2) return 0f
    val n = min(count, CAPACITY)
    val last = (count - 1) and MASK
    val lastTime = times[last]
    if (nowMs != Long.MIN_VALUE && nowMs - lastTime > VELOCITY_WINDOW_MS) return 0f
    var first = last
    for (k in 1 until n) {
      val idx = (count - 1 - k) and MASK
      if (lastTime - times[idx] > VELOCITY_WINDOW_MS) break
      first = idx
    }
    val dt = lastTime - times[first]
    return if (dt <= 0L) 0f else (ys[last] - ys[first]) / dt * 1000f
  }

  companion object {
    const val CAPACITY = 64
    private const val MASK = CAPACITY - 1
    const val VELOCITY_WINDOW_MS = 100L
  }
}

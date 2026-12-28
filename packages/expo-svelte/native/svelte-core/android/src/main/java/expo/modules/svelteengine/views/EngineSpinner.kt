package expo.modules.svelteengine.views

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.os.SystemClock
import android.util.TypedValue
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import expo.modules.svelteengine.ViewProps
import kotlin.math.min
import kotlin.math.pow

/**
 * Pure-Canvas Material spinner (`AndroidProgressBar`).
 *
 * Why NOT `android.widget.ProgressBar`: inflating Samsung One UI / AOSP `ProgressBar` parses 5 XML
 * `AnimatedVectorDrawable` resources + `AnimatorInflater` path animations on cold start (~86 ms total CPU:
 * 64 ms on `svelte-view-warm` + 22 ms on the UI thread during the first mount, proven by `simpleperf` on
 * Galaxy A16). Drawing the Material arc directly on `Canvas` constructs in <0.1 ms, allocates zero XML
 * drawables, and ticks `Choreographer` strictly while attached, visible, and actively animating (0 Hz idle).
 */
class EngineSpinner(context: Context, val styleCode: Int) : View(context), EngineNode {
  override val node = NodeState()

  private var animating = true
  private var determinate = false
  private var progressFraction = 0f
  private var color = resolveDefaultColor(context)
  private var startTimeMs = SystemClock.uptimeMillis()
  private var tickerPosted = false

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
  }
  private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.FILL
  }
  private val arcBounds = RectF()

  private val frameCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      tickerPosted = false
      if (shouldTick()) {
        invalidate()
        scheduleTick()
      }
    }
  }

  init {
    ViewWarmup.spinnerBuilt()
  }

  /** Resets tint, mode, and animation state so the view can be reused via [ViewPool]. */
  fun clearForReuse() {
    stopTick()
    animating = true
    determinate = false
    progressFraction = 0f
    color = resolveDefaultColor(context)
    startTimeMs = SystemClock.uptimeMillis()
  }

  fun apply(v: ViewProps) {
    color = if (v.hasSpinnerColor) v.spinnerColor else resolveDefaultColor(context)
    animating = v.animating
    determinate = !v.indeterminate && v.spinnerStyle == STYLE_HORIZONTAL
    progressFraction = if (v.progress.isFinite()) v.progress.coerceIn(0f, 1f) else 0f
    syncTicker()
    invalidate()
  }

  private fun shouldTick(): Boolean {
    if (!animating || determinate || !isAttachedToWindow || !isShown) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ValueAnimator.areAnimatorsEnabled()) return false
    return true
  }

  private fun scheduleTick() {
    if (tickerPosted) return
    tickerPosted = true
    Choreographer.getInstance().postFrameCallback(frameCallback)
  }

  private fun stopTick() {
    if (!tickerPosted) return
    tickerPosted = false
    Choreographer.getInstance().removeFrameCallback(frameCallback)
  }

  private fun syncTicker() {
    if (shouldTick()) scheduleTick() else stopTick()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    startTimeMs = SystemClock.uptimeMillis()
    syncTicker()
  }

  override fun onDetachedFromWindow() {
    stopTick()
    super.onDetachedFromWindow()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    syncTicker()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    syncTicker()
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = "android.widget.ProgressBar"
    if (determinate) {
      info.rangeInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        AccessibilityNodeInfo.RangeInfo(
          AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_PERCENT,
          0f,
          100f,
          progressFraction * 100f,
        )
      } else {
        @Suppress("DEPRECATION")
        AccessibilityNodeInfo.RangeInfo.obtain(
          AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_PERCENT,
          0f,
          100f,
          progressFraction * 100f,
        )
      }
    }
  }

  /**
   * A node that listens for `click` is clickable for accessibility services ([expo.modules.svelteengine.A11y.setClickable]), and `View.onTouchEvent` performs the click when the
   * finger lifts: JavaScript would hear `click` after the press its touch has already made ([EngineRoot] hands it every touch). The touch is consumed as a clickable view
   * consumes it (a scroll ancestor can still take the gesture over) and nothing more; a click comes from a service.
   */
  override fun onTouchEvent(event: MotionEvent): Boolean = isClickable

  override fun onDraw(canvas: Canvas) {
    // `animating = false` hides the indicator (React Native: ProgressBarContainerView).
    if (!animating) return
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return

    if (determinate) {
      drawHorizontalBar(canvas, w, h)
      return
    }

    val size = min(w, h)
    val stroke = (size * STROKE_RATIO).coerceAtLeast(MIN_STROKE_PX)
    val inset = stroke * 0.5f + size * INSET_RATIO
    val left = (w - size) * 0.5f + inset
    val top = (h - size) * 0.5f + inset
    val right = (w + size) * 0.5f - inset
    val bottom = (h + size) * 0.5f - inset
    if (right <= left || bottom <= top) return

    arcBounds.set(left, top, right, bottom)
    paint.color = color
    paint.strokeWidth = stroke

    val animEnabled = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()
    val startDeg: Float
    val sweepDeg: Float
    if (!animEnabled) {
      startDeg = -90f
      sweepDeg = STATIC_SWEEP_DEG
    } else {
      val elapsed = (SystemClock.uptimeMillis() - startTimeMs).coerceAtLeast(0L)
      val cycle = (elapsed % SWEEP_CYCLE_MS).toFloat() / SWEEP_CYCLE_MS.toFloat()
      val baseRot = ((elapsed % ROTATION_CYCLE_MS).toFloat() / ROTATION_CYCLE_MS.toFloat()) * 360f
      // Classic Material indeterminate trim: head expands during first half, tail catches up during second half.
      val head = if (cycle < 0.5f) fastOutSlowIn(cycle * 2f) else 1f
      val tail = if (cycle > 0.5f) fastOutSlowIn((cycle - 0.5f) * 2f) else 0f
      val rawSweep = (head - tail) * MAX_SWEEP_DEG
      sweepDeg = rawSweep.coerceAtLeast(MIN_SWEEP_DEG)
      startDeg = -90f + baseRot + tail * MAX_SWEEP_DEG
    }
    canvas.drawArc(arcBounds, startDeg, sweepDeg, false, paint)
  }

  private fun drawHorizontalBar(canvas: Canvas, w: Float, h: Float) {
    val barH = min(h, (resources.displayMetrics.density * 4f).coerceAtLeast(2f))
    val top = (h - barH) * 0.5f
    val bottom = top + barH
    val radius = barH * 0.5f
    trackPaint.color = (color and 0x00FFFFFF) or 0x3D000000
    arcBounds.set(0f, top, w, bottom)
    canvas.drawRoundRect(arcBounds, radius, radius, trackPaint)

    val fillW = w * progressFraction
    if (fillW > 0f) {
      trackPaint.color = color
      if (layoutDirection == LAYOUT_DIRECTION_RTL) {
        arcBounds.set(w - fillW, top, w, bottom)
      } else {
        arcBounds.set(0f, top, fillW, bottom)
      }
      canvas.drawRoundRect(arcBounds, radius, radius, trackPaint)
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
  }

  companion object {
    private const val STYLE_HORIZONTAL = 3
    private const val SWEEP_CYCLE_MS = 1333L
    private const val ROTATION_CYCLE_MS = 2000L
    private const val MIN_SWEEP_DEG = 24f
    private const val MAX_SWEEP_DEG = 270f
    private const val STATIC_SWEEP_DEG = 240f
    private const val STROKE_RATIO = 0.105f
    private const val INSET_RATIO = 0.08f
    private const val MIN_STROKE_PX = 2f
    private const val FALLBACK_COLOR = 0xFF2196F3.toInt()

    @Volatile private var cachedAccentColor = 0

    private fun resolveDefaultColor(context: Context): Int {
      val cached = cachedAccentColor
      if (cached != 0) return cached
      val tv = TypedValue()
      val resolved = if (context.theme.resolveAttribute(android.R.attr.colorAccent, tv, true) && tv.type in TypedValue.TYPE_FIRST_COLOR_INT..TypedValue.TYPE_LAST_COLOR_INT) {
        tv.data
      } else {
        FALLBACK_COLOR
      }
      cachedAccentColor = resolved
      return resolved
    }

    /** Smooth cubic ease-in-out approximating Material's `FastOutSlowInInterpolator` with zero allocations. */
    private fun fastOutSlowIn(t: Float): Float {
      val x = t.coerceIn(0f, 1f)
      return if (x < 0.5f) 4f * x * x * x else 1f - (-2f * x + 2f).pow(3) * 0.5f
    }
  }
}

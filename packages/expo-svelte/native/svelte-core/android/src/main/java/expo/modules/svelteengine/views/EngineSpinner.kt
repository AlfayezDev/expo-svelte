package expo.modules.svelteengine.views

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.PorterDuff
import android.view.MotionEvent
import android.widget.ProgressBar
import expo.modules.svelteengine.ViewProps

/**
 * ActivityIndicator on a framework [ProgressBar] (component "AndroidProgressBar"). The style (Small,
 * Normal, Large, ...) picks the platform drawable and is fixed at creation like React Native's
 * ProgressBarContainerView; the frame comes from Yoga, which measured that same style.
 */
@Suppress("DEPRECATION")
class EngineSpinner(context: Context, val styleCode: Int) : ProgressBar(context, null, styleAttr(styleCode)), EngineNode {
  override val node = NodeState()
  private var animating = true
  private var determinate = false

  init {
    isIndeterminate = true
    ViewWarmup.spinnerBuilt()
  }

  /** Resets tint and mode so the framework `ProgressBar` can be reused via [ViewPool] without re-inflating OEM vector animators (~17 ms). */
  fun clearForReuse() {
    indeterminateTintList = null
    progressTintList = null
    animating = true
    determinate = false
    if (!isIndeterminate) isIndeterminate = true
  }

  fun apply(v: ViewProps) {
    if (v.hasSpinnerColor) {
      val tint = ColorStateList.valueOf(v.spinnerColor)
      indeterminateTintList = tint
      indeterminateTintMode = PorterDuff.Mode.SRC_IN
      progressTintList = tint
    } else {
      indeterminateTintList = null
      progressTintList = null
    }
    animating = v.animating
    determinate = !v.indeterminate && v.spinnerStyle == 3
    if (determinate) {
      isIndeterminate = false
      progress = (v.progress * max).toInt()
    } else if (!isIndeterminate) {
      isIndeterminate = true
    }
    invalidate()
  }

  /**
   * A node that listens for `click` is clickable for accessibility services ([expo.modules.svelteengine.A11y.setClickable]), and `View.onTouchEvent` performs the click when the
   * finger lifts: JavaScript would hear `click` after the press its touch has already made ([EngineRoot] hands it every touch). The touch is consumed as a clickable view
   * consumes it (a scroll ancestor can still take the gesture over) and nothing more; a click comes from a service.
   */
  override fun onTouchEvent(event: MotionEvent): Boolean = isClickable

  override fun onDraw(canvas: Canvas) {
    // `animating = false` hides the indicator (React Native: ProgressBarContainerView).
    if (animating) super.onDraw(canvas)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(node.w, node.h)
  }

  companion object {
    fun styleAttr(code: Int): Int = when (code) {
      1 -> android.R.attr.progressBarStyleSmall
      2 -> android.R.attr.progressBarStyleLarge
      3 -> android.R.attr.progressBarStyleHorizontal
      4 -> android.R.attr.progressBarStyleInverse
      5 -> android.R.attr.progressBarStyleSmallInverse
      6 -> android.R.attr.progressBarStyleLargeInverse
      else -> android.R.attr.progressBarStyle
    }
  }
}

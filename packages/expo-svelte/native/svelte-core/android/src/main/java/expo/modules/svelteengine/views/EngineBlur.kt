package expo.modules.svelteengine.views

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Build
import android.view.View
import android.view.ViewTreeObserver
import expo.modules.svelteappearance.isNight
import expo.modules.svelteblur.Backdrop
import expo.modules.svelteblur.BackdropCanvas
import expo.modules.svelteblur.BlurHost
import expo.modules.svelteblur.BlurRules
import expo.modules.svelteengine.ViewProps

/**
 * First-class Direct Svelte Engine backdrop blur container (`Kind.Blur = 22`).
 * Reuses [Backdrop] and [BlurRules] directly inside [EngineView] so children mount natively with zero Fabric wrapper.
 */
class EngineBlur(context: Context) : EngineView(context), BlurHost {
  override val blurView: View
    get() = this
  override val blurIntensity: Double
    get() = intensity

  private var intensity: Double = BlurRules.DEFAULT_INTENSITY
  private var tint: String = BlurRules.DEFAULT_TINT

  override var snapshotting = false
  override var reached = false

  private val backdrop: Backdrop? = if (Build.VERSION.SDK_INT >= BlurRules.MIN_BLUR_SDK) Backdrop(this) else null
  private val overlayPaint = Paint()
  private var observer: ViewTreeObserver? = null
  private val preDraw = ViewTreeObserver.OnPreDrawListener {
    backdrop?.update()
    true
  }

  fun apply(v: ViewProps) {
    val nextIntensity = BlurRules.intensity(v.blurIntensity.toDouble())
    val nextTint = v.blurTint ?: BlurRules.DEFAULT_TINT
    if (nextIntensity == intensity && nextTint == tint) return
    intensity = nextIntensity
    tint = nextTint
    invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (backdrop != null && observer == null) {
      observer = viewTreeObserver.also { it.addOnPreDrawListener(preDraw) }
    }
    invalidate()
  }

  fun trimMemory() {
    backdrop?.release()
  }

  override fun onDetachedFromWindow() {
    observer?.let { if (it.isAlive) it.removeOnPreDrawListener(preDraw) }
    observer = null
    backdrop?.release()
    super.onDetachedFromWindow()
  }

  override fun onConfigurationChanged(newConfig: Configuration?) {
    super.onConfigurationChanged(newConfig)
    invalidate()
  }

  override fun dispatchDraw(canvas: Canvas) {
    if (snapshotting) {
      reached = true
      (canvas as? BackdropCanvas)?.stop()
      return
    }
    super.dispatchDraw(canvas)
  }

  override fun drawBeforeChildren(canvas: Canvas) {
    val blurred = backdrop?.draw(canvas) == true
    val color = BlurRules.overlayColor(tint, intensity, isNight(resources), blurred)
    if (color != 0) {
      overlayPaint.color = color
      canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), overlayPaint)
    }
  }
}

package expo.modules.svelteengine

import android.graphics.BlendMode
import android.graphics.BlendModeColorFilter
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.view.View
import androidx.annotation.RequiresApi
import expo.modules.svelteengine.views.EngineScreen
import expo.modules.svelteengine.views.NodeState
import kotlin.math.cos
import kotlin.math.sin

/**
 * Applies CSS `filter` chains (StyleWire record 143) onto Android engine views, matching React Native's
 * `FilterHelper` W3C Filter Effects 1.0 math (RenderEffect on API 31+, ColorMatrixColorFilter fallback on older APIs).
 * Views without filters pay a single null reference check with zero allocations.
 */
internal object FilterStyle {
  private const val SIGMA_TO_RADIUS_RATIO = 0.57735f

  private fun clearLegacyLayer(view: View, st: NodeState) {
    if (st.filterLayerPaint == null) return
    st.filterLayerPaint = null
    if (view !is EngineScreen) {
      val hw = (st.viewFlags and VIEW_FLAG_HARDWARE_TEXTURE) != 0
      view.setLayerType(if (hw) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE, null)
    }
  }

  fun apply(view: View, st: NodeState, filters: IntArray?) {
    val prev = st.appliedFilters
    if (prev == null && filters == null) return
    if (prev != null && filters != null && prev.contentEquals(filters)) return
    st.appliedFilters = filters
    if (filters == null || filters.isEmpty()) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        view.setRenderEffect(null)
      }
      clearLegacyLayer(view, st)
      return
    }
    val density = view.resources.displayMetrics.density
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      view.setRenderEffect(buildRenderEffect(filters, density))
      return
    }
    if (view is EngineScreen) return
    // Pre-API 31 fallback: compose color-matrix filters onto a hardware layer paint when no blur/dropShadow is present.
    val cm = buildColorMatrixOnly(filters)
    if (cm != null) {
      val paint = (st.filterLayerPaint ?: Paint().also { st.filterLayerPaint = it })
      paint.colorFilter = ColorMatrixColorFilter(cm)
      view.setLayerType(View.LAYER_TYPE_HARDWARE, paint)
    } else {
      clearLegacyLayer(view, st)
    }
  }

  private fun sigmaToRadius(sigmaDp: Float, density: Float): Float {
    val pxSigma = sigmaDp * density
    return if (pxSigma > 0.5f) (pxSigma - 0.5f) / SIGMA_TO_RADIUS_RATIO else 0f
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun buildRenderEffect(filters: IntArray, density: Float): RenderEffect? {
    var chain: RenderEffect? = null
    val count = filters.size / StyleRecords.FILTER_INTS
    for (k in 0 until count) {
      val base = k * StyleRecords.FILTER_INTS
      val op = filters[base]
      val a = Float.fromBits(filters[base + 1])
      val b = Float.fromBits(filters[base + 2])
      val c = Float.fromBits(filters[base + 3])
      val color = filters[base + 4]
      chain = when (op) {
        StyleRecords.FILTER_BLUR -> {
          val radius = sigmaToRadius(a, density)
          if (radius <= 0f) chain
          else if (chain == null) RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.DECAL)
          else RenderEffect.createBlurEffect(radius, radius, chain, Shader.TileMode.DECAL)
        }
        StyleRecords.FILTER_DROP_SHADOW -> {
          val ox = a * density
          val oy = b * density
          val radius = sigmaToRadius(c, density)
          val identity = if (chain == null) RenderEffect.createOffsetEffect(0f, 0f) else RenderEffect.createOffsetEffect(0f, 0f, chain)
          val offset = if (chain == null) RenderEffect.createOffsetEffect(ox, oy) else RenderEffect.createOffsetEffect(ox, oy, chain)
          val colored = RenderEffect.createColorFilterEffect(BlendModeColorFilter(color, BlendMode.SRC_IN), offset)
          val shadow = if (radius > 0f) RenderEffect.createBlurEffect(radius, radius, colored, Shader.TileMode.DECAL) else colored
          RenderEffect.createBlendModeEffect(shadow, identity, BlendMode.SRC_OVER)
        }
        else -> {
          val matrix = colorMatrixFor(op, a)
          if (matrix == null) chain
          else if (chain == null) RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(matrix))
          else RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(matrix), chain)
        }
      }
    }
    return chain
  }

  private fun buildColorMatrixOnly(filters: IntArray): ColorMatrix? {
    val result = ColorMatrix()
    var any = false
    val count = filters.size / StyleRecords.FILTER_INTS
    for (k in 0 until count) {
      val base = k * StyleRecords.FILTER_INTS
      val op = filters[base]
      if (op == StyleRecords.FILTER_BLUR || op == StyleRecords.FILTER_DROP_SHADOW) return null
      val m = colorMatrixFor(op, Float.fromBits(filters[base + 1])) ?: continue
      result.preConcat(m)
      any = true
    }
    return if (any) result else null
  }

  private fun colorMatrixFor(op: Int, amount: Float): ColorMatrix? = when (op) {
    StyleRecords.FILTER_BRIGHTNESS -> ColorMatrix().apply { setScale(amount, amount, amount, 1f) }
    StyleRecords.FILTER_OPACITY -> ColorMatrix().apply { setScale(1f, 1f, 1f, amount) }
    StyleRecords.FILTER_SATURATE -> ColorMatrix().apply { setSaturation(amount) }
    StyleRecords.FILTER_CONTRAST -> {
      val intercept = 255f * (-(amount / 2f) + 0.5f)
      ColorMatrix(floatArrayOf(
        amount, 0f, 0f, 0f, intercept,
        0f, amount, 0f, 0f, intercept,
        0f, 0f, amount, 0f, intercept,
        0f, 0f, 0f, 1f, 0f,
      ))
    }
    StyleRecords.FILTER_GRAYSCALE -> {
      val inv = 1f - amount
      ColorMatrix(floatArrayOf(
        0.2126f + 0.7874f * inv, 0.7152f - 0.7152f * inv, 0.0722f - 0.0722f * inv, 0f, 0f,
        0.2126f - 0.2126f * inv, 0.7152f + 0.2848f * inv, 0.0722f - 0.0722f * inv, 0f, 0f,
        0.2126f - 0.2126f * inv, 0.7152f - 0.7152f * inv, 0.0722f + 0.9278f * inv, 0f, 0f,
        0f, 0f, 0f, 1f, 0f,
      ))
    }
    StyleRecords.FILTER_SEPIA -> {
      val inv = 1f - amount
      ColorMatrix(floatArrayOf(
        0.393f + 0.607f * inv, 0.769f - 0.769f * inv, 0.189f - 0.189f * inv, 0f, 0f,
        0.349f - 0.349f * inv, 0.686f + 0.314f * inv, 0.168f - 0.168f * inv, 0f, 0f,
        0.272f - 0.272f * inv, 0.534f - 0.534f * inv, 0.131f + 0.869f * inv, 0f, 0f,
        0f, 0f, 0f, 1f, 0f,
      ))
    }
    StyleRecords.FILTER_HUE_ROTATE -> {
      val rad = Math.toRadians(amount.toDouble())
      val c = cos(rad).toFloat()
      val s = sin(rad).toFloat()
      ColorMatrix(floatArrayOf(
        0.213f + 0.787f * c - 0.213f * s, 0.715f - 0.715f * c - 0.715f * s, 0.072f - 0.072f * c + 0.928f * s, 0f, 0f,
        0.213f - 0.213f * c + 0.143f * s, 0.715f + 0.285f * c + 0.140f * s, 0.072f - 0.072f * c - 0.283f * s, 0f, 0f,
        0.213f - 0.213f * c - 0.787f * s, 0.715f - 0.715f * c + 0.715f * s, 0.072f + 0.928f * c + 0.072f * s, 0f, 0f,
        0f, 0f, 0f, 1f, 0f,
      ))
    }
    StyleRecords.FILTER_INVERT -> {
      val slope = 1f - 2f * amount
      val intercept = amount * 255f
      ColorMatrix(floatArrayOf(
        slope, 0f, 0f, 0f, intercept,
        0f, slope, 0f, 0f, intercept,
        0f, 0f, slope, 0f, intercept,
        0f, 0f, 0f, 1f, 0f,
      ))
    }
    else -> null
  }
}

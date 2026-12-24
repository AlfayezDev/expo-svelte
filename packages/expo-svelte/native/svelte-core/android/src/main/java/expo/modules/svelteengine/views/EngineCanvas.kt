package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.max
import kotlin.math.min

/**
 * First-class Direct Engine native 2D Canvas/Path primitive (`Kind.Canvas = 24`).
 *
 * Replaces Fabric/SVG chart trees with a single hardware-accelerated view driven by a flat binary
 * command list (`StylePropId.CanvasCommands = 93`) plus UI-thread `MotionGraph` scrub & reveal
 * properties (`PROP_CANVAS_SCRUB_X = 20`, `PROP_CANVAS_PROGRESS = 21`).
 *
 * Zero heap allocations inside [onDraw]: paths, paints, and linear gradient shaders are built once
 * on command commit and reused across all 90/120 Hz frames.
 */
class EngineCanvas(context: Context) : EngineView(context) {
  companion object {
    const val OP_BEGIN_PATH = 1
    const val OP_MOVE_TO = 2
    const val OP_LINE_TO = 3
    const val OP_CUBIC_TO = 4
    const val OP_CLOSE_PATH = 5
    const val OP_FILL_SOLID = 6
    const val OP_FILL_LINEAR_GRADIENT = 7
    const val OP_STROKE = 8
    const val OP_RECT = 9
    const val OP_CIRCLE = 10
    const val OP_SCRUB_SERIES = 11
  }

  private sealed class DrawCmd {
    class FillSolid(val path: Path, val color: Int) : DrawCmd()
    class FillGradient(val path: Path, val shader: LinearGradient) : DrawCmd()
    class Stroke(val path: Path, val color: Int, val widthPx: Float, val roundCapJoin: Boolean) : DrawCmd()
    class RectCmd(val x: Float, val y: Float, val w: Float, val h: Float, val rx: Float, val color: Int, val stroke: Boolean) : DrawCmd()
    class CircleCmd(val cx: Float, val cy: Float, val r: Float, val color: Int, val stroke: Boolean, val strokeWidthPx: Float) : DrawCmd()
  }

  private class ScrubSeries(
    val xsPx: FloatArray,
    val ysPx: FloatArray,
    val lineColor: Int,
    val dotColor: Int,
    val dotRadiusPx: Float,
    val strokeWidthPx: Float,
  )

  private val density = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
  private val commands = ArrayList<DrawCmd>(16)
  private val scrubSeriesList = ArrayList<ScrubSeries>(4)

  // Reusable Paints and scratch RectF — strictly zero allocations during onDraw().
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val scrubLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val scrubDotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val scrubHaloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
  private val rectScratch = RectF()

  // UI-thread MotionGraph state (`< 0f` = no scrub active; `progress >= 1f` = full reveal).
  private var motionScrubX = -1f
  private var motionProgress = 1f

  init {
    setWillNotDraw(false)
  }

  fun applyCommands(ops: IntArray, floats: FloatArray) {
    commands.clear()
    scrubSeriesList.clear()
    val d = density
    var currentPath = Path()
    var oi = 0
    var fi = 0
    val oLen = ops.size
    val fLen = floats.size

    while (oi < oLen) {
      when (ops[oi++]) {
        OP_BEGIN_PATH -> currentPath = Path()
        OP_MOVE_TO -> {
          if (fi + 2 > fLen) break
          currentPath.moveTo(floats[fi] * d, floats[fi + 1] * d)
          fi += 2
        }
        OP_LINE_TO -> {
          if (fi + 2 > fLen) break
          currentPath.lineTo(floats[fi] * d, floats[fi + 1] * d)
          fi += 2
        }
        OP_CUBIC_TO -> {
          if (fi + 6 > fLen) break
          currentPath.cubicTo(
            floats[fi] * d,
            floats[fi + 1] * d,
            floats[fi + 2] * d,
            floats[fi + 3] * d,
            floats[fi + 4] * d,
            floats[fi + 5] * d,
          )
          fi += 6
        }
        OP_CLOSE_PATH -> currentPath.close()
        OP_FILL_SOLID -> {
          if (oi + 1 > oLen) break
          val argb = ops[oi++]
          commands.add(DrawCmd.FillSolid(Path(currentPath), argb))
        }
        OP_FILL_LINEAR_GRADIENT -> {
          if (oi + 2 > oLen || fi + 4 > fLen) break
          val startArgb = ops[oi++]
          val endArgb = ops[oi++]
          val shader = LinearGradient(
            floats[fi] * d,
            floats[fi + 1] * d,
            floats[fi + 2] * d,
            floats[fi + 3] * d,
            startArgb,
            endArgb,
            Shader.TileMode.CLAMP,
          )
          fi += 4
          commands.add(DrawCmd.FillGradient(Path(currentPath), shader))
        }
        OP_STROKE -> {
          if (oi + 2 > oLen || fi + 1 > fLen) break
          val argb = ops[oi++]
          val capJoin = ops[oi++]
          val sw = max(0.5f, floats[fi++] * d)
          commands.add(DrawCmd.Stroke(Path(currentPath), argb, sw, (capJoin and 1) != 0))
        }
        OP_RECT -> {
          if (oi + 2 > oLen || fi + 5 > fLen) break
          val argb = ops[oi++]
          val mode = ops[oi++]
          commands.add(
            DrawCmd.RectCmd(
              floats[fi] * d,
              floats[fi + 1] * d,
              floats[fi + 2] * d,
              floats[fi + 3] * d,
              floats[fi + 4] * d,
              argb,
              mode != 0,
            ),
          )
          fi += 5
        }
        OP_CIRCLE -> {
          if (oi + 2 > oLen || fi + 4 > fLen) break
          val argb = ops[oi++]
          val mode = ops[oi++]
          commands.add(
            DrawCmd.CircleCmd(
              floats[fi] * d,
              floats[fi + 1] * d,
              floats[fi + 2] * d,
              argb,
              mode != 0,
              max(0.5f, floats[fi + 3] * d),
            ),
          )
          fi += 4
        }
        OP_SCRUB_SERIES -> {
          if (oi + 3 > oLen || fi + 2 > fLen) break
          val count = ops[oi++]
          val lineArgb = ops[oi++]
          val dotArgb = ops[oi++]
          val dotR = max(2f, floats[fi++] * d)
          val lineW = max(1f, floats[fi++] * d)
          if (count <= 0 || count > (fLen - fi) / 2) break
          val xs = FloatArray(count)
          val ys = FloatArray(count)
          for (k in 0 until count) {
            xs[k] = floats[fi++] * d
            ys[k] = floats[fi++] * d
          }
          scrubSeriesList.add(ScrubSeries(xs, ys, lineArgb, dotArgb, dotR, lineW))
        }
        else -> break
      }
    }
    invalidate()
  }

  /** Called directly on UI thread by [MotionGraph] (`PROP_CANVAS_SCRUB_X`). Normalized `[0..1]`; `< 0` hides crosshair. */
  fun setMotionScrubX(normX: Float) {
    val clamped = if (normX < 0f || !normX.isFinite()) -1f else normX.coerceIn(0f, 1f)
    if (clamped != motionScrubX) {
      motionScrubX = clamped
      invalidate()
    }
  }

  /** Called directly on UI thread by [MotionGraph] (`PROP_CANVAS_PROGRESS`). Normalized `[0..1]` horizontal reveal. */
  fun setMotionProgress(progress: Float) {
    val clamped = if (!progress.isFinite()) 1f else progress.coerceIn(0f, 1f)
    if (clamped != motionProgress) {
      motionProgress = clamped
      invalidate()
    }
  }

  fun resetMotionOverrides() {
    if (motionScrubX != -1f || motionProgress != 1f) {
      motionScrubX = -1f
      motionProgress = 1f
      invalidate()
    }
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (commands.isEmpty() && scrubSeriesList.isEmpty()) return

    val clipProgress = motionProgress < 0.999f
    var saved = -1
    if (clipProgress) {
      saved = canvas.save()
      canvas.clipRect(0f, 0f, width * motionProgress, height.toFloat())
    }

    for (i in 0 until commands.size) {
      when (val c = commands[i]) {
        is DrawCmd.FillSolid -> {
          fillPaint.shader = null
          fillPaint.color = c.color
          canvas.drawPath(c.path, fillPaint)
        }
        is DrawCmd.FillGradient -> {
          fillPaint.shader = c.shader
          fillPaint.color = 0xFFFFFFFF.toInt()
          canvas.drawPath(c.path, fillPaint)
        }
        is DrawCmd.Stroke -> {
          strokePaint.color = c.color
          strokePaint.strokeWidth = c.widthPx
          strokePaint.strokeCap = if (c.roundCapJoin) Paint.Cap.ROUND else Paint.Cap.BUTT
          strokePaint.strokeJoin = if (c.roundCapJoin) Paint.Join.ROUND else Paint.Join.MITER
          canvas.drawPath(c.path, strokePaint)
        }
        is DrawCmd.RectCmd -> {
          rectScratch.set(c.x, c.y, c.x + c.w, c.y + c.h)
          val p = if (c.stroke) {
            strokePaint.color = c.color
            strokePaint.strokeWidth = density
            strokePaint
          } else {
            fillPaint.shader = null
            fillPaint.color = c.color
            fillPaint
          }
          if (c.rx > 0f) canvas.drawRoundRect(rectScratch, c.rx, c.rx, p) else canvas.drawRect(rectScratch, p)
        }
        is DrawCmd.CircleCmd -> {
          val p = if (c.stroke) {
            strokePaint.color = c.color
            strokePaint.strokeWidth = c.strokeWidthPx
            strokePaint
          } else {
            fillPaint.shader = null
            fillPaint.color = c.color
            fillPaint
          }
          canvas.drawCircle(c.cx, c.cy, c.r, p)
        }
      }
    }

    if (saved >= 0) canvas.restoreToCount(saved)

    // Render 90/120 Hz UI-thread crosshair & active dots across all registered scrub series.
    if (motionScrubX >= 0f && scrubSeriesList.isNotEmpty()) {
      var drewLine = false
      for (sIdx in 0 until scrubSeriesList.size) {
        val s = scrubSeriesList[sIdx]
        val n = s.xsPx.size
        if (n == 0) continue
        val minX = s.xsPx[0]
        val maxX = s.xsPx[n - 1]
        val targetX = minX + (maxX - minX) * motionScrubX
        val targetY = sampleSeriesY(s.xsPx, s.ysPx, targetX)
        if (!drewLine) {
          scrubLinePaint.color = s.lineColor
          scrubLinePaint.strokeWidth = s.strokeWidthPx
          canvas.drawLine(targetX, 0f, targetX, height.toFloat(), scrubLinePaint)
          drewLine = true
        }
        scrubHaloPaint.color = (s.dotColor and 0x00FFFFFF) or 0x33000000
        canvas.drawCircle(targetX, targetY, s.dotRadiusPx * 2.1f, scrubHaloPaint)
        scrubDotPaint.color = s.dotColor
        canvas.drawCircle(targetX, targetY, s.dotRadiusPx, scrubDotPaint)
      }
    }
  }

  private fun sampleSeriesY(xs: FloatArray, ys: FloatArray, targetX: Float): Float {
    val n = xs.size
    if (n == 1 || targetX <= xs[0]) return ys[0]
    if (targetX >= xs[n - 1]) return ys[n - 1]
    var lo = 0
    var hi = n - 1
    while (hi - lo > 1) {
      val mid = (lo + hi) ushr 1
      if (xs[mid] <= targetX) lo = mid else hi = mid
    }
    val span = xs[hi] - xs[lo]
    if (span <= 1e-4f) return ys[lo]
    val frac = min(1f, max(0f, (targetX - xs[lo]) / span))
    return ys[lo] + (ys[hi] - ys[lo]) * frac
  }
}

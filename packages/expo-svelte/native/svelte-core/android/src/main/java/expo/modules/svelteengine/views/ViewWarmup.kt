package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.HardwareRenderer
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RenderNode
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Log
import androidx.annotation.RequiresApi
import expo.modules.svelteengine.Affinity
import expo.modules.svelteengine.TextLayouts
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Off-main-thread cold-start preparation (`TextLayouts` bundled font discovery + one-time post-first-mount
 * HWUI transition pipeline shader warm-up).
 *
 * Note: [EngineSpinner] is a pure-Canvas `View` (no framework `ProgressBar` XML / AnimatedVectorDrawable
 * inflation), so `ViewWarmup` no longer spends ~64 ms inflating OEM vector drawables on boot.
 */
object ViewWarmup {
  private const val PIPELINE_WARM_DELAY_MS = 350L
  private val pipelineWarmed = AtomicBoolean(false)

  /**
   * Call from the Activity's `onCreate`. Preloads bundled TTF/OTF typefaces on the little cores so the JS thread
   * and big-core boot path never stall on asset directory scanning.
   */
  @JvmStatic fun begin(activity: Context) {
    val context = activity.applicationContext
    Thread({
      try {
        Affinity.keepOffBigCores()
        // Preload bundled TTF/OTF typefaces off the JS thread before `SvelteEngineModule.install()` constructs `MountingManager`.
        TextLayouts.init(context.assets)
      } catch (error: Throwable) {
        Log.w("SvelteEngine", "ViewWarmup: failed to preload bundled typefaces", error)
      }
    }, "svelte-view-warm").apply { isDaemon = true }.start()
  }

  /** Memory-pressure hook (no-op now that [EngineSpinner] holds no framework drawable states). */
  internal fun trimMemory() {}

  /** Retained for [EngineSpinner] call-site parity (pure-Canvas spinner needs no drawable pin release). */
  internal fun spinnerBuilt() {}

  /** `BootBoost.release`: schedules the one-time RenderThread shader warm-up after the first frame settles. */
  internal fun firstMountStarted() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !pipelineWarmed.getAndSet(true)) {
      Handler(Looper.getMainLooper()).postDelayed({ warmTransitionPipeline() }, PIPELINE_WARM_DELAY_MS)
    }
  }

  /**
   * One-time-per-process post-first-mount idle warmup of Android's singleton RenderThread/Skia/Mali shaders used by
   * the first screen-push frame (`drawSurface` fills, `IconButton` anti-aliased `Path`, `BoxDrawable` rounded rect,
   * `TitleView` `StaticLayout` text, and nested compositing `RenderNode`), tearing down all temporary GPU resources
   * immediately in `finally` (#111).
   */
  @RequiresApi(Build.VERSION_CODES.Q)
  private fun warmTransitionPipeline() {
    var reader: ImageReader? = null
    var renderer: HardwareRenderer? = null
    var rootNode: RenderNode? = null
    var childNode: RenderNode? = null
    try {
      reader = ImageReader.newInstance(32, 32, PixelFormat.RGBA_8888, 1)
      renderer = HardwareRenderer()
      rootNode = RenderNode("svelte-push-warm")
      childNode = RenderNode("svelte-push-warm-layer")

      rootNode.setPosition(0, 0, 32, 32)
      childNode.setPosition(0, 0, 24, 24)
      childNode.setUseCompositingLayer(true, null)

      val childCanvas = childNode.beginRecording(24, 24)
      try {
        val childPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        childPaint.color = 0xFFFFFFFF.toInt()
        childCanvas.drawRect(0f, 0f, 24f, 24f, childPaint)
      } finally {
        childNode.endRecording()
      }

      val canvas = rootNode.beginRecording(32, 32)
      try {
        val rectPaint = Paint()
        rectPaint.color = 0xFF1C1B1F.toInt()
        canvas.drawRect(0f, 0f, 32f, 32f, rectPaint)
        rectPaint.color = 0x803B82F6.toInt()
        canvas.drawRect(0f, 0f, 16f, 32f, rectPaint)

        val pathPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        val arrow = Path().apply {
          moveTo(18f, 6f)
          lineTo(10f, 14f)
          lineTo(18f, 22f)
        }
        pathPaint.style = Paint.Style.FILL
        pathPaint.color = 0xFFFFFFFF.toInt()
        canvas.drawPath(arrow, pathPaint)
        pathPaint.style = Paint.Style.STROKE
        pathPaint.strokeWidth = 2f
        canvas.drawPath(arrow, pathPaint)
        canvas.drawCircle(16f, 16f, 10f, pathPaint)

        val roundRect = RectF(2f, 2f, 30f, 30f)
        canvas.save()
        val clipPath = Path().apply { addRoundRect(roundRect, 6f, 6f, Path.Direction.CW) }
        canvas.clipPath(clipPath)
        canvas.drawRoundRect(roundRect, 6f, 6f, pathPaint)
        val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
          color = 0xFFFFFFFF.toInt()
          textSize = 12f
        }
        StaticLayout.Builder.obtain("Aa", 0, 2, textPaint, 28).build().draw(canvas)
        canvas.restore()

        canvas.drawRenderNode(childNode)
      } finally {
        rootNode.endRecording()
      }

      renderer.setSurface(reader.surface)
      renderer.setContentRoot(rootNode)
      renderer.createRenderRequest().setWaitForPresent(false).syncAndDraw()
    } catch (error: Throwable) {
      Log.w("SvelteEngine", "ViewWarmup: warmTransitionPipeline failed", error)
    } finally {
      try { childNode?.discardDisplayList() } catch (_: Throwable) {}
      try { rootNode?.discardDisplayList() } catch (_: Throwable) {}
      try { renderer?.destroy() } catch (_: Throwable) {}
      try { reader?.close() } catch (_: Throwable) {}
    }
  }
}

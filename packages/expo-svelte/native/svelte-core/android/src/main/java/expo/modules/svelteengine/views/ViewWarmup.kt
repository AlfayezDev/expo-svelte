package expo.modules.svelteengine.views

import android.content.Context
import android.graphics.HardwareRenderer
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.drawable.Drawable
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
 * Builds the view the first screen of the app creates, once, on a thread of its own while the JavaScript thread is still starting.
 *
 * Why: the first transaction of the app creates an [EngineSpinner] (the loading indicator). A framework `ProgressBar` of Samsung's
 * One UI inflates its five indeterminate drawables when it is constructed (`sem_progress_bar_indeterminate_{xsmall..xlarge}`, each an
 * animated vector with its animators): about 23 ms of the 30 ms the main thread spends on that transaction, which is on the way to
 * the first frame (Perfetto, Galaxy A16). The parsed drawables are cached by the `Resources` and the theme of the context that
 * inflated them, so the first instance built anywhere with that context makes the later ones cheap. The main thread is idle from the
 * end of the Activity's start-up until the first transaction arrives (the JavaScript thread needs about 100 ms more), so the
 * instance is built then.
 *
 * The cache holds its entries by weak reference, so the instance is kept (in [held]) until the first real one exists: a collection in
 * between would drop the entries and the warm-up with them. [spinnerBuilt] (called by [EngineSpinner]) lets go of it; [firstMountStarted]
 * does so [HOLD_MS] after the first mount began, for a first screen that has no indicator.
 */
object ViewWarmup {
  private const val HOLD_MS = 3000L
  private const val PIPELINE_WARM_DELAY_MS = 350L

  /** True on the warm-up thread while it builds, so that its own instance is not taken for the first real one. */
  private val warming = ThreadLocal<Boolean>()
  @Volatile private var held: EngineSpinner? = null
  /** Lightweight `Drawable.ConstantState` pins for default/small/large spinners so `Resources.mDrawableCache` keeps them warm without retaining a `View` or `Context`. */
  @Volatile private var warmedSpinnerStates: Array<Drawable.ConstantState?>? = null
  @Volatile private var mounted = false
  private val pipelineWarmed = AtomicBoolean(false)

  /**
   * Call from the Activity's `onCreate`. The engine's views are built with a context that wraps the Application's
   * (`MountingManager.viewContext`), and the drawable cache is keyed by the theme the context carries, so the indicator is built
   * with the Application's theme, not the Activity's: with the Activity's, the first screen found nothing cached. The thread is a plain
   * one at the creator's priority (`THREAD_PRIORITY_BACKGROUND` is a lower scheduling group, not just other cores), held to the little cores
   * ([Affinity.keepOffBigCores]): the first mount comes about 150 ms after this, the work takes twice as long there and is done in time,
   * and on the big cores it competed with the pool thread and the JavaScript thread, which the start pins to the two of them.
   */
  @JvmStatic fun begin(activity: Context) {
    val context = activity.applicationContext
    Thread({
      warming.set(true)
      try {
        Affinity.keepOffBigCores()
        // Preload bundled TTF/OTF typefaces off the JS thread before `SvelteEngineModule.install()` constructs `MountingManager`.
        TextLayouts.init(context.assets)
        val states = arrayOfNulls<Drawable.ConstantState>(3)
        // Warm default (0), small (1), and large (2) spinners off the main thread so pagination/load-more
        // indicators never stall a fling frame on Samsung One UI animated vector XML inflation (~18 ms).
        var firstView: EngineSpinner? = null
        for (styleCode in 0..2) {
          val v = EngineSpinner(context, styleCode)
          if (styleCode == 0) firstView = v
          states[styleCode] = v.indeterminateDrawable?.constantState
        }
        warmedSpinnerStates = states
        if (!mounted) held = firstView
      } catch (error: Throwable) {
        Log.w("SvelteEngine", "ViewWarmup: could not build the indicator ahead of the first screen", error)
      } finally {
        warming.set(false)
      }
    }, "svelte-view-warm").apply { isDaemon = true }.start()
  }

  /** Drops pinned spinner drawable states under OS memory pressure. */
  internal fun trimMemory() {
    held = null
    warmedSpinnerStates = null
  }

  /** An [EngineSpinner] was constructed. The first one that is not the warm-up's is the first screen's: the cache has what it needs, [held] goes. */
  internal fun spinnerBuilt() {
    if (warming.get() == true) return
    mounted = true
    held = null
  }

  /** `BootBoost.release`: the first transaction is being applied. A first screen with no indicator would keep [held] for good otherwise. */
  internal fun firstMountStarted() {
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ held = null }, HOLD_MS)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !pipelineWarmed.getAndSet(true)) {
      main.postDelayed({ warmTransitionPipeline() }, PIPELINE_WARM_DELAY_MS)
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

package expo.modules.svelteengine

import android.content.Context
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import com.facebook.react.bridge.ReactApplicationContext
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineRoot
import expo.modules.svelteengine.views.HitTest

/**
 * Optional marker implemented by foreign host containers supplied by `@expo-svelte/foreign`.
 * Keeps `svelte-core` completely free of React Native Fabric UIManager classes.
 */
interface ForeignSlotView : EngineNode {
  val content: View?
  fun passesTouchesToParent(): Boolean
}

/** Optional bridge registered at runtime by `@expo-svelte/foreign` when an app mounts third-party Fabric views. */
interface ForeignSlotBridge {
  fun createSlotView(context: Context): View
  fun install(reactContext: ReactApplicationContext)
  fun uninstall()
  fun created(tag: Int, view: View)
  fun dropped(tag: Int, view: View)
  fun bindSlot(slotTag: Int, foreignRootTag: Int)
  fun tryAdoptBound(slotTag: Int)
  fun prepareUnmount(slotTag: Int)
  fun onVisibilityChanged(tag: Int, visibility: Int) {}
  fun viewFor(tag: Int): View?
  fun stats(collect: Boolean): Map<String, Any?>
}

object ForeignSlotRegistry {
  @Volatile
  var factory: (() -> ForeignSlotBridge)? = null

  fun createOrNull(): ForeignSlotBridge? {
    factory?.let { return it.invoke() }
    return try {
      val cls = Class.forName("expo.modules.svelteengine.ForeignViews")
      val ctor = cls.getDeclaredConstructor()
      val bridge = ctor.newInstance() as ForeignSlotBridge
      factory = { ctor.newInstance() as ForeignSlotBridge }
      bridge
    } catch (_: ReflectiveOperationException) {
      null
    } catch (_: LinkageError) {
      null
    }
  }
}

/** Synthetic tap/drag helpers for QA lab tests on [EngineRoot]. */
object LabTouch {
  private const val TAP_HOLD_MS = 80L

  fun tap(root: EngineRoot, xDp: Float, yDp: Float) {
    val density = root.resources.displayMetrics.density
    val x = xDp * density
    val y = yDp * density
    val down = SystemClock.uptimeMillis()
    val target = HitTest.find(root, x, y)
    Log.i(
      "SvelteEngine",
      "tap ($xDp, $yDp) dp: hit ${target?.javaClass?.simpleName ?: "nothing"}, engine tag ${(target as? EngineNode)?.node?.tag ?: 0}${describe(target)}",
    )
    send(root, down, down, MotionEvent.ACTION_DOWN, x, y)
    root.postDelayed({ send(root, down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y) }, TAP_HOLD_MS)
  }

  fun drag(root: EngineRoot, fromX: Float, fromY: Float, toX: Float, toY: Float, durationMs: Long, steps: Int) {
    val density = root.resources.displayMetrics.density
    val down = SystemClock.uptimeMillis()
    val target = HitTest.find(root, fromX * density, fromY * density)
    Log.i(
      "SvelteEngine",
      "drag from ($fromX, $fromY) dp: hit ${target?.javaClass?.simpleName ?: "nothing"}, engine tag ${(target as? EngineNode)?.node?.tag ?: 0}${describe(target)}",
    )
    send(root, down, down, MotionEvent.ACTION_DOWN, fromX * density, fromY * density)
    val count = steps.coerceAtLeast(1)
    for (i in 1..count) {
      val fraction = i / count.toFloat()
      val action = if (i == count) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE
      root.postDelayed(
        {
          send(
            root,
            down,
            SystemClock.uptimeMillis(),
            action,
            (fromX + (toX - fromX) * fraction) * density,
            (fromY + (toY - fromY) * fraction) * density,
          )
        },
        durationMs * i / count,
      )
    }
  }

  private fun describe(view: View?, depth: Int = 2): String {
    if (view == null) return ""
    val self = " [${view.javaClass.simpleName} ${view.left},${view.top},${view.right},${view.bottom}${if (view.visibility == View.VISIBLE) "" else " hidden"}"
    if (view !is ViewGroup || depth == 0) return "$self]"
    return self + (0 until view.childCount).joinToString("") { describe(view.getChildAt(it), depth - 1) } + "]"
  }

  private fun send(root: EngineRoot, downTime: Long, eventTime: Long, action: Int, x: Float, y: Float) {
    val event = MotionEvent.obtain(downTime, eventTime, action, x, y, 0)
    event.source = InputDevice.SOURCE_TOUCHSCREEN
    try {
      root.dispatchTouchEvent(event)
    } finally {
      event.recycle()
    }
  }
}

package expo.modules.svelteengine.views

import android.content.Context
import android.view.View
import java.util.concurrent.ConcurrentHashMap

/**
 * Zero-Fabric Direct Native View SPI (`Kind.DirectPlugin = 23`).
 *
 * Allows apps and first-party native modules (maps, charts, video players, Lottie, camera)
 * to mount native Android [View]s directly inside the Expo Svelte Direct Engine tree without
 * React Native Fabric shadow nodes, `ViewManager`, or JSON prop serialization.
 */
interface DirectPluginViewFactory {
  fun create(context: Context): View
  fun applyProps(view: View, ints: IntArray, floats: FloatArray, strings: Array<String>)
  fun applyLayout(view: View, widthPx: Int, heightPx: Int) {}
  fun onVisibilityChanged(view: View, visibility: Int) {}
  fun onDestroy(view: View) {}
}

/** Thread-safe process-wide registry mapping `pluginType` string IDs to Direct native view factories. */
object DirectViewRegistry {
  private val factories = ConcurrentHashMap<String, DirectPluginViewFactory>()

  fun register(typeId: String, factory: DirectPluginViewFactory) {
    if (typeId.isNotEmpty()) factories[typeId] = factory
  }

  fun unregister(typeId: String) {
    factories.remove(typeId)
  }

  fun get(typeId: String): DirectPluginViewFactory? = factories[typeId]
}

/** Direct Engine container hosting a zero-Fabric native plugin view registered in [DirectViewRegistry]. */
class EngineDirectPluginHost(context: Context) : EngineView(context) {
  private var activeType: String? = null
  private var activeFactory: DirectPluginViewFactory? = null
  private var pluginView: View? = null
  private var lastVisibility = 0

  fun applyPluginProps(typeId: String?, ints: IntArray, floats: FloatArray, strings: Array<String>) {
    val wanted = typeId?.takeIf { it.isNotEmpty() }
    if (wanted != activeType || (wanted != null && pluginView == null)) {
      teardownPluginView()
      activeType = null
      if (wanted != null) {
        val factory = DirectViewRegistry.get(wanted)
        if (factory != null) {
          val child = factory.create(context)
          activeType = wanted
          activeFactory = factory
          pluginView = child
          addView(child)
          if (width > 0 || height > 0) {
            child.measure(
              MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
              MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY),
            )
            child.layout(0, 0, width, height)
            factory.applyLayout(child, width, height)
          }
          if (lastVisibility != 0) {
            factory.onVisibilityChanged(child, lastVisibility)
          }
        }
      }
    }
    val v = pluginView ?: return
    activeFactory?.applyProps(v, ints, floats, strings)
  }

  fun notifyVisibility(visibility: Int) {
    lastVisibility = visibility
    val v = pluginView ?: return
    activeFactory?.onVisibilityChanged(v, visibility)
  }

  fun onDestroy() {
    teardownPluginView()
    activeType = null
    lastVisibility = 0
  }

  private fun teardownPluginView() {
    val v = pluginView
    val f = activeFactory
    pluginView = null
    activeFactory = null
    if (v != null) {
      f?.onDestroy(v)
      if (v.parent === this) removeView(v)
    }
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    val v = pluginView ?: return
    val w = (r - l).coerceAtLeast(0)
    val h = (b - t).coerceAtLeast(0)
    v.measure(
      MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY),
    )
    v.layout(0, 0, w, h)
    activeFactory?.applyLayout(v, w, h)
  }
}

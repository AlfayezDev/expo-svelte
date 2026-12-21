package expo.modules.svelteengine

import android.content.Context
import android.util.SparseArray
import android.view.View
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UIManager
import com.facebook.react.bridge.UIManagerListener
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.fabric.FabricUIManager
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import expo.modules.svelteengine.views.EngineForeign

/**
 * Foreign views (SPEC.md, "Foreign views"): views another library owns and React Native's Java mounting creates, such as
 * a WebView, a map or a video player. The C++ delegate keeps their nodes (and everything under them) out of the engine's
 * batches and hands the mutations back to React Native; the engine only holds a frame for each root, an [EngineForeign],
 * and this class puts React Native's view inside that frame.
 *
 * React Native inserts a foreign root into the surface's own root view, which is attached to the window, and then inserts
 * the children into it: a view manager may rely on its view being attached by then (a map starts its lifecycle on attach
 * and adds its markers to what that creates). The engine moves the view into its frame afterwards.
 *
 * React Native mounts on its own schedule, so the view may exist before the engine creates the frame (the mount item ran
 * first) or after it (the usual order: the engine's batch is posted first). The frame asks for the view when it is
 * created, and the ones that did not get it wait for React Native's mount listener, which runs right after each batch of
 * React Native mount items on the main thread, before the next draw: the view is in place in the frame it was created in.
 *
 * Main thread only, except the thread-safe counters of [stats].
 */
@OptIn(UnstableReactNativeAPI::class)
class ForeignViews : UIManagerListener, ForeignSlotBridge {
  // Set on the thread that installs the engine, read on the main thread.
  @Volatile private var fabric: FabricUIManager? = null

  /** Direct Engine slotTag -> Fabric foreign island root tag (`slotTag != foreignRootTag`), thread-safe across JS & Main. */
  private val slotBindings = ConcurrentHashMap<Int, Int>(8)

  /** Direct Engine slots about to be unmounted on Fabric: released back to their holder before `willMountItems` runs. */
  private val pendingReleases = ConcurrentLinkedQueue<Int>()

  /** Every live frame, by React tag. */
  private val live = SparseArray<EngineForeign>(4)

  /** Frames whose view React Native has not created yet. */
  private val waiting = ArrayList<EngineForeign>(2)

  /** The tags of the last [DROPPED_TAGS] frames the engine deleted; React Native must not resolve any of them any more. */
  private val droppedTags = IntArray(DROPPED_TAGS)
  private var droppedNext = 0

  /** The views React Native created for the frames, weakly: a view still here after its node was deleted and a collection is retained. */
  private val adopted = ArrayList<WeakReference<View>>()

  private var created = 0
  private var dropped = 0
  private var adoptedAtCreate = 0
  private var adoptedAtMount = 0

  override fun createSlotView(context: Context): View = EngineForeign(context)

  override fun install(reactContext: ReactApplicationContext) {
    val uiManager = UIManagerHelper.getUIManager(reactContext, UIManagerType.FABRIC) as? FabricUIManager ?: return
    install(uiManager)
  }

  fun install(fabric: FabricUIManager) {
    this.fabric = fabric
    fabric.addUIManagerEventListener(this)
  }

  override fun uninstall() {
    fabric?.removeUIManagerEventListener(this)
    fabric = null
    slotBindings.clear()
    pendingReleases.clear()
    live.clear()
    waiting.clear()
  }

  /** Associates a Direct Engine `EngineSlot` tag with its disjoint Fabric foreign island root tag. Thread-safe. */
  override fun bindSlot(slotTag: Int, foreignRootTag: Int) {
    slotBindings[slotTag] = foreignRootTag
  }

  /** Attempts immediate adoption on the main thread when `bindSlot` arrives after `created(slotTag, frame)`. */
  override fun tryAdoptBound(slotTag: Int) {
    val frame = live.get(slotTag) ?: return
    if (frame.content != null) return
    val view = resolve(slotTag) ?: return
    waiting.remove(frame)
    frame.adopt(view)
    adopted.add(WeakReference(view))
    adoptedAtMount++
  }

  /** Queues a Direct foreign slot to return its adopted view to its Fabric holder before Fabric removes it. Thread-safe. */
  override fun prepareUnmount(slotTag: Int) {
    pendingReleases.add(slotTag)
  }

  fun foreignRootForSlot(slotTag: Int): Int = slotBindings[slotTag] ?: slotTag

  override fun created(tag: Int, view: View) {
    val frame = view as? EngineForeign ?: return
    created(tag, frame)
  }

  override fun dropped(tag: Int, view: View) {
    val frame = view as? EngineForeign ?: return
    dropped(tag, frame)
  }

  private fun recordDropped(foreignTag: Int) {
    if (foreignTag == 0) return
    droppedTags[droppedNext] = foreignTag
    droppedNext = (droppedNext + 1) % DROPPED_TAGS
  }

  private fun drainPendingReleases() {
    while (true) {
      val slotTag = pendingReleases.poll() ?: break
      val foreignRootTag = slotBindings.remove(slotTag)
      val frame = live.get(slotTag)
      if (foreignRootTag != null) recordDropped(foreignRootTag)
      if (frame != null) {
        waiting.remove(frame)
        frame.releaseToOriginalParent()
      }
    }
  }

  /** The engine created the frame of foreign node [tag]. */
  fun created(tag: Int, frame: EngineForeign) {
    created++
    live.put(tag, frame)
    val view = resolve(tag)
    if (view != null) {
      frame.adopt(view)
      adopted.add(WeakReference(view))
      adoptedAtCreate++
    } else {
      waiting.add(frame)
    }
  }

  /** The engine deleted the frame of foreign node [tag]; React Native deletes (and drops) the view on its own. */
  fun dropped(tag: Int, frame: EngineForeign) {
    val foreignRootTag = slotBindings.remove(tag)
    if (foreignRootTag != null) {
      recordDropped(foreignRootTag)
      frame.releaseToOriginalParent()
    } else {
      recordDropped(tag)
      frame.release()
    }
    dropped++
    live.remove(tag)
    waiting.remove(frame)
  }

  /** The view React Native created for [tag] (resolving explicit Direct slot binding when present), or null while it has not. */
  private fun resolve(tag: Int): View? = fabric?.resolveView(foreignRootForSlot(tag))

  /** The view React Native made for foreign node [tag] or for a node inside a foreign view, for the lab's readback ([Inspect]); null for an engine node. */
  override fun viewFor(tag: Int): View? = live.get(tag)?.content ?: resolve(tag)

  override fun didMountItems(uiManager: UIManager) {
    if (waiting.isNotEmpty()) {
      var i = waiting.size - 1
      while (i >= 0) {
        val frame = waiting[i]
        val view = resolve(frame.node.tag)
        if (view != null) {
          frame.adopt(view)
          adopted.add(WeakReference(view))
          adoptedAtMount++
          waiting.removeAt(i)
        }
        i--
      }
    }
    // React Native's updateProps mount items reapply ViewProps (transform, opacity) onto adopted foreign content views;
    // keep the EngineForeign frame as the single owner of those properties before the next draw.
    for (i in 0 until live.size()) live.valueAt(i).resetContentVisuals()
  }

  override fun willDispatchViewUpdates(uiManager: UIManager) {}

  override fun willMountItems(uiManager: UIManager) {
    drainPendingReleases()
  }

  override fun didDispatchMountItems(uiManager: UIManager) {}

  override fun didScheduleMountItems(uiManager: UIManager) {}

  /**
   * Counts for the lab and the soak runner: frames alive, frames still waiting for their view, how each frame got its view,
   * and two leak checks. `registryLeaks` is how many of the last deleted frames' tags React Native's mounting manager
   * still resolves a view for (its own registry of view states: it must be none, whatever the library does with the view
   * object). `reactViews` is how many of the views React Native created for the adopted frames are still reachable: they
   * are held weakly and a full collection runs first when [collect] is set, so a view that survives it after its node was
   * deleted is retained by something (the library, when it is not the engine's registries above).
   */
  override fun stats(collect: Boolean): Map<String, Int> {
    if (collect) {
      Runtime.getRuntime().gc()
      System.runFinalization()
      Runtime.getRuntime().gc()
    }
    adopted.removeAll { it.get() == null }
    var registryLeaks = 0
    for (tag in droppedTags) if (tag != 0 && resolve(tag) != null) registryLeaks++
    return mapOf(
      "frames" to live.size(),
      "registryLeaks" to registryLeaks,
      "waiting" to waiting.size,
      "reactViews" to adopted.size,
      "created" to created,
      "dropped" to dropped,
      "adoptedAtCreate" to adoptedAtCreate,
      "adoptedAtMount" to adoptedAtMount,
    )
  }

  companion object {
    private const val DROPPED_TAGS = 256

    /** Registers this Fabric bridge with `svelte-core`'s [ForeignSlotRegistry]. */
    fun register() {
      ForeignSlotRegistry.factory = { ForeignViews() }
    }
  }
}

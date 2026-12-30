package expo.modules.svelteengine

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Handler
import android.os.Looper
import android.os.Trace
import android.util.Log
import android.view.View
import android.view.ViewGroup
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactMarker
import com.facebook.react.bridge.ReactMarkerConstants
import com.facebook.react.uimanager.ThemedReactContext
import expo.modules.svelteblur.SoftCopies
import expo.modules.svelteengine.core.DirectHandle
import expo.modules.svelteengine.views.DirectReanimatedState
import expo.modules.svelteengine.views.EngineBlur
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineHeader
import expo.modules.svelteengine.views.EngineHeaderSlot
import expo.modules.svelteengine.views.EngineImage
import expo.modules.svelteengine.views.EngineInput
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineModal
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.ModalContent
import expo.modules.svelteengine.views.EngineRoot
import expo.modules.svelteengine.views.EngineScreen
import expo.modules.svelteengine.views.EngineScroll
import expo.modules.svelteengine.views.EngineSheet
import expo.modules.svelteengine.views.EngineStack
import expo.modules.svelteengine.views.EngineSpinner
import expo.modules.svelteengine.views.EngineSwipeRow
import expo.modules.svelteengine.views.EngineSwitch
import expo.modules.svelteengine.views.EngineTab
import expo.modules.svelteengine.views.EngineTabIcon
import expo.modules.svelteengine.views.EngineTabs
import expo.modules.svelteengine.views.ViewWarmup
import expo.modules.svelteengine.views.isRtlApp
import expo.modules.svelteengine.core.DirectHandle.KIND_BLUR
import expo.modules.svelteengine.core.DirectHandle.KIND_CANVAS
import expo.modules.svelteengine.core.DirectHandle.KIND_DIRECT_PLUGIN
import expo.modules.svelteengine.core.DirectHandle.KIND_FOREIGN
import expo.modules.svelteengine.core.DirectHandle.KIND_HEADER
import expo.modules.svelteengine.core.DirectHandle.KIND_HEADER_SLOT
import expo.modules.svelteengine.core.DirectHandle.KIND_IMAGE
import expo.modules.svelteengine.core.DirectHandle.KIND_INPUT
import expo.modules.svelteengine.core.DirectHandle.KIND_LIST
import expo.modules.svelteengine.core.DirectHandle.KIND_MODAL
import expo.modules.svelteengine.core.DirectHandle.KIND_PROGRESS
import expo.modules.svelteengine.core.DirectHandle.KIND_SCREEN
import expo.modules.svelteengine.core.DirectHandle.KIND_SCROLL
import expo.modules.svelteengine.core.DirectHandle.KIND_STACK
import expo.modules.svelteengine.core.DirectHandle.KIND_SWIPE_ROW
import expo.modules.svelteengine.core.DirectHandle.KIND_SWITCH
import expo.modules.svelteengine.core.DirectHandle.KIND_TAB
import expo.modules.svelteengine.core.DirectHandle.KIND_TAB_ICON
import expo.modules.svelteengine.core.DirectHandle.KIND_TABS
import expo.modules.svelteengine.core.DirectHandle.KIND_TEXT
import expo.modules.svelteengine.core.DirectHandle.KIND_TOOLBAR
import expo.modules.svelteengine.core.DirectHandle.KIND_TOOLBAR_ITEM
import expo.modules.svelteengine.core.DirectHandle.OP_CREATE
import expo.modules.svelteengine.core.DirectHandle.OP_DELETE
import expo.modules.svelteengine.core.DirectHandle.OP_END
import expo.modules.svelteengine.core.DirectHandle.OP_INSERT
import expo.modules.svelteengine.core.DirectHandle.OP_REMOVE
import expo.modules.svelteengine.core.DirectHandle.OP_SET_VISIBILITY
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_LAYOUT
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_PROPS
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_STATE
import expo.modules.svelteengine.views.EngineText
import expo.modules.svelteengine.views.EngineCanvas
import expo.modules.svelteengine.views.EngineDirectPluginHost
import expo.modules.svelteengine.views.EngineToolbar
import expo.modules.svelteengine.views.EngineToolbarItem
import expo.modules.svelteengine.views.EngineView
import expo.modules.svelteengine.views.SystemBars
import expo.modules.svelteengine.views.ImageLoader
import expo.modules.svelteengine.views.InputWarmup
import expo.modules.svelteengine.views.Frames
import expo.modules.svelteengine.views.ViewPool
import kotlin.math.roundToInt

private const val SWEEP_DELAY_MS = 500L
private const val POOL_DRAIN_DELAY_MS = 32L
/** A hold of the transaction queue that JavaScript does not end (a thread that stopped between the two commits) ends by itself after this long. */
private const val HOLD_TIMEOUT_MS = 100L
private const val RECLAIM_RING_CAP = 512

/** The changes of the configuration that a view built ahead of time would carry (an input's text size, colours, cursor and direction); rotation and a resize are not among them. */
private const val SPARE_CONFIGURATION = ActivityInfo.CONFIG_FONT_SCALE or ActivityInfo.CONFIG_LOCALE or ActivityInfo.CONFIG_UI_MODE or ActivityInfo.CONFIG_DENSITY or ActivityInfo.CONFIG_LAYOUT_DIRECTION

/** Configuration changes that alter shaping outside `TextLayouts.LayoutKey` (locale font/break rules and API 31+ `CONFIG_FONT_WEIGHT_ADJUSTMENT = 0x10000000`). */
private const val TEXT_CACHE_INVALIDATING_CONFIG = ActivityInfo.CONFIG_LOCALE or 0x10000000

/** Applies C++ mounting batches to the engine view tree. Main thread only. C++ calls into it by name (`onTransaction`), so R8 keeps the class and its name too. */
@DoNotStrip
class MountingManager(private val reactContext: ReactApplicationContext, private val lab: LabSwitches = LabSwitches(engineEnabled = true)) {
  private val appContext = reactContext.applicationContext
  private var seenConfiguration = Configuration(reactContext.resources.configuration)
  private val handler = Handler(Looper.getMainLooper())
  private val boost = MountBoost(handler)
  /** O(1) Direct Engine generational slot table (all engine tags are Direct tags). */
  private var directViews = arrayOfNulls<View>(256)
  private var directTags = IntArray(256)
  private var directCount = 0

  private fun putView(tag: Int, view: View) {
    if (!DirectHandle.isDirectTag(tag)) return
    val slot = DirectHandle.slotOf(tag)
    if (slot >= directViews.size) {
      var next = directViews.size
      while (next <= slot) next = next shl 1
      directViews = directViews.copyOf(next)
      directTags = directTags.copyOf(next)
    }
    if (directViews[slot] == null) directCount++
    directViews[slot] = view
    directTags[slot] = tag
  }

  private fun getView(tag: Int): View? {
    if (!DirectHandle.isDirectTag(tag)) return null
    val slot = DirectHandle.slotOf(tag)
    return if (slot < directViews.size && directTags[slot] == tag) directViews[slot] else null
  }

  private fun removeViewByTag(tag: Int): View? {
    if (!DirectHandle.isDirectTag(tag)) return null
    val slot = DirectHandle.slotOf(tag)
    if (slot >= directViews.size || directTags[slot] != tag) return null
    val view = directViews[slot]
    directViews[slot] = null
    directTags[slot] = 0
    if (view != null) directCount--
    return view
  }
  private val scratch = PropSet()
  private val dirtyTexts = ArrayList<EngineText>()
  private val dirtyLists = ArrayList<EngineList>(4)
  private val dirtyListRows = ArrayList<View>(32)
  private val dirtyLayouts = ArrayList<View>(64)
  private var layoutBatchSeq = 1
  private var native: SvelteEngineNative? = null
  private val pool = ViewPool()

  /** Single coalesced Direct Engine wake signal wired by [SvelteEngineModule] (JS drains typed `DirectEventRing` via JSI). */
  var onDirectWake: (() -> Unit)? = null

  /** Kotlin-confirmed deleted/exited Direct slot indices drained by C++ `DirectEngineJsi` on the JS thread (zero per-slot boxing). */
  private val reclaimLock = Any()
  private var reclaimedRing = IntArray(RECLAIM_RING_CAP)
  private var reclaimedCount = 0
  private var batchReclaimedSlots = IntArray(64)
  private var batchReclaimedCount = 0
  private val heldDirectViews = ArrayList<View>(8)

  private fun enqueueReclaimedSlot(slot: Int) {
    synchronized(reclaimLock) {
      if (reclaimedCount == reclaimedRing.size) {
        reclaimedRing = reclaimedRing.copyOf(reclaimedRing.size shl 1)
      }
      reclaimedRing[reclaimedCount++] = slot
    }
  }

  private fun bufferBatchReclaimedSlot(slot: Int) {
    if (batchReclaimedCount == batchReclaimedSlots.size) {
      batchReclaimedSlots = batchReclaimedSlots.copyOf(batchReclaimedSlots.size shl 1)
    }
    batchReclaimedSlots[batchReclaimedCount++] = slot
  }

  private fun flushBatchReclaimedSlots() {
    val n = batchReclaimedCount
    if (n == 0) return
    batchReclaimedCount = 0
    synchronized(reclaimLock) {
      val needed = reclaimedCount + n
      if (needed > reclaimedRing.size) {
        var newCap = reclaimedRing.size
        while (newCap < needed) newCap = newCap shl 1
        reclaimedRing = reclaimedRing.copyOf(newCap)
      }
      System.arraycopy(batchReclaimedSlots, 0, reclaimedRing, reclaimedCount, n)
      reclaimedCount = needed
    }
  }

  @DoNotStrip
  @Suppress("unused")
  fun onDirectWake() {
    onDirectWake?.invoke()
  }

  @DoNotStrip
  @Suppress("unused")
  fun drainReclaimedDirectSlots(): IntArray {
    synchronized(reclaimLock) {
      if (reclaimedCount == 0) return EMPTY_INT_ARRAY
      val out = reclaimedRing.copyOf(reclaimedCount)
      reclaimedCount = 0
      return out
    }
  }

  /** Optional third-party foreign slot bridge supplied by `@expo-svelte/foreign` when installed. */
  val foreign: ForeignSlotBridge? = ForeignSlotRegistry.createOrNull()

  /** A screen INSERT waiting for the end of its batch (see [flushScreens]). */
  private class PendingScreen(val stack: EngineStack, val screen: EngineScreen, val index: Int)
  private val pendingScreens = ArrayList<PendingScreen>(2)
  /** A detached subtree root INSERT into an already-attached parent, deferred until batch end so children assemble detached (see [flushPendingAttachments]). */
  private class PendingAttachment(val parent: ViewGroup, val child: View, val index: Int)
  private val pendingAttachments = ArrayList<PendingAttachment>(16)
  /** Screens retired (`activityState: !=0 -> 0`) during the batch, flushed after [pendingScreens] so replace/reset pairs outgoing -> incoming. */
  private val pendingExits = ArrayList<EngineScreen>(2)
  private val visibilityWalkStack = ArrayList<View>(32)

  val root: EngineRoot = EngineRoot(reactContext)

  /** What follows the keyboard, frame by frame (SPEC.md, "Keyboard motion"): `Insets` feeds it. */
  val keyboard = KeyboardDrive(::viewFor) {
    // The overlay's bottom edge in the window: the keyboard's heights are what it covers of the overlay, so its top edge is that far above this (the window's own height is the same edge to edge).
    val at = IntArray(2)
    root.getLocationInWindow(at)
    at[1] + root.height
  }

  /** Native UI-thread motion graph (`MotionGraph.kt`, backed by C++20 `MotionGraphCore.h`). */
  val motion = MotionGraph(::viewFor)

  /** Native UI-thread gesture arena (`EngineGestureHost.kt`) integrated into [EngineRoot]. */
  val gestureHost = EngineGestureHost(motion)

  /**
   * The context of every engine view, built when it is first needed (the first batch, which knows the surface, or
   * [enableGestures]). Not the bare Application context: react-native-gesture-handler reads the surface id of an event's view
   * from a `ThemedReactContext` (`UIManagerHelper.getSurfaceId`, otherwise a soft exception per event) and the Activity of its
   * handlers from a `ReactContext` (the window offset of the touch payloads). It wraps the same Application context, so
   * resources, theme and system services are what they were. The surface id inside is read by nobody that matters, so a surface
   * that replaces the first (a recreated Activity) keeps these views.
   */
  private var themed: ThemedReactContext? = null

  private fun viewContext(): Context =
    themed ?: ThemedReactContext(reactContext, reactContext, "SvelteEngine", root.surfaceId).also { themed = it }

  private var configFlushQueued = false
  private var pendingConfigChanges = 0
  private var pendingAppearance = false
  private var pendingSpareRebuild = false
  private val trimWalkStack = ArrayList<View>(32)

  private fun scheduleConfigFlush() {
    if (configFlushQueued) return
    configFlushQueued = true
    handler.post(configFlushRunnable)
  }

  private val configFlushRunnable = Runnable {
    configFlushQueued = false
    val changes = pendingConfigChanges
    val appearance = pendingAppearance
    val rebuildSpare = pendingSpareRebuild
    pendingConfigChanges = 0
    pendingAppearance = false
    pendingSpareRebuild = false
    if (rebuildSpare && lab.inputSpare) {
      EngineInput.discardSpare()
      themed?.let { InputWarmup.stock(it, 0L) }
    }
    if (changes and TEXT_CACHE_INVALIDATING_CONFIG != 0) {
      TextLayouts.clearCache()
      native?.clearTextMeasureCache()
    }
    if (appearance) {
      SystemBars.invalidate(root)
      val cfg = root.resources.configuration
      for (i in 0 until root.childCount) root.getChildAt(i).dispatchConfigurationChanged(cfg)
    }
    val currentConfig = root.resources.configuration
    val w = root.width
    val h = root.height
    if (root.surfaceId > 0 && InsetRules.shouldDispatchSurfaceConfig(w, h, currentConfig.orientation) && !root.isLayoutRequested) {
      val dm = reactContext.resources.displayMetrics
      val d = if (dm.density > 0f) dm.density else 1f
      val fs = currentConfig.fontScale.let { if (it > 0f) it else 1f }
      val rtl = isRtlApp(appContext)
      val wDp = w / d
      val hDp = h / d
      native?.dispatchSurfaceConfig(root.surfaceId, wDp, hDp, d, fs, rtl)
    }
  }

  internal fun trimMemoryNow(level: Int = ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
    pool.clear()
    TextLayouts.clearCache()
    ImageLoader.clearMemoryCache()
    SoftCopies.clear()
    ViewWarmup.trimMemory()
    EngineInput.discardSpare()
    val walk = trimWalkStack
    walk.clear()
    walk.add(root)
    while (walk.isNotEmpty()) {
      val v = walk.removeAt(walk.size - 1)
      if (v is EngineScreen) v.trimMemoryLayers(level)
      if (v is EngineBlur) v.trimMemory()
      if (v is ViewGroup) {
        for (idx in 0 until v.childCount) walk.add(v.getChildAt(idx))
      }
    }
  }

  private val componentCallbacks = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
        handler.post { trimMemoryNow(level) }
      }
    }

    // Font scale, locale and layout direction all change what a text layout looks like; coalesced with appearanceChanged() onto one pass per frame (#202) and guarded against stale pre-rotation bounds (#196).
    override fun onConfigurationChanged(newConfig: Configuration) {
      val changes = seenConfiguration.diff(newConfig)
      seenConfiguration = Configuration(newConfig)
      pendingConfigChanges = pendingConfigChanges or changes
      if (changes and SPARE_CONFIGURATION != 0) pendingSpareRebuild = true
      scheduleConfigFlush()
    }

    @Deprecated("Superseded by onTrimMemory")
    override fun onLowMemory() {
      handler.post { trimMemoryNow(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) }
    }
  }

  init {
    TextLayouts.init(reactContext.assets)
    root.onSurfaceSizeChanged = { sid, widthDp, heightDp, density, fontScale, rtl ->
      if (sid > 0) {
        native?.dispatchSurfaceConfig(sid, widthDp, heightDp, density, fontScale, rtl)
      }
    }
    root.onSubtreeVisibilityChanged = { view, vis -> propagateSubtreeVisibility(view, vis) }
    appContext.registerComponentCallbacks(componentCallbacks)
  }

  private fun propagateSubtreeVisibility(rootView: View, visibility: Int) {
    val stack = visibilityWalkStack
    stack.clear()
    stack.add(rootView)
    while (stack.isNotEmpty()) {
      val v = stack.removeAt(stack.size - 1)
      // Do not wake a screen that the stack itself keeps hidden behind a pushed top screen.
      if (visibility == DirectHandle.VIS_VISIBLE && v !== rootView && v is EngineScreen && v.hidden) {
        continue
      }
      val tag = (v as? EngineNode)?.node?.tag ?: 0
      if (tag > 0) {
        if (v === rootView || motion.hasTargetBindings(tag)) {
          motion.setTagVisibility(tag, visibility)
        }
        if (v is ForeignSlotView) foreign?.onVisibilityChanged(tag, visibility)
        if (v is EngineDirectPluginHost) v.notifyVisibility(visibility)
      }
      if (v is ViewGroup) {
        for (idx in 0 until v.childCount) {
          stack.add(v.getChildAt(idx))
        }
      }
    }
  }

  /** The app changed between light and dark: coalesced onto the next frame pass so config/appearance churn runs once (#202). */
  fun appearanceChanged() {
    pendingAppearance = true
    pendingSpareRebuild = true
    scheduleConfigFlush()
  }

  /** Tears down main-thread state, unregisters component callbacks, and detaches [root] on module reload/destroy. */
  fun destroy() {
    appContext.unregisterComponentCallbacks(componentCallbacks)
    handler.removeCallbacksAndMessages(null)
    configFlushQueued = false
    sweepQueued = false
    poolDrainQueued = false
    pendingConfigChanges = 0
    pendingAppearance = false
    pendingSpareRebuild = false
    for (slot in 0 until directViews.size) {
      when (val v = directViews[slot]) {
        is EngineStack -> v.teardownAllForDelete()
        is EngineScreen -> v.releaseAllLayers()
        is EngineList -> v.destroy()
        is EngineDirectPluginHost -> v.onDestroy()
        is EngineModal -> v.onDrop()
      }
      directViews[slot] = null
      directTags[slot] = 0
    }
    directCount = 0
    motion.destroy()
    gestureHost.destroy()
    foreign?.uninstall()
    pool.clear()
    root.removeAllViews()
    (root.parent as? ViewGroup)?.removeView(root)
  }

  /** Frame-0 big-core boost triggered ahead of a forward navigation or touch-down screen push. Any thread. */
  fun boostNow() {
    if (!lab.animatedBoost) return
    // Not for a surface nobody sees (the app in the background, the activity gone): the boost holds two threads on the big cores for nothing.
    handler.post { if (root.isAttachedToWindow && root.windowVisibility == View.VISIBLE) boost.begin() }
  }

  private var firstMountApplied = false
  val hasMountedOnce: Boolean get() = firstMountApplied

  /** Displays the persisted native startup chrome shell while Hermes boots, until the first commit arrives. Main thread only. */
  fun maybeShowStartupChrome() {
    if (firstMountApplied || StartupChrome.isOverlayShowing()) return
    val spec = StartupChrome.load(appContext)
    if (StartupChromeRules.shouldShow(spec, firstMountApplied)) root.showStartupChrome(spec)
  }

  /** The mounted view for a Direct tag (main thread only), or null. Used by Commands. */
  fun viewFor(tag: Int): View? = getView(tag)

  // Counters behind [stats].
  private var viewsCreated = 0
  private var viewsDeleted = 0

  /**
   * Live counts for the soak runner (`SvelteEngine.stats()`, `qa/soak`). Main thread only.
   */
  fun stats(): Map<String, Int> = mapOf(
    "alive" to directCount,
    "pooled" to pool.size,
    "held" to pool.heldCount,
    "created" to viewsCreated,
    "deleted" to viewsDeleted,
    "lateWrites" to 0,
    "staleWrites" to 0,
    "replayedWrites" to 0,
    "expiredWrites" to 0,
    "overflowWrites" to 0,
    "earlyPending" to 0,
  )

  fun attach(native: SvelteEngineNative) {
    this.native = native
    root.native = native
    root.nativeGestures = gestureHost
    gestureHost.native = native
    motion.onFinish = { id, seq, finished, value ->
      native.dispatchMotionFinish(id, seq, finished, value)
    }
    keyboard.onMotionFrame = { h, p, d ->
      motion.onKeyboardFrame(h, p, d)
    }
    A11y.clicks = { tag -> native.dispatchClick(tag) }
  }

  /** What C++ or JS hands over in strict causal order through [TransactionOrder]. */
  private sealed class Transaction {
    class Mount(val surfaceId: Int, val ops: IntArray, val strings: Array<String>, val objects: Array<Any?>) : Transaction()
    class Command(val tag: Int, val name: String, val args: List<Any?>) : Transaction()
    class MotionBatch(val ints: IntArray, val floats: FloatArray) : Transaction()
    class GestureBatch(val ints: IntArray, val floats: FloatArray) : Transaction()
  }

  /** The transactions in the order Fabric pulled them, whichever thread pulled each (SPEC.md, "Transaction order"). */
  private val transactions = TransactionOrder<Transaction>(
    onMain = { Looper.myLooper() == Looper.getMainLooper() },
    post = { handler.post(it) },
    apply = {
      when (it) {
        is Transaction.Mount -> apply(it.surfaceId, it.ops, it.strings, it.objects)
        is Transaction.Command -> Commands.dispatch(this, it.tag, it.name, it.args)
        is Transaction.MotionBatch -> motion.applyBatch(it.ints, it.floats)
        is Transaction.GestureBatch -> gestureHost.applyBatch(it.ints, it.floats)
      }
    },
  )

  /** Queues a zero-JSON `MotionGraph` typed batch in strict causal order behind pending mounts. Any thread (called from C++ JSI). */
  @DoNotStrip
  @Suppress("unused")
  fun submitMotionBatch(ints: IntArray, floats: FloatArray) {
    if (ints.isEmpty()) return
    transactions.submit(Transaction.MotionBatch(ints, floats))
  }

  /** Queues a zero-JSON `EngineGestureHost` typed batch in strict causal order behind pending mounts. Any thread (called from C++ JSI). */
  @DoNotStrip
  @Suppress("unused")
  fun submitGestureBatch(ints: IntArray, floats: FloatArray) {
    if (ints.isEmpty()) return
    transactions.submit(Transaction.GestureBatch(ints, floats))
  }

  /** Queues a JS-driven view command (`scrollTo`, `adjustScrollOffset`, `focus`, etc.) in strict causal order behind preceding mounts. Any thread. */
  fun submitCommand(tag: Int, name: String, args: List<Any?>) {
    transactions.submit(Transaction.Command(tag, name, args))
  }

  /**
   * JavaScript's word that the next commits belong together (the one a layout read needs, and the one that follows it): the queue is held until [releaseMounts], so that one message
   * applies both and no frame is drawn between them (SPEC.md, "Transaction order"). A hold that JavaScript does not end is ended after [HOLD_TIMEOUT_MS].
   */
  fun holdMounts() {
    transactions.hold()
    handler.removeCallbacks(releaseHeld)
    handler.postDelayed(releaseHeld, HOLD_TIMEOUT_MS)
  }

  fun releaseMounts() {
    transactions.release()
    if (transactions.currentHoldDepth() == 0) {
      handler.removeCallbacks(releaseHeld)
    }
  }

  private val releaseHeld = Runnable { transactions.releaseAll() }

  /**
   * Called from C++ on the thread that committed: the JS thread, or the main thread for a commit the platform made (a size, a rotation). Nothing in Kotlin calls it,
   * so `@DoNotStrip` is what keeps it, with its name, in a release build with R8 (the Expo template of SDK 58 turns R8 on): without it the first commit fails with
   * `NoSuchMethodError` and the screen stays empty.
   */
  @DoNotStrip
  @Suppress("unused")
  fun onTransaction(surfaceId: Int, ops: IntArray, strings: Array<String>, objects: Array<Any?>) {
    transactions.submit(Transaction.Mount(surfaceId, ops, strings, objects))
  }

  /** Views deleted while a screen's exit still showed them come back to the pool after the exit. */
  private val sweepPool = Runnable {
    sweepQueued = false
    flushDetachedDirectSlots()
    val stillHeld = pool.sweep()
    if (stillHeld || heldDirectViews.isNotEmpty()) scheduleSweep()
    if (pool.hasPending) schedulePoolDrain()
  }
  private var sweepQueued = false

  /** Incrementally resets deferred [ViewPool] entries in <= 1.5 ms idle chunks so large teardowns never stall UI frames. */
  private val drainPool = Runnable {
    poolDrainQueued = false
    if (pool.drainPending()) schedulePoolDrain()
  }
  private var poolDrainQueued = false

  private fun schedulePoolDrain() {
    if (poolDrainQueued) return
    poolDrainQueued = true
    handler.postDelayed(drainPool, POOL_DRAIN_DELAY_MS)
  }

  private fun flushDetachedDirectSlots() {
    if (heldDirectViews.isEmpty()) return
    var i = heldDirectViews.size - 1
    while (i >= 0) {
      val view = heldDirectViews[i]
      if (!view.isAttachedToWindow) {
        val node = (view as? EngineNode)?.node
        val slot = node?.exitingSlot ?: -1
        if (node != null) node.exitingSlot = -1
        if (slot >= 0) bufferBatchReclaimedSlot(slot)
        val last = heldDirectViews.size - 1
        if (i != last) heldDirectViews[i] = heldDirectViews[last]
        heldDirectViews.removeAt(last)
      }
      i--
    }
    flushBatchReclaimedSlots()
  }

  /** True when every direct child of [group] is an `EngineNode` (safe to bulk-detach via `removeAllViewsInLayout`). */
  private fun allEngineChildren(group: ViewGroup): Boolean {
    for (i in 0 until group.childCount) {
      if (group.getChildAt(i) !is EngineNode) return false
    }
    return true
  }

  private fun classifyDescendantDelete(view: View, parent: ViewGroup): Boolean {
    val attached = view.isAttachedToWindow
    if (attached) {
      var p: View? = parent
      while (p != null) {
        if (p is EngineScreen && p.leaving && (p.parent as? EngineStack)?.isAttachedToWindow == true) {
          return StackRules.shouldDetachDescendantOnDelete(
            attachedToWindow = true,
            ancestorScreenLeavingAttached = true,
            parentAlreadyDeleted = false,
            ancestorScreenDeadDetached = false,
          )
        }
        p = p.parent as? View
      }
      return true
    }
    val parentTag = (parent as? EngineNode)?.node?.tag ?: 0
    val parentDeleted = parentTag != 0 && getView(parentTag) !== parent
    if (parentDeleted) {
      return StackRules.shouldDetachDescendantOnDelete(
        attachedToWindow = false,
        ancestorScreenLeavingAttached = false,
        parentAlreadyDeleted = true,
        ancestorScreenDeadDetached = false,
      )
    }
    var p: View? = parent
    while (p != null) {
      if (p is EngineScreen && (p.leaving || p.exited)) {
        return StackRules.shouldDetachDescendantOnDelete(
          attachedToWindow = false,
          ancestorScreenLeavingAttached = false,
          parentAlreadyDeleted = false,
          ancestorScreenDeadDetached = true,
        )
      }
      p = p.parent as? View
    }
    return true
  }

  private fun scheduleSweep() {
    if (sweepQueued) return
    sweepQueued = true
    handler.postDelayed(sweepPool, SWEEP_DELAY_MS)
  }

  private fun apply(surfaceId: Int, ops: IntArray, strings: Array<String>, objects: Array<Any?>) {
    if (!firstMountApplied) {
      firstMountApplied = true
      root.dismissStartupChrome()
      // Pure Direct Engine mounts zero Fabric shadow nodes, so React Native never logs
      // CONTENT_APPEARED. Emit it once on the first native mount (matching iOS
      // RCTContentDidAppearNotification) so expo-splash-screen auto-hides cleanly while
      // still honoring SplashScreen.preventAutoHideAsync().
      ReactMarker.logMarker(ReactMarkerConstants.CONTENT_APPEARED)
    }
    if (StartupChrome.isOverlayShowing()) StartupChrome.dismissActivityOverlay()
    if (pool.hasHeld || heldDirectViews.isNotEmpty()) {
      flushDetachedDirectSlots()
      pool.sweep()
    }
    pool.beginBatch()
    BootBoost.release() // the first screen is being mounted: the start-up threads get their cores back
    if (ops.size >= 4000) boost.pulse()
    layoutBatchSeq = if (layoutBatchSeq == Int.MAX_VALUE) 1 else layoutBatchSeq + 1
    val batchSeq = layoutBatchSeq
    Trace.beginSection("SvelteEngine.mount")
    val t0 = System.nanoTime()
    var decodeNs = 0L
    var createNs = 0L; var insertNs = 0L; var layoutNs = 0L; var deleteNs = 0L; var textsNs = 0L; var screensNs = 0L
    var create = 0; var update = 0; var layout = 0; var insert = 0; var remove = 0; var delete = 0
    // The surface changes when the Activity is recreated (a font-scale change): touches go to the one that mounts. React Native numbers surfaces upwards, and the old
    // one's teardown comes after the new one's first mount.
    if (surfaceId > root.surfaceId) {
      root.surfaceId = surfaceId
      if (surfaceId > 0 && root.width > 0 && root.height > 0) {
        root.reportDirectSurfaceConfig()
      }
    }
    val p = scratch
    var i = 0
    try {
      loop@ while (i < ops.size) {
        when (ops[i++]) {
          OP_CREATE -> {
            val tag = ops[i++]; val kind = ops[i++]; val n = ops[i++]
            val d0 = System.nanoTime()
            p.reset()
            i = Props.decode(ops, i, n, strings, objects, p)
            val d1 = System.nanoTime()
            decodeNs += d1 - d0
            createView(tag, kind, p)
            createNs += System.nanoTime() - d1
            create++
          }
          OP_DELETE -> {
            val d0 = System.nanoTime()
            val tag = ops[i++]
            val view = removeViewByTag(tag)
            (view as? EngineModal)?.onDrop()
            (view as? EngineDirectPluginHost)?.onDestroy()
            if (view is ForeignSlotView) foreign?.dropped(tag, view)
            if (view is EngineScreen) dropPending(view)
            if (view != null && pendingAttachments.isNotEmpty()) dropPendingAttachment(view)
            if (view != null) {
              // Detach non-exiting views immediately on OP_DELETE so a deleted view without a preceding
              // Exiting screens on an attached EngineStack defer detachment until their pop transition completes;
              // non-leaving or detached screens and torn-down stacks detach, release layers, cancel animators, and reclaim slots immediately (#192).
              val parent = view.parent as? ViewGroup
              if (view is EngineStack) {
                view.teardownAllForDelete()
              }
              val detachNow = if (view is EngineScreen) {
                StackRules.shouldDetachOnDelete(
                  isScreen = true,
                  parentIsStack = parent is EngineStack,
                  screenLeaving = view.leaving,
                  stackAttached = parent?.isAttachedToWindow == true,
                )
              } else if (parent != null) {
                classifyDescendantDelete(view, parent)
              } else {
                false
              }
              if (detachNow) {
                if (view is EngineScreen && parent is EngineStack) {
                  parent.cancelAndDetachForDelete(view)
                } else if (parent != null) {
                  if (parent.isAttachedToWindow) parent.removeView(view) else parent.removeViewInLayout(view)
                }
                if (view is EngineSheet) {
                  (view.scrim.parent as? ViewGroup)?.removeView(view.scrim)
                }
                if (view is EngineScreen) {
                  view.releaseAllLayers()
                }
              } else if (parent != null && !view.isAttachedToWindow && !parent.isAttachedToWindow && parent is EngineNode && allEngineChildren(parent)) {
                // Bulk-detach dead detached parent's children once in O(K) tail-to-head order so siblings hit
                // `parent == null` immediately without O(K^2) per-child `removeView` inside `ViewPool.reset`.
                parent.removeAllViewsInLayout()
              }
              if (!view.isAttachedToWindow && view is ViewGroup && view.childCount > 0 && allEngineChildren(view)) {
                view.removeAllViewsInLayout()
              }
              if (view is EngineStack) {
                flushDetachedDirectSlots()
              }
              root.forgetPress(view)
              motion.viewDeleted(tag)
              gestureHost.viewDeleted(tag)
              keyboard.viewDeleted(tag)
              (view as? EngineNode)?.node?.let { st ->
                st.reanimated?.restore(view, st)
                st.reanimated = null
              }
              viewsDeleted++
              // O(1) delete cancellation: clears the batch generation stamp so the rebuild pass skips it.
              if (view is EngineText) view.dirtyTextBatchGen = 0
              if (view is EngineList) {
                dirtyLists.remove(view)
                view.destroy()
              }
              val held = pool.release(view)
              val slot = DirectHandle.slotOf(tag)
              if (held || view.isAttachedToWindow) {
                val node = (view as? EngineNode)?.node
                if (node != null) {
                  node.exitingSlot = slot
                  heldDirectViews.add(view)
                } else {
                  bufferBatchReclaimedSlot(slot)
                }
                scheduleSweep()
              } else {
                bufferBatchReclaimedSlot(slot)
              }
            } else if (DirectHandle.isDirectTag(tag)) {
              bufferBatchReclaimedSlot(DirectHandle.slotOf(tag))
            }
            deleteNs += System.nanoTime() - d0
            delete++
          }
          OP_INSERT -> {
            val d0 = System.nanoTime()
            val parentTag = ops[i++]; val childTag = ops[i++]; val index = ops[i++]
            val child = getView(childTag)
            val parent = if (parentTag == surfaceId) root else getView(parentTag) as? ViewGroup
            if (child != null && parent != null) {
              val oldParent = child.parent as? ViewGroup
              if (pendingAttachments.isNotEmpty()) {
                val willDefer = parent !is EngineStack && StackRules.shouldDeferAttachedInsert(
                  parentAttached = parent.isAttachedToWindow,
                  childAttached = child.isAttachedToWindow,
                  parentSupportsDeferredAttach = supportsDeferredAttachParent(parent),
                  childSupportsDeferredAttach = supportsDeferredAttachChild(child),
                )
                if (hasPendingChild(child) ||
                  (!willDefer && hasPendingParent(parent)) ||
                  (oldParent != null && hasPendingParent(oldParent))
                ) {
                  flushPendingAttachments(batchSeq)
                }
              }
              (child.parent as? ViewGroup)?.removeView(child)
              // Commits insert top-down: defer attaching detached subtree roots into already-attached containers
              // until batch end so all descendant inserts, layouts, and text builds finish detached with zero
              // per-child dispatchAttachedToWindow / dispatchCollectViewAttributes / invalidate storms.
              if (parent is EngineStack && child is EngineScreen) pendingScreens.add(PendingScreen(parent, child, index))
              else if (StackRules.shouldDeferAttachedInsert(
                  parentAttached = parent.isAttachedToWindow,
                  childAttached = child.isAttachedToWindow,
                  parentSupportsDeferredAttach = supportsDeferredAttachParent(parent),
                  childSupportsDeferredAttach = supportsDeferredAttachChild(child),
                )
              ) {
                pendingAttachments.add(PendingAttachment(parent, child, index))
                if (parent is EngineList) markListDirty(parent)
              } else {
                parent.addView(child, minOf(index, parent.childCount))
                if (parent is EngineList) markListDirty(parent)
              }
            } else {
              Log.w("SvelteEngine", "insert dropped parent=$parentTag child=$childTag")
            }
            insertNs += System.nanoTime() - d0
            insert++
          }
          OP_REMOVE -> {
            val parentTag = ops[i++]; val childTag = ops[i++]; val index = ops[i++]
            val child = getView(childTag)
            val parent = if (parentTag == surfaceId) root else getView(parentTag) as? ViewGroup
            if (parent is EngineStack && child is EngineScreen) {
              // A screen whose REMOVE arrives in the batch that inserted it never reaches the stack.
              if (!dropPending(child)) parent.removeScreen(child) // keeps the view attached while its exit plays; the DELETE that follows only drops the registry entry
            } else if (child != null && parent != null) {
              if (pendingAttachments.isNotEmpty() && hasPendingParent(parent)) {
                val flc0 = System.nanoTime()
                flushPendingAttachments(batchSeq)
                insertNs += System.nanoTime() - flc0
              }
              if (index < parent.childCount && parent.getChildAt(index) === child) parent.removeViewAt(index)
              else parent.removeView(child)
              if (parent is EngineList) markListDirty(parent)
            }
            remove++
          }
          OP_UPDATE_PROPS -> {
            val tag = ops[i++]; val kind = ops[i++]; val n = ops[i++]
            val d0 = System.nanoTime()
            p.reset()
            i = Props.decode(ops, i, n, strings, objects, p)
            decodeNs += System.nanoTime() - d0
            getView(tag)?.let { applyProps(it, p, false) }
            update++
          }
          OP_UPDATE_LAYOUT -> {
            val d0 = System.nanoTime()
            val tag = ops[i]
            applyLayout(getView(tag), ops, i + 1, batchSeq)
            i += 10
            layoutNs += System.nanoTime() - d0
            layout++
          }
          OP_UPDATE_STATE -> {
            val tag = ops[i++]; val kind = ops[i++]; val n = ops[i++]
            val d0 = System.nanoTime()
            p.reset()
            i = Props.decode(ops, i, n, strings, objects, p)
            decodeNs += System.nanoTime() - d0
            val v = getView(tag)
            if (v is EngineText && kind == KIND_TEXT) {
              v.spec = p.takeTextSpec()
              v.node.reanimated?.let { rs ->
                val tm = rs.mask and DirectReanimatedState.MASK_TEXT_COLOR
                if (tm != 0) rs.applyMask(v, v.node, tm)
              }
              markDirty(v)
            } else if (v is EngineInput && kind == KIND_INPUT) {
              v.applyState(p.views)
              v.node.reanimated?.let { rs ->
                val tm = rs.mask and DirectReanimatedState.MASK_TEXT_COLOR
                if (tm != 0) rs.applyMask(v, v.node, tm)
              }
            }
            update++
          }
          OP_SET_VISIBILITY -> {
            val tag = ops[i++]
            val vis = ops[i++]
            if (pendingAttachments.isNotEmpty()) {
              val flc0 = System.nanoTime()
              flushPendingAttachments(batchSeq)
              insertNs += System.nanoTime() - flc0
            }
            val v = getView(tag)
            if (v != null) {
              propagateSubtreeVisibility(v, vis)
            } else {
              motion.setTagVisibility(tag, vis)
            }
          }
          OP_END -> break@loop
          else -> {
            Log.e("SvelteEngine", "unknown op ${ops[i - 1]} at ${i - 1}")
            break@loop
          }
        }
      }
      Trace.beginSection("SvelteEngine.texts")
      val t1 = System.nanoTime()
      try {
        for (k in 0 until dirtyTexts.size) {
          val t = dirtyTexts[k]
          if (t.dirtyTextBatchGen != batchSeq) continue
          t.dirtyTextBatchGen = 0
          t.rebuild()
        }
      } finally {
        textsNs = System.nanoTime() - t1
        Trace.endSection()
      }
      val fl0 = System.nanoTime()
      flushLayouts(batchSeq)
      layoutNs += System.nanoTime() - fl0
      if (pendingAttachments.isNotEmpty()) {
        val flc0 = System.nanoTime()
        flushPendingAttachments(batchSeq)
        insertNs += System.nanoTime() - flc0
      }
      for (k in 0 until dirtyLists.size) dirtyLists[k].onBatchComplete()
      val t2 = System.nanoTime()
      flushScreens()
      screensNs = System.nanoTime() - t2
      // A view the keyboard follows may be in a modal now that the batch has put it in its place (a view is created and registered before it is inserted).
      if (insert > 0) keyboard.placed()
    } catch (t: Throwable) {
      Log.e("SvelteEngine", "MountingManager.apply failed at opIndex=$i surface=$surfaceId", t)
    } finally {
      flushBatchReclaimedSlots()
      for (k in 0 until dirtyTexts.size) dirtyTexts[k].dirtyTextBatchGen = 0
      dirtyTexts.clear()
      dirtyLists.clear()
      for (k in 0 until dirtyLayouts.size) {
        val v = dirtyLayouts[k]
        val st = (v as? EngineNode)?.node
        if (st != null && st.layoutBatchGen != 0) {
          st.layoutBatchGen = 0
          // Skipped in flushLayouts because an ancestor list row was unplaced/detached: mark force-layout for next placement.
          if (v.isAttachedToWindow) v.requestLayout()
        }
      }
      dirtyLayouts.clear()
      for (k in 0 until dirtyListRows.size) {
        val v = dirtyListRows[k]
        val st = (v as? EngineNode)?.node
        if (st != null && st.layoutBatchGen != 0) {
          st.layoutBatchGen = 0
          if (v.isAttachedToWindow) v.requestLayout()
        }
      }
      dirtyListRows.clear()
      pendingAttachments.clear()
      pendingScreens.clear()
      pendingExits.clear()
      if (pool.hasPending) schedulePoolDrain()
      Trace.endSection()
    }
    val totalNs = System.nanoTime() - t0
    // The acceptance line, built by hand: a Formatter per transaction is garbage on the thread that mounts.
    val line = StringBuilder(128)
      .append("surface=").append(surfaceId).append(" ops=").append(ops.size)
      .append(" create=").append(create).append(" update=").append(update).append(" layout=").append(layout)
      .append(" insert=").append(insert).append(" remove=").append(remove).append(" delete=").append(delete)
      .append(" decode=")
    appendMillis(line, decodeNs)
    line.append("ms apply=")
    appendMillis(line, totalNs - decodeNs)
    line.append("ms")
    if (create + delete + layout + insert > 0) {
      line.append(" [create="); appendMillis(line, createNs)
      line.append(" insert="); appendMillis(line, insertNs)
      line.append(" layout="); appendMillis(line, layoutNs)
      line.append(" delete="); appendMillis(line, deleteNs)
      line.append(" texts="); appendMillis(line, textsNs)
      line.append(" screens="); appendMillis(line, screensNs)
      line.append(']')
    }
    Log.i("SvelteEngine", line.toString())
  }

  /** [ns] in milliseconds with one decimal ("1.2"), rounded half up like `%.1f`. */
  private fun appendMillis(out: StringBuilder, ns: Long) {
    val tenths = (ns + 50_000L) / 100_000L
    out.append(tenths / 10).append('.').append(tenths % 10)
  }

  private fun dropPending(screen: EngineScreen): Boolean {
    for (i in pendingScreens.indices) {
      if (pendingScreens[i].screen === screen) {
        pendingScreens.removeAt(i)
        return true
      }
    }
    return false
  }

  private fun supportsDeferredAttachParent(parent: ViewGroup): Boolean =
    parent is EngineList ||
      parent.javaClass == EngineView::class.java ||
      parent is EngineScreen ||
      parent is EngineScroll ||
      parent is EngineHScroll ||
      parent is ModalContent

  private fun supportsDeferredAttachChild(child: View): Boolean =
    child !is EngineScreen &&
      child !is EngineModal &&
      child !is ForeignSlotView &&
      child !is EngineHeaderSlot &&
      child !is EngineToolbarItem &&
      child !is EngineTab

  private fun hasPendingParent(parent: ViewGroup): Boolean {
    for (i in 0 until pendingAttachments.size) {
      if (pendingAttachments[i].parent === parent) return true
    }
    return false
  }

  private fun hasPendingChild(child: View): Boolean {
    for (i in 0 until pendingAttachments.size) {
      if (pendingAttachments[i].child === child) return true
    }
    return false
  }

  private fun dropPendingAttachment(view: View): Boolean {
    var removed = false
    var i = pendingAttachments.size - 1
    while (i >= 0) {
      val item = pendingAttachments[i]
      if (item.child === view || item.parent === view) {
        pendingAttachments.removeAt(i)
        removed = true
      }
      i--
    }
    return removed
  }

  /** Attaches deferred subtree roots after descendant inserts, layouts, and text builds finished detached. */
  private fun flushPendingAttachments(batchSeq: Int) {
    if (pendingAttachments.isEmpty()) return
    for (i in 0 until pendingAttachments.size) {
      val p = pendingAttachments[i]
      val parent = p.parent
      val child = p.child
      val st = (child as? EngineNode)?.node
      (child.parent as? ViewGroup)?.removeView(child)
      if (parent is EngineList) {
        if (st != null && st.layoutBatchGen != batchSeq) {
          st.layoutBatchGen = batchSeq
          dirtyListRows.add(child)
        }
        parent.addView(child, minOf(p.index, parent.childCount))
      } else {
        if (st != null && st.hasFrame) Frames.place(child)
        parent.addView(child, minOf(p.index, parent.childCount))
      }
    }
    pendingAttachments.clear()
  }

  /**
   * Hands the batch's inserted screens to their stacks, in order, after every op and the text layouts are done. The
   * screen's own frame is placed first (while it is detached no parent does it), which measures and lays out the whole
   * subtree; the stack then attaches it once and its transition starts from a complete tree.
   */
  private fun flushScreens() {
    if (pendingScreens.isEmpty() && pendingExits.isEmpty()) return
    Trace.beginSection("SvelteEngine.screens")
    try {
      for (i in 0 until pendingScreens.size) {
        val p = pendingScreens[i]
        if (p.screen.node.hasFrame) Frames.place(p.screen)
        p.stack.insertScreen(p.screen, p.index)
      }
      for (i in 0 until pendingExits.size) {
        val s = pendingExits[i]
        s.stack?.exitScreen(s)
      }
    } finally {
      pendingScreens.clear()
      pendingExits.clear()
      Trace.endSection()
    }
  }

  private fun markDirty(t: EngineText) {
    t.builtWidth = -1
    if (t.dirtyTextBatchGen != layoutBatchSeq) {
      t.dirtyTextBatchGen = layoutBatchSeq
      dirtyTexts.add(t)
    }
  }

  private fun markListDirty(list: EngineList) {
    list.markLayoutDirty()
    if (!dirtyLists.contains(list)) dirtyLists.add(list)
  }

  /** A view of [slot] from the pool, or a new one (`SvelteEngine.newView` marks the constructions in a trace). */
  private inline fun pooled(slot: Int, construct: () -> View): View {
    pool.obtain(slot)?.let { return it }
    Trace.beginSection("SvelteEngine.newView")
    try {
      return construct()
    } finally {
      Trace.endSection()
    }
  }

  private fun createView(tag: Int, kind: Int, p: PropSet) {
    val context = viewContext()
    val view: View = when (kind) {
      KIND_TEXT -> {
        if (lab.inputSpare) InputWarmup.schedule(context) // once per process: the first text view is the sign that screens are being built
        pooled(ViewPool.TEXT) { EngineText(context) }
      }
      KIND_SCROLL -> if (p.horizontal == 1) {
        (pooled(ViewPool.HSCROLL) { EngineHScroll(context) } as EngineHScroll).also { it.bridge.native = native }
      } else {
        (pooled(ViewPool.SCROLL) { EngineScroll(context) } as EngineScroll).also { it.bridge.native = native }
      }
      KIND_INPUT -> if (lab.inputSpare) EngineInput.obtain(context) else EngineInput(context)
      KIND_SWITCH -> EngineSwitch(context)
      KIND_PROGRESS -> {
        val styleCode = p.views.spinnerStyle
        val slot = ViewPool.spinnerSlot(styleCode)
        if (slot >= 0) pooled(slot) { EngineSpinner(context, styleCode) }
        else EngineSpinner(context, styleCode)
      }
      KIND_IMAGE -> pooled(ViewPool.IMAGE) { EngineImage(context) }
      KIND_STACK -> EngineStack(context)
      KIND_SCREEN -> {
        boost.begin() // a screen is pushed: its mount and the frames that draw it run on the big cores
        if (p.nav.presentation >= 3) EngineSheet(context) else EngineScreen(context)
      }
      KIND_HEADER -> EngineHeader(context)
      KIND_HEADER_SLOT -> EngineHeaderSlot(context)
      KIND_TABS -> EngineTabs(context)
      KIND_TAB -> EngineTab(context)
      KIND_TAB_ICON -> EngineTabIcon(context)
      KIND_TOOLBAR -> EngineToolbar(context)
      KIND_TOOLBAR_ITEM -> EngineToolbarItem(context)
      KIND_FOREIGN -> foreign?.createSlotView(context) ?: EngineView(context)
      KIND_LIST -> EngineList(context).also { it.native = native }
      KIND_SWIPE_ROW -> EngineSwipeRow(context).also { it.native = native }
      KIND_BLUR -> EngineBlur(context)
      KIND_DIRECT_PLUGIN -> EngineDirectPluginHost(context)
      KIND_CANVAS -> EngineCanvas(context)
      KIND_MODAL -> EngineModal(context, root)
      else -> pooled(ViewPool.VIEW) { EngineView(context) }
    }
    (view as EngineNode).node.tag = tag
    if (view !is ForeignSlotView) view.id = GestureRules.viewId(tag)
    if (view.isSaveEnabled) view.isSaveEnabled = false
    viewsCreated++
    putView(tag, view)
    applyProps(view, p, true)
    keyboard.viewCreated(tag)
    motion.viewCreated(tag)
    if (view is ForeignSlotView) foreign?.created(tag, view)
  }

  private fun applyProps(view: View, p: PropSet, create: Boolean) {
    val node = (view as EngineNode).node
    Props.applyCommon(view, node, p, create)
    when (view) {
      is EngineText -> if (create || p.textSeen) {
        val spec = p.takeTextSpec()
        // A props-only update (no state in the transaction) keeps the content of the last state.
        val old = view.spec
        if (old != null && spec.fragments == null && spec.prepared == null) {
          spec.fragments = old.fragments
          spec.prepared = old.prepared
          node.reanimated?.onTextSpecReused(old, spec)
        }
        view.spec = spec
        markDirty(view)
      }
      is EngineInput -> {
        view.apply(p.views, create)
        node.reanimated?.onInputBaseTextColorCommitted(view.currentTextColor)
      }
      is EngineSwitch -> view.apply(p.views)
      is EngineSpinner -> view.apply(p.views)
      is EngineImage -> view.apply(p.views)
      is EngineModal -> view.apply(p.views)
      is EngineScreen -> view.apply(p.nav, if (create) null else pendingExits)
      is EngineHeader -> view.apply(p.nav)
      is EngineHeaderSlot -> view.apply(p.nav)
      is EngineTabs -> view.apply(p.nav)
      is EngineTab -> view.apply(p.nav)
      is EngineTabIcon -> view.apply()
      is EngineToolbar -> view.apply(p.nav)
      is EngineToolbarItem -> view.apply(p.nav)
      is EngineScroll -> {
        view.bridge.configure(p, create)
        view.isVerticalScrollBarEnabled = p.indicator == 1
      }
      is EngineHScroll -> {
        view.bridge.configure(p, create)
        view.isHorizontalScrollBarEnabled = p.indicator == 1
      }
      is EngineList -> {
        view.apply(p.views, create)
        markListDirty(view)
      }
      is EngineSwipeRow -> view.apply(p.views)
      is EngineBlur -> view.apply(p.views)
      is EngineDirectPluginHost -> if (p.views.pluginSeen) {
        view.applyPluginProps(p.views.pluginType, p.views.pluginInts, p.views.pluginFloats, p.views.pluginStrings)
      }
      is EngineCanvas -> if (p.views.canvasSeen) {
        view.applyCommands(p.views.canvasOps, p.views.canvasFloats)
      }
    }
    if (view is EngineText || view is EngineInput) {
      node.reanimated?.let { rs ->
        val tm = rs.mask and DirectReanimatedState.MASK_TEXT_COLOR
        if (tm != 0) rs.applyMask(view, node, tm)
      }
    }
    if (p.views.touched || node.listItemIndex != -1 || node.listRole != 0 || node.listItemKey != null || node.swipeRole != 0) {
      val prevIdx = node.listItemIndex
      val prevRole = node.listRole
      val prevKey = node.listItemKey
      val prevSwipeRole = node.swipeRole
      if (p.views.hasListItem) {
        node.listRole = p.views.listRole
        node.listItemIndex = p.views.listItemIndex
        node.listItemKey = p.views.listItemKey
      } else {
        node.listRole = 0
        node.listItemIndex = -1
        node.listItemKey = null
      }
      node.swipeRole = p.views.swipeRole
      val parent = view.parent
      if (parent is EngineList &&
        (prevIdx != node.listItemIndex || prevRole != node.listRole || prevKey != node.listItemKey)
      ) {
        markListDirty(parent)
      }
      if (parent is EngineSwipeRow && prevSwipeRole != node.swipeRole) {
        parent.syncRoles()
      }
    }
  }

  private fun applyLayout(view: View?, ops: IntArray, at: Int, batchSeq: Int) {
    if (view == null) return
    val node = (view as EngineNode).node
    val hadFrame = node.hasFrame
    val oldL = node.l; val oldT = node.t; val oldW = node.w; val oldH = node.h
    val x = Float.fromBits(ops[at]); val y = Float.fromBits(ops[at + 1])
    val w = Float.fromBits(ops[at + 2]); val h = Float.fromBits(ops[at + 3])
    val bx = x.roundToInt(); val by = y.roundToInt()
    val br = (x + w).roundToInt(); val bb = (y + h).roundToInt()
    node.baseL = bx; node.baseT = by; node.baseR = br; node.baseB = bb
    val rs = node.reanimated
    if (rs != null && rs.mask and DirectReanimatedState.MASK_LAYOUT != 0) {
      rs.syncEffectiveLayout(node)
    } else {
      node.l = bx; node.t = by; node.r = br; node.b = bb
    }
    node.hasFrame = true
    val pl = Float.fromBits(ops[at + 4]); val pt = Float.fromBits(ops[at + 5])
    val pr = Float.fromBits(ops[at + 6]); val pb = Float.fromBits(ops[at + 7])
    val padChanged = pl != node.padL || pt != node.padT || pr != node.padR || pb != node.padB
    node.padL = pl; node.padT = pt; node.padR = pr; node.padB = pb
    val vis = if (ops[at + 8] and 1 != 0) View.GONE else View.VISIBLE
    node.rtlScrollContent = ops[at + 8] and 2 != 0
    var visChanged = false
    if (view is EngineScreen) {
      view.displayNone = vis == View.GONE
      view.stack?.refresh()
    } else if (view is EngineTab) {
      // The tab container decides which pane shows; Yoga only says whether it is part of the layout.
      view.displayNone = vis == View.GONE
      view.tabs?.refresh()
    } else if (view is EngineHeaderSlot) {
      view.displayNone = vis == View.GONE
      view.header?.slotChanged(view)
      view.toolbar?.slotChanged(view)
    } else if (view is EngineToolbar) {
      // The `hd` flag hides the band as well as Yoga's `display: none`.
      view.displayNone = vis == View.GONE
      view.updateVisibility()
    } else if (!node.swipeOverridesVisibility && view.visibility != vis) {
      view.visibility = vis
      visChanged = true
    }
    if (view is EngineText && (padChanged || view.builtWidth != (node.w - pl - pr).toInt() || view.heightMatters && view.builtHeight != (node.h - pt - pb).toInt())) markDirty(view)
    if (view is EngineInput) view.syncPadding()
    // A view of a detached subtree (a screen attached at the end of the batch, see flushScreens) is measured and laid
    // out once, with its screen: placing each view now would be repeated by every ancestor's own pass.
    if (!view.isAttachedToWindow) return
    val parent = view.parent
    if (parent is EngineList) {
      markListDirty(parent)
      // Stamp layoutBatchGen on new/resized row wrappers so flushLayouts() skips their descendants and lets
      // EngineList.applyPlacement() measure + lay out each placed row subtree exactly once.
      val rowNeedsPlace =
        !hadFrame || visChanged || padChanged || view.isLayoutRequested ||
        oldW != node.w || oldH != node.h || view.measuredWidth != node.w || view.measuredHeight != node.h
      if (rowNeedsPlace && node.layoutBatchGen != batchSeq) {
        node.layoutBatchGen = batchSeq
        dirtyListRows.add(view)
      }
    } else if (parent is EngineView || parent is EngineRoot) {
      val needsPlace =
        !hadFrame || visChanged || padChanged || view.isLayoutRequested ||
        oldL != node.l || oldT != node.t || oldW != node.w || oldH != node.h ||
        view.left != node.l || view.top != node.t || view.right != node.r || view.bottom != node.b
      if (needsPlace && node.layoutBatchGen != batchSeq) {
        node.layoutBatchGen = batchSeq
        dirtyLayouts.add(view)
      }
    } else parent?.requestLayout()
    // Single-commit native FLIP: if armed and this attached view moved or resized, start the inverse transform now.
    if (hadFrame && motion.hasFlipArms) motion.onLayoutChanged(view, node, oldL, oldT, oldW, oldH)
    // A toolbar item puts its snippet icon where the icon would be, not at Yoga's frame.
    if (parent is EngineToolbarItem) parent.placeSnippet()
  }

  /**
   * Places attached views whose Yoga frames changed in this batch in a single top-down O(N) pass:
   * any view whose plain `EngineView` parent is also in `dirtyLayouts` is laid out by that parent's
   * `Frames.place` instead of being measured and laid out redundantly.
   */
  private fun flushLayouts(batchSeq: Int) {
    if (dirtyLayouts.isEmpty()) return
    for (k in 0 until dirtyLayouts.size) {
      val v = dirtyLayouts[k]
      val st = (v as? EngineNode)?.node ?: continue
      if (st.layoutBatchGen != batchSeq) continue
      if (!v.isAttachedToWindow) {
        st.layoutBatchGen = 0
        continue
      }
      val parent = v.parent
      if (parent != null && parent.javaClass == EngineView::class.java &&
        (parent as EngineView).node.layoutBatchGen == batchSeq
      ) {
        continue
      }
      Frames.place(v)
    }
  }
}

private val EMPTY_INT_ARRAY = IntArray(0)

package expo.modules.svelteengine

import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.Trace
import android.util.Log
import android.util.SparseArray
import android.view.View
import android.view.ViewGroup
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ThemedReactContext
import expo.modules.svelteengine.core.DirectHandle
import expo.modules.svelteengine.views.DirectReanimatedState
import expo.modules.svelteengine.views.EngineBlur
import expo.modules.svelteengine.views.EngineForeign
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineHeader
import expo.modules.svelteengine.views.EngineHeaderSlot
import expo.modules.svelteengine.views.EngineImage
import expo.modules.svelteengine.views.EngineInput
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineModal
import expo.modules.svelteengine.views.EngineNode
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
import expo.modules.svelteengine.core.DirectHandle.KIND_BLUR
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
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_LAYOUT
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_PROPS
import expo.modules.svelteengine.core.DirectHandle.OP_UPDATE_STATE
import expo.modules.svelteengine.views.EngineText
import expo.modules.svelteengine.views.EngineToolbar
import expo.modules.svelteengine.views.EngineToolbarItem
import expo.modules.svelteengine.views.EngineView
import expo.modules.svelteengine.views.ImageLoader
import expo.modules.svelteengine.views.InputWarmup
import expo.modules.svelteengine.views.Frames
import expo.modules.svelteengine.views.ViewPool
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.roundToInt

private const val DELETED_TAGS = 1024
private const val SWEEP_DELAY_MS = 500L
/** A hold of the transaction queue that JavaScript does not end (a thread that stopped between the two commits) ends by itself after this long. */
private const val HOLD_TIMEOUT_MS = 100L
private const val MAX_EARLY_ANIMATED = 64
private const val EARLY_ANIMATED_MS = 1000L

/** The changes of the configuration that a view built ahead of time would carry (an input's text size, colours, cursor and direction); rotation and a resize are not among them. */
private const val SPARE_CONFIGURATION = ActivityInfo.CONFIG_FONT_SCALE or ActivityInfo.CONFIG_LOCALE or ActivityInfo.CONFIG_UI_MODE or ActivityInfo.CONFIG_DENSITY or ActivityInfo.CONFIG_LAYOUT_DIRECTION

/** Applies C++ mounting batches to the engine view tree. Main thread only. C++ calls into it by name (`onTransaction`), so R8 keeps the class and its name too. */
@DoNotStrip
class MountingManager(private val reactContext: ReactApplicationContext, private val lab: LabSwitches = LabSwitches(engineEnabled = true, gesturesAtStart = false)) {
  private val appContext = reactContext.applicationContext
  private var seenConfiguration = Configuration(reactContext.resources.configuration)
  private val handler = Handler(Looper.getMainLooper())
  private val boost = MountBoost(handler)
  private val registry = SparseArray<View>(512)
  /** O(1) Direct Engine generational slot table, avoiding SparseArray binary search and array shifts. */
  private var directViews = arrayOfNulls<View>(256)
  private var directTags = IntArray(256)
  private var directCount = 0

  private fun putView(tag: Int, view: View) {
    if (DirectHandle.isDirectTag(tag)) {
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
      return
    }
    registry.put(tag, view)
  }

  private fun getView(tag: Int): View? {
    if (DirectHandle.isDirectTag(tag)) {
      val slot = DirectHandle.slotOf(tag)
      return if (slot < directViews.size && directTags[slot] == tag) directViews[slot] else null
    }
    return registry.get(tag)
  }

  private fun removeViewByTag(tag: Int): View? {
    if (DirectHandle.isDirectTag(tag)) {
      val slot = DirectHandle.slotOf(tag)
      if (slot >= directViews.size || directTags[slot] != tag) return null
      val view = directViews[slot]
      directViews[slot] = null
      directTags[slot] = 0
      if (view != null) directCount--
      return view
    }
    val view = registry.get(tag)
    if (view != null) registry.remove(tag)
    return view
  }
  private val scratch = PropSet()
  private val dirtyTexts = ArrayList<EngineText>()
  private val dirtyLists = ArrayList<EngineList>(4)
  private var native: SvelteEngineNative? = null
  private val pool = ViewPool()

  /** Single coalesced Direct Engine wake signal wired by [SvelteEngineModule] (JS drains typed `DirectEventRing` via JSI). */
  var onDirectWake: (() -> Unit)? = null

  /** Kotlin-confirmed deleted/exited Direct slot indices drained by C++ `DirectEngineJsi` on the JS thread. */
  private val reclaimedDirectSlots = ConcurrentLinkedQueue<Int>()
  private val heldDirectSlots = HashMap<View, Int>(8)

  @DoNotStrip
  @Suppress("unused")
  fun onDirectWake() {
    onDirectWake?.invoke()
  }

  @DoNotStrip
  @Suppress("unused")
  fun drainReclaimedDirectSlots(): IntArray {
    if (reclaimedDirectSlots.isEmpty()) return IntArray(0)
    val list = ArrayList<Int>(16)
    while (true) {
      val s = reclaimedDirectSlots.poll() ?: break
      list.add(s)
    }
    return IntArray(list.size) { list[it] }
  }

  /** Views other libraries own, mounted by React Native's own mounting (SPEC.md, "Foreign views"). */
  val foreign = ForeignViews()

  /** Delivers a batch's layout events right after its mount (see [EventBeat]). */
  internal val events = EventBeat()

  /** A screen INSERT waiting for the end of its batch (see [flushScreens]). */
  private class PendingScreen(val stack: EngineStack, val screen: EngineScreen, val index: Int)
  private val pendingScreens = ArrayList<PendingScreen>(2)
  /** Screens retired (`activityState: !=0 -> 0`) during the batch, flushed after [pendingScreens] so replace/reset pairs outgoing -> incoming. */
  private val pendingExits = ArrayList<EngineScreen>(2)

  /** Tags deleted recently, newest overwrites oldest: an animated write to one of them is an expected late write. */
  private val deletedTags = IntArray(DELETED_TAGS) { -1 }
  private val deletedAt = LongArray(DELETED_TAGS)
  private var deletedNext = 0

  val root: EngineRoot = EngineRoot(reactContext)

  /** What follows the keyboard, frame by frame (SPEC.md, "Keyboard motion"): `Insets` feeds it. */
  val keyboard = KeyboardDrive(::viewFor) {
    // The overlay's bottom edge in the window: the keyboard's heights are what it covers of the overlay, so its top edge is that far above this (the window's own height is the same edge to edge).
    val at = IntArray(2)
    root.getLocationInWindow(at)
    at[1] + root.height
  }

  /** UI-thread scroll-driven visual bindings (`ScrollDrive.kt`): evaluated synchronously on every scroll frame. */
  val scrollDrive = ScrollDrive(::viewFor)

  /** UI-thread Choreographer animation & single-commit FLIP driver (`EngineAnimator.kt`). */
  val animator = EngineAnimator(::viewFor)

  /** Native UI-thread motion graph (`MotionGraph.kt`). */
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

  init {
    TextLayouts.init(reactContext.assets)
    root.onSurfaceSizeChanged = { sid, widthDp, heightDp, density, fontScale, rtl ->
      if (lab.directEngine && sid > 0) {
        native?.dispatchSurfaceConfig(sid, widthDp, heightDp, density, fontScale, rtl)
      }
    }
    appContext.registerComponentCallbacks(object : ComponentCallbacks2 {
      override fun onTrimMemory(level: Int) {
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
          handler.post { pool.clear(); TextLayouts.clearCache(); ImageLoader.clearMemoryCache() }
        }
      }

      // Font scale, locale and layout direction all change what a text layout looks like.
      override fun onConfigurationChanged(newConfig: Configuration) {
        val changes = seenConfiguration.diff(newConfig)
        seenConfiguration = Configuration(newConfig)
        if (lab.inputSpare && changes and SPARE_CONFIGURATION != 0) {
          // An input built for the font scale, locale, night mode, density or direction that is gone would carry them: it is dropped, and the next one is built now.
          EngineInput.discardSpare()
          handler.post { themed?.let { InputWarmup.stock(it, 0L) } }
        }
        handler.post {
          TextLayouts.clearCache()
          if (lab.directEngine && root.surfaceId > 0 && root.width > 0 && root.height > 0) {
            val dm = reactContext.resources.displayMetrics
            val d = if (dm.density > 0f) dm.density else 1f
            val fs = newConfig.fontScale.let { if (it > 0f) it else 1f }
            val rtl = newConfig.layoutDirection == View.LAYOUT_DIRECTION_RTL
            val wDp = root.width / d
            val hDp = root.height / d
            native?.dispatchSurfaceConfig(root.surfaceId, wDp, hDp, d, fs, rtl)
          }
        }
      }

      @Deprecated("Superseded by onTrimMemory")
      override fun onLowMemory() {
        handler.post { pool.clear(); TextLayouts.clearCache(); ImageLoader.clearMemoryCache() }
      }
    })
  }

  /**
   * JavaScript attached many animated nodes in one commit (`commitAnimations`; SPEC "The first interval of the animation scenarios"):
   * Worklets takes a message of tens of milliseconds on the main thread to register them, and the RenderThread draws their first frames
   * a moment later, both on whatever core the phone left them on. Any thread; the boost itself starts on the main thread.
   */
  fun animatedBatch() {
    if (!lab.animatedBoost) return
    // Not for a surface nobody sees (the app in the background, the activity gone): the boost holds two threads on the big cores for nothing.
    handler.post { if (root.isAttachedToWindow && root.windowVisibility == View.VISIBLE) boost.begin() }
  }

  /** Frame-0 big-core boost triggered ahead of a forward navigation or touch-down screen push. Any thread. */
  fun boostNow() {
    if (!lab.animatedBoost) return
    handler.post { if (root.isAttachedToWindow && root.windowVisibility == View.VISIBLE) boost.begin() }
  }

  private var firstMountApplied = false
  val hasMountedOnce: Boolean get() = firstMountApplied

  /** Displays the persisted native startup chrome shell while Hermes boots, until the first Fabric commit arrives. Main thread only. */
  fun maybeShowStartupChrome() {
    if (firstMountApplied || StartupChrome.isOverlayShowing()) return
    val spec = StartupChrome.load(appContext)
    if (StartupChromeRules.shouldShow(spec, firstMountApplied)) root.showStartupChrome(spec)
  }

  /** The mounted view for a React or Direct tag (main thread only), or null. Used by Commands. */
  fun viewFor(tag: Int): View? = getView(tag)

  /**
   * Installs react-native-gesture-handler's root helper on [root] (SPEC.md, "Gestures", Android contract item 4); true once
   * it is installed (also when it already was), false when the library is not in the app. Nothing of the library loads
   * before the first call, so an app that never uses a gesture pays nothing. Main thread only.
   */
  fun enableGestures(): Boolean {
    if (root.gestures != null) return true
    return try {
      root.gestures = EngineGestures.install(viewContext() as ThemedReactContext, root)
      true
    } catch (e: NoClassDefFoundError) {
      Log.w("SvelteEngine", "gestures not available: ${e.message}")
      false
    }
  }

  /** Takes the root helper off again (the module is being destroyed); the library's module may be gone already. */
  fun disableGestures() {
    val installed = root.gestures ?: return
    root.gestures = null
    try {
      installed.tearDown()
    } catch (e: Exception) {
      Log.w("SvelteEngine", "gesture handler root teardown: ${e.javaClass.simpleName}: ${e.message}")
    }
  }

  private var loggedUnknownAnimated = 0

  // Counters behind [stats]. The animated ones classify every Reanimated write that found no view (see [applyAnimated]).
  private var viewsCreated = 0
  private var viewsDeleted = 0
  private var lateWrites = 0
  private var staleWrites = 0
  private var replayedWrites = 0
  private var expiredWrites = 0
  private var overflowWrites = 0
  private var visualBatches = 0
  private var visualViews = 0
  private val visualWriter = AnimatedProps.TypedWriter(respectInteractive = true)

  /**
   * Live counts for the soak runner (`SvelteEngine.stats()`, `qa/soak`): engine views mounted under a React tag, views
   * waiting in the pool, deleted views still attached and held back, and the animated-write classes (`lateWrites`: a
   * tag deleted a moment ago, expected; `staleWrites`: the same more than [EARLY_ANIMATED_MS] after the delete, an
   * animation that outlives its node). Main thread only.
   */
  fun stats(): Map<String, Int> = mapOf(
    "alive" to (registry.size() + directCount),
    "pooled" to pool.size,
    "held" to pool.heldCount,
    "created" to viewsCreated,
    "deleted" to viewsDeleted,
    "lateWrites" to lateWrites,
    "staleWrites" to staleWrites,
    "replayedWrites" to replayedWrites,
    "expiredWrites" to expiredWrites,
    "overflowWrites" to overflowWrites,
    "visualBatches" to visualBatches,
    "visualViews" to visualViews,
    "earlyPending" to earlyAnimated.size(),
    "emitters" to (native?.emitterCount() ?: -1),
    "scrollStates" to (native?.scrollStateCount() ?: -1),
  )

  /**
   * Animated writes that arrived before their view exists, newest per tag. Reanimated's UI task for a new node runs
   * ahead of the mounting batch that creates it, so the first write of a CSS animation or mapper finds no view; it is
   * kept and applied on top of the committed props when the view is created (the order a view mounted first would see),
   * and dropped with a warning when no batch creates the tag within [EARLY_ANIMATED_MS].
   */
  private val earlyAnimated = SparseArray<com.facebook.react.bridge.ReadableMap>(4)
  private val earlyAt = SparseArray<Long>(4)

  /** Direct Engine UI-thread Reanimated paint updates that arrived before `OP_CREATE` reached the main thread. */
  private class EarlyDirectReanimated(val state: DirectReanimatedState, var at: Long)
  private val earlyDirectReanimated = SparseArray<EarlyDirectReanimated>(8)
  /** Registered Direct Engine layout animation flags per tag (bit 0 = entering, bit 1 = layout). Thread-safe for synchronous JS pre-commit registration. */
  private val directLayoutAnimFlags = ConcurrentHashMap<Int, Int>(16)

  /** Synchronous UI-thread paint/view update from Reanimated worklets (`__svelteDirectUIUpdate`). Main thread only. */
  @DoNotStrip
  @Suppress("unused")
  fun applyDirectReanimatedPaint(tag: Int, mask: Int, floats: FloatArray, ints: IntArray) {
    val view = getView(tag)
    if (view == null) {
      if (deletedIndex(tag) >= 0) {
        lateWrites++
        return
      }
      val existing = earlyDirectReanimated.get(tag)
      if (existing != null) {
        existing.state.merge(mask, floats, ints)
        existing.at = SystemClock.uptimeMillis()
      } else if (earlyDirectReanimated.size() < MAX_EARLY_ANIMATED) {
        val st = DirectReanimatedState()
        st.merge(mask, floats, ints)
        earlyDirectReanimated.put(tag, EarlyDirectReanimated(st, SystemClock.uptimeMillis()))
      }
      return
    }
    val node = (view as? EngineNode)?.node ?: return
    val rs = node.reanimated ?: DirectReanimatedState().also { node.reanimated = it }
    rs.merge(mask, floats, ints)
    rs.applyMask(view, node, mask)
  }

  /** Clears UI-thread Reanimated overrides and restores committed base props (`__svelteDirectUIClear`). Main thread only. */
  @DoNotStrip
  @Suppress("unused")
  fun clearDirectReanimated(tag: Int) {
    earlyDirectReanimated.remove(tag)
    val view = getView(tag) ?: return
    val node = (view as? EngineNode)?.node ?: return
    val rs = node.reanimated ?: return
    node.reanimated = null
    rs.restore(view, node)
  }

  /** Applies synchronous Yoga layout frames emitted by UI-thread Reanimated layout animations (`__svelteDirectUIUpdate`). Main thread only. */
  @DoNotStrip
  @Suppress("unused")
  fun applyDirectLayoutFrames(ops: IntArray, count: Int) {
    var i = 0
    while (i + 10 <= count) {
      val tag = ops[i]
      applyLayout(getView(tag), ops, i + 1, suppressLayoutAnim = true)
      i += 10
    }
    if (dirtyTexts.isNotEmpty()) {
      for (k in 0 until dirtyTexts.size) dirtyTexts[k].rebuild()
      dirtyTexts.clear()
    }
  }

  /** Registers or clears Direct Engine entering/layout animation flags (bit 0 = entering, bit 1 = layout). Thread-safe, takes effect immediately before `submitBatch`. */
  fun setDirectLayoutAnim(tag: Int, flags: Int) {
    if (flags == 0) directLayoutAnimFlags.remove(tag)
    else directLayoutAnimFlags[tag] = flags
  }

  private fun replayEarlyDirectReanimated(tag: Int, view: View) {
    val early = earlyDirectReanimated.get(tag) ?: return
    earlyDirectReanimated.remove(tag)
    val node = (view as? EngineNode)?.node ?: return
    node.reanimated = early.state
    early.state.reapply(view, node)
    replayedWrites++
  }

  /**
   * Reanimated's UI-thread prop write (via SvelteEngineHook). A mapper or CSS animation also outlives its node for a few
   * frames, so a write for a tag deleted a moment ago is expected and dropped silently; falling through to React Native's
   * path would throw a RetryableMountingLayerException on every frame. A write for a tag not mounted yet waits for its
   * view (see [earlyAnimated]). Views come back through [ViewPool] only under a new tag, and tags are never reused, so a
   * late write cannot land on another node.
   */
  fun applyAnimated(tag: Int, props: com.facebook.react.bridge.ReadableMap): Boolean {
    val view = getView(tag)
    if (view == null) {
      // A view React Native's mounting owns (inside a foreign view): Reanimated's own path writes it.
      if (native?.isForeign(tag) == true) return false
      val deleted = deletedIndex(tag)
      if (deleted >= 0) {
        lateWrites++
        if (SystemClock.uptimeMillis() - deletedAt[deleted] > EARLY_ANIMATED_MS) staleWrites++
      } else if (earlyAnimated.size() < MAX_EARLY_ANIMATED) {
        earlyAnimated.put(tag, props)
        earlyAt.put(tag, SystemClock.uptimeMillis())
      } else overflowWrites++
      return true
    }
    AnimatedProps.apply(view, props)
    return true
  }

  /** Applies the write a view's tag was waiting for, right after the view got its committed props. */
  private fun replayEarlyAnimated(tag: Int, view: View) {
    val props = earlyAnimated.get(tag) ?: return
    earlyAnimated.remove(tag)
    earlyAt.remove(tag)
    replayedWrites++
    AnimatedProps.apply(view, props)
  }

  /** Drops the waiting writes whose view never came; the first few are reported, they point at a real mismatch. */
  private fun expireEarlyAnimated() {
    if (earlyDirectReanimated.size() > 0) {
      val now = SystemClock.uptimeMillis()
      for (i in earlyDirectReanimated.size() - 1 downTo 0) {
        if (now - earlyDirectReanimated.valueAt(i).at >= EARLY_ANIMATED_MS) {
          earlyDirectReanimated.removeAt(i)
          expiredWrites++
        }
      }
    }
    if (earlyAnimated.size() == 0) return
    val now = SystemClock.uptimeMillis()
    for (i in earlyAnimated.size() - 1 downTo 0) {
      val tag = earlyAnimated.keyAt(i)
      if (now - (earlyAt.get(tag) ?: now) < EARLY_ANIMATED_MS) continue
      earlyAnimated.removeAt(i)
      earlyAt.remove(tag)
      expiredWrites++
      if (loggedUnknownAnimated++ < 3) Log.w("SvelteEngine", "animated write for tag $tag, no view was mounted for it (registry size ${registry.size() + directCount}), dropped")
    }
  }

  private fun deletedIndex(tag: Int): Int {
    for (i in deletedTags.indices) if (deletedTags[i] == tag) return i
    return -1
  }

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
    class VisualBatch(val ints: IntArray) : Transaction()
    class InteractiveState(val tag: Int, val active: IntArray?, val focus: IntArray?, val focusActive: IntArray?, val disabled: Boolean) : Transaction()
    class AnimStart(val spec: AnimTrackSpec) : Transaction()
    class AnimCancel(val id: Int, val tag: Int) : Transaction()
    class ArmFlip(val tag: Int, val durationMs: Float, val easing: Int) : Transaction()
    class ViewportHold(val tag: Int, val minDp: Float, val maxDp: Float, val generation: Int, val timeoutMs: Int, val clear: Boolean) : Transaction()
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
        is Transaction.VisualBatch -> applyVisualBatch(it.ints)
        is Transaction.InteractiveState -> applyInteractiveState(it)
        is Transaction.AnimStart -> animator.start(it.spec)
        is Transaction.AnimCancel -> animator.cancel(it.id, it.tag)
        is Transaction.ArmFlip -> animator.armFlip(it.tag, it.durationMs, it.easing)
        is Transaction.ViewportHold -> applyViewportHold(it)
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

  /** Queues an engine-driven animation in causal order behind mounts/layouts. Any thread. */
  fun submitAnimStart(spec: AnimTrackSpec) {
    transactions.submit(Transaction.AnimStart(spec))
  }

  /** Queues an engine-driven animation cancellation in causal order. Any thread. */
  fun submitAnimCancel(id: Int, tag: Int) {
    transactions.submit(Transaction.AnimCancel(id, tag))
  }

  /** Arms or disarms single-commit native FLIP on [tag] in causal order. Any thread. */
  fun submitArmFlip(tag: Int, durationMs: Float, easing: Int) {
    transactions.submit(Transaction.ArmFlip(tag, durationMs, easing))
  }

  /** Queues a `<List>` viewport-hold range update in strict causal order behind the Fabric mount that attaches the rows. Any thread. */
  fun submitViewportHold(tag: Int, minDp: Float, maxDp: Float, generation: Int, timeoutMs: Int, clear: Boolean = false) {
    transactions.submit(Transaction.ViewportHold(tag, minDp, maxDp, generation, timeoutMs, clear))
  }

  /** Queues a JS-driven view command (`scrollTo`, `adjustScrollOffset`, `focus`, etc.) in strict causal order behind preceding mounts. Any thread. */
  fun submitCommand(tag: Int, name: String, args: List<Any?>) {
    transactions.submit(Transaction.Command(tag, name, args))
  }

  private fun applyViewportHold(tx: Transaction.ViewportHold) {
    val view = getView(tx.tag) ?: return
    val bridge = when (view) {
      is EngineScroll -> view.bridge
      is EngineHScroll -> view.bridge
      else -> return
    }
    if (tx.clear) bridge.clearViewportHold()
    else bridge.setViewportHold(tx.minDp, tx.maxDp, tx.generation, tx.timeoutMs)
  }

  /**
   * Queues a paint-only visual batch (`AnimatedWire` format) behind any Fabric transactions already committed,
   * bypassing Fabric shadow-node cloning and Yoga while preserving causal ordering. Any thread.
   */
  fun submitVisualBatch(ints: IntArray) {
    if (ints.isEmpty()) return
    transactions.submit(Transaction.VisualBatch(ints))
  }

  /**
   * Queues frame-0 UI-thread `active:`/`focus:` visual deltas for [tag] in causal order behind its mount. Any thread.
   */
  fun submitInteractiveState(tag: Int, active: IntArray?, focus: IntArray?, focusActive: IntArray?, disabled: Boolean) {
    transactions.submit(Transaction.InteractiveState(tag, active, focus, focusActive, disabled))
  }

  private fun applyVisualBatch(ints: IntArray) {
    if (ints.size < 1) return
    val views = ints[0]
    if (views <= 0) return
    Trace.beginSection("SvelteEngine.visualBatch")
    try {
      var at = 1
      var applied = 0
      for (v in 0 until views) {
        if (at + 2 > ints.size) break
        val tag = ints[at]
        val records = ints[at + 1]
        val view = getView(tag)
        val next = if (view != null && visualWriter.bind(view)) {
          applied++
          val res = AnimatedWire.decodeRecords(ints, at + 2, records, visualWriter, ints.size)
          val st = (view as? EngineNode)?.node
          if (st != null && st.animatingMask != 0) animator.reapply(view, st)
          res
        } else {
          // View deleted or unmounted: skip its records safely without failing the rest of the batch.
          skipRecords(ints, at + 2, records)
        }
        if (next < 0) {
          Log.w("SvelteEngine", "visualBatch: malformed wire at view $v tag=$tag")
          break
        }
        at = next
      }
      visualBatches++
      visualViews += applied
    } finally {
      visualWriter.release()
      Trace.endSection()
    }
  }

  private fun skipRecords(ints: IntArray, at: Int, count: Int): Int {
    if (at < 0 || count < 0) return -1
    var i = at
    for (r in 0 until count) {
      if (i >= ints.size) return -1
      val size = AnimatedWire.recordSize(ints[i++])
      if (size < 0 || i + size > ints.size) return -1
      i += size
    }
    return i
  }

  private fun applyInteractiveState(tx: Transaction.InteractiveState) {
    val view = getView(tx.tag) ?: return
    val st = (view as? EngineNode)?.node ?: return
    InteractiveVisual.configure(view, st, tx.active, tx.focus, tx.focusActive, tx.disabled)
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
    handler.removeCallbacks(releaseHeld)
    transactions.release()
  }

  private val releaseHeld = Runnable { transactions.release() }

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
    val stillHeld = pool.sweep()
    flushDetachedDirectSlots()
    if (stillHeld || heldDirectSlots.isNotEmpty()) scheduleSweep()
  }
  private var sweepQueued = false

  private fun flushDetachedDirectSlots() {
    if (heldDirectSlots.isEmpty()) return
    val it = heldDirectSlots.entries.iterator()
    while (it.hasNext()) {
      val entry = it.next()
      if (!entry.key.isAttachedToWindow) {
        reclaimedDirectSlots.add(entry.value)
        it.remove()
      }
    }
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
    }
    if (StartupChrome.isOverlayShowing()) StartupChrome.dismissActivityOverlay()
    if (pool.hasHeld || heldDirectSlots.isNotEmpty()) {
      pool.sweep()
      flushDetachedDirectSlots()
    }
    BootBoost.release() // the first screen is being mounted: the start-up threads get their cores back
    Trace.beginSection("SvelteEngine.mount")
    val t0 = System.nanoTime()
    var decodeNs = 0L
    var createNs = 0L; var insertNs = 0L; var layoutNs = 0L; var deleteNs = 0L; var textsNs = 0L; var screensNs = 0L
    var create = 0; var update = 0; var layout = 0; var insert = 0; var remove = 0; var delete = 0
    // The surface changes when the Activity is recreated (a font-scale change): touches go to the one that mounts.
    if (root.surfaceId != surfaceId) {
      root.surfaceId = surfaceId
      if (lab.directEngine && surfaceId > 0 && root.width > 0 && root.height > 0) {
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
            (view as? EngineForeign)?.let { foreign.dropped(tag, it) }
            if (view is EngineScreen) dropPending(view)
            if (view != null) {
              // A direct child of the persistent EngineRoot never plays an exit transition
              // (exiting screens live inside EngineStack), so detach it immediately on OP_DELETE
              // to prevent a zombie root from blocking touches after Activity relaunch.
              if (view.parent === root) root.removeView(view)
              root.forgetPress(view)
              scrollDrive.viewDeleted(tag)
              animator.viewDeleted(tag)
              motion.viewDeleted(tag)
              gestureHost.viewDeleted(tag)
              earlyDirectReanimated.remove(tag)
              directLayoutAnimFlags.remove(tag)
              (view as? EngineNode)?.node?.interactive = null
              (view as? EngineNode)?.node?.reanimated = null
              viewsDeleted++
              deletedTags[deletedNext] = tag
              deletedAt[deletedNext] = SystemClock.uptimeMillis()
              deletedNext = (deletedNext + 1) % DELETED_TAGS
              // A text queued for a rebuild keeps its marker until the rebuild; forget it before the pool clears it.
              if (view is EngineText && view.builtWidth == -1) dirtyTexts.remove(view)
              if (view is EngineList) dirtyLists.remove(view)
              val held = pool.release(view)
              if (DirectHandle.isDirectTag(tag)) {
                val slot = DirectHandle.slotOf(tag)
                if (held || view.isAttachedToWindow) {
                  heldDirectSlots[view] = slot
                  scheduleSweep()
                } else {
                  reclaimedDirectSlots.add(slot)
                }
              } else if (held) {
                scheduleSweep()
              }
            } else if (DirectHandle.isDirectTag(tag)) {
              reclaimedDirectSlots.add(DirectHandle.slotOf(tag))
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
              (child.parent as? ViewGroup)?.removeView(child)
              // Fabric inserts top-down: the screen arrives before its subtree. Attaching it at the end of the batch
              // lets the subtree be built, measured and laid out detached, and starts the transition on a finished tree.
              if (parent is EngineStack && child is EngineScreen) pendingScreens.add(PendingScreen(parent, child, index))
              else {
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
            getView(tag)?.let { applyProps(it, kind, p, false) }
            update++
          }
          OP_UPDATE_LAYOUT -> {
            val d0 = System.nanoTime()
            val tag = ops[i]
            applyLayout(getView(tag), ops, i + 1)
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
              v.spec = Props.textSpecFrom(p)
              markDirty(v)
            } else if (v is EngineInput && kind == KIND_INPUT) {
              v.applyState(p.views)
            }
            update++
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
          t.rebuild()
        }
      } finally {
        textsNs = System.nanoTime() - t1
        Trace.endSection()
      }
      for (k in 0 until dirtyLists.size) dirtyLists[k].onBatchComplete()
      val t2 = System.nanoTime()
      flushScreens()
      screensNs = System.nanoTime() - t2
      // A view the keyboard follows may be in a modal now that the batch has put it in its place (a view is created and registered before it is inserted).
      if (insert > 0) keyboard.placed()
      expireEarlyAnimated()
    } finally {
      dirtyTexts.clear()
      dirtyLists.clear()
      pendingScreens.clear()
      pendingExits.clear()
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
    // Fabric's mount hooks (Reanimated drops removed nodes in its) only run when a mount is reported. Reported from the
    // next main-looper message, never from inside this batch: a commit made on the main thread (a size change in
    // `ReactSurfaceView.onMeasure`, a rotation) runs this batch inline from Fabric's `MountingCoordinator::pullTransaction`
    // with the coordinator's mutex held, and `UIManager::reportMount` takes that mutex again (a deadlock, an ANR after 5 s,
    // the landscape layout never applied).
    val mounted = surfaceId
    if (!lab.directEngine || (native?.foreignCount() ?: 0) > 0) {
      handler.post { native?.reportMount(mounted) }
    }
    events.induce()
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
    if (!dirtyTexts.contains(t)) dirtyTexts.add(t)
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
      KIND_PROGRESS -> EngineSpinner(context, p.views.spinnerStyle)
      KIND_IMAGE -> EngineImage(context)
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
      KIND_FOREIGN -> EngineForeign(context)
      KIND_LIST -> EngineList(context).also { it.native = native }
      KIND_SWIPE_ROW -> EngineSwipeRow(context).also { it.native = native }
      KIND_BLUR -> EngineBlur(context)
      KIND_MODAL -> EngineModal(context, root)
      else -> pooled(ViewPool.VIEW) { EngineView(context) }
    }
    (view as EngineNode).node.tag = tag
    // The id is the tag: react-native-gesture-handler finds the handlers of a view, and Reanimated and the events name it,
    // by `View.id`. A foreign frame has none; the view inside carries the tag (React Native set it). The id would also make
    // Android save and restore the view's state (an input's text, a scroll offset) across a recreation, which the tree
    // rebuilt by JavaScript does not want.
    if (view !is EngineForeign) view.id = GestureRules.viewId(tag)
    if (view.isSaveEnabled) view.isSaveEnabled = false
    viewsCreated++
    putView(tag, view)
    applyProps(view, kind, p, true)
    if (earlyAnimated.size() > 0) replayEarlyAnimated(tag, view)
    if (earlyDirectReanimated.size() > 0) replayEarlyDirectReanimated(tag, view)
    keyboard.viewCreated(tag)
    scrollDrive.viewCreated(tag)
    motion.viewCreated(tag)
    if (view is EngineForeign) foreign.created(tag, view)
  }

  private fun applyProps(view: View, kind: Int, p: PropSet, create: Boolean) {
    val node = (view as EngineNode).node
    Props.applyCommon(view, node, p, create)
    if (!create && node.animatingMask != 0) animator.reapply(view, node)
    when (view) {
      is EngineText -> if (create || p.textSeen) {
        val spec = Props.textSpecFrom(p)
        // A props-only update (no state in the transaction) keeps the content of the last state.
        val old = view.spec
        if (old != null && spec.fragments == null && spec.prepared == null) {
          spec.fragments = old.fragments
          spec.prepared = old.prepared
        }
        view.spec = spec
        markDirty(view)
      }
      is EngineInput -> view.apply(p.views, create)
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

  private fun applyLayout(view: View?, ops: IntArray, at: Int, suppressLayoutAnim: Boolean = false) {
    if (view == null) return
    val node = (view as EngineNode).node
    val hadFrame = node.hasFrame
    val oldL = node.l; val oldT = node.t; val oldW = node.w; val oldH = node.h
    val x = Float.fromBits(ops[at]); val y = Float.fromBits(ops[at + 1])
    val w = Float.fromBits(ops[at + 2]); val h = Float.fromBits(ops[at + 3])
    node.l = x.roundToInt(); node.t = y.roundToInt()
    node.r = (x + w).roundToInt(); node.b = (y + h).roundToInt()
    node.hasFrame = true
    val pl = Float.fromBits(ops[at + 4]); val pt = Float.fromBits(ops[at + 5])
    val pr = Float.fromBits(ops[at + 6]); val pb = Float.fromBits(ops[at + 7])
    val padChanged = pl != node.padL || pt != node.padT || pr != node.padR || pb != node.padB
    node.padL = pl; node.padT = pt; node.padR = pr; node.padB = pb
    val vis = if (ops[at + 8] == 1) View.GONE else View.VISIBLE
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
    } else if (view.visibility != vis) view.visibility = vis
    if (view is EngineText && (padChanged || view.builtWidth != (node.w - pl - pr).toInt() || view.heightMatters && view.builtHeight != (node.h - pt - pb).toInt())) markDirty(view)
    if (view is EngineInput) view.syncPadding()
    // A view of a detached subtree (a screen attached at the end of the batch, see flushScreens) is measured and laid
    // out once, with its screen: placing each view now would be repeated by every ancestor's own pass.
    if (!view.isAttachedToWindow) return
    val parent = view.parent
    if (parent is EngineList) markListDirty(parent)
    else if (parent is EngineView || parent is EngineRoot) Frames.place(view)
    else parent?.requestLayout()
    // Single-commit native FLIP: if armed and this attached view moved or resized, start the inverse transform now.
    if (hadFrame) animator.onLayoutChanged(view, node, oldL, oldT, oldW, oldH)
    // Direct Engine entering/layout worklets.
    if (!suppressLayoutAnim && DirectHandle.isDirectTag(node.tag)) {
      val lflags = directLayoutAnimFlags[node.tag] ?: 0
      if (lflags != 0) {
        val d = view.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
        val winW = root.width / d
        val winH = root.height / d
        if (!hadFrame && (lflags and 1) != 0) {
          native?.dispatchDirectLayoutAnim(
            node.tag, true,
            0f, 0f, 0f, 0f,
            node.l / d, node.t / d, node.w / d, node.h / d,
            winW, winH,
          )
        } else if (hadFrame && (lflags and 2) != 0 && (oldL != node.l || oldT != node.t || oldW != node.w || oldH != node.h)) {
          native?.dispatchDirectLayoutAnim(
            node.tag, false,
            oldL / d, oldT / d, oldW / d, oldH / d,
            node.l / d, node.t / d, node.w / d, node.h / d,
            winW, winH,
          )
        }
      }
    }
    // A toolbar item puts its snippet icon where the icon would be, not at Yoga's frame.
    if (parent is EngineToolbarItem) parent.placeSnippet()
  }
}

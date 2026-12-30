package expo.modules.svelteengine.views

import expo.modules.svelteengine.A11y
import expo.modules.svelteengine.FilterStyle

import android.view.View
import android.view.ViewGroup

/**
 * Free lists of deleted engine views, one per kind: the plain container ([EngineView] itself, not its subclasses),
 * [EngineText], [EngineScroll] and [EngineHScroll]. `MountingManager` hands every deleted view to [release] and asks
 * [obtain] before it constructs a new one, so a surface that keeps replacing rows or tiles stops creating views once
 * the pool is warm.
 *
 * Only views nobody can still reach come back. A view still attached to the window belongs to a subtree something
 * holds on to (a screen playing its exit, a layout animation): it is remembered and taken back by [sweep] once it has
 * been detached. One with an animation or a running scroll is not idle, and one with a child the engine did not create
 * (a foreign view) is left to its owner. Everything else is reset to the state of a new view before it is stored, so
 * [obtain] hands out views that need no cleanup. The pool is capped and main-thread only. Views of the other kinds are
 * not pooled: input, switch, image, spinner, modal, stack and screen hold platform state (IME, listeners, loaders,
 * back callbacks) that only their own files can clear.
 */
class ViewPool(private val capacity: Int = DEFAULT_CAPACITY) {
  private val free = Array(SLOTS) { ArrayList<View>(16) }
  /** Detached views awaiting incremental idle [reset] so large screen teardowns never stall a frame. */
  private val pending = Array(SLOTS) { ArrayList<View>(16) }
  private var pendingTotal = 0
  private var batchSyncResets = 0
  /** Deleted views that were still attached to the window; their tree is held by something that will let go. */
  private val held = ArrayList<View>()

  /** Resets the per-commit synchronous reset counter at the start of a mounting transaction. */
  fun beginBatch() {
    batchSyncResets = 0
  }

  /** A reset view of [slot] (one of the `VIEW`, `TEXT`, `SCROLL`, `HSCROLL` constants), or null when the pool has none. */
  fun obtain(slot: Int): View? {
    val list = free[slot]
    if (list.isNotEmpty()) return list.removeAt(list.size - 1)
    val pend = pending[slot]
    while (pend.isNotEmpty()) {
      val v = pend.removeAt(pend.size - 1)
      if (pendingTotal > 0) pendingTotal--
      if (reusable(v)) {
        reset(v)
        return v
      }
    }
    return null
  }

  /**
   * Takes a view the mutation stream deleted: stored now (or queued for incremental idle reset past
   * [SYNC_RESET_BUDGET] per commit), or remembered for [sweep] when it is still attached. Returns true ONLY when
   * the view is still attached and awaiting detach sweep (so Direct slot reclaim stays immediate for detached views).
   */
  fun release(view: View): Boolean {
    val slot = slotOf(view)
    if (slot < 0) return false
    if (view.isAttachedToWindow) {
      if (held.size >= MAX_HELD) return false
      held.add(view)
      return true
    }
    if (free[slot].size + pending[slot].size >= capacity) return false
    if (batchSyncResets < SYNC_RESET_BUDGET) {
      batchSyncResets++
      recycle(view)
    } else if (reusable(view)) {
      pending[slot].add(view)
      pendingTotal++
    }
    return false
  }

  /** Takes back the held views that have been detached since; true while some are still attached. */
  fun sweep(): Boolean {
    var i = held.size - 1
    while (i >= 0) {
      val view = held[i]
      if (!view.isAttachedToWindow) {
        held[i] = held[held.size - 1]
        held.removeAt(held.size - 1)
        val slot = slotOf(view)
        if (slot >= 0 && free[slot].size + pending[slot].size < capacity && reusable(view)) {
          pending[slot].add(view)
          pendingTotal++
        }
      }
      i--
    }
    return held.isNotEmpty()
  }

  /**
   * Incrementally resets queued detached views into [free] within [budgetNs] (always making at least 1 view
   * of progress when non-empty). Returns true while more pending views remain.
   */
  fun drainPending(budgetNs: Long = DRAIN_BUDGET_NS): Boolean {
    if (pendingTotal <= 0) return false
    val start = System.nanoTime()
    var drained = 0
    for (slot in 0 until SLOTS) {
      val pend = pending[slot]
      val list = free[slot]
      while (pend.isNotEmpty()) {
        val v = pend.removeAt(pend.size - 1)
        if (pendingTotal > 0) pendingTotal--
        if (list.size < capacity && reusable(v)) {
          reset(v)
          list.add(v)
        }
        drained++
        if (drained >= 1 && (System.nanoTime() - start) >= budgetNs) {
          return pendingTotal > 0
        }
      }
    }
    pendingTotal = 0
    return false
  }

  val hasHeld: Boolean get() = held.isNotEmpty()

  val hasPending: Boolean get() = pendingTotal > 0

  val heldCount: Int get() = held.size

  /** True when [view] was reset and stored; false leaves it to the garbage collector. */
  private fun recycle(view: View): Boolean {
    val slot = slotOf(view)
    if (slot < 0) return false
    val list = free[slot]
    if (list.size >= capacity || !reusable(view)) return false
    reset(view)
    list.add(view)
    return true
  }

  /** Drops every stored view (memory pressure). */
  fun clear() {
    for (list in free) list.clear()
    for (list in pending) list.clear()
    pendingTotal = 0
    held.clear()
  }

  val size: Int get() = free.sumOf { it.size } + pendingTotal

  private fun slotOf(view: View): Int = when (view.javaClass) {
    EngineView::class.java -> VIEW
    EngineText::class.java -> TEXT
    EngineScroll::class.java -> SCROLL
    EngineHScroll::class.java -> HSCROLL
    EngineImage::class.java -> IMAGE
    EngineSpinner::class.java -> spinnerSlot((view as EngineSpinner).styleCode)
    else -> -1
  }

  private fun reusable(view: View): Boolean {
    if (view.isAttachedToWindow || view.animation != null || view.hasTransientState()) return false
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) if (view.getChildAt(i) !is EngineNode) return false
    }
    return when (view) {
      is EngineScroll -> view.bridge.isIdle()
      is EngineHScroll -> view.bridge.isIdle()
      else -> true
    }
  }

  private fun reset(view: View) {
    val st = (view as EngineNode).node
    // The scroll offset goes first: ScrollView ignores scrollTo once its content is gone, and the bridge must not tell
    // JavaScript about a tag that no longer exists.
    when (view) {
      is EngineScroll -> view.resetForReuse()
      is EngineHScroll -> view.resetForReuse()
    }
    // Detach before the node state resets: parents count stacked children from the values the children carried when
    // they were added. A dead tree arrives parent first or child first; either order leaves both ends detached.
    // Use `*InLayout` variants on already-detached trees to avoid redundant requestLayout/invalidate storms.
    (view.parent as? ViewGroup)?.let { p ->
      if (p.isAttachedToWindow) p.removeView(view) else p.removeViewInLayout(view)
    }
    if (view is ViewGroup && view.childCount > 0) view.removeAllViewsInLayout()
    if (view is EngineText) view.clearForReuse()
    if (view is EngineImage) view.clearForReuse()
    if (view is EngineSpinner) view.clearForReuse()

    if (view.hasFocus()) view.clearFocus()
    if (view.alpha != 1f) view.alpha = 1f
    if (st.transformed || view.translationX != 0f || view.translationY != 0f || view.scaleX != 1f || view.scaleY != 1f || view.rotation != 0f) {
      view.translationX = 0f
      view.translationY = 0f
      view.scaleX = 1f
      view.scaleY = 1f
      view.rotation = 0f
    }
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
      if (view.isPivotSet) view.resetPivot()
    } else if (st.transformed) {
      view.pivotX = 0f
      view.pivotY = 0f
    }
    if (view.visibility != View.VISIBLE) view.visibility = View.VISIBLE
    if (view.elevation != 0f) view.elevation = 0f
    if (view is EngineView) {
      if (view.offscreenAlpha) view.offscreenAlpha = false
      view.resetPoolTransientState()
    }
    FilterStyle.apply(view, st, null)
    if (view.layerType != View.LAYER_TYPE_NONE) view.setLayerType(View.LAYER_TYPE_NONE, null)
    st.viewFlags = 0
    // React Native's drawables (shadows, borders) stay on the view, with what `NodeState` remembers they hold: the next node of a view that needs them rewrites what differs (`BoxStyle.apply`),
    // which costs far less than making them again, and one that does not takes them off (`Props.applyCommon`).
    A11y.setClickable(view, false)
    view.tag = null
    // The id is the node tag (MountingManager.createView): a pooled view has no node, and no gesture handler is found on it.
    view.id = View.NO_ID
    view.contentDescription = null
    val focusable = view is EngineScrollable
    if (view.isFocusable != focusable) view.isFocusable = focusable
    // A text is always read (what EngineText sets when it is made); the other kinds are automatic.
    val important = if (view is EngineText) View.IMPORTANT_FOR_ACCESSIBILITY_YES else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    if (view.importantForAccessibility != important) view.importantForAccessibility = important
    // The accessibility props: state, live region and the node publication (`st.reset()` below drops the records the delegate reads).
    if (view.isSelected) view.isSelected = false
    if (!view.isEnabled) view.isEnabled = true
    if (view.accessibilityLiveRegion != View.ACCESSIBILITY_LIVE_REGION_NONE) {
      view.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_NONE
    }
    st.reset()
    // The next measure and layout pass must run in full, whatever size this view had in its previous life.
    view.forceLayout()
  }

  companion object {
    const val VIEW = 0
    const val TEXT = 1
    const val SCROLL = 2
    const val HSCROLL = 3
    const val IMAGE = 4
    const val SPINNER_DEFAULT = 5
    const val SPINNER_SMALL = 6
    const val SPINNER_LARGE = 7
    private const val SLOTS = 8
    const val DEFAULT_CAPACITY = 512
    private const val MAX_HELD = 1024
    const val SYNC_RESET_BUDGET = 24
    const val DRAIN_BUDGET_NS = 1_500_000L

    fun spinnerSlot(styleCode: Int): Int = when (styleCode) {
      0 -> SPINNER_DEFAULT
      1 -> SPINNER_SMALL
      2 -> SPINNER_LARGE
      else -> -1
    }
  }
}

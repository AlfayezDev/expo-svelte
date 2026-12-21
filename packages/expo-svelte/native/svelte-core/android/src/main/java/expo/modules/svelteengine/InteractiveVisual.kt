package expo.modules.svelteengine

import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import expo.modules.svelteengine.views.EngineInput
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineScreen
import expo.modules.svelteengine.views.EngineText
import expo.modules.svelteengine.views.HitTest
import expo.modules.svelteengine.views.NodeState

/**
 * Main-thread Android adapter for [InteractiveVisualState]: applies frame-0 `active:` and `focus:` visual deltas
 * directly onto engine views without waiting for JS or cloning Fabric shadow nodes, and keeps base commits synced.
 */
internal object InteractiveVisual {
  private const val MAX_ANCESTOR_DEPTH = 256
  private val scratch = VisualSnapshot()
  /** Stays `false` on Direct Engine (which never calls `setInteractiveState`), letting [NativePressTracker] skip parent walks in O(1). */
  internal var anyConfigured = false

  /** Captures the view's currently drawn visual values as [iv]'s initial base snapshot when first attached. */
  private fun captureBase(view: View, st: NodeState, iv: InteractiveVisualState) {
    val density = view.resources.displayMetrics.density
    val invDensity = if (density > 0f) 1f / density else 1f
    val b = iv.base
    b.bg = st.bg
    b.opacity = view.alpha
    for (k in 0..3) b.radii[k] = st.radii[k] * invDensity
    b.borderColor = st.borderColor
    b.tx = view.translationX * invDensity
    b.ty = (view.translationY - st.drivenY) * invDensity
    b.sx = view.scaleX
    b.sy = view.scaleY
    b.rot = view.rotation
    b.zIndex = st.zIndex
    b.elevation = st.elevation * invDensity
    b.textColor = when (view) {
      is EngineInput -> view.currentTextColor
      is EngineText -> view.spec?.fragments?.firstOrNull()?.color ?: 0
      else -> 0
    }
  }

  /**
   * Registers or clears native visual deltas for [view]. Malformed wire buffers are ignored (fail-closed)
   * without corrupting existing view state.
   */
  fun configure(
    view: View,
    st: NodeState,
    activeInts: IntArray?,
    focusInts: IntArray?,
    focusActiveInts: IntArray?,
    disabled: Boolean,
  ) {
    val active = decodeOptional(activeInts)
    val focus = decodeOptional(focusInts)
    val focusActive = decodeOptional(focusActiveInts)
    if (active == null && focus == null && focusActive == null) {
      val existing = st.interactive ?: return
      val dirty = existing.configure(null, null, null, disabled)
      if (dirty != 0) applyResolved(view, st, existing, dirty)
      st.interactive = null
      return
    }
    anyConfigured = true
    var iv = st.interactive
    if (iv == null) {
      iv = InteractiveVisualState()
      captureBase(view, st, iv)
      if (view.isFocused) iv.setFocused(true)
      st.interactive = iv
    }
    val dirty = iv.configure(active, focus, focusActive, disabled)
    if (dirty != 0) applyResolved(view, st, iv, dirty)
  }

  /** Called synchronously at the end of `Props.applyCommon` when `st.interactive != null`. */
  fun onBaseCommon(view: View, st: NodeState, p: PropSet) {
    val iv = st.interactive ?: return
    val density = view.resources.displayMetrics.density
    val invDensity = if (density > 0f) 1f / density else 1f
    val b = iv.base
    b.bg = p.bg
    b.opacity = p.opacity
    for (k in 0..3) b.radii[k] = p.radii[k] * invDensity
    b.borderColor = p.borderColor
    b.tx = p.transform[0] * invDensity
    b.ty = p.transform[1] * invDensity
    b.sx = p.transform[2]
    b.sy = p.transform[3]
    b.rot = p.transform[4]
    b.zIndex = p.zIndex
    b.elevation = p.elevation * invDensity
    // `Props.applyCommon` just wrote base props onto the view; immediately re-apply active overrides before draw.
    val activeMask = iv.selectDelta()?.mask ?: 0
    if (activeMask != 0) applyResolved(view, st, iv, activeMask)
  }

  /** Called synchronously when `EngineInput.applyTextStyle` updates committed text color. */
  fun onBaseTextColor(view: View, st: NodeState, color: Int) {
    val iv = st.interactive ?: return
    iv.base.textColor = color
    if (iv.isOverridden(InteractiveVisualRules.MASK_TEXT_COLOR)) {
      applyResolved(view, st, iv, InteractiveVisualRules.MASK_TEXT_COLOR)
    }
  }

  fun setPressed(view: View, st: NodeState, pressed: Boolean) {
    val iv = st.interactive ?: return
    val dirty = iv.setPressed(pressed)
    if (dirty != 0) applyResolved(view, st, iv, dirty)
  }

  fun setFocused(view: View, st: NodeState, focused: Boolean) {
    val iv = st.interactive ?: return
    val dirty = iv.setFocused(focused)
    if (dirty != 0) applyResolved(view, st, iv, dirty)
  }

  private fun applyResolved(view: View, st: NodeState, iv: InteractiveVisualState, fieldsMask: Int) {
    val mask = iv.resolve(fieldsMask, scratch)
    if (mask == 0) return
    val density = view.resources.displayMetrics.density
    if (mask and InteractiveVisualRules.MASK_BG != 0) {
      AnimatedProps.writeBackground(view, st, scratch.bg)
    }
    if (mask and InteractiveVisualRules.MASK_OPACITY != 0 && view !is EngineScreen) {
      if (view.alpha != scratch.opacity) view.alpha = scratch.opacity
    }
    if (mask and InteractiveVisualRules.MASK_RADIUS != 0) {
      AnimatedProps.writeRadii(
        view, st,
        scratch.radii[0] * density, scratch.radii[1] * density,
        scratch.radii[2] * density, scratch.radii[3] * density,
      )
    }
    if (mask and InteractiveVisualRules.MASK_BORDER_COLOR != 0) {
      AnimatedProps.writeBorderColor(view, st, scratch.borderColor)
    }
    if (mask and InteractiveVisualRules.MASK_TRANSFORM != 0 && view !is EngineScreen) {
      Props.setTransform(
        view, st,
        scratch.tx * density, scratch.ty * density,
        scratch.sx, scratch.sy, scratch.rot,
      )
    }
    if (mask and (InteractiveVisualRules.MASK_Z_INDEX or InteractiveVisualRules.MASK_ELEVATION) != 0) {
      val z = if (mask and InteractiveVisualRules.MASK_Z_INDEX != 0) scratch.zIndex else st.zIndex
      val e = if (mask and InteractiveVisualRules.MASK_ELEVATION != 0) scratch.elevation * density else st.elevation
      Props.setStacking(view, st, z, e)
    }
    if (mask and InteractiveVisualRules.MASK_TEXT_COLOR != 0) {
      AnimatedProps.writeTextColor(view, scratch.textColor)
    }
  }

  private fun decodeOptional(ints: IntArray?): VisualSnapshot? {
    if (ints == null || ints.isEmpty()) return null
    val snap = VisualSnapshot()
    return if (InteractiveVisualRules.decodeDelta(ints, snap)) snap else null
  }
}

/**
 * UI-thread touch tracker owned by `EngineRoot` for frame-0 `active:` feedback.
 * Finds the innermost ancestor with a registered native `active:` delta at `ACTION_DOWN`, tracks its pointer
 * inside the 20 dp press-retention rect during `ACTION_MOVE`, and immediately clears press on up, cancel,
 * scroll/gesture takeover (`cancelActiveTouch`), or view deletion (`forget`).
 */
internal class NativePressTracker {
  private var activeView: View? = null
  private var pointerId: Int = -1
  private val local = FloatArray(2)

  fun onDown(root: ViewGroup, target: View, ev: MotionEvent) {
    clear()
    if (!InteractiveVisual.anyConfigured) return
    var v: View? = target
    var steps = 0
    while (v != null && v !== root && steps < 256) {
      val st = (v as? EngineNode)?.node
      val iv = st?.interactive
      if (iv != null && iv.hasActive && !iv.disabled) {
        activeView = v
        pointerId = ev.getPointerId(0)
        InteractiveVisual.setPressed(v, st, true)
        return
      }
      v = v.parent as? View
      steps++
    }
  }

  fun onMove(root: ViewGroup, ev: MotionEvent, density: Float) {
    val v = activeView ?: return
    val st = (v as? EngineNode)?.node ?: run { clear(); return }
    val idx = ev.findPointerIndex(pointerId)
    if (idx < 0) {
      clear()
      return
    }
    HitTest.toLocal(root, v, ev.getX(idx), ev.getY(idx), local)
    val inside = InteractiveVisualRules.isInsideRetention(
      local[0], local[1],
      v.width.toFloat(), v.height.toFloat(),
      InteractiveVisualRules.DEFAULT_RETENTION_DP * density,
    )
    InteractiveVisual.setPressed(v, st, inside)
  }

  fun onPointerUp(ev: MotionEvent) {
    if (activeView == null) return
    if (ev.getPointerId(ev.actionIndex) == pointerId) clear()
  }

  fun clear() {
    val v = activeView ?: return
    activeView = null
    pointerId = -1
    val st = (v as? EngineNode)?.node ?: return
    InteractiveVisual.setPressed(v, st, false)
  }

  fun forget(view: View) {
    if (activeView === view) {
      activeView = null
      pointerId = -1
    }
  }
}

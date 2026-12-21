package expo.modules.svelteengine

import android.util.Log
import android.util.SparseArray
import android.view.View
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineScreen
import expo.modules.svelteengine.views.EngineScroll
import expo.modules.svelteengine.views.NodeState

/**
 * UI-thread scroll-driven visual controller (`SvelteEngine.scrollDrive`).
 * Mirrors [KeyboardDrive]: JavaScript registers declarative bindings once by `(scrollTag, targetTag)`;
 * every frame of scrolling updates target views synchronously inside `ScrollBridge.onScrollChanged`
 * on Android's main thread with zero JS wakeups, zero Fabric commits, and zero per-frame allocations.
 */
class ScrollDrive(private val viewFor: (Int) -> View?) {
  companion object {
    private const val TAG = "SvelteEngine"

    /**
     * Composes a target view's scroll-driven transform overlay on top of its committed base
     * transform (`st.baseTx..baseRot`) and keyboard offset (`st.drivenY`).
     */
    fun reapplyTransform(view: View, st: NodeState) {
      if (view is EngineScreen) return
      val ov = st.scrollOverlay ?: return
      if (ov.mask and ScrollRules.MASK_TRANSFORM == 0) return
      val tx = st.baseTx + if (ov.mask and ScrollRules.MASK_TX != 0) ov.txPx else 0f
      val ty = st.baseTy + st.drivenY + if (ov.mask and ScrollRules.MASK_TY != 0) ov.tyPx else 0f
      val sx = if (ov.mask and ScrollRules.MASK_SX != 0) ov.sx else st.baseSx
      val sy = if (ov.mask and ScrollRules.MASK_SY != 0) ov.sy else st.baseSy
      val rot = st.baseRot + if (ov.mask and ScrollRules.MASK_ROT != 0) ov.rot else 0f
      val identity = tx == 0f && ty == 0f && sx == 1f && sy == 1f && rot == 0f
      view.translationX = tx
      view.translationY = ty
      view.scaleX = sx
      view.scaleY = sy
      view.rotation = rot
      st.transformed = !identity
      if (!identity) Props.applyPivot(view, st)
    }

    /** Composes scroll-driven opacity over committed `st.baseOpacity`. */
    fun reapplyOpacity(view: View, st: NodeState) {
      if (view is EngineScreen) return
      val ov = st.scrollOverlay ?: return
      if (ov.mask and ScrollRules.MASK_OPACITY == 0) return
      if (view.alpha != ov.opacity) view.alpha = ov.opacity
    }
  }

  private class Binding(
    val id: Int,
    val scrollTag: Int,
    val targetTag: Int,
    val kind: Int,
    val axis: Int,
    val prop: Int,
    val inputs: FloatArray,
    val outputs: FloatArray,
    val colors: IntArray,
    val count: Int,
    val extrapLeft: Int,
    val extrapRight: Int,
    val p0: Float,
    val p1: Float,
    val flag: Boolean,
  ) {
    val hideState = if (kind == ScrollRules.KIND_HIDE) ScrollRules.HideState() else null
    val thresholdState = if (kind == ScrollRules.KIND_THRESHOLD) ScrollRules.ThresholdState() else null
  }

  private class EarlyCmd(val scrollTag: Int, val targetTag: Int, val op: String, val args: List<Any?>)

  /** Active bindings keyed by `scrollTag`. */
  private val byScroll = SparseArray<ArrayList<Binding>>(4)
  /** Pending registrations waiting for either `scrollTag` or `targetTag` to mount. */
  private val early = ArrayList<EarlyCmd>(4)
  /** Reusable per-scroll scratch list of touched target tags (zero alloc per scroll frame). */
  private val touchedTargets = IntArray(ScrollRules.MAX_BINDINGS_PER_SCROLL)

  /** Emitted to JS only when a `threshold` binding crosses its hysteresis boundary: `(scrollTag, targetTag, bindingId, above)`. */
  var onThreshold: ((Int, Int, Int, Boolean) -> Unit)? = null

  /** Handles `SvelteEngine.scrollDrive(scrollTag, targetTag, op, args)` on the main thread. */
  fun command(scrollTag: Int, targetTag: Int, op: String, args: List<Any?>) {
    if (op == "unbind" || op == "release") {
      val id = (args.getOrNull(0) as? Number)?.toInt() ?: -1
      removeEarly(scrollTag, targetTag, id)
      unbind(scrollTag, targetTag, id)
      return
    }
    val scrollView = viewFor(scrollTag)
    val needsTarget = op != "threshold" && targetTag > 0
    val targetView = if (needsTarget) viewFor(targetTag) else null
    if (scrollView == null || (needsTarget && targetView == null)) {
      if (early.size >= ScrollRules.MAX_EARLY_REGISTRATIONS) early.removeAt(0)
      early.add(EarlyCmd(scrollTag, targetTag, op, args))
      return
    }
    val binding = parseBinding(scrollTag, targetTag, op, args)
    if (binding == null) {
      Log.w(TAG, "scrollDrive: invalid '$op' for scroll=$scrollTag target=$targetTag")
      return
    }
    attachBinding(scrollView, binding)
    evaluateScroll(scrollTag, scrollView)
  }

  /** Replays any early registrations waiting for [tag] (as either scroll container or driven target). */
  fun viewCreated(tag: Int) {
    if (early.isEmpty()) return
    var i = 0
    while (i < early.size) {
      val cmd = early[i]
      if (cmd.scrollTag == tag || cmd.targetTag == tag) {
        val scrollView = viewFor(cmd.scrollTag)
        val needsTarget = cmd.op != "threshold" && cmd.targetTag > 0
        val targetView = if (needsTarget) viewFor(cmd.targetTag) else null
        if (scrollView != null && (!needsTarget || targetView != null)) {
          early.removeAt(i)
          command(cmd.scrollTag, cmd.targetTag, cmd.op, cmd.args)
          continue
        }
      }
      i++
    }
  }

  /** Cleans up bindings referencing a deleted scroll container or driven target view. */
  fun viewDeleted(tag: Int) {
    if (early.isNotEmpty()) {
      for (i in early.size - 1 downTo 0) {
        val c = early[i]
        if (c.scrollTag == tag || c.targetTag == tag) early.removeAt(i)
      }
    }
    val owned = byScroll.get(tag)
    if (owned != null) {
      byScroll.remove(tag)
      for (i in 0 until owned.size) restoreTargetIfUnused(owned[i].targetTag)
    }
    for (s in byScroll.size() - 1 downTo 0) {
      val scrollTag = byScroll.keyAt(s)
      val list = byScroll.valueAt(s)
      var removed = false
      for (i in list.size - 1 downTo 0) {
        if (list[i].targetTag == tag) { list.removeAt(i); removed = true }
      }
      if (removed && list.isEmpty()) {
        byScroll.removeAt(s)
        detachListener(viewFor(scrollTag))
      }
    }
  }

  fun clear() {
    early.clear()
    for (s in 0 until byScroll.size()) detachListener(viewFor(byScroll.keyAt(s)))
    byScroll.clear()
  }

  private fun removeEarly(scrollTag: Int, targetTag: Int, bindingId: Int) {
    if (early.isEmpty()) return
    for (i in early.size - 1 downTo 0) {
      val c = early[i]
      val matchScroll = scrollTag <= 0 || c.scrollTag == scrollTag
      val matchTarget = targetTag <= 0 || c.targetTag == targetTag
      val matchId = bindingId < 0 || ((c.args.getOrNull(0) as? Number)?.toInt() == bindingId)
      if (matchScroll && matchTarget && matchId) early.removeAt(i)
    }
  }

  private fun unbind(scrollTag: Int, targetTag: Int, bindingId: Int) {
    val startIdx = if (scrollTag > 0) byScroll.indexOfKey(scrollTag) else 0
    if (scrollTag > 0 && startIdx < 0) return
    val endIdx = if (scrollTag > 0) startIdx else byScroll.size() - 1
    for (s in endIdx downTo startIdx) {
      val sTag = byScroll.keyAt(s)
      val list = byScroll.valueAt(s)
      for (i in list.size - 1 downTo 0) {
        val b = list[i]
        val matchTarget = targetTag <= 0 || b.targetTag == targetTag
        val matchId = bindingId < 0 || b.id == bindingId
        if (matchTarget && matchId) {
          list.removeAt(i)
          restoreTargetIfUnused(b.targetTag)
        }
      }
      if (list.isEmpty()) {
        byScroll.removeAt(s)
        detachListener(viewFor(sTag))
      } else {
        viewFor(sTag)?.let { evaluateScroll(sTag, it) }
      }
    }
  }

  private fun restoreTargetIfUnused(targetTag: Int) {
    if (targetTag <= 0) return
    val view = viewFor(targetTag) ?: return
    val st = (view as? EngineNode)?.node ?: return
    // Check if any remaining binding still targets this view.
    for (s in 0 until byScroll.size()) {
      val list = byScroll.valueAt(s)
      for (i in 0 until list.size) if (list[i].targetTag == targetTag) return
    }
    val ov = st.scrollOverlay ?: return
    val prevMask = ov.mask
    st.scrollOverlay = null
    if (view !is EngineScreen) {
      if (prevMask and ScrollRules.MASK_OPACITY != 0 && view.alpha != st.baseOpacity) view.alpha = st.baseOpacity
      if (prevMask and ScrollRules.MASK_TRANSFORM != 0) {
        Props.setTransform(view, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
      }
    }
  }

  private fun attachBinding(scrollView: View, binding: Binding) {
    val list = byScroll.get(binding.scrollTag) ?: ArrayList<Binding>(4).also { byScroll.put(binding.scrollTag, it) }
    // Replace any existing binding with the same id.
    for (i in list.size - 1 downTo 0) {
      if (list[i].id == binding.id) list.removeAt(i)
    }
    if (list.size >= ScrollRules.MAX_BINDINGS_PER_SCROLL) {
      Log.w(TAG, "scrollDrive: max bindings (${ScrollRules.MAX_BINDINGS_PER_SCROLL}) reached for scroll=${binding.scrollTag}")
      return
    }
    list.add(binding)
    attachListener(binding.scrollTag, scrollView)
  }

  private fun attachListener(scrollTag: Int, scrollView: View) {
    val cb: (Int, Int) -> Unit = { sx, sy -> onScrollPx(scrollTag, scrollView, sx, sy) }
    when (scrollView) {
      is EngineScroll -> scrollView.bridge.driveListener = cb
      is EngineHScroll -> scrollView.bridge.driveListener = cb
      is EngineList -> scrollView.driveListener = cb
    }
  }

  private fun detachListener(scrollView: View?) {
    when (scrollView) {
      is EngineScroll -> scrollView.bridge.driveListener = null
      is EngineHScroll -> scrollView.bridge.driveListener = null
      is EngineList -> scrollView.driveListener = null
    }
  }

  private fun evaluateScroll(scrollTag: Int, scrollView: View) {
    if (scrollView is EngineList) {
      onScrollPx(scrollTag, scrollView, scrollView.currentScrollXPx, scrollView.currentScrollYPx)
    } else {
      onScrollPx(scrollTag, scrollView, scrollView.scrollX, scrollView.scrollY)
    }
  }

  /** Hot path: runs synchronously on UI thread on every `onScrollChanged` frame. Zero allocations. */
  private fun onScrollPx(scrollTag: Int, scrollView: View, scrollXPx: Int, scrollYPx: Int) {
    val list = byScroll.get(scrollTag) ?: return
    val count = list.size
    if (count == 0) return
    val density = scrollView.resources.displayMetrics.density
    val invDensity = if (density > 0f) 1f / density else 1f
    val xDp = scrollXPx * invDensity
    val yDp = scrollYPx * invDensity

    // Pass 1: reset masks of touched target overlays once.
    var touchedCount = 0
    for (i in 0 until count) {
      val b = list[i]
      if (b.kind == ScrollRules.KIND_THRESHOLD) continue
      val tTag = b.targetTag
      var seen = false
      for (k in 0 until touchedCount) if (touchedTargets[k] == tTag) { seen = true; break }
      if (!seen && touchedCount < touchedTargets.size) {
        touchedTargets[touchedCount++] = tTag
        val tv = viewFor(tTag)
        val st = (tv as? EngineNode)?.node
        st?.scrollOverlay?.mask = 0
      }
    }

    // Pass 2: evaluate every binding and accumulate into each target's ScrollDriveOverlay.
    for (i in 0 until count) {
      val b = list[i]
      val scrollDp = if (b.axis == ScrollRules.AXIS_X) xDp else yDp
      if (b.kind == ScrollRules.KIND_THRESHOLD) {
        val state = b.thresholdState ?: continue
        val cross = ScrollRules.stepThreshold(scrollDp, b.p0, b.p1, state)
        if (cross != 0) onThreshold?.invoke(b.scrollTag, b.targetTag, b.id, cross > 0)
        continue
      }
      val tv = viewFor(b.targetTag) ?: continue
      val st = (tv as? EngineNode)?.node ?: continue
      val ov = st.scrollOverlay ?: ScrollDriveOverlay().also { st.scrollOverlay = it }
      val tDensity = tv.resources.displayMetrics.density
      when (b.kind) {
        ScrollRules.KIND_INTERPOLATE -> {
          val v = ScrollRules.interpolate(scrollDp, b.inputs, b.outputs, b.count, b.extrapLeft, b.extrapRight)
          writeScalarOverlay(ov, b.prop, v, tDensity)
        }
        ScrollRules.KIND_COLOR -> {
          val c = ScrollRules.interpolateColor(scrollDp, b.inputs, b.colors, b.count)
          if (b.prop == ScrollRules.PROP_BORDER_COLOR) {
            ov.borderColor = c
            ov.mask = ov.mask or ScrollRules.MASK_BORDER_COLOR
          } else {
            ov.bg = c
            ov.mask = ov.mask or ScrollRules.MASK_BG
          }
        }
        ScrollRules.KIND_STICKY -> {
          val offDp = ScrollRules.stickyOffset(scrollDp, b.p0, b.p1)
          if (b.axis == ScrollRules.AXIS_X) {
            ov.txPx = offDp * tDensity
            ov.mask = ov.mask or ScrollRules.MASK_TX
          } else {
            ov.tyPx = offDp * tDensity
            ov.mask = ov.mask or ScrollRules.MASK_TY
          }
        }
        ScrollRules.KIND_HIDE -> {
          val hs = b.hideState ?: continue
          val offDp = ScrollRules.stepHide(scrollDp, b.p0, b.p1, b.flag, hs)
          ov.tyPx = offDp * tDensity
          ov.mask = ov.mask or ScrollRules.MASK_TY
        }
      }
    }

    // Pass 3: commit composed overlays directly onto each touched Android View.
    for (k in 0 until touchedCount) {
      val tv = viewFor(touchedTargets[k]) ?: continue
      val st = (tv as? EngineNode)?.node ?: continue
      val ov = st.scrollOverlay ?: continue
      applyOverlayToView(tv, st, ov)
    }
  }

  private fun writeScalarOverlay(ov: ScrollDriveOverlay, prop: Int, value: Float, density: Float) {
    when (prop) {
      ScrollRules.PROP_OPACITY -> { ov.opacity = value.coerceIn(0f, 1f); ov.mask = ov.mask or ScrollRules.MASK_OPACITY }
      ScrollRules.PROP_TX -> { ov.txPx = value * density; ov.mask = ov.mask or ScrollRules.MASK_TX }
      ScrollRules.PROP_TY -> { ov.tyPx = value * density; ov.mask = ov.mask or ScrollRules.MASK_TY }
      ScrollRules.PROP_SX -> { ov.sx = value; ov.mask = ov.mask or ScrollRules.MASK_SX }
      ScrollRules.PROP_SY -> { ov.sy = value; ov.mask = ov.mask or ScrollRules.MASK_SY }
      ScrollRules.PROP_ROT -> { ov.rot = value; ov.mask = ov.mask or ScrollRules.MASK_ROT }
      ScrollRules.PROP_RADIUS -> { ov.radiusPx = value.coerceAtLeast(0f) * density; ov.mask = ov.mask or ScrollRules.MASK_RADIUS }
    }
  }

  private fun applyOverlayToView(view: View, st: NodeState, ov: ScrollDriveOverlay) {
    if (view is EngineScreen) return
    val m = ov.mask
    if (m and ScrollRules.MASK_OPACITY != 0 && view.alpha != ov.opacity) view.alpha = ov.opacity
    if (m and ScrollRules.MASK_TRANSFORM != 0) reapplyTransform(view, st)
    if (m and ScrollRules.MASK_BG != 0) AnimatedProps.writeBackground(view, st, ov.bg)
    if (m and ScrollRules.MASK_RADIUS != 0) AnimatedProps.writeRadii(view, st, ov.radiusPx, ov.radiusPx, ov.radiusPx, ov.radiusPx)
    if (m and ScrollRules.MASK_BORDER_COLOR != 0) AnimatedProps.writeBorderColor(view, st, ov.borderColor)
  }

  private fun parseBinding(scrollTag: Int, targetTag: Int, op: String, args: List<Any?>): Binding? {
    fun intAt(i: Int, def: Int = 0) = (args.getOrNull(i) as? Number)?.toInt() ?: def
    fun floatAt(i: Int, def: Float = 0f) = (args.getOrNull(i) as? Number)?.toFloat() ?: def
    fun boolAt(i: Int, def: Boolean = true) = args.getOrNull(i) as? Boolean ?: def
    val id = intAt(0, -1)
    if (id < 0) return null
    val axis = if (intAt(1, 0) == ScrollRules.AXIS_X) ScrollRules.AXIS_X else ScrollRules.AXIS_Y
    return when (op) {
      "interpolate" -> {
        val prop = intAt(2, -1)
        val rawIn = args.getOrNull(3) as? List<*> ?: return null
        val rawOut = args.getOrNull(4) as? List<*> ?: return null
        val n = minOf(rawIn.size, rawOut.size, ScrollRules.MAX_STOPS)
        val ins = FloatArray(n) { (rawIn[it] as? Number)?.toFloat() ?: Float.NaN }
        val outs = FloatArray(n) { (rawOut[it] as? Number)?.toFloat() ?: 0f }
        if (!ScrollRules.validInputs(ins, n) || ScrollRules.maskForProp(prop) == 0) return null
        Binding(id, scrollTag, targetTag, ScrollRules.KIND_INTERPOLATE, axis, prop, ins, outs, IntArray(0), n, intAt(5, 0), intAt(6, 0), 0f, 0f, false)
      }
      "color" -> {
        val prop = intAt(2, ScrollRules.PROP_BG)
        val rawIn = args.getOrNull(3) as? List<*> ?: return null
        val rawColors = args.getOrNull(4) as? List<*> ?: return null
        val n = minOf(rawIn.size, rawColors.size, ScrollRules.MAX_STOPS)
        val ins = FloatArray(n) { (rawIn[it] as? Number)?.toFloat() ?: Float.NaN }
        val cols = IntArray(n) { (rawColors[it] as? Number)?.toLong()?.toInt() ?: 0 }
        if (!ScrollRules.validInputs(ins, n)) return null
        Binding(id, scrollTag, targetTag, ScrollRules.KIND_COLOR, axis, prop, ins, FloatArray(0), cols, n, 0, 0, 0f, 0f, false)
      }
      "sticky" -> {
        val startDp = floatAt(2, 0f)
        val endDp = floatAt(3, Float.NaN)
        Binding(id, scrollTag, targetTag, ScrollRules.KIND_STICKY, axis, ScrollRules.PROP_TY, FloatArray(0), FloatArray(0), IntArray(0), 0, 0, 0, startDp, endDp, false)
      }
      "hide" -> {
        val heightDp = floatAt(2, 0f)
        val thresholdDp = floatAt(3, 8f)
        val hideUp = boolAt(4, true)
        Binding(id, scrollTag, targetTag, ScrollRules.KIND_HIDE, axis, ScrollRules.PROP_TY, FloatArray(0), FloatArray(0), IntArray(0), 0, 0, 0, heightDp, thresholdDp, hideUp)
      }
      "threshold" -> {
        val thresholdDp = floatAt(2, 0f)
        val hysteresisDp = floatAt(3, 4f)
        Binding(id, scrollTag, targetTag, ScrollRules.KIND_THRESHOLD, axis, 0, FloatArray(0), FloatArray(0), IntArray(0), 0, 0, 0, thresholdDp, hysteresisDp, false)
      }
      else -> null
    }
  }
}

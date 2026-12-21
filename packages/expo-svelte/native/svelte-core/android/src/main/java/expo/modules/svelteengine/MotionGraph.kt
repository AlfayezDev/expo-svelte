package expo.modules.svelteengine

import android.util.SparseArray
import android.view.Choreographer
import android.view.View
import android.view.View.MeasureSpec
import expo.modules.svelteengine.views.DirectReanimatedState
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineScroll
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Native UI-thread motion graph (`MotionGraph`).
 *
 * Drives springs, timings, cubic beziers, sequences, decays, derived DAG expressions,
 * scroll-bound values, keyboard-bound values, and gesture-bound values on Android's
 * [Choreographer] directly into [DirectReanimatedState] and live view bounds with zero
 * per-frame heap allocations.
 */
class MotionGraph(private val viewFor: (Int) -> View?) {
  val state = MotionGraphRules.GraphState()
  var onFinish: ((id: Int, seq: Int, finished: Boolean, value: Float) -> Unit)? = null

  private var running = false
  private var lastFrameNanos = 0L

  // Reusable zero-alloc scratch arrays for DirectReanimatedState merges
  private val scratchFloats = FloatArray(16)
  private val scratchInts = IntArray(8)

  // Scroll bindings: scrollTag -> list of (valueId, axis, clampMaxFlag, maxDp)
  private class ScrollLink(val scrollTag: Int, val valueId: Int, val axis: Int, val clampMax: Boolean, val maxDp: Float)
  private val scrollLinks = SparseArray<ArrayList<ScrollLink>>(4)
  private val earlyScrollLinks = ArrayList<ScrollLink>(4)

  // Keyboard bindings: list of (heightId, progressId)
  private class KeyboardLink(val heightId: Int, val progressId: Int)
  private val keyboardLinks = ArrayList<KeyboardLink>(4)
  private var lastKbHeightDp = 0f
  private var lastKbProgress = 0f

  private val frameCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!running) return
      val dtSec = if (lastFrameNanos == 0L) 1f / 60f else ((frameTimeNanos - lastFrameNanos) * 1e-9f).coerceIn(0f, 0.05f)
      lastFrameNanos = frameTimeNanos
      state.step(dtSec)
      applyDirtyTargets()
      flushFinishes()
      if (state.activeAnimCount > 0) {
        Choreographer.getInstance().postFrameCallback(this)
      } else {
        running = false
        lastFrameNanos = 0L
      }
    }
  }

  private fun ensureRunning() {
    if (!running && state.activeAnimCount > 0) {
      running = true
      lastFrameNanos = 0L
      Choreographer.getInstance().postFrameCallback(frameCallback)
    }
  }

  /** Applies a packed typed batch from `__svelteDirectEngine.motionBatch(ints, floats)` on the UI thread. */
  fun applyBatch(ints: IntArray, floats: FloatArray) {
    var ii = 0
    var fi = 0
    val iLen = ints.size
    val fLen = floats.size
    var needsEval = false

    while (ii < iLen) {
      val cmd = ints[ii++]
      when (cmd) {
        MotionGraphRules.CMD_CREATE_VALUE -> {
          if (ii + 1 > iLen || fi + 1 > fLen) break
          val id = ints[ii++]
          val initVal = floats[fi++]
          if (state.createValue(id, initVal)) needsEval = true
        }
        MotionGraphRules.CMD_SET_VALUE -> {
          if (ii + 1 > iLen || fi + 1 > fLen) break
          val id = ints[ii++]
          val v = floats[fi++]
          if (state.setValue(id, v)) needsEval = true
        }
        MotionGraphRules.CMD_TIMING -> {
          if (ii + 4 > iLen || fi + 6 > fLen) break
          val id = ints[ii++]; val seq = ints[ii++]; val easing = ints[ii++]; val delayMs = ints[ii++].toFloat()
          val toVal = floats[fi++]; val durMs = floats[fi++]
          val bx1 = floats[fi++]; val by1 = floats[fi++]; val bx2 = floats[fi++]; val by2 = floats[fi++]
          if (state.startTiming(id, seq, toVal, durMs, easing, delayMs, bx1, by1, bx2, by2)) needsEval = true
        }
        MotionGraphRules.CMD_SPRING -> {
          if (ii + 3 > iLen || fi + 7 > fLen) break
          val id = ints[ii++]; val seq = ints[ii++]; val clamp = ints[ii++] != 0
          val toVal = floats[fi++]; val stiff = floats[fi++]; val damp = floats[fi++]; val mass = floats[fi++]
          val vel = floats[fi++]; val rDisp = floats[fi++]; val rSpeed = floats[fi++]
          if (state.startSpring(id, seq, toVal, stiff, damp, mass, vel, clamp, rDisp, rSpeed)) needsEval = true
        }
        MotionGraphRules.CMD_DECAY -> {
          if (ii + 2 > iLen || fi + 4 > fLen) break
          val id = ints[ii++]; val seq = ints[ii++]
          val vel = floats[fi++]; val decel = floats[fi++]; val cMin = floats[fi++]; val cMax = floats[fi++]
          if (state.startDecay(id, seq, vel, decel, cMin, cMax)) needsEval = true
        }
        MotionGraphRules.CMD_SEQUENCE_STEP -> {
          if (ii + 5 > iLen || fi + 7 > fLen) break
          val id = ints[ii++]; val seq = ints[ii++]; val animKind = ints[ii++]
          val easingOrClamp = ints[ii++]; val delayMs = ints[ii++].toFloat()
          val toVal = floats[fi++]; val p0 = floats[fi++]; val p1 = floats[fi++]; val p2 = floats[fi++]
          val p3 = floats[fi++]; val p4 = floats[fi++]; val p5 = floats[fi++]
          if (animKind == MotionGraphRules.ANIM_TIMING) {
            state.enqueueSequenceTiming(id, seq, toVal, p0, easingOrClamp, delayMs, p1, p2, p3, p4)
          } else if (animKind == MotionGraphRules.ANIM_SPRING) {
            state.enqueueSequenceSpring(id, seq, toVal, p0, p1, p2, easingOrClamp != 0, p3, p4)
          }
          needsEval = true
        }
        MotionGraphRules.CMD_CANCEL -> {
          if (ii + 1 > iLen) break
          state.cancel(ints[ii++])
        }
        MotionGraphRules.CMD_RELEASE_NODE -> {
          if (ii + 1 > iLen) break
          val id = ints[ii++]
          state.releaseNode(id)
          removeScrollLinksForValue(id)
          keyboardLinks.removeAll { it.heightId == id || it.progressId == id }
        }
        MotionGraphRules.CMD_DERIVE -> {
          if (ii + 6 > iLen || fi + 2 > fLen) break
          val outId = ints[ii++]; val op = ints[ii++]; val aId = ints[ii++]; val bId = ints[ii++]
          val sc = ints[ii++].coerceIn(0, MotionGraphRules.MAX_STOPS); val extrap = ints[ii++]
          val p0 = floats[fi++]; val p1 = floats[fi++]
          if (fi + sc * 2 > fLen) break
          var ins: FloatArray? = null
          var outs: FloatArray? = null
          if (sc > 0) {
            ins = FloatArray(sc) { floats[fi + it] }
            fi += sc
            outs = FloatArray(sc) { floats[fi + it] }
            fi += sc
          }
          if (state.defineDerived(outId, op, aId, bId, p0, p1, sc, extrap, ins, outs)) needsEval = true
        }
        MotionGraphRules.CMD_BIND_PROP -> {
          if (ii + 6 > iLen) break
          val bid = ints[ii++]; val targetTag = ints[ii++]; val propCode = ints[ii++]
          val valueId = ints[ii++]; val sc = ints[ii++].coerceIn(0, MotionGraphRules.MAX_STOPS); val extrap = ints[ii++]
          val isColor = propCode == MotionGraphRules.PROP_BG_COLOR ||
            propCode == MotionGraphRules.PROP_BORDER_COLOR ||
            propCode == MotionGraphRules.PROP_TEXT_COLOR
          var ins: FloatArray? = null
          var outs: FloatArray? = null
          var cols: IntArray? = null
          if (sc > 0) {
            if (isColor) {
              if (fi + sc > fLen || ii + sc > iLen) break
              ins = FloatArray(sc) { floats[fi + it] }; fi += sc
              cols = IntArray(sc) { ints[ii + it] }; ii += sc
            } else {
              if (fi + sc * 2 > fLen) break
              ins = FloatArray(sc) { floats[fi + it] }; fi += sc
              outs = FloatArray(sc) { floats[fi + it] }; fi += sc
            }
          }
          if (state.bindProp(bid, targetTag, propCode, valueId, sc, extrap, ins, outs, cols)) needsEval = true
        }
        MotionGraphRules.CMD_UNBIND_PROP -> {
          if (ii + 1 > iLen) break
          state.unbindProp(ints[ii++])
        }
        MotionGraphRules.CMD_UNBIND_TAG -> {
          if (ii + 1 > iLen) break
          val tag = ints[ii++]
          state.unbindTag(tag)
          restoreViewOverrides(tag)
        }
        MotionGraphRules.CMD_BIND_SCROLL -> {
          if (ii + 4 > iLen || fi + 1 > fLen) break
          val scrollTag = ints[ii++]; val valueId = ints[ii++]; val axis = ints[ii++]; val clampFlag = ints[ii++] != 0
          val maxDp = floats[fi++]
          attachScrollLink(ScrollLink(scrollTag, valueId, axis, clampFlag, maxDp))
          needsEval = true
        }
        MotionGraphRules.CMD_BIND_KEYBOARD -> {
          if (ii + 2 > iLen) break
          val hId = ints[ii++]; val pId = ints[ii++]
          keyboardLinks.removeAll { it.heightId == hId && it.progressId == pId }
          if (hId > 0 || pId > 0) {
            keyboardLinks.add(KeyboardLink(hId, pId))
            if (hId > 0) state.setValue(hId, lastKbHeightDp)
            if (pId > 0) state.setValue(pId, lastKbProgress)
            needsEval = true
          }
        }
        else -> break
      }
    }

    if (needsEval) {
      state.evaluateGraph()
      applyDirtyTargets()
    }
    flushFinishes()
    ensureRunning()
  }

  /** Called synchronously on UI thread by `EngineGestureHost` during drag/pinch frames. */
  fun setFromGesture(id: Int, value: Float) {
    if (id <= 0) return
    if (state.setValue(id, value)) {
      state.evaluateGraph()
      applyDirtyTargets()
    }
  }

  fun readValue(id: Int): Float = if (id in 1 until MotionGraphRules.MAX_NODES) state.nodes[id].value else 0f

  /** Called synchronously on UI thread by `KeyboardDrive` on every IME frame. */
  fun onKeyboardFrame(heightPx: Int, progress: Float, density: Float) {
    val invD = if (density > 0f) 1f / density else 1f
    lastKbHeightDp = max(0f, heightPx * invD)
    lastKbProgress = progress.coerceIn(0f, 1f)
    if (keyboardLinks.isEmpty()) return
    var dirty = false
    for (i in 0 until keyboardLinks.size) {
      val link = keyboardLinks[i]
      if (link.heightId > 0 && state.setValue(link.heightId, lastKbHeightDp)) dirty = true
      if (link.progressId > 0 && state.setValue(link.progressId, lastKbProgress)) dirty = true
    }
    if (dirty) {
      state.evaluateGraph()
      applyDirtyTargets()
    }
  }

  /** Called synchronously on UI thread by `EngineList` / `EngineScroll` on every scroll frame. */
  fun onScrollFrame(scrollTag: Int, scrollXPx: Int, scrollYPx: Int, density: Float) {
    val links = scrollLinks.get(scrollTag) ?: return
    val invD = if (density > 0f) 1f / density else 1f
    var dirty = false
    for (i in 0 until links.size) {
      val l = links[i]
      val rawDp = (if (l.axis == 1) scrollXPx else scrollYPx) * invD
      val clamped = if (l.clampMax) rawDp.coerceIn(0f, max(0f, l.maxDp)) else rawDp
      if (state.setValue(l.valueId, clamped)) dirty = true
    }
    if (dirty) {
      state.evaluateGraph()
      applyDirtyTargets()
    }
  }

  /** Replays early scroll bindings & applies initial MotionGraph values when a view mounts. */
  fun viewCreated(tag: Int) {
    if (earlyScrollLinks.isNotEmpty()) {
      var i = 0
      while (i < earlyScrollLinks.size) {
        if (earlyScrollLinks[i].scrollTag == tag) {
          val link = earlyScrollLinks.removeAt(i)
          attachScrollLink(link)
          continue
        }
        i++
      }
    }
    // Apply any already-registered bindings targeting `tag` immediately on mount.
    var hasBinding = false
    for (i in 0 until state.bindingCount) {
      if (state.bindings[i].active && state.bindings[i].targetTag == tag) { hasBinding = true; break }
    }
    if (hasBinding) applyTargetTag(tag)
  }

  /** Cleans up scroll links and target bindings when a view is deleted. */
  fun viewDeleted(tag: Int) {
    scrollLinks.remove(tag)
    if (earlyScrollLinks.isNotEmpty()) {
      for (i in earlyScrollLinks.size - 1 downTo 0) {
        if (earlyScrollLinks[i].scrollTag == tag) earlyScrollLinks.removeAt(i)
      }
    }
    state.unbindTag(tag)
  }

  fun clear() {
    if (running) {
      running = false
      Choreographer.getInstance().removeFrameCallback(frameCallback)
    }
    lastFrameNanos = 0L
    state.clear()
    scrollLinks.clear()
    earlyScrollLinks.clear()
    keyboardLinks.clear()
  }

  private fun attachScrollLink(link: ScrollLink) {
    val v = viewFor(link.scrollTag)
    if (v == null) {
      earlyScrollLinks.removeAll { it.scrollTag == link.scrollTag && it.valueId == link.valueId }
      earlyScrollLinks.add(link)
      return
    }
    val list = scrollLinks.get(link.scrollTag) ?: ArrayList<ScrollLink>(2).also { scrollLinks.put(link.scrollTag, it) }
    list.removeAll { it.valueId == link.valueId }
    list.add(link)
    val d = v.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
    when (v) {
      is EngineList -> {
        v.motionScrollListener = { sx, sy -> onScrollFrame(link.scrollTag, sx, sy, d) }
        onScrollFrame(link.scrollTag, v.currentScrollXPx, v.currentScrollYPx, d)
      }
      is EngineScroll -> {
        v.bridge.motionScrollListener = { sx, sy -> onScrollFrame(link.scrollTag, sx, sy, d) }
        onScrollFrame(link.scrollTag, v.scrollX, v.scrollY, d)
      }
      is EngineHScroll -> {
        v.bridge.motionScrollListener = { sx, sy -> onScrollFrame(link.scrollTag, sx, sy, d) }
        onScrollFrame(link.scrollTag, v.scrollX, v.scrollY, d)
      }
    }
  }

  private fun removeScrollLinksForValue(valueId: Int) {
    for (s in scrollLinks.size() - 1 downTo 0) {
      val list = scrollLinks.valueAt(s)
      list.removeAll { it.valueId == valueId }
      if (list.isEmpty()) scrollLinks.removeAt(s)
    }
    earlyScrollLinks.removeAll { it.valueId == valueId }
  }

  private fun applyDirtyTargets() {
    val count = state.collectDirtyTags()
    for (k in 0 until count) {
      applyTargetTag(state.dirtyTags[k])
    }
  }

  private fun applyTargetTag(tag: Int) {
    val view = viewFor(tag) ?: return
    val node = (view as? EngineNode)?.node ?: return
    val d = view.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
    val invD = 1f / d

    var mask = 0
    var txDp = node.reanimated?.txDp ?: (node.baseTx * invD)
    var tyDp = node.reanimated?.tyDp ?: (node.baseTy * invD)
    var sx = node.reanimated?.sx ?: node.baseSx
    var sy = node.reanimated?.sy ?: node.baseSy
    var rotDeg = node.reanimated?.rotDeg ?: node.baseRot
    var opacity = node.reanimated?.opacity ?: node.baseOpacity
    var bg = 0
    var borderCol = 0
    var textCol = 0
    var pointer = node.reanimated?.pointer ?: node.basePointer
    var radiusDp = -1f
    var zIndex = node.baseZIndex
    var originX = node.reanimated?.originX ?: 50f
    var originY = node.reanimated?.originY ?: 50f
    var originXUnit = node.reanimated?.originXUnit ?: 2
    var originYUnit = node.reanimated?.originYUnit ?: 2

    var layoutDirty = false
    var nextL = view.left
    var nextT = view.top
    var nextW = view.width
    var nextH = view.height

    val bindings = state.bindings
    val bc = state.bindingCount
    for (i in 0 until bc) {
      val b = bindings[i]
      if (!b.active || b.targetTag != tag) continue
      when (b.propCode) {
        MotionGraphRules.PROP_OPACITY -> {
          opacity = state.evaluateBindingFloat(b).coerceIn(0f, 1f)
          mask = mask or DirectReanimatedState.MASK_OPACITY
        }
        MotionGraphRules.PROP_TX -> {
          txDp = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_TY -> {
          tyDp = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_SX -> {
          sx = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_SY -> {
          sy = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_SCALE -> {
          val s = state.evaluateBindingFloat(b)
          sx = s; sy = s
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_ROT -> {
          rotDeg = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_TRANSFORM
        }
        MotionGraphRules.PROP_BG_COLOR -> {
          bg = state.evaluateBindingColor(b)
          mask = mask or DirectReanimatedState.MASK_BG
        }
        MotionGraphRules.PROP_BORDER_COLOR -> {
          borderCol = state.evaluateBindingColor(b)
          mask = mask or DirectReanimatedState.MASK_BORDER_COLOR
        }
        MotionGraphRules.PROP_BORDER_RADIUS -> {
          radiusDp = max(0f, state.evaluateBindingFloat(b))
          mask = mask or DirectReanimatedState.MASK_RADIUS
        }
        MotionGraphRules.PROP_Z_INDEX -> {
          zIndex = state.evaluateBindingFloat(b)
          mask = mask or DirectReanimatedState.MASK_ZINDEX
        }
        MotionGraphRules.PROP_ORIGIN_X -> {
          originX = state.evaluateBindingFloat(b)
          originXUnit = 1 // dp
          mask = mask or DirectReanimatedState.MASK_ORIGIN
        }
        MotionGraphRules.PROP_ORIGIN_Y -> {
          originY = state.evaluateBindingFloat(b)
          originYUnit = 1 // dp
          mask = mask or DirectReanimatedState.MASK_ORIGIN
        }
        MotionGraphRules.PROP_WIDTH -> {
          val w = max(0, (state.evaluateBindingFloat(b) * d).roundToInt())
          if (w != nextW) { nextW = w; layoutDirty = true }
        }
        MotionGraphRules.PROP_HEIGHT -> {
          val h = max(0, (state.evaluateBindingFloat(b) * d).roundToInt())
          if (h != nextH) { nextH = h; layoutDirty = true }
        }
        MotionGraphRules.PROP_TOP -> {
          val t = (state.evaluateBindingFloat(b) * d).roundToInt()
          if (t != nextT) { nextT = t; layoutDirty = true }
        }
        MotionGraphRules.PROP_LEFT -> {
          val l = (state.evaluateBindingFloat(b) * d).roundToInt()
          if (l != nextL) { nextL = l; layoutDirty = true }
        }
        MotionGraphRules.PROP_POINTER_EVENTS -> {
          pointer = state.evaluateBindingFloat(b).roundToInt().coerceIn(0, 3)
          mask = mask or DirectReanimatedState.MASK_POINTER
        }
        MotionGraphRules.PROP_TEXT_COLOR -> {
          textCol = state.evaluateBindingColor(b)
          mask = mask or DirectReanimatedState.MASK_TEXT_COLOR
        }
      }
    }

    if (layoutDirty) {
      node.l = nextL; node.t = nextT; node.r = nextL + nextW; node.b = nextT + nextH; node.hasFrame = true
      view.measure(MeasureSpec.makeMeasureSpec(nextW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(nextH, MeasureSpec.EXACTLY))
      view.layout(nextL, nextT, nextL + nextW, nextT + nextH)
      if (node.transformed) Props.applyPivot(view, node)
      view.invalidateOutline()
      view.invalidate()
    }

    if (mask != 0) {
      scratchFloats[0] = opacity
      scratchFloats[1] = txDp
      scratchFloats[2] = tyDp
      scratchFloats[3] = sx
      scratchFloats[4] = sy
      scratchFloats[5] = rotDeg
      scratchFloats[6] = radiusDp
      scratchFloats[7] = radiusDp
      scratchFloats[8] = radiusDp
      scratchFloats[9] = radiusDp
      scratchFloats[10] = zIndex
      scratchFloats[12] = originX
      scratchFloats[13] = originY
      scratchInts[0] = bg
      scratchInts[1] = borderCol
      scratchInts[2] = pointer
      scratchInts[4] = textCol
      scratchInts[5] = originXUnit
      scratchInts[6] = originYUnit
      val rs = node.reanimated ?: DirectReanimatedState().also { node.reanimated = it }
      rs.merge(mask, scratchFloats, scratchInts)
      rs.applyMask(view, node, mask)
    }
  }

  private fun restoreViewOverrides(tag: Int) {
    val view = viewFor(tag) ?: return
    val node = (view as? EngineNode)?.node ?: return
    val rs = node.reanimated ?: return
    node.reanimated = null
    rs.restore(view, node)
  }

  private fun flushFinishes() {
    val count = state.finishCount
    if (count <= 0) return
    val cb = onFinish
    for (i in 0 until count) {
      val f = state.finishes[i]
      cb?.invoke(f.id, f.seq, f.finished, f.value)
    }
    state.clearFinishes()
  }
}

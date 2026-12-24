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
import expo.modules.svelteengine.views.NodeState
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Native UI-thread motion graph (`MotionGraph`) backed by shared C++20 `core/rules/MotionGraphCore.h`
 * via [MotionGraphCoreJni].
 *
 * Drives springs, timings, cubic beziers, sequences, decays, keyframe tracks (Svelte transitions),
 * single-commit FLIP, derived DAG expressions, scroll-bound values (sticky/hide/threshold/interp),
 * keyboard-bound values, and gesture-bound values on Android's [Choreographer] directly into
 * [DirectReanimatedState] and live view bounds with zero per-frame heap allocations.
 */
class MotionGraph(private val viewFor: (Int) -> View?) {
  private var handle: Long = MotionGraphCoreJni.create()
  var onFinish: ((id: Int, seq: Int, finished: Boolean, value: Float) -> Unit)? = null

  private var running = false
  private var lastFrameNanos = 0L

  // Pre-allocated zero-alloc JNI scratch buffers (allocated once per MotionGraph instance)
  private val scratchFloats = FloatArray(16)
  private val scratchInts = IntArray(8)
  private val batchMeta = IntArray(5)
  private val batchScrollInts = IntArray(128 * 4)
  private val batchScrollFloats = FloatArray(128)
  private val batchRemovedScrollVals = IntArray(128)
  private val batchUnboundTags = IntArray(64)
  private val restoredTagsBuf = IntArray(256)
  private val dirtyWriteInts = IntArray(MAX_DIRTY_WRITES * 3)
  private val dirtyWriteFloats = FloatArray(MAX_DIRTY_WRITES)
  private val finishInts = IntArray(MAX_FINISHES * 3)
  private val finishFloats = FloatArray(MAX_FINISHES)
  private val dirtyTextTags = IntArray(64)
  private val dirtyTextLens = IntArray(64)
  private val dirtyTextBytes = ByteArray(64 * 96)

  // Scroll bindings: scrollTag -> list of (valueId, axis, clampMax, maxDp)
  private class ScrollLink(val scrollTag: Int, val valueId: Int, val axis: Int, val clampMax: Boolean, val maxDp: Float)
  private val scrollLinks = SparseArray<ArrayList<ScrollLink>>(4)
  private val earlyScrollLinks = ArrayList<ScrollLink>(4)

  private var lastKbHeightDp = 0f
  private var lastKbProgress = 0f

  val hasFlipArms: Boolean
    get() = handle != 0L && MotionGraphCoreJni.hasFlipArms(handle)

  private val frameCallback = object : Choreographer.FrameCallback {
    override fun doFrame(frameTimeNanos: Long) {
      if (!running || handle == 0L) return
      val dtSec = if (lastFrameNanos == 0L) 1f / 60f else ((frameTimeNanos - lastFrameNanos) * 1e-9f).coerceIn(0f, 0.05f)
      lastFrameNanos = frameTimeNanos
      val remaining = MotionGraphCoreJni.step(handle, dtSec)
      applyDirtyTargets()
      flushFinishes()
      if (remaining > 0) {
        Choreographer.getInstance().postFrameCallback(this)
      } else {
        running = false
        lastFrameNanos = 0L
      }
    }
  }

  private fun ensureRunning() {
    if (!running && handle != 0L && MotionGraphCoreJni.hasActiveWork(handle)) {
      running = true
      lastFrameNanos = 0L
      Choreographer.getInstance().postFrameCallback(frameCallback)
    }
  }

  /** Applies a packed typed batch from `__svelteDirectEngine.motionBatch(ints, floats)` on the UI thread. */
  fun applyBatch(ints: IntArray, floats: FloatArray) {
    val h = handle
    if (h == 0L || ints.isEmpty()) return
    MotionGraphCoreJni.applyBatch(
      h,
      ints,
      floats,
      lastKbHeightDp,
      lastKbProgress,
      batchMeta,
      batchScrollInts,
      batchScrollFloats,
      batchRemovedScrollVals,
      batchUnboundTags,
    )

    val needsEval = batchMeta[0] != 0
    val remScrollCount = batchMeta[1]
    val unboundCount = batchMeta[2]
    val addedScrollCount = batchMeta[3]

    for (i in 0 until remScrollCount) {
      removeScrollLinksForValue(batchRemovedScrollVals[i])
    }
    for (i in 0 until unboundCount) {
      restoreViewOverrides(batchUnboundTags[i])
    }
    for (i in 0 until addedScrollCount) {
      val base = i * 4
      attachScrollLink(
        ScrollLink(
          scrollTag = batchScrollInts[base],
          valueId = batchScrollInts[base + 1],
          axis = batchScrollInts[base + 2],
          clampMax = batchScrollInts[base + 3] != 0,
          maxDp = batchScrollFloats[i],
        ),
      )
    }

    if (needsEval) {
      MotionGraphCoreJni.evaluateGraph(h)
    }
    applyDirtyTargets()
    flushFinishes()
    ensureRunning()
  }

  /** Called synchronously on UI thread by `EngineGestureHost` during drag/pinch frames. */
  fun setFromGesture(id: Int, value: Float) {
    val h = handle
    if (h == 0L || id <= 0) return
    if (MotionGraphCoreJni.setValue(h, id, value)) {
      MotionGraphCoreJni.evaluateGraph(h)
      applyDirtyTargets()
      flushFinishes()
    }
  }

  fun readValue(id: Int): Float {
    val h = handle
    return if (h != 0L && id > 0) MotionGraphCoreJni.readValue(h, id) else 0f
  }

  /** Updates a tag's 2-bit visibility/occlusion state (`0=Visible, 1=Offscreen, 2=Occluded, 3=Background`). */
  fun setTagVisibility(tag: Int, visibility: Int) {
    val h = handle
    if (h == 0L || tag <= 0) return
    val hasRunnable = MotionGraphCoreJni.setTagVisibility(h, tag, visibility)
    if (hasRunnable) ensureRunning()
  }

  /** Called synchronously on UI thread by `KeyboardDrive` on every IME frame. */
  fun onKeyboardFrame(heightPx: Int, progress: Float, density: Float) {
    val h = handle
    if (h == 0L) return
    val invD = if (density > 0f) 1f / density else 1f
    lastKbHeightDp = max(0f, heightPx * invD)
    lastKbProgress = progress.coerceIn(0f, 1f)
    if (MotionGraphCoreJni.onKeyboardFrame(h, lastKbHeightDp, lastKbProgress)) {
      applyDirtyTargets()
      flushFinishes()
    }
  }

  /** Called synchronously on UI thread by `EngineList` / `EngineScroll` on every scroll frame. */
  fun onScrollFrame(scrollTag: Int, scrollXPx: Int, scrollYPx: Int, density: Float) {
    val h = handle
    if (h == 0L) return
    val links = scrollLinks.get(scrollTag) ?: return
    val invD = if (density > 0f) 1f / density else 1f
    var dirty = false
    for (i in 0 until links.size) {
      val l = links[i]
      val rawDp = (if (l.axis == 1) scrollXPx else scrollYPx) * invD
      val clamped = if (l.clampMax) rawDp.coerceIn(0f, max(0f, l.maxDp)) else rawDp
      if (MotionGraphCoreJni.setValue(h, l.valueId, clamped)) dirty = true
    }
    if (dirty) {
      MotionGraphCoreJni.evaluateGraph(h)
      applyDirtyTargets()
      flushFinishes()
    }
  }

  /** Single-commit native FLIP hook called from `MountingManager.applyLayout` when an attached view changes bounds. */
  fun onLayoutChanged(view: View, node: NodeState, oldL: Int, oldT: Int, oldW: Int, oldH: Int) {
    val h = handle
    if (h == 0L || oldW <= 0 || oldH <= 0) return
    val d = view.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
    val curTxPx = view.translationX
    val curTyPx = view.translationY - node.drivenY
    if (MotionGraphCoreJni.onLayoutChanged(
        h,
        node.tag,
        oldL.toFloat(),
        oldT.toFloat(),
        oldW.toFloat(),
        oldH.toFloat(),
        node.l.toFloat(),
        node.t.toFloat(),
        node.w.toFloat(),
        node.h.toFloat(),
        curTxPx,
        curTyPx,
        view.scaleX,
        view.scaleY,
        d,
      )
    ) {
      applyDirtyTargets()
      flushFinishes()
      ensureRunning()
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
    val h = handle
    if (h != 0L && MotionGraphCoreJni.hasTargetBindings(h, tag)) {
      val count = MotionGraphCoreJni.collectTagWrites(h, tag, dirtyWriteInts, dirtyWriteFloats)
      if (count > 0) applyWriteSpan(tag, 0, count)
      val tn = MotionGraphCoreJni.collectTagTextWrites(h, tag, dirtyTextLens, dirtyTextBytes)
      if (tn > 0) {
        val tv = viewFor(tag) as? expo.modules.svelteengine.views.EngineText
        var off = 0
        for (k in 0 until tn) {
          val len = dirtyTextLens[k]
          if (len < 0 || off + len > dirtyTextBytes.size) break
          tv?.setDirectFormattedText(String(dirtyTextBytes, off, len, Charsets.UTF_8))
          off += len
        }
      }
    }
  }

  /** Cleans up scroll links, owned motion nodes, target bindings, tracks, and flip arms when a view is deleted. */
  fun viewDeleted(tag: Int) {
    scrollLinks.remove(tag)
    if (earlyScrollLinks.isNotEmpty()) {
      for (i in earlyScrollLinks.size - 1 downTo 0) {
        if (earlyScrollLinks[i].scrollTag == tag) earlyScrollLinks.removeAt(i)
      }
    }
    val h = handle
    if (h != 0L) {
      MotionGraphCoreJni.viewDeleted(h, tag)
      flushFinishes()
    }
  }

  fun clear() {
    if (running) {
      running = false
      Choreographer.getInstance().removeFrameCallback(frameCallback)
    }
    lastFrameNanos = 0L
    if (handle != 0L) MotionGraphCoreJni.clear(handle)
    scrollLinks.clear()
    earlyScrollLinks.clear()
  }

  fun destroy() {
    clear()
    val h = handle
    if (h != 0L) {
      handle = 0L
      MotionGraphCoreJni.destroy(h)
    }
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
    val h = handle
    if (h == 0L) return
    val restoredCount = MotionGraphCoreJni.drainRestoredTags(h, restoredTagsBuf)
    for (i in 0 until restoredCount) {
      restoreViewOverrides(restoredTagsBuf[i])
    }
    val writeCount = MotionGraphCoreJni.drainDirtyWrites(h, dirtyWriteInts, dirtyWriteFloats)
    if (writeCount > 0) {
      var spanStart = 0
      while (spanStart < writeCount) {
        val tag = dirtyWriteInts[spanStart * 3]
        var spanEnd = spanStart + 1
        while (spanEnd < writeCount && dirtyWriteInts[spanEnd * 3] == tag) {
          spanEnd++
        }
        applyWriteSpan(tag, spanStart, spanEnd)
        spanStart = spanEnd
      }
    }
    val textCount = MotionGraphCoreJni.drainDirtyTextWrites(h, dirtyTextTags, dirtyTextLens, dirtyTextBytes)
    if (textCount > 0) {
      var off = 0
      for (i in 0 until textCount) {
        val tag = dirtyTextTags[i]
        val len = dirtyTextLens[i]
        if (len >= 0 && off + len <= dirtyTextBytes.size) {
          (viewFor(tag) as? expo.modules.svelteengine.views.EngineText)?.setDirectFormattedText(
            String(dirtyTextBytes, off, len, Charsets.UTF_8),
          )
          off += len
        }
      }
    }
  }

  private fun applyWriteSpan(tag: Int, startIdx: Int, endIdx: Int) {
    val view = viewFor(tag) ?: return
    val node = (view as? EngineNode)?.node ?: return
    val d = view.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
    val invD = 1f / d

    var mask = 0
    var txDp = 0f
    var tyDp = 0f
    var sx = 1f
    var sy = 1f
    var rotDeg = 0f
    var opacity = 1f
    var bg = 0
    var borderCol = 0
    var textCol = 0
    var pointer = 0
    var radiusDp = -1f
    var zIndex = 0f
    var originX = 0f
    var originY = 0f
    var originXUnit = 0
    var originYUnit = 0

    var layoutMask = 0
    var nextL = 0
    var nextT = 0
    var nextW = 0
    var nextH = 0

    for (i in startIdx until endIdx) {
      val propCode = dirtyWriteInts[i * 3 + 1]
      val colorArgb = dirtyWriteInts[i * 3 + 2]
      val fVal = dirtyWriteFloats[i]
      when (propCode) {
        MotionGraphCoreJni.PROP_OPACITY -> {
          opacity = fVal.coerceIn(0f, 1f)
          mask = mask or DirectReanimatedState.MASK_OPACITY
        }
        MotionGraphCoreJni.PROP_TX -> {
          txDp = fVal
          mask = mask or DirectReanimatedState.MASK_TX
        }
        MotionGraphCoreJni.PROP_TY -> {
          tyDp = fVal
          mask = mask or DirectReanimatedState.MASK_TY
        }
        MotionGraphCoreJni.PROP_SX -> {
          sx = fVal
          mask = mask or DirectReanimatedState.MASK_SX
        }
        MotionGraphCoreJni.PROP_SY -> {
          sy = fVal
          mask = mask or DirectReanimatedState.MASK_SY
        }
        MotionGraphCoreJni.PROP_SCALE -> {
          sx = fVal; sy = fVal
          mask = mask or DirectReanimatedState.MASK_SX or DirectReanimatedState.MASK_SY
        }
        MotionGraphCoreJni.PROP_ROT -> {
          rotDeg = fVal
          mask = mask or DirectReanimatedState.MASK_ROT
        }
        MotionGraphCoreJni.PROP_BG_COLOR -> {
          bg = colorArgb
          mask = mask or DirectReanimatedState.MASK_BG
        }
        MotionGraphCoreJni.PROP_BORDER_COLOR -> {
          borderCol = colorArgb
          mask = mask or DirectReanimatedState.MASK_BORDER_COLOR
        }
        MotionGraphCoreJni.PROP_BORDER_RADIUS -> {
          radiusDp = max(0f, fVal)
          mask = mask or DirectReanimatedState.MASK_RADIUS
        }
        MotionGraphCoreJni.PROP_Z_INDEX -> {
          zIndex = fVal
          mask = mask or DirectReanimatedState.MASK_ZINDEX
        }
        MotionGraphCoreJni.PROP_ORIGIN_X -> {
          originX = fVal
          originXUnit = 1 // dp
          mask = mask or DirectReanimatedState.MASK_ORIGIN_X
        }
        MotionGraphCoreJni.PROP_ORIGIN_Y -> {
          originY = fVal
          originYUnit = 1 // dp
          mask = mask or DirectReanimatedState.MASK_ORIGIN_Y
        }
        MotionGraphCoreJni.PROP_WIDTH -> {
          nextW = max(0, (fVal * d).roundToInt())
          layoutMask = layoutMask or DirectReanimatedState.MASK_WIDTH
        }
        MotionGraphCoreJni.PROP_HEIGHT -> {
          nextH = max(0, (fVal * d).roundToInt())
          layoutMask = layoutMask or DirectReanimatedState.MASK_HEIGHT
        }
        MotionGraphCoreJni.PROP_TOP -> {
          nextT = (fVal * d).roundToInt()
          layoutMask = layoutMask or DirectReanimatedState.MASK_TOP
        }
        MotionGraphCoreJni.PROP_LEFT -> {
          nextL = (fVal * d).roundToInt()
          layoutMask = layoutMask or DirectReanimatedState.MASK_LEFT
        }
        MotionGraphCoreJni.PROP_POINTER_EVENTS -> {
          pointer = fVal.roundToInt().coerceIn(0, 3)
          mask = mask or DirectReanimatedState.MASK_POINTER
        }
        MotionGraphCoreJni.PROP_TEXT_COLOR -> {
          textCol = colorArgb
          mask = mask or DirectReanimatedState.MASK_TEXT_COLOR
        }
        MotionGraphCoreJni.PROP_CANVAS_SCRUB_X -> {
          (view as? expo.modules.svelteengine.views.EngineCanvas)?.setMotionScrubX(fVal)
        }
        MotionGraphCoreJni.PROP_CANVAS_PROGRESS -> {
          (view as? expo.modules.svelteengine.views.EngineCanvas)?.setMotionProgress(fVal)
        }
      }
    }

    if (layoutMask != 0) {
      val rs = node.reanimated ?: DirectReanimatedState().also { node.reanimated = it }
      rs.mergeLayout(layoutMask, nextL, nextT, nextW, nextH)
      val layoutChanged = rs.syncEffectiveLayout(node)
      if (node.hasFrame && (layoutChanged || view.left != node.l || view.top != node.t || view.right != node.r || view.bottom != node.b)) {
        val parent = view.parent
        val effW = max(0, node.w)
        val effH = max(0, node.h)
        when {
          parent is EngineScroll || parent is EngineHScroll -> {
            expo.modules.svelteengine.views.Frames.layoutContent(parent as android.view.ViewGroup)
          }
          parent is EngineList -> {
            val curL = if (rs.mask and DirectReanimatedState.MASK_LEFT != 0) node.l else view.left
            val curT = if (rs.mask and DirectReanimatedState.MASK_TOP != 0) node.t else view.top
            view.measure(MeasureSpec.makeMeasureSpec(effW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(effH, MeasureSpec.EXACTLY))
            view.layout(curL, curT, curL + effW, curT + effH)
          }
          else -> {
            view.measure(MeasureSpec.makeMeasureSpec(effW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(effH, MeasureSpec.EXACTLY))
            view.layout(node.l, node.t, node.r, node.b)
          }
        }
        if (view is expo.modules.svelteengine.views.EngineText) view.rebuild()
        if (node.transformed) Props.applyPivot(view, node)
        view.invalidateOutline()
        view.invalidate()
      }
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
    (view as? expo.modules.svelteengine.views.EngineCanvas)?.resetMotionOverrides()
    val node = (view as? EngineNode)?.node ?: return
    val rs = node.reanimated ?: return
    node.reanimated = null
    rs.restore(view, node)
  }

  private fun flushFinishes() {
    val h = handle
    if (h == 0L) return
    val cb = onFinish
    while (true) {
      val count = MotionGraphCoreJni.drainFinishes(h, finishInts, finishFloats)
      if (count <= 0) break
      for (i in 0 until count) {
        val base = i * 3
        cb?.invoke(finishInts[base], finishInts[base + 1], finishInts[base + 2] != 0, finishFloats[i])
      }
      if (count < MAX_FINISHES) break
    }
  }

  companion object {
    private const val MAX_DIRTY_WRITES = 2560
    private const val MAX_FINISHES = 512
  }
}

package expo.modules.svelteengine

import android.os.SystemClock
import android.view.Choreographer
import android.view.View
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineScreen
import expo.modules.svelteengine.views.NodeState

/**
 * UI-thread Choreographer driver for native paint-only transitions (`fade`, `fly`, `scale`,
 * color/radius keyframes) and single-commit native FLIP (`AnimRules` / `AnimTimeline`).
 * Zero Reanimated runtime startup, zero Fabric clones during animation, and zero idle frame ticks.
 */
class EngineAnimator(private val viewFor: (Int) -> View?) : Choreographer.FrameCallback, AnimTimeline.Sink {
  private val timeline = AnimTimeline()
  private var scheduled = false

  /** Called on the main thread when a JS-started animation finishes (`completed = true`) or is cancelled (`false`). */
  var onFinish: ((Int, Boolean) -> Unit)? = null

  fun start(spec: AnimTrackSpec): Boolean {
    val ok = timeline.start(spec, nowMs(), this)
    if (ok) {
      syncMask(spec.tag)
      ensureScheduled()
    }
    return ok
  }

  fun cancel(id: Int, tagHint: Int = -1) {
    timeline.cancel(id, nowMs(), this)
    if (tagHint > 0) syncMask(tagHint)
    if (!timeline.hasRunning()) unschedule()
  }

  fun armFlip(tag: Int, durationMs: Float, easing: Int) {
    timeline.armFlip(tag, durationMs, easing)
  }

  /** Called from `MountingManager.applyLayout` right after `node.l/t/r/b` update. */
  fun onLayoutChanged(view: View, st: NodeState, oldL: Int, oldT: Int, oldW: Int, oldH: Int) {
    if (!timeline.isFlipArmed(st.tag) || view is EngineScreen) return
    val density = view.resources.displayMetrics.density
    if (timeline.onLayoutChanged(st.tag, oldL, oldT, oldW, oldH, st.l, st.t, st.w, st.h, density, nowMs(), this)) {
      syncMask(st.tag)
      ensureScheduled()
    }
  }

  /** Re-applies active animated tracks on [view] after committed base props changed in `Props.applyCommon`. */
  fun reapply(view: View, st: NodeState) {
    if (st.animatingMask == 0 || view is EngineScreen) return
    timeline.reapplyTag(st.tag, nowMs(), this)
  }

  fun viewDeleted(tag: Int) {
    timeline.viewDeleted(tag)
    if (!timeline.hasRunning()) unschedule()
  }

  fun clear() {
    timeline.clear()
    unschedule()
  }

  override fun doFrame(frameTimeNanos: Long) {
    scheduled = false
    val now = frameTimeNanos / 1_000_000L
    timeline.tick(now, this)
    if (timeline.hasRunning()) ensureScheduled()
  }

  override fun applySample(tag: Int, sample: AnimSample) {
    val view = viewFor(tag) ?: return
    if (view is EngineScreen) return
    val st = (view as? EngineNode)?.node ?: return
    val density = view.resources.displayMetrics.density
    val m = sample.writtenMask
    if (m and AnimRules.TRACK_OPACITY != 0 && view.alpha != sample.opacity) {
      view.alpha = sample.opacity
    }
    if (m and AnimRules.TRACK_TRANSFORM != 0) {
      Props.setTransform(view, st, sample.txDp * density, sample.tyDp * density, sample.sx, sample.sy, sample.rotDeg)
    }
    if (m and AnimRules.TRACK_BG != 0) {
      AnimatedProps.writeBackground(view, st, sample.bg)
    }
    if (m and AnimRules.TRACK_RADIUS != 0) {
      val r = sample.radiusDp * density
      AnimatedProps.writeRadii(view, st, r, r, r, r)
    }
    if (m and AnimRules.TRACK_BORDER_COLOR != 0) {
      AnimatedProps.writeBorderColor(view, st, sample.borderColor)
    }
    st.animatingMask = timeline.activeMaskFor(tag)
  }

  override fun restoreTracks(tag: Int, restoreMask: Int) {
    val view = viewFor(tag) ?: return
    if (view is EngineScreen) return
    val st = (view as? EngineNode)?.node ?: return
    if (restoreMask and AnimRules.TRACK_OPACITY != 0) {
      val target = st.scrollOverlay?.takeIf { it.mask and ScrollRules.MASK_OPACITY != 0 }?.opacity ?: st.baseOpacity
      if (view.alpha != target) view.alpha = target
    }
    if (restoreMask and AnimRules.TRACK_TRANSFORM != 0) {
      Props.setTransform(view, st, st.baseTx, st.baseTy, st.baseSx, st.baseSy, st.baseRot)
    }
    if (restoreMask and AnimRules.TRACK_BG != 0) {
      AnimatedProps.writeBackground(view, st, st.baseBg)
    }
    if (restoreMask and AnimRules.TRACK_RADIUS != 0) {
      val r = st.baseRadii
      AnimatedProps.writeRadii(view, st, r[0], r[1], r[2], r[3])
    }
    if (restoreMask and AnimRules.TRACK_BORDER_COLOR != 0) {
      AnimatedProps.writeBorderColor(view, st, st.baseBorderColor)
    }
    st.animatingMask = timeline.activeMaskFor(tag)
  }

  override fun finished(id: Int, completed: Boolean) {
    onFinish?.invoke(id, completed)
  }

  private fun syncMask(tag: Int) {
    val st = (viewFor(tag) as? EngineNode)?.node ?: return
    st.animatingMask = timeline.activeMaskFor(tag)
  }

  private fun ensureScheduled() {
    if (scheduled || !timeline.hasRunning()) return
    scheduled = true
    Choreographer.getInstance().postFrameCallback(this)
  }

  private fun unschedule() {
    if (!scheduled) return
    scheduled = false
    Choreographer.getInstance().removeFrameCallback(this)
  }

  /** Monotonic ms on the same clock as `Choreographer.FrameCallback.doFrame(frameTimeNanos)`. */
  private fun nowMs(): Long = System.nanoTime() / 1_000_000L
}

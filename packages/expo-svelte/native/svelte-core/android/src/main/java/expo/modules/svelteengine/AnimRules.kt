package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.floor

/**
 * Pure, deterministic core for UI-thread engine animations and single-commit native FLIP
 * (`EngineAnimator`). Zero Android dependencies: verified directly on the host JVM across
 * adversarial multi-animation, cancellation, fill-mode, and mid-flight FLIP interruption
 * schedules in `AnimRulesCheck`.
 */
object AnimRules {
  const val TRACK_OPACITY = 1 shl 0
  const val TRACK_TRANSFORM = 1 shl 1
  const val TRACK_BG = 1 shl 2
  const val TRACK_RADIUS = 1 shl 3
  const val TRACK_BORDER_COLOR = 1 shl 4
  const val TRACK_ALL = TRACK_OPACITY or TRACK_TRANSFORM or TRACK_BG or TRACK_RADIUS or TRACK_BORDER_COLOR

  const val FILL_NONE = 0
  const val FILL_FORWARDS = 1
  const val FILL_BACKWARDS = 2
  const val FILL_BOTH = 3

  const val EASE_LINEAR = 0
  const val EASE_CUBIC_OUT = 1
  const val EASE_CUBIC_IN_OUT = 2
  const val EASE_QUAD_OUT = 3

  /** Hard bounds (TigerStyle). */
  const val MAX_KEYFRAMES = 128
  const val MAX_ACTIVE_ANIMS = 512
  const val MAX_FLIP_ARMS = 256
  /** Stride of one keyframe in [AnimTrackSpec.transforms]: tx(dp), ty(dp), sx, sy, rot(deg). */
  const val TRANSFORM_STRIDE = 5

  fun hasForwards(fill: Int): Boolean = fill == FILL_FORWARDS || fill == FILL_BOTH
  fun hasBackwards(fill: Int): Boolean = fill == FILL_BACKWARDS || fill == FILL_BOTH

  fun ease(tRaw: Float, easing: Int): Float {
    val t = tRaw.coerceIn(0f, 1f)
    return when (easing) {
      EASE_CUBIC_OUT -> {
        val inv = 1f - t
        1f - inv * inv * inv
      }
      EASE_CUBIC_IN_OUT -> if (t < 0.5f) 4f * t * t * t else {
        val u = -2f * t + 2f
        1f - (u * u * u) * 0.5f
      }
      EASE_QUAD_OUT -> {
        val inv = 1f - t
        1f - inv * inv
      }
      else -> t
    }
  }

  /**
   * Samples [spec] at [elapsedMs] (milliseconds since start) into [out], overwriting only tracks
   * present in `spec.trackMask`. Returns `true` if the animation is still running (before `delay + duration`),
   * `false` once it has reached or passed `delay + duration`.
   */
  fun sampleAt(spec: AnimTrackSpec, elapsedMs: Float, out: AnimSample): Boolean {
    val total = spec.delayMs + spec.durationMs
    val running = elapsedMs < total
    val rawLocal: Float
    if (elapsedMs < spec.delayMs) {
      if (!hasBackwards(spec.fill)) return running
      rawLocal = 0f
    } else if (!running) {
      if (!hasForwards(spec.fill)) return false
      rawLocal = 1f
    } else {
      rawLocal = if (spec.durationMs > 0f) ((elapsedMs - spec.delayMs) / spec.durationMs).coerceIn(0f, 1f) else 1f
    }
    val local = ease(rawLocal, spec.easing)
    val last = spec.frames - 1
    var index = 0
    var fraction = 0f
    if (last > 0) {
      val at = local * last
      index = floor(at.toDouble()).toInt()
      if (index >= last) { index = last - 1; fraction = 1f } else fraction = at - index
    }
    val next = if (last > 0) index + 1 else index
    val mask = spec.trackMask

    if (mask and TRACK_OPACITY != 0) {
      val arr = spec.opacities
      if (arr != null && arr.size > next) {
        out.opacity = (arr[index] + (arr[next] - arr[index]) * fraction).coerceIn(0f, 1f)
        out.writtenMask = out.writtenMask or TRACK_OPACITY
      }
    }
    if (mask and TRACK_TRANSFORM != 0) {
      val arr = spec.transforms
      val i0 = index * TRANSFORM_STRIDE
      val i1 = next * TRANSFORM_STRIDE
      if (arr != null && arr.size >= i1 + TRANSFORM_STRIDE) {
        out.txDp = arr[i0] + (arr[i1] - arr[i0]) * fraction
        out.tyDp = arr[i0 + 1] + (arr[i1 + 1] - arr[i0 + 1]) * fraction
        out.sx = arr[i0 + 2] + (arr[i1 + 2] - arr[i0 + 2]) * fraction
        out.sy = arr[i0 + 3] + (arr[i1 + 3] - arr[i0 + 3]) * fraction
        out.rotDeg = arr[i0 + 4] + (arr[i1 + 4] - arr[i0 + 4]) * fraction
        out.writtenMask = out.writtenMask or TRACK_TRANSFORM
      }
    }
    if (mask and TRACK_BG != 0) {
      val arr = spec.bgs
      if (arr != null && arr.size > next) {
        out.bg = ScrollRules.blendArgb(arr[index], arr[next], fraction)
        out.writtenMask = out.writtenMask or TRACK_BG
      }
    }
    if (mask and TRACK_RADIUS != 0) {
      val arr = spec.radii
      if (arr != null && arr.size > next) {
        out.radiusDp = (arr[index] + (arr[next] - arr[index]) * fraction).coerceAtLeast(0f)
        out.writtenMask = out.writtenMask or TRACK_RADIUS
      }
    }
    if (mask and TRACK_BORDER_COLOR != 0) {
      val arr = spec.borderColors
      if (arr != null && arr.size > next) {
        out.borderColor = ScrollRules.blendArgb(arr[index], arr[next], fraction)
        out.writtenMask = out.writtenMask or TRACK_BORDER_COLOR
      }
    }
    return running
  }

  /**
   * Computes single-commit native FLIP start transform `(txDp, tyDp, sx, sy, rotDeg)` in [out5]
   * when a view moves from `(oldL, oldT, oldW, oldH)` to `(newL, newT, newW, newH)` (in px).
   * Composes with any currently running FLIP visual offset `(curTxPx, curTyPx, curSx, curSy)`
   * so mid-flight reorders interpolate from the current on-screen position without a jump.
   * Returns `false` if the layout change is sub-pixel / no-op.
   */
  fun computeFlipStart(
    oldL: Int,
    oldT: Int,
    oldW: Int,
    oldH: Int,
    newL: Int,
    newT: Int,
    newW: Int,
    newH: Int,
    curTxPx: Float,
    curTyPx: Float,
    curSx: Float,
    curSy: Float,
    density: Float,
    out5: FloatArray,
  ): Boolean {
    if (out5.size < TRANSFORM_STRIDE || newW <= 0 || newH <= 0 || oldW <= 0 || oldH <= 0) return false
    val invDensity = if (density > 0f) 1f / density else 1f
    // Visual center of the view immediately before this layout commit.
    val prevVisualCx = oldL + oldW * 0.5f + curTxPx
    val prevVisualCy = oldT + oldH * 0.5f + curTyPx
    val prevVisualW = oldW * curSx
    val prevVisualH = oldH * curSy

    val newCx = newL + newW * 0.5f
    val newCy = newT + newH * 0.5f

    val dxPx = prevVisualCx - newCx
    val dyPx = prevVisualCy - newCy
    val sx = (prevVisualW / newW.toFloat()).coerceIn(0.05f, 20f)
    val sy = (prevVisualH / newH.toFloat()).coerceIn(0.05f, 20f)

    if (abs(dxPx) < 0.5f && abs(dyPx) < 0.5f && abs(sx - 1f) < 0.005f && abs(sy - 1f) < 0.005f) {
      return false
    }
    out5[0] = dxPx * invDensity
    out5[1] = dyPx * invDensity
    out5[2] = sx
    out5[3] = sy
    out5[4] = 0f
    return true
  }

  /** Builds a 2-keyframe FLIP spec interpolating from [start5] down to identity `(0, 0, 1, 1, 0)`. */
  fun flipSpec(id: Int, tag: Int, start5: FloatArray, durationMs: Float, easing: Int): AnimTrackSpec {
    val transforms = floatArrayOf(
      start5[0], start5[1], start5[2], start5[3], start5[4],
      0f, 0f, 1f, 1f, 0f,
    )
    return AnimTrackSpec(
      id = id,
      tag = tag,
      delayMs = 0f,
      durationMs = durationMs.coerceAtLeast(1f),
      fill = FILL_NONE,
      easing = easing,
      trackMask = TRACK_TRANSFORM,
      frames = 2,
      transforms = transforms,
    )
  }

  /** Validates track arrays match `frames` and `trackMask` before entering the timeline. */
  fun validSpec(spec: AnimTrackSpec): Boolean {
    if (spec.frames <= 0 || spec.frames > MAX_KEYFRAMES) return false
    if (spec.delayMs < 0f || !spec.delayMs.isFinite()) return false
    if (spec.durationMs < 0f || !spec.durationMs.isFinite()) return false
    val m = spec.trackMask and TRACK_ALL
    if (m == 0) return false
    if (m and TRACK_OPACITY != 0 && (spec.opacities == null || spec.opacities.size < spec.frames)) return false
    if (m and TRACK_TRANSFORM != 0 && (spec.transforms == null || spec.transforms.size < spec.frames * TRANSFORM_STRIDE)) return false
    if (m and TRACK_BG != 0 && (spec.bgs == null || spec.bgs.size < spec.frames)) return false
    if (m and TRACK_RADIUS != 0 && (spec.radii == null || spec.radii.size < spec.frames)) return false
    if (m and TRACK_BORDER_COLOR != 0 && (spec.borderColors == null || spec.borderColors.size < spec.frames)) return false
    return true
  }
}

class AnimTrackSpec(
  val id: Int,
  val tag: Int,
  val delayMs: Float,
  val durationMs: Float,
  val fill: Int,
  val easing: Int,
  val trackMask: Int,
  val frames: Int,
  val opacities: FloatArray? = null,
  val transforms: FloatArray? = null,
  val bgs: IntArray? = null,
  val radii: FloatArray? = null,
  val borderColors: IntArray? = null,
)

/** Reusable per-tag composite sample scratchpad (zero allocation per frame). */
class AnimSample {
  var writtenMask = 0
  var opacity = 1f
  var txDp = 0f
  var tyDp = 0f
  var sx = 1f
  var sy = 1f
  var rotDeg = 0f
  var bg = 0
  var radiusDp = 0f
  var borderColor = 0

  fun clear() {
    writtenMask = 0
    opacity = 1f
    txDp = 0f
    tyDp = 0f
    sx = 1f
    sy = 1f
    rotDeg = 0f
    bg = 0
    radiusDp = 0f
    borderColor = 0
  }
}

/**
 * Pure deterministic animation scheduler driving all active UI-thread engine animations
 * and armed single-commit native FLIP tags. Emits exact per-tag apply & restore deltas
 * via [Sink] so the Android `EngineAnimator` adapter is a thin Choreographer shell.
 */
class AnimTimeline {
  interface Sink {
    fun applySample(tag: Int, sample: AnimSample)
    fun restoreTracks(tag: Int, restoreMask: Int)
    fun finished(id: Int, completed: Boolean)
  }

  private class Entry(val spec: AnimTrackSpec, val startMs: Long, var finished: Boolean = false)
  private class FlipArm(val durationMs: Float, val easing: Int, var activeAnimId: Int = 0)

  private val entries = ArrayList<Entry>(16)
  private val flipArms = HashMap<Int, FlipArm>()
  private val sampleScratch = AnimSample()
  private val flipStartScratch = FloatArray(AnimRules.TRANSFORM_STRIDE)
  private val touchedTags = IntArray(AnimRules.MAX_ACTIVE_ANIMS)
  private var nextInternalId = -1

  fun activeCount(): Int = entries.size

  fun hasRunning(): Boolean {
    for (i in 0 until entries.size) if (!entries[i].finished) return true
    return false
  }

  /** Bitmask of tracks currently driven on [tag] (including `forwards`-held finished animations). */
  fun activeMaskFor(tag: Int): Int {
    var mask = 0
    for (i in 0 until entries.size) {
      if (entries[i].spec.tag == tag) mask = mask or entries[i].spec.trackMask
    }
    return mask
  }

  /**
   * Starts [spec] at [nowMs] and immediately applies frame-0 (honoring `delay` + `backwards`).
   * Rejects invalid specs fail-closed.
   */
  fun start(spec: AnimTrackSpec, nowMs: Long, sink: Sink): Boolean {
    if (!AnimRules.validSpec(spec)) return false
    // Replace any existing animation with the same id, capturing its previous tag/tracks so dropped tracks are restored.
    var replacedTag = 0
    var replacedMask = 0
    for (i in entries.size - 1 downTo 0) {
      if (entries[i].spec.id == spec.id) {
        val prev = entries.removeAt(i)
        replacedTag = prev.spec.tag
        replacedMask = replacedMask or prev.spec.trackMask
      }
    }
    if (entries.size >= AnimRules.MAX_ACTIVE_ANIMS) {
      if (replacedMask != 0) {
        val remaining = activeMaskFor(replacedTag)
        val restore = replacedMask and remaining.inv()
        if (restore != 0) sink.restoreTracks(replacedTag, restore)
      }
      return false
    }
    val entry = Entry(spec, nowMs)
    entries.add(entry)
    if (replacedMask != 0) {
      val remaining = activeMaskFor(replacedTag)
      val dropped = replacedMask and remaining.inv()
      if (dropped != 0) sink.restoreTracks(replacedTag, dropped)
      if (replacedTag != spec.tag && remaining != 0) evaluateTag(replacedTag, nowMs, sink)
    }
    val total = spec.delayMs + spec.durationMs
    if (total <= 0f) {
      entry.finished = true
      if (AnimRules.hasForwards(spec.fill)) {
        evaluateTag(spec.tag, nowMs, sink)
      } else {
        entries.remove(entry)
        val remaining = activeMaskFor(spec.tag)
        val restore = spec.trackMask and remaining.inv()
        if (restore != 0) sink.restoreTracks(spec.tag, restore)
        if (remaining != 0) evaluateTag(spec.tag, nowMs, sink)
      }
      sink.finished(spec.id, true)
      return true
    }
    evaluateTag(spec.tag, nowMs, sink)
    return true
  }

  /** Cancels animation [id], immediately restoring any tracks no longer driven on its tag. */
  fun cancel(id: Int, nowMs: Long, sink: Sink): Boolean {
    var idx = -1
    for (i in 0 until entries.size) if (entries[i].spec.id == id) { idx = i; break }
    if (idx < 0) return false
    val removed = entries.removeAt(idx)
    val tag = removed.spec.tag
    val remaining = activeMaskFor(tag)
    val restore = removed.spec.trackMask and remaining.inv()
    if (restore != 0) sink.restoreTracks(tag, restore)
    if (remaining != 0) evaluateTag(tag, nowMs, sink)
    sink.finished(id, false)
    return true
  }

  /** Arms single-commit native FLIP on [tag]. Duration <= 0 disarms. */
  fun armFlip(tag: Int, durationMs: Float, easing: Int) {
    if (durationMs <= 0f || !durationMs.isFinite()) {
      flipArms.remove(tag)
      return
    }
    if (!flipArms.containsKey(tag) && flipArms.size >= AnimRules.MAX_FLIP_ARMS) return
    val existing = flipArms[tag]
    flipArms[tag] = FlipArm(durationMs, easing, existing?.activeAnimId ?: 0)
  }

  fun isFlipArmed(tag: Int): Boolean = flipArms.containsKey(tag)

  /**
   * Called on `OP_UPDATE_LAYOUT` when an already-placed view receives a new Yoga frame.
   * If FLIP-armed and geometry changed, starts an inverse-transform native FLIP immediately
   * in the same frame, composing with any in-flight FLIP on [tag].
   */
  fun onLayoutChanged(
    tag: Int,
    oldL: Int,
    oldT: Int,
    oldW: Int,
    oldH: Int,
    newL: Int,
    newT: Int,
    newW: Int,
    newH: Int,
    density: Float,
    nowMs: Long,
    sink: Sink,
  ): Boolean {
    val arm = flipArms[tag] ?: return false
    // Read current animated transform if a prior FLIP is mid-flight on this tag.
    var curTxPx = 0f
    var curTyPx = 0f
    var curSx = 1f
    var curSy = 1f
    if (arm.activeAnimId != 0) {
      sampleScratch.clear()
      for (i in 0 until entries.size) {
        val e = entries[i]
        if (e.spec.id == arm.activeAnimId) {
          AnimRules.sampleAt(e.spec, (nowMs - e.startMs).coerceAtLeast(0L).toFloat(), sampleScratch)
          if (sampleScratch.writtenMask and AnimRules.TRACK_TRANSFORM != 0) {
            curTxPx = sampleScratch.txDp * density
            curTyPx = sampleScratch.tyDp * density
            curSx = sampleScratch.sx
            curSy = sampleScratch.sy
          }
          entries.removeAt(i)
          break
        }
      }
      arm.activeAnimId = 0
    }
    if (!AnimRules.computeFlipStart(oldL, oldT, oldW, oldH, newL, newT, newW, newH, curTxPx, curTyPx, curSx, curSy, density, flipStartScratch)) {
      val remaining = activeMaskFor(tag)
      if (remaining and AnimRules.TRACK_TRANSFORM == 0) sink.restoreTracks(tag, AnimRules.TRACK_TRANSFORM)
      return false
    }
    val id = nextInternalId--
    if (nextInternalId > -1) nextInternalId = -1 // guard wrap
    arm.activeAnimId = id
    val spec = AnimRules.flipSpec(id, tag, flipStartScratch, arm.durationMs, arm.easing)
    return start(spec, nowMs, sink)
  }

  /** Re-applies active animated tracks on [tag] (e.g., after `Props.applyCommon` updated base props). */
  fun reapplyTag(tag: Int, nowMs: Long, sink: Sink) {
    var found = false
    for (i in 0 until entries.size) if (entries[i].spec.tag == tag) { found = true; break }
    if (found) evaluateTag(tag, nowMs, sink)
  }

  /** Advances all running animations to [nowMs], applying samples, restoring expired tracks, and firing finish callbacks. */
  fun tick(nowMs: Long, sink: Sink) {
    if (entries.isEmpty()) return
    var touchedCount = 0
    for (i in 0 until entries.size) {
      val e = entries[i]
      if (e.finished) continue
      val tag = e.spec.tag
      var seen = false
      for (k in 0 until touchedCount) if (touchedTags[k] == tag) { seen = true; break }
      if (!seen && touchedCount < touchedTags.size) touchedTags[touchedCount++] = tag
    }
    for (k in 0 until touchedCount) {
      stepTag(touchedTags[k], nowMs, sink)
    }
  }

  /** Drops all animations and FLIP arms associated with a deleted view tag. */
  fun viewDeleted(tag: Int) {
    flipArms.remove(tag)
    for (i in entries.size - 1 downTo 0) {
      if (entries[i].spec.tag == tag) entries.removeAt(i)
    }
  }

  fun clear() {
    entries.clear()
    flipArms.clear()
  }

  private fun evaluateTag(tag: Int, nowMs: Long, sink: Sink) {
    sampleScratch.clear()
    for (i in 0 until entries.size) {
      val e = entries[i]
      if (e.spec.tag != tag) continue
      val elapsed = (nowMs - e.startMs).coerceAtLeast(0L).toFloat()
      AnimRules.sampleAt(e.spec, elapsed, sampleScratch)
    }
    if (sampleScratch.writtenMask != 0) sink.applySample(tag, sampleScratch)
  }

  private fun stepTag(tag: Int, nowMs: Long, sink: Sink) {
    sampleScratch.clear()
    var expiredMask = 0
    var finishedIdsCount = 0
    // Reuse a small stack array for finished ids (<= MAX_ACTIVE_ANIMS).
    var finishedIds: IntArray? = null
    var i = 0
    while (i < entries.size) {
      val e = entries[i]
      if (e.spec.tag != tag) { i++; continue }
      val elapsed = (nowMs - e.startMs).coerceAtLeast(0L).toFloat()
      val running = AnimRules.sampleAt(e.spec, elapsed, sampleScratch)
      if (!running && !e.finished) {
        e.finished = true
        var arr = finishedIds ?: IntArray(8).also { finishedIds = it }
        if (finishedIdsCount >= arr.size) {
          arr = arr.copyOf(arr.size * 2)
          finishedIds = arr
        }
        arr[finishedIdsCount++] = e.spec.id
        if (!AnimRules.hasForwards(e.spec.fill)) {
          expiredMask = expiredMask or e.spec.trackMask
          if (e.spec.id < 0) flipArms[tag]?.let { if (it.activeAnimId == e.spec.id) it.activeAnimId = 0 }
          entries.removeAt(i)
          continue
        }
      }
      i++
    }
    val remainingMask = activeMaskFor(tag)
    val restoreMask = expiredMask and remainingMask.inv()
    if (restoreMask != 0) sink.restoreTracks(tag, restoreMask)
    if (sampleScratch.writtenMask != 0) sink.applySample(tag, sampleScratch)
    val arr = finishedIds
    if (arr != null) {
      for (k in 0 until finishedIdsCount) {
        val fid = arr[k]
        if (fid >= 0) sink.finished(fid, true)
      }
    }
  }
}

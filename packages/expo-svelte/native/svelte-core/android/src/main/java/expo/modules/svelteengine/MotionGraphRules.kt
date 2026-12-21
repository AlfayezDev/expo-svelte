package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Pure, deterministic UI-thread motion graph core for [MotionGraph] (zero Android imports).
 * Verified on the host JVM by `MotionGraphRulesCheck.kt` across analytical
 * spring/timing/bezier tests, cycle rejection, and a 3,000-step adversarial DST.
 *
 * TigerStyle invariants:
 * - Fixed static capacity ([MAX_NODES], [MAX_BINDINGS], [MAX_STOPS], [MAX_SEQ_STEPS]).
 * - Zero heap allocations inside [step] and [evaluate].
 * - Sub-stepped RK4 spring integration (`<= 1/240s`) for stability at high stiffness.
 */
object MotionGraphRules {
  const val MAX_NODES = 512
  const val MAX_BINDINGS = 1024
  const val MAX_STOPS = 8
  const val MAX_SEQ_STEPS = 4
  const val MAX_EVAL_PASSES = 8

  // Node kinds
  const val KIND_FREE = 0
  const val KIND_VALUE = 1
  const val KIND_DERIVED = 2

  // Active animation kinds on a VALUE node
  const val ANIM_NONE = 0
  const val ANIM_TIMING = 1
  const val ANIM_SPRING = 2
  const val ANIM_DECAY = 3

  // Easing modes for ANIM_TIMING
  const val EASE_LINEAR = 0
  const val EASE_CUBIC_OUT = 1
  const val EASE_CUBIC_IN_OUT = 2
  const val EASE_QUAD_OUT = 3
  const val EASE_BEZIER = 4

  // Extrapolation modes
  const val EXTRAP_CLAMP = 0
  const val EXTRAP_EXTEND = 1

  // Derived node ops
  const val OP_INTERP = 1
  const val OP_ADD = 2
  const val OP_SUB = 3
  const val OP_MUL = 4
  const val OP_DIV = 5
  const val OP_MIN = 6
  const val OP_MAX = 7
  const val OP_CLAMP = 8
  const val OP_AFFINE = 9 // a * p0 + p1
  const val OP_STEP = 10  // if (a >= p0) p1 else 0
  const val OP_ABS = 11

  // Target view property codes
  const val PROP_OPACITY = 1
  const val PROP_TX = 2
  const val PROP_TY = 3
  const val PROP_SX = 4
  const val PROP_SY = 5
  const val PROP_SCALE = 6
  const val PROP_ROT = 7
  const val PROP_BG_COLOR = 8
  const val PROP_BORDER_COLOR = 9
  const val PROP_BORDER_RADIUS = 10
  const val PROP_Z_INDEX = 11
  const val PROP_WIDTH = 12
  const val PROP_HEIGHT = 13
  const val PROP_TOP = 14
  const val PROP_ORIGIN_X = 15
  const val PROP_ORIGIN_Y = 16
  const val PROP_LEFT = 17
  const val PROP_POINTER_EVENTS = 18
  const val PROP_TEXT_COLOR = 19

  // Batch wire opcodes (`__svelteDirectEngine.motionBatch(ints, floats)`)
  const val CMD_CREATE_VALUE = 1
  const val CMD_SET_VALUE = 2
  const val CMD_TIMING = 3
  const val CMD_SPRING = 4
  const val CMD_CANCEL = 5
  const val CMD_RELEASE_NODE = 6
  const val CMD_DERIVE = 7
  const val CMD_BIND_PROP = 8
  const val CMD_UNBIND_PROP = 9
  const val CMD_UNBIND_TAG = 10
  const val CMD_BIND_SCROLL = 11
  const val CMD_BIND_KEYBOARD = 12
  const val CMD_SEQUENCE_STEP = 13
  const val CMD_DECAY = 14

  /** Evaluate cubic bezier `y(t)` for normalized input `x in [0, 1]` using 5 Newton-Raphson iterations. */
  fun cubicBezier(xRaw: Float, x1: Float, y1: Float, x2: Float, y2: Float): Float {
    val x = xRaw.coerceIn(0f, 1f)
    if (x <= 0f) return 0f
    if (x >= 1f) return 1f
    val cx = 3f * x1
    val bx = 3f * (x2 - x1) - cx
    val ax = 1f - cx - bx
    val cy = 3f * y1
    val by = 3f * (y2 - y1) - cy
    val ay = 1f - cy - by
    var t = x
    for (iter in 0 until 5) {
      val curX = ((ax * t + bx) * t + cx) * t - x
      if (abs(curX) < 1e-5f) break
      val dx = (3f * ax * t + 2f * bx) * t + cx
      if (abs(dx) < 1e-5f) break
      t = (t - curX / dx).coerceIn(0f, 1f)
    }
    return ((ay * t + by) * t + cy) * t
  }

  fun ease(tRaw: Float, easing: Int, x1: Float, y1: Float, x2: Float, y2: Float): Float {
    val t = tRaw.coerceIn(0f, 1f)
    return when (easing) {
      EASE_CUBIC_OUT -> {
        val u = 1f - t
        1f - u * u * u
      }
      EASE_CUBIC_IN_OUT -> if (t < 0.5f) 4f * t * t * t else {
        val u = -2f * t + 2f
        1f - (u * u * u) * 0.5f
      }
      EASE_QUAD_OUT -> {
        val u = 1f - t
        1f - u * u
      }
      EASE_BEZIER -> cubicBezier(t, x1, y1, x2, y2)
      else -> t
    }
  }

  /** Piecewise-linear float interpolation over `[0 until count]` stops. */
  fun interpolateFloat(
    x: Float,
    inputs: FloatArray,
    outputs: FloatArray,
    count: Int,
    extrap: Int,
  ): Float {
    if (count <= 0) return x
    if (count == 1) return outputs[0]
    if (x <= inputs[0]) {
      if (extrap == EXTRAP_CLAMP) return outputs[0]
      val span = inputs[1] - inputs[0]
      if (abs(span) < 1e-6f) return outputs[0]
      return outputs[0] + ((x - inputs[0]) / span) * (outputs[1] - outputs[0])
    }
    val last = count - 1
    if (x >= inputs[last]) {
      if (extrap == EXTRAP_CLAMP) return outputs[last]
      val span = inputs[last] - inputs[last - 1]
      if (abs(span) < 1e-6f) return outputs[last]
      return outputs[last - 1] + ((x - inputs[last - 1]) / span) * (outputs[last] - outputs[last - 1])
    }
    for (i in 0 until last) {
      val lo = inputs[i]
      val hi = inputs[i + 1]
      if (x <= hi) {
        val span = hi - lo
        val frac = if (abs(span) < 1e-6f) 0f else (x - lo) / span
        return outputs[i] + (outputs[i + 1] - outputs[i]) * frac
      }
    }
    return outputs[last]
  }

  /** Piecewise-linear ARGB color interpolation over `[0 until count]` stops. */
  fun interpolateColor(
    x: Float,
    inputs: FloatArray,
    colors: IntArray,
    count: Int,
  ): Int {
    if (count <= 0) return 0
    if (count == 1 || x <= inputs[0]) return colors[0]
    val last = count - 1
    if (x >= inputs[last]) return colors[last]
    for (i in 0 until last) {
      val lo = inputs[i]
      val hi = inputs[i + 1]
      if (x <= hi) {
        val span = hi - lo
        val frac = if (abs(span) < 1e-6f) 0f else ((x - lo) / span).coerceIn(0f, 1f)
        return blendArgb(colors[i], colors[i + 1], frac)
      }
    }
    return colors[last]
  }

  fun blendArgb(c0: Int, c1: Int, tRaw: Float): Int {
    val t = tRaw.coerceIn(0f, 1f)
    val a0 = (c0 ushr 24) and 0xFF; val r0 = (c0 ushr 16) and 0xFF; val g0 = (c0 ushr 8) and 0xFF; val b0 = c0 and 0xFF
    val a1 = (c1 ushr 24) and 0xFF; val r1 = (c1 ushr 16) and 0xFF; val g1 = (c1 ushr 8) and 0xFF; val b1 = c1 and 0xFF
    val a = (a0 + (a1 - a0) * t + 0.5f).toInt().coerceIn(0, 255)
    val r = (r0 + (r1 - r0) * t + 0.5f).toInt().coerceIn(0, 255)
    val g = (g0 + (g1 - g0) * t + 0.5f).toInt().coerceIn(0, 255)
    val b = (b0 + (b1 - b0) * t + 0.5f).toInt().coerceIn(0, 255)
    return (a shl 24) or (r shl 16) or (g shl 8) or b
  }

  class SeqStep {
    var animKind = ANIM_NONE
    var seq = 0
    var toValue = 0f
    var durationMs = 0f
    var delayMs = 0f
    var easing = EASE_LINEAR
    var bx1 = 0f; var by1 = 0f; var bx2 = 1f; var by2 = 1f
    var stiffness = 380f; var damping = 36f; var mass = 1f
    var overshootClamping = false
    var restDisp = 0.005f; var restSpeed = 0.005f
  }

  class Node {
    var kind = KIND_FREE
    var value = 0f
    var dirty = false

    // Active animation state (KIND_VALUE)
    var animKind = ANIM_NONE
    var animSeq = 0
    var fromValue = 0f
    var toValue = 0f
    var velocity = 0f
    var elapsedMs = 0f
    var delayMs = 0f
    var durationMs = 0f
    var easing = EASE_LINEAR
    var bx1 = 0f; var by1 = 0f; var bx2 = 1f; var by2 = 1f
    var stiffness = 380f
    var damping = 36f
    var mass = 1f
    var overshootClamping = false
    var restDisp = 0.005f
    var restSpeed = 0.005f
    var decayDecel = 0.998f
    var clampMin = Float.NEGATIVE_INFINITY
    var clampMax = Float.POSITIVE_INFINITY

    // Queued sequence steps (fixed pool of MAX_SEQ_STEPS)
    val seqQueue = Array(MAX_SEQ_STEPS) { SeqStep() }
    var seqCount = 0

    // Derived expression state (KIND_DERIVED)
    var op = 0
    var parentA = 0
    var parentB = 0
    var p0 = 0f
    var p1 = 0f
    var stopCount = 0
    var extrap = EXTRAP_CLAMP
    val inputs = FloatArray(MAX_STOPS)
    val outputs = FloatArray(MAX_STOPS)

    fun reset() {
      kind = KIND_FREE
      value = 0f
      dirty = false
      animKind = ANIM_NONE
      animSeq = 0
      velocity = 0f
      elapsedMs = 0f
      seqCount = 0
      op = 0; parentA = 0; parentB = 0; p0 = 0f; p1 = 0f
      stopCount = 0; extrap = EXTRAP_CLAMP
    }
  }

  class PropBinding {
    var active = false
    var bindingId = 0
    var targetTag = 0
    var propCode = 0
    var valueId = 0
    var stopCount = 0
    var extrap = EXTRAP_CLAMP
    val inputs = FloatArray(MAX_STOPS)
    val outputs = FloatArray(MAX_STOPS)
    val colors = IntArray(MAX_STOPS)
  }

  class FinishEvent(var id: Int = 0, var seq: Int = 0, var finished: Boolean = false, var value: Float = 0f)

  /** Fixed-capacity deterministic motion graph state (0 allocations during tick/evaluate). */
  class GraphState {
    val nodes = Array(MAX_NODES) { Node() }
    val bindings = Array(MAX_BINDINGS) { PropBinding() }
    var activeAnimCount = 0
      private set
    var bindingCount = 0
      private set

    // Pre-allocated finish event buffer filled by `step()` / `cancel()`, sized to MAX_NODES so no finishes drop.
    val finishes = Array(MAX_NODES) { FinishEvent() }
    var finishCount = 0
      private set

    // Pre-allocated touched target tag scratch buffer filled by `collectDirtyTags()`
    val dirtyTags = IntArray(MAX_BINDINGS)
    var dirtyTagCount = 0
      private set
    private val cycleStack = IntArray(32)

    fun clearFinishes() { finishCount = 0 }

    private fun pushFinish(id: Int, seq: Int, finished: Boolean, value: Float) {
      if (seq <= 0 || finishCount >= finishes.size) return
      val e = finishes[finishCount++]
      e.id = id
      e.seq = seq
      e.finished = finished
      e.value = value
    }

    private fun validId(id: Int): Boolean = id in 1 until MAX_NODES

    fun createValue(id: Int, initial: Float): Boolean {
      if (!validId(id)) return false
      val n = nodes[id]
      if (n.animKind != ANIM_NONE) activeAnimCount = max(0, activeAnimCount - 1)
      n.reset()
      n.kind = KIND_VALUE
      n.value = if (initial.isFinite()) initial else 0f
      n.dirty = true
      return true
    }

    fun setValue(id: Int, value: Float): Boolean {
      if (!validId(id)) return false
      val n = nodes[id]
      if (n.kind == KIND_FREE) {
        n.kind = KIND_VALUE
      } else if (n.kind != KIND_VALUE) {
        return false
      }
      cancelInternal(id, n)
      val safe = if (value.isFinite()) value else 0f
      if (n.value != safe || !n.dirty) {
        n.value = safe
        n.dirty = true
      }
      return true
    }

    fun startTiming(
      id: Int,
      seq: Int,
      toValue: Float,
      durationMs: Float,
      easing: Int,
      delayMs: Float = 0f,
      bx1: Float = 0f,
      by1: Float = 0f,
      bx2: Float = 1f,
      by2: Float = 1f,
    ): Boolean {
      if (!validId(id) || !toValue.isFinite()) return false
      val n = nodes[id]
      if (n.kind == KIND_FREE) n.kind = KIND_VALUE
      if (n.kind != KIND_VALUE) return false
      cancelInternal(id, n)
      if (durationMs <= 0f && delayMs <= 0f) {
        n.value = toValue
        n.dirty = true
        pushFinish(id, seq, true, toValue)
        return true
      }
      n.animKind = ANIM_TIMING
      n.animSeq = seq
      n.fromValue = n.value
      n.toValue = toValue
      n.elapsedMs = 0f
      n.delayMs = max(0f, delayMs)
      n.durationMs = max(0f, durationMs)
      n.easing = easing
      n.bx1 = bx1; n.by1 = by1; n.bx2 = bx2; n.by2 = by2
      activeAnimCount++
      return true
    }

    fun startSpring(
      id: Int,
      seq: Int,
      toValue: Float,
      stiffness: Float,
      damping: Float,
      mass: Float,
      initVelocity: Float = Float.NaN,
      overshootClamping: Boolean = false,
      restDisp: Float = 0.005f,
      restSpeed: Float = 0.005f,
    ): Boolean {
      if (!validId(id) || !toValue.isFinite()) return false
      val n = nodes[id]
      if (n.kind == KIND_FREE) n.kind = KIND_VALUE
      if (n.kind != KIND_VALUE) return false
      val inheritedVel = if (initVelocity.isFinite()) initVelocity else if (n.animKind == ANIM_SPRING) n.velocity else 0f
      cancelInternal(id, n)
      n.animKind = ANIM_SPRING
      n.animSeq = seq
      n.fromValue = n.value
      n.toValue = toValue
      n.velocity = inheritedVel
      n.stiffness = max(1f, stiffness)
      n.damping = max(0.1f, damping)
      n.mass = max(0.05f, mass)
      n.overshootClamping = overshootClamping
      n.restDisp = max(1e-4f, restDisp)
      n.restSpeed = max(1e-4f, restSpeed)
      activeAnimCount++
      return true
    }

    fun startDecay(
      id: Int,
      seq: Int,
      velocity: Float,
      deceleration: Float = 0.998f,
      clampMin: Float = Float.NEGATIVE_INFINITY,
      clampMax: Float = Float.POSITIVE_INFINITY,
    ): Boolean {
      if (!validId(id) || !velocity.isFinite()) return false
      val n = nodes[id]
      if (n.kind == KIND_FREE) n.kind = KIND_VALUE
      if (n.kind != KIND_VALUE) return false
      cancelInternal(id, n)
      n.animKind = ANIM_DECAY
      n.animSeq = seq
      n.velocity = velocity
      n.decayDecel = deceleration.coerceIn(0.8f, 0.9999f)
      n.clampMin = clampMin
      n.clampMax = clampMax
      activeAnimCount++
      return true
    }

    fun enqueueSequenceTiming(
      id: Int,
      seq: Int,
      toValue: Float,
      durationMs: Float,
      easing: Int,
      delayMs: Float = 0f,
      bx1: Float = 0f,
      by1: Float = 0f,
      bx2: Float = 1f,
      by2: Float = 1f,
    ): Boolean {
      if (!validId(id)) return false
      val n = nodes[id]
      if (n.kind != KIND_VALUE) return false
      if (n.animKind == ANIM_NONE) {
        return startTiming(id, seq, toValue, durationMs, easing, delayMs, bx1, by1, bx2, by2)
      }
      if (n.seqCount >= MAX_SEQ_STEPS) return false
      val s = n.seqQueue[n.seqCount++]
      s.animKind = ANIM_TIMING
      s.seq = seq
      s.toValue = toValue
      s.durationMs = max(0f, durationMs)
      s.delayMs = max(0f, delayMs)
      s.easing = easing
      s.bx1 = bx1; s.by1 = by1; s.bx2 = bx2; s.by2 = by2
      return true
    }

    fun enqueueSequenceSpring(
      id: Int,
      seq: Int,
      toValue: Float,
      stiffness: Float,
      damping: Float,
      mass: Float,
      overshootClamping: Boolean = false,
      restDisp: Float = 0.005f,
      restSpeed: Float = 0.005f,
    ): Boolean {
      if (!validId(id)) return false
      val n = nodes[id]
      if (n.kind != KIND_VALUE) return false
      if (n.animKind == ANIM_NONE) {
        return startSpring(id, seq, toValue, stiffness, damping, mass, Float.NaN, overshootClamping, restDisp, restSpeed)
      }
      if (n.seqCount >= MAX_SEQ_STEPS) return false
      val s = n.seqQueue[n.seqCount++]
      s.animKind = ANIM_SPRING
      s.seq = seq
      s.toValue = toValue
      s.stiffness = max(1f, stiffness)
      s.damping = max(0.1f, damping)
      s.mass = max(0.05f, mass)
      s.overshootClamping = overshootClamping
      s.restDisp = max(1e-4f, restDisp)
      s.restSpeed = max(1e-4f, restSpeed)
      return true
    }

    fun cancel(id: Int) {
      if (!validId(id)) return
      cancelInternal(id, nodes[id])
    }

    private fun cancelInternal(id: Int, n: Node) {
      if (n.animKind != ANIM_NONE) {
        val prevSeq = n.animSeq
        n.animKind = ANIM_NONE
        n.animSeq = 0
        n.seqCount = 0
        activeAnimCount = max(0, activeAnimCount - 1)
        pushFinish(id, prevSeq, false, n.value)
      }
    }

    /** Checks cycle-freedom before attaching a derived node `outId -> (aId, bId)`. */
    private fun wouldCreateCycle(outId: Int, depId: Int): Boolean {
      if (depId == 0) return false
      if (depId == outId) return true
      // Bounded iterative DFS using pre-allocated scratch stack (zero recursion, zero allocation).
      val stack = cycleStack
      var sp = 0
      stack[sp++] = depId
      var steps = 0
      while (sp > 0 && steps < 64) {
        steps++
        val cur = stack[--sp]
        if (cur == outId) return true
        if (!validId(cur)) continue
        val cn = nodes[cur]
        if (cn.kind != KIND_DERIVED) continue
        if (cn.parentA != 0 && sp < stack.size) stack[sp++] = cn.parentA
        if (cn.parentB != 0 && sp < stack.size) stack[sp++] = cn.parentB
      }
      return steps >= 64
    }

    fun defineDerived(
      outId: Int,
      op: Int,
      aId: Int,
      bId: Int,
      p0: Float = 0f,
      p1: Float = 0f,
      stopCount: Int = 0,
      extrap: Int = EXTRAP_CLAMP,
      inputs: FloatArray? = null,
      outputs: FloatArray? = null,
    ): Boolean {
      if (!validId(outId)) return false
      if (wouldCreateCycle(outId, aId) || wouldCreateCycle(outId, bId)) return false
      val n = nodes[outId]
      if (n.animKind != ANIM_NONE) activeAnimCount = max(0, activeAnimCount - 1)
      n.reset()
      n.kind = KIND_DERIVED
      n.op = op
      n.parentA = if (validId(aId)) aId else 0
      n.parentB = if (validId(bId)) bId else 0
      n.p0 = p0
      n.p1 = p1
      val sc = stopCount.coerceIn(0, MAX_STOPS)
      n.stopCount = sc
      n.extrap = extrap
      if (sc > 0 && inputs != null && outputs != null) {
        for (i in 0 until sc) {
          n.inputs[i] = inputs[i]
          n.outputs[i] = outputs[i]
        }
      }
      n.dirty = true
      return true
    }

    fun releaseNode(id: Int) {
      if (!validId(id)) return
      val n = nodes[id]
      if (n.animKind != ANIM_NONE) activeAnimCount = max(0, activeAnimCount - 1)
      n.reset()
      for (i in 0 until bindingCount) {
        val b = bindings[i]
        if (b.active && b.valueId == id) b.active = false
      }
      compactBindings()
    }

    fun bindProp(
      bindingId: Int,
      targetTag: Int,
      propCode: Int,
      valueId: Int,
      stopCount: Int,
      extrap: Int,
      inputs: FloatArray?,
      outputs: FloatArray?,
      colors: IntArray?,
    ): Boolean {
      if (targetTag <= 0 || !validId(valueId)) return false
      // Update existing bindingId in place if present.
      var slot = -1
      for (i in 0 until bindingCount) {
        if (bindings[i].active && bindings[i].bindingId == bindingId) { slot = i; break }
      }
      if (slot < 0) {
        if (bindingCount >= MAX_BINDINGS) return false
        slot = bindingCount++
      }
      val b = bindings[slot]
      b.active = true
      b.bindingId = bindingId
      b.targetTag = targetTag
      b.propCode = propCode
      b.valueId = valueId
      val sc = stopCount.coerceIn(0, MAX_STOPS)
      b.stopCount = sc
      b.extrap = extrap
      for (i in 0 until sc) {
        b.inputs[i] = inputs?.getOrNull(i) ?: 0f
        b.outputs[i] = outputs?.getOrNull(i) ?: 0f
        b.colors[i] = colors?.getOrNull(i) ?: 0
      }
      nodes[valueId].dirty = true
      return true
    }

    fun unbindProp(bindingId: Int) {
      var changed = false
      for (i in 0 until bindingCount) {
        if (bindings[i].active && bindings[i].bindingId == bindingId) {
          bindings[i].active = false
          changed = true
        }
      }
      if (changed) compactBindings()
    }

    fun unbindTag(targetTag: Int) {
      var changed = false
      for (i in 0 until bindingCount) {
        if (bindings[i].active && bindings[i].targetTag == targetTag) {
          bindings[i].active = false
          changed = true
        }
      }
      if (changed) compactBindings()
    }

    private fun compactBindings() {
      var write = 0
      for (read in 0 until bindingCount) {
        if (bindings[read].active) {
          if (write != read) {
            val tmp = bindings[write]
            bindings[write] = bindings[read]
            bindings[read] = tmp
          }
          write++
        }
      }
      bindingCount = write
    }

    /** Advances all active animations by [dtSec] (clamped `<= 0.05s`) and evaluates all derived nodes. */
    fun step(dtSecRaw: Float): Boolean {
      val dtSec = dtSecRaw.coerceIn(0f, 0.05f)
      val dtMs = dtSec * 1000f
      var anyMoved = false
      var remaining = 0
      for (id in 1 until MAX_NODES) {
        val n = nodes[id]
        if (n.kind != KIND_VALUE || n.animKind == ANIM_NONE) continue
        val settled = advanceNode(n, dtSec, dtMs)
        n.dirty = true
        anyMoved = true
        if (settled) {
          val doneSeq = n.animSeq
          val doneVal = n.value
          if (n.seqCount > 0) {
            popNextSequenceStep(n)
            remaining++
          } else {
            n.animKind = ANIM_NONE
            n.animSeq = 0
            pushFinish(id, doneSeq, true, doneVal)
          }
        } else {
          remaining++
        }
      }
      activeAnimCount = remaining
      evaluateGraph()
      return anyMoved
    }

    private fun advanceNode(n: Node, dtSec: Float, dtMs: Float): Boolean {
      when (n.animKind) {
        ANIM_TIMING -> {
          n.elapsedMs += dtMs
          if (n.elapsedMs < n.delayMs) return false
          val active = n.elapsedMs - n.delayMs
          if (n.durationMs <= 0f || active >= n.durationMs) {
            n.value = n.toValue
            n.velocity = 0f
            return true
          }
          val u = ease(active / n.durationMs, n.easing, n.bx1, n.by1, n.bx2, n.by2)
          n.value = n.fromValue + (n.toValue - n.fromValue) * u
          return false
        }
        ANIM_SPRING -> {
          // Fixed <= 1/240s RK4 sub-stepping guarantees stability for high-stiffness UI springs.
          val subSteps = max(1, (dtSec / 0.004f).toInt() + 1)
          val h = dtSec / subSteps
          var x = n.value
          var v = n.velocity
          val target = n.toValue
          val k = n.stiffness
          val c = n.damping
          val invM = 1f / n.mass
          val startSide = target - n.fromValue
          for (s in 0 until subSteps) {
            val a1 = (k * (target - x) - c * v) * invM
            val x2 = x + 0.5f * h * v
            val v2 = v + 0.5f * h * a1
            val a2 = (k * (target - x2) - c * v2) * invM
            val x3 = x + 0.5f * h * v2
            val v3 = v + 0.5f * h * a2
            val a3 = (k * (target - x3) - c * v3) * invM
            val x4 = x + h * v3
            val v4 = v + h * a3
            val a4 = (k * (target - x4) - c * v4) * invM
            x += (h / 6f) * (v + 2f * v2 + 2f * v3 + v4)
            v += (h / 6f) * (a1 + 2f * a2 + 2f * a3 + a4)
            if (n.overshootClamping) {
              val crossed = (startSide > 0f && x >= target) || (startSide < 0f && x <= target)
              if (crossed) {
                n.value = target
                n.velocity = 0f
                return true
              }
            }
          }
          if (!x.isFinite() || !v.isFinite()) {
            n.value = target
            n.velocity = 0f
            return true
          }
          n.value = x
          n.velocity = v
          val done = abs(target - x) <= n.restDisp && abs(v) <= n.restSpeed
          if (done) {
            n.value = target
            n.velocity = 0f
          }
          return done
        }
        ANIM_DECAY -> {
          val factor = n.decayDecel.toDouble().pow(dtMs.toDouble()).toFloat()
          val nextVel = n.velocity * factor
          val avgVel = 0.5f * (n.velocity + nextVel)
          var nextPos = n.value + avgVel * dtSec
          var clamped = false
          if (nextPos < n.clampMin) { nextPos = n.clampMin; clamped = true }
          if (nextPos > n.clampMax) { nextPos = n.clampMax; clamped = true }
          n.value = nextPos
          n.velocity = if (clamped) 0f else nextVel
          return clamped || abs(n.velocity) < 5f
        }
      }
      return true
    }

    private fun popNextSequenceStep(n: Node) {
      val s = n.seqQueue[0]
      n.animKind = s.animKind
      n.animSeq = s.seq
      n.fromValue = n.value
      n.toValue = s.toValue
      n.elapsedMs = 0f
      n.delayMs = s.delayMs
      n.durationMs = s.durationMs
      n.easing = s.easing
      n.bx1 = s.bx1; n.by1 = s.by1; n.bx2 = s.bx2; n.by2 = s.by2
      n.stiffness = s.stiffness; n.damping = s.damping; n.mass = s.mass
      n.overshootClamping = s.overshootClamping
      n.restDisp = s.restDisp; n.restSpeed = s.restSpeed
      for (i in 1 until n.seqCount) {
        val dst = n.seqQueue[i - 1]
        val src = n.seqQueue[i]
        dst.animKind = src.animKind; dst.seq = src.seq; dst.toValue = src.toValue
        dst.durationMs = src.durationMs; dst.delayMs = src.delayMs; dst.easing = src.easing
        dst.bx1 = src.bx1; dst.by1 = src.by1; dst.bx2 = src.bx2; dst.by2 = src.by2
        dst.stiffness = src.stiffness; dst.damping = src.damping; dst.mass = src.mass
        dst.overshootClamping = src.overshootClamping; dst.restDisp = src.restDisp; dst.restSpeed = src.restSpeed
      }
      n.seqCount--
    }

    /** Evaluates all derived DAG nodes in bounded multi-pass topological relaxation. */
    fun evaluateGraph() {
      for (pass in 0 until MAX_EVAL_PASSES) {
        var changed = false
        for (id in 1 until MAX_NODES) {
          val n = nodes[id]
          if (n.kind != KIND_DERIVED) continue
          val a = if (n.parentA != 0) nodes[n.parentA].value else 0f
          val b = if (n.parentB != 0) nodes[n.parentB].value else 0f
          val nextVal = when (n.op) {
            OP_INTERP -> interpolateFloat(a, n.inputs, n.outputs, n.stopCount, n.extrap)
            OP_ADD -> a + b
            OP_SUB -> a - b
            OP_MUL -> a * b
            OP_DIV -> if (abs(b) > 1e-6f) a / b else 0f
            OP_MIN -> min(a, b)
            OP_MAX -> max(a, b)
            OP_CLAMP -> a.coerceIn(min(n.p0, n.p1), max(n.p0, n.p1))
            OP_AFFINE -> a * n.p0 + n.p1
            OP_STEP -> if (a >= n.p0) n.p1 else 0f
            OP_ABS -> abs(a)
            else -> a
          }
          val safe = if (nextVal.isFinite()) nextVal else 0f
          if (safe != n.value || n.dirty) {
            n.value = safe
            n.dirty = true
            changed = true
          }
        }
        if (!changed) break
      }
    }

    /** Collects deduplicated target view tags that have at least one dirty binding, then clears dirty flags. */
    fun collectDirtyTags(): Int {
      dirtyTagCount = 0
      for (i in 0 until bindingCount) {
        val b = bindings[i]
        if (!b.active) continue
        if (!nodes[b.valueId].dirty) continue
        val tag = b.targetTag
        var seen = false
        for (k in 0 until dirtyTagCount) {
          if (dirtyTags[k] == tag) { seen = true; break }
        }
        if (!seen && dirtyTagCount < dirtyTags.size) {
          dirtyTags[dirtyTagCount++] = tag
        }
      }
      for (id in 1 until MAX_NODES) {
        nodes[id].dirty = false
      }
      return dirtyTagCount
    }

    fun evaluateBindingFloat(b: PropBinding): Float {
      val v = nodes[b.valueId].value
      return if (b.stopCount > 0) interpolateFloat(v, b.inputs, b.outputs, b.stopCount, b.extrap) else v
    }

    fun evaluateBindingColor(b: PropBinding): Int {
      val v = nodes[b.valueId].value
      return if (b.stopCount > 0) interpolateColor(v, b.inputs, b.colors, b.stopCount) else 0
    }

    fun clear() {
      for (id in 1 until MAX_NODES) nodes[id].reset()
      for (i in 0 until bindingCount) bindings[i].active = false
      bindingCount = 0
      activeAnimCount = 0
      finishCount = 0
      dirtyTagCount = 0
    }
  }
}

package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs

private var checks = 0

private fun checkTrue(cond: Boolean, label: String) {
  checks++
  if (!cond) error("$label: assertion failed")
}

private fun checkNear(actual: Float, expected: Float, eps: Float, label: String) {
  checks++
  if (!actual.isFinite() || abs(actual - expected) > eps) {
    error("$label: expected=$expected actual=$actual (eps=$eps)")
  }
}

private fun checkEq(actual: Any?, expected: Any?, label: String) {
  checks++
  if (actual != expected) error("$label: expected=$expected actual=$actual")
}

private class MotionRng(private var s: Long) {
  fun nextLong(): Long {
    var x = s
    x = x xor (x shl 13); x = x xor (x ushr 7); x = x xor (x shl 17)
    s = x
    return x
  }
  fun nextInt(bound: Int): Int = ((nextLong() ushr 1) % bound).toInt()
  fun nextFloat(): Float = ((nextLong() ushr 40).toFloat()) / (1L shl 24).toFloat()
}

fun main(args: Array<String>) {
  val g = MotionGraphRules.GraphState()

  // 1. Cubic bezier & easing monotonicity & boundary checks
  run {
    checkNear(MotionGraphRules.cubicBezier(0f, 0.4f, 0f, 0.2f, 1f), 0f, 1e-4f, "bezier(0)=0")
    checkNear(MotionGraphRules.cubicBezier(1f, 0.4f, 0f, 0.2f, 1f), 1f, 1e-4f, "bezier(1)=1")
    var prev = 0f
    for (i in 1..20) {
      val y = MotionGraphRules.cubicBezier(i / 20f, 0.4f, 0f, 0.2f, 1f)
      checkTrue(y >= prev - 1e-4f, "material bezier monotonic at $i")
      prev = y
    }
  }

  // 2. Critically-damped high-stiffness spring stability (MorphTray SPRING_MORPH: stiffness=640, damping=42, mass=0.78)
  run {
    g.createValue(1, 0f)
    g.startSpring(1, seq = 10, toValue = 420f, stiffness = 640f, damping = 42f, mass = 0.78f, overshootClamping = true)
    var settled = false
    for (frame in 0 until 200) {
      g.step(1f / 60f)
      checkTrue(g.nodes[1].value in -1f..420.01f, "overshootClamping spring stays bounded frame=$frame")
      if (g.finishCount > 0) {
        checkEq(g.finishes[0].id, 1, "spring finish id")
        checkEq(g.finishes[0].seq, 10, "spring finish seq")
        checkEq(g.finishes[0].finished, true, "spring finish true")
        checkNear(g.finishes[0].value, 420f, 1e-3f, "spring settled exactly at target")
        settled = true
        g.clearFinishes()
        break
      }
    }
    checkTrue(settled, "high-stiffness spring converges cleanly")
  }

  // 3. Sequence queue (sendPulse: 1 -> 1.12 in 70ms -> spring back to 1)
  run {
    g.createValue(2, 1f)
    g.startTiming(2, seq = 20, toValue = 1.12f, durationMs = 70f, easing = MotionGraphRules.EASE_QUAD_OUT)
    g.enqueueSequenceSpring(2, seq = 21, toValue = 1f, stiffness = 420f, damping = 30f, mass = 1f)
    var peak = 0f
    var finishedFinal = false
    for (frame in 0 until 150) {
      g.step(1f / 60f)
      if (g.nodes[2].value > peak) peak = g.nodes[2].value
      for (k in 0 until g.finishCount) {
        if (g.finishes[k].seq == 21 && g.finishes[k].finished) finishedFinal = true
      }
      g.clearFinishes()
      if (finishedFinal) break
    }
    checkTrue(peak >= 1.11f, "sequence reached pulse peak ($peak)")
    checkTrue(finishedFinal, "sequence finished final spring step")
    checkNear(g.nodes[2].value, 1f, 1e-3f, "sequence returned to 1.0")
  }

  // 4. Multi-level derived DAG (InboxTab header collapse: rawCollapse = interp(scrollY, [8,64], [0,1]), collapse = rawCollapse * (1 - pinned))
  run {
    g.clear()
    g.createValue(1, 0f)   // scrollY
    g.createValue(2, 0f)   // pinned
    g.defineDerived(3, MotionGraphRules.OP_INTERP, 1, 0, stopCount = 2, extrap = MotionGraphRules.EXTRAP_CLAMP,
      inputs = floatArrayOf(8f, 64f), outputs = floatArrayOf(0f, 1f))
    g.defineDerived(4, MotionGraphRules.OP_AFFINE, 2, 0, p0 = -1f, p1 = 1f) // 1 - pinned
    g.defineDerived(5, MotionGraphRules.OP_MUL, 3, 4) // collapse
    g.bindProp(1, targetTag = 99, propCode = MotionGraphRules.PROP_OPACITY, valueId = 5, stopCount = 2,
      extrap = MotionGraphRules.EXTRAP_CLAMP, inputs = floatArrayOf(0f, 0.28f), outputs = floatArrayOf(1f, 0f), colors = null)

    g.setValue(1, 36f) // halfway between 8 and 64 -> rawCollapse = 0.5
    g.evaluateGraph()
    checkNear(g.nodes[3].value, 0.5f, 1e-4f, "rawCollapse at scrollY=36")
    checkNear(g.nodes[5].value, 0.5f, 1e-4f, "collapse unpinned = 0.5")
    checkNear(g.evaluateBindingFloat(g.bindings[0]), 0f, 1e-4f, "search opacity clamped to 0 past 0.28")

    g.setValue(2, 1f) // pin header -> collapse drops to 0, opacity back to 1
    g.evaluateGraph()
    checkNear(g.nodes[5].value, 0f, 1e-4f, "collapse pinned = 0")
    checkNear(g.evaluateBindingFloat(g.bindings[0]), 1f, 1e-4f, "search opacity restored to 1 when pinned")

    // Cycle rejection (fail-closed)
    checkEq(g.defineDerived(3, MotionGraphRules.OP_ADD, 5, 0), false, "direct cycle rejected")
    checkEq(g.defineDerived(5, MotionGraphRules.OP_ADD, 5, 0), false, "self-cycle rejected")
  }

  // 5. Color interpolation exact ARGB midpoint
  run {
    val c = MotionGraphRules.interpolateColor(
      0.5f,
      floatArrayOf(0f, 1f),
      intArrayOf(0xFF000000.toInt(), 0xFFFFFFFF.toInt()),
      2,
    )
    checkEq((c ushr 24) and 0xFF, 0xFF, "alpha preserved")
    checkTrue(((c ushr 16) and 0xFF) in 127..128, "red midpoint")
    checkTrue(((c ushr 8) and 0xFF) in 127..128, "green midpoint")
    checkTrue((c and 0xFF) in 127..128, "blue midpoint")
  }

  // 3,000-step adversarial DST: random values, springs, timings, decays, cancellations, derived DAGs, bindings & releases.
  // Checks finite outputs, exact activeAnimCount, and deterministic digest.
  run {
    fun runSwarm(seed: Long): Long {
      val rng = MotionRng(seed)
      val st = MotionGraphRules.GraphState()
      for (i in 1..20) st.createValue(i, rng.nextFloat() * 100f)
      for (i in 21..30) {
        st.defineDerived(i, MotionGraphRules.OP_ADD, 1 + (i % 10), 11 + (i % 10))
      }
      var nextBind = 1
      var seq = 1
      var digest = 0x517cc1b727220a95L
      for (step in 0 until 3000) {
        val id = 1 + rng.nextInt(20)
        when (rng.nextInt(9)) {
          0 -> st.setValue(id, (rng.nextFloat() - 0.5f) * 500f)
          1 -> st.startTiming(id, seq++, (rng.nextFloat() - 0.5f) * 300f, 20f + rng.nextInt(300), rng.nextInt(5), 0f, 0.4f, 0f, 0.2f, 1f)
          2 -> st.startSpring(id, seq++, (rng.nextFloat() - 0.5f) * 300f, 150f + rng.nextInt(550), 15f + rng.nextInt(35), 0.7f + rng.nextFloat() * 0.6f, overshootClamping = rng.nextInt(2) == 0)
          3 -> st.startDecay(id, seq++, (rng.nextFloat() - 0.5f) * 2000f, 0.995f, -500f, 500f)
          4 -> st.cancel(id)
          5 -> st.bindProp(nextBind++, 100 + rng.nextInt(30), 1 + rng.nextInt(13), 1 + rng.nextInt(30), 2, 0, floatArrayOf(0f, 100f), floatArrayOf(0f, 1f), null)
          6 -> if (nextBind > 2) st.unbindProp(1 + rng.nextInt(nextBind - 1))
          7 -> st.unbindTag(100 + rng.nextInt(30))
          8 -> st.enqueueSequenceTiming(id, seq++, rng.nextFloat() * 100f, 60f, MotionGraphRules.EASE_CUBIC_OUT)
        }
        val dt = 0.008f + rng.nextFloat() * 0.025f
        st.step(dt)
        st.collectDirtyTags()
        st.clearFinishes()
        var actualActive = 0
        for (k in 1..30) {
          val v = st.nodes[k].value
          checkTrue(v.isFinite(), "DST step $step node $k finite")
          if (st.nodes[k].kind == MotionGraphRules.KIND_VALUE && st.nodes[k].animKind != MotionGraphRules.ANIM_NONE) actualActive++
          digest = digest * 31L + java.lang.Float.floatToIntBits(v).toLong()
        }
        checkEq(st.activeAnimCount, actualActive, "DST step $step activeAnimCount exact")
      }
      return digest
    }
    val d1 = runSwarm(0xA11A7E01L)
    val d2 = runSwarm(0xA11A7E01L)
    checkEq(d1, d2, "3,000-step MotionGraph DST bit-exact determinism")
  }

  // Source wiring pins (checked when invoked from engine.sh with source dir arg)
  if (args.isNotEmpty()) {
    val root = File(args[0])
    val mgSrc = File(root, "MotionGraph.kt").readText()
    checkTrue(mgSrc.contains("MotionGraphRules.GraphState"), "MotionGraph delegates to MotionGraphRules.GraphState")
    checkTrue(mgSrc.contains("Choreographer.getInstance()"), "MotionGraph ticks via Choreographer")
  }

  println("MotionGraphRulesCheck: $checks checks passed")
}

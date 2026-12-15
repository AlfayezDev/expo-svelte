package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs

private var checks = 0

private fun expect(what: String, got: Any?, want: Any?) {
  checks++
  if (got != want) error("FAIL [$what]: got=$got want=$want")
}

private fun near(what: String, got: Float, want: Float, eps: Float = 1e-3f) {
  checks++
  if (got.isNaN() || abs(got - want) > eps) error("FAIL [$what]: got=$got want=$want (eps=$eps)")
}

private class MockView {
  var opacity = 1f
  var tx = 0f; var ty = 0f; var sx = 1f; var sy = 1f; var rot = 0f
  var bg = 0xFF112233.toInt()
  var radius = 8f
  var borderColor = 0xFF445566.toInt()
}

private class RecordingSink : AnimTimeline.Sink {
  val views = HashMap<Int, MockView>()
  val base = HashMap<Int, MockView>()
  val finishes = ArrayList<Pair<Int, Boolean>>()
  var restores = 0

  fun view(tag: Int) = views.getOrPut(tag) { MockView() }
  fun baseOf(tag: Int) = base.getOrPut(tag) { MockView() }

  override fun applySample(tag: Int, sample: AnimSample) {
    val v = view(tag)
    val m = sample.writtenMask
    if (m and AnimRules.TRACK_OPACITY != 0) v.opacity = sample.opacity
    if (m and AnimRules.TRACK_TRANSFORM != 0) {
      v.tx = sample.txDp; v.ty = sample.tyDp; v.sx = sample.sx; v.sy = sample.sy; v.rot = sample.rotDeg
    }
    if (m and AnimRules.TRACK_BG != 0) v.bg = sample.bg
    if (m and AnimRules.TRACK_RADIUS != 0) v.radius = sample.radiusDp
    if (m and AnimRules.TRACK_BORDER_COLOR != 0) v.borderColor = sample.borderColor
  }

  override fun restoreTracks(tag: Int, restoreMask: Int) {
    restores++
    val v = view(tag)
    val b = baseOf(tag)
    if (restoreMask and AnimRules.TRACK_OPACITY != 0) v.opacity = b.opacity
    if (restoreMask and AnimRules.TRACK_TRANSFORM != 0) {
      v.tx = b.tx; v.ty = b.ty; v.sx = b.sx; v.sy = b.sy; v.rot = b.rot
    }
    if (restoreMask and AnimRules.TRACK_BG != 0) v.bg = b.bg
    if (restoreMask and AnimRules.TRACK_RADIUS != 0) v.radius = b.radius
    if (restoreMask and AnimRules.TRACK_BORDER_COLOR != 0) v.borderColor = b.borderColor
  }

  override fun finished(id: Int, completed: Boolean) {
    finishes.add(id to completed)
  }
}

private fun unitChecks() {
  val tl = AnimTimeline()
  val sink = RecordingSink()

  // 1. Delay + backwards fill + forwards fill
  val fadeIn = AnimTrackSpec(
    id = 1, tag = 10, delayMs = 50f, durationMs = 100f,
    fill = AnimRules.FILL_BOTH, easing = AnimRules.EASE_LINEAR,
    trackMask = AnimRules.TRACK_OPACITY, frames = 2,
    opacities = floatArrayOf(0f, 1f),
  )
  expect("start valid", tl.start(fadeIn, 1000L, sink), true)
  near("backwards holds 0 during delay", sink.view(10).opacity, 0f)
  tl.tick(1025L, sink)
  near("still 0 mid-delay", sink.view(10).opacity, 0f)
  tl.tick(1100L, sink)
  near("halfway 0.5", sink.view(10).opacity, 0.5f)
  tl.tick(1150L, sink)
  near("end forwards holds 1.0", sink.view(10).opacity, 1f)
  expect("finish emitted once", sink.finishes, listOf(1 to true))
  expect("forwards kept in timeline until cancel", tl.activeCount(), 1)
  expect("no running animations left", tl.hasRunning(), false)
  // Cancel releases forwards hold and restores base
  sink.baseOf(10).opacity = 0.7f
  expect("cancel succeeds", tl.cancel(1, 1160L, sink), true)
  near("restored base opacity", sink.view(10).opacity, 0.7f)
  expect("timeline empty", tl.activeCount(), 0)

  // 2. FILL_NONE restores base automatically on finish
  val flyNone = AnimTrackSpec(
    id = 2, tag = 11, delayMs = 0f, durationMs = 100f,
    fill = AnimRules.FILL_NONE, easing = AnimRules.EASE_LINEAR,
    trackMask = AnimRules.TRACK_TRANSFORM, frames = 2,
    transforms = floatArrayOf(40f, 0f, 0.5f, 0.5f, 0f, 0f, 0f, 1f, 1f, 0f),
  )
  sink.baseOf(11).tx = 5f
  tl.start(flyNone, 2000L, sink)
  near("frame 0 tx=40", sink.view(11).tx, 40f)
  tl.tick(2050L, sink)
  near("mid tx=20", sink.view(11).tx, 20f)
  near("mid sx=0.75", sink.view(11).sx, 0.75f)
  tl.tick(2100L, sink)
  near("FILL_NONE restores base tx=5", sink.view(11).tx, 5f)
  expect("FILL_NONE removed from timeline", tl.activeCount(), 0)

  // 3. Single-commit native FLIP + mid-flight interruption continuity
  tl.armFlip(20, 200f, AnimRules.EASE_LINEAR)
  // Move from y=0 to y=200 (density=2 -> 100 dp)
  expect("flip started", tl.onLayoutChanged(20, 0, 0, 100, 100, 0, 200, 100, 100, 2f, 3000L, sink), true)
  near("flip frame 0 inverse ty=-100dp", sink.view(20).ty, -100f)
  // Advance halfway: visual y is 200 + (-50*2) = 100 px
  tl.tick(3100L, sink)
  near("flip mid ty=-50dp", sink.view(20).ty, -50f)
  // Mid-flight layout jump back to y=0! Visual y was 100 px -> new inverse offset must be +50 dp (ZERO jump!)
  expect("interrupted flip started", tl.onLayoutChanged(20, 0, 200, 100, 100, 0, 0, 100, 100, 2f, 3100L, sink), true)
  near("interrupted flip starts seamlessly at +50dp", sink.view(20).ty, 50f)
  tl.tick(3300L, sink)
  near("interrupted flip settles at 0", sink.view(20).ty, 0f)

  // 4. Reject invalid specs fail-closed
  val bad = AnimTrackSpec(99, 10, -5f, 100f, 0, 0, AnimRules.TRACK_OPACITY, 2, opacities = floatArrayOf(0f, 1f))
  expect("reject negative delay", tl.start(bad, 4000L, sink), false)
  val missingArr = AnimTrackSpec(100, 10, 0f, 100f, 0, 0, AnimRules.TRACK_OPACITY, 2, opacities = null)
  expect("reject missing array", tl.start(missingArr, 4000L, sink), false)
}

/** 2,000-step adversarial multi-tag animation, cancellation, and FLIP interruption DST. */
private fun adversarialDst() {
  var seed = 0xA11A710BL
  fun nextInt(bound: Int): Int {
    seed = seed * 6364136223846793005L + 1442695040888963407L
    return (((seed ushr 33).toInt() and 0x7FFFFFFF) % bound)
  }
  val tl = AnimTimeline()
  val sink = RecordingSink()
  val tags = intArrayOf(101, 102, 103, 104, 105, 106)
  val rects = Array(tags.size) { intArrayOf(0, it * 100, 120, 80) }
  for (t in tags) tl.armFlip(t, 160f, AnimRules.EASE_CUBIC_OUT)

  var nowMs = 10_000L
  var nextId = 1
  val liveIds = ArrayList<Int>()

  for (step in 0 until 2000) {
    nowMs += nextInt(25).toLong() + 1L
    val op = nextInt(5)
    val slot = nextInt(tags.size)
    val tag = tags[slot]
    when (op) {
      0 -> {
        val id = nextId++
        val fill = nextInt(4)
        val spec = AnimTrackSpec(
          id = id, tag = tag,
          delayMs = nextInt(30).toFloat(),
          durationMs = (nextInt(200) + 16).toFloat(),
          fill = fill, easing = nextInt(4),
          trackMask = AnimRules.TRACK_OPACITY or AnimRules.TRACK_BG,
          frames = 2,
          opacities = floatArrayOf(0f, 1f),
          bgs = intArrayOf(0x00FF0000, 0xFF00FF00.toInt()),
        )
        if (tl.start(spec, nowMs, sink)) liveIds.add(id)
      }
      1 -> {
        if (liveIds.isNotEmpty()) {
          val id = liveIds.removeAt(nextInt(liveIds.size))
          tl.cancel(id, nowMs, sink)
        }
      }
      2 -> {
        val r = rects[slot]
        val newY = nextInt(6) * 100
        val newW = 80 + nextInt(80)
        tl.onLayoutChanged(tag, r[0], r[1], r[2], r[3], r[0], newY, newW, r[3], 2f, nowMs, sink)
        r[1] = newY; r[2] = newW
      }
      3 -> tl.tick(nowMs, sink)
      4 -> {
        tl.reapplyTag(tag, nowMs, sink)
        if (step % 250 == 0) {
          // Periodically delete & re-arm a tag to verify zero leaked entries
          tl.viewDeleted(tag)
          expect("deleted tag has zero active mask", tl.activeMaskFor(tag), 0)
          tl.armFlip(tag, 160f, AnimRules.EASE_CUBIC_OUT)
        }
      }
    }
    val v = sink.view(tag)
    if (!v.opacity.isFinite() || v.opacity < 0f || v.opacity > 1f) error("DST step $step: invalid opacity ${v.opacity}")
    if (!v.tx.isFinite() || !v.ty.isFinite() || !v.sx.isFinite() || !v.sy.isFinite()) error("DST step $step: NaN/Inf transform")
    checks++
  }
  // Drain all running animations far in the future and cancel remaining forwards holds
  tl.tick(nowMs + 50_000L, sink)
  expect("no running animations after drain", tl.hasRunning(), false)
  for (id in liveIds) tl.cancel(id, nowMs + 50_000L, sink)
  expect("timeline fully clean after cancels", tl.activeCount(), 0)
}

private fun wiring(dir: File) {
  val mm = File(dir, "MountingManager.kt").readText()
  expect("MountingManager triggers single-commit FLIP on layout", mm.contains("animator.onLayoutChanged(view, node, oldL, oldT, oldW, oldH)"), true)
  expect("MountingManager reapplies active animation after props", mm.contains("animator.reapply(view, node)"), true)
  expect("MountingManager deletes animator entries on OP_DELETE", mm.contains("animator.viewDeleted(tag)"), true)
  val anim = File(dir, "EngineAnimator.kt").readText()
  expect("EngineAnimator uses System.nanoTime matching Choreographer clock", anim.contains("System.nanoTime() / 1_000_000L"), true)
  val mod = File(dir, "SvelteEngineModule.kt").readText()
  expect("SvelteEngineModule exposes engineAnimate", mod.contains("Function(\"engineAnimate\")"), true)
  expect("SvelteEngineModule exposes engineCancelAnim", mod.contains("Function(\"engineCancelAnim\")"), true)
  expect("SvelteEngineModule exposes engineArmFlip", mod.contains("Function(\"engineArmFlip\")"), true)
  expect("SvelteEngineModule emits animFinish", mod.contains("sendEvent(\"animFinish\""), true)
}

fun main(args: Array<String>) {
  unitChecks()
  adversarialDst()
  wiring(File(args.getOrElse(0) { error("usage: AnimRulesCheck <svelteengine-src-dir>") }))
  println("AnimRulesCheck: $checks checks passed")
}

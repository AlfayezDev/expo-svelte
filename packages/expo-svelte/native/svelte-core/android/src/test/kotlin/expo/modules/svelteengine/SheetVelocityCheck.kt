package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs
import kotlin.math.roundToLong
import kotlin.system.exitProcess

/**
 * Plain-JVM replay check for Android sheet release velocity under batched vs unbatched MotionEvents,
 * including the 110 ms stationary-sample case and the 240 Hz dense-sampling acceptance case.
 */
private var failures = 0
private var checks = 0

private fun check(name: String, condition: Boolean) {
  checks++
  if (!condition) {
    failures++
    System.err.println("FAIL $name")
  }
}

private fun expectClose(name: String, actual: Float, expected: Float, tol: Float = 2f) {
  checks++
  if (abs(actual - expected) > tol) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected (±$tol)")
  }
}

private data class Sample(val t: Long, val y: Float)

private fun feedBatches(batches: List<List<Sample>>): Float {
  val tracker = SheetVelocity()
  for (batch in batches) {
    for (s in batch) tracker.add(s.t, s.y)
  }
  return tracker.velocityPxPerSec()
}

private fun stationarySampleCase() {
  // Deterministic replay: DOWN(0,0), claim(20,10), stationary(110,10), move(125,35), UP(130,35).
  val variantA = listOf(
    listOf(Sample(0L, 0f)),
    listOf(Sample(20L, 10f)),
    listOf(Sample(110L, 10f)),
    listOf(Sample(125L, 35f)),
    listOf(Sample(130L, 35f)),
  )
  val variantB = listOf(
    listOf(Sample(0L, 0f)),
    listOf(Sample(20L, 10f)),
    // (110, 10) carried as historical sample on the 125 ms MOVE event
    listOf(Sample(110L, 10f), Sample(125L, 35f)),
    listOf(Sample(130L, 35f)),
  )
  val vA = feedBatches(variantA)
  val vB = feedBatches(variantB)
  expectClose("variant A (separate MOVEs) velocity is 1250 px/s", vA, 1250f, 1f)
  expectClose("variant B (batched history) matches variant A at 1250 px/s", vB, 1250f, 1f)
  check("both variants cross the 1000 dp/s fling threshold at 130 ms", vA > 1000f && vB > 1000f)

  // Moving UP to 155 ms drops velocity below 1000 dp/s in both variants.
  val lateA = variantA.dropLast(1) + listOf(listOf(Sample(155L, 35f)))
  val lateB = variantB.dropLast(1) + listOf(listOf(Sample(155L, 35f)))
  val vLateA = feedBatches(lateA)
  val vLateB = feedBatches(lateB)
  expectClose("late UP variant A stays below fling threshold (555.6 px/s)", vLateA, 555.56f, 2f)
  expectClose("late UP variant B matches variant A (555.6 px/s)", vLateB, 555.56f, 2f)
  check("both late UP variants stay at starting detent", vLateA < 1000f && vLateB < 1000f)
}

private fun denseSamplingCase() {
  // Dense-sampling acceptance case:
  // Stationary at Y=0 from t=0..72 ms, then move down at 1.5 dp/ms reaching +42 dp at t=100 ms.
  fun samplesAtHz(hz: Double): List<Sample> {
    val out = ArrayList<Sample>()
    val stepMs = 1000.0 / hz
    var t = 0.0
    while (t <= 100.0 + 1e-6) {
      val ms = t.roundToLong()
      val y = if (ms <= 72L) 0f else (ms - 72L) * 1.5f
      out.add(Sample(ms, y))
      t += stepMs
    }
    if (out.last().t != 100L) out.add(Sample(100L, 42f))
    return out
  }

  val dense240 = samplesAtHz(240.0)
  val individual = dense240.map { listOf(it) }
  val batched4 = dense240.chunked(4)
  val vIndiv = feedBatches(individual)
  val vBatch4 = feedBatches(batched4)
  expectClose("240 Hz individual delivery stays at 420 dp/s (not 1448)", vIndiv, 420f, 5f)
  expectClose("240 Hz groups-of-4 delivery matches individual at 420 dp/s", vBatch4, 420f, 5f)
  check("neither 240 Hz variant falsely dismisses (< 1000 dp/s)", vIndiv < 1000f && vBatch4 < 1000f)

  // 60 Hz and 120 Hz controls also yield ~420 dp/s and stay open.
  val v60 = feedBatches(samplesAtHz(60.0).map { listOf(it) })
  val v120 = feedBatches(samplesAtHz(120.0).map { listOf(it) })
  expectClose("60 Hz control stays at ~420 dp/s", v60, 420f, 15f)
  expectClose("120 Hz control stays at ~420 dp/s", v120, 420f, 10f)
}

private fun edgeCases() {
  val tracker = SheetVelocity()
  expectClose("empty tracker has 0 velocity", tracker.velocityPxPerSec(), 0f, 0.001f)
  tracker.add(10L, 5f)
  expectClose("single sample has 0 velocity", tracker.velocityPxPerSec(), 0f, 0.001f)
  // Duplicate timestamp overwrites rather than dividing by 0.
  tracker.add(10L, 12f)
  expectClose("duplicate timestamp stays 0 velocity", tracker.velocityPxPerSec(), 0f, 0.001f)
  // Out-of-order older timestamp is ignored safely.
  tracker.add(5L, 999f)
  tracker.add(60L, 62f)
  expectClose("monotonic velocity after overwrite & rejected stale sample", tracker.velocityPxPerSec(), 1000f, 1f)
  // Multi-touch pause: after a fast downward drag, if the drag finger lifts while a second finger holds
  // stationary for >100 ms, passing the release eventTime must yield 0 instead of stale fling velocity.
  tracker.clear()
  tracker.add(0L, 0f)
  tracker.add(50L, 200f)
  expectClose("fresh velocity right after drag is 4000 px/s", tracker.velocityPxPerSec(50L), 4000f, 1f)
  expectClose("stale velocity after 500 ms pause returns 0", tracker.velocityPxPerSec(500L), 0f, 0.001f)
  tracker.clear()
  expectClose("clear resets velocity to 0", tracker.velocityPxPerSec(), 0f, 0.001f)
}

private fun wiringChecks(sheetPath: String) {
  val text = File(sheetPath).readText().replace(Regex("\\s+"), " ")
  check("EngineSheet holds a SheetVelocity tracker", text.contains("private val velocityTracker = SheetVelocity()"))
  check("EngineSheet iterates ev.historySize in addSample", text.contains("for (sample in start..ev.historySize)") && text.contains("ev.getHistoricalEventTime(sample)"))
  check("EngineSheet uses rawYAt for historical samples", text.contains("velocityTracker.add(eventTimeAt(ev, sample), rawYAt(ev, index, sample))"))
  check("EngineSheet records claim sample in startDrag", text.contains("addSample(ev, sample)"))
  check("EngineSheet clears velocity on down-pointer lift and passes eventTime on ACTION_UP", text.contains("velocityTracker.clear()") && text.contains("velocityTracker.velocityPxPerSec(event.eventTime)"))
}

fun main(args: Array<String>) {
  stationarySampleCase()
  denseSamplingCase()
  edgeCases()
  if (args.isNotEmpty()) wiringChecks(args[0])
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("sheet velocity: $checks checks passed")
}

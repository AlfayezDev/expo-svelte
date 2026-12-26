package expo.modules.svelteengine

import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.system.exitProcess

/**
 * Plain-JVM host verification & mutation checks for #176 (ENG-02):
 * - Pan fail (`PAN_FAIL`) and `onDisallowIntercept` emit `PHASE_BEGIN` + `PHASE_CANCEL` via `failCandidate`
 * - LongPress early-lift / drift & Tap drift emit `PHASE_CANCEL` (guarded by `candFinalized` to prevent duplicates)
 * - `FLAG_SIMULTANEOUS_WITH_NATIVE` skips `cancelActiveTouch()` / `requestDisallowInterceptTouchEvent(true)` and returns `false`
 * - Two-finger Pinch 2-step slop (`> 2 * touchSlop` begin, `>= touchSlop` activate) + simultaneous `TYPE_ROTATION` (`>= 5 deg`)
 *
 * Usage: GestureHostRulesCheck <engineDir>   (src/test/engine.sh)
 */
private var failures = 0
private var checks = 0

private fun expect(name: String, actual: Any?, expected: Any?) {
  checks++
  if (actual != expected) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected")
  }
}

private fun wrapAngleDeltaDeg(deltaDeg: Float): Float {
  if (!deltaDeg.isFinite()) return 0f
  var d = deltaDeg % 360f
  if (d > 180f) d -= 360f
  if (d <= -180f) d += 360f
  return if (d == 0f) 0f else d
}

private fun simulateTwoFinger(touchSlopPx: Float, useTwoStepSlop: Boolean): Triple<Float, Float, Int> {
  val density = 2.625f
  val d0 = 80f * density
  val d1 = 240f * density
  val frames = 51

  var pinchBegan = false
  var pinchBeganSpan = 0f
  var pinchActive = false
  var pinchStartSpan = d0
  var scale = 1f

  var rotHasBase = false
  var rotPrev = 0f
  var rotAccum = 0f
  var rotActive = false
  var rotOffset = 0f
  var rotDeg = 0f
  var maxActive = 0

  if (!useTwoStepSlop) {
    pinchBegan = true
    pinchActive = true
    pinchStartSpan = d0
  }

  for (step in 1..frames) {
    val f = step.toFloat() / frames.toFloat()
    val span = d0 + (d1 - d0) * f
    val ang = 40f * f

    if (!pinchBegan) {
      if (abs(span - d0) > 2f * touchSlopPx) {
        pinchBegan = true
        pinchBeganSpan = span
      }
    } else if (!pinchActive) {
      if (abs(span - pinchBeganSpan) >= touchSlopPx) {
        pinchActive = true
        pinchStartSpan = span
      }
    } else {
      scale = span / pinchStartSpan
    }

    if (!rotHasBase) {
      rotHasBase = true
      rotPrev = ang
    } else {
      rotAccum += wrapAngleDeltaDeg(ang - rotPrev)
      rotPrev = ang
      if (!rotActive) {
        if (abs(rotAccum) >= 5f) {
          rotActive = true
          rotOffset = rotAccum
        }
      } else {
        rotDeg = rotAccum - rotOffset
      }
    }

    val activeNow = (if (pinchActive) 1 else 0) + (if (rotActive) 1 else 0)
    if (activeNow > maxActive) maxActive = activeNow
  }
  return Triple(scale, rotDeg, maxActive)
}

private fun checkModels() {
  val (scale, rotDeg, maxActive) = simulateTwoFinger(touchSlopPx = 8f * 2.625f, useTwoStepSlop = true)
  expect("2-step pinch slop produces scale within 2.21 +/- 0.15", abs(scale - 2.21f) <= 0.15f, true)
  expect("simultaneous rotation produces 32..37 deg on 0->40 deg turn", rotDeg in 32f..37f, true)
  expect("both pinch and rotation active simultaneously (maxActive == 2)", maxActive, 2)

  // Mutation proof: 0-slop pinch locks at initialSpan -> scale = 3.00 (fails 2.21 +/- 0.15).
  val (badScale, _, _) = simulateTwoFinger(touchSlopPx = 8f * 2.625f, useTwoStepSlop = false)
  expect("mutation: 0-slop pinch exceeds 2.21 +/- 0.15 (gives ~3.0)", abs(badScale - 2.21f) > 0.5f, true)

  // Wrap-around across +/-180 deg
  expect("wrapAngleDeltaDeg(+175 -> -179) == +6 deg", abs(wrapAngleDeltaDeg(-179f - 175f) - 6f) < 1e-4f, true)
  expect("wrapAngleDeltaDeg(-175 -> +179) == -6 deg", abs(wrapAngleDeltaDeg(179f - (-175f)) - (-6f)) < 1e-4f, true)
  expect("wrapAngleDeltaDeg(NaN) == 0", wrapAngleDeltaDeg(Float.NaN), 0f)
  expect("PI sanity", PI > 3.14, true)
}

private fun checkSources(engineDir: File) {
  val jni = File(engineDir, "GestureArenaCoreJni.kt").readText()
  val host = File(engineDir, "EngineGestureHost.kt").readText()

  // Constants & ABI parity
  expect("GestureArenaCoreJni defines TYPE_ROTATION = 5", jni.contains("const val TYPE_ROTATION = 5"), true)
  expect("GestureArenaCoreJni defines PHASE_BEGIN = 5", jni.contains("const val PHASE_BEGIN = 5"), true)
  expect("GestureArenaCoreJni defines FLAG_SIMULTANEOUS_WITH_NATIVE = 1 shl 5", jni.contains("const val FLAG_SIMULTANEOUS_WITH_NATIVE = 1 shl 5"), true)
  expect("GestureArenaCoreJni sets META_INTS = 16", jni.contains("const val META_INTS = 16"), true)

  // #176(a) row/carousel: PAN_FAIL calls failCandidate (emits begin + cancel)
  expect("EngineGestureHost PAN_FAIL calls failCandidate", host.contains("GestureArenaCoreJni.PAN_FAIL -> failCandidate(i, invD)"), true)
  // #176(b) longpress-tap: drift & early lift finalize with cancel
  expect("EngineGestureHost cancels drifted LongPress via failCandidate", host.contains("failCandidate(lpIdx, invD)"), true)
  expect("EngineGestureHost cancels drifted Tap via failCandidate", host.contains("candTypes[i] == GestureArenaCoreJni.TYPE_TAP && driftDp > candMaxDistDp[i]"), true)
  expect("EngineGestureHost finalizes remaining began gestures on UP/CANCEL", host.contains("finalizeRemainingBegan(invD)"), true)
  // #176(c) scroll-native: simultaneousWithNative skips cancelActiveTouch & requestDisallowInterceptTouchEvent
  expect("EngineGestureHost gates cancelActiveTouch on !simulNative", host.contains("if (!simulNative) {\n                root.cancelActiveTouch()"), true)
  expect("EngineGestureHost preserves simultaneousWithNative candidates in onDisallowIntercept", host.contains("if (isSimultaneousWithNative(i))"), true)
  // #176(d) pinch-rotate: 2-step scaledTouchSlop & TYPE_ROTATION concurrent tracking
  expect("EngineGestureHost uses ViewConfiguration scaledTouchSlop for 2-step pinch", host.contains("scaledTouchSlop.toFloat()") && host.contains("2f * touchSlopPx"), true)
  expect("EngineGestureHost handles TYPE_ROTATION concurrently with TYPE_PINCH", host.contains("candTypes[i] == GestureArenaCoreJni.TYPE_ROTATION") && host.contains("rotActive"), true)
}

fun main(args: Array<String>) {
  checkModels()
  if (args.isNotEmpty()) checkSources(File(args[0]))
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("GestureHostRulesCheck: $checks checks passed")
}

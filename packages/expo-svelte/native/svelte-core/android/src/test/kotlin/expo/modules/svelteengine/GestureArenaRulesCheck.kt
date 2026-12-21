package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs

private var checks = 0

private fun checkTrue(cond: Boolean, label: String) {
  checks++
  if (!cond) error("$label: assertion failed")
}

private fun checkEq(actual: Any?, expected: Any?, label: String) {
  checks++
  if (actual != expected) error("$label: expected=$expected actual=$actual")
}

private fun checkNear(actual: Float, expected: Float, eps: Float, label: String) {
  checks++
  if (!actual.isFinite() || abs(actual - expected) > eps) {
    error("$label: expected=$expected actual=$actual (eps=$eps)")
  }
}

private class GestureRng(private var s: Long) {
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
  // 1. ConversationSliderHost pan arbitration (horizontal active >= 18dp, vertical fail >= 10dp, opposite fail <= -10dp)
  run {
    val spec = GestureArenaRules.GestureSpec().apply {
      active = true; type = GestureArenaRules.TYPE_PAN
      flags = GestureArenaRules.FLAG_ENABLED
      activeXMaxDp = 18f
      failXMinDp = -10f
      failYMinDp = -10f
      failYMaxDp = 10f
    }
    checkEq(GestureArenaRules.evaluatePanMove(spec, 8f, 2f), GestureArenaRules.PAN_WAIT, "inside slop waits")
    checkEq(GestureArenaRules.evaluatePanMove(spec, 19f, 3f), GestureArenaRules.PAN_ACTIVATE, "clear right swipe activates")
    checkEq(GestureArenaRules.evaluatePanMove(spec, 5f, 11f), GestureArenaRules.PAN_FAIL, "vertical scroll fails slider pan")
    checkEq(GestureArenaRules.evaluatePanMove(spec, -11f, 0f), GestureArenaRules.PAN_FAIL, "opposite horizontal fails slider pan")
    // Fail-before-activate tie check
    checkEq(GestureArenaRules.evaluatePanMove(spec, 20f, 12f), GestureArenaRules.PAN_FAIL, "diagonal exceeding failY fails before activate")
  }

  // 2. Pull-to-search / MorphTray scroll-at-top guard + rubber-band mapping + arm hysteresis
  run {
    val spec = GestureArenaRules.GestureSpec().apply {
      active = true; type = GestureArenaRules.TYPE_PAN
      flags = GestureArenaRules.FLAG_ENABLED or GestureArenaRules.FLAG_ONLY_WHEN_SCROLL_TOP
      activeYMaxDp = 6f; failYMinDp = -5f; failXMinDp = -10f; failXMaxDp = 10f
    }
    checkEq(GestureArenaRules.canBeginPan(spec, 1, 180f, 360f, scrollAtTop = false), false, "blocked when scrolled down")
    checkEq(GestureArenaRules.canBeginPan(spec, 1, 180f, 360f, scrollAtTop = true), true, "allowed at scroll top")
    checkEq(GestureArenaRules.canBeginPan(spec, 2, 180f, 360f, scrollAtTop = true), false, "multi-touch blocked when maxPointers=1")

    // Rubber-band monotonic & bounded
    val r1 = GestureArenaRules.mapPanDrive(0f, 30f, GestureArenaRules.DRIVE_RUBBER, 1f, 0f, 96f, 44f, 0.28f)
    val r2 = GestureArenaRules.mapPanDrive(0f, 100f, GestureArenaRules.DRIVE_RUBBER, 1f, 0f, 96f, 44f, 0.28f)
    val r3 = GestureArenaRules.mapPanDrive(0f, 600f, GestureArenaRules.DRIVE_RUBBER, 1f, 0f, 96f, 44f, 0.28f)
    checkNear(r1, 21.6f, 0.01f, "linear region 0.72x")
    checkTrue(r2 > r1 && r2 < 60f, "damped past linearEnd")
    checkNear(r3, 96f, 0.01f, "clamped at maxPull=96")

    // Arm hysteresis prevents chatter
    var armed = 0
    armed = GestureArenaRules.updateArmHysteresis(54f, armed, 56f, 46f)
    checkEq(armed, 0, "below arm threshold")
    armed = GestureArenaRules.updateArmHysteresis(57f, armed, 56f, 46f)
    checkEq(armed, 1, "arms at >= 56")
    val rubberNeg = GestureArenaRules.mapPanDrive(12f, -20f, GestureArenaRules.DRIVE_RUBBER, 1f, 0f, 100f, 44f, 0.28f)
    checkNear(rubberNeg, 12f, 1e-4f, "rubber band stays continuous at startValue when delta <= 0")
    armed = GestureArenaRules.updateArmHysteresis(50f, armed, 56f, 46f)
    checkEq(armed, 1, "stays armed inside hysteresis band [46, 56)")
    armed = GestureArenaRules.updateArmHysteresis(45f, armed, 56f, 46f)
    checkEq(armed, 0, "disarms below 46")
  }

  // 3. Edge zone & Tap / DoubleTap / Pinch checks
  run {
    val edgeSpec = GestureArenaRules.GestureSpec().apply {
      active = true; type = GestureArenaRules.TYPE_PAN
      flags = GestureArenaRules.FLAG_ENABLED or GestureArenaRules.FLAG_EDGE_LEFT
      edgeZoneDp = 32f
    }
    checkEq(GestureArenaRules.canBeginPan(edgeSpec, 1, 16f, 360f, true), true, "left edge begins")
    checkEq(GestureArenaRules.canBeginPan(edgeSpec, 1, 80f, 360f, true), false, "mid-screen rejected by left edge zone")

    checkEq(GestureArenaRules.isValidTap(3f, 4f, 120L, 12f, 260), true, "valid tap")
    checkEq(GestureArenaRules.isValidTap(20f, 0f, 120L, 12f, 260), false, "dragged tap rejected")
    checkEq(GestureArenaRules.isValidTap(0f, 0f, 320L, 12f, 260), false, "slow tap rejected")
    checkEq(GestureArenaRules.isValidDoubleTap(1000L, 1180L, 10f, 8f), true, "valid double tap")
    checkEq(GestureArenaRules.isValidDoubleTap(1000L, 1400L, 0f, 0f), false, "stale double tap rejected")
    checkNear(GestureArenaRules.clampPinchScale(1.5f, 3.0f, 1f, 4f), 4f, 1e-4f, "pinch max clamp")
    checkNear(GestureArenaRules.clampPinchScale(1.5f, Float.NaN, 1f, 4f), 1.5f, 1e-4f, "pinch NaN safe")
  }

  // 4. 3,000-step adversarial DST verifying total safety & finite outputs across random inputs
  run {
    val rng = GestureRng(0x6E5702E1L)
    val spec = GestureArenaRules.GestureSpec().apply {
      active = true; type = GestureArenaRules.TYPE_PAN; flags = GestureArenaRules.FLAG_ENABLED
      activeXMinDp = -14f; activeXMaxDp = 14f; failYMinDp = -12f; failYMaxDp = 12f
    }
    var armed = 0
    for (step in 0 until 3000) {
      val dx = (rng.nextFloat() - 0.5f) * 200f
      val dy = (rng.nextFloat() - 0.5f) * 200f
      val dec = GestureArenaRules.evaluatePanMove(spec, dx, dy)
      checkTrue(dec in 0..2, "pan decision valid")
      val v = GestureArenaRules.mapPanDrive(rng.nextFloat(), dx, rng.nextInt(3), 0.01f, 0f, 1f, 44f, 0.28f)
      checkTrue(v.isFinite() && v in 0f..1f, "mapped pan value finite and clamped")
      armed = GestureArenaRules.updateArmHysteresis(v * 100f, armed, 56f, 46f)
      checkTrue(armed == 0 || armed == 1, "arm binary")
      val sc = GestureArenaRules.clampPinchScale(1f + rng.nextFloat() * 2f, rng.nextFloat() * 4f, 1f, 4f)
      checkTrue(sc in 1f..4f, "pinch scale bounded")
    }
  }

  if (args.isNotEmpty()) {
    val root = File(args[0])
    val ghSrc = File(root, "EngineGestureHost.kt").readText()
    checkTrue(ghSrc.contains("GestureArenaRules.evaluatePanMove"), "EngineGestureHost delegates to GestureArenaRules")
    checkTrue(ghSrc.contains("scratchLoc"), "EngineGestureHost uses zero-alloc scratchLoc")
    checkTrue(ghSrc.contains("MotionEvent.ACTION_POINTER_UP"), "EngineGestureHost handles multi-pointer handoff")
    checkTrue(ghSrc.contains("cancelChildrenTouch"), "EngineGestureHost cancels child press on async LongPress")
    checkTrue(!ghSrc.contains("obtainSpec(gid) ?: break"), "EngineGestureHost never aborts batch on MAX_GESTURES")
    val erSrc = File(root, "views/EngineRoot.kt").readText()
    checkTrue(erSrc.contains("nativeGestures?.onTouchEvent") || erSrc.contains("ng.onTouchEvent"), "EngineRoot dispatches to EngineGestureHost")
    checkTrue(erSrc.contains("nativeGestures?.onDisallowIntercept()"), "EngineRoot forwards touch lock to EngineGestureHost")
    val mmSrc = File(root, "MountingManager.kt").readText()
    checkTrue(mmSrc.contains("fun submitMotionBatch"), "MountingManager exposes submitMotionBatch")
    checkTrue(mmSrc.contains("fun submitGestureBatch"), "MountingManager exposes submitGestureBatch")
    checkTrue(mmSrc.contains("motion.viewCreated(tag)"), "MountingManager wires motion.viewCreated")
    checkTrue(mmSrc.contains("motion.viewDeleted(tag)"), "MountingManager wires motion.viewDeleted")
    checkTrue(mmSrc.contains("gestureHost.viewDeleted(tag)"), "MountingManager wires gestureHost.viewDeleted")
    checkTrue(File(root, "KeyboardDrive.kt").readText().contains("onMotionFrame?.invoke"), "KeyboardDrive feeds MotionGraph")
  }

  println("GestureArenaRulesCheck: $checks checks passed")
}

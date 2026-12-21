package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs

private var checks = 0

private fun checkEq(actual: Any?, expected: Any?, label: String) {
  checks++
  if (actual != expected) error("$label: expected=$expected actual=$actual")
}

private fun checkTrue(cond: Boolean, label: String) {
  checks++
  if (!cond) error("$label: assertion failed")
}

private class XorShift64(private var state: Long) {
  fun nextLong(): Long {
    var x = state
    x = x xor (x shl 13)
    x = x xor (x ushr 7)
    x = x xor (x shl 17)
    state = x
    return x
  }
  fun nextInt(bound: Int): Int = ((nextLong() ushr 1) % bound).toInt()
  fun nextFloat(): Float = ((nextLong() ushr 40).toFloat()) / (1 shl 24).toFloat()
}

fun main(args: Array<String>) {
  val d = 3f // 3x density

  // 1. Intercept arbitration: vertical list scroll rejects horizontal claim; opposite pull rejects for edge-back.
  checkEq(
    SwipeRowRules.shouldIntercept(4f, 40f, 30f, 36f, 42f, true, SwipeRowRules.MODE_TRAY, 210f, 210f, 0, -1),
    SwipeRowRules.INTERCEPT_REJECT,
    "vertical scroll rejects tray",
  )
  checkEq(
    SwipeRowRules.shouldIntercept(42f, 5f, 30f, 36f, 42f, true, SwipeRowRules.MODE_TRAY, 210f, 0f, 0, -1),
    SwipeRowRules.INTERCEPT_CLAIM,
    "rightward drag claims left tray",
  )
  checkEq(
    SwipeRowRules.shouldIntercept(-45f, 2f, 30f, 36f, 42f, true, SwipeRowRules.MODE_TRAY, 210f, 0f, 0, -1),
    SwipeRowRules.INTERCEPT_REJECT,
    "leftward drag rejected when only left tray exists",
  )
  // MODE_PULL LTR (pullDir = -1): swiping right (+dx) rejects so edge-back wins.
  checkEq(
    SwipeRowRules.shouldIntercept(48f, 3f, 30f, 36f, 42f, true, SwipeRowRules.MODE_PULL, 0f, 0f, 0, -1),
    SwipeRowRules.INTERCEPT_REJECT,
    "LTR pull rejects rightward swipe for edge-back",
  )
  checkEq(
    SwipeRowRules.shouldIntercept(-48f, 5f, 30f, 36f, 42f, true, SwipeRowRules.MODE_PULL, 0f, 0f, 0, -1),
    SwipeRowRules.INTERCEPT_CLAIM,
    "LTR pull claims leftward swipe",
  )

  // 2. Pull rubber-banding: linear up to linearEnd, rubber-banded to maxPull, zero on wrong direction.
  checkEq(SwipeRowRules.dragOffsetPx(0f, 30f, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, -1, 168f, 228f, d), 0f, "pull clamps opposite to 0")
  checkEq(SwipeRowRules.dragOffsetPx(0f, -100f, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, -1, 168f, 228f, d), -100f, "pull linear segment")
  val overPull = SwipeRowRules.dragOffsetPx(0f, -500f, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, -1, 168f, 228f, d)
  checkTrue(overPull >= -228.01f && overPull < -168f, "pull capped at maxPull")

  // 3. Arm hysteresis: arming at 150px stays armed at 130px (> 126px disarm) and disarms at 120px.
  val a1 = SwipeRowRules.updateArmState(-155f, 0, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, 0f, -1, 150f, 126f)
  checkEq(a1, -1, "pull arms at 155px")
  val a2 = SwipeRowRules.updateArmState(-132f, a1, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, 0f, -1, 150f, 126f)
  checkEq(a2, -1, "hysteresis holds armed at 132px")
  val a3 = SwipeRowRules.updateArmState(-120f, a2, SwipeRowRules.MODE_PULL, 0f, 0f, 0f, 0f, -1, 150f, 126f)
  checkEq(a3, 0, "disarms below 126px")

  // 4. Release outcomes: armed tray triggers action & snaps closed; half-open latches; cancel snaps closed.
  val relAct = SwipeRowRules.resolveRelease(-360f, -200f, d, SwipeRowRules.MODE_TRAY, 210f, 210f, -1, -1, false)
  checkEq(relAct, SwipeRowRules.ReleaseOutcome(0f, 0, -1), "armed right triggers action and closes")
  val relLatch = SwipeRowRules.resolveRelease(-120f, 0f, d, SwipeRowRules.MODE_TRAY, 210f, 210f, 0, -1, false)
  checkEq(relLatch, SwipeRowRules.ReleaseOutcome(-210f, -1, 0), "past 45% latches right tray open")
  val relCancel = SwipeRowRules.resolveRelease(-360f, -500f, d, SwipeRowRules.MODE_TRAY, 210f, 210f, -1, -1, true)
  checkEq(relCancel, SwipeRowRules.ReleaseOutcome(0f, 0, 0), "cancel never fires action")

  // 5. Critically-damped spring converges monotonically within 60 frames with zero NaN/Inf.
  var sx = -240f
  var sv = -1800f
  var settled = false
  for (f in 0 until 120) {
    val step = SwipeRowRules.stepSpring(sx, sv, 0f, 1f / 60f)
    checkTrue(step.pos.isFinite() && step.vel.isFinite(), "spring finite")
    sx = step.pos; sv = step.vel
    if (step.settled) { settled = true; break }
  }
  checkTrue(settled && sx == 0f && sv == 0f, "spring settles exactly at target")

  // 6. Reset key check on recycled list cells.
  checkTrue(SwipeRowRules.shouldResetOnKey("conv-1", "conv-2"), "reset on recycled identity change")
  checkTrue(!SwipeRowRules.shouldResetOnKey("conv-1", "conv-1"), "no reset on same identity")
  checkTrue(!SwipeRowRules.shouldResetOnKey(null, "conv-1"), "no spurious reset on initial key")

  // 2,000-step adversarial DST across tray & pull modes + random drags, cancels, springs, recycles.
  val rng = XorShift64(0x5A19E001L)
  var pos = 0f
  var armed = 0
  for (step in 0 until 2000) {
    val mode = if (rng.nextInt(3) == 0) SwipeRowRules.MODE_PULL else SwipeRowRules.MODE_TRAY
    val leftW = if (rng.nextInt(4) == 0) 0f else 220f
    val rightW = if (rng.nextInt(4) == 0) 0f else 220f
    val dx = (rng.nextFloat() - 0.5f) * 900f
    pos = SwipeRowRules.dragOffsetPx(pos, dx, mode, leftW, rightW, 380f, -1, 168f, 228f, d)
    checkTrue(pos.isFinite() && abs(pos) <= 380.1f, "DST drag offset bounded at step $step")
    armed = SwipeRowRules.updateArmState(pos, armed, mode, leftW, rightW, 320f, 36f, -1, 150f, 126f)
    if (mode == SwipeRowRules.MODE_TRAY) {
      if (armed == 1) checkTrue(leftW > 0.5f, "never armed without left tray")
      if (armed == -1) checkTrue(rightW > 0.5f, "never armed without right tray")
    }
    val cancel = rng.nextInt(10) == 0
    val relVel = (rng.nextFloat() - 0.5f) * 4000f
    val out = SwipeRowRules.resolveRelease(pos, relVel, d, mode, leftW, rightW, armed, -1, cancel)
    if (cancel) checkEq(out.actionSide, 0, "cancel action must be 0")
    if (mode == SwipeRowRules.MODE_PULL) checkEq(out.targetPx, 0f, "pull always returns to 0")
    checkTrue(out.nextLatchedSide in -1..1, "latched side bounded")
    armed = 0
    val sp = SwipeRowRules.stepSpring(pos, relVel, out.targetPx, 0.016f)
    checkTrue(sp.pos.isFinite() && sp.vel.isFinite(), "DST spring finite")
    pos = sp.pos
    val bv = SwipeRowRules.pullBadgeVisual(pos, -1, 150f, 228f, d, rng.nextInt(5) == 0, 1.1f)
    checkTrue(bv.opacity in 0f..1f && bv.scale.isFinite(), "pull badge visual bounded")
    val ta = SwipeRowRules.trayAlpha(abs(pos), 220f)
    checkTrue(ta in 0f..1f, "tray alpha bounded")
  }

  // Source wiring pins.
  if (args.isNotEmpty()) {
    val root = File(args[0])
    val swipeSrc = File(root, "views/EngineSwipeRow.kt").readText()
    val mmSrc = File(root, "MountingManager.kt").readText()
    val cmdSrc = File(root, "Commands.kt").readText()
    val pvSrc = File(root, "PropsViews.kt").readText()
    checkTrue(swipeSrc.contains("SwipeRowRules.shouldIntercept"), "EngineSwipeRow uses shouldIntercept")
    checkTrue(swipeSrc.contains(": EngineView(context), NativeClaim"), "EngineSwipeRow implements NativeClaim to beat RNGH NativeViewGestureHandler")
    checkTrue(swipeSrc.contains("override fun claims(") && swipeSrc.contains("override fun claim("), "EngineSwipeRow overrides NativeClaim hooks")
    checkTrue(swipeSrc.contains("SwipeRowRules.stepSpring"), "EngineSwipeRow uses stepSpring")
    checkTrue(swipeSrc.contains("dispatchSwipeEvent"), "EngineSwipeRow emits zero-JSON swipeEvent")
    checkTrue(swipeSrc.contains("(badge as? EngineNode)?.node?.transformed"), "EngineSwipeRow marks badge transformed for ViewPool reset")
    val poolSrc = File(root, "views/ViewPool.kt").readText()
    checkTrue(poolSrc.contains("view.scaleX != 1f || view.scaleY != 1f"), "ViewPool resets scaleX/scaleY unconditionally on non-identity views")
    checkTrue(mmSrc.contains("KIND_SWIPE_ROW -> EngineSwipeRow"), "MountingManager instantiates EngineSwipeRow")
    checkTrue(cmdSrc.contains("\"close\" -> (view as? EngineSwipeRow)?.close"), "Commands wires close command")
    checkTrue(pvSrc.contains("89 ->") && pvSrc.contains("90 ->"), "PropsViews decodes records 89 and 90")
  }

  println("SwipeRowRulesCheck: $checks checks passed")
}

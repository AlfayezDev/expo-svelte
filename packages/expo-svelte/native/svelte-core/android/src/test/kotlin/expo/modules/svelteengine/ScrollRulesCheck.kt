package expo.modules.svelteengine

import java.io.File
import kotlin.math.abs

private var checks = 0

private fun expect(what: String, got: Any?, want: Any?) {
  checks++
  if (got != want) error("FAIL [$what]: got=$got want=$want")
}

private fun near(what: String, got: Float, want: Float, eps: Float = 1e-4f) {
  checks++
  if (got.isNaN() || abs(got - want) > eps) error("FAIL [$what]: got=$got want=$want (eps=$eps)")
}

private fun unitChecks() {
  // Piecewise linear interpolation + extrapolation modes
  val ins = floatArrayOf(0f, 100f, 300f)
  val outs = floatArrayOf(1f, 0.5f, 0f)
  near("interp clamp left", ScrollRules.interpolate(-50f, ins, outs, 3, ScrollRules.EXTRAP_CLAMP, ScrollRules.EXTRAP_CLAMP), 1f)
  near("interp mid1", ScrollRules.interpolate(50f, ins, outs, 3), 0.75f)
  near("interp stop1", ScrollRules.interpolate(100f, ins, outs, 3), 0.5f)
  near("interp mid2", ScrollRules.interpolate(200f, ins, outs, 3), 0.25f)
  near("interp clamp right", ScrollRules.interpolate(500f, ins, outs, 3), 0f)
  near("interp extend left", ScrollRules.interpolate(-100f, ins, outs, 3, ScrollRules.EXTRAP_EXTEND, ScrollRules.EXTRAP_CLAMP), 1.5f)
  near("interp extend right", ScrollRules.interpolate(500f, ins, outs, 3, ScrollRules.EXTRAP_CLAMP, ScrollRules.EXTRAP_EXTEND), -0.5f)
  near("interp identity left", ScrollRules.interpolate(-25f, ins, outs, 3, ScrollRules.EXTRAP_IDENTITY, ScrollRules.EXTRAP_CLAMP), -25f)
  near("interp identity right", ScrollRules.interpolate(420f, ins, outs, 3, ScrollRules.EXTRAP_CLAMP, ScrollRules.EXTRAP_IDENTITY), 420f)
  near("interp NaN safe", ScrollRules.interpolate(Float.NaN, ins, outs, 3), 0f)

  // Degenerate zero-width stop
  val degIn = floatArrayOf(0f, 50f, 50f, 100f)
  val degOut = floatArrayOf(0f, 10f, 90f, 100f)
  near("degenerate at jump", ScrollRules.interpolate(50f, degIn, degOut, 4), 10f)
  near("degenerate after jump", ScrollRules.interpolate(75f, degIn, degOut, 4), 95f)

  // Premultiplied-alpha ARGB blending (transparent -> opaque red at 0.5 stays pure red, alpha=128)
  val blended = ScrollRules.blendArgb(0x00000000, 0xFFFF0000.toInt(), 0.5f)
  expect("premul alpha", (blended ushr 24) and 0xFF, 128)
  expect("premul red stays 255", (blended ushr 16) and 0xFF, 255)
  expect("premul green 0", (blended ushr 8) and 0xFF, 0)
  expect("premul blue 0", blended and 0xFF, 0)

  val cIn = floatArrayOf(0f, 100f)
  val cCols = intArrayOf(0xFF000000.toInt(), 0xFFFFFFFF.toInt())
  expect("color mid", ScrollRules.interpolateColor(50f, cIn, cCols, 2), 0xFF808080.toInt())

  // Sticky offset (bounded and unbounded)
  near("sticky before start", ScrollRules.stickyOffset(40f, 100f, 300f), 0f)
  near("sticky inside", ScrollRules.stickyOffset(180f, 100f, 300f), 80f)
  near("sticky past end", ScrollRules.stickyOffset(450f, 100f, 300f), 200f)
  near("sticky unbounded", ScrollRules.stickyOffset(900f, 100f, Float.NaN), 800f)

  // Hide-on-scroll with hysteresis
  val hs = ScrollRules.HideState()
  near("hide init", ScrollRules.stepHide(0f, 56f, 12f, true, hs), 0f)
  near("hide scroll down 20", ScrollRules.stepHide(20f, 56f, 12f, true, hs), -20f)
  near("hide scroll down 80 clamped", ScrollRules.stepHide(80f, 56f, 12f, true, hs), -56f)
  near("hide reverse inside deadzone", ScrollRules.stepHide(72f, 56f, 12f, true, hs), -56f)
  near("hide reverse past deadzone", ScrollRules.stepHide(56f, 56f, 12f, true, hs), -44f)
  near("hide top always reveals", ScrollRules.stepHide(0f, 56f, 12f, true, hs), 0f)

  // Threshold with hysteresis (no chatter around boundary)
  val ts = ScrollRules.ThresholdState()
  expect("thresh init below", ScrollRules.stepThreshold(10f, 100f, 10f, ts), 0)
  expect("thresh cross up", ScrollRules.stepThreshold(100f, 100f, 10f, ts), 1)
  expect("thresh hold inside hysteresis", ScrollRules.stepThreshold(95f, 100f, 10f, ts), 0)
  expect("thresh hold at lower edge", ScrollRules.stepThreshold(90f, 100f, 10f, ts), 0)
  expect("thresh cross down", ScrollRules.stepThreshold(89.9f, 100f, 10f, ts), -1)
  expect("thresh stay below", ScrollRules.stepThreshold(99f, 100f, 10f, ts), 0)

  // Input validation fail-closed
  expect("valid monotonic", ScrollRules.validInputs(floatArrayOf(0f, 50f, 50f, 100f), 4), true)
  expect("reject decreasing", ScrollRules.validInputs(floatArrayOf(0f, 100f, 50f), 3), false)
  expect("reject NaN", ScrollRules.validInputs(floatArrayOf(0f, Float.NaN), 2), false)
  expect("reject oversize", ScrollRules.validInputs(FloatArray(40) { it.toFloat() }, 33), false)
}

/** 2,000-step deterministic adversarial scroll DST verifying bounds, monotonicity, and zero NaN/chatter. */
private fun adversarialDst() {
  var seed = 0x5C011D57L
  fun nextFloat(): Float {
    seed = seed * 6364136223846793005L + 1442695040888963407L
    return ((seed ushr 40).toInt() and 0xFFFFFF) / 16777216f
  }
  val ins = floatArrayOf(0f, 80f, 200f, 500f)
  val outs = floatArrayOf(0f, 0.4f, 0.8f, 1f)
  val cols = intArrayOf(0x00112233, 0x80445566.toInt(), 0xFF778899.toInt(), 0xFFFFFFFF.toInt())
  val hs = ScrollRules.HideState()
  val ts = ScrollRules.ThresholdState()
  var scroll = 0f
  for (step in 0 until 2000) {
    val jump = (nextFloat() - 0.48f) * 120f
    scroll = (scroll + jump).coerceIn(-20f, 800f)
    val v = ScrollRules.interpolate(scroll, ins, outs, 4)
    if (!v.isFinite() || v < -1e-5f || v > 1.00001f) error("DST step $step: interp out of [0,1]: $v at scroll=$scroll")
    val c = ScrollRules.interpolateColor(scroll, ins, cols, 4)
    val ca = (c ushr 24) and 0xFF
    if (scroll <= 0f && ca != 0) error("DST step $step: color alpha at <=0 must be 0, got $ca")
    if (scroll >= 500f && c != 0xFFFFFFFF.toInt()) error("DST step $step: color at >=500 must be white")
    val st = ScrollRules.stickyOffset(scroll, 120f, 400f)
    if (!st.isFinite() || st < 0f || st > 280f + 1e-4f) error("DST step $step: sticky out of bounds: $st")
    val hd = ScrollRules.stepHide(scroll, 64f, 10f, true, hs)
    if (!hd.isFinite() || hd > 0f || hd < -64f - 1e-4f) error("DST step $step: hide out of [-64,0]: $hd")
    if (scroll <= 0f && hd != 0f) error("DST step $step: hide at scroll<=0 must be 0, got $hd")
    val prevAbove = ts.above
    val cross = ScrollRules.stepThreshold(scroll, 200f, 16f, ts)
    if (cross == 1 && (!ts.above || scroll < 200f)) error("DST step $step: bad rising cross at $scroll")
    if (cross == -1 && (ts.above || scroll >= 184f)) error("DST step $step: bad falling cross at $scroll")
    if (step > 0 && cross == 0 && ts.above != prevAbove) error("DST step $step: silent state flip")
    checks += 6
  }
}

private fun wiring(dir: File) {
  val scroll = File(dir, "views/EngineScroll.kt").readText()
  expect("ScrollBridge fires driveListener on scroll and layout", scroll.split("driveListener?.invoke(").size - 1, 2)
  val props = File(dir, "Props.kt").readText()
  expect("Props reapplies scroll overlay transform", props.contains("ScrollDrive.reapplyTransform(view, st)"), true)
  expect("Props reapplies scroll overlay opacity", props.contains("ScrollDrive.reapplyOpacity(view, st)"), true)
  val mm = File(dir, "MountingManager.kt").readText()
  expect("MountingManager replays early ScrollDrive on create", mm.contains("scrollDrive.viewCreated(tag)"), true)
  expect("MountingManager cleans up ScrollDrive on delete", mm.contains("scrollDrive.viewDeleted(tag)"), true)
  val mod = File(dir, "SvelteEngineModule.kt").readText()
  expect("SvelteEngineModule exposes scrollDrive", mod.contains("Function(\"scrollDrive\")"), true)
  expect("SvelteEngineModule emits scrollThreshold", mod.contains("sendEvent(\"scrollThreshold\""), true)
}

fun main(args: Array<String>) {
  unitChecks()
  adversarialDst()
  wiring(File(args.getOrElse(0) { error("usage: ScrollRulesCheck <svelteengine-src-dir>") }))
  println("ScrollRulesCheck: $checks checks passed")
}

package expo.modules.svelteengine

import java.io.File
import java.util.Random
import kotlin.system.exitProcess

/**
 * Plain-JVM verification + 1,000-step adversarial simulation + source wiring pins for
 * `<List>` native ScrollView viewport-hold (`ViewportHoldRules`).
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

private fun equal(name: String, actual: Any?, expected: Any?) {
  checks++
  if (actual != expected) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected")
  }
}

private fun unitChecks() {
  val st = ViewportHoldState()

  // Unbounded on both ends keeps hold inactive (zero latency on small lists).
  check("both-unbounded disarms hold", ViewportHoldRules.updateRange(st, ViewportHoldState.UNBOUNDED_MIN, ViewportHoldState.UNBOUNDED_MAX, 1))
  check("inactive when both ends unbounded", !st.active)
  equal("pass-through when inactive", ViewportHoldRules.evaluateStep(st, 5000, 100L).offsetPx, 5000)

  // Normal scroll within [200, 1200] passes through with zero clamp.
  check("arm bounded range gen=2", ViewportHoldRules.updateRange(st, 200, 1200, 2, 48L))
  val mid = ViewportHoldRules.evaluateStep(st, 700, 100L)
  equal("in-range offset unchanged", mid.offsetPx, 700)
  check("in-range not clamped", !mid.clamped && !mid.timedOut)

  // Fast fling past upper edge clamps at 1200 and wakes JS immediately.
  val hit1 = ViewportHoldRules.evaluateStep(st, 1600, 110L)
  equal("upper boundary clamped to 1200", hit1.offsetPx, 1200)
  check("upper hit sets clamped and wakes JS", hit1.clamped && hit1.shouldWakeJs && !hit1.timedOut)

  // Within timeout (110 + 16 = 126 < 158): still clamped.
  val hit2 = ViewportHoldRules.evaluateStep(st, 1800, 126L)
  equal("still clamped at +16 ms", hit2.offsetPx, 1200)
  check("second clamped step within timeout", hit2.clamped && !hit2.timedOut)

  // New commit bumps generation=3 -> opens to 2400 -> immediately releases.
  check("stale generation=1 rejected", !ViewportHoldRules.updateRange(st, 0, 500, 1, 48L))
  equal("stale gen did not alter maxOffsetPx", st.maxOffsetPx, 1200)
  check("fresh generation=3 updates max to 2400", ViewportHoldRules.updateRange(st, 400, 2400, 3, 48L))
  val afterCommit = ViewportHoldRules.evaluateStep(st, 1800, 130L)
  equal("after commit 1800 advances freely", afterCommit.offsetPx, 1800)
  check("after commit not clamped", !afterCommit.clamped && !afterCommit.timedOut)

  // Stall with non-widening commits must NOT reset the 48 ms fail-safe timer (catches chatty-JS starvation).
  val stall0 = ViewportHoldRules.evaluateStep(st, 2900, 200L)
  check("stall starts clamp", stall0.clamped && stall0.offsetPx == 2400)
  ViewportHoldRules.updateRange(st, 400, 2400, 4, 48L) // same max=2400 -> timer must keep ticking
  val stallRelease = ViewportHoldRules.evaluateStep(st, 3100, 248L)
  check("stall releases after timeoutMs even after non-widening commit", !stallRelease.clamped && stallRelease.timedOut && stallRelease.offsetPx == 3100)
  check("fail-safe disarms hold until next commit", !st.active)

  // Clear disarms immediately (programmatic scrollTo / ViewPool recycle).
  ViewportHoldRules.updateRange(st, 100, 500, 5, 48L)
  ViewportHoldRules.clear(st)
  check("clear disarms hold", !st.active)
  equal("after clear offset passes freely", ViewportHoldRules.evaluateStep(st, 9999, 300L).offsetPx, 9999)

  // Inverted range fails closed without trapping scroll.
  check("inverted range rejected fail-closed", !ViewportHoldRules.updateRange(st, 900, 300, 6, 48L))
  check("inverted range disarms hold", !st.active)

  // dp -> px conversion handles sentinel -1 and NaN/Infinity safely.
  equal("negative minDp -> UNBOUNDED_MIN", ViewportHoldRules.minDpToPx(-1f, 3f), ViewportHoldState.UNBOUNDED_MIN)
  equal("infinite maxDp -> UNBOUNDED_MAX", ViewportHoldRules.maxDpToPx(Float.POSITIVE_INFINITY, 3f), ViewportHoldState.UNBOUNDED_MAX)
  equal("positive dp scales by density", ViewportHoldRules.maxDpToPx(100f, 2.5f), 250)

  // Scroll throttle gate: 0/negative/NaN never throttle; 16 ms throttles 90/120 Hz without dropping 60 Hz;
  // first event (lastDispatchMs == 0) always emits immediately.
  check("throttle=0 never throttles", !ViewportHoldRules.shouldThrottleScroll(0f, 1005L, 1000L))
  check("throttle=NaN fails open", !ViewportHoldRules.shouldThrottleScroll(Float.NaN, 1005L, 1000L))
  check("first scroll event (last=0) never throttles", !ViewportHoldRules.shouldThrottleScroll(16f, 10L, 0L))
  check("throttle=16 throttles 90 Hz frame (11 ms)", ViewportHoldRules.shouldThrottleScroll(16f, 1011L, 1000L))
  check("throttle=16 throttles 120 Hz frame (8 ms)", ViewportHoldRules.shouldThrottleScroll(16f, 1008L, 1000L))
  check("throttle=16 allows 60 Hz frame with 1 ms jitter (15 ms)", !ViewportHoldRules.shouldThrottleScroll(16f, 1015L, 1000L))
  check("throttle=16 allows 60 Hz frame (16 ms)", !ViewportHoldRules.shouldThrottleScroll(16f, 1016L, 1000L))
  check("throttle=50 throttles at 49 ms", ViewportHoldRules.shouldThrottleScroll(50f, 1049L, 1000L))
  check("throttle=50 emits at 50 ms", !ViewportHoldRules.shouldThrottleScroll(50f, 1050L, 1000L))

  // Post-hold OverScroller drift cap: prevents single-frame 65%+ teleport when ViewportHold releases/times out.
  equal("capPostHoldStep passes small forward step untouched", ViewportHoldRules.capPostHoldStep(120, 2100), 120)
  equal("capPostHoldStep passes small backward step untouched", ViewportHoldRules.capPostHoldStep(-120, 2100), -120)
  equal("capPostHoldStep bounds 1500 px forward drift to viewport/4", ViewportHoldRules.capPostHoldStep(1500, 2100), 525)
  equal("capPostHoldStep bounds -1500 px backward drift to -viewport/4", ViewportHoldRules.capPostHoldStep(-1500, 2100), -525)
  equal("capPostHoldStep passes through when viewport <= 0", ViewportHoldRules.capPostHoldStep(1500, 0), 1500)

  // Signed OverScroller velocity recovery from unsigned currVelocity + [start -> final] vector.
  equal("signedScrollerVelocity forward", ViewportHoldRules.signedScrollerVelocity(4200.4f, 100, 9000), 4200)
  equal("signedScrollerVelocity backward", ViewportHoldRules.signedScrollerVelocity(4200.6f, 9000, 100), -4201)
  equal("signedScrollerVelocity stationary returns 0", ViewportHoldRules.signedScrollerVelocity(4200f, 500, 500), 0)
  equal("signedScrollerVelocity NaN returns 0", ViewportHoldRules.signedScrollerVelocity(Float.NaN, 0, 1000), 0)

  // Atomic prepend shiftBounds preserves UNBOUNDED sentinels and shifts finite bounds.
  val shifted = ViewportHoldState()
  ViewportHoldRules.updateRange(shifted, ViewportHoldState.UNBOUNDED_MIN, 2400, 1, 48L)
  ViewportHoldRules.evaluateStep(shifted, 2900, 500L) // arm hold timer
  ViewportHoldRules.shiftBounds(shifted, 12000)
  equal("shiftBounds keeps UNBOUNDED_MIN sentinel", shifted.minOffsetPx, ViewportHoldState.UNBOUNDED_MIN)
  equal("shiftBounds shifts finite maxOffsetPx by +12000", shifted.maxOffsetPx, 14400)
  equal("shiftBounds clears in-progress hold timer", shifted.holdStartedAtMs, ViewportHoldState.UNSET_MS)
  ViewportHoldRules.updateRange(shifted, 400, ViewportHoldState.UNBOUNDED_MAX, 2, 48L)
  ViewportHoldRules.shiftBounds(shifted, 3000)
  equal("shiftBounds shifts finite minOffsetPx by +3000", shifted.minOffsetPx, 3400)
  equal("shiftBounds keeps UNBOUNDED_MAX sentinel", shifted.maxOffsetPx, ViewportHoldState.UNBOUNDED_MAX)
}

private fun dstNeverDeadlocks() {
  // 1,000-step adversarial simulation: random flings, intermittent JS stalls, out-of-order commits.
  val rng = Random(0x169_5EEDL)
  val st = ViewportHoldState()
  var nowMs = 1000L
  var gen = 0
  var stalledSince = 0L
  var lastClampedOffset = Int.MIN_VALUE
  var maxStalledMs = 0L

  for (step in 0 until 1000) {
    nowMs += 8L + rng.nextInt(12)
    if (rng.nextInt(5) == 0) {
      gen++
      val lo = if (rng.nextBoolean()) ViewportHoldState.UNBOUNDED_MIN else rng.nextInt(4000)
      val hi = if (rng.nextBoolean()) ViewportHoldState.UNBOUNDED_MAX else (if (lo == ViewportHoldState.UNBOUNDED_MIN) 0 else lo) + 500 + rng.nextInt(3000)
      ViewportHoldRules.updateRange(st, lo, hi, gen, 48L)
    }
    val desired = rng.nextInt(10000)
    val res = ViewportHoldRules.evaluateStep(st, desired, nowMs)
    if (res.clamped) {
      if (stalledSince == 0L || res.offsetPx != lastClampedOffset) {
        stalledSince = nowMs
        lastClampedOffset = res.offsetPx
      } else {
        val dur = nowMs - stalledSince
        if (dur > maxStalledMs) maxStalledMs = dur
      }
      check("clamped result stays within [min, max] at step $step", res.offsetPx >= st.minOffsetPx && res.offsetPx <= st.maxOffsetPx)
    } else {
      stalledSince = 0L
      lastClampedOffset = Int.MIN_VALUE
    }
  }
  // Never stays frozen at the same boundary for >= timeoutMs (48 ms).
  check("DST: max stalled-at-boundary duration ($maxStalledMs ms) < 48 ms (zero deadlock)", maxStalledMs < 48L)

  // Post-timeout monotonicity: when currentPx is already past a stale boundary (e.g. after fail-safe release
  // or shrunk row heights), clamping must NEVER yank scroll backwards opposite the travel direction.
  val mono = ViewportHoldState()
  ViewportHoldRules.updateRange(mono, 200, 1400, generation = 5, timeoutMs = 48L)
  val forwardPast = ViewportHoldRules.evaluateStep(mono, desiredPx = 1860, nowMs = 100L, currentPx = 1800)
  check("forward past stale max never yanks backwards", forwardPast.offsetPx == 1860 && !forwardPast.clamped && forwardPast.shouldWakeJs)
  val backPast = ViewportHoldRules.evaluateStep(mono, desiredPx = 50, nowMs = 130L, currentPx = 100)
  check("backward past stale min never yanks forwards", backPast.offsetPx == 50 && !backPast.clamped && backPast.shouldWakeJs)
  // ViewPool reuse: reset() zeroes generation so a new <List> starting at generation=1 is accepted.
  mono.reset()
  check("reset() zeroes generation for ViewPool reuse", ViewportHoldRules.updateRange(mono, 0, 800, generation = 1, timeoutMs = 48L) && mono.active)

  // Adversarial post-hold OverScroller drift invariant: across 1,000 random viewport sizes & drift spikes,
  // post-hold release NEVER teleports > viewport / 4 in one frame and always preserves travel sign.
  val driftRng = Random(0xA16_D21F7L)
  for (i in 0 until 1000) {
    val vp = 600 + driftRng.nextInt(2400)
    val raw = (driftRng.nextInt(8000) + 1) * (if (driftRng.nextBoolean()) 1 else -1)
    val capped = ViewportHoldRules.capPostHoldStep(raw, vp)
    check("DST post-hold step $i bounded <= vp/4", kotlin.math.abs(capped) <= kotlin.math.max(1, vp / 4))
    check("DST post-hold step $i preserves sign", (raw > 0 && capped > 0) || (raw < 0 && capped < 0))
  }
}

private fun wiringChecks(dir: String) {
  val scroll = File("$dir/views/EngineScroll.kt").readText().replace(Regex("\\s+"), " ")
  val mm = File("$dir/MountingManager.kt").readText().replace(Regex("\\s+"), " ")
  val mod = File("$dir/SvelteEngineModule.kt").readText().replace(Regex("\\s+"), " ")
  val cmd = File("$dir/Commands.kt").readText().replace(Regex("\\s+"), " ")
  check("EngineScroll intercepts vertical overScrollBy with filterAxisDelta", scroll.contains("bridge.filterAxisDelta(dy, scrollY, isTouchEvent)"))
  check("EngineHScroll intercepts horizontal overScrollBy with filterAxisDelta", scroll.contains("bridge.filterAxisDelta(dx, scrollX, isTouchEvent)"))
  check("EngineScroll finishes overscroll step after super.overScrollBy", scroll.contains("bridge.finishOverScrollStep()"))
  check("ScrollBridge caps post-hold OverScroller drift and re-seeds scroller", scroll.contains("ViewportHoldRules.capPostHoldStep(deltaPx, viewport())") && scroll.contains("pendingReseedScroller"))
  check("ScrollBridge uses ViewportHoldRules.shouldThrottleScroll", scroll.contains("ViewportHoldRules.shouldThrottleScroll(throttleMs, now, lastScrollDispatch)"))
  check("ScrollBridge flushes throttled final offset before end events", scroll.contains("flushThrottledScroll()"))
  check("EngineScroll/HScroll implement full RNGH ScrollViewHook parity", scroll.split("override fun shouldClearChildTouchTargets() = true").size - 1 == 2 && scroll.split("override fun shouldStopNestedScroll() = true").size - 1 == 2)
  check("EngineScroll/HScroll sync Frames.layoutContent before clamping scrollTo/adjustScrollOffset/scrollToEnd", scroll.split("Frames.layoutContent(this)").size - 1 >= 8)
  check("EngineScroll/HScroll implement momentum-preserving adjustScrollOffsetPx with forced coalescer sync", scroll.split("override fun adjustScrollOffsetPx(dx: Int, dy: Int)").size - 1 == 2 && scroll.contains("bridge.beginAtomicOffsetShift(dx, dy)") && scroll.split("bridge.emit(0, forceScroll = true)").size - 1 >= 2)
  check("Commands dispatches adjustScrollOffset", cmd.contains("\"adjustScrollOffset\" -> (view as? EngineScrollable)?.adjustScrollOffsetPx("))
  check("EngineScroll clears hold on programmatic scrollToPx", scroll.contains("bridge.clearViewportHold()"))
  check("ScrollBridge resets viewportHold generation on resetForReuse", scroll.substringAfter("fun resetForReuse()").substringBefore("fun beginProgrammatic").contains("viewportHold.reset()"))
  check("MountingManager queues ViewportHold and Command in TransactionOrder", mm.contains("Transaction.ViewportHold") && mm.contains("fun submitViewportHold(") && mm.contains("Transaction.Command") && mm.contains("fun submitCommand("))
  check("SvelteEngineModule routes dispatchCommand through TransactionOrder", mod.contains("manager.submitCommand(tag, name, args)"))
  check("SvelteEngineModule exposes setViewportHold and clearViewportHold", mod.contains("Function(\"setViewportHold\")") && mod.contains("Function(\"clearViewportHold\")"))
  // Zero-JSON Direct Engine event pipeline pins: no folly/json or toJson in DirectEngineJsi, and surfaceConfig routes via JNI.
  val jsiCpp = File("$dir/../../../../cpp/DirectEngineJsi.cpp").readText()
  val jsiHostH = File("$dir/../../../../../../../core/DirectEngineJsiHost.h").readText()
  check("DirectEngineJsi has zero folly/json.h or folly::toJson on Direct event path", !jsiCpp.contains("folly/json.h") && !jsiCpp.contains("folly::toJson") && !jsiHostH.contains("folly/json.h") && !jsiHostH.contains("folly::toJson") && jsiHostH.contains("drainEvents"))
  check("MountingManager routes surfaceConfig via dispatchSurfaceConfig with zero JSON formatting", !mm.contains("\\\"widthDp\\\"") && mm.contains("dispatchSurfaceConfig(") && mm.contains("fun onDirectWake()"))
  check("SvelteEngineModule wires single coalesced directWake event", mod.contains("\"directWake\"") && mod.contains("manager.onDirectWake"))
}

fun main(args: Array<String>) {
  unitChecks()
  dstNeverDeadlocks()
  if (args.isNotEmpty()) wiringChecks(args[0])
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("ViewportHoldRulesCheck: $checks checks passed")
}

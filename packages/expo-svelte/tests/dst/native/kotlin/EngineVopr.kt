package expo.modules.svelteengine

import expo.modules.sveltedst.Digest
import expo.modules.sveltedst.NativeSuiteReport
import expo.modules.sveltedst.SimRng
import expo.modules.sveltedst.checkInv
import expo.modules.sveltedst.wantProbe

object EngineVopr {
  fun runTransactionOrder(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    val looper = ArrayDeque<Runnable>()
    var isMain = false
    var nowNs = 1_000_000L
    var inApply = false
    val applied = ArrayList<Int>()
    var nextId = 1
    var throwOnId = -1

    lateinit var order: TransactionOrder<Int>
    order = TransactionOrder(
      onMain = { isMain },
      post = { r -> looper.addLast(r) },
      apply = { tx ->
        checkInv(!inApply, "TransactionOrder re-entered apply() recursively on tx=$tx")
        inApply = true
        try {
          if (tx == throwOnId) {
            throwOnId = -1
            throw RuntimeException("Simulated mount exception on tx=$tx")
          }
          applied.add(tx)
          nowNs += 5_000_000L
          // Occasional re-entrant submit from inside apply() (e.g., layout observer committing).
          if (rng.bool(15) && nextId < steps * 2) {
            order.submit(nextId++)
          }
        } finally {
          inApply = false
        }
      },
      budgetNanos = 20_000_000L,
      now = { nowNs },
    )

    val expectedApplied = ArrayList<Int>()
    var isHeld = false

    for (step in 1..steps) {
      when (rng.int(0, 5)) {
        0, 1 -> {
          isMain = false
          val id = nextId++
          expectedApplied.add(id)
          order.submit(id)
        }
        2 -> {
          isMain = true
          val id = nextId++
          expectedApplied.add(id)
          order.submit(id)
          isMain = false
        }
        3 -> {
          if (!isHeld) {
            order.hold()
            isHeld = true
          } else {
            order.release()
            isHeld = false
          }
        }
        4 -> {
          if (looper.isNotEmpty()) {
            isMain = true
            looper.removeFirst().run()
            isMain = false
          }
        }
        5 -> {}
      }
    }

    if (isHeld) order.release()
    var drainGuard = 0
    while (looper.isNotEmpty() && drainGuard++ < 10_000) {
      isMain = true
      looper.removeFirst().run()
      isMain = false
    }
    checkInv(looper.isEmpty(), "Looper did not drain within bound")
    for (k in 1 until applied.size) {
      checkInv(applied[k] > applied[k - 1], "TransactionOrder violated FIFO: ${applied[k - 1]} before ${applied[k]}")
    }

    if (wantProbe(hunt, probe, "BUG-KT-01")) {
      order.hold()
      val bad = nextId++
      val after1 = nextId++
      val after2 = nextId++
      order.submit(bad)
      order.submit(after1)
      order.submit(after2)
      throwOnId = bad
      order.release()
      isMain = true
      var drainedThrows = 0
      var guardLoops = 0
      while (looper.isNotEmpty() && guardLoops++ < 64) {
        try {
          looper.removeFirst().run()
        } catch (_: RuntimeException) {
          drainedThrows++
        }
      }
      isMain = false
      checkInv(drainedThrows == 1, "Expected exactly 1 simulated throw")
      checkInv(
        applied.contains(after1) && applied.contains(after2),
        "[BUG-KT-01] TransactionOrder stranded queued transactions ($after1, $after2) after apply() threw on $bad with looper empty",
      )
    }

    val digest = Digest().mix(applied.size).mix(applied.lastOrNull() ?: 0).hex()
    return NativeSuiteReport("tx", true, steps, digest)
  }

  fun runViewportHold(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    val state = ViewportHoldState()
    var nowMs = 100L
    var gen = 0
    var pos = 0
    var clampCount = 0

    for (step in 1..steps) {
      when (rng.int(0, 4)) {
        0 -> {
          gen++
          val minPx = if (rng.bool(25)) ViewportHoldState.UNBOUNDED_MIN else rng.int(0, 500)
          val maxPx = if (rng.bool(25)) ViewportHoldState.UNBOUNDED_MAX else rng.int(500, 1500)
          ViewportHoldRules.updateRange(state, minPx, maxPx, gen)
        }
        1 -> {
          // Stale generation MUST be rejected and never alter bounds.
          if (gen > 1) {
            val prevMin = state.minOffsetPx
            val prevMax = state.maxOffsetPx
            val accepted = ViewportHoldRules.updateRange(state, 0, 10, gen - 1)
            checkInv(!accepted, "Stale generation accepted by ViewportHoldRules")
            checkInv(state.minOffsetPx == prevMin && state.maxOffsetPx == prevMax, "Stale generation mutated bounds")
          }
        }
        2, 3 -> {
          nowMs += 16L
          val delta = rng.int(-400, 400)
          val desired = maxOf(0, pos + delta)
          val res = ViewportHoldRules.evaluateStep(state, desired, nowMs, pos)
          // Invariant: NEVER yank scroll opposite to fling direction!
          if (desired > pos) checkInv(res.offsetPx >= pos, "ViewportHoldRules yanked backwards on downward fling")
          if (desired < pos) checkInv(res.offsetPx <= pos, "ViewportHoldRules yanked backwards on upward fling")
          if (res.clamped) clampCount++
          pos = res.offsetPx
        }
        4 -> ViewportHoldRules.clear(state)
      }
    }

    if (wantProbe(hunt, probe, "BUG-KT-04")) {
      val s0 = ViewportHoldState()
      ViewportHoldRules.updateRange(s0, ViewportHoldState.UNBOUNDED_MIN, 500, 1, 48L)
      val r0 = ViewportHoldRules.evaluateStep(s0, 700, 0L, 450)
      checkInv(r0.clamped, "Expected clamp at t=0L")
      val r48 = ViewportHoldRules.evaluateStep(s0, 700, 48L, r0.offsetPx)
      checkInv(
        r48.timedOut,
        "[BUG-KT-04] ViewportHoldRules failed to time out at t=48ms after initial clamp at nowMs=0L (holdStartedAtMs==0L sentinel collision)",
      )
    }

    val digest = Digest().mix(pos).mix(clampCount).mix(state.generation).hex()
    return NativeSuiteReport("viewport", true, steps, digest)
  }

  fun runWireDecoders(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    var decodedOk = 0

    for (step in 1..steps) {
      // 1. StartupChromeRules.format -> parse roundtrip.
      val spec = StartupChromeRules.Spec(
        bgColor = 0xFFFFFFFF.toInt(),
        headerBg = 0xFF111827.toInt(),
        headerTextColor = 0xFFFFFFFF.toInt(),
        headerHeightDp = 56,
        headerTitle = "Inbox-$step",
      )
      val encoded = StartupChromeRules.format(spec)
      val parsed = StartupChromeRules.parse(encoded)
      checkInv(parsed != null && parsed.headerTitle == "Inbox-$step", "StartupChromeRules roundtrip failed")
      if (parsed != null) decodedOk++

      // 2. Fuzz A11yRecords & StyleRecords fail-closed decode on arbitrary payloads.
      val len = rng.int(0, 8)
      val arr = IntArray(len) { rng.int(-3, 20) }
      A11yRecords().decode(A11yRecords.ACTIONS, arr, 0, emptyArray())
      StyleRecords().decode(StyleRecords.BOX_SHADOW, arr, 0)
    }

    if (wantProbe(hunt, probe, "BUG-KT-14")) {
      try {
        A11yRecords().decode(A11yRecords.ACTIONS, intArrayOf(5), 0, emptyArray())
      } catch (t: ArrayIndexOutOfBoundsException) {
        throw AssertionError("[BUG-KT-14] A11yRecords.decode crashed with ArrayIndexOutOfBoundsException on truncated ACTIONS payload: ${t.message}")
      }
      try {
        StyleRecords().decode(StyleRecords.BOX_SHADOW, intArrayOf(-1), 0)
      } catch (t: IllegalArgumentException) {
        throw AssertionError("[BUG-KT-14] StyleRecords.decode crashed on negative shadow count: ${t.message}")
      }
    }

    val digest = Digest().mix(decodedOk).mix(steps).hex()
    return NativeSuiteReport("wire", true, steps, digest)
  }
}

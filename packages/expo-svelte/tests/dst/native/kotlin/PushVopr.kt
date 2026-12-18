package expo.modules.sveltepush

import expo.modules.sveltedst.Digest
import expo.modules.sveltedst.NativeSuiteReport
import expo.modules.sveltedst.SimRng
import expo.modules.sveltedst.checkInv
import expo.modules.sveltedst.wantProbe

object PushVopr {
  fun runPush(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    val gate = ShowGate()
    val waits = BackgroundWaits()
    val persistedIds = ArrayList<String>()
    var failNextSave = false
    val tapStore = object : TapStore {
      override fun load(): List<String> = ArrayList(persistedIds)
      override fun save(ids: List<String>) {
        if (failNextSave) {
          failNextSave = false
          throw RuntimeException("Simulated SharedPreferences disk write error")
        }
        persistedIds.clear()
        persistedIds.addAll(ids)
      }
    }
    val ledger = TapLedger(tapStore, capacity = 16)
    val events = PushEvents()
    val taps = PushTaps(events, ledger)

    var answeredCount = 0
    var bgDoneCount = 0
    var tapsAccepted = 0

    for (step in 1..steps) {
      when (rng.int(0, 4)) {
        0 -> {
          val id = "fg-$step"
          val h = gate.hold(id)
          val won = gate.answer(id, Presentation(banner = true, sound = true, badge = false))
          checkInv(won, "First ShowGate.answer must win")
          checkInv(!gate.answer(id, Presentation(banner = false, sound = false, badge = false)), "Duplicate ShowGate.answer must return false")
          val got = gate.await(h, 5)
          checkInv(got != null && got.banner && !got.badge, "ShowGate.await returned wrong presentation")
          answeredCount++
        }
        1 -> {
          val id = waits.open()
          checkInv(waits.done(id), "First BackgroundWaits.done must return true")
          checkInv(waits.await(id, 5), "BackgroundWaits.await should succeed after done()")
          bgDoneCount++
        }
        2 -> {
          val msg = PushMessage(id = "tap-$step", title = "T", body = "B", url = "/o/$step", data = emptyMap())
          checkInv(taps.tapped(msg), "First tap must be accepted")
          checkInv(!taps.tapped(msg), "Duplicate tap must be ignored")
          tapsAccepted++
        }
        else -> {}
      }
    }

    if (wantProbe(hunt, probe, "BUG-KT-10")) {
      val h1 = gate.hold("dup-msg")
      val h2 = gate.hold("dup-msg")
      checkInv(gate.answer("dup-msg", Presentation(true, true, true)), "Answer should resolve")
      val r2 = gate.await(h2, 1)
      val r1 = gate.await(h1, 1)
      checkInv(
        !(r2 != null && r1 == null),
        "[BUG-KT-10] ShowGate duplicate hold('dup-msg') let hold #2 resolve as JS-shown while hold #1 timed out to native default -> double notification!",
      )
    }

    if (wantProbe(hunt, probe, "BUG-KT-11")) {
      failNextSave = true
      var threw = false
      try {
        ledger.firstTime("transient-err-tap")
      } catch (_: RuntimeException) {
        threw = true
      }
      checkInv(threw, "Expected simulated save() error")
      val retryAccepted = ledger.firstTime("transient-err-tap")
      checkInv(
        retryAccepted,
        "[BUG-KT-11] TapLedger poisoned in-memory ids before store.save() threw, permanently dropping retry of 'transient-err-tap'",
      )
    }

    if (wantProbe(hunt, probe, "BUG-KT-12")) {
      val id = waits.open()
      checkInv(waits.done(id), "First done() should return true")
      val secondDone = waits.done(id)
      checkInv(
        !secondDone,
        "[BUG-KT-12] BackgroundWaits.done($id) returned true twice before await() (not idempotent)",
      )
      waits.await(id, 5)
    }

    val digest = Digest().mix(answeredCount).mix(bgDoneCount).mix(tapsAccepted).hex()
    return NativeSuiteReport("push", true, steps, digest)
  }
}

package expo.modules.sveltedst

import expo.modules.sveltecore.CoreNetVopr
import expo.modules.svelteengine.EngineVopr
import expo.modules.sveltepush.PushVopr
import expo.modules.svelteupdates.UpdatesVopr

/** Deterministic 64-bit SplitMix64 -> xoshiro256** PRNG matching tests/dst/kernel/rng.ts. */
class SimRng(seed: Long) {
  private val s = LongArray(4)

  init {
    var z = seed
    for (i in 0..3) {
      z += -7046029254386353131L // 0x9e3779b97f4a7c15
      var x = z
      x = (x xor (x ushr 30)) * -4658895280553007687L
      x = (x xor (x ushr 27)) * -7723592293110705685L
      s[i] = x xor (x ushr 31)
    }
  }

  private fun rotl(x: Long, k: Int): Long = (x shl k) or (x ushr (64 - k))

  fun nextLong(): Long {
    val result = rotl(s[1] * 5L, 7) * 9L
    val t = s[1] shl 17
    s[2] = s[2] xor s[0]
    s[3] = s[3] xor s[1]
    s[1] = s[1] xor s[2]
    s[0] = s[0] xor s[3]
    s[2] = s[2] xor t
    s[3] = rotl(s[3], 45)
    return result
  }

  fun int(min: Int, max: Int): Int {
    val span = (max.toLong() - min.toLong() + 1L)
    val u = java.lang.Long.remainderUnsigned(nextLong(), span)
    return (min.toLong() + u).toInt()
  }

  fun bool(probPct: Int = 50): Boolean = int(0, 99) < probPct

  fun fork(label: String): SimRng {
    var h = -3750763034362895579L // FNV-1a 64 offset
    for (ch in label) {
      h = (h xor ch.code.toLong()) * 1099511628211L
    }
    return SimRng(nextLong() xor h)
  }
}

class Digest {
  private var h: Long = -3750763034362895579L
  fun mix(v: Long): Digest {
    h = (h xor v) * 1099511628211L
    return this
  }
  fun mix(v: Int): Digest = mix(v.toLong())
  fun mix(s: String): Digest {
    for (ch in s) mix(ch.code.toLong())
    return this
  }
  fun hex(): String = "0x" + java.lang.Long.toUnsignedString(h, 16).padStart(16, '0')
}

data class NativeSuiteReport(
  val suite: String,
  val ok: Boolean,
  val steps: Int,
  val digest: String,
  val error: String? = null,
)

fun checkInv(cond: Boolean, msg: String) {
  if (!cond) throw AssertionError("KOTLIN VOPR INVARIANT VIOLATION: $msg")
}

private fun parseSeed(raw: String): Long {
  val clean = raw.trim().replace("_", "")
  return if (clean.startsWith("0x") || clean.startsWith("0X")) {
    java.lang.Long.parseUnsignedLong(clean.substring(2), 16)
  } else {
    java.lang.Long.parseUnsignedLong(clean, 10)
  }
}

fun wantProbe(hunt: Boolean, probe: String, bugId: String): Boolean =
  if (probe.isNotEmpty()) probe == bugId else hunt

fun main(args: Array<String>) {
  var seed = 1L
  var steps = 400
  var suite = "all"
  var hunt = true
  var probe = ""
  var i = 0
  while (i < args.size) {
    when (args[i]) {
      "--seed" -> { i++; seed = parseSeed(args[i]) }
      "--steps" -> { i++; steps = args[i].toInt() }
      "--suite" -> { i++; suite = args[i] }
      "--hunt" -> { i++; hunt = args[i].toBoolean() }
      "--probe" -> { i++; probe = args[i] }
    }
    i++
  }

  val runners: Map<String, (SimRng, Int, Boolean, String) -> NativeSuiteReport> = linkedMapOf(
    "tx" to { r, n, h, p -> EngineVopr.runTransactionOrder(r, n, h, p) },
    "anim" to { r, n, h, p -> EngineVopr.runAnimTimeline(r, n, h, p) },
    "viewport" to { r, n, h, p -> EngineVopr.runViewportHold(r, n, h, p) },
    "wire" to { r, n, h, p -> EngineVopr.runWireDecoders(r, n, h, p) },
    "updates" to { r, n, h, p -> UpdatesVopr.runUpdateStore(r, n, h, p) },
    "ws" to { r, n, h, p -> CoreNetVopr.runWebSocket(r, n, h, p) },
    "body" to { r, n, h, p -> CoreNetVopr.runBodyBuffer(r, n, h, p) },
    "push" to { r, n, h, p -> PushVopr.runPush(r, n, h, p) },
  )

  val selected = if (suite == "all") runners.keys.toList() else listOf(suite)
  var allOk = true
  for (name in selected) {
    val fn = runners[name] ?: error("Unknown Kotlin VOPR suite '$name'. Available: ${runners.keys}")
    val t0 = System.nanoTime()
    val report = try {
      fn(SimRng(seed).fork(name), steps, hunt, probe)
    } catch (t: Throwable) {
      NativeSuiteReport(name, false, steps, "0x0000000000000000", "${t.javaClass.simpleName}: ${t.message}")
    }
    val ms = (System.nanoTime() - t0) / 1_000_000L
    if (report.ok) {
      println("PASS  kotlin:${report.suite.padEnd(10)} steps=${report.steps} digest=${report.digest} (${ms} ms)")
    } else {
      allOk = false
      println("FAIL  kotlin:${report.suite.padEnd(10)} seed=0x${java.lang.Long.toUnsignedString(seed, 16)} (${ms} ms)")
      println("      ${report.error}")
    }
  }
  if (!allOk) kotlin.system.exitProcess(1)
}

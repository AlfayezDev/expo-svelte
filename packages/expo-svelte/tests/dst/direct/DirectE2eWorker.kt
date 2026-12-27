package expo.modules.sveltedst.direct

import expo.modules.svelteengine.TransactionOrder
import expo.modules.svelteengine.core.DirectHandle
import expo.modules.svelteengine.core.MountingManagerCore
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.ArrayDeque
import java.util.StringTokenizer

/**
 * Persistent pure-JVM Kotlin E2E DST worker hosting `MountingManagerCore`, `TransactionOrder`, and `SimViewBackend`.
 * Requires no `android.jar`; communicates over stdin/stdout with `direct-e2e.test.ts`.
 */
private sealed class QueuedTx {
  class Mount(val surfaceId: Int, val txSeq: Long, val ops: IntArray, val strings: Array<String>, val exitScreens: Boolean) : QueuedTx()
  class ThrowBoom : QueuedTx()
}

private fun hexDecode(h: String): String {
  if (h == "-") return ""
  val bytes = ByteArray(h.length / 2)
  for (i in bytes.indices) {
    bytes[i] = ((Character.digit(h[i * 2], 16) shl 4) or Character.digit(h[i * 2 + 1], 16)).toByte()
  }
  return String(bytes, Charsets.UTF_8)
}

fun main() {
  val reader = BufferedReader(InputStreamReader(System.`in`, Charsets.UTF_8))
  var backend = SimViewBackend()
  var core = MountingManagerCore(backend, backend)
  val posted = ArrayDeque<Runnable>()
  var fakeClockNs = 0L
  var lastStatus = MountingManagerCore.Status.OK
  val accumulatedReclaims = ArrayList<Int>(32)

  fun makeOrder(): TransactionOrder<QueuedTx> = TransactionOrder(
    onMain = { false }, // Simulate JS->Main looper queueing unless PUMP runs on Main
    post = { posted.addLast(it) },
    apply = { tx ->
      fakeClockNs += 1_000_000L
      when (tx) {
        is QueuedTx.Mount -> {
          val res = core.applyBatch(tx.surfaceId, tx.txSeq, tx.ops, tx.strings, tx.exitScreens)
          lastStatus = res.status
          for (s in res.reclaimedSlots) accumulatedReclaims.add(s)
        }
        is QueuedTx.ThrowBoom -> {
          throw RuntimeException("DST injected apply() failure")
        }
      }
    },
    budgetNanos = 50_000_000L,
    now = { fakeClockNs },
  )

  var order = makeOrder()

  fun flushReclaimsStr(): String {
    val sb = StringBuilder()
    sb.append(accumulatedReclaims.size)
    for (s in accumulatedReclaims) sb.append(' ').append(s)
    accumulatedReclaims.clear()
    return sb.toString()
  }

  fun hexDigest(): String = java.lang.Long.toUnsignedString(core.stateDigest64(), 16).padStart(16, '0')

  while (true) {
    val line = reader.readLine() ?: break
    if (line.isEmpty()) continue
    val st = StringTokenizer(line)
    val cmd = st.nextToken()
    try {
      when (cmd) {
        "RESET" -> {
          backend = SimViewBackend()
          core = MountingManagerCore(backend, backend)
          posted.clear()
          fakeClockNs = 0L
          lastStatus = MountingManagerCore.Status.OK
          accumulatedReclaims.clear()
          order = makeOrder()
          println("OK ${hexDigest()} 0 0")
        }
        "MUTANT" -> {
          val m = st.nextToken().toInt()
          core.dstMutant = m
          order.dstMutant = m
          println("OK")
        }
        "HOLD" -> {
          order.hold()
          println("OK ${order.currentHoldDepth()}")
        }
        "RELEASE" -> {
          order.release()
          println("OK ${order.currentHoldDepth()}")
        }
        "SUBMIT_MOUNT" -> {
          val surfaceId = st.nextToken().toInt()
          val txSeq = st.nextToken().toLong()
          val exitScreens = st.nextToken().toInt() != 0
          val nOps = st.nextToken().toInt()
          val ops = IntArray(nOps) { st.nextToken().toInt() }
          val nStrs = st.nextToken().toInt()
          val strs = Array(nStrs) { hexDecode(st.nextToken()) }
          order.submit(QueuedTx.Mount(surfaceId, txSeq, ops, strs, exitScreens))
          println("OK ${posted.size}")
        }
        "SUBMIT_THROW" -> {
          order.submit(QueuedTx.ThrowBoom())
          println("OK ${posted.size}")
        }
        "APPLY_VISUAL_NOW" -> {
          val txSeq = st.nextToken().toLong()
          val nInts = st.nextToken().toInt()
          val ints = IntArray(nInts) { st.nextToken().toInt() }
          val ok = core.applyVisualBatch(txSeq, ints)
          println("OK ${if (ok) 1 else 0} ${hexDigest()}")
        }
        "PUMP" -> {
          val maxMsgs = st.nextToken().toInt()
          var ran = 0
          var caught = 0
          while (ran < maxMsgs && posted.isNotEmpty()) {
            val r = posted.removeFirst()
            try {
              r.run()
            } catch (_: RuntimeException) {
              caught++
            }
            ran++
          }
          println("OK ${lastStatus.name} ${hexDigest()} $ran $caught ${posted.size} ${core.liveCount()} ${core.exitingCount()} ${backend.foreignBindings.size} ${flushReclaimsStr()}")
        }
        "START_ANIM" -> {
          val tag = st.nextToken().toInt()
          println("OK ${if (core.startAnimation(tag)) 1 else 0}")
        }
        "SET_INTERACTIVE" -> {
          val tag = st.nextToken().toInt()
          val active = st.nextToken().toInt() != 0
          println("OK ${if (core.setInteractivePressed(tag, active)) 1 else 0}")
        }
        "TOUCH_DOWN" -> {
          val tag = st.nextToken().toInt()
          val ok = core.attachTouchPointer(tag)
          if (ok) backend.activeTouchTargets.add(DirectHandle.slotOf(tag))
          println("OK ${if (ok) 1 else 0}")
        }
        "TOUCH_CANCEL" -> {
          val tag = st.nextToken().toInt()
          core.onTouchCancel(tag)
          println("OK")
        }
        "FINISH_EXIT" -> {
          val slot = st.nextToken().toInt()
          val rec = core.finishExit(slot)
          for (s in rec) accumulatedReclaims.add(s)
          println("OK ${hexDigest()} ${flushReclaimsStr()}")
        }
        "STOP_SURF" -> {
          val sid = st.nextToken().toInt()
          val rec = core.stopSurface(sid)
          for (s in rec) accumulatedReclaims.add(s)
          println("OK ${hexDigest()} ${backend.foreignBindings.size} ${flushReclaimsStr()}")
        }
        "READ_SLOT" -> {
          val slot = st.nextToken().toInt()
          val f = core.frameOf(slot)
          println("OK ${core.stateOfSlot(slot)} ${core.tagOfSlot(slot)} ${core.auxMaskOfSlot(slot)} ${f[0]} ${f[1]} ${f[2]} ${f[3]} ${core.opacityOf(slot)} ${core.bgOf(slot)}")
        }
        "SET_SCREEN_STATE" -> {
          val tag = st.nextToken().toInt()
          val leaving = st.nextToken().toInt() != 0
          val layerHolds = st.nextToken().toInt()
          val animClosures = st.nextToken().toInt()
          val isSheet = st.nextToken().toInt() != 0
          val slot = DirectHandle.slotOf(tag)
          val v = backend.views[slot]
          if (v != null) {
            v.leaving = leaving
            v.layerHolds = layerHolds
            v.animatorClosures = animClosures
            v.isSheet = isSheet
            if (isSheet) backend.liveScrims.add(slot) else backend.liveScrims.remove(slot)
          }
          println("OK")
        }
        "STACK_STATS" -> {
          println("OK ${backend.views.size} ${backend.totalLayerHolds()} ${backend.totalAnimatorClosures()} ${backend.liveScrims.size}")
        }
        "READ_BLUR" -> {
          val slot = st.nextToken().toInt()
          val v = backend.views[slot]
          println("OK ${v?.blurIntensity ?: 0f} ${v?.blurTint ?: "-"}")
        }
        "ASSERT" -> {
          core.assertInvariants()
          check(backend.doubleParentViolations == 0) { "doubleParentViolations=${backend.doubleParentViolations}" }
          println("OK ${hexDigest()} ${core.liveCount()} ${core.exitingCount()} ${backend.views.size} ${backend.foreignBindings.size} ${backend.activeTouchTargets.size}")
        }
        "QUIT" -> break
        else -> println("ERR unknown_cmd $cmd")
      }
    } catch (t: Throwable) {
      println("ERR ${t.javaClass.simpleName}: ${t.message?.replace('\n', ' ') ?: "error"}")
    }
    System.out.flush()
  }
}

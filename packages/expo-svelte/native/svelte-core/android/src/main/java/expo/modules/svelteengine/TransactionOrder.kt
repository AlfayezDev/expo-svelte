package expo.modules.svelteengine

import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger

/**
 * The mounting transactions of the engine, applied in the order Fabric pulled them (SPEC.md, "Transaction order").
 *
 * Fabric hands a transaction to the engine on the thread that committed it, one at a time per surface (the coordinator's mutex is held for the call): the JavaScript
 * thread for what the app renders, the main thread for what the platform commits (the size the surface's view measures, a rotation). The views are the main thread's,
 * so a transaction from the JavaScript thread waits for a message of the main looper and one from the main thread used to run at once. A new Activity measures its
 * surface view while the first transactions of its surface are still waiting for their message, so the layout of the measured size ran before the views it is about
 * is created: the views did not exist, the layout was dropped, and the views were then created at the size the surface had at the start (0 wide). Fabric had
 * already delivered the new size, so it did not send it again for a node whose layout it believed unchanged: the top screen kept a 0 px wide frame, which a
 * service that reads the accessibility tree skips as invisible, for as long as the screen lived.
 *
 * Every transaction goes into one queue in the order it arrives. The main thread, asked to apply one, first applies the ones that came before it, then that one, and
 * returns with its work done (what it did before, when nothing waited). A transaction from another thread asks the main looper for a message that applies one
 * transaction, the first that is queued, so the main looper is free for a frame between two; a message that finds the queue empty does nothing.
 *
 * Commits that belong together are the JavaScript thread's to say. It often commits twice in a row for one change, and the second commit is not independent of the first:
 * `animate:flip` reads the layout of the new order, which the host commits for it, and then commits the items' first frames, and a frame drawn between the two shows the new
 * order with no transform. The host asks for a layout first (the sign of an `animate:` or a transition that measures), so it [hold]s the queue at that read and [release]s it after
 * the second commit: what is queued while held is applied by one message after the release, before the frame queued behind it, or by the main thread's own submit, which applies
 * everything queued before it whatever the hold. A hold that is not released is the caller's to end (`MountingManager` ends it after a timeout).
 *
 * From 11 to 12 November 2026 every message drained the queue (all that was queued, and what was queued while it applied), as React Native's `MountItemDispatcher` does, to keep
 * a flip's two commits together on a slow main thread. It cost the commits that do not belong together their frame between them: on the Samsung A16 the windowed list of the
 * QA lab (`list-300-virtual`, which mounts rows as it scrolls) read 17 late frame intervals in twenty runs with it and 3 with the order of before it (12 Nov, SPEC.md). The hold
 * keeps a flip's commits together without it, so only the message a release posts drains.
 *
 * What bounds that drain is its time, [budgetNanos] (50 ms): a message that has applied for that long, and finds more queued, applies no more and posts the rest as a message
 * of its own, so a frame can run. A transaction is applied whatever the budget, so every message makes progress.
 */
internal class TransactionOrder<T : Any>(
  /** Whether the caller is the main thread. */
  private val onMain: () -> Boolean,
  /** Runs [Runnable] in a message of the main looper. */
  private val post: (Runnable) -> Unit,
  /** Applies one transaction; main thread only. */
  private val apply: (T) -> Unit,
  /** How long a message keeps applying what is queued before it leaves the rest to the next message. */
  private val budgetNanos: Long = DEFAULT_BUDGET_NANOS,
  /** The clock of the budget, in nanoseconds. */
  private val now: () -> Long = System::nanoTime,
) {
  private val pending = ConcurrentLinkedQueue<T>()
  /** The message a transaction from another thread asks for: it applies one. */
  private val applyOne = Runnable { take(budgeted = true, all = false) }
  /** The message a [release] posts: what was held belongs together, and it applies all of it, within the budget. */
  private val drain = Runnable { take(budgeted = true, all = true) }

  /** Nesting depth of active [hold] calls; 0 means unheld. Bounded by [MAX_HOLD_DEPTH]. Any thread. */
  private val holdDepth = AtomicInteger(0)

  /** Test-only DST mutant switch (0 = production behavior, 71 = boolean-hold regression, 72 = skip finally drain). */
  internal var dstMutant: Int = 0

  /** Current hold depth (for diagnostics and DST invariants). */
  fun currentHoldDepth(): Int = holdDepth.get()

  /** Main thread only: an [apply] that submits a transaction is not applied inside itself. */
  private var applying = false

  /** Queues [transaction] behind the ones already queued; the main thread applies it, and everything before it, before it returns. */
  fun submit(transaction: T) {
    pending.add(transaction)
    if (!onMain() || applying) { if (holdDepth.get() == 0) post(applyOne) } else take(budgeted = false, all = true)
  }

  /** What is queued from now on is applied only after matching [release] calls (or main thread's own [submit]). Any thread. */
  fun hold() {
    while (true) {
      val cur = holdDepth.get()
      if (dstMutant == 71) {
        holdDepth.set(1)
        return
      }
      if (cur >= MAX_HOLD_DEPTH) return
      if (holdDepth.compareAndSet(cur, cur + 1)) return
    }
  }

  /** Ends one nested [hold]: when depth reaches 0, one message drains what is queued within the budget. Any thread. */
  fun release() {
    val next = if (dstMutant == 71) {
      holdDepth.set(0)
      0
    } else {
      holdDepth.updateAndGet { cur -> if (cur > 0) cur - 1 else 0 }
    }
    if (next == 0 && !pending.isEmpty()) post(drain)
  }

  /**
   * Fail-safe timeout release: clears all outstanding holds (e.g. if JS invoked [hold] multiple times
   * before an exception or settled transition without matching [release] calls) so the UI queue can
   * never deadlock permanently. Any thread.
   */
  fun releaseAll() {
    val prev = holdDepth.getAndSet(0)
    if (prev > 0 && !pending.isEmpty()) post(drain)
  }

  private fun take(budgeted: Boolean, all: Boolean) {
    if (applying) return
    applying = true
    var threw = true
    try {
      val start = now()
      var applied = 0
      while (true) {
        if (budgeted && holdDepth.get() > 0) {
          threw = false
          return // release() posts the next message
        }
        if (!all && applied > 0) {
          threw = false
          return
        }
        if (budgeted && applied > 0 && now() - start >= budgetNanos && pending.isNotEmpty()) {
          post(drain)
          threw = false
          return
        }
        apply(pending.poll() ?: break)
        applied++
      }
      threw = false
    } finally {
      applying = false
      if (threw && dstMutant != 72 && holdDepth.get() == 0 && pending.isNotEmpty()) post(drain)
    }
  }

  companion object {
    /** 50 ms: a few frames, long enough for the commits a hold kept together, short enough that a long held queue does not hold the looper for good. */
    const val DEFAULT_BUDGET_NANOS = 50_000_000L
    /** Hard upper bound on nested holds. */
    const val MAX_HOLD_DEPTH = 64
  }
}

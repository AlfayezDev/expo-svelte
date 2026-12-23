import Foundation
import QuartzCore

/// Strict causal FIFO queue ordering mounting transactions, commands, motion batches,
/// and gesture batches on the UIKit main thread (parity with Android `TransactionOrder`).
///
/// Supports `holdMounts()` / `releaseMounts()` atomic bracketing with a 100 ms fail-safe timeout
/// (if JS stalls between `holdMounts` and `releaseMounts`, the hold auto-releases so UI never freezes).
public final class DirectTransactionOrder {
  public enum Item {
    case transaction(surfaceId: Int32, ops: [Int32], strings: [String], preparedObjects: [Any])
    case command(tag: Int32, name: String, args: [Any])
    case motionBatch(ints: [Int32], floats: [Float])
    case gestureBatch(ints: [Int32], floats: [Float])
  }

  private let lock = NSLock()
  private var queue: [Item] = []
  private var head = 0
  private var holdDepth = 0
  private var drainScheduled = false
  private var holdTimerWorkItem: DispatchWorkItem?
  private let executeItem: (Item) -> Void

  public static let holdTimeoutSec: TimeInterval = 0.100

  public init(executeItem: @escaping (Item) -> Void) {
    self.executeItem = executeItem
  }

  public func enqueue(_ item: Item) {
    var shouldSchedule = false
    lock.lock()
    queue.append(item)
    if holdDepth == 0 && !drainScheduled {
      drainScheduled = true
      shouldSchedule = true
    }
    lock.unlock()

    if shouldSchedule {
      DispatchQueue.main.async { [weak self] in
        self?.drainOnMain(respectBudget: true)
      }
    }
  }

  public func holdMounts() {
    lock.lock()
    holdDepth += 1
    holdTimerWorkItem?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.releaseAll()
    }
    holdTimerWorkItem = work
    lock.unlock()
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.holdTimeoutSec, execute: work)
  }

  public func releaseMounts() {
    var shouldSchedule = false
    lock.lock()
    if holdDepth > 0 { holdDepth -= 1 }
    if holdDepth == 0 {
      holdTimerWorkItem?.cancel()
      holdTimerWorkItem = nil
      if head < queue.count && !drainScheduled {
        drainScheduled = true
        shouldSchedule = true
      }
    }
    lock.unlock()

    if shouldSchedule {
      if Thread.isMainThread {
        // Released from main thread: drain atomically in one turn so bracketed ops land on the same frame.
        drainOnMain(respectBudget: false)
      } else {
        DispatchQueue.main.async { [weak self] in
          self?.drainOnMain(respectBudget: false)
        }
      }
    }
  }

  public func releaseAll() {
    var shouldSchedule = false
    lock.lock()
    holdTimerWorkItem?.cancel()
    holdTimerWorkItem = nil
    holdDepth = 0
    if head < queue.count && !drainScheduled {
      drainScheduled = true
      shouldSchedule = true
    }
    lock.unlock()

    if shouldSchedule {
      if Thread.isMainThread {
        drainOnMain(respectBudget: false)
      } else {
        DispatchQueue.main.async { [weak self] in
          self?.drainOnMain(respectBudget: false)
        }
      }
    }
  }

  /// Synchronously drains all pending items on the main thread (used by `measure()` and unit tests).
  public func flushSynchronouslyOnMain() {
    precondition(Thread.isMainThread, "flushSynchronouslyOnMain must run on main thread")
    lock.lock()
    holdTimerWorkItem?.cancel()
    holdTimerWorkItem = nil
    holdDepth = 0
    lock.unlock()
    drainOnMain(respectBudget: false)
  }

  public func clear() {
    lock.lock()
    holdTimerWorkItem?.cancel()
    holdTimerWorkItem = nil
    holdDepth = 0
    drainScheduled = false
    queue.removeAll(keepingCapacity: false)
    head = 0
    lock.unlock()
  }

  private func drainOnMain(respectBudget: Bool) {
    // Adversarial #9: ProMotion 120 Hz budget cap (4 ms) so unheld bursts never starve touch/scroll frames;
    // atomic `releaseMounts` drains all bracketed items in a single main-thread message.
    let deadline = respectBudget ? (CACurrentMediaTime() + 0.004) : Double.greatestFiniteMagnitude
    var executed = 0

    while true {
      var nextItem: Item?
      var reschedule = false

      lock.lock()
      if holdDepth > 0 || head >= queue.count {
        if head >= queue.count {
          queue.removeAll(keepingCapacity: true)
          head = 0
        }
        drainScheduled = false
      } else if executed > 0 && CACurrentMediaTime() >= deadline {
        // Yield remaining items to next run-loop tick.
        drainScheduled = true
        reschedule = true
      } else {
        nextItem = queue[head]
        head += 1
        if head >= 64 && head * 2 >= queue.count {
          queue.removeFirst(head)
          head = 0
        }
      }
      lock.unlock()

      if reschedule {
        DispatchQueue.main.async { [weak self] in
          self?.drainOnMain(respectBudget: true)
        }
        return
      }
      guard let item = nextItem else { return }
      executeItem(item)
      executed += 1
    }
  }
}

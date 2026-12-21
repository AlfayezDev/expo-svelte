import ExpoModulesCore
import Foundation
import UIKit

/// Pluggable sink protocol implemented by `DirectMountingManager` (Phase 2).
/// Keeps `SvelteDirectModule` decoupled from UIKit view details during bootstrap and teardown.
public protocol SvelteDirectMountingSink: AnyObject {
  func onTransaction(
    surfaceId: Int32,
    ops: [Int32],
    strings: [String],
    preparedObjects: [Any]
  )
  func drainReclaimedDirectSlots() -> [NSNumber]
  func submitMotionBatch(ints: [Int32], floats: [Float])
  func submitGestureBatch(ints: [Int32], floats: [Float])
  func holdMounts()
  func releaseMounts()
  func dispatchCommand(tag: Int32, name: String, args: [Any])
  func setViewportHold(scrollTag: Int32, minPt: Float, maxPt: Float, generation: Int32, timeoutMs: Int32)
  func clearViewportHold(scrollTag: Int32)
  func measure(tag: Int32) -> [String: Double]?
  func invalidate()
}

/// Process-global registry allowing `DirectMountingManager` (and XCTest harnesses) to attach
/// a mounting sink to `SvelteDirectModule`.
public final class SvelteDirectSinkRegistry {
  public static let shared = SvelteDirectSinkRegistry()

  private let lock = NSLock()
  private weak var sink: SvelteDirectMountingSink?

  private init() {}

  public func register(_ newSink: SvelteDirectMountingSink?) {
    lock.lock()
    sink = newSink
    lock.unlock()
  }

  public func current() -> SvelteDirectMountingSink? {
    lock.lock()
    let value = sink
    lock.unlock()
    return value
  }
}

/// Expo Module exposing the iOS Direct Svelte Engine (`DirectEngineCore` + CoreText + UIKit).
///
/// Obtains `facebook::jsi::Runtime*` directly via public `ExpoRuntime.withUnsafePointee` inside
/// synchronous `Function("install")` (running on the JS thread) and routes `DirectEventRing`
/// wakeups through ExpoModulesCore's reload-safe `sendEvent("directWake", [:])`.
public final class SvelteDirectModule: Module {
  private var installed = false
  private var contentSizeObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("SvelteDirect")

    Events("directWake", "animFinish")

    OnCreate { [weak self] in
      DispatchQueue.main.async { [weak self] in
        self?.observeContentSizeCategory()
      }
    }

    OnDestroy { [weak self] in
      guard let self else { return }
      self.installed = false
      SvelteDirectBridge.invalidate()
      SvelteDirectSinkRegistry.shared.current()?.invalidate()
      if let token = self.contentSizeObserver {
        NotificationCenter.default.removeObserver(token)
        self.contentSizeObserver = nil
      }
    }

    Function("install") { [weak self] () -> Bool in
      guard let self else { return false }
      if self.installed { return true }
      guard let runtime = try? self.appContext?.runtime else {
        return false
      }
      let ok = runtime.withUnsafePointee { rawRuntime -> Bool in
        SvelteDirectBridge.install(
          withRawRuntime: rawRuntime,
          onTransaction: { surfaceId, opsPtr, opCount, strings, preparedObjects in
            guard let sink = SvelteDirectSinkRegistry.shared.current(), opCount > 0 else { return }
            let ops = Array(UnsafeBufferPointer(start: opsPtr, count: Int(opCount)))
            sink.onTransaction(
              surfaceId: surfaceId,
              ops: ops,
              strings: strings,
              preparedObjects: preparedObjects
            )
          },
          onDrainReclaimed: {
            SvelteDirectSinkRegistry.shared.current()?.drainReclaimedDirectSlots() ?? []
          },
          onWake: { [weak self] in
            self?.sendEvent("directWake", [:])
          },
          onMotionBatch: { intsPtr, intCount, floatsPtr, floatCount in
            guard let sink = SvelteDirectSinkRegistry.shared.current(), intCount > 0 else { return }
            let ints = Array(UnsafeBufferPointer(start: intsPtr, count: Int(intCount)))
            let floats = floatCount > 0
              ? Array(UnsafeBufferPointer(start: floatsPtr, count: Int(floatCount)))
              : []
            sink.submitMotionBatch(ints: ints, floats: floats)
          },
          onGestureBatch: { intsPtr, intCount, floatsPtr, floatCount in
            guard let sink = SvelteDirectSinkRegistry.shared.current(), intCount > 0 else { return }
            let ints = Array(UnsafeBufferPointer(start: intsPtr, count: Int(intCount)))
            let floats = floatCount > 0
              ? Array(UnsafeBufferPointer(start: floatsPtr, count: Int(floatCount)))
              : []
            sink.submitGestureBatch(ints: ints, floats: floats)
          }
        )
      }
      self.installed = ok
      return ok
    }

    Function("isInstalled") { () -> Bool in
      self.installed
    }

    Function("holdMounts") {
      SvelteDirectSinkRegistry.shared.current()?.holdMounts()
    }

    Function("releaseMounts") {
      SvelteDirectSinkRegistry.shared.current()?.releaseMounts()
    }

    Function("dispatchCommand") { (tag: Int, name: String, args: [Any]) -> Bool in
      guard let sink = SvelteDirectSinkRegistry.shared.current() else { return false }
      sink.dispatchCommand(tag: Int32(tag), name: name, args: args)
      return true
    }

    Function("setViewportHold") { (scrollTag: Int, minPt: Double, maxPt: Double, generation: Int, timeoutMs: Int) -> Bool in
      guard let sink = SvelteDirectSinkRegistry.shared.current() else { return false }
      sink.setViewportHold(
        scrollTag: Int32(scrollTag),
        minPt: Float(minPt),
        maxPt: Float(maxPt),
        generation: Int32(generation),
        timeoutMs: Int32(timeoutMs)
      )
      return true
    }

    Function("clearViewportHold") { (scrollTag: Int) -> Bool in
      guard let sink = SvelteDirectSinkRegistry.shared.current() else { return false }
      sink.clearViewportHold(scrollTag: Int32(scrollTag))
      return true
    }

    Function("measure") { (tag: Int) -> [String: Double]? in
      guard let sink = SvelteDirectSinkRegistry.shared.current() else { return nil }
      return sink.measure(tag: Int32(tag))
    }
  }

  private func observeContentSizeCategory() {
    guard contentSizeObserver == nil else { return }
    let pushCategory = {
      let raw = UIApplication.shared.preferredContentSizeCategory.rawValue
      let hash = raw.utf8.reduce(UInt32(2166136261)) { acc, byte in
        (acc ^ UInt32(byte)) &* 16777619
      }
      SvelteDirectBridge.setContentSizeCategoryToken(Int32(bitPattern: hash))
    }
    pushCategory()
    contentSizeObserver = NotificationCenter.default.addObserver(
      forName: UIContentSizeCategory.didChangeNotification,
      object: nil,
      queue: .main
    ) { _ in
      pushCategory()
    }
  }
}

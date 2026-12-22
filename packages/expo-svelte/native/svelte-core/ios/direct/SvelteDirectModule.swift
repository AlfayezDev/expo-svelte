import ExpoModulesCore
import Foundation
import UIKit

/// Expo Module exposing the iOS Direct Svelte Engine (`DirectEngineCore` + CoreText + UIKit).
///
/// Obtains `facebook::jsi::Runtime*` directly via public `ExpoRuntime.withUnsafePointee` inside
/// synchronous `Function("install")` (running on the JS thread) and routes `DirectEventRing`
/// wakeups through ExpoModulesCore's reload-safe `sendEvent("directWake", [:])`.
public final class SvelteDirectModule: Module {
  private var installed = false
  private var contentSizeObserver: NSObjectProtocol?

  /// Returns `true` when the Direct Svelte Engine is enabled on iOS (default `true`; opt-out via
  /// launch argument `-svelteDirect 0` / `-svelteDirect false` or Info.plist `ExpoSvelteDirectEngine = false`
  /// for Phase 3 A/B lab comparison against the legacy Fabric baseline).
  public static func isDirectEnabled() -> Bool {
    let args = ProcessInfo.processInfo.arguments
    if let idx = args.firstIndex(of: "-svelteDirect"), idx + 1 < args.count {
      let val = args[idx + 1].lowercased()
      if val == "0" || val == "false" || val == "no" { return false }
      if val == "1" || val == "true" || val == "yes" { return true }
    }
    if let plistVal = Bundle.main.object(forInfoDictionaryKey: "ExpoSvelteDirectEngine") as? Bool {
      return plistVal
    }
    return true
  }

  public func definition() -> ModuleDefinition {
    Name("SvelteDirect")

    Events("directWake", "animFinish")

    OnCreate { [weak self] in
      DispatchQueue.main.async { [weak self] in
        if SvelteDirectSinkRegistry.shared.current() == nil {
          SvelteDirectSinkRegistry.shared.register(DirectMountingManager.shared)
        }
        DirectMountingManager.shared.onFirstCommit = { _ in
          SvelteStartupChromeOverlay.shared.dismiss()
          // Pure Direct Engine mounts zero Fabric shadow nodes, so RCTSurface never posts
          // `RCTContentDidAppearNotification`. Post it once on the first Direct commit so
          // `ExpoSplashScreen` (and any standard startup observer) auto-hides its loadingView
          // cleanly while still honoring `SplashScreen.preventAutoHideAsync()`.
          NotificationCenter.default.post(
            name: Notification.Name("RCTContentDidAppearNotification"),
            object: DirectMountingManager.shared.rootView.superview
          )
        }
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

    Function("install") { [weak self] (_ reanimatedReady: Bool?) -> Bool in
      guard let self else { return false }
      guard SvelteDirectModule.isDirectEnabled() else { return false }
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

    Function("stats") { () -> [String: Int] in
      DirectMountingManager.shared.stats()
    }

    AsyncFunction("prefetchImage") { (uri: String, headers: [String: String]?, cacheKey: String?, cachePolicy: String?, promise: Promise) in
      guard !uri.isEmpty else {
        promise.resolve(false)
        return
      }
      var flatHeaders: [String]? = nil
      if let headers, !headers.isEmpty {
        var arr: [String] = []
        arr.reserveCapacity(headers.count * 2)
        for (k, v) in headers { arr.append(k); arr.append(v) }
        flatHeaders = arr
      }
      let policyCode: Int32
      switch cachePolicy {
      case "memory": policyCode = 1
      case "disk": policyCode = 2
      case "none": policyCode = 3
      default: policyCode = 0
      }
      DirectImageCache.shared.prefetch(
        uri: uri, headers: flatHeaders, cacheKey: cacheKey, cachePolicy: policyCode
      ) { ok in
        promise.resolve(ok)
      }
    }

    AsyncFunction("clearImageMemoryCache") { (promise: Promise) in
      DirectImageCache.shared.clearMemory()
      promise.resolve(true)
    }

    AsyncFunction("clearImageDiskCache") { (promise: Promise) in
      DirectImageCache.shared.clearDisk { ok in
        promise.resolve(ok)
      }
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

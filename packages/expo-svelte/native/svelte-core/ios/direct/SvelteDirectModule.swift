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
  private var destroyed = false
  private var contentSizeObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("SvelteDirect")

    Events("directWake")

    OnCreate { [weak self] in
      DispatchQueue.main.async { [weak self] in
        guard let self, !self.destroyed else { return }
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
        self.observeContentSizeCategory()
        DirectMountingManager.shared.foreignHost.resolve = { [weak self] tag in
          self?.appContext?.findView(withTag: tag, ofType: UIView.self)
        }
      }
    }

    OnDestroy { [weak self] in
      guard let self else { return }
      self.installed = false
      SvelteDirectBridge.invalidate()
      DirectMountingManager.shared.onFirstCommit = nil
      DirectMountingManager.shared.invalidate()
      let teardownObserver = { [weak self] in
        guard let self else { return }
        self.destroyed = true
        if let token = self.contentSizeObserver {
          NotificationCenter.default.removeObserver(token)
          self.contentSizeObserver = nil
        }
      }
      if Thread.isMainThread {
        teardownObserver()
      } else {
        DispatchQueue.main.async(execute: teardownObserver)
      }
    }

    Function("install") { [weak self] () -> Bool in
      guard let self else { return false }
      if self.installed { return true }
      guard let runtime = try? self.appContext?.runtime else {
        return false
      }
      let forwardRulesBatch: (Bool, UnsafePointer<Int32>?, UInt, UnsafePointer<Float>?, UInt) -> Void = { isMotion, intsPtr, intCount, floatsPtr, floatCount in
        guard intCount > 0 else { return }
        let ints = Array(UnsafeBufferPointer(start: intsPtr, count: Int(intCount)))
        let floats = floatCount > 0 ? Array(UnsafeBufferPointer(start: floatsPtr, count: Int(floatCount))) : []
        if isMotion { DirectMountingManager.shared.submitMotionBatch(ints: ints, floats: floats) }
        else { DirectMountingManager.shared.submitGestureBatch(ints: ints, floats: floats) }
      }
      let ok = runtime.withUnsafePointee { rawRuntime -> Bool in
        SvelteDirectBridge.install(
          withRawRuntime: rawRuntime,
          onTransaction: { surfaceId, opsPtr, opCount, strings, preparedObjects in
            guard opCount > 0 else { return }
            let ops = Array(UnsafeBufferPointer(start: opsPtr, count: Int(opCount)))
            DirectMountingManager.shared.onTransaction(
              surfaceId: surfaceId,
              ops: ops,
              strings: strings,
              preparedObjects: preparedObjects
            )
          },
          onDrainReclaimed: {
            DirectMountingManager.shared.drainReclaimedDirectSlots()
          },
          onWake: { [weak self] in
            self?.sendEvent("directWake", [:])
          },
          onMotionBatch: { intsPtr, intCount, floatsPtr, floatCount in
            forwardRulesBatch(true, intsPtr, intCount, floatsPtr, floatCount)
          },
          onGestureBatch: { intsPtr, intCount, floatsPtr, floatCount in
            forwardRulesBatch(false, intsPtr, intCount, floatsPtr, floatCount)
          }
        )
      }
      self.installed = ok
      return ok
    }

    Function("holdMounts") { DirectMountingManager.shared.holdMounts() }
    Function("releaseMounts") { DirectMountingManager.shared.releaseMounts() }

    Function("setDirection") { (rtl: Bool) in
      let apply = {
        DirectMountingManager.shared.applyDirection(rtl: rtl)
      }
      if Thread.isMainThread {
        apply()
      } else {
        DispatchQueue.main.async(execute: apply)
      }
    }

    Function("dispatchCommand") { (tag: Int, name: String, args: [Any]) -> Bool in
      DirectMountingManager.shared.dispatchCommand(tag: Int32(tag), name: name, args: args)
      return true
    }

    // `@expo-svelte/foreign`: a slot of the engine gets the view React Native mounts as `foreignRootTag`, and gives it back before React Native removes it.
    Function("bindForeignSlot") { (slotTag: Int, _: Int, foreignRootTag: Int) -> Bool in
      DirectMountingManager.shared.withForeignHost { $0.bind(slotTag: Int32(slotTag), rootTag: foreignRootTag) }
      return true
    }

    Function("prepareForeignUnmount") { (slotTag: Int) -> Bool in
      DirectMountingManager.shared.withForeignHost { $0.release(slotTag: Int32(slotTag)) }
      return true
    }

    // `ViewShot` of `@expo-svelte/foreign`; nil for a tag that is not the engine's (the library's own module finds those).
    AsyncFunction("captureView") { (tag: Int, options: [String: Any], promise: Promise) in
      guard let view = DirectMountingManager.shared.view(forTag: Int32(tag)) else { return promise.resolve(nil) }
      SvelteViewCapture.capture(view, options: options, promise: promise)
    }.runOnQueue(.main)

    Function("measure") { (tag: Int) -> [String: Double]? in
      DirectMountingManager.shared.measure(tag: Int32(tag))
    }

    Function("stats") { () -> [String: Int] in
      if Thread.isMainThread {
        return DirectMountingManager.shared.stats()
      }
      return DispatchQueue.main.sync {
        DirectMountingManager.shared.stats()
      }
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
      DirectMountingManager.shared.rootView.emitSurfaceConfigIfNeeded(force: true)
    }
  }
}

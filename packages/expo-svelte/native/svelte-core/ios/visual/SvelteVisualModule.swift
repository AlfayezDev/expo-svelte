import ExpoModulesCore
import UIKit

/// Direct `CALayer` visual batching on iOS (parity with Android `SvelteEngine.flushVisualBatch`).
/// Updates paint-only properties (`opacity`, `backgroundColor`, `cornerRadius`, `borderColor`,
/// 2D `transform`, `zPosition`) on UIKit views synchronously inside `CATransaction.setDisableActions(true)`.
public final class SvelteVisualModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SvelteVisual")

    Function("flushVisualBatch") { (ints: [Int32], count: Int) -> Bool in
      let n = min(max(0, count), min(ints.count, SvelteVisualRules.bufferInts))
      if n == 0 { return true }
      let slice = Array(ints.prefix(n))
      DispatchQueue.main.async {
        SvelteVisualApplier.shared.applyBatch(slice)
      }
      return true
    }

    AsyncFunction("prefetchImage") { (uri: String, headers: [String: String]?, _: String?, cachePolicy: String?, promise: Promise) in
      guard let url = URL(string: uri) else {
        promise.resolve(false)
        return
      }
      var request = URLRequest(url: url)
      request.cachePolicy = cachePolicy == "none" ? .reloadIgnoringLocalCacheData : .returnCacheDataElseLoad
      if let headers = headers {
        for (key, value) in headers {
          request.setValue(value, forHTTPHeaderField: key)
        }
      }
      let task = URLSession.shared.dataTask(with: request) { data, response, error in
        guard error == nil, let data = data, let response = response else {
          promise.resolve(false)
          return
        }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
          promise.resolve(false)
          return
        }
        if cachePolicy != "none" {
          let cached = CachedURLResponse(response: response, data: data)
          URLCache.shared.storeCachedResponse(cached, for: request)
        }
        promise.resolve(true)
      }
      task.resume()
    }

    AsyncFunction("clearImageMemoryCache") { () -> Bool in
      let prev = URLCache.shared.memoryCapacity
      URLCache.shared.memoryCapacity = 0
      URLCache.shared.memoryCapacity = prev
      return true
    }

    AsyncFunction("clearImageDiskCache") { () -> Bool in
      URLCache.shared.removeAllCachedResponses()
      return true
    }
  }
}

/// Notifies React Native Fabric (`RCTViewComponentView`) that `transform` / `opacity` are driven
/// natively on the UI thread, so:
/// 1. Fabric `updateProps` does not overwrite live 120 Hz UI-thread animations.
/// 2. `RCTViewComponentView.prepareForRecycle` synchronously resets `layer.transform` and
///    `layer.opacity` back to `_props` BEFORE the view re-enters `RCTComponentViewRegistry`'s
///    recycle pool, so reused views do not inherit stale scale, translate, or opacity.
enum SvelteFabricRecycleGuard {
  private static let getterSel = NSSelectorFromString("propKeysManagedByAnimated_DO_NOT_USE_THIS_IS_BROKEN")
  private static let setterSel = NSSelectorFromString("setPropKeysManagedByAnimated_DO_NOT_USE_THIS_IS_BROKEN:")

  static func markManagedProp(_ view: UIView, key: String) {
    guard view.responds(to: getterSel), view.responds(to: setterSel) else { return }
    if let existing = view.perform(getterSel)?.takeUnretainedValue() as? NSSet {
      if existing.contains(key) { return }
      _ = view.perform(setterSel, with: existing.adding(key) as NSSet)
    } else {
      _ = view.perform(setterSel, with: NSSet(object: key))
    }
  }

  static func clearManagedProps(_ view: UIView) {
    guard view.responds(to: setterSel) else { return }
    _ = view.perform(setterSel, with: nil)
  }
}

final class SvelteVisualApplier {
  static let shared = SvelteVisualApplier()

  private var allWindows: [UIWindow] {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
  }

  var keyWindow: UIWindow? {
    allWindows.first(where: { $0.isKeyWindow })
  }

  func findView(tag: Int) -> UIView? {
    guard tag > 0 else { return nil }
    let windows = allWindows
    if let key = windows.first(where: { $0.isKeyWindow }), let view = key.viewWithTag(tag) {
      return view
    }
    for window in windows.reversed() where !window.isKeyWindow {
      if let view = window.viewWithTag(tag) {
        return view
      }
    }
    return nil
  }

  func applyBatch(_ ints: [Int32]) {
    guard !ints.isEmpty else { return }
    let viewCount = Int(ints[0])
    if viewCount <= 0 { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    var at = 1
    for _ in 0..<viewCount {
      if at + 2 > ints.count { break }
      let tag = Int(ints[at])
      let records = Int(ints[at + 1])
      at += 2
      guard records >= 0 else { break }
      let view = findView(tag: tag)
      for _ in 0..<records {
        if at >= ints.count { return }
        let id = ints[at]
        at += 1
        let size = SvelteVisualRules.recordSize(id)
        if size < 0 || at + size > ints.count { return }
        if let v = view { applyRecord(v, id: id, ints: ints, at: at) }
        at += size
      }
    }
  }

  private func applyRecord(_ view: UIView, id: Int32, ints: [Int32], at: Int) {
    switch id {
    case SvelteVisualRules.recBackground:
      let c = SvelteVisualRules.argbComponents(ints[at])
      view.layer.backgroundColor = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a).cgColor
    case SvelteVisualRules.recOpacity:
      let alpha = CGFloat(SvelteVisualRules.floatFromBits(ints[at]))
      SvelteFabricRecycleGuard.markManagedProp(view, key: "opacity")
      view.alpha = max(0, min(1, alpha))
    case SvelteVisualRules.recRadius:
      let r = CGFloat(max(0, SvelteVisualRules.floatFromBits(ints[at])))
      view.layer.cornerRadius = r
    case SvelteVisualRules.recBorderColor:
      let c = SvelteVisualRules.argbComponents(ints[at])
      view.layer.borderColor = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a).cgColor
    case SvelteVisualRules.recTransform:
      let tx = CGFloat(SvelteVisualRules.floatFromBits(ints[at]))
      let ty = CGFloat(SvelteVisualRules.floatFromBits(ints[at + 1]))
      let sx = CGFloat(SvelteVisualRules.floatFromBits(ints[at + 2]))
      let sy = CGFloat(SvelteVisualRules.floatFromBits(ints[at + 3]))
      let rot = CGFloat(SvelteVisualRules.floatFromBits(ints[at + 4])) * .pi / 180.0
      var t = CGAffineTransform.identity
      t = t.translatedBy(x: tx, y: ty)
      if rot != 0 { t = t.rotated(by: rot) }
      if sx != 1 || sy != 1 { t = t.scaledBy(x: sx, y: sy) }
      SvelteFabricRecycleGuard.markManagedProp(view, key: "transform")
      view.transform = t
    case SvelteVisualRules.recZIndex:
      let z = SvelteVisualRules.floatFromBits(ints[at])
      if !z.isNaN { view.layer.zPosition = CGFloat(z) }
    case SvelteVisualRules.recTextColor:
      let c = SvelteVisualRules.argbComponents(ints[at])
      let uiColor = UIColor(red: c.r, green: c.g, blue: c.b, alpha: c.a)
      if let label = view as? UILabel { label.textColor = uiColor }
      else if let tf = view as? UITextField { tf.textColor = uiColor }
      else if let tv = view as? UITextView { tv.textColor = uiColor }
    default:
      break
    }
  }
}

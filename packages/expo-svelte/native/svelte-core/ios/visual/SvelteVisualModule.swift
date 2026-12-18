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
  }
}

final class SvelteVisualApplier {
  static let shared = SvelteVisualApplier()

  private var allWindows: [UIWindow] {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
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

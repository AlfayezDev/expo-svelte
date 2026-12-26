import ExpoModulesCore
import React
import UIKit

/// `captureRef` of react-native-view-shot for the engine's own views, which React Native's registry does not have (Android: `Capture.kt`).
/// The options and the results are those of the library's `RNViewShot`. Main thread only.
enum SvelteViewCapture {
  static func capture(_ view: UIView, options: [String: Any], promise: Promise) {
    let flag = { (key: String) in (options[key] as? NSNumber)?.boolValue ?? false }
    let length = { (key: String) in CGFloat((options[key] as? NSNumber)?.doubleValue ?? 0) }
    var target = view
    var naturalSize = view.bounds.size
    var restore: () -> Void = {}
    if flag("snapshotContentContainer") {
      guard let scroll = view as? UIScrollView ?? view.subviews.lazy.compactMap({ $0 as? UIScrollView }).first else {
        return reject(promise, "snapshotContentContainer requires a ScrollView")
      }
      let (offset, frame) = (scroll.contentOffset, scroll.frame)
      restore = {
        scroll.frame = frame
        scroll.contentOffset = offset
      }
      target = scroll
      naturalSize = scroll.contentSize
      scroll.contentOffset = .zero
      scroll.frame = CGRect(origin: .zero, size: naturalSize)
    }
    defer { restore() }

    var size = CGSize(width: length("width"), height: length("height"))
    if size.width < 0.1 || size.height < 0.1 { size = naturalSize }
    guard size.width >= 0.1, size.height >= 0.1 else { return reject(promise, "The view has no size") }

    let format = UIGraphicsImageRendererFormat.preferred()
    format.opaque = false
    format.preferredRange = .standard
    var drawn = true
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
      if flag("useRenderInContext") {
        context.cgContext.scaleBy(x: size.width / naturalSize.width, y: size.height / naturalSize.height)
        target.layer.render(in: context.cgContext)
      } else {
        drawn = target.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true)
      }
    }
    guard drawn else { return reject(promise, "The view cannot be captured") }

    DispatchQueue.global().async {
      let jpg = options["format"] as? String == "jpg"
      let quality = CGFloat((options["quality"] as? NSNumber)?.doubleValue ?? 1)
      guard let data = jpg ? image.jpegData(compressionQuality: quality) : image.pngData() else {
        return reject(promise, "The image cannot be encoded")
      }
      switch options["result"] as? String {
      case "base64": promise.resolve(data.base64EncodedString())
      case "data-uri": promise.resolve("data:image/\(jpg ? "jpeg" : "png");base64,\(data.base64EncodedString())")
      default:
        do {
          var error: NSError?
          guard let path = RCTTempFilePath(jpg ? "jpg" : "png", &error) else { throw error ?? CocoaError(.fileWriteUnknown) }
          try data.write(to: URL(fileURLWithPath: path))
          promise.resolve(path)
        } catch {
          reject(promise, error.localizedDescription)
        }
      }
    }
  }

  private static func reject(_ promise: Promise, _ message: String) {
    promise.reject("ERR_SVELTE_CAPTURE", message)
  }
}

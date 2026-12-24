import CryptoKit
import ImageIO
import UIKit

/// Async `CGImageSource` exact-pixel downsampling + memory/SHA-256 disk LRU cache for `DirectImageView`.
public final class DirectImageCache {
  public static let shared = DirectImageCache()

  private let memoryCache = NSCache<NSString, UIImage>()
  private let decodeQueue = DispatchQueue(label: "dev.exposvelte.direct.image", qos: .userInitiated, attributes: .concurrent)
  private let session: URLSession
  private let diskDir: URL

  private init() {
    memoryCache.totalCostLimit = 64 * 1024 * 1024 // 64 MiB decoded pixel budget
    let cfg = URLSessionConfiguration.default
    cfg.urlCache = nil // managed explicitly via our SHA-256 disk LRU
    self.session = URLSession(configuration: cfg)
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory())
    self.diskDir = caches.appendingPathComponent("svelte-direct-images", isDirectory: true)
    try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
  }

  public func clearMemory() {
    memoryCache.removeAllObjects()
  }

  public func clearDisk(completion: @escaping (Bool) -> Void) {
    decodeQueue.async(flags: .barrier) { [diskDir] in
      let fm = FileManager.default
      var ok = true
      if fm.fileExists(atPath: diskDir.path) {
        do {
          try fm.removeItem(at: diskDir)
        } catch {
          ok = false
        }
      }
      do {
        try fm.createDirectory(at: diskDir, withIntermediateDirectories: true)
      } catch {
        ok = false
      }
      DispatchQueue.main.async { completion(ok) }
    }
  }

  public func prefetch(
    uri: String,
    headers: [String]?,
    cacheKey: String?,
    cachePolicy: Int32,
    completion: @escaping (Bool) -> Void
  ) {
    load(
      uri: uri,
      targetMaxPixel: 0,
      headers: headers,
      cacheKey: cacheKey,
      cachePolicy: cachePolicy
    ) { image, _ in
      completion(image != nil)
    }
  }

  public func load(
    uri: String,
    targetMaxPixel: Int,
    headers: [String]?,
    cacheKey: String?,
    cachePolicy: Int32,
    completion: @escaping (UIImage?, String?) -> Void
  ) {
    let baseKey = cacheKey ?? uri
    let memKey = "\(baseKey)#\(targetMaxPixel)" as NSString
    // Matches TS/Android `ImageCacheRules`: 0=memory-disk, 1=memory, 2=disk, 3=none.
    let allowMem = (cachePolicy == 0 || cachePolicy == 1)
    let allowDisk = (cachePolicy == 0 || cachePolicy == 2)

    if allowMem, let hit = memoryCache.object(forKey: memKey) {
      completion(hit, nil)
      return
    }

    // Handle `data:` and `file://` URIs off main thread.
    if uri.hasPrefix("data:") {
      decodeQueue.async { [weak self] in
        guard let url = URL(string: uri), let data = try? Data(contentsOf: url),
              let img = Self.downsample(data: data, maxPixel: targetMaxPixel) else {
          DispatchQueue.main.async { completion(nil, "Failed to decode data URI") }
          return
        }
        if allowMem { self?.storeInMemory(img, forKey: memKey) }
        DispatchQueue.main.async { completion(img, nil) }
      }
      return
    }

    if uri.hasPrefix("file://") || uri.hasPrefix("/") {
      decodeQueue.async { [weak self] in
        let fileUrl = uri.hasPrefix("file://") ? URL(string: uri) : URL(fileURLWithPath: uri)
        guard let fileUrl, let data = try? Data(contentsOf: fileUrl),
              let img = Self.downsample(data: data, maxPixel: targetMaxPixel) else {
          DispatchQueue.main.async { completion(nil, "Failed to load local image") }
          return
        }
        if allowMem { self?.storeInMemory(img, forKey: memKey) }
        DispatchQueue.main.async { completion(img, nil) }
      }
      return
    }

    guard let url = URL(string: uri) else {
      completion(nil, "Invalid image URL")
      return
    }

    let diskFile = diskPath(forKey: baseKey)
    decodeQueue.async { [weak self] in
      guard let self else { return }
      if allowDisk, let diskData = try? Data(contentsOf: diskFile),
         let img = Self.downsample(data: diskData, maxPixel: targetMaxPixel) {
        if allowMem { self.storeInMemory(img, forKey: memKey) }
        DispatchQueue.main.async { completion(img, nil) }
        return
      }

      var req = URLRequest(url: url)
      if let headers {
        var idx = 0
        while idx + 1 < headers.count {
          req.setValue(headers[idx + 1], forHTTPHeaderField: headers[idx])
          idx += 2
        }
      }
      self.session.dataTask(with: req) { [weak self] data, _, err in
        guard let self else { return }
        if let err {
          DispatchQueue.main.async { completion(nil, err.localizedDescription) }
          return
        }
        guard let data, !data.isEmpty,
              let img = Self.downsample(data: data, maxPixel: targetMaxPixel) else {
          DispatchQueue.main.async { completion(nil, "Failed to decode image bytes") }
          return
        }
        if allowDisk {
          self.decodeQueue.async { [diskDir = self.diskDir] in
            if !FileManager.default.fileExists(atPath: diskDir.path) {
              try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
            }
            try? data.write(to: diskFile, options: .atomic)
          }
        }
        if allowMem { self.storeInMemory(img, forKey: memKey) }
        DispatchQueue.main.async { completion(img, nil) }
      }.resume()
    }
  }

  private func diskPath(forKey key: String) -> URL {
    let digest = SHA256.hash(data: Data(key.utf8))
    let hex = digest.map { String(format: "%02x", $0) }.joined()
    return diskDir.appendingPathComponent(hex)
  }

  private func storeInMemory(_ img: UIImage, forKey key: NSString) {
    let pxW = Int(img.size.width * img.scale)
    let pxH = Int(img.size.height * img.scale)
    let cost = max(1, pxW * pxH * 4)
    memoryCache.setObject(img, forKey: key, cost: cost)
  }

  /// Exact-pixel `CGImageSource` thumbnail decode (avoids decoding 4K photos into full-size bitmaps).
  private static func downsample(data: Data, maxPixel: Int) -> UIImage? {
    let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let src = CGImageSourceCreateWithData(data as CFData, sourceOpts as CFDictionary) else {
      return nil
    }
    if maxPixel > 0 {
      let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixel,
      ]
      if let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
        return UIImage(cgImage: cg)
      }
    }
    let fullOpts: [CFString: Any] = [kCGImageSourceShouldCacheImmediately: true]
    guard let cg = CGImageSourceCreateImageAtIndex(src, 0, fullOpts as CFDictionary) else {
      return nil
    }
    return UIImage(cgImage: cg)
  }
}

/// Direct Engine image view (`Kind::kImage`).
public final class DirectImageView: UIImageView, DirectNodeView {
  public let directState: DirectNodeState

  private var currentUri: String?
  private var currentHeaders: [String]?
  private var currentCacheKey: String?
  private var currentCachePolicy: Int32 = 0
  private var currentRecyclingKey: String?
  private var currentTintArgb: Int32?
  private var currentTransitionMs: Int32 = 0
  private var currentSourceW: CGFloat = 0
  private var currentSourceH: CGFloat = 0
  private var deferredLayoutLoad = false
  private var loadGeneration: UInt64 = 0

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .image)
    super.init(frame: .zero)
    clipsToBounds = true
    contentMode = .scaleAspectFill
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) {
    fatalError("DirectImageView does not support NSCoder")
  }

  public func applyImageProps(from props: DirectPropSet) {
    let v = props.views
    contentMode = contentModeFromCode(v.resizeMode)
    currentTransitionMs = v.imageTransitionMs

    if v.hasTint {
      currentTintArgb = v.tint
      tintColor = uiColorFromArgb(v.tint)
      if let img = image, img.renderingMode != .alwaysTemplate {
        image = img.withRenderingMode(.alwaysTemplate)
      }
    } else {
      currentTintArgb = nil
      if let img = image, img.renderingMode != .alwaysOriginal {
        image = img.withRenderingMode(.alwaysOriginal)
      }
    }

    var didClearForRecycle = false
    if v.imageRecyclingKey != currentRecyclingKey {
      currentRecyclingKey = v.imageRecyclingKey
      if v.imageRecyclingKey != nil {
        image = nil
        didClearForRecycle = true
      }
    }

    let nextUri = v.imageUri
    if !didClearForRecycle &&
       nextUri == currentUri &&
       v.headers == currentHeaders &&
       v.imageCacheKey == currentCacheKey &&
       v.imageCachePolicy == currentCachePolicy {
      return
    }
    currentUri = nextUri
    currentHeaders = v.headers
    currentCacheKey = v.imageCacheKey
    currentCachePolicy = v.imageCachePolicy
    currentSourceW = CGFloat(v.imageWidth)
    currentSourceH = CGFloat(v.imageHeight)
    deferredLayoutLoad = false
    loadGeneration &+= 1

    guard let uri = nextUri, !uri.isEmpty else {
      image = nil
      return
    }

    // Defer remote decode until OP_UPDATE_LAYOUT supplies real bounds so we downsample instead of decoding full-res bitmaps.
    let knownDimPt = max(directState.width, directState.height, currentSourceW, currentSourceH)
    if knownDimPt <= 0 && (uri.hasPrefix("http://") || uri.hasPrefix("https://")) {
      deferredLayoutLoad = true
      return
    }
    startImageLoad(uri: uri, gen: loadGeneration)
  }

  public func directDidUpdateLayout() {
    if deferredLayoutLoad, let uri = currentUri, !uri.isEmpty,
       max(directState.width, directState.height) > 0 {
      deferredLayoutLoad = false
      startImageLoad(uri: uri, gen: loadGeneration)
    }
  }

  private func startImageLoad(uri: String, gen: UInt64) {
    let tag = directState.tag
    SvelteDirectBridge.dispatchImageEvent(forTag: tag, kind: 0, width: 0, height: 0, stringPayload: nil)

    let scale = max(1.0, window?.screen.scale ?? UIScreen.main.scale)
    let maxDimPt = max(directState.width, directState.height, currentSourceW, currentSourceH)
    let maxPx = maxDimPt > 0 ? Int(ceil(maxDimPt * scale)) : 0

    DirectImageCache.shared.load(
      uri: uri,
      targetMaxPixel: maxPx,
      headers: currentHeaders,
      cacheKey: currentCacheKey,
      cachePolicy: currentCachePolicy
    ) { [weak self] loaded, errorMessage in
      guard let self, self.loadGeneration == gen else { return }
      if let loaded {
        let finalImage = self.currentTintArgb != nil
          ? loaded.withRenderingMode(.alwaysTemplate)
          : loaded.withRenderingMode(.alwaysOriginal)
        if self.currentTransitionMs > 0 {
          UIView.transition(
            with: self,
            duration: Double(self.currentTransitionMs) / 1000.0,
            options: .transitionCrossDissolve
          ) {
            self.image = finalImage
          }
        } else {
          self.image = finalImage
        }
        SvelteDirectBridge.dispatchImageEvent(
          forTag: tag,
          kind: 1,
          width: Float(loaded.size.width),
          height: Float(loaded.size.height),
          stringPayload: uri
        )
      } else {
        SvelteDirectBridge.dispatchImageEvent(
          forTag: tag,
          kind: 2,
          width: 0,
          height: 0,
          stringPayload: errorMessage ?? "Image load failed"
        )
      }
      SvelteDirectBridge.dispatchImageEvent(forTag: tag, kind: 3, width: 0, height: 0, stringPayload: nil)
    }
  }

  public func directWillUnmount() {
    loadGeneration &+= 1
  }

  public func prepareForDirectPoolReuse() {
    loadGeneration &+= 1
    image = nil
    tintColor = nil
    currentUri = nil
    currentHeaders = nil
    currentCacheKey = nil
    currentCachePolicy = 0
    currentRecyclingKey = nil
    currentTintArgb = nil
    currentTransitionMs = 0
    currentSourceW = 0
    currentSourceH = 0
    deferredLayoutLoad = false
    DirectStyleApplier.resetBaseViewForPoolReuse(self)
    clipsToBounds = true
    contentMode = .scaleAspectFill
    isUserInteractionEnabled = false
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }

  private func contentModeFromCode(_ code: Int32) -> UIView.ContentMode {
    switch code {
    case 1: return .scaleAspectFit    // contain
    case 2: return .scaleToFill       // stretch
    case 3: return .center            // center
    default: return .scaleAspectFill  // cover
    }
  }
}

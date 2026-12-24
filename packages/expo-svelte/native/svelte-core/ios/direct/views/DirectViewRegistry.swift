import UIKit

/// Zero-Fabric Direct Native View SPI (`DirectKind.directPlugin = 23`).
/// Law 4: ZERO React, Fabric, or Folly imports.
public protocol DirectPluginViewFactory: AnyObject {
  func createView() -> UIView
  func applyProps(to view: UIView, ints: [Int32], floats: [Float], strings: [String])
  func applyLayout(to view: UIView, size: CGSize)
  func onVisibilityChanged(view: UIView, visibility: DirectVisibility)
  func onDestroy(view: UIView)
}

public extension DirectPluginViewFactory {
  func applyLayout(to view: UIView, size: CGSize) {}
  func onVisibilityChanged(view: UIView, visibility: DirectVisibility) {}
  func onDestroy(view: UIView) {}
}

public final class DirectViewRegistry {
  public static let shared = DirectViewRegistry()
  private let lock = NSLock()
  private var factories: [String: DirectPluginViewFactory] = [:]

  public func register(typeId: String, factory: DirectPluginViewFactory) {
    guard !typeId.isEmpty else { return }
    lock.lock()
    factories[typeId] = factory
    lock.unlock()
  }

  public func unregister(typeId: String) {
    lock.lock()
    factories.removeValue(forKey: typeId)
    lock.unlock()
  }

  public func factory(for typeId: String) -> DirectPluginViewFactory? {
    lock.lock()
    let f = factories[typeId]
    lock.unlock()
    return f
  }
}

public final class DirectPluginHostView: UIView, DirectNodeView {
  public let directState: DirectNodeState
  private var activeType: String?
  private var activeFactory: DirectPluginViewFactory?
  private var pluginView: UIView?
  private var lastVisibility: DirectVisibility = .visible

  public init(tag: Int32, kind: DirectKind = .directPlugin) {
    self.directState = DirectNodeState(tag: tag, kind: kind)
    super.init(frame: .zero)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  public func directWillUnmount() {
    onDestroy()
  }

  public func applyPluginProps(typeId: String?, ints: [Int32], floats: [Float], strings: [String]) {
    let wanted = (typeId?.isEmpty == false) ? typeId : nil
    if wanted != activeType || (wanted != nil && pluginView == nil) {
      teardownPluginView()
      activeType = nil
      if let wanted, let factory = DirectViewRegistry.shared.factory(for: wanted) {
        let child = factory.createView()
        activeType = wanted
        activeFactory = factory
        pluginView = child
        addSubview(child)
        child.frame = bounds
        factory.applyLayout(to: child, size: bounds.size)
        if lastVisibility != .visible {
          factory.onVisibilityChanged(view: child, visibility: lastVisibility)
        }
      }
    }
    if let v = pluginView {
      activeFactory?.applyProps(to: v, ints: ints, floats: floats, strings: strings)
    }
  }

  public func notifyVisibility(_ visibility: DirectVisibility) {
    lastVisibility = visibility
    if let v = pluginView {
      activeFactory?.onVisibilityChanged(view: v, visibility: visibility)
    }
  }

  public func onDestroy() {
    teardownPluginView()
    activeType = nil
    lastVisibility = .visible
  }

  private func teardownPluginView() {
    if let v = pluginView {
      activeFactory?.onDestroy(view: v)
      v.removeFromSuperview()
    }
    pluginView = nil
    activeFactory = nil
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    if let v = pluginView {
      v.frame = bounds
      activeFactory?.applyLayout(to: v, size: bounds.size)
    }
  }
}

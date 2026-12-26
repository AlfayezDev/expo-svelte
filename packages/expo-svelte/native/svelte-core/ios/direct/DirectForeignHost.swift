import UIKit

/// Moves the views React Native mounts for `@expo-svelte/foreign` into the engine's `.foreign` frames (parity with Android `ForeignViews`).
///
/// React Native mounts each view into a hidden holder at the root of its surface. A run loop observer, active only while a slot waits,
/// moves the view into its frame before the pass that mounted it draws. `release` gives it back before React Native unmounts it, which
/// expects it in the holder. Main thread only.
final class DirectForeignHost {
  private struct Slot {
    let rootTag: Int
    weak var content: UIView?
    weak var holder: UIView?
  }

  /// Finds a view React Native mounted, by its React tag.
  var resolve: ((Int) -> UIView?)?

  private unowned let rootView: UIView
  private let frameFor: (Int32) -> DirectNodeView?
  private var slots: [Int32: Slot] = [:]
  private var observer: CFRunLoopObserver?

  init(rootView: UIView, frameFor: @escaping (Int32) -> DirectNodeView?) {
    self.rootView = rootView
    self.frameFor = frameFor
  }

  func bind(slotTag: Int32, rootTag: Int) {
    slots[slotTag] = Slot(rootTag: rootTag)
    guard observer == nil else { return }
    observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { [weak self] _, _ in
      self?.adoptMounted()
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
  }

  func release(slotTag: Int32) {
    guard let slot = slots.removeValue(forKey: slotTag), let content = slot.content else { return }
    slot.holder?.insertSubview(content, at: 0)
  }

  func clear() {
    for slotTag in Array(slots.keys) { release(slotTag: slotTag) }
    stopObserving()
  }

  private func adoptMounted() {
    var waiting = false
    for (slotTag, slot) in slots where slot.content == nil {
      guard let frame = frameFor(slotTag), let content = resolve?(slot.rootTag), let holder = content.superview else {
        waiting = true
        continue
      }
      passTouchesThroughSurface(of: holder)
      frame.directChildContainer.addSubview(content)
      slots[slotTag]?.content = content
      slots[slotTag]?.holder = holder
    }
    if !waiting { stopObserving() }
  }

  /// React Native puts its surface above the engine's root view once it mounts something. All it holds are the hidden holders.
  private func passTouchesThroughSurface(of holder: UIView) {
    guard rootView.superview != nil else { return }
    var surface = holder
    while let parent = surface.superview, !rootView.isDescendant(of: parent) { surface = parent }
    surface.isUserInteractionEnabled = false
  }

  private func stopObserving() {
    if let observer { CFRunLoopObserverInvalidate(observer) }
    observer = nil
  }
}

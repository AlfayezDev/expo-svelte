import ExpoModulesCore
import UIKit

/// AppDelegate subscriber that mounts `DirectMountingManager.shared.rootView` into the app's root
/// container before the first JavaScript frame runs, ensuring `DirectRootView` observes exact initial
/// screen bounds, scale, Dynamic Type, and RTL traits at frame 0 with zero Fabric view hierarchy.
public final class SvelteDirectAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func customizeRootView(_ rootView: UIView) {
    DispatchQueue.main.async {
      DirectMountingManager.shared.attach(to: rootView, surfaceId: 1)
    }
  }
}

import ExpoModulesCore
import UIKit

/// A view that blurs what is behind it, by `intensity` (0 to 100: 0 is no blur, 100 the whole effect) in the style named by `tint`, and shows its
/// children above the blur. The blur is a `UIVisualEffectView` that is the view's first subview, as large as the view, which takes no touches and is
/// not in the accessibility tree; it takes the corner radius of the view's layer, so a view with rounded corners blurs inside them (a style with
/// differing radii clips the blur only with `overflow: hidden`, which clips what is inside the view whatever its shape).
///
/// Fabric mounts a child at the index it has among the view's children, which counts from 0; the blur takes subview 0 and the children follow it,
/// so mounting and unmounting add one to the index (React Native checks the index it is given against the subviews at unmount).
public final class SvelteBlurView: ExpoView {
  private let effectView: UIVisualEffectView
  private let driver: SvelteBlurEffectDriver
  private var layerObservations: [NSKeyValueObservation] = []

  public required init(appContext: AppContext? = nil) {
    let effectView = UIVisualEffectView(effect: nil)
    self.effectView = effectView
    self.driver = SvelteBlurEffectDriver(
      effectView: effectView, intensity: SvelteBlurDefaults.intensity, style: SvelteBlurTint.style(named: SvelteBlurDefaults.tint))
    super.init(appContext: appContext)
    effectView.isUserInteractionEnabled = false
    effectView.isAccessibilityElement = false
    effectView.accessibilityElementsHidden = true
    effectView.clipsToBounds = true
    effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    effectView.frame = bounds
    addSubview(effectView)
    // React Native sets the layer's corner radius when the style changes, which does not always lay the view out again.
    layerObservations = [
      layer.observe(\.cornerRadius) { [weak self] _, _ in self?.followCornerRadius() },
      layer.observe(\.cornerCurve) { [weak self] _, _ in self?.followCornerRadius() },
    ]
    followCornerRadius()
  }

  func setIntensity(_ value: Double) { driver.setIntensity(value) }

  func setTint(_ name: String) { driver.setStyle(SvelteBlurTint.style(named: name)) }

  /// One place later than Fabric's index: the blur is subview 0, wherever React Native keeps the view's children (the view itself, or the container
  /// it moves its subviews into when the style asks, the blur with them).
  private var childOffset: Int { effectView.superview == nil ? 0 : 1 }

  public override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    super.mountChildComponentView(childComponentView, index: index + childOffset)
  }

  public override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    super.unmountChildComponentView(childComponentView, index: index + childOffset)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard let parent = effectView.superview else { return }
    // Nothing but this class puts a view in front of the blur; this keeps it below whatever got in.
    if parent.subviews.first !== effectView { parent.sendSubviewToBack(effectView) }
    effectView.frame = parent.bounds
    followCornerRadius()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { driver.detach() } else { driver.attach() }
  }

  // The system effects ("default", the materials) resolve to light or dark when they are drawn; one scrubbed to part of its strength does not follow a
  // change of appearance, so it is made again.
  public override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if previousTraitCollection?.hasDifferentColorAppearance(comparedTo: traitCollection) ?? false { driver.rebuild() }
  }

  private func followCornerRadius() {
    let source = layer
    let target = effectView.layer
    if target.cornerRadius != source.cornerRadius { target.cornerRadius = source.cornerRadius }
    if target.cornerCurve != source.cornerCurve { target.cornerCurve = source.cornerCurve }
  }
}

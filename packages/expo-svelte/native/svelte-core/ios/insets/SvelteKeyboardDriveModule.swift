import ExpoModulesCore
import UIKit

/// Frame-synchronized UI-thread keyboard follower on iOS (parity with Android `KeyboardDrive`).
/// Syncs sticky follower `UIView` transforms directly to `UIKeyboardWillChangeFrameNotification`'s
/// exact animation duration & curve on UIKit's main thread — replacing JS `withTiming(250ms)` guesses.
public final class SvelteKeyboardDriveModule: Module {
  private var drive: IOSKeyboardDrive?

  public func definition() -> ModuleDefinition {
    Name("SvelteKeyboardDrive")
    Events("endVisible")

    OnCreate {
      DispatchQueue.main.async {
        let instance = IOSKeyboardDrive()
        instance.start()
        self.drive = instance
      }
    }

    Function("keyboardDrive") { (tag: Int, name: String, args: [Any]) -> Bool in
      if tag < 0 { return true }
      DispatchQueue.main.async {
        self.drive?.command(tag: tag, name: name, args: args)
      }
      return true
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.drive?.stop()
        self.drive = nil
      }
    }
  }
}

private final class IOSKeyboardDrive {
  struct Sticky {
    var closed: CGFloat
    var opened: CGFloat
    var enabled: Bool
  }

  private var stickies: [Int: Sticky] = [:]
  private var observers: [NSObjectProtocol] = []
  private var currentHeight: CGFloat = 0

  private var keyWindow: UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
  }

  func start() {
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in
      self?.handleKeyboard(note)
    })
    observers.append(center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] note in
      self?.handleKeyboard(note, hiding: true)
    })
  }

  func stop() {
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers.removeAll()
    stickies.removeAll()
  }

  func command(tag: Int, name: String, args: [Any]) {
    func cg(_ i: Int, _ def: CGFloat = 0) -> CGFloat {
      i < args.count ? CGFloat((args[i] as? NSNumber)?.doubleValue ?? Double(def)) : def
    }
    func flag(_ i: Int, _ def: Bool = true) -> Bool {
      i < args.count ? ((args[i] as? Bool) ?? def) : def
    }
    switch name {
    case "follow":
      let s = Sticky(closed: cg(0), opened: cg(1), enabled: flag(2))
      stickies[tag] = s
      applySticky(tag: tag, sticky: s, height: currentHeight)
    case "release":
      stickies.removeValue(forKey: tag)
      if let view = SvelteVisualApplier.shared.findView(tag: tag) {
        view.transform = .identity
      }
    default:
      break
    }
  }

  private func handleKeyboard(_ note: Notification, hiding: Bool = false) {
    guard let window = keyWindow else { return }
    let endFrame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .zero
    let covered = window.convert(endFrame, from: window.screen.coordinateSpace)
    let height: CGFloat = hiding || endFrame.isEmpty ? 0 : max(0, window.bounds.maxY - covered.minY)
    currentHeight = height
    guard !stickies.isEmpty else { return }
    let duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
    let curveRaw = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue ?? 7
    let options = UIView.AnimationOptions(rawValue: (curveRaw << 16) | UIView.AnimationOptions.beginFromCurrentState.rawValue)
    UIView.animate(withDuration: duration, delay: 0, options: options) {
      for (tag, sticky) in self.stickies {
        self.applySticky(tag: tag, sticky: sticky, height: height)
      }
    }
  }

  private func applySticky(tag: Int, sticky: Sticky, height: CGFloat) {
    guard let view = SvelteVisualApplier.shared.findView(tag: tag) else { return }
    if !sticky.enabled {
      view.transform = .identity
      return
    }
    let y = height > 0 ? -(height - sticky.opened) : sticky.closed
    view.transform = CGAffineTransform(translationX: 0, y: y)
  }
}

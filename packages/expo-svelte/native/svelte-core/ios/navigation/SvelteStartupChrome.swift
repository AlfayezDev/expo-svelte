import ExpoModulesCore
import UIKit

/// Pure deterministic parser for the persisted `svelte.startupChrome` manifest (matching Android `StartupChromeRules.kt`).
public enum SvelteStartupChromeRules {
  public static let manifestVersion = 1
  public static let maxPayloadBytes = 4096
  public static let maxLines = 64
  public static let maxTitleChars = 80
  public static let maxTabs = 8
  public static let maxBarPt = 160
  public static let maxPlaceholders = 16
  public static let maxCoordPt = 2000
  public static let maxRadiusPt = 100
  public static let anchorTop = 0
  public static let anchorBottom = 1

  public struct Placeholder {
    public let anchor: Int
    public let xPt: Int
    public let yPt: Int
    public let widthPt: Int
    public let heightPt: Int
    public let radiusPt: Int
    public let color: Int32
  }

  public struct Spec {
    public let bgColor: Int32
    public let headerBg: Int32
    public let headerTextColor: Int32
    public let headerBorderColor: Int32
    public let headerHeightPt: Int
    public let headerTitle: String
    public let tabBg: Int32
    public let tabBorderColor: Int32
    public let tabActiveColor: Int32
    public let tabInactiveColor: Int32
    public let tabCount: Int
    public let activeTab: Int
    public let tabHeightPt: Int
    public let isRtl: Bool
    public let placeholders: [Placeholder]
  }

  public static func parse(_ raw: String?) -> Spec? {
    guard let raw = raw, !raw.isEmpty, raw.utf8.count <= maxPayloadBytes else { return nil }
    var version = -1
    var bgColor: Int32 = 0
    var headerBg: Int32 = 0
    var headerTextColor: Int32 = 0
    var headerBorderColor: Int32 = 0
    var headerHeightPt = 0
    var headerTitle = ""
    var tabBg: Int32 = 0
    var tabBorderColor: Int32 = 0
    var tabActiveColor: Int32 = 0
    var tabInactiveColor: Int32 = 0
    var tabCount = 0
    var activeTab = 0
    var tabHeightPt = 0
    var isRtl = false
    var placeholders: [Placeholder] = []

    var lines = 0
    for line in raw.split(separator: "\n", omittingEmptySubsequences: false) {
      if lines >= maxLines { break }
      lines += 1
      guard let eq = line.firstIndex(of: "=") else { continue }
      let key = line[..<eq]
      let val = String(line[line.index(after: eq)...])
      switch key {
      case "v": guard let v = Int(val) else { return nil }; version = v
      case "bg": guard let v = Int32(val) else { return nil }; bgColor = v
      case "hbg": guard let v = Int32(val) else { return nil }; headerBg = v
      case "hfg": guard let v = Int32(val) else { return nil }; headerTextColor = v
      case "hb": guard let v = Int32(val) else { return nil }; headerBorderColor = v
      case "hh": guard let v = Int(val) else { return nil }; headerHeightPt = min(maxBarPt, max(0, v))
      case "ht": headerTitle = String(val.filter { $0 != "\r" && $0 != "\n" && $0 != "\0" }.prefix(maxTitleChars))
      case "tbg": guard let v = Int32(val) else { return nil }; tabBg = v
      case "tb": guard let v = Int32(val) else { return nil }; tabBorderColor = v
      case "tac": guard let v = Int32(val) else { return nil }; tabActiveColor = v
      case "tic": guard let v = Int32(val) else { return nil }; tabInactiveColor = v
      case "tc": guard let v = Int(val) else { return nil }; tabCount = min(maxTabs, max(0, v))
      case "ta": guard let v = Int(val) else { return nil }; activeTab = v
      case "th": guard let v = Int(val) else { return nil }; tabHeightPt = min(maxBarPt, max(0, v))
      case "rtl": isRtl = val == "1"
      case "pr":
        if placeholders.count < maxPlaceholders {
          guard let p = parsePlaceholder(val) else { return nil }
          placeholders.append(p)
        }
      default:
        break
      }
    }
    guard version == manifestVersion else { return nil }
    let bgAlpha = UInt32(bitPattern: bgColor) >> 24
    if bgAlpha == 0 && headerHeightPt == 0 && tabCount == 0 && placeholders.isEmpty { return nil }
    let clampedActive = tabCount > 0 ? min(tabCount - 1, max(0, activeTab)) : 0
    return Spec(
      bgColor: bgColor,
      headerBg: headerBg,
      headerTextColor: headerTextColor,
      headerBorderColor: headerBorderColor,
      headerHeightPt: headerHeightPt,
      headerTitle: headerTitle,
      tabBg: tabBg,
      tabBorderColor: tabBorderColor,
      tabActiveColor: tabActiveColor,
      tabInactiveColor: tabInactiveColor,
      tabCount: tabCount,
      activeTab: clampedActive,
      tabHeightPt: tabHeightPt,
      isRtl: isRtl,
      placeholders: placeholders
    )
  }

  private static func parsePlaceholder(_ raw: String) -> Placeholder? {
    let parts = raw.split(separator: ",", omittingEmptySubsequences: false)
    guard parts.count == 7,
          let anchor = Int(parts[0]), (anchor == anchorTop || anchor == anchorBottom),
          let x = Int(parts[1]), let y = Int(parts[2]),
          let w = Int(parts[3]), let h = Int(parts[4]),
          let r = Int(parts[5]), let color = Int32(parts[6]) else {
      return nil
    }
    let cw = min(maxCoordPt, max(0, w))
    let ch = min(maxCoordPt, max(0, h))
    let alpha = UInt32(bitPattern: color) >> 24
    guard cw > 0, ch > 0, alpha != 0 else { return nil }
    return Placeholder(
      anchor: anchor,
      xPt: min(maxCoordPt, max(0, x)),
      yPt: min(maxCoordPt, max(0, y)),
      widthPt: cw,
      heightPt: ch,
      radiusPt: min(maxRadiusPt, max(0, r)),
      color: color
    )
  }
}

/// Native frame-0 startup chrome overlay rendered onto the key window before Hermes boots,
/// dismissed atomically after the first Fabric commit (with a 3 s fail-safe auto-dismiss).
public final class SvelteStartupChromeOverlay {
  public static let shared = SvelteStartupChromeOverlay()
  static let defaultsKey = "svelte.startupChrome"
  private static let failsafeSec: TimeInterval = 3.0

  private weak var overlayView: UIView?
  private var dismissed = false
  private var failsafeWork: DispatchWorkItem?
  private var sceneObserver: NSObjectProtocol?

  public func attachIfNeeded() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self, !self.dismissed, self.overlayView == nil else { return }
      let raw = UserDefaults.standard.string(forKey: Self.defaultsKey)
      guard let spec = SvelteStartupChromeRules.parse(raw) else { return }
      if let window = self.findKeyWindow() {
        self.install(spec: spec, in: window)
        return
      }
      // Under SceneDelegate (`UIScene`), the window connects right after `didFinishLaunching`: retry on
      // scene activation and on the next runloop turn so attachment is deterministic.
      if self.sceneObserver == nil {
        self.sceneObserver = NotificationCenter.default.addObserver(
          forName: UIScene.didActivateNotification,
          object: nil,
          queue: .main
        ) { [weak self] _ in
          guard let self = self, !self.dismissed, self.overlayView == nil, let window = self.findKeyWindow() else { return }
          self.clearSceneObserver()
          self.install(spec: spec, in: window)
        }
      }
      DispatchQueue.main.async { [weak self] in
        guard let self = self, !self.dismissed, self.overlayView == nil, let window = self.findKeyWindow() else { return }
        self.clearSceneObserver()
        self.install(spec: spec, in: window)
      }
    }
  }

  public func dismiss() {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      self.dismissed = true
      self.clearSceneObserver()
      self.failsafeWork?.cancel()
      self.failsafeWork = nil
      self.overlayView?.removeFromSuperview()
      self.overlayView = nil
    }
  }

  private func clearSceneObserver() {
    if let token = sceneObserver {
      NotificationCenter.default.removeObserver(token)
      sceneObserver = nil
    }
  }

  private func install(spec: SvelteStartupChromeRules.Spec, in window: UIWindow) {
    let shell = StartupChromeShellView(frame: window.bounds, spec: spec)
    shell.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    window.addSubview(shell)
    overlayView = shell

    let work = DispatchWorkItem { [weak self] in self?.dismiss() }
    failsafeWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.failsafeSec, execute: work)
  }

  private func findKeyWindow() -> UIWindow? {
    for scene in UIApplication.shared.connectedScenes {
      if let ws = scene as? UIWindowScene {
        if let key = ws.windows.first(where: { $0.isKeyWindow }) { return key }
        if let first = ws.windows.first { return first }
      }
    }
    return nil
  }
}

private final class StartupChromeShellView: UIView {
  private let spec: SvelteStartupChromeRules.Spec
  private var headerView: UIView?
  private var headerDivider: UIView?
  private var titleLabel: UILabel?
  private var tabView: UIView?
  private var tabDivider: UIView?
  private var tabPills: [UIView] = []
  private var placeholderViews: [(UIView, SvelteStartupChromeRules.Placeholder)] = []

  init(frame: CGRect, spec: SvelteStartupChromeRules.Spec) {
    self.spec = spec
    super.init(frame: frame)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    semanticContentAttribute = spec.isRtl ? .forceRightToLeft : .forceLeftToRight
    if let bg = Self.uiColor(spec.bgColor) { backgroundColor = bg }

    if spec.headerHeightPt > 0 {
      let header = UIView()
      header.backgroundColor = Self.uiColor(spec.headerBg) ?? .clear
      addSubview(header)
      headerView = header

      if !spec.headerTitle.isEmpty {
        let label = UILabel()
        label.text = spec.headerTitle
        label.font = .boldSystemFont(ofSize: 18)
        label.textColor = Self.uiColor(spec.headerTextColor) ?? .label
        label.textAlignment = spec.isRtl ? .right : .left
        header.addSubview(label)
        titleLabel = label
      }
      if let bc = Self.uiColor(spec.headerBorderColor) {
        let div = UIView()
        div.backgroundColor = bc
        header.addSubview(div)
        headerDivider = div
      }
    }

    if spec.tabCount > 0 && spec.tabHeightPt > 0 {
      let tabs = UIView()
      tabs.backgroundColor = Self.uiColor(spec.tabBg) ?? .clear
      addSubview(tabs)
      tabView = tabs

      if let bc = Self.uiColor(spec.tabBorderColor) {
        let div = UIView()
        div.backgroundColor = bc
        tabs.addSubview(div)
        tabDivider = div
      }
      let activeCol = Self.uiColor(spec.tabActiveColor) ?? UIColor.white.withAlphaComponent(0.35)
      let inactiveCol = Self.uiColor(spec.tabInactiveColor) ?? UIColor.gray.withAlphaComponent(0.2)
      for i in 0..<spec.tabCount {
        let pill = UIView()
        pill.backgroundColor = i == spec.activeTab ? activeCol : inactiveCol
        pill.layer.cornerRadius = 12
        tabs.addSubview(pill)
        tabPills.append(pill)
      }
    }

    for p in spec.placeholders {
      let block = UIView()
      block.backgroundColor = Self.uiColor(p.color) ?? .clear
      if p.radiusPt > 0 { block.layer.cornerRadius = CGFloat(p.radiusPt) }
      addSubview(block)
      placeholderViews.append((block, p))
    }
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

  override func layoutSubviews() {
    super.layoutSubviews()
    let insets = safeAreaInsets
    let w = bounds.width
    let h = bounds.height
    let hairline = 1.0 / max(1.0, UIScreen.main.scale)

    if let header = headerView {
      let hh = insets.top + CGFloat(spec.headerHeightPt)
      header.frame = CGRect(x: 0, y: 0, width: w, height: hh)
      if let label = titleLabel {
        label.frame = CGRect(x: 16, y: hh - 34, width: max(0, w - 32), height: 24)
      }
      headerDivider?.frame = CGRect(x: 0, y: hh - hairline, width: w, height: hairline)
    }

    if let tabs = tabView {
      let th = insets.bottom + CGFloat(spec.tabHeightPt)
      tabs.frame = CGRect(x: 0, y: h - th, width: w, height: th)
      tabDivider?.frame = CGRect(x: 0, y: 0, width: w, height: hairline)
      let count = max(1, tabPills.count)
      let slotW = w / CGFloat(count)
      let barH = CGFloat(spec.tabHeightPt)
      for (i, pill) in tabPills.enumerated() {
        let visualIdx = spec.isRtl ? (count - 1 - i) : i
        let active = i == spec.activeTab
        let pw: CGFloat = active ? 40 : 24
        let ph: CGFloat = active ? 24 : 20
        let cx = slotW * (CGFloat(visualIdx) + 0.5)
        pill.frame = CGRect(x: cx - pw / 2, y: (barH - ph) / 2, width: pw, height: ph)
      }
    }

    for (block, p) in placeholderViews {
      let bw = CGFloat(p.widthPt)
      let bh = CGFloat(p.heightPt)
      let bx = spec.isRtl ? max(0, w - CGFloat(p.xPt) - bw) : CGFloat(p.xPt)
      let by: CGFloat
      if p.anchor == SvelteStartupChromeRules.anchorBottom {
        by = h - insets.bottom - CGFloat(spec.tabHeightPt) - CGFloat(p.yPt) - bh
      } else {
        by = insets.top + CGFloat(spec.headerHeightPt) + CGFloat(p.yPt)
      }
      block.frame = CGRect(x: bx, y: by, width: bw, height: bh)
    }
  }

  private static func uiColor(_ argb: Int32) -> UIColor? {
    let u = UInt32(bitPattern: argb)
    let a = CGFloat((u >> 24) & 0xFF) / 255.0
    if a == 0 { return nil }
    let r = CGFloat((u >> 16) & 0xFF) / 255.0
    let g = CGFloat((u >> 8) & 0xFF) / 255.0
    let b = CGFloat(u & 0xFF) / 255.0
    return UIColor(red: r, green: g, blue: b, alpha: a)
  }
}

/// AppDelegate subscriber that paints persisted frame-0 startup chrome before JS boots on iOS.
public final class SvelteStartupChromeSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    SvelteStartupChromeOverlay.shared.attachIfNeeded()
    return true
  }
}

import Foundation

/// Pure-Swift rules for UI-thread `CALayer` visual batches and frame-0 interactive overrides on iOS.
/// Mirrors Android's `AnimatedWire.kt` and `InteractiveVisualRules.kt` record IDs and bounds exactly.
public enum SvelteVisualRules {
  public static let bufferInts = 4096
  public static let recBackground: Int32 = 1
  public static let recOpacity: Int32 = 2
  public static let recRadius: Int32 = 3
  public static let recBorderColor: Int32 = 5
  public static let recTransform: Int32 = 6
  public static let recZIndex: Int32 = 9
  public static let recTextColor: Int32 = 28

  public static let maskBg: UInt32 = 1 << 0
  public static let maskOpacity: UInt32 = 1 << 1
  public static let maskRadius: UInt32 = 1 << 2
  public static let maskBorderColor: UInt32 = 1 << 3
  public static let maskTransform: UInt32 = 1 << 4
  public static let maskZIndex: UInt32 = 1 << 5
  public static let maskTextColor: UInt32 = 1 << 6

  /// Number of int32 payload words following `recordId`, or -1 for unknown record ids.
  public static func recordSize(_ id: Int32) -> Int {
    switch id {
    case recBackground, recOpacity, recBorderColor, recTextColor: return 1
    case recZIndex: return 2
    case recRadius: return 4
    case recTransform: return 5
    default: return -1
    }
  }

  /// Decodes ARGB int32 into normalized `(r, g, b, a)` components in `[0, 1]`.
  public static func argbComponents(_ color: Int32) -> (r: Double, g: Double, b: Double, a: Double) {
    let u = UInt32(bitPattern: color)
    let a = Double((u >> 24) & 0xFF) / 255.0
    let r = Double((u >> 16) & 0xFF) / 255.0
    let g = Double((u >> 8) & 0xFF) / 255.0
    let b = Double(u & 0xFF) / 255.0
    return (r, g, b, a)
  }

  public static func floatFromBits(_ bits: Int32) -> Float {
    return Float(bitPattern: UInt32(bitPattern: bits))
  }

  /// Active state selector matching `InteractiveVisualRules.activeState`:
  /// 0 = idle, 1 = active, 2 = focus, 3 = focus+active.
  public static func activeState(pressed: Bool, focused: Bool, disabled: Bool, hasActive: Bool, hasFocus: Bool) -> Int {
    if disabled { return 0 }
    let a = pressed && hasActive
    let f = focused && hasFocus
    if a && f { return 3 }
    if f { return 2 }
    if a { return 1 }
    return 0
  }
}

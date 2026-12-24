import UIKit

/// Canonical wire opcodes, view kinds, and generational handle helpers matching `WireConstants.h`.
/// Law 4: ZERO React, Fabric, or Folly references.
public enum DirectKind: Int32 {
  case skip = 0
  case view = 1
  case text = 2
  // 3 is intentionally unassigned (rejected by NodeArena)
  case scroll = 4
  case input = 5
  case switchControl = 6
  case progress = 7
  case image = 8
  case modal = 9
  case stack = 10
  case screen = 11
  case header = 12
  case headerSlot = 13
  case tabs = 14
  case tab = 15
  case tabIcon = 16
  case toolbar = 17
  case toolbarItem = 18
  case foreign = 19
  case list = 20
  case swipeRow = 21
  case blur = 22
  case directPlugin = 23
  case canvas = 24
}

public enum DirectMountOp: Int32 {
  case create = 1
  case delete = 2
  case insert = 3
  case remove = 4
  case updateProps = 5
  case updateLayout = 6
  case updateState = 7
  case end = 9
  case setVisibility = 10
}

public enum DirectVisibility: Int32 {
  case visible = 0
  case offscreen = 1
  case occluded = 2
  case background = 3
}

public enum DirectHandle {
  public static let minTag: Int32 = 0x4002_0000
  public static let maxTag: Int32 = 0x5FFF_FFFE

  @inline(__always)
  public static func isDirectTag(_ tag: Int32) -> Bool {
    tag >= minTag && tag <= maxTag && (tag & 1) == 0
  }

  @inline(__always)
  public static func slotOf(_ tag: Int32) -> Int {
    Int((UInt32(bitPattern: tag) >> 1) & 0xFFFF)
  }
}

/// Record 15 view flag bits (matching `WireConstants.h` / `Props.kt`).
public enum DirectViewFlags {
  public static let offscreenAlpha: Int32 = 1 << 0
  public static let hardwareTexture: Int32 = 1 << 1
  public static let clickable: Int32 = 1 << 2
}

/// Pointer-events codes (matching `DirectEngineCore.h` `kPropPointerEvents`).
public enum DirectPointerEvents: Int32 {
  case auto = 0
  case none = 1
  case boxNone = 2
  case boxOnly = 3
}

/// Bitmask indices on `DirectNodeState.motionMask`, matching C++ `MotionGraphCore` prop codes 1..19.
public enum DirectMotionBit {
  public static let opacity: UInt32 = 1 << 1
  public static let tx: UInt32 = 1 << 2
  public static let ty: UInt32 = 1 << 3
  public static let sx: UInt32 = 1 << 4
  public static let sy: UInt32 = 1 << 5
  public static let rotDeg: UInt32 = 1 << 7
  public static let bg: UInt32 = 1 << 8
  public static let borderColor: UInt32 = 1 << 9
  public static let radius: UInt32 = 1 << 10
  public static let zIndex: UInt32 = 1 << 11
  public static let width: UInt32 = 1 << 12
  public static let height: UInt32 = 1 << 13
  public static let top: UInt32 = 1 << 14
  public static let originX: UInt32 = 1 << 15
  public static let originY: UInt32 = 1 << 16
  public static let left: UInt32 = 1 << 17
  public static let pointerEvents: UInt32 = 1 << 18
  public static let textColor: UInt32 = 1 << 19
  public static let layoutMask: UInt32 = width | height | top | left
}

/// Per-view committed state stored on every Direct Engine UIKit view (O(1) access, zero associated-object hashes).
public final class DirectNodeState {
  public var tag: Int32 = 0
  public var kind: DirectKind = .view
  public var exiting: Bool = false
  /// Non-negative Direct slot index pinned while a modal/screen exit animation completes before slot reclaim.
  public var exitingSlot: Int32 = -1

  // Committed layout in points (`DirectEngineCore(emitPixels=false)`)
  public var x: CGFloat = 0
  public var y: CGFloat = 0
  public var width: CGFloat = 0
  public var height: CGFloat = 0
  public var padL: CGFloat = 0
  public var padT: CGFloat = 0
  public var padR: CGFloat = 0
  public var padB: CGFloat = 0
  public var displayNone: Bool = false
  public var visibility: DirectVisibility = .visible

  // Committed Layer-0 visual properties
  public var bgArgb: Int32 = 0
  public var opacity: Float = 1
  public var radii: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  public var borderWidths: (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
  public var borderColorArgb: Int32 = 0
  public var hasSides: Bool = false
  public var borderStyle: Int32 = 0
  public var sideColorMask: Int32 = 0
  public var sideColors: (Int32, Int32, Int32, Int32) = (0, 0, 0, 0)

  // Committed transform (in pt / scale / degrees) + transform origin
  public var tx: CGFloat = 0
  public var ty: CGFloat = 0
  public var sx: CGFloat = 1
  public var sy: CGFloat = 1
  public var rotDeg: CGFloat = 0
  public var originXUnit: Int32 = 0
  public var originX: CGFloat = 0
  public var originYUnit: Int32 = 0
  public var originY: CGFloat = 0
  public var hasNonIdentityTransform: Bool = false

  // MotionGraph UI-thread overrides (single `motionMask` bitset keyed by `DirectMotionBit`)
  public var motionMask: UInt32 = 0
  public var motionOpacity: Float = 1
  public var motionTx: CGFloat = 0
  public var motionTy: CGFloat = 0
  public var motionSx: CGFloat = 1
  public var motionSy: CGFloat = 1
  public var motionRotDeg: CGFloat = 0
  public var motionBgArgb: Int32 = 0
  public var motionBorderColorArgb: Int32 = 0
  public var motionRadius: CGFloat = 0
  public var motionZIndex: CGFloat = 0
  public var motionPointerEvents: DirectPointerEvents = .auto
  public var motionWidth: CGFloat = 0
  public var motionHeight: CGFloat = 0
  public var motionLeft: CGFloat = 0
  public var motionTop: CGFloat = 0
  public var motionOriginX: CGFloat = 0
  public var motionOriginY: CGFloat = 0
  public var motionTextColorArgb: Int32 = 0

  @inline(__always) public func hasMotion(_ bit: UInt32) -> Bool { (motionMask & bit) != 0 }
  @inline(__always) public var effectivePointerEvents: DirectPointerEvents { hasMotion(DirectMotionBit.pointerEvents) ? motionPointerEvents : pointerEvents }
  @inline(__always) public var effectiveX: CGFloat { hasMotion(DirectMotionBit.left) ? motionLeft : x }
  @inline(__always) public var effectiveY: CGFloat { hasMotion(DirectMotionBit.top) ? motionTop : y }
  @inline(__always) public var effectiveWidth: CGFloat { hasMotion(DirectMotionBit.width) ? motionWidth : width }
  @inline(__always) public var effectiveHeight: CGFloat { hasMotion(DirectMotionBit.height) ? motionHeight : height }

  // Clip / stacking / hit testing
  public var overflow: Int32 = 0
  public var pointerEvents: DirectPointerEvents = .auto
  public var hitSlop: UIEdgeInsets? = nil
  public var zIndex: CGFloat = 0
  public var elevation: CGFloat = 0
  public var viewFlags: Int32 = 0

  // Auxiliary visual state (boxShadow / linearGradient / filter)
  public var shadows: [Int32]? = nil
  public var linearGradient: [Int32]? = nil
  public var filters: [Int32]? = nil

  // List item metadata (Record 88)
  public var hasListItem: Bool = false
  public var listRole: Int32 = 0
  public var listItemIndex: Int32 = -1
  public var listItemKey: String? = nil

  // SwipeRow role metadata (Record 90) & UI-thread visual overrides preserved across `applyCommon`
  public var swipeRole: Int32 = 0
  public var swipeOverridesAlpha: Bool = false
  public var swipeOverrideAlpha: CGFloat = 1
  public var swipeOverridesTransform: Bool = false
  public var swipeOverrideTransform: CGAffineTransform = .identity

  public init(tag: Int32, kind: DirectKind) {
    self.tag = tag
    self.kind = kind
  }

  /// Resets every field back to clean defaults for bounded `DirectViewPool` reuse (Mutant #26 invariant).
  public func resetForPoolReuse(tag: Int32, kind: DirectKind) {
    self.tag = tag; self.kind = kind; exiting = false; exitingSlot = -1
    x = 0; y = 0; width = 0; height = 0; padL = 0; padT = 0; padR = 0; padB = 0
    displayNone = false; visibility = .visible
    bgArgb = 0; opacity = 1; radii = (0, 0, 0, 0); borderWidths = (0, 0, 0, 0)
    borderColorArgb = 0; hasSides = false; borderStyle = 0; sideColorMask = 0; sideColors = (0, 0, 0, 0)
    tx = 0; ty = 0; sx = 1; sy = 1; rotDeg = 0
    originXUnit = 0; originX = 0; originYUnit = 0; originY = 0; hasNonIdentityTransform = false
    motionMask = 0; motionOpacity = 1; motionTx = 0; motionTy = 0; motionSx = 1; motionSy = 1; motionRotDeg = 0
    motionBgArgb = 0; motionBorderColorArgb = 0; motionRadius = 0; motionZIndex = 0; motionPointerEvents = .auto
    motionWidth = 0; motionHeight = 0; motionLeft = 0; motionTop = 0; motionOriginX = 0; motionOriginY = 0; motionTextColorArgb = 0
    overflow = 0; pointerEvents = .auto; hitSlop = nil; zIndex = 0; elevation = 0; viewFlags = 0
    shadows = nil; linearGradient = nil; filters = nil
    hasListItem = false; listRole = 0; listItemIndex = -1; listItemKey = nil
    swipeRole = 0; swipeOverridesAlpha = false; swipeOverrideAlpha = 1
    swipeOverridesTransform = false; swipeOverrideTransform = .identity
  }
}

/// Protocol conformed to by all 21 Direct Engine UIKit views so `DirectMountingManager`
/// never allocates Objective-C associated objects or traverses view trees.
public protocol DirectNodeView: UIView {
  var directState: DirectNodeState { get }
  /// The actual container subview where Direct children are inserted/removed.
  /// - `DirectBlurView` returns `effectView.contentView` (Mutant #14 invariant).
  /// - `DirectView` returns its inner `clipContainerView` when dual shadow+clip is active (Mutant #18 invariant).
  var directChildContainer: UIView { get }
  /// Called after layout (`bounds.size + center`) updates so shadow paths, gradients, and masks stay in sync.
  func directDidUpdateLayout()
  /// Called when the node enters `EXITING` or is removed from the tree so timers/animators/observers stop cleanly.
  func directWillUnmount()
  /// Resets all visual, layer, accessibility, and view-specific state before entering `DirectViewPool` (Mutant #26).
  func prepareForDirectPoolReuse()
}

public extension DirectNodeView {
  var directChildContainer: UIView { self }
  func directDidUpdateLayout() {}
  func directWillUnmount() {}
  func prepareForDirectPoolReuse() {
    DirectStyleApplier.resetBaseViewForPoolReuse(self)
  }
}

/// Helper converting packed ARGB `Int32` (used across `DirectEngineCore`) into `UIColor`.
@inline(__always)
public func uiColorFromArgb(_ argb: Int32) -> UIColor {
  let u = UInt32(bitPattern: argb)
  let a = CGFloat((u >> 24) & 0xFF) / 255.0
  let r = CGFloat((u >> 16) & 0xFF) / 255.0
  let g = CGFloat((u >> 8) & 0xFF) / 255.0
  let b = CGFloat(u & 0xFF) / 255.0
  return UIColor(red: r, green: g, blue: b, alpha: a)
}

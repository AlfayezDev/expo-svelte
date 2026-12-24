import Foundation

/// Decoded single text fragment matching `DirectEngineCore` Record 21 / 24 / 27.
public final class DirectTextFragment {
  public var text: String
  public var sizePt: Float
  public var color: Int32
  public var weight: Int32
  public var italic: Bool
  public var family: String?
  public var letterSpacingPt: Float
  public var lineHeightPt: Float
  public var flags: Int32 = 0
  public var transform: Int32 = 0
  public var background: Int32 = 0
  public var opacity: Float = .nan
  public var shadowDx: Float = 0
  public var shadowDy: Float = 0
  public var shadowRadius: Float = 0
  public var shadowColor: Int32 = 0
  public var variant: Int32 = 0
  public var targetTag: Int32 = 0
  public var isLink: Bool = false

  public init(
    text: String,
    sizePt: Float,
    color: Int32,
    weight: Int32,
    italic: Bool,
    family: String?,
    letterSpacingPt: Float,
    lineHeightPt: Float
  ) {
    self.text = text
    self.sizePt = sizePt
    self.color = color
    self.weight = weight
    self.italic = italic
    self.family = family
    self.letterSpacingPt = letterSpacingPt
    self.lineHeightPt = lineHeightPt
  }
}

/// Decoded accessibility records (16..19, 25, 26).
public final class DirectA11yProps {
  public var touchedMask: UInt16 = 0
  public var touched: Bool { touchedMask != 0 }

  public static let bitInput: UInt16 = 1 << 0
  public static let bitSwitch: UInt16 = 1 << 1
  public static let bitSpinner: UInt16 = 1 << 2
  public static let bitImage: UInt16 = 1 << 3
  public static let bitList: UInt16 = 1 << 4
  public static let bitListItem: UInt16 = 1 << 5
  public static let bitSwipe: UInt16 = 1 << 6
  public static let bitSwipeRole: UInt16 = 1 << 7
  public static let bitBlur: UInt16 = 1 << 8
  public static let bitPlugin: UInt16 = 1 << 9
  public static let bitCanvas: UInt16 = 1 << 10
  public static let bitModal: UInt16 = 1 << 11
  public var hasState = false
  public var state: Int32 = 0
  public var valueMask: Int32 = 0
  public var min: Int32 = 0
  public var max: Int32 = 0
  public var now: Int32 = 0
  public var valueText: String? = nil
  public var hint: String? = nil
  public var actionNames: [String] = []
  public var actionLabels: [String?] = []
  public var mode: Int32 = 0
  public var role: Int32 = -1

  public func reset() {
    touched = false
    hasState = false
    state = 0
    valueMask = 0
    min = 0
    max = 0
    now = 0
    valueText = nil
    hint = nil
    actionNames.removeAll(keepingCapacity: true)
    actionLabels.removeAll(keepingCapacity: true)
    mode = 0
    role = -1
  }
}

/// Decoded style records (140..144: boxShadow, borderSides, transformOrigin, filter, linearGradient).
public final class DirectStyleProps {
  public var touchedMask: UInt16 = 0
  public var touched: Bool { touchedMask != 0 }

  public static let bitInput: UInt16 = 1 << 0
  public static let bitSwitch: UInt16 = 1 << 1
  public static let bitSpinner: UInt16 = 1 << 2
  public static let bitImage: UInt16 = 1 << 3
  public static let bitList: UInt16 = 1 << 4
  public static let bitListItem: UInt16 = 1 << 5
  public static let bitSwipe: UInt16 = 1 << 6
  public static let bitSwipeRole: UInt16 = 1 << 7
  public static let bitBlur: UInt16 = 1 << 8
  public static let bitPlugin: UInt16 = 1 << 9
  public static let bitCanvas: UInt16 = 1 << 10
  public static let bitModal: UInt16 = 1 << 11
  public var shadows: [Int32]? = nil
  public var filters: [Int32]? = nil
  public var linearGradient: [Int32]? = nil
  public var hasSides = false
  public var borderStyle: Int32 = 0
  public var sideMask: Int32 = 0
  public var sideColors: (Int32, Int32, Int32, Int32) = (0, 0, 0, 0)
  public var originXUnit: Int32 = 0
  public var originX: Float = 0
  public var originYUnit: Int32 = 0
  public var originY: Float = 0

  public func reset() {
    touched = false
    shadows = nil
    filters = nil
    linearGradient = nil
    hasSides = false
    borderStyle = 0
    sideMask = 0
    sideColors = (0, 0, 0, 0)
    originXUnit = 0
    originX = 0
    originYUnit = 0
    originY = 0
  }
}

/// Decoded view-kind-specific props (Records 40..100: Input, Switch, Spinner, Image, List, SwipeRow, Blur, Modal).
public final class DirectViewKindProps {
  public var touchedMask: UInt16 = 0
  public var touched: Bool { touchedMask != 0 }

  public static let bitInput: UInt16 = 1 << 0
  public static let bitSwitch: UInt16 = 1 << 1
  public static let bitSpinner: UInt16 = 1 << 2
  public static let bitImage: UInt16 = 1 << 3
  public static let bitList: UInt16 = 1 << 4
  public static let bitListItem: UInt16 = 1 << 5
  public static let bitSwipe: UInt16 = 1 << 6
  public static let bitSwipeRole: UInt16 = 1 << 7
  public static let bitBlur: UInt16 = 1 << 8
  public static let bitPlugin: UInt16 = 1 << 9
  public static let bitCanvas: UInt16 = 1 << 10
  public static let bitModal: UInt16 = 1 << 11

  // TextInput 40..52
  public var fontSize: Float = 14
  public var hasColor = false
  public var color: Int32 = 0
  public var weight: Int32 = 0
  public var italic = false
  public var family: String? = nil
  public var letterSpacing: Float = 0
  public var lineHeight: Float = 0
  public var textAlign: Int32 = 0
  public var allowFontScaling = false
  public var maxFontScale: Float = .nan
  public var propText: String? = nil
  public var propCount: Int32 = 0
  public var placeholder: String? = nil
  public var hasPlaceholderColor = false
  public var placeholderColor: Int32 = 0
  public var secure = false
  public var multiline = false
  public var editable = true
  public var maxLength: Int32 = -1
  public var includeFontPadding = true
  public var keyboard: Int32 = 0
  public var capitalize: Int32 = 3
  public var autoCorrect: Int32 = -1
  public var returnKey: Int32 = 0
  public var submitBehavior: Int32 = 0
  public var hasSelectionColor = false
  public var selectionColor: Int32 = 0
  public var hasCursorColor = false
  public var cursorColor: Int32 = 0
  public var autoFocus = false
  public var selectTextOnFocus = false
  public var caretHidden = false
  public var stateText: String? = nil
  public var stateCount: Int32 = 0
  public var selectionCode: Int32 = -1
  public var selectionStart: Int32 = -1
  public var selectionEnd: Int32 = -1
  public var autoComplete: String? = nil
  public var importantForAutofill: Int32 = 0
  public var showSoftInputOnFocus: Int32 = -1
  public var onContentSizeChange: Int32 = -1
  public var onScroll: Int32 = -1
  public var textAlignVertical: Int32 = 0
  public var writingDirection: Int32 = 0

  // Switch 60..65
  public var switchValue = false
  public var switchEnabled = true
  public var hasThumb = false
  public var thumb: Int32 = 0
  public var hasTrackFalse = false
  public var trackFalse: Int32 = 0
  public var hasTrackTrue = false
  public var trackTrue: Int32 = 0
  public var hasTrackTint = false
  public var trackTint: Int32 = 0

  // Spinner 70..73
  public var spinnerStyle: Int32 = 0
  public var animating = true
  public var hasSpinnerColor = false
  public var spinnerColor: Int32 = 0
  public var indeterminate = false
  public var progress: Float = 0

  // Image 80..84
  public var imageUri: String? = nil
  public var imageWidth: Float = 0
  public var imageHeight: Float = 0
  public var imageScale: Float = 1
  public var resizeMode: Int32 = 0
  public var hasTint = false
  public var tint: Int32 = 0
  public var headers: [String]? = nil
  public var imageCacheKey: String? = nil
  public var imageRecyclingKey: String? = nil
  public var imageCachePolicy: Int32 = 0
  public var imageDecodeFormat: Int32 = 0
  public var imageTransitionMs: Int32 = 0

  // List 87..88
  public var hasListConfig = false
  public var listTotalCount: Int32 = 0
  public var listEstimatedItemPt: Float = 96
  public var listFlags: Int32 = (1 << 3) | (1 << 4)
  public var listPadStartPt: Float = 0
  public var listPadEndPt: Float = 0
  public var listOverscan: Int32 = 6
  public var listInitialIndex: Int32 = -1
  public var hasListItem = false
  public var listRole: Int32 = 0
  public var listItemIndex: Int32 = -1
  public var listItemKey: String? = nil

  // SwipeRow 89..90
  public var hasSwipeConfig = false
  public var swipeMode: Int32 = 0
  public var swipeEnabled = true
  public var swipeLeftWidthPt: Float = 0
  public var swipeRightWidthPt: Float = 0
  public var swipeArmPt: Float = 0
  public var swipeHysteresisPt: Float = 12
  public var swipePullDir: Int32 = -1
  public var swipeLinearEndPt: Float = 56
  public var swipeMaxPullPt: Float = 76
  public var swipePullArmPt: Float = 50
  public var swipePullDisarmPt: Float = 42
  public var swipeReduceMotion = false
  public var swipeResetKey: String? = nil
  public var hasSwipeRole = false
  public var swipeRole: Int32 = 0

  // Blur 91
  public var blurSeen = false
  public var blurIntensity: Float = 50
  public var blurTint: String? = nil

  // DirectPlugin 92
  public var pluginSeen = false
  public var pluginType: String? = nil
  public var pluginInts: [Int32] = []
  public var pluginFloats: [Float] = []
  public var pluginStrings: [String] = []

  // Canvas 93
  public var canvasSeen = false
  public var canvasOps: [Int32] = []
  public var canvasFloats: [Float] = []

  // Modal 100
  public var modalSeen = false
  public var animationType: Int32 = 0
  public var transparent = false
  public var statusBarTranslucent = false
  public var navigationBarTranslucent = false
  public var hardwareAccelerated = false
  public var visible = false

  public func reset() {
    let m = touchedMask
    touchedMask = 0
    if (m & Self.bitInput) != 0 {
      fontSize = 14; hasColor = false; color = 0; weight = 0; italic = false; family = nil
      letterSpacing = 0; lineHeight = 0; textAlign = 0; allowFontScaling = false; maxFontScale = .nan
      propText = nil; propCount = 0; placeholder = nil; hasPlaceholderColor = false; placeholderColor = 0
      secure = false; multiline = false; editable = true; maxLength = -1; includeFontPadding = true
      keyboard = 0; capitalize = 3; autoCorrect = -1; returnKey = 0; submitBehavior = 0
      hasSelectionColor = false; selectionColor = 0; hasCursorColor = false; cursorColor = 0
      autoFocus = false; selectTextOnFocus = false; caretHidden = false
      stateText = nil; stateCount = 0; selectionCode = -1; selectionStart = -1; selectionEnd = -1
      autoComplete = nil; importantForAutofill = 0; showSoftInputOnFocus = -1
      onContentSizeChange = -1; onScroll = -1; textAlignVertical = 0; writingDirection = 0
    }
    if (m & Self.bitSwitch) != 0 {
      switchValue = false; switchEnabled = true; hasThumb = false; thumb = 0
      hasTrackFalse = false; trackFalse = 0; hasTrackTrue = false; trackTrue = 0; hasTrackTint = false; trackTint = 0
    }
    if (m & Self.bitSpinner) != 0 {
      spinnerStyle = 0; animating = true; hasSpinnerColor = false; spinnerColor = 0; indeterminate = false; progress = 0
    }
    if (m & Self.bitImage) != 0 {
      imageUri = nil; imageWidth = 0; imageHeight = 0; imageScale = 1; resizeMode = 0
      hasTint = false; tint = 0; headers = nil
      imageCacheKey = nil; imageRecyclingKey = nil; imageCachePolicy = 0; imageDecodeFormat = 0; imageTransitionMs = 0
    }
    if (m & Self.bitList) != 0 {
      hasListConfig = false; listTotalCount = 0; listEstimatedItemPt = 96; listFlags = (1 << 3) | (1 << 4)
      listPadStartPt = 0; listPadEndPt = 0; listOverscan = 6; listInitialIndex = -1
    }
    if (m & Self.bitListItem) != 0 {
      hasListItem = false; listRole = 0; listItemIndex = -1; listItemKey = nil
    }
    if (m & Self.bitSwipe) != 0 {
      hasSwipeConfig = false; swipeMode = 0; swipeEnabled = true
      swipeLeftWidthPt = 0; swipeRightWidthPt = 0; swipeArmPt = 0; swipeHysteresisPt = 12
      swipePullDir = -1; swipeLinearEndPt = 56; swipeMaxPullPt = 76; swipePullArmPt = 50; swipePullDisarmPt = 42
      swipeReduceMotion = false; swipeResetKey = nil
    }
    if (m & Self.bitSwipeRole) != 0 { hasSwipeRole = false; swipeRole = 0 }
    if (m & Self.bitBlur) != 0 { blurSeen = false; blurIntensity = 50; blurTint = nil }
    if (m & Self.bitPlugin) != 0 {
      pluginSeen = false; pluginType = nil; pluginInts.removeAll(keepingCapacity: true)
      pluginFloats.removeAll(keepingCapacity: true); pluginStrings.removeAll(keepingCapacity: true)
    }
    if (m & Self.bitCanvas) != 0 {
      canvasSeen = false; canvasOps.removeAll(keepingCapacity: true); canvasFloats.removeAll(keepingCapacity: true)
    }
    if (m & Self.bitModal) != 0 {
      modalSeen = false; animationType = 0; transparent = false
      statusBarTranslucent = false; navigationBarTranslucent = false; hardwareAccelerated = false; visible = false
    }
  }
}

/// Decoded navigation records (110..129: Screen, Header, HeaderSlot, Sheet, Tabs, Tab, Bars, Toolbar, ToolbarItem).
public final class DirectNavProps {
  public var touchedMask: UInt16 = 0
  public var touched: Bool { touchedMask != 0 }

  public static let bitInput: UInt16 = 1 << 0
  public static let bitSwitch: UInt16 = 1 << 1
  public static let bitSpinner: UInt16 = 1 << 2
  public static let bitImage: UInt16 = 1 << 3
  public static let bitList: UInt16 = 1 << 4
  public static let bitListItem: UInt16 = 1 << 5
  public static let bitSwipe: UInt16 = 1 << 6
  public static let bitSwipeRole: UInt16 = 1 << 7
  public static let bitBlur: UInt16 = 1 << 8
  public static let bitPlugin: UInt16 = 1 << 9
  public static let bitCanvas: UInt16 = 1 << 10
  public static let bitModal: UInt16 = 1 << 11

  // Record 110: Screen
  public var seen = false
  public var activityState: Int32 = 2
  public var presentation: Int32 = 0
  public var gestureEnabled = true
  public var animation: Int32 = 0
  public var backDismissal = true

  // Record 122: Sheet
  public var sheetSeen = false
  public var detents: [Float] = []
  public var initialDetent: Int32 = 0
  public var grabber = true
  public var dismissible = true
  public var backdropNone = false

  // Record 125: System bars
  public var barsSeen = false
  public var statusStyle: Int32 = 0
  public var statusHidden = false
  public var hasNavColor = false
  public var navColor: Int32 = 0
  public var navStyle: Int32 = 0

  // Record 120/121: Header
  public var headerSeen = false
  public var headerFlags: Int32 = 0
  public var title: String? = nil
  public var subtitle: String? = nil
  public var backTitle: String? = nil
  public var hasTint = false
  public var tint: Int32 = 0
  public var hasBackground = false
  public var background: Int32 = 0
  public var slotMask: Int32 = 0

  // Record 126/127: HeaderSlot / Search
  public var slotSeen = false
  public var slot: Int32 = 0
  public var searchSeen = false
  public var placeholder: String? = nil
  public var searchValue: String? = nil
  public var searchCount: Int32 = 0

  // Record 123: Tabs
  public var tabsSeen = false
  public var selectedIndex: Int32 = 0
  public var selectCount: Int32 = 0
  public var hasTabTint = false
  public var tabTint: Int32 = 0
  public var hasInactiveTint = false
  public var inactiveTint: Int32 = 0
  public var hasTabBackground = false
  public var tabBackground: Int32 = 0
  public var labelsHidden = false

  // Record 124: Tab
  public var tabSeen = false
  public var tabKey: String? = nil
  public var tabTitle: String? = nil
  public var iconUri: String? = nil
  public var selectedIconUri: String? = nil
  public var iconIsView = false
  public var badgeKind: Int32 = 0
  public var badgeText: String? = nil
  public var tabDisabled = false

  // Record 128: Toolbar
  public var toolbarSeen = false
  public var toolbarFlags: Int32 = 0
  public var hasToolbarTint = false
  public var toolbarTint: Int32 = 0
  public var hasToolbarBackground = false
  public var toolbarBackground: Int32 = 0
  public var toolbarSlots: Int32 = 0

  // Record 129: Toolbar item
  public var itemSeen = false
  public var itemKey: String? = nil
  public var itemTitle: String? = nil
  public var itemIconUri: String? = nil
  public var itemIconIsView = false
  public var itemBadgeKind: Int32 = 0
  public var itemBadgeText: String? = nil
  public var itemDisabled = false
  public var itemSpacer = false

  public func reset() {
    touched = false
    if seen { seen = false; activityState = 2; presentation = 0; gestureEnabled = true; animation = 0; backDismissal = true }
    if sheetSeen { sheetSeen = false; detents.removeAll(keepingCapacity: true); initialDetent = 0; grabber = true; dismissible = true; backdropNone = false }
    if barsSeen { barsSeen = false; statusStyle = 0; statusHidden = false; hasNavColor = false; navColor = 0; navStyle = 0 }
    if headerSeen || slotMask != 0 {
      headerSeen = false; headerFlags = 0; title = nil; subtitle = nil; backTitle = nil
      hasTint = false; tint = 0; hasBackground = false; background = 0; slotMask = 0
    }
    if slotSeen { slotSeen = false; slot = 0 }
    if searchSeen { searchSeen = false; placeholder = nil; searchValue = nil; searchCount = 0 }
    if tabsSeen {
      tabsSeen = false; selectedIndex = 0; selectCount = 0; hasTabTint = false; tabTint = 0
      hasInactiveTint = false; inactiveTint = 0; hasTabBackground = false; tabBackground = 0; labelsHidden = false
    }
    if tabSeen {
      tabSeen = false; tabKey = nil; tabTitle = nil; iconUri = nil; selectedIconUri = nil; iconIsView = false
      badgeKind = 0; badgeText = nil; tabDisabled = false
    }
    if toolbarSeen {
      toolbarSeen = false; toolbarFlags = 0; hasToolbarTint = false; toolbarTint = 0
      hasToolbarBackground = false; toolbarBackground = 0; toolbarSlots = 0
    }
    if itemSeen {
      itemSeen = false; itemKey = nil; itemTitle = nil; itemIconUri = nil; itemIconIsView = false
      itemBadgeKind = 0; itemBadgeText = nil; itemDisabled = false; itemSpacer = false
    }
  }
}

/// Reusable scratch holder for one decoded prop record stream (zero allocations on steady-state updates).
public final class DirectPropSet {
  public var bg: Int32 = 0
  public var opacity: Float = 1
  public var radii: (Float, Float, Float, Float) = (0, 0, 0, 0)
  public var border: (Float, Float, Float, Float) = (0, 0, 0, 0)
  public var borderColor: Int32 = 0
  public var transform: (Float, Float, Float, Float, Float) = (0, 0, 1, 1, 0)
  public var overflow: Int32 = 0
  public var pointer: Int32 = 0
  public var zIndex: Float = 0
  public var elevation: Float = 0
  public var accessible: Int32 = 0
  public var viewFlags: Int32 = 0
  public var role: String? = nil
  public var testID: String? = nil
  public var label: String? = nil
  public var hitSlop: (Float, Float, Float, Float)? = nil

  public let a11y = DirectA11yProps()
  public let style = DirectStyleProps()
  public let views = DirectViewKindProps()
  public let nav = DirectNavProps()

  // Text records (20..27)
  public var textSeen = false
  public var align: Int32 = 0
  public var maxLines: Int32 = 0
  public var ellipsize: Int32 = 0
  public var breakStrategy: Int32 = 1
  public var includeFontPadding = true
  public var hyphenation: Int32 = 0
  public var fit = false
  public var minFontSize: Float = .nan
  public var vAlign: Int32 = 0
  public var rtl = false
  public var fragments: [DirectTextFragment] = []
  public var prepared: SveltePreparedText? = nil

  // Scroll records (30..39)
  public var scrollTouched = false
  public var horizontal = false
  public var showsIndicator = true
  public var scrollEnabled = true
  public var scrollThrottle: Float = 0
  public var contentOffsetX: Float = 0
  public var contentOffsetY: Float = 0
  public var paging = false
  public var snapInterval: Float = 0
  public var snapAlignment: Int32 = 0
  public var disableIntervalMomentum = false
  public var snapToStart = true
  public var snapToEnd = true
  public var snapOffsets: [Float]? = nil
  public var decelerationRate: Float = 0.998
  public var keyboardDismiss: Int32 = 0
  public var overScroll: Int32 = 0

  public func reset() {
    if views.touched { views.reset() }
    if nav.touched { nav.reset() }
    if style.touched { style.reset() }
    if a11y.touched { a11y.reset() }
    bg = 0; opacity = 1
    radii = (0, 0, 0, 0); border = (0, 0, 0, 0); borderColor = 0
    transform = (0, 0, 1, 1, 0)
    overflow = 0; pointer = 0; zIndex = 0; elevation = 0
    accessible = 0; viewFlags = 0; role = nil; testID = nil; label = nil; hitSlop = nil
    if textSeen {
      textSeen = false
      align = 0; maxLines = 0; ellipsize = 0; breakStrategy = 1
      includeFontPadding = true; hyphenation = 0; fit = false; minFontSize = .nan
      vAlign = 0; rtl = false
      fragments.removeAll(keepingCapacity: true)
      prepared = nil
    }
    if scrollTouched {
      scrollTouched = false
      horizontal = false; showsIndicator = true; scrollEnabled = true; scrollThrottle = 0
      contentOffsetX = 0; contentOffsetY = 0; paging = false; snapInterval = 0; snapAlignment = 0
      disableIntervalMomentum = false; snapToStart = true; snapToEnd = true; snapOffsets = nil
      decelerationRate = 0.998; keyboardDismiss = 0; overScroll = 0
    }
  }

  private struct OpReader {
    let ops: [Int32]
    let strings: [String]
    var i: Int
    @inline(__always) var end: Int { ops.count }
    @inline(__always) func has(_ k: Int) -> Bool { i + k <= ops.count }
    @inline(__always) mutating func int() -> Int32 { defer { i += 1 }; return ops[i] }
    @inline(__always) mutating func bool() -> Bool { int() == 1 }
    @inline(__always) mutating func float() -> Float { Float(bitPattern: UInt32(bitPattern: int())) }
    @inline(__always) mutating func str() -> String? {
      let si = Int(int())
      return (si >= 0 && si < strings.count) ? strings[si] : nil
    }
    @inline(__always) mutating func color(_ hasOut: inout Bool, _ argbOut: inout Int32) {
      hasOut = bool(); argbOut = int()
    }
    @inline(__always) mutating func slice(_ count: Int) -> [Int32] {
      let out = Array(ops[i..<(i + count)]); i += count; return out
    }
  }

  /// Decodes `recordCount` records starting at `start` from `ops` into `self`; returns the index after the last record.
  public func decode(
    ops: [Int32],
    start: Int,
    recordCount: Int,
    strings: [String],
    objects: [Any]
  ) -> Int {
    var r = OpReader(ops: ops, strings: strings, i: start)

    for _ in 0..<recordCount {
      guard r.has(1) else { return r.end }
      let id = r.int()
      if id >= 30 && id <= 39 { scrollTouched = true }

      switch id {
      case 1: guard r.has(1) else { return r.end }; bg = r.int()
      case 2: guard r.has(1) else { return r.end }; opacity = r.float()
      case 3: guard r.has(4) else { return r.end }; radii = (r.float(), r.float(), r.float(), r.float())
      case 4: guard r.has(4) else { return r.end }; border = (r.float(), r.float(), r.float(), r.float())
      case 5: guard r.has(1) else { return r.end }; borderColor = r.int()
      case 6: guard r.has(5) else { return r.end }; transform = (r.float(), r.float(), r.float(), r.float(), r.float())
      case 7: guard r.has(1) else { return r.end }; overflow = r.int()
      case 8: guard r.has(1) else { return r.end }; pointer = r.int()
      case 9: guard r.has(2) else { return r.end }; zIndex = r.float(); elevation = r.float()
      case 10: guard r.has(1) else { return r.end }; testID = r.str()
      case 11: guard r.has(1) else { return r.end }; label = r.str()
      case 12: guard r.has(1) else { return r.end }; accessible = r.int()
      case 13: guard r.has(1) else { return r.end }; role = r.str()
      case 14: guard r.has(4) else { return r.end }; hitSlop = (r.float(), r.float(), r.float(), r.float())
      case 15: guard r.has(1) else { return r.end }; viewFlags = r.int()

      // Accessibility records (16..19, 25, 26)
      case 16: guard r.has(1) else { return r.end }; a11y.touched = true; a11y.hasState = true; a11y.state = r.int()
      case 17:
        guard r.has(1) else { return r.end }
        a11y.touched = true
        let mask = r.int(); a11y.valueMask = mask
        if (mask & 1) != 0 { guard r.has(1) else { return r.end }; a11y.min = r.int() }
        if (mask & 2) != 0 { guard r.has(1) else { return r.end }; a11y.max = r.int() }
        if (mask & 4) != 0 { guard r.has(1) else { return r.end }; a11y.now = r.int() }
        if (mask & 8) != 0 { guard r.has(1) else { return r.end }; a11y.valueText = r.str() }
      case 18: guard r.has(1) else { return r.end }; a11y.touched = true; a11y.hint = r.str()
      case 19:
        guard r.has(1) else { return r.end }
        a11y.touched = true
        let cnt = Int(r.int())
        guard cnt >= 0, r.has(cnt * 2) else { return r.end }
        a11y.actionNames.removeAll(keepingCapacity: true)
        a11y.actionLabels.removeAll(keepingCapacity: true)
        for _ in 0..<cnt { a11y.actionNames.append(r.str() ?? ""); a11y.actionLabels.append(r.str()) }
      case 25: guard r.has(1) else { return r.end }; a11y.touched = true; a11y.mode = r.int()
      case 26: guard r.has(1) else { return r.end }; a11y.touched = true; a11y.role = r.int()

      // Text records (20..24, 27)
      case 20: guard r.has(3) else { return r.end }; textSeen = true; align = r.int(); maxLines = r.int(); ellipsize = r.int()
      case 21:
        guard r.has(8) else { return r.end }
        textSeen = true
        fragments.append(DirectTextFragment(
          text: r.str() ?? "", sizePt: r.float(), color: r.int(), weight: r.int(),
          italic: r.bool(), family: r.str(), letterSpacingPt: r.float(), lineHeightPt: r.float()))
      case 22:
        guard r.has(1) else { return r.end }
        textSeen = true
        let objIdx = Int(r.int())
        if objIdx >= 0 && objIdx < objects.count { prepared = objects[objIdx] as? SveltePreparedText }
      case 23:
        guard r.has(7) else { return r.end }
        textSeen = true
        breakStrategy = r.int(); includeFontPadding = r.bool(); hyphenation = r.int()
        fit = r.bool(); minFontSize = r.float(); vAlign = r.int(); rtl = r.bool()
      case 24:
        guard r.has(9) else { return r.end }
        if let fr = fragments.last {
          fr.flags = r.int(); fr.transform = r.int(); fr.background = r.int(); fr.opacity = r.float()
          fr.shadowDx = r.float(); fr.shadowDy = r.float(); fr.shadowRadius = r.float(); fr.shadowColor = r.int(); fr.variant = r.int()
        } else { r.i += 9 }
      case 27:
        guard r.has(2) else { return r.end }
        if let fr = fragments.last { fr.targetTag = r.int(); fr.isLink = (r.int() & 1) != 0 } else { r.i += 2 }

      // Scroll records (30..39)
      case 30: guard r.has(1) else { return r.end }; horizontal = r.int() != 0
      case 31: guard r.has(1) else { return r.end }; showsIndicator = r.int() != 0
      case 32: guard r.has(1) else { return r.end }; scrollEnabled = r.int() != 0
      case 33: guard r.has(1) else { return r.end }; scrollThrottle = r.float()
      case 34: guard r.has(2) else { return r.end }; contentOffsetX = r.float(); contentOffsetY = r.float()
      case 35:
        guard r.has(6) else { return r.end }
        paging = r.bool(); snapInterval = r.float(); snapAlignment = r.int()
        disableIntervalMomentum = r.bool(); snapToStart = r.bool(); snapToEnd = r.bool()
      case 36:
        guard r.has(1) else { return r.end }
        let cnt = Int(r.int())
        guard cnt >= 0, r.has(cnt) else { return r.end }
        var arr = [Float](); arr.reserveCapacity(cnt)
        for _ in 0..<cnt { arr.append(r.float()) }
        snapOffsets = arr
      case 37: guard r.has(1) else { return r.end }; decelerationRate = r.float()
      case 38: guard r.has(1) else { return r.end }; keyboardDismiss = r.int()
      case 39: guard r.has(1) else { return r.end }; overScroll = r.int()

      case 40...109: if !decodeViewRecord(id: id, r: &r) { return r.end }
      case 110...139: if !decodeNavRecord(id: id, r: &r) { return r.end }
      case 140...149: if !decodeStyleRecord(id: id, r: &r) { return r.end }
      default:
        assertionFailure("DirectPropSet: unknown prop record id \(id)")
        return r.end
      }
    }
    return r.i
  }

  private func decodeViewRecord(id: Int32, r: inout OpReader) -> Bool {
    switch id {
    case 40...52: views.touchedMask |= DirectViewKindProps.bitInput
    case 60...65: views.touchedMask |= DirectViewKindProps.bitSwitch
    case 70...73: views.touchedMask |= DirectViewKindProps.bitSpinner
    case 80...84: views.touchedMask |= DirectViewKindProps.bitImage
    case 87: views.touchedMask |= DirectViewKindProps.bitList
    case 88: views.touchedMask |= DirectViewKindProps.bitListItem
    case 89: views.touchedMask |= DirectViewKindProps.bitSwipe
    case 90: views.touchedMask |= DirectViewKindProps.bitSwipeRole
    case 91: views.touchedMask |= DirectViewKindProps.bitBlur
    case 92: views.touchedMask |= DirectViewKindProps.bitPlugin
    case 93: views.touchedMask |= DirectViewKindProps.bitCanvas
    case 100: views.touchedMask |= DirectViewKindProps.bitModal
    default: assertionFailure("DirectPropSet: unknown view prop id \(id)"); return false
    }

    switch id {
    case 40:
      guard r.has(11) else { return false }
      views.fontSize = r.float(); r.color(&views.hasColor, &views.color)
      views.weight = r.int(); views.italic = r.bool(); views.family = r.str()
      views.letterSpacing = r.float(); views.lineHeight = r.float(); views.textAlign = r.int()
      views.allowFontScaling = r.bool(); views.maxFontScale = r.float()
    case 41: guard r.has(2) else { return false }; views.propText = r.str(); views.propCount = r.int()
    case 42: guard r.has(3) else { return false }; views.placeholder = r.str(); r.color(&views.hasPlaceholderColor, &views.placeholderColor)
    case 43:
      guard r.has(5) else { return false }
      views.secure = r.bool(); views.multiline = r.bool(); views.editable = r.bool()
      views.maxLength = r.int(); views.includeFontPadding = r.bool()
    case 44: guard r.has(3) else { return false }; views.keyboard = r.int(); views.capitalize = r.int(); views.autoCorrect = r.int()
    case 45: guard r.has(2) else { return false }; views.returnKey = r.int(); views.submitBehavior = r.int()
    case 46: guard r.has(4) else { return false }; r.color(&views.hasSelectionColor, &views.selectionColor); r.color(&views.hasCursorColor, &views.cursorColor)
    case 47: guard r.has(3) else { return false }; views.autoFocus = r.bool(); views.selectTextOnFocus = r.bool(); views.caretHidden = r.bool()
    case 48: guard r.has(2) else { return false }; views.stateText = r.str(); views.stateCount = r.int()
    case 49: guard r.has(3) else { return false }; views.selectionCode = r.int(); views.selectionStart = r.int(); views.selectionEnd = r.int()
    case 50: guard r.has(3) else { return false }; views.autoComplete = r.str(); views.importantForAutofill = r.int(); views.showSoftInputOnFocus = r.int()
    case 51: guard r.has(2) else { return false }; views.onContentSizeChange = r.int(); views.onScroll = r.int()
    case 52: guard r.has(2) else { return false }; views.textAlignVertical = r.int(); views.writingDirection = r.int()
    case 60: guard r.has(1) else { return false }; views.switchValue = r.bool()
    case 61: guard r.has(1) else { return false }; views.switchEnabled = r.bool()
    case 62: guard r.has(2) else { return false }; r.color(&views.hasThumb, &views.thumb)
    case 63: guard r.has(2) else { return false }; r.color(&views.hasTrackFalse, &views.trackFalse)
    case 64: guard r.has(2) else { return false }; r.color(&views.hasTrackTrue, &views.trackTrue)
    case 65: guard r.has(2) else { return false }; r.color(&views.hasTrackTint, &views.trackTint)
    case 70: guard r.has(1) else { return false }; views.spinnerStyle = r.int()
    case 71: guard r.has(1) else { return false }; views.animating = r.bool()
    case 72: guard r.has(2) else { return false }; r.color(&views.hasSpinnerColor, &views.spinnerColor)
    case 73: guard r.has(2) else { return false }; views.indeterminate = r.bool(); views.progress = r.float()
    case 80: guard r.has(4) else { return false }; views.imageUri = r.str(); views.imageWidth = r.float(); views.imageHeight = r.float(); views.imageScale = r.float()
    case 81: guard r.has(1) else { return false }; views.resizeMode = r.int()
    case 82: guard r.has(2) else { return false }; r.color(&views.hasTint, &views.tint)
    case 83:
      guard r.has(1) else { return false }
      let cnt = Int(r.int())
      guard cnt >= 0, r.has(cnt * 2) else { return false }
      var h = [String](); h.reserveCapacity(cnt * 2)
      for _ in 0..<(cnt * 2) { h.append(r.str() ?? "") }
      views.headers = h
    case 84:
      guard r.has(5) else { return false }
      views.imageCacheKey = r.str(); views.imageRecyclingKey = r.str()
      views.imageCachePolicy = r.int(); views.imageDecodeFormat = r.int(); views.imageTransitionMs = r.int()
    case 87:
      guard r.has(7) else { return false }
      views.hasListConfig = true; views.listTotalCount = r.int(); views.listEstimatedItemPt = r.float(); views.listFlags = r.int()
      views.listPadStartPt = r.float(); views.listPadEndPt = r.float(); views.listOverscan = r.int(); views.listInitialIndex = r.int()
    case 88:
      guard r.has(3) else { return false }
      views.hasListItem = true; views.listRole = r.int(); views.listItemIndex = r.int(); views.listItemKey = r.str()
    case 89:
      guard r.has(13) else { return false }
      views.hasSwipeConfig = true; views.swipeMode = r.int(); views.swipeEnabled = r.int() != 0
      views.swipeLeftWidthPt = r.float(); views.swipeRightWidthPt = r.float(); views.swipeArmPt = r.float()
      views.swipeHysteresisPt = r.float(); views.swipePullDir = r.int()
      views.swipeLinearEndPt = r.float(); views.swipeMaxPullPt = r.float()
      views.swipePullArmPt = r.float(); views.swipePullDisarmPt = r.float()
      views.swipeReduceMotion = r.int() != 0; views.swipeResetKey = r.str()
    case 90: guard r.has(1) else { return false }; views.hasSwipeRole = true; views.swipeRole = r.int()
    case 91: guard r.has(2) else { return false }; views.blurSeen = true; views.blurIntensity = r.float(); views.blurTint = r.str()
    case 92:
      guard r.has(2) else { return false }
      views.pluginSeen = true; views.pluginType = r.str()
      let ic = Int(r.int()); guard ic >= 0, r.has(ic + 1) else { return false }
      views.pluginInts.removeAll(keepingCapacity: true); for _ in 0..<ic { views.pluginInts.append(r.int()) }
      let fc = Int(r.int()); guard fc >= 0, r.has(fc + 1) else { return false }
      views.pluginFloats.removeAll(keepingCapacity: true); for _ in 0..<fc { views.pluginFloats.append(r.float()) }
      let sc = Int(r.int()); guard sc >= 0, r.has(sc) else { return false }
      views.pluginStrings.removeAll(keepingCapacity: true); for _ in 0..<sc { views.pluginStrings.append(r.str() ?? "") }
    case 93:
      guard r.has(1) else { return false }
      views.canvasSeen = true
      let ic = Int(r.int()); guard ic >= 0, r.has(ic + 1) else { return false }
      views.canvasOps.removeAll(keepingCapacity: true); for _ in 0..<ic { views.canvasOps.append(r.int()) }
      let fc = Int(r.int()); guard fc >= 0, r.has(fc) else { return false }
      views.canvasFloats.removeAll(keepingCapacity: true); for _ in 0..<fc { views.canvasFloats.append(r.float()) }
    case 100:
      guard r.has(6) else { return false }
      views.modalSeen = true; views.animationType = r.int(); views.transparent = r.bool()
      views.statusBarTranslucent = r.bool(); views.navigationBarTranslucent = r.bool()
      views.hardwareAccelerated = r.bool(); views.visible = r.bool()
    default: return false
    }
    return true
  }

  private func decodeNavRecord(id: Int32, r: inout OpReader) -> Bool {
    nav.touched = true
    switch id {
    case 110:
      guard r.has(5) else { return false }
      nav.seen = true; nav.activityState = r.int(); nav.presentation = r.int()
      nav.gestureEnabled = r.bool(); nav.animation = r.int(); nav.backDismissal = r.bool()
    case 120:
      guard r.has(8) else { return false }
      nav.headerSeen = true; nav.headerFlags = r.int()
      nav.title = r.str(); nav.subtitle = r.str(); nav.backTitle = r.str()
      r.color(&nav.hasTint, &nav.tint); r.color(&nav.hasBackground, &nav.background)
    case 121: guard r.has(1) else { return false }; nav.slotMask = r.int()
    case 122:
      guard r.has(1) else { return false }
      nav.sheetSeen = true
      let cnt = Int(r.int()); guard cnt >= 0, r.has(cnt + 4) else { return false }
      nav.detents.removeAll(keepingCapacity: true); for _ in 0..<cnt { nav.detents.append(r.float()) }
      nav.initialDetent = r.int(); nav.grabber = r.bool(); nav.dismissible = r.bool(); nav.backdropNone = r.bool()
    case 123:
      guard r.has(9) else { return false }
      nav.tabsSeen = true; nav.selectedIndex = r.int(); nav.selectCount = r.int()
      r.color(&nav.hasTabTint, &nav.tabTint); r.color(&nav.hasInactiveTint, &nav.inactiveTint)
      r.color(&nav.hasTabBackground, &nav.tabBackground); nav.labelsHidden = r.bool()
    case 124:
      guard r.has(8) else { return false }
      nav.tabSeen = true; nav.tabKey = r.str(); nav.tabTitle = r.str()
      nav.iconUri = r.str(); nav.selectedIconUri = r.str()
      nav.iconIsView = r.bool(); nav.badgeKind = r.int(); nav.badgeText = r.str(); nav.tabDisabled = r.bool()
    case 125:
      guard r.has(5) else { return false }
      nav.barsSeen = true; nav.statusStyle = r.int(); nav.statusHidden = r.bool()
      r.color(&nav.hasNavColor, &nav.navColor); nav.navStyle = r.int()
    case 126: guard r.has(1) else { return false }; nav.slotSeen = true; nav.slot = r.int()
    case 127: guard r.has(3) else { return false }; nav.searchSeen = true; nav.placeholder = r.str(); nav.searchValue = r.str(); nav.searchCount = r.int()
    case 128:
      guard r.has(6) else { return false }
      nav.toolbarSeen = true; nav.toolbarFlags = r.int()
      r.color(&nav.hasToolbarTint, &nav.toolbarTint); r.color(&nav.hasToolbarBackground, &nav.toolbarBackground); nav.toolbarSlots = r.int()
    case 129:
      guard r.has(8) else { return false }
      nav.itemSeen = true; nav.itemKey = r.str(); nav.itemTitle = r.str(); nav.itemIconUri = r.str()
      nav.itemIconIsView = r.bool(); nav.itemBadgeKind = r.int(); nav.itemBadgeText = r.str()
      nav.itemDisabled = r.bool(); nav.itemSpacer = r.bool()
    default:
      assertionFailure("DirectPropSet: unknown nav prop id \(id)")
      return false
    }
    return true
  }

  private func decodeStyleRecord(id: Int32, r: inout OpReader) -> Bool {
    style.touched = true
    switch id {
    case 140:
      guard r.has(1) else { return false }
      let cnt = Int(r.int()); let span = cnt * 6
      guard cnt >= 0, r.has(span) else { return false }
      style.shadows = r.slice(span)
    case 141:
      guard r.has(6) else { return false }
      style.hasSides = true; style.borderStyle = r.int(); style.sideMask = r.int()
      style.sideColors = (r.int(), r.int(), r.int(), r.int())
    case 142:
      guard r.has(4) else { return false }
      style.originXUnit = r.int(); style.originX = r.float(); style.originYUnit = r.int(); style.originY = r.float()
    case 143:
      guard r.has(1) else { return false }
      let cnt = Int(r.int()); let span = cnt * 5
      guard cnt >= 0, r.has(span) else { return false }
      style.filters = r.slice(span)
    case 144:
      guard r.has(1) else { return false }
      let cnt = Int(r.int())
      guard cnt >= 2 && cnt <= 16 else { return false }
      let span = 4 + cnt * 2
      guard r.has(span) else { return false }
      style.linearGradient = r.slice(span)
    default:
      assertionFailure("DirectPropSet: unknown style record id \(id)")
      return false
    }
    return true
  }
}

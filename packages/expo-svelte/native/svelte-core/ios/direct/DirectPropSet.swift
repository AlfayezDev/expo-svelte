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
  public var touched = false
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
  public var touched = false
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
  public var touched = false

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
    touched = false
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

    switchValue = false; switchEnabled = true; hasThumb = false; thumb = 0
    hasTrackFalse = false; trackFalse = 0; hasTrackTrue = false; trackTrue = 0; hasTrackTint = false; trackTint = 0

    spinnerStyle = 0; animating = true; hasSpinnerColor = false; spinnerColor = 0; indeterminate = false; progress = 0

    imageUri = nil; imageWidth = 0; imageHeight = 0; imageScale = 1; resizeMode = 0
    hasTint = false; tint = 0; headers = nil
    imageCacheKey = nil; imageRecyclingKey = nil; imageCachePolicy = 0; imageDecodeFormat = 0; imageTransitionMs = 0

    hasListConfig = false; listTotalCount = 0; listEstimatedItemPt = 96; listFlags = (1 << 3) | (1 << 4)
    listPadStartPt = 0; listPadEndPt = 0; listOverscan = 6; listInitialIndex = -1
    hasListItem = false; listRole = 0; listItemIndex = -1; listItemKey = nil

    hasSwipeConfig = false; swipeMode = 0; swipeEnabled = true
    swipeLeftWidthPt = 0; swipeRightWidthPt = 0; swipeArmPt = 0; swipeHysteresisPt = 12
    swipePullDir = -1; swipeLinearEndPt = 56; swipeMaxPullPt = 76; swipePullArmPt = 50; swipePullDisarmPt = 42
    swipeReduceMotion = false; swipeResetKey = nil; hasSwipeRole = false; swipeRole = 0

    blurSeen = false; blurIntensity = 50; blurTint = nil
    pluginSeen = false; pluginType = nil; pluginInts.removeAll(keepingCapacity: true)
    pluginFloats.removeAll(keepingCapacity: true); pluginStrings.removeAll(keepingCapacity: true)
    canvasSeen = false; canvasOps.removeAll(keepingCapacity: true); canvasFloats.removeAll(keepingCapacity: true)
    modalSeen = false; animationType = 0; transparent = false
    statusBarTranslucent = false; navigationBarTranslucent = false; hardwareAccelerated = false; visible = false
  }
}

/// Decoded navigation records (110..129: Screen, Header, HeaderSlot, Sheet, Tabs, Tab, Bars, Toolbar, ToolbarItem).
public final class DirectNavProps {
  public var touched = false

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
    seen = false; activityState = 2; presentation = 0; gestureEnabled = true; animation = 0; backDismissal = true
    sheetSeen = false; detents.removeAll(keepingCapacity: true); initialDetent = 0; grabber = true; dismissible = true; backdropNone = false
    barsSeen = false; statusStyle = 0; statusHidden = false; hasNavColor = false; navColor = 0; navStyle = 0
    headerSeen = false; headerFlags = 0; title = nil; subtitle = nil; backTitle = nil
    hasTint = false; tint = 0; hasBackground = false; background = 0; slotMask = 0
    slotSeen = false; slot = 0; searchSeen = false; placeholder = nil; searchValue = nil; searchCount = 0
    tabsSeen = false; selectedIndex = 0; selectCount = 0; hasTabTint = false; tabTint = 0
    hasInactiveTint = false; inactiveTint = 0; hasTabBackground = false; tabBackground = 0; labelsHidden = false
    tabSeen = false; tabKey = nil; tabTitle = nil; iconUri = nil; selectedIconUri = nil; iconIsView = false
    badgeKind = 0; badgeText = nil; tabDisabled = false
    toolbarSeen = false; toolbarFlags = 0; hasToolbarTint = false; toolbarTint = 0
    hasToolbarBackground = false; toolbarBackground = 0; toolbarSlots = 0
    itemSeen = false; itemKey = nil; itemTitle = nil; itemIconUri = nil; itemIconIsView = false
    itemBadgeKind = 0; itemBadgeText = nil; itemDisabled = false; itemSpacer = false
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

  /// Decodes `recordCount` records starting at `start` from `ops` into `self`; returns the index after the last record.
  public func decode(
    ops: [Int32],
    start: Int,
    recordCount: Int,
    strings: [String],
    objects: [Any]
  ) -> Int {
    let n = ops.count
    var i = start
    @inline(__always) func f(_ idx: Int) -> Float { Float(bitPattern: UInt32(bitPattern: ops[idx])) }
    @inline(__always) func str(_ idx: Int) -> String? {
      let si = Int(ops[idx])
      return (si >= 0 && si < strings.count) ? strings[si] : nil
    }

    for _ in 0..<recordCount {
      guard i < n else { return n }
      let id = ops[i]
      i += 1
      if id >= 30 && id <= 39 { scrollTouched = true }

      switch id {
      case 1: guard i < n else { return n }; bg = ops[i]; i += 1
      case 2: guard i < n else { return n }; opacity = f(i); i += 1
      case 3:
        guard i + 4 <= n else { return n }
        radii = (f(i), f(i + 1), f(i + 2), f(i + 3)); i += 4
      case 4:
        guard i + 4 <= n else { return n }
        border = (f(i), f(i + 1), f(i + 2), f(i + 3)); i += 4
      case 5: guard i < n else { return n }; borderColor = ops[i]; i += 1
      case 6:
        guard i + 5 <= n else { return n }
        transform = (f(i), f(i + 1), f(i + 2), f(i + 3), f(i + 4)); i += 5
      case 7: guard i < n else { return n }; overflow = ops[i]; i += 1
      case 8: guard i < n else { return n }; pointer = ops[i]; i += 1
      case 9:
        guard i + 2 <= n else { return n }
        zIndex = f(i); elevation = f(i + 1); i += 2
      case 10: guard i < n else { return n }; testID = str(i); i += 1
      case 11: guard i < n else { return n }; label = str(i); i += 1
      case 12: guard i < n else { return n }; accessible = ops[i]; i += 1
      case 13: guard i < n else { return n }; role = str(i); i += 1
      case 14:
        guard i + 4 <= n else { return n }
        hitSlop = (f(i), f(i + 1), f(i + 2), f(i + 3)); i += 4
      case 15: guard i < n else { return n }; viewFlags = ops[i]; i += 1

      // Accessibility records (16..19, 25, 26)
      case 16:
        guard i < n else { return n }
        a11y.touched = true; a11y.hasState = true; a11y.state = ops[i]; i += 1
      case 17:
        guard i < n else { return n }
        a11y.touched = true
        let mask = ops[i]; i += 1
        a11y.valueMask = mask
        if (mask & 1) != 0 { guard i < n else { return n }; a11y.min = ops[i]; i += 1 }
        if (mask & 2) != 0 { guard i < n else { return n }; a11y.max = ops[i]; i += 1 }
        if (mask & 4) != 0 { guard i < n else { return n }; a11y.now = ops[i]; i += 1 }
        if (mask & 8) != 0 { guard i < n else { return n }; a11y.valueText = str(i); i += 1 }
      case 18:
        guard i < n else { return n }
        a11y.touched = true; a11y.hint = str(i); i += 1
      case 19:
        guard i < n else { return n }
        a11y.touched = true
        let cnt = Int(ops[i]); i += 1
        guard cnt >= 0, i + cnt * 2 <= n else { return n }
        a11y.actionNames.removeAll(keepingCapacity: true)
        a11y.actionLabels.removeAll(keepingCapacity: true)
        for _ in 0..<cnt {
          a11y.actionNames.append(str(i) ?? "")
          a11y.actionLabels.append(str(i + 1))
          i += 2
        }
      case 25:
        guard i < n else { return n }
        a11y.touched = true; a11y.mode = ops[i]; i += 1
      case 26:
        guard i < n else { return n }
        a11y.touched = true; a11y.role = ops[i]; i += 1

      // Text records (20..24, 27)
      case 20:
        guard i + 3 <= n else { return n }
        textSeen = true; align = ops[i]; maxLines = ops[i + 1]; ellipsize = ops[i + 2]; i += 3
      case 21:
        guard i + 8 <= n else { return n }
        textSeen = true
        fragments.append(DirectTextFragment(
          text: str(i) ?? "",
          sizePt: f(i + 1),
          color: ops[i + 2],
          weight: ops[i + 3],
          italic: ops[i + 4] == 1,
          family: str(i + 5),
          letterSpacingPt: f(i + 6),
          lineHeightPt: f(i + 7)
        ))
        i += 8
      case 22:
        guard i < n else { return n }
        textSeen = true
        let objIdx = Int(ops[i]); i += 1
        if objIdx >= 0 && objIdx < objects.count {
          prepared = objects[objIdx] as? SveltePreparedText
        }
      case 23:
        guard i + 7 <= n else { return n }
        textSeen = true
        breakStrategy = ops[i]; includeFontPadding = ops[i + 1] == 1; hyphenation = ops[i + 2]
        fit = ops[i + 3] == 1; minFontSize = f(i + 4); vAlign = ops[i + 5]; rtl = ops[i + 6] == 1
        i += 7
      case 24:
        guard i + 9 <= n else { return n }
        if let fr = fragments.last {
          fr.flags = ops[i]; fr.transform = ops[i + 1]; fr.background = ops[i + 2]; fr.opacity = f(i + 3)
          fr.shadowDx = f(i + 4); fr.shadowDy = f(i + 5); fr.shadowRadius = f(i + 6); fr.shadowColor = ops[i + 7]
          fr.variant = ops[i + 8]
        }
        i += 9
      case 27:
        guard i + 2 <= n else { return n }
        if let fr = fragments.last {
          fr.targetTag = ops[i]
          fr.isLink = (ops[i + 1] & 1) != 0
        }
        i += 2

      // Scroll records (30..39)
      case 30: guard i < n else { return n }; horizontal = ops[i] != 0; i += 1
      case 31: guard i < n else { return n }; showsIndicator = ops[i] != 0; i += 1
      case 32: guard i < n else { return n }; scrollEnabled = ops[i] != 0; i += 1
      case 33: guard i < n else { return n }; scrollThrottle = f(i); i += 1
      case 34:
        guard i + 2 <= n else { return n }
        contentOffsetX = f(i); contentOffsetY = f(i + 1); i += 2
      case 35:
        guard i + 6 <= n else { return n }
        paging = ops[i] == 1; snapInterval = f(i + 1); snapAlignment = ops[i + 2]
        disableIntervalMomentum = ops[i + 3] == 1; snapToStart = ops[i + 4] == 1; snapToEnd = ops[i + 5] == 1
        i += 6
      case 36:
        guard i < n else { return n }
        let cnt = Int(ops[i]); i += 1
        guard cnt >= 0, i + cnt <= n else { return n }
        var arr = [Float](); arr.reserveCapacity(cnt)
        for k in 0..<cnt { arr.append(f(i + k)) }
        snapOffsets = arr
        i += cnt
      case 37: guard i < n else { return n }; decelerationRate = f(i); i += 1
      case 38: guard i < n else { return n }; keyboardDismiss = ops[i]; i += 1
      case 39: guard i < n else { return n }; overScroll = ops[i]; i += 1

      // View-kind records (40..100)
      case 40...109:
        i = decodeViewRecord(id: id, ops: ops, at: i, strings: strings)

      // Navigation records (110..129)
      case 110...139:
        i = decodeNavRecord(id: id, ops: ops, at: i, strings: strings)

      // Style records (140..144)
      case 140...149:
        i = decodeStyleRecord(id: id, ops: ops, at: i)

      default:
        assertionFailure("DirectPropSet: unknown prop record id \(id)")
        return n
      }
    }
    return i
  }

  private func decodeViewRecord(id: Int32, ops: [Int32], at: Int, strings: [String]) -> Int {
    let n = ops.count
    var i = at
    views.touched = true
    @inline(__always) func f(_ idx: Int) -> Float { Float(bitPattern: UInt32(bitPattern: ops[idx])) }
    @inline(__always) func str(_ idx: Int) -> String? {
      let si = Int(ops[idx])
      return (si >= 0 && si < strings.count) ? strings[si] : nil
    }

    switch id {
    case 40:
      guard i + 11 <= n else { return n }
      views.fontSize = f(i); views.hasColor = ops[i + 1] == 1; views.color = ops[i + 2]
      views.weight = ops[i + 3]; views.italic = ops[i + 4] == 1; views.family = str(i + 5)
      views.letterSpacing = f(i + 6); views.lineHeight = f(i + 7); views.textAlign = ops[i + 8]
      views.allowFontScaling = ops[i + 9] == 1; views.maxFontScale = f(i + 10)
      i += 11
    case 41:
      guard i + 2 <= n else { return n }
      views.propText = str(i); views.propCount = ops[i + 1]; i += 2
    case 42:
      guard i + 3 <= n else { return n }
      views.placeholder = str(i); views.hasPlaceholderColor = ops[i + 1] == 1; views.placeholderColor = ops[i + 2]; i += 3
    case 43:
      guard i + 5 <= n else { return n }
      views.secure = ops[i] == 1; views.multiline = ops[i + 1] == 1; views.editable = ops[i + 2] == 1
      views.maxLength = ops[i + 3]; views.includeFontPadding = ops[i + 4] == 1; i += 5
    case 44:
      guard i + 3 <= n else { return n }
      views.keyboard = ops[i]; views.capitalize = ops[i + 1]; views.autoCorrect = ops[i + 2]; i += 3
    case 45:
      guard i + 2 <= n else { return n }
      views.returnKey = ops[i]; views.submitBehavior = ops[i + 1]; i += 2
    case 46:
      guard i + 4 <= n else { return n }
      views.hasSelectionColor = ops[i] == 1; views.selectionColor = ops[i + 1]
      views.hasCursorColor = ops[i + 2] == 1; views.cursorColor = ops[i + 3]; i += 4
    case 47:
      guard i + 3 <= n else { return n }
      views.autoFocus = ops[i] == 1; views.selectTextOnFocus = ops[i + 1] == 1; views.caretHidden = ops[i + 2] == 1; i += 3
    case 48:
      guard i + 2 <= n else { return n }
      views.stateText = str(i); views.stateCount = ops[i + 1]; i += 2
    case 49:
      guard i + 3 <= n else { return n }
      views.selectionCode = ops[i]; views.selectionStart = ops[i + 1]; views.selectionEnd = ops[i + 2]; i += 3
    case 50:
      guard i + 3 <= n else { return n }
      views.autoComplete = str(i); views.importantForAutofill = ops[i + 1]; views.showSoftInputOnFocus = ops[i + 2]; i += 3
    case 51:
      guard i + 2 <= n else { return n }
      views.onContentSizeChange = ops[i]; views.onScroll = ops[i + 1]; i += 2
    case 52:
      guard i + 2 <= n else { return n }
      views.textAlignVertical = ops[i]; views.writingDirection = ops[i + 1]; i += 2
    case 60: guard i < n else { return n }; views.switchValue = ops[i] == 1; i += 1
    case 61: guard i < n else { return n }; views.switchEnabled = ops[i] == 1; i += 1
    case 62: guard i + 2 <= n else { return n }; views.hasThumb = ops[i] == 1; views.thumb = ops[i + 1]; i += 2
    case 63: guard i + 2 <= n else { return n }; views.hasTrackFalse = ops[i] == 1; views.trackFalse = ops[i + 1]; i += 2
    case 64: guard i + 2 <= n else { return n }; views.hasTrackTrue = ops[i] == 1; views.trackTrue = ops[i + 1]; i += 2
    case 65: guard i + 2 <= n else { return n }; views.hasTrackTint = ops[i] == 1; views.trackTint = ops[i + 1]; i += 2
    case 70: guard i < n else { return n }; views.spinnerStyle = ops[i]; i += 1
    case 71: guard i < n else { return n }; views.animating = ops[i] == 1; i += 1
    case 72: guard i + 2 <= n else { return n }; views.hasSpinnerColor = ops[i] == 1; views.spinnerColor = ops[i + 1]; i += 2
    case 73: guard i + 2 <= n else { return n }; views.indeterminate = ops[i] == 1; views.progress = f(i + 1); i += 2
    case 80:
      guard i + 4 <= n else { return n }
      views.imageUri = str(i); views.imageWidth = f(i + 1); views.imageHeight = f(i + 2); views.imageScale = f(i + 3); i += 4
    case 81: guard i < n else { return n }; views.resizeMode = ops[i]; i += 1
    case 82: guard i + 2 <= n else { return n }; views.hasTint = ops[i] == 1; views.tint = ops[i + 1]; i += 2
    case 83:
      guard i < n else { return n }
      let cnt = Int(ops[i]); i += 1
      guard cnt >= 0, i + cnt * 2 <= n else { return n }
      var h = [String](); h.reserveCapacity(cnt * 2)
      for k in 0..<(cnt * 2) { h.append(str(i + k) ?? "") }
      views.headers = h
      i += cnt * 2
    case 84:
      guard i + 5 <= n else { return n }
      views.imageCacheKey = str(i); views.imageRecyclingKey = str(i + 1)
      views.imageCachePolicy = ops[i + 2]; views.imageDecodeFormat = ops[i + 3]; views.imageTransitionMs = ops[i + 4]
      i += 5
    case 87:
      guard i + 7 <= n else { return n }
      views.hasListConfig = true
      views.listTotalCount = ops[i]; views.listEstimatedItemPt = f(i + 1); views.listFlags = ops[i + 2]
      views.listPadStartPt = f(i + 3); views.listPadEndPt = f(i + 4); views.listOverscan = ops[i + 5]; views.listInitialIndex = ops[i + 6]
      i += 7
    case 88:
      guard i + 3 <= n else { return n }
      views.hasListItem = true; views.listRole = ops[i]; views.listItemIndex = ops[i + 1]; views.listItemKey = str(i + 2)
      i += 3
    case 89:
      guard i + 13 <= n else { return n }
      views.hasSwipeConfig = true
      views.swipeMode = ops[i]; views.swipeEnabled = ops[i + 1] != 0
      views.swipeLeftWidthPt = f(i + 2); views.swipeRightWidthPt = f(i + 3); views.swipeArmPt = f(i + 4)
      views.swipeHysteresisPt = f(i + 5); views.swipePullDir = ops[i + 6]
      views.swipeLinearEndPt = f(i + 7); views.swipeMaxPullPt = f(i + 8)
      views.swipePullArmPt = f(i + 9); views.swipePullDisarmPt = f(i + 10)
      views.swipeReduceMotion = ops[i + 11] != 0; views.swipeResetKey = str(i + 12)
      i += 13
    case 90:
      guard i < n else { return n }
      views.hasSwipeRole = true; views.swipeRole = ops[i]; i += 1
    case 91:
      guard i + 2 <= n else { return n }
      views.blurSeen = true; views.blurIntensity = f(i); views.blurTint = str(i + 1); i += 2
    case 92:
      guard i + 2 <= n else { return n }
      views.pluginSeen = true
      views.pluginType = str(i); i += 1
      let ic = Int(ops[i]); i += 1
      guard ic >= 0, i + ic < n else { return n }
      views.pluginInts.removeAll(keepingCapacity: true)
      for k in 0..<ic { views.pluginInts.append(ops[i + k]) }
      i += ic
      let fc = Int(ops[i]); i += 1
      guard fc >= 0, i + fc < n else { return n }
      views.pluginFloats.removeAll(keepingCapacity: true)
      for k in 0..<fc { views.pluginFloats.append(f(i + k)) }
      i += fc
      let sc = Int(ops[i]); i += 1
      guard sc >= 0, i + sc <= n else { return n }
      views.pluginStrings.removeAll(keepingCapacity: true)
      for k in 0..<sc { views.pluginStrings.append(str(i + k) ?? "") }
      i += sc
    case 93:
      guard i + 1 <= n else { return n }
      views.canvasSeen = true
      let ic = Int(ops[i]); i += 1
      guard ic >= 0, i + ic < n else { return n }
      views.canvasOps.removeAll(keepingCapacity: true)
      for k in 0..<ic { views.canvasOps.append(ops[i + k]) }
      i += ic
      let fc = Int(ops[i]); i += 1
      guard fc >= 0, i + fc <= n else { return n }
      views.canvasFloats.removeAll(keepingCapacity: true)
      for k in 0..<fc { views.canvasFloats.append(f(i + k)) }
      i += fc
    case 100:
      guard i + 6 <= n else { return n }
      views.modalSeen = true
      views.animationType = ops[i]; views.transparent = ops[i + 1] == 1
      views.statusBarTranslucent = ops[i + 2] == 1; views.navigationBarTranslucent = ops[i + 3] == 1
      views.hardwareAccelerated = ops[i + 4] == 1; views.visible = ops[i + 5] == 1
      i += 6
    default:
      assertionFailure("DirectPropSet: unknown view prop id \(id)")
      return n
    }
    return i
  }

  private func decodeNavRecord(id: Int32, ops: [Int32], at: Int, strings: [String]) -> Int {
    let n = ops.count
    var i = at
    nav.touched = true
    @inline(__always) func f(_ idx: Int) -> Float { Float(bitPattern: UInt32(bitPattern: ops[idx])) }
    @inline(__always) func str(_ idx: Int) -> String? {
      let si = Int(ops[idx])
      return (si >= 0 && si < strings.count) ? strings[si] : nil
    }

    switch id {
    case 110:
      guard i + 5 <= n else { return n }
      nav.seen = true; nav.activityState = ops[i]; nav.presentation = ops[i + 1]
      nav.gestureEnabled = ops[i + 2] == 1; nav.animation = ops[i + 3]; nav.backDismissal = ops[i + 4] == 1
      i += 5
    case 120:
      guard i + 8 <= n else { return n }
      nav.headerSeen = true; nav.headerFlags = ops[i]
      nav.title = str(i + 1); nav.subtitle = str(i + 2); nav.backTitle = str(i + 3)
      nav.hasTint = ops[i + 4] == 1; nav.tint = ops[i + 5]
      nav.hasBackground = ops[i + 6] == 1; nav.background = ops[i + 7]
      i += 8
    case 121:
      guard i < n else { return n }
      nav.slotMask = ops[i]; i += 1
    case 122:
      guard i < n else { return n }
      nav.sheetSeen = true
      let cnt = Int(ops[i]); i += 1
      guard cnt >= 0, i + cnt + 4 <= n else { return n }
      nav.detents.removeAll(keepingCapacity: true)
      for k in 0..<cnt { nav.detents.append(f(i + k)) }
      i += cnt
      nav.initialDetent = ops[i]; nav.grabber = ops[i + 1] == 1
      nav.dismissible = ops[i + 2] == 1; nav.backdropNone = ops[i + 3] == 1
      i += 4
    case 123:
      guard i + 9 <= n else { return n }
      nav.tabsSeen = true; nav.selectedIndex = ops[i]; nav.selectCount = ops[i + 1]
      nav.hasTabTint = ops[i + 2] == 1; nav.tabTint = ops[i + 3]
      nav.hasInactiveTint = ops[i + 4] == 1; nav.inactiveTint = ops[i + 5]
      nav.hasTabBackground = ops[i + 6] == 1; nav.tabBackground = ops[i + 7]
      nav.labelsHidden = ops[i + 8] == 1
      i += 9
    case 124:
      guard i + 8 <= n else { return n }
      nav.tabSeen = true; nav.tabKey = str(i); nav.tabTitle = str(i + 1)
      nav.iconUri = str(i + 2); nav.selectedIconUri = str(i + 3)
      nav.iconIsView = ops[i + 4] == 1; nav.badgeKind = ops[i + 5]; nav.badgeText = str(i + 6); nav.tabDisabled = ops[i + 7] == 1
      i += 8
    case 125:
      guard i + 5 <= n else { return n }
      nav.barsSeen = true; nav.statusStyle = ops[i]; nav.statusHidden = ops[i + 1] == 1
      nav.hasNavColor = ops[i + 2] == 1; nav.navColor = ops[i + 3]; nav.navStyle = ops[i + 4]
      i += 5
    case 126:
      guard i < n else { return n }
      nav.slotSeen = true; nav.slot = ops[i]; i += 1
    case 127:
      guard i + 3 <= n else { return n }
      nav.searchSeen = true; nav.placeholder = str(i); nav.searchValue = str(i + 1); nav.searchCount = ops[i + 2]
      i += 3
    case 128:
      guard i + 6 <= n else { return n }
      nav.toolbarSeen = true; nav.toolbarFlags = ops[i]
      nav.hasToolbarTint = ops[i + 1] == 1; nav.toolbarTint = ops[i + 2]
      nav.hasToolbarBackground = ops[i + 3] == 1; nav.toolbarBackground = ops[i + 4]
      nav.toolbarSlots = ops[i + 5]
      i += 6
    case 129:
      guard i + 8 <= n else { return n }
      nav.itemSeen = true; nav.itemKey = str(i); nav.itemTitle = str(i + 1)
      nav.itemIconUri = str(i + 2); nav.itemIconIsView = ops[i + 3] == 1
      nav.itemBadgeKind = ops[i + 4]; nav.itemBadgeText = str(i + 5)
      nav.itemDisabled = ops[i + 6] == 1; nav.itemSpacer = ops[i + 7] == 1
      i += 8
    default:
      assertionFailure("DirectPropSet: unknown nav prop id \(id)")
      return n
    }
    return i
  }

  private func decodeStyleRecord(id: Int32, ops: [Int32], at: Int) -> Int {
    let n = ops.count
    var i = at
    style.touched = true
    @inline(__always) func f(_ idx: Int) -> Float { Float(bitPattern: UInt32(bitPattern: ops[idx])) }

    switch id {
    case 140:
      guard i < n else { return n }
      let cnt = Int(ops[i]); i += 1
      let span = cnt * 6
      guard cnt >= 0, i + span <= n else { return n }
      style.shadows = Array(ops[i..<(i + span)])
      i += span
    case 141:
      guard i + 6 <= n else { return n }
      style.hasSides = true; style.borderStyle = ops[i]; style.sideMask = ops[i + 1]
      style.sideColors = (ops[i + 2], ops[i + 3], ops[i + 4], ops[i + 5])
      i += 6
    case 142:
      guard i + 4 <= n else { return n }
      style.originXUnit = ops[i]; style.originX = f(i + 1)
      style.originYUnit = ops[i + 2]; style.originY = f(i + 3)
      i += 4
    case 143:
      guard i < n else { return n }
      let cnt = Int(ops[i]); i += 1
      let span = cnt * 5
      guard cnt >= 0, i + span <= n else { return n }
      style.filters = Array(ops[i..<(i + span)])
      i += span
    case 144:
      guard i < n else { return n }
      let cnt = Int(ops[i]); i += 1
      guard cnt >= 2 && cnt <= 16 else { return n }
      let span = 4 + cnt * 2
      guard i + span <= n else { return n }
      style.linearGradient = Array(ops[i..<(i + span)])
      i += span
    default:
      assertionFailure("DirectPropSet: unknown style record id \(id)")
      return n
    }
    return i
  }
}

package expo.modules.svelteengine

private val EMPTY_INTS = IntArray(0)
private val EMPTY_FLOATS = FloatArray(0)
private val EMPTY_STRINGS = emptyArray<String>()

/** Decoded records of the view kinds 5..9 (SPEC-views.md). Reset together with the owning [PropSet]. */
class ViewProps {
  // TextInput 40..51
  var fontSize = 14f
  var hasColor = false
  var color = 0
  /** 0 when neither `fontWeight` nor `fontStyle` is set (`InputRules.exactAdvances`), else the weight (400 for a style alone). */
  var weight = 0
  var italic = false
  var family: String? = null
  var letterSpacing = 0f
  var lineHeight = 0f
  var textAlign = 0
  /** The field's `allowFontScaling` (record 40): the size, line height and letter spacing are dp times the density and the view scales them with the system's font (`PixelUtil.toPixelFromSP`). False for a size that is final (the header's search field). */
  var allowFontScaling = false
  /** `maxFontSizeMultiplier` (record 40), NaN when unset. */
  var maxFontScale = Float.NaN
  var propText: String? = null
  var propCount = 0
  var placeholder: String? = null
  var hasPlaceholderColor = false
  var placeholderColor = 0
  var secure = false
  var multiline = false
  var editable = true
  var maxLength = -1
  /** The `includeFontPadding` prop of the field (record 43; true unless the prop says false, as React Native's default). */
  var includeFontPadding = true
  var keyboard = 0
  var capitalize = 3
  /** `InputRules` code of record 44: -1 not part of the update, 0 removed, 1 on, 2 off. */
  var autoCorrect = InputRules.AUTO_CORRECT_KEEP
  var returnKey = 0
  var submitBehavior = 0
  var hasSelectionColor = false
  var selectionColor = 0
  var hasCursorColor = false
  var cursorColor = 0
  var autoFocus = false
  var selectTextOnFocus = false
  var caretHidden = false
  var stateText: String? = null
  var stateCount = 0
  /** Record 49: `InputRules` selection code (-1 not part of the update, 0 removed, 1 set) and the range. */
  var selection = InputRules.SELECTION_KEEP
  var selectionStart = -1
  var selectionEnd = -1
  /** Record 50: the autofill name (React Native's Android token), `importantForAutofill` (0 auto .. 4), and the `showSoftInputOnFocus` code (as `autoCorrect`'s). */
  var autoComplete: String? = null
  var importantForAutofill = 0
  var showSoftInputOnFocus = InputRules.AUTO_CORRECT_KEEP
  /** Record 51: whether JavaScript has an `onContentSizeChange` and an `onScroll` handler, as `InputRules` codes (-1 not part of the update, 0 removed, 1 there). */
  var onContentSizeChange = InputRules.AUTO_CORRECT_KEEP
  var onScroll = InputRules.AUTO_CORRECT_KEEP
  /** Record 52 (optional): `textAlignVertical` (0 auto, 1 top, 2 center, 3 bottom) and `writingDirection` (0 natural, 1 ltr, 2 rtl). */
  var textAlignVertical = 0
  var writingDirection = 0

  // Switch 60..65
  var switchValue = false
  var enabled = true
  var hasThumb = false
  var thumb = 0
  var hasTrackFalse = false
  var trackFalse = 0
  var hasTrackTrue = false
  var trackTrue = 0
  var hasTrackTint = false
  var trackTint = 0

  // ActivityIndicator 70..73
  var spinnerStyle = 0
  var animating = true
  var hasSpinnerColor = false
  var spinnerColor = 0
  var indeterminate = false
  var progress = 0f

  // Image 80..84
  var imageUri: String? = null
  var imageWidth = 0f
  var imageHeight = 0f
  var imageScale = 1f
  var resizeMode = 0
  var hasTint = false
  var tint = 0
  var headers: Array<String>? = null
  var imageCacheKey: String? = null
  var imageRecyclingKey: String? = null
  var imageCachePolicy = 0
  var imageDecodeFormat = 0
  var imageTransitionMs = 0

  // List 87..88
  var listTotalCount = 0
  var listEstimatedItemPx = 96f
  var listFlags = ListAnchorCoreJni.FLAG_SHOWS_INDICATOR or ListAnchorCoreJni.FLAG_SCROLL_ENABLED
  var listPadStartPx = 0f
  var listPadEndPx = 0f
  var listOverscan = 6
  var listInitialIndex = -1
  var hasListItem = false
  var listRole = 0
  var listItemIndex = -1
  var listItemKey: String? = null

  // SwipeRow 89..90
  var swipeMode = SwipeRowCoreJni.MODE_TRAY
  var swipeEnabled = true
  var swipeLeftWidthPx = 0f
  var swipeRightWidthPx = 0f
  var swipeArmPx = 0f
  var swipeHysteresisPx = 12f
  var swipePullDir = -1
  var swipeLinearEndPx = 56f
  var swipeMaxPullPx = 76f
  var swipePullArmPx = 50f
  var swipePullDisarmPx = 42f
  var swipeReduceMotion = false
  var swipeResetKey: String? = null
  var swipeRole = 0

  // Blur 91
  var blurIntensity = 50f
  var blurTint: String? = null

  // DirectPlugin 92
  var pluginSeen = false
  var pluginType: String? = null
  var pluginInts: IntArray = EMPTY_INTS
  var pluginFloats: FloatArray = EMPTY_FLOATS
  var pluginStrings: Array<String> = EMPTY_STRINGS

  // Canvas 93
  var canvasSeen = false
  var canvasOps: IntArray = EMPTY_INTS
  var canvasFloats: FloatArray = EMPTY_FLOATS

  // Modal 100
  var animationType = 0
  var transparent = false
  var statusBarTranslucent = false
  var navigationBarTranslucent = false
  var hardwareAccelerated = false
  var visible = false

  /** Per-kind dirty bitmask so `PropSet.reset()` clears only the view group(s) decoded (e.g. 4 fields for ListItem instead of all 134). */
  var touchedMask = 0
  val touched: Boolean get() = touchedMask != 0

  fun reset() {
    val m = touchedMask
    touchedMask = 0
    if (m and BIT_INPUT != 0) {
      fontSize = 14f; hasColor = false; color = 0; weight = 0; italic = false; family = null
      letterSpacing = 0f; lineHeight = 0f; textAlign = 0; allowFontScaling = false; maxFontScale = Float.NaN
      propText = null; propCount = 0; placeholder = null; hasPlaceholderColor = false; placeholderColor = 0
      secure = false; multiline = false; editable = true; maxLength = -1; includeFontPadding = true
      keyboard = 0; capitalize = 3; autoCorrect = InputRules.AUTO_CORRECT_KEEP; returnKey = 0; submitBehavior = 0
      hasSelectionColor = false; selectionColor = 0; hasCursorColor = false; cursorColor = 0
      autoFocus = false; selectTextOnFocus = false; caretHidden = false
      stateText = null; stateCount = 0
      selection = InputRules.SELECTION_KEEP; selectionStart = -1; selectionEnd = -1
      autoComplete = null; importantForAutofill = 0; showSoftInputOnFocus = InputRules.AUTO_CORRECT_KEEP
      onContentSizeChange = InputRules.AUTO_CORRECT_KEEP; onScroll = InputRules.AUTO_CORRECT_KEEP
      textAlignVertical = 0; writingDirection = 0
    }
    if (m and BIT_SWITCH != 0) {
      switchValue = false; enabled = true; hasThumb = false; thumb = 0
      hasTrackFalse = false; trackFalse = 0; hasTrackTrue = false; trackTrue = 0; hasTrackTint = false; trackTint = 0
    }
    if (m and BIT_SPINNER != 0) {
      spinnerStyle = 0; animating = true; hasSpinnerColor = false; spinnerColor = 0; indeterminate = false; progress = 0f
    }
    if (m and BIT_IMAGE != 0) {
      imageUri = null; imageWidth = 0f; imageHeight = 0f; imageScale = 1f; resizeMode = 0
      hasTint = false; tint = 0; headers = null
      imageCacheKey = null; imageRecyclingKey = null; imageCachePolicy = 0; imageDecodeFormat = 0; imageTransitionMs = 0
    }
    if (m and BIT_LIST != 0) {
      listTotalCount = 0; listEstimatedItemPx = 96f
      listFlags = ListAnchorCoreJni.FLAG_SHOWS_INDICATOR or ListAnchorCoreJni.FLAG_SCROLL_ENABLED
      listPadStartPx = 0f; listPadEndPx = 0f; listOverscan = 6; listInitialIndex = -1
    }
    if (m and BIT_LIST_ITEM != 0) {
      hasListItem = false; listRole = 0; listItemIndex = -1; listItemKey = null
    }
    if (m and BIT_SWIPE != 0) {
      swipeMode = SwipeRowCoreJni.MODE_TRAY; swipeEnabled = true
      swipeLeftWidthPx = 0f; swipeRightWidthPx = 0f; swipeArmPx = 0f; swipeHysteresisPx = 12f
      swipePullDir = -1; swipeLinearEndPx = 56f; swipeMaxPullPx = 76f; swipePullArmPx = 50f; swipePullDisarmPx = 42f
      swipeReduceMotion = false; swipeResetKey = null
    }
    if (m and BIT_SWIPE_ROLE != 0) swipeRole = 0
    if (m and BIT_BLUR != 0) { blurIntensity = 50f; blurTint = null }
    if (m and BIT_PLUGIN != 0) {
      pluginSeen = false; pluginType = null; pluginInts = EMPTY_INTS; pluginFloats = EMPTY_FLOATS; pluginStrings = EMPTY_STRINGS
    }
    if (m and BIT_CANVAS != 0) { canvasSeen = false; canvasOps = EMPTY_INTS; canvasFloats = EMPTY_FLOATS }
    if (m and BIT_MODAL != 0) {
      animationType = 0; transparent = false; statusBarTranslucent = false
      navigationBarTranslucent = false; hardwareAccelerated = false; visible = false
    }
  }

  internal companion object {
    const val BIT_INPUT = 1 shl 0
    const val BIT_SWITCH = 1 shl 1
    const val BIT_SPINNER = 1 shl 2
    const val BIT_IMAGE = 1 shl 3
    const val BIT_LIST = 1 shl 4
    const val BIT_LIST_ITEM = 1 shl 5
    const val BIT_SWIPE = 1 shl 6
    const val BIT_SWIPE_ROLE = 1 shl 7
    const val BIT_BLUR = 1 shl 8
    const val BIT_PLUGIN = 1 shl 9
    const val BIT_CANVAS = 1 shl 10
    const val BIT_MODAL = 1 shl 11
  }
}

object PropsViews {
  /** Decodes the record [id] (40..109) whose values start at [at]; returns the index after it. */
  fun decode(id: Int, ops: IntArray, at: Int, strings: Array<String>, v: ViewProps): Int {
    var i = at
    v.touchedMask = v.touchedMask or when (id) {
      in 40..52 -> ViewProps.BIT_INPUT
      in 60..65 -> ViewProps.BIT_SWITCH
      in 70..73 -> ViewProps.BIT_SPINNER
      in 80..84 -> ViewProps.BIT_IMAGE
      87 -> ViewProps.BIT_LIST
      88 -> ViewProps.BIT_LIST_ITEM
      89 -> ViewProps.BIT_SWIPE
      90 -> ViewProps.BIT_SWIPE_ROLE
      91 -> ViewProps.BIT_BLUR
      92 -> ViewProps.BIT_PLUGIN
      93 -> ViewProps.BIT_CANVAS
      100 -> ViewProps.BIT_MODAL
      else -> throw IllegalStateException("SvelteEngine: unknown view prop id $id at ${at - 1}")
    }
    when (id) {
      40 -> {
        v.fontSize = wireFloat(ops, i); v.hasColor = ops[i + 1] == 1; v.color = ops[i + 2]
        v.weight = ops[i + 3]; v.italic = ops[i + 4] == 1; v.family = wireOptStr(ops, i + 5, strings)
        v.letterSpacing = wireFloat(ops, i + 6); v.lineHeight = wireFloat(ops, i + 7); v.textAlign = ops[i + 8]
        v.allowFontScaling = ops[i + 9] == 1; v.maxFontScale = wireFloat(ops, i + 10)
        i += 11
      }
      41 -> { v.propText = strings[ops[i]]; v.propCount = ops[i + 1]; i += 2 }
      42 -> { v.placeholder = wireOptStr(ops, i, strings); v.hasPlaceholderColor = ops[i + 1] == 1; v.placeholderColor = ops[i + 2]; i += 3 }
      43 -> {
        v.secure = ops[i] == 1; v.multiline = ops[i + 1] == 1; v.editable = ops[i + 2] == 1
        v.maxLength = ops[i + 3]; v.includeFontPadding = ops[i + 4] == 1; i += 5
      }
      44 -> { v.keyboard = ops[i]; v.capitalize = ops[i + 1]; v.autoCorrect = ops[i + 2]; i += 3 }
      45 -> { v.returnKey = ops[i]; v.submitBehavior = ops[i + 1]; i += 2 }
      46 -> {
        v.hasSelectionColor = ops[i] == 1; v.selectionColor = ops[i + 1]
        v.hasCursorColor = ops[i + 2] == 1; v.cursorColor = ops[i + 3]; i += 4
      }
      47 -> { v.autoFocus = ops[i] == 1; v.selectTextOnFocus = ops[i + 1] == 1; v.caretHidden = ops[i + 2] == 1; i += 3 }
      48 -> { v.stateText = strings[ops[i]]; v.stateCount = ops[i + 1]; i += 2 }
      49 -> { v.selection = ops[i]; v.selectionStart = ops[i + 1]; v.selectionEnd = ops[i + 2]; i += 3 }
      50 -> { v.autoComplete = wireOptStr(ops, i, strings); v.importantForAutofill = ops[i + 1]; v.showSoftInputOnFocus = ops[i + 2]; i += 3 }
      51 -> { v.onContentSizeChange = ops[i]; v.onScroll = ops[i + 1]; i += 2 }
      52 -> { v.textAlignVertical = ops[i]; v.writingDirection = ops[i + 1]; i += 2 }
      60 -> v.switchValue = ops[i++] == 1
      61 -> v.enabled = ops[i++] == 1
      62 -> { v.hasThumb = ops[i] == 1; v.thumb = ops[i + 1]; i += 2 }
      63 -> { v.hasTrackFalse = ops[i] == 1; v.trackFalse = ops[i + 1]; i += 2 }
      64 -> { v.hasTrackTrue = ops[i] == 1; v.trackTrue = ops[i + 1]; i += 2 }
      65 -> { v.hasTrackTint = ops[i] == 1; v.trackTint = ops[i + 1]; i += 2 }
      70 -> v.spinnerStyle = ops[i++]
      71 -> v.animating = ops[i++] == 1
      72 -> { v.hasSpinnerColor = ops[i] == 1; v.spinnerColor = ops[i + 1]; i += 2 }
      73 -> { v.indeterminate = ops[i] == 1; v.progress = wireFloat(ops, i + 1); i += 2 }
      80 -> {
        v.imageUri = wireOptStr(ops, i, strings)
        v.imageWidth = wireFloat(ops, i + 1); v.imageHeight = wireFloat(ops, i + 2); v.imageScale = wireFloat(ops, i + 3); i += 4
      }
      81 -> v.resizeMode = ops[i++]
      82 -> { v.hasTint = ops[i] == 1; v.tint = ops[i + 1]; i += 2 }
      83 -> { val n = ops[i++]; v.headers = Array(n * 2) { k -> strings[ops[i + k]] }; i += n * 2 }
      84 -> {
        v.imageCacheKey = wireOptStr(ops, i, strings); v.imageRecyclingKey = wireOptStr(ops, i + 1, strings)
        v.imageCachePolicy = ops[i + 2]; v.imageDecodeFormat = ops[i + 3]; v.imageTransitionMs = ops[i + 4]; i += 5
      }
      87 -> {
        v.listTotalCount = ops[i]; v.listEstimatedItemPx = wireFloat(ops, i + 1); v.listFlags = ops[i + 2]
        v.listPadStartPx = wireFloat(ops, i + 3); v.listPadEndPx = wireFloat(ops, i + 4)
        v.listOverscan = ops[i + 5]; v.listInitialIndex = ops[i + 6]; i += 7
      }
      88 -> { v.hasListItem = true; v.listRole = ops[i]; v.listItemIndex = ops[i + 1]; v.listItemKey = wireOptStr(ops, i + 2, strings); i += 3 }
      89 -> {
        v.swipeMode = ops[i]; v.swipeEnabled = ops[i + 1] != 0
        v.swipeLeftWidthPx = wireFloat(ops, i + 2); v.swipeRightWidthPx = wireFloat(ops, i + 3)
        v.swipeArmPx = wireFloat(ops, i + 4); v.swipeHysteresisPx = wireFloat(ops, i + 5)
        v.swipePullDir = ops[i + 6]; v.swipeLinearEndPx = wireFloat(ops, i + 7); v.swipeMaxPullPx = wireFloat(ops, i + 8)
        v.swipePullArmPx = wireFloat(ops, i + 9); v.swipePullDisarmPx = wireFloat(ops, i + 10)
        v.swipeReduceMotion = ops[i + 11] != 0; v.swipeResetKey = wireOptStr(ops, i + 12, strings); i += 13
      }
      90 -> v.swipeRole = ops[i++]
      91 -> { v.blurIntensity = wireFloat(ops, i); v.blurTint = wireOptStr(ops, i + 1, strings); i += 2 }
      92 -> {
        v.pluginSeen = true
        v.pluginType = wireOptStr(ops, i++, strings)
        val ic = ops[i++]; v.pluginInts = if (ic > 0) IntArray(ic) { k -> ops[i + k] } else EMPTY_INTS; i += ic
        val fc = ops[i++]; v.pluginFloats = if (fc > 0) FloatArray(fc) { k -> wireFloat(ops, i + k) } else EMPTY_FLOATS; i += fc
        val sc = ops[i++]; v.pluginStrings = if (sc > 0) Array(sc) { k -> strings[ops[i + k]] } else EMPTY_STRINGS; i += sc
      }
      93 -> {
        v.canvasSeen = true
        val ic = ops[i++]; v.canvasOps = if (ic > 0) IntArray(ic) { k -> ops[i + k] } else EMPTY_INTS; i += ic
        val fc = ops[i++]; v.canvasFloats = if (fc > 0) FloatArray(fc) { k -> wireFloat(ops, i + k) } else EMPTY_FLOATS; i += fc
      }
      100 -> {
        v.animationType = ops[i]; v.transparent = ops[i + 1] == 1; v.statusBarTranslucent = ops[i + 2] == 1
        v.navigationBarTranslucent = ops[i + 3] == 1; v.hardwareAccelerated = ops[i + 4] == 1
        v.visible = ops[i + 5] == 1; i += 6
      }
    }
    return i
  }
}
